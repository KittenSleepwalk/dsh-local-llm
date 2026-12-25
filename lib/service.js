/**
 * 本地模型服务生命周期：端口探测、状态文件、探针。
 *
 * 设计约束（来自用户）：
 *  - DSH 启动时**不**拉起 llama-server；只允许读状态文件探针。
 *  - 端口默认用冷门端口；被占用时按 +1 / -1 顺序找空闲端口。
 *  - 必须先写状态文件保存新端口，再用新端口启动；这样 DSH 重启后探针
 *    读文件就能命中换过的端口。
 *  - 状态文件写入必须原子，避免探针读到半截 JSON。
 */

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

import { RUNTIME_DIR, STATE_FILE, modelById } from './config.js'
import { httpJson } from './llama.js'

const STATE_VERSION = 1
const PORT_OFFSETS = (() => {
  const list = [0]
  for (let i = 1; i <= 24; i += 1) list.push(i, -i)
  return list
})()

function now() {
  return Date.now()
}

function normalizePath(value) {
  return path.resolve(String(value || '')).toLowerCase()
}

/** 读取状态文件；不存在/损坏返回 null。 */
export function readServiceState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8')
    const state = JSON.parse(raw)
    if (!state || typeof state !== 'object') return null
    return state
  } catch {
    return null
  }
}

/** 原子写状态文件（先写同目录临时文件，再 rename）。 */
export function writeServiceState(partial) {
  const previous = readServiceState() || {}
  const next = {
    version: STATE_VERSION,
    running: false,
    status: 'stopped',
    port: null,
    pid: null,
    modelId: null,
    startedAt: null,
    error: null,
    ...previous,
    ...partial,
    updatedAt: now()
  }
  try {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true })
    const tmp = path.join(RUNTIME_DIR, `.state-${process.pid}-${Date.now()}.tmp`)
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    try {
      fs.renameSync(tmp, STATE_FILE)
    } catch {
      // Windows 上目标存在时 rename 偶尔会失败，退回直接覆盖。
      fs.writeFileSync(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* ignore */
      }
    }
  } catch (error) {
    // 状态文件写不了不应该让启动失败；探针退化为端口探测。
    try {
      console.warn(`[dsh-local-llm] 写状态文件失败：${error?.message || error}`)
    } catch {
      /* ignore */
    }
  }
  return next
}

/** 标记服务已停止（保留 port 便于诊断）。 */
export function markServiceStopped(port) {
  return writeServiceState({
    running: false,
    status: 'stopped',
    port: port ?? readServiceState()?.port ?? null,
    pid: null,
    startedAt: null,
    error: null
  })
}

export function isPidAlive(pid) {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return false
  try {
    process.kill(value, 0)
    return true
  } catch {
    return false
  }
}

/** 端口是否可绑定（只测 127.0.0.1）。 */
export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true))
    })
  })
}

/**
 * 按「首选端口 → +1 → -1 → +2 → -2 …」找空闲端口。
 * 不写状态文件；调用方必须在 spawn 之前先写。
 */
export async function pickPort(config, options = {}) {
  const preferred = Number(config?.llama?.port) || 18971
  const host = config?.llama?.host || '127.0.0.1'
  const exclude = new Set(
    (options.exclude || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
  )
  for (const offset of PORT_OFFSETS) {
    const candidate = preferred + offset
    if (candidate < 1024 || candidate > 65535) continue
    if (exclude.has(candidate)) continue
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(candidate, host)) return candidate
  }
  return null
}

function modelPathMatches(config, modelPath) {
  if (!modelPath) return null
  const wanted = normalizePath(modelPath)
  return (config.models || []).some((model) => normalizePath(model.path) === wanted)
}

/**
 * 探针：读状态文件 → 用文件里的端口请求 /health 与 /props。
 * 返回 running 表示「确实有我们的 llama-server 在这个端口服务」。
 */
export async function probeService(config, options = {}) {
  const state = readServiceState()
  if (!state?.port) {
    return { running: false, status: 'stopped', port: null, pid: null, modelId: null }
  }
  const host = config?.llama?.host || '127.0.0.1'
  const port = Number(state.port)
  const timeoutMs = options.timeoutMs || 900
  const health = await httpJson(`http://${host}:${port}/health`, {}, timeoutMs)
  const age = now() - Number(state.updatedAt || 0)
  const startingTooLong = age > (Number(config?.llama?.startTimeoutMs) || 180000) + 15000

  if (!health.ok) {
    if (state.status === 'starting' && !startingTooLong) {
      return { running: false, status: 'starting', port, pid: state.pid ?? null, modelId: state.modelId ?? null }
    }
    return {
      running: false,
      status: 'stopped',
      port,
      pid: state.pid ?? null,
      modelId: state.modelId ?? null,
      stale: true
    }
  }

  // /props 能拿到 model_path；必须确认端口上跑的确实是我们的模型，避免误认。
  // 只回 /health 的外来 HTTP 服务（或 /props 404）不能算命中，否则会误报绿灯。
  const props = await httpJson(`http://${host}:${port}/props`, {}, timeoutMs)
  const modelPath = props?.body?.model_path || props?.body?.default_generation_settings?.model_path || ''
  const matched = props?.ok === true && modelPathMatches(config, modelPath) === true
  if (!matched) {
    return { running: false, status: 'stale', port, pid: state.pid ?? null, modelId: null, foreign: true }
  }

  return {
    running: true,
    status: 'ready',
    port,
    pid: state.pid ?? null,
    modelId: state.modelId ?? null,
    startedAt: state.startedAt ?? null,
    baseUrl: `http://${host}:${port}`
  }
}

export function serviceSnapshot(state) {
  return {
    running: Boolean(state?.running),
    status: state?.status || 'stopped',
    port: state?.port ?? null,
    modelId: state?.modelId ?? null,
    pid: state?.pid ?? null
  }
}

export { STATE_FILE }
