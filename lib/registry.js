/**
 * 模型注册表：让「模型自己」下载 GGUF 并把它加进本地模型清单。
 *
 * 设计原则：
 *  - 下载不阻塞工具调用：`start()` 立刻返回任务 id，下载在后台跑，
 *    模型（或用户）用 `status()` 查进度，这叫「模型监督下载」。
 *  - 支持断点续传（HTTP Range + .part 文件），断网/重启后接着下。
 *  - 支持 hf-mirror 的重定向链（301/302/307/308，最多 5 跳）。
 *  - 下载完先校验字节数（以及可选的 sha256），通过后才改名并注册，
 *    半截文件永远不会出现在模型清单里。
 *  - 注册后直接改内存里的 config.models（同一个对象被 adapter/broker 持有），
 *    所以模型列表立刻多一项，不用重启 DSH；同时写回 config.json 持久化。
 */

import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'

import { MODELS_DIR, ensureDirs, modelById, writeUserConfig } from './config.js'
import { clearPlanCache, probeMemory } from './vram.js'

const MAX_REDIRECTS = 5
const PROGRESS_INTERVAL_MS = 500
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/

function now() {
  return Date.now()
}

function humanBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function sanitizeId(raw) {
  const id = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return ID_PATTERN.test(id) ? id : ''
}

function idFromFilename(file) {
  const base = path.basename(String(file || 'model.gguf')).replace(/\.gguf$/i, '')
  return sanitizeId(base)
}

/** 解析 http(s) URL，跟随重定向，返回最终 response（GET 已发出）。 */
function openUrl(url, headers, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch (error) {
      reject(new Error(`下载地址不合法：${url}`))
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`只支持 http/https 下载：${parsed.protocol}`))
      return
    }
    const lib = parsed.protocol === 'https:' ? https : http
    const req = lib.get(
      parsed,
      {
        headers: { 'User-Agent': 'dsh-local-llm/0.3', ...headers },
        timeout: 30000
      },
      (res) => {
        const status = res.statusCode || 0
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume()
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error('重定向次数过多（超过 5 次）'))
            return
          }
          const next = new URL(res.headers.location, url).toString()
          resolve(openUrl(next, headers, redirects + 1))
          return
        }
        resolve(res)
      }
    )
    req.on('timeout', () => req.destroy(new Error('下载连接超时')))
    req.on('error', reject)
  })
}

function fileSize(file) {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/**
 * ModelRegistry
 *
 * options:
 *  - log: 日志函数
 *  - estimate: 估算显存的函数，默认调 llama-fit-params（测试里替换成常量）
 *  - modelsDir: 覆盖模型目录（测试用）
 */
export class ModelRegistry {
  constructor(config, options = {}) {
    this.config = config
    this.log = options.log || (() => {})
    this.modelsDir = options.modelsDir || MODELS_DIR
    this.estimate = options.estimate || ((specs) => this.#estimateByFit(specs))
    this.save = options.save || ((patch) => writeUserConfig(patch))
    this.taskMap = new Map()
    this.seq = 0
    this.active = null
  }

  /** 公开的模型清单（含文件是否存在）。 */
  models() {
    return (this.config.models || []).map((model) => ({
      id: model.id,
      name: model.name,
      path: model.path,
      weightsMb: model.weightsMb,
      vramMb: model.vramMb,
      ctx: model.ctx,
      parallel: model.parallel,
      exists: Boolean(model.path && fs.existsSync(model.path))
    }))
  }

  /** 所有下载任务（新的在前）。 */
  tasks() {
    return [...this.taskMap.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((task) => this.#publicTask(task))
  }

  task(taskId) {
    const task = this.taskMap.get(String(taskId || ''))
    return task ? this.#publicTask(task) : null
  }

  #publicTask(task) {
    const total = task.totalBytes || 0
    const received = task.receivedBytes || 0
    return {
      taskId: task.taskId,
      id: task.id,
      name: task.name,
      source: task.source,
      file: task.finalPath,
      state: task.state,
      receivedBytes: received,
      totalBytes: total,
      percent: total > 0 ? Math.min(100, Math.round((received / total) * 1000) / 10) : null,
      speedBps: task.speedBps || 0,
      etaMs: task.speedBps > 0 && total > received ? Math.round(((total - received) / task.speedBps) * 1000) : null,
      error: task.error || '',
      sha256: task.sha256 || '',
      createdAt: task.createdAt,
      finishedAt: task.finishedAt || null
    }
  }

  /**
   * 注册一个模型：
   *  - source 是 http(s) URL → 后台下载，立刻返回任务
   *  - source 是本机已有的 .gguf → 直接登记
   *
   * specs: { source, id?, name?, ctx?, parallel?, sha256?, maxTokens? }
   */
  async register(specs = {}) {
    const rawSources = Array.isArray(specs.sources) ? specs.sources : [specs.source]
    const sources = rawSources.map((value) => String(value || '').trim()).filter(Boolean)
    const source = sources[0]
    if (!source) throw Object.assign(new Error('缺少 source（GGUF 的 http(s) 链接或本机路径）'), { code: 'BAD_SOURCE' })

    const local = !/^https?:\/\//i.test(source)
    if (local) {
      const file = path.resolve(source)
      if (!fs.existsSync(file)) {
        throw Object.assign(new Error(`本机文件不存在：${file}`), { code: 'BAD_SOURCE' })
      }
      const localId = sanitizeId(specs.id) || idFromFilename(file)
      if (localId && modelById(this.config, localId) && !specs.overwrite) {
        throw Object.assign(new Error(`模型 id 已存在：${localId}（如要覆盖同名文件请传 overwrite=true）`), { code: 'ID_EXISTS' })
      }
      const entry = await this.#registerFile(file, specs)
      return { ok: true, state: 'done', model: entry, task: null }
    }

    if (this.config.registry?.enabled === false) {
      throw Object.assign(new Error('模型注册功能已在配置里关闭（registry.enabled=false）'), { code: 'DISABLED' })
    }

    const taskId = `dl-${++this.seq}`
    const id = sanitizeId(specs.id) || idFromFilename(source)
    if (!id) throw Object.assign(new Error('无法从链接推断模型 id，请显式传 id'), { code: 'BAD_ID' })

    const existing = modelById(this.config, id)
    if (existing && !specs.overwrite) {
      throw Object.assign(new Error(`模型 id 已存在：${id}（如要覆盖同名文件请传 overwrite=true）`), { code: 'ID_EXISTS' })
    }

    ensureDirs()
    try {
      fs.mkdirSync(this.modelsDir, { recursive: true })
    } catch {
      /* ignore */
    }
    const filename = path.basename(new URL(source).pathname) || `${id}.gguf`
    const finalPath = path.join(this.modelsDir, filename.endsWith('.gguf') ? filename : `${filename}.gguf`)
    const partPath = `${finalPath}.part`

    const task = {
      taskId,
      id,
      name: String(specs.name || id),
      source,
      sources,
      finalPath,
      partPath,
      state: 'queued',
      receivedBytes: fileSize(partPath),
      totalBytes: 0,
      speedBps: 0,
      error: '',
      /** 期望的 sha256（用户传入）；task.sha256 只存实际算出来的值 */
      expectedSha256: String(specs.sha256 || '').trim().toLowerCase(),
      sha256: '',
      createdAt: now(),
      specs
    }
    this.taskMap.set(taskId, task)
    this.#pump()
    return { ok: true, state: task.state, task: this.#publicTask(task), model: null }
  }

  /** 取消一个下载任务（已完成的不能取消）。 */
  cancel(taskId) {
    const task = this.taskMap.get(String(taskId || ''))
    if (!task) return { ok: false, error: '没有这个任务' }
    if (task.state === 'done') return { ok: false, error: '任务已完成，无需取消' }
    task.cancelled = true
    task.state = 'cancelled'
    task.finishedAt = now()
    task.stream?.destroy?.(new Error('已取消'))
    this.active = null
    this.#pump()
    return { ok: true, task: this.#publicTask(task) }
  }

  /** 恢复任务列表：进程重启后把 .part 文件登记成可续传任务。 */
  resumePending() {
    let files = []
    try {
      files = fs.readdirSync(this.modelsDir).filter((name) => name.endsWith('.gguf.part'))
    } catch {
      return []
    }
    for (const name of files) {
      const partPath = path.join(this.modelsDir, name)
      const id = idFromFilename(name.replace(/\.part$/, ''))
      if (!id) continue
      const taskId = `part-${++this.seq}`
      const task = {
        taskId,
        id,
        name: id,
        source: '',
        finalPath: partPath.replace(/\.part$/, ''),
        partPath,
        state: 'paused',
        receivedBytes: fileSize(partPath),
        totalBytes: 0,
        speedBps: 0,
        error: '',
        sha256: '',
        createdAt: now(),
        specs: { id }
      }
      this.taskMap.set(taskId, task)
    }
    return this.tasks()
  }

  #pump() {
    if (this.active) return
    const next = [...this.taskMap.values()].find((task) => task.state === 'queued')
    if (!next) return
    this.active = next
    this.#download(next)
      .catch((error) => {
        next.state = 'error'
        next.error = error?.message || String(error)
        next.finishedAt = now()
        this.log(`模型下载失败 ${next.id}：${next.error}`)
      })
      .finally(() => {
        if (this.active === next) this.active = null
        this.#pump()
      })
  }

  /**
   * 按 sources 顺序下载：官方源失败自动换镜像。
   * 换源时丢掉旧 .part（不同源的字节不可续传），避免把两份文件拼在一起。
   */
  async #download(task) {
    const sources = Array.isArray(task.sources) && task.sources.length ? task.sources : [task.source]
    const errors = []
    for (let index = 0; index < sources.length; index += 1) {
      task.source = sources[index]
      task.error = ''
      if (index > 0) {
        try {
          fs.rmSync(task.partPath, { force: true })
        } catch {
          /* ignore */
        }
        task.receivedBytes = 0
        task.totalBytes = 0
        task.sha256 = ''
        task.speedBps = 0
      }
      try {
        await this.#downloadOne(task)
        return
      } catch (error) {
        if (task.cancelled) throw error
        const host = (() => {
          try {
            return new URL(task.source).host
          } catch {
            return task.source
          }
        })()
        errors.push(`${host}：${error?.message || String(error)}`)
        if (index < sources.length - 1) {
          this.log(`下载源失败，切换镜像：${errors[errors.length - 1]}`)
          continue
        }
        throw new Error(`下载失败（已尝试 ${sources.length} 个源）：${errors.join('；')}`)
      }
    }
  }

  async #downloadOne(task) {
    task.state = 'downloading'
    task.startedAt = now()
    this.log(`开始下载模型 ${task.id}：${task.source}`)
    const partExists = fileSize(task.partPath)
    const headers = partExists > 0 ? { Range: `bytes=${partExists}-` } : {}
    const res = await openUrl(task.source, headers)

    if (res.statusCode === 416 && partExists > 0) {
      // 已经下完了
      res.resume()
      await this.#finalize(task)
      return
    }
    if (res.statusCode === 206) {
      const range = String(res.headers['content-range'] || '')
      const total = Number(range.split('/')[1]) || 0
      task.totalBytes = total
      task.receivedBytes = partExists
    } else if (res.statusCode === 200) {
      task.receivedBytes = 0
      task.totalBytes = Number(res.headers['content-length']) || 0
    } else {
      res.resume()
      throw new Error(`下载失败：HTTP ${res.statusCode}`)
    }

    const ws = fs.createWriteStream(task.partPath, { flags: task.receivedBytes > 0 ? 'a' : 'w' })
    task.stream = res
    const hash = crypto.createHash('sha256')
    if (task.receivedBytes > 0) {
      // 续传时先把已下载部分喂给 hash，保证 sha256 覆盖整个文件
      await new Promise((resolve, reject) => {
        const rs = fs.createReadStream(task.partPath)
        rs.on('data', (chunk) => hash.update(chunk))
        rs.on('end', resolve)
        rs.on('error', reject)
      })
      task.receivedBytes = fileSize(task.partPath)
    }

    let lastTick = now()
    let lastBytes = task.receivedBytes
    await new Promise((resolve, reject) => {
      res.on('data', (chunk) => {
        task.receivedBytes += chunk.length
        hash.update(chunk)
        const t = now()
        if (t - lastTick >= PROGRESS_INTERVAL_MS) {
          const seconds = (t - lastTick) / 1000
          task.speedBps = seconds > 0 ? Math.round((task.receivedBytes - lastBytes) / seconds) : 0
          lastTick = t
          lastBytes = task.receivedBytes
        }
        if (task.cancelled) {
          res.destroy(new Error('已取消'))
        }
      })
      res.on('error', reject)
      res.on('aborted', () => reject(new Error(`连接中断：已收到 ${task.receivedBytes} / ${task.totalBytes || '?'} 字节，保留 .part 可续传`)))
      ws.on('error', reject)
      ws.on('finish', resolve)
      res.pipe(ws)
    })

    if (res.complete === false) {
      throw new Error(`连接提前结束：已收到 ${task.receivedBytes} / ${task.totalBytes || '?'} 字节，保留 .part 可续传`)
    }
    task.sha256 = hash.digest('hex')
    task.speedBps = 0
    await this.#finalize(task)
  }

  async #finalize(task) {
    const size = fileSize(task.partPath)
    if (task.totalBytes > 0 && size !== task.totalBytes) {
      throw new Error(`下载不完整：${size} / ${task.totalBytes} 字节，保留 .part 可续传`)
    }
    const expectedSha = String(task.expectedSha256 || task.specs?.sha256 || '').trim().toLowerCase()
    if (expectedSha && task.sha256 && expectedSha !== task.sha256.toLowerCase()) {
      fs.rmSync(task.partPath, { force: true })
      throw new Error(`sha256 不匹配：期望 ${expectedSha}，实际 ${task.sha256}（文件已删除）`)
    }
    fs.renameSync(task.partPath, task.finalPath)
    const entry = await this.#registerFile(task.finalPath, {
      ...task.specs,
      id: task.id,
      name: task.name,
      sha256: task.sha256
    })
    task.state = 'done'
    task.finishedAt = now()
    task.receivedBytes = size
    task.totalBytes = size
    this.log(`模型已下载并注册：${entry.id}（${humanBytes(size)}）`)
    return entry
  }

  async #estimateByFit({ model, ctx }) {
    try {
      const plan = await probeMemory({ config: this.config, model, ctx })
      if (plan && Number.isFinite(plan.totalMb)) return { vramMb: Math.round(plan.totalMb), source: 'fit-params' }
    } catch {
      /* ignore */
    }
    return null
  }

  /** 把磁盘上的文件登记进配置与内存清单。 */
  async #registerFile(file, specs) {
    const size = fileSize(file)
    if (!size) throw new Error(`文件为空或不可读：${file}`)
    const id = sanitizeId(specs.id) || idFromFilename(file)
    if (!id) throw new Error('无法推断模型 id，请显式传 id')
    const weightsMb = Math.round(size / 1024 / 1024)
    const ctx = Math.max(2048, Math.floor(Number(specs.ctx) || Number(this.config.models?.[0]?.ctx) || 196608))
    const parallel = Math.max(1, Math.floor(Number(specs.parallel) || 2))
    let vramMb = 0
    try {
      const estimated = await this.estimate({ id, path: file, weightsMb, ctx, parallel, config: this.config })
      vramMb = Math.round(Number(estimated?.vramMb) || 0)
    } catch {
      /* ignore */
    }
    if (!vramMb) vramMb = weightsMb + 1800

    const entry = {
      id,
      name: String(specs.name || id),
      path: file,
      weightsMb,
      vramMb,
      ctx,
      parallel,
      ngl: 99,
      maxTokens: Math.max(256, Math.floor(Number(specs.maxTokens) || 2048)),
      thinking: specs.thinking === true,
      sha256: specs.sha256 || ''
    }
    this.#replaceModel(entry)
    clearPlanCache()
    this.save({ models: this.config.models })
    return entry
  }

  /**
   * 把一个模型从本地清单里移除。
   * deleteFile=true 时连 GGUF 一起删掉；默认只解除注册。
   */
  remove(modelId, { deleteFile = false } = {}) {
    const id = String(modelId || '').trim()
    const index = (this.config.models || []).findIndex((m) => m.id === id)
    if (index < 0) {
      const error = new Error(`未知的本地模型 id：${id || '(空)'}。可用：${this.config.models.map((m) => m.id).join(', ')}`)
      error.code = 'MODEL_NOT_FOUND'
      throw error
    }
    const [entry] = this.config.models.splice(index, 1)
    clearPlanCache()
    this.save({ models: this.config.models })
    let deletedBytes = 0
    if (deleteFile && entry.path && fs.existsSync(entry.path)) {
      try {
        deletedBytes = fs.statSync(entry.path).size
        fs.rmSync(entry.path, { force: true })
      } catch (error) {
        this.log(`删除模型文件失败：${entry.path}（${error.message}）`)
      }
    }
    return { removed: entry.id, deletedBytes, models: this.models() }
  }

  /** 就地改 config.models（保持引用不变，adapter/broker 立刻看到）。 */
  #replaceModel(entry) {
    if (!Array.isArray(this.config.models)) this.config.models = []
    const index = this.config.models.findIndex((m) => m.id === entry.id)
    if (index >= 0) this.config.models.splice(index, 1, { ...this.config.models[index], ...entry })
    else this.config.models.push(entry)
  }
}

export { humanBytes, sanitizeId, idFromFilename }
