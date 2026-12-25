/**
 * llama.cpp 子进程管理：启动、健康检查、停止、日志、状态。
 * 只做进程与 HTTP 健康检查，不做任何模型推理判断。
 */

import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

import { LOG_DIR, modelById } from './config.js'

function logPath() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
  } catch {
    /* ignore */
  }
  return path.join(LOG_DIR, 'llama-server.log')
}

function pushLog(tag, text) {
  try {
    const line = `[${new Date().toISOString()}] [${tag}] ${text}\n`
    fs.appendFileSync(logPath(), line)
  } catch {
    /* ignore */
  }
}

function httpJson(url, options = {}, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    fetch(url, { ...options, signal: controller.signal })
      .then(async (res) => {
        const text = await res.text()
        let body
        try {
          body = text ? JSON.parse(text) : undefined
        } catch {
          body = text
        }
        resolve({ ok: res.ok, status: res.status, body })
      })
      .catch((error) => resolve({ ok: false, status: 0, error: String(error?.message || error) }))
      .finally(() => clearTimeout(timer))
  })
}


function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 找到监听本端口的进程（Windows netstat），没有则 0。 */
function findListenerPid(port) {
  return new Promise((resolve) => {
    execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true }, (error, stdout) => {
      if (error) return resolve(0)
      for (const line of String(stdout).split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/)
        if (cols.length < 5) continue
        const state = cols[3]
        const pid = Number(cols[4])
        if (state === 'LISTENING' && cols[1] && cols[1].endsWith(`:${port}`) && pid > 0) return resolve(pid)
      }
      resolve(0)
    })
  })
}

function killPid(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
  })
}

export class LlamaServer {
  constructor(config, options = {}) {
    this.config = config
    this.log = options.log || (() => {})
    this.child = null
    this.pid = null
    this.model = null
    this.status = 'stopped'
    this.startedAt = 0
    this.loadMs = 0
    this.lastUsed = 0
    this.lastError = ''
    this.port = config.llama.port
    this.host = config.llama.host
    this.starting = null
    /** 本次启动实际使用的总上下文（按显存预算算出来的，可能小于 model.ctx） */
    this.ctx = null
    /** 状态文件里记录的旧 pid：只回收这个 pid，绝不杀其它占用端口的进程。 */
    this.stalePid = null
    /** 是否是 DSH 重启后从状态文件「接管」的进程（没有 child 句柄）。 */
    this.adopted = false
  }

  get baseUrl() {
    return `http://${this.host}:${this.port}`
  }

  get ready() {
    return this.status === 'ready' && (this.child !== null || this.pid !== null)
  }

  buildArgs(model, { withFlashAttn = true, ctx } = {}) {
    const llama = this.config.llama
    const args = [
      '-m',
      model.path,
      '--host',
      this.host,
      '--port',
      String(this.port),
      '-ngl',
      String(model.ngl ?? 99),
      '-c',
      String(ctx ?? model.ctx ?? 8192),
      '--parallel',
      String(model.parallel ?? 1),
      '--cont-batching',
      '--jinja',
      '--no-webui',
      '-a',
      'dsh-local-llm'
    ]
    if (withFlashAttn) args.push('-fa', 'on')
    // 量化 KV 依赖 flash-attn；回退重试（不带 -fa）时不能再用量化 KV，否则起不来
    if (llama.kvType && withFlashAttn) args.push('-ctk', String(llama.kvType), '-ctv', String(llama.kvType))
    if (Array.isArray(llama.extraArgs)) args.push(...llama.extraArgs)
    return args
  }

  async health() {
    return httpJson(`${this.baseUrl}/health`, {}, 1500)
  }

  /**
   * 接管 DSH 重启前已经在跑的 llama-server。
   * 只登记端口/pid/模型，不 spawn；stop() 仍能通过 pid 结束它。
   */
  adopt(state = {}) {
    const model = modelById(this.config, state.modelId) || null
    this.port = Number(state.port) || this.port
    this.pid = Number(state.pid) || null
    this.model = model
    this.status = 'ready'
    this.startedAt = Number(state.startedAt) || Date.now()
    this.loadMs = 0
    this.lastUsed = Date.now()
    this.lastError = ''
    this.ctx = Number(state.ctx) || model?.ctx || null
    this.adopted = true
    this.stalePid = null
    pushLog('adopt', `接管已有服务 pid=${this.pid} port=${this.port} model=${model?.id || '-'}`)
    return this
  }

  /** 探针确认进程已经不在：只清状态，不再 kill。 */
  detach(reason = 'unreachable') {
    pushLog('detach', `服务不可达，清理状态：${reason}`)
    this.child = null
    this.pid = null
    this.model = null
    this.status = 'stopped'
    this.ctx = null
    this.adopted = false
    this.lastError = reason
  }

  /** 启动并等待 /health 就绪；同一次启动过程复用同一个 Promise。 */
  async start(model, options = {}) {
    if (this.ready && this.model?.id === model.id) return this
    if (this.starting) return this.starting
    this.starting = this.#startInner(model, options).finally(() => {
      this.starting = null
    })
    return this.starting
  }

  async #startInner(model, options = {}) {
    if (this.child || this.pid) await this.stop({ reason: 'switch-model' })
    const bin = this.config.llama.bin
    if (!fs.existsSync(bin)) {
      const error = `找不到 llama-server：${bin}`
      this.lastError = error
      throw new Error(error)
    }
    if (!model?.path || !fs.existsSync(model.path)) {
      const error = `找不到模型文件：${model?.path || '(空)'}`
      this.lastError = error
      throw new Error(error)
    }

    await this.#reapStaleListener()

    const attempts = options.noFlashAttn ? [false] : [true, false]
    let lastError = ''
    for (const withFlashAttn of attempts) {
      try {
        await this.#spawnOnce(model, withFlashAttn, options.ctx)
        return this
      } catch (error) {
        lastError = String(error?.message || error)
        pushLog('start', `启动失败（flash-attn=${withFlashAttn}）：${lastError}`)
        await this.stop({ reason: 'start-failed' })
      }
    }
    this.status = 'error'
    this.lastError = lastError
    throw new Error(lastError || 'llama-server 启动失败')
  }

  /**
   * 端口上可能残留上次崩溃/被强杀的 llama-server（占着端口会让新进程 EADDRINUSE）。
   * 只回收“正在监听我们专用端口”的进程，不影响其它服务。
   */
  async #reapStaleListener() {
    const pid = await findListenerPid(this.port)
    if (!pid) return
    if (pid === this.pid) return
    // 只回收状态文件里记录的旧进程；端口被别的程序占用时换端口，绝不误杀。
    if (this.stalePid && Number(this.stalePid) === Number(pid)) {
      pushLog('reap', `端口 ${this.port} 上是上次残留的 pid=${pid}，回收`)
      await killPid(pid)
      this.stalePid = null
      for (let i = 0; i < 20; i++) {
        if (!(await findListenerPid(this.port))) return
        await sleep(150)
      }
    }
    pushLog('reap', `端口 ${this.port} 被 pid=${pid} 占用，换端口重试`)
    throw Object.assign(new Error(`端口 ${this.port} 已被 pid=${pid} 占用`), { code: 'EADDRINUSE' })
  }

  async #spawnOnce(model, withFlashAttn, ctx) {
    const bin = this.config.llama.bin
    const args = this.buildArgs(model, { withFlashAttn, ctx })
    this.ctx = ctx ?? model.ctx ?? null
    this.status = 'loading'
    this.model = model
    this.lastError = ''
    pushLog('spawn', `${bin} ${args.join(' ')}`)

    const child = spawn(bin, args, {
      cwd: path.dirname(bin),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    this.child = child
    this.pid = child.pid
    this.startedAt = Date.now()

    let stderrTail = ''
    const onData = (chunk) => {
      const text = String(chunk)
      pushLog('llama', text.trim())
      stderrTail = (stderrTail + text).slice(-4000)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('exit', (code, signal) => {
      pushLog('exit', `code=${code} signal=${signal}`)
      if (this.child === child) {
        this.child = null
        this.pid = null
        this.status = 'stopped'
        if (code && code !== 0) this.lastError = `llama-server 退出（code ${code}）：${stderrTail.slice(-600)}`
      }
    })

    const deadline = Date.now() + (this.config.llama.startTimeoutMs || 180000)
    while (Date.now() < deadline) {
      if (!this.child) throw new Error(`llama-server 提前退出：${stderrTail.slice(-800) || '无输出'}`)
      const res = await this.health()
      if (res.ok) {
        // 端口上回答 /health 的必须是我们刚拉起的这个子进程，否则就是上一次残留的
        // llama-server（参数/上下文都不同，继续用会得到 400 上下文超限）。
        const owner = await findListenerPid(this.port)
        if (owner && child.pid && owner !== child.pid) {
          if (this.stalePid && Number(this.stalePid) === Number(owner)) {
            pushLog('reap', `端口 ${this.port} 被上次残留 pid=${owner} 占用，回收后重启`)
            await killPid(owner)
            this.stalePid = null
            await sleep(300)
            continue
          }
          throw Object.assign(new Error(`端口 ${this.port} 被 pid=${owner} 占用`), { code: 'EADDRINUSE' })
        }
        this.status = 'ready'
        this.loadMs = Date.now() - this.startedAt
        this.lastUsed = Date.now()
        pushLog('ready', `model=${model.id} loadMs=${this.loadMs}`)
        this.log(`llama-server 就绪：${model.id}，耗时 ${(this.loadMs / 1000).toFixed(1)}s`)
        return
      }
      if (res.status && res.status !== 503 && res.status !== 200) {
        throw new Error(`/health 返回 ${res.status}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    throw new Error(`llama-server 启动超时（${Math.round((this.config.llama.startTimeoutMs || 0) / 1000)}s）`)
  }

  /** 停止进程并尽量确认退出。 */
  async stop(options = {}) {
    const child = this.child
    const pid = Number(this.pid || child?.pid) || 0
    if (!child && !pid) {
      this.status = 'stopped'
      this.model = null
      this.adopted = false
      return
    }
    this.status = 'stopping'
    pushLog('stop', `reason=${options.reason || 'manual'} pid=${pid} child=${Boolean(child)}`)
    if (child) {
      const exited = new Promise((resolve) => {
        child.once('exit', () => resolve(true))
        setTimeout(() => resolve(false), this.config.llama.stopTimeoutMs || 15000)
      })
      try {
        if (process.platform === 'win32') {
          await new Promise((resolve) => {
            execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve())
          })
        } else {
          child.kill('SIGTERM')
        }
      } catch (error) {
        pushLog('stop', `kill failed: ${error?.message || error}`)
      }
      const ok = await exited
      if (!ok) {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
        pushLog('stop', '强制结束')
      }
    } else {
      // 接管的进程没有 child 句柄，只能按 pid 杀，并轮询 /health 等端口释放。
      await killPid(pid)
      const deadline = Date.now() + (this.config.llama.stopTimeoutMs || 15000)
      while (Date.now() < deadline) {
        const res = await this.health()
        if (!res.ok) break
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    this.child = null
    this.pid = null
    this.model = null
    this.status = 'stopped'
    this.loadMs = 0
    this.ctx = null
    this.adopted = false
    this.stalePid = null
  }

  touch() {
    this.lastUsed = Date.now()
  }

  /** 轻量自检：进程已被外部杀掉/状态残留时把状态收敛回 stopped。 */
  reconcile() {
    // 接管的进程没有 child 句柄，不能仅凭 child 缺失就判死；交给探针 /health 决定。
    if (this.status === 'ready' && !this.child && !this.pid) {
      this.status = 'stopped'
      this.model = null
      return { repaired: true, reason: 'process-missing' }
    }
    if (this.status !== 'ready' && this.status !== 'loading' && this.model) {
      this.model = null
      return { repaired: true, reason: 'stale-model' }
    }
    return { repaired: false }
  }

  snapshot() {
    return {
      status: this.status,
      modelId: this.model?.id ?? null,
      pid: this.pid,
      port: this.port,
      adopted: this.adopted,
      ctx: this.ctx,
      loadMs: this.loadMs,
      lastUsed: this.lastUsed,
      lastError: this.lastError,
      baseUrl: this.baseUrl
    }
  }
}

export { httpJson }
