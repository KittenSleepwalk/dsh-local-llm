/**
 * 两个 HTTP 表面：
 *  1. broker 端口（默认 127.0.0.1:18923）：OpenAI 兼容，供外部工具/脚本直接使用。
 *     GET  /health, GET /v1/models, POST /v1/chat/completions,
 *     GET  /admin/status, POST /admin/unload, POST /admin/load
 *  2. DSH webServer 前缀（/dsh-local-llm/api）：设置页按钮用。
 *     GET  /state, POST /unload, POST /load, POST /gpu
 */

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { API_PATH, modelById, readUserConfig, writeUserConfig } from './config.js'
import { sampleGpu } from './gpu.js'
import { clearPlanCache, planForModel } from './vram.js'
import {
  candidateById,
  candidateFilePath,
  candidateInstallPrompt,
  candidateInstallSpec,
  candidateInstalled,
  candidatesFor
} from './candidates.js'

const MAX_BODY_BYTES = 8 * 1024 * 1024
const UI_ASSET_DIR = fileURLToPath(new URL('../assets/ui/', import.meta.url))
const UI_ASSETS = {
  'logo-emblem': 'logo-emblem.png',
  'logo-sigil-line': 'logo-sigil-line.png',
  'logo-sigil-flame': 'logo-sigil-flame.png'
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0)
}

async function readJson(req) {
  const buffer = await readBody(req)
  if (!buffer.length) return {}
  return JSON.parse(buffer.toString('utf8'))
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(text)
}

/** 常驻 broker HTTP 服务（DSH 启动时拉起，DSH 退出时关闭）。 */
export function startBrokerServer(broker, config, log) {
  const { host, port } = config.broker
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${host}:${port}`)
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    const method = (req.method || 'GET').toUpperCase()
    try {
      if (method === 'GET' && (pathname === '/health' || pathname === '/')) {
        return sendJson(res, 200, {
          ok: true,
          service: 'dsh-local-llm',
          model: broker.server.model?.id ?? null,
          status: broker.server.status
        })
      }
      if (method === 'GET' && pathname === '/v1/models') {
        const installed = broker.installedModels?.() || config.models
        return sendJson(res, 200, {
          object: 'list',
          data: installed.map((model) => ({
            id: model.id,
            object: 'model',
            owned_by: 'local',
            name: model.name
          }))
        })
      }
      if (method === 'GET' && pathname === '/admin/status') {
        return sendJson(res, 200, { ok: true, ...broker.status(), gpu: await sampleGpu(config) })
      }
      if (method === 'POST' && pathname === '/admin/unload') {
        const result = await broker.unloadNow('http-admin')
        return sendJson(res, 200, { ok: true, ...result, status: broker.status() })
      }
      if (method === 'POST' && pathname === '/admin/load') {
        const body = await readJson(req).catch(() => ({}))
        const result = await broker.startService(body.model)
        if (result.error) return sendJson(res, 409, { ok: false, ...result.error })
        return sendJson(res, 200, { ok: true, modelId: result.model.id, status: broker.status() })
      }
      if (method === 'POST' && pathname === '/v1/chat/completions') {
        const body = await readJson(req)
        const decision = await broker.ensureForRequest(body.model)
        if (decision.error) {
          return sendJson(res, 409, {
            error: { message: decision.error.message, type: 'local_llm_unavailable', code: decision.error.code }
          })
        }
        const release = await broker.acquire().catch((error) => {
          sendJson(res, 429, { error: { message: String(error.message || error), code: error.code } })
          return null
        })
        if (!release) return
        try {
          const upstream = await fetch(`${broker.server.baseUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, model: decision.model.id })
          })
          res.writeHead(upstream.status, {
            'Content-Type': upstream.headers.get('content-type') || 'application/json',
            'Cache-Control': 'no-store'
          })
          if (upstream.body) {
            for await (const chunk of upstream.body) res.write(chunk)
          }
          res.end()
        } finally {
          release()
        }
        return
      }
      return sendText(res, 404, 'not found')
    } catch (error) {
      log(`broker HTTP 处理失败：${error?.message || error}`)
      return sendJson(res, 500, { error: { message: String(error?.message || error) } })
    }
  })

  return new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        log(`broker 端口 ${port} 已被占用，跳过常驻 HTTP 服务（模型调用不受影响）`)
        resolve(null)
        return
      }
      reject(error)
    })
    server.listen(port, host, () => {
      log(`本地模型服务已就绪：http://${host}:${port}（OpenAI 兼容 /v1/chat/completions）`)
      resolve(server)
    })
  })
}

/** 设置页 API（挂在 DSH webServer 上）。 */
export function registerPluginApi(ctx, broker, config, log, registry, deps = {}) {
  const handler = async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const route = url.pathname.slice(API_PATH.length).replace(/\/+$/, '') || '/'
    const method = (req.method || 'GET').toUpperCase()
    try {
      if (method === 'GET' && (route === '/' || route === '/state')) {
        const gpu = await sampleGpu(config)
        return sendJson(res, 200, {
          ok: true,
          ...broker.status(),
          gpu,
          config: publicConfig(config, broker),
          models: registry?.models?.() || [],
          candidates: candidatesFor(config.models || []),
          downloads: registry?.tasks?.() || []
        })
      }
      if (method === 'GET' && route === '/gpu') {
        return sendJson(res, 200, { ok: true, gpu: await sampleGpu(config) })
      }
      // 设置页 UI 徽记：只接受固定白名单，不拼接用户输入路径。
      if (method === 'GET' && route === '/ui-asset') {
        const name = url.searchParams.get('name') || ''
        if (!Object.prototype.hasOwnProperty.call(UI_ASSETS, name)) return sendText(res, 404, 'not found')
        let data
        try {
          data = fs.readFileSync(path.join(UI_ASSET_DIR, UI_ASSETS[name]))
        } catch {
          return sendText(res, 404, 'not found')
        }
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': data.length,
          'Cache-Control': 'public, max-age=86400, immutable'
        })
        res.end(data)
        return
      }
      // 手动开关：读服务状态（只探针，不启动）
      if (method === 'GET' && route === '/service/state') {
        return sendJson(res, 200, { ok: true, service: await broker.serviceState({ fresh: true }), state: broker.status() })
      }
      // 手动开关：启动本地模型服务
      if (method === 'POST' && route === '/service/start') {
        const body = await readJson(req).catch(() => ({}))
        const result = await broker.startService(body.model)
        if (result.error) return sendJson(res, 409, { ok: false, error: result.error, service: await broker.serviceState() })
        return sendJson(res, 200, {
          ok: true,
          modelId: result.model?.id ?? null,
          reused: result.reused === true,
          service: await broker.serviceState({ fresh: true }),
          state: broker.status()
        })
      }
      // 手动开关：关闭本地模型服务（正在生成时拒绝）
      if (method === 'POST' && route === '/service/stop') {
        const result = await broker.stopService('settings-toggle')
        if (result.error) return sendJson(res, 409, { ok: false, error: result.error, service: await broker.serviceState() })
        return sendJson(res, 200, { ok: true, service: await broker.serviceState({ fresh: true }), state: broker.status() })
      }
      if (method === 'POST' && route === '/unload') {
        const result = await broker.stopService('settings-button')
        if (result.error) return sendJson(res, 409, { ok: false, error: result.error, state: broker.status() })
        return sendJson(res, 200, { ok: true, ...result, service: await broker.serviceState({ fresh: true }), state: broker.status() })
      }
      if (method === 'POST' && route === '/load') {
        const body = await readJson(req).catch(() => ({}))
        const result = await broker.startService(body.model)
        if (result.error) return sendJson(res, 409, { ok: false, error: result.error })
        return sendJson(res, 200, {
          ok: true,
          modelId: result.model?.id ?? null,
          service: await broker.serviceState({ fresh: true }),
          state: broker.status()
        })
      }
      // 显存预算 → 上下文长度（只算不生效，供设置页预览）
      if ((method === 'GET' || method === 'POST') && route === '/plan') {
        const body = method === 'POST' ? await readJson(req).catch(() => ({})) : {}
        const budgetRaw = body.budgetMb ?? url.searchParams.get('budgetMb')
        const budgetMb = Math.round(Number(budgetRaw))
        const modelId =
          body.modelId ||
          url.searchParams.get('modelId') ||
          broker.server.model?.id ||
          broker.installedModels?.()[0]?.id
        const model = modelById(config, modelId)
        if (!model) return sendJson(res, 404, { ok: false, error: `未知模型：${modelId}` })
        if (!Number.isFinite(budgetMb) || budgetMb <= 0) {
          return sendJson(res, 400, { ok: false, error: 'budgetMb 必须是大于 0 的整数（单位 MB）' })
        }
        const plan = await planForModel({ config, model, budgetMb })
        const warning =
          plan.ok && plan.ctxSlot < 64000
            ? `每槽只有 ${plan.ctxSlot} token：桌面版 DSH 的系统提示+工具 schema 约 60k token，第一句话就可能超上下文；建议把预算提到能给出 64k/槽 以上。`
            : null
        return sendJson(res, 200, {
          ok: plan.ok,
          modelId,
          plan,
          warning,
          hint: plan.ok
            ? `每槽 ${plan.ctxSlot} token，预计占用 ${plan.totalMb}MB（权重 ${plan.modelMb} + 上下文 ${plan.kvMb} + 计算 ${plan.computeMb}）`
            : plan.message
        })
      }
      // 模型清单（含文件是否存在）
      if (method === 'GET' && route === '/models') {
        return sendJson(res, 200, { ok: true, models: registry?.models?.() || [], downloads: registry?.tasks?.() || [] })
      }
      // 下载任务进度
      if (method === 'GET' && route === '/downloads') {
        const taskId = url.searchParams.get('taskId')
        return sendJson(res, 200, {
          ok: true,
          tasks: taskId ? [registry?.task?.(taskId)].filter(Boolean) : registry?.tasks?.() || []
        })
      }
      // 取消下载
      if (method === 'POST' && route === '/downloads/cancel') {
        const body = await readJson(req).catch(() => ({}))
        const result = registry?.cancel?.(body.taskId) || { ok: false, error: '注册表未启用' }
        return sendJson(res, result.ok ? 200 : 400, result)
      }
      // 设置页「模型候选列表」：固定候选 + 是否已安装
      if (method === 'GET' && route === '/candidates') {
        return sendJson(res, 200, {
          ok: true,
          candidates: candidatesFor(config.models || []),
          downloads: registry?.tasks?.() || []
        })
      }
      // 点「安装」：后台下载，官方源失败自动走 hf-mirror
      if (method === 'POST' && route === '/candidates/install') {
        if (!registry) return sendJson(res, 503, { ok: false, error: '模型注册未启用' })
        const body = await readJson(req).catch(() => ({}))
        const candidate = candidateById(body.candidateId || body.id)
        if (!candidate) return sendJson(res, 404, { ok: false, error: `未知候选：${body.candidateId || body.id || '(空)'}` })
        if (candidateInstalled(candidate, config.models || [])) {
          return sendJson(res, 409, {
            ok: false,
            error: `已安装：${candidate.name}`,
            candidateId: candidate.id,
            installPrompt: candidateInstallPrompt(candidate)
          })
        }
        const running = (registry.tasks?.() || []).find(
          (task) => task.id === candidate.id && (task.state === 'queued' || task.state === 'downloading')
        )
        if (running) return sendJson(res, 200, { ok: true, candidateId: candidate.id, task: running, reused: true })
        try {
          // 同一份权重可能已下载过（例如 4B Q5 已存在），只是上下文档位不同：
          // 直接登记本地文件，不重复拉 3GB。
          const file = candidateFilePath(candidate)
          const hadFile = fs.existsSync(file)
          const spec = hadFile
            ? { ...candidateInstallSpec(candidate), source: file, sources: undefined }
            : candidateInstallSpec(candidate)
          const result = await registry.register(spec)
          return sendJson(res, 200, {
            ok: true,
            candidateId: candidate.id,
            task: result.task,
            model: result.model,
            reusedFile: hadFile,
            installPrompt: candidateInstallPrompt(candidate)
          })
        } catch (error) {
          return sendJson(res, 500, {
            ok: false,
            error: error?.message || String(error),
            candidateId: candidate.id,
            installPrompt: candidateInstallPrompt(candidate, error?.message || String(error))
          })
        }
      }
      // 注册/下载模型（给模型自己用的接口；设置页不放输入框）
      if (method === 'POST' && route === '/models/register') {
        const body = await readJson(req).catch(() => ({}))
        if (!registry) return sendJson(res, 503, { ok: false, error: '模型注册未启用' })
        try {
          const result = await registry.register(body || {})
          return sendJson(res, 200, result)
        } catch (error) {
          const code = error?.code
          if (code === 'BAD_SOURCE' || code === 'BAD_ID') return sendJson(res, 400, { ok: false, error: error.message })
          if (code === 'ID_EXISTS') return sendJson(res, 409, { ok: false, error: error.message })
          return sendJson(res, 500, { ok: false, error: error?.message || String(error) })
        }
      }
      // 移除一个本地模型（兜底模型会随模型更新而变动）
      if (method === 'POST' && route === '/models/remove') {
        const body = await readJson(req).catch(() => ({}))
        if (!registry) return sendJson(res, 503, { ok: false, error: '模型注册未启用' })
        try {
          return sendJson(res, 200, registry.remove(body?.modelId, { deleteFile: body?.deleteFile === true }))
        } catch (error) {
          const code = error?.code
          if (code === 'MODEL_NOT_FOUND') return sendJson(res, 404, { ok: false, error: error.message })
          return sendJson(res, 500, { ok: false, error: error?.message || String(error) })
        }
      }
      // 保存某个模型的预算（按模型独立）并立即按新预算重载
      if (method === 'POST' && route === '/apply') {
        const body = await readJson(req).catch(() => ({}))
        const budgetMb = Math.round(Number(body.budgetMb))
        if (!Number.isFinite(budgetMb) || budgetMb < 0) {
          return sendJson(res, 400, { ok: false, error: 'budgetMb 必须是 >= 0 的整数（MB，0 = 该模型自动）' })
        }
        const modelId = body.modelId || broker.server.model?.id || broker.installedModels?.()[0]?.id
        const model = modelById(config, modelId)
        if (!model) return sendJson(res, 404, { ok: false, error: `未知模型：${modelId}` })
        if (budgetMb > 0) {
          const plan = await planForModel({ config, model, budgetMb })
          if (!plan.ok) return sendJson(res, 409, { ok: false, error: plan.message, plan })
        }
        const budgets = { ...(readUserConfig().context?.budgets || {}), [modelId]: budgetMb }
        writeUserConfig({ context: { budgets } })
        config.context = { ...(config.context || {}), budgets }
        if (broker.config?.context) broker.config.context.budgets = budgets
        clearPlanCache()
        const wasLoaded = broker.server.model?.id === modelId && broker.server.status === 'ready'
        await broker.unloadNow('budget-changed')
        if (!wasLoaded) {
          return sendJson(res, 200, {
            ok: true,
            budgetMb,
            modelId,
            applied: false,
            note: '预算已保存；这个模型当前没在显存里，下次用到时按新预算加载',
            state: broker.status()
          })
        }
        // 预算重载属于「服务已经开着」的维护动作，走 startService 而不是 ensureForRequest。
        const result = await broker.startService(modelId)
        if (result.error) return sendJson(res, 409, { ok: false, error: result.error, state: broker.status() })
        return sendJson(res, 200, {
          ok: true,
          budgetMb,
          modelId,
          applied: true,
          plan: result.plan || null,
          state: broker.status()
        })
      }
      // 可作复核用的远端模型（local 永不出现在这里）
      if (method === 'GET' && route === '/review/models') {
        let models = []
        let error = null
        try {
          models = (await deps.listReviewModels?.()) || []
        } catch (e) {
          error = String(e?.message || e)
        }
        return sendJson(res, 200, { ok: true, models, error, target: deps.reviewTarget?.() || null })
      }
      // 手动复核：把某条回答发给远端大模型
      if (method === 'POST' && route === '/review') {
        const body = await readJson(req).catch(() => ({}))
        if (typeof deps.review !== 'function') return sendJson(res, 503, { ok: false, error: '复核功能未就绪' })
        let answer = String(body.text || '')
        let question = String(body.question || '')
        if (!answer && body.sessionId) {
          const found = await deps.readAnswer?.(body.sessionId, body.messageId)
          if (found) {
            answer = found.answer
            question = question || found.question
          }
        }
        if (!answer.trim()) return sendJson(res, 400, { ok: false, error: '没有找到要复核的回答（传 text 或 sessionId+messageId）' })
        const result = await deps.review({ question, answer, provider: body.provider, model: body.model })
        if (!result?.ok) {
          const code = result?.error === 'NOT_CONFIGURED' ? 409 : 502
          return sendJson(res, code, { ok: false, error: result?.error || 'FAILED', message: result?.message || '检查设置里是否选了复核模型' })
        }
        return sendJson(res, 200, { ok: true, result })
      }
      // 保存复核开关与复核模型（用户可以随时换模型，模型列表会变）
      if (method === 'POST' && route === '/review/config') {
        const body = await readJson(req).catch(() => ({}))
        const provider = String(body.provider || '')
        const model = String(body.model || '')
        const auto = Boolean(body.auto)
        if (provider === 'local') return sendJson(res, 400, { ok: false, error: '不能用 local 模型复核 local 模型（起不到独立校验作用）' })
        if ((provider && !model) || (!provider && model)) {
          return sendJson(res, 400, { ok: false, error: 'provider 和 model 要么都选，要么都清空' })
        }
        const next = { review: { auto, provider, model } }
        writeUserConfig(next)
        config.review = { ...(config.review || {}), auto, provider, model }
        if (broker.config) broker.config.review = config.review
        log(`API 复核配置：auto=${auto} target=${provider || '-'}/${model || '-'}`)
        return sendJson(res, 200, { ok: true, review: config.review, target: deps.reviewTarget?.() || null })
      }
      return sendText(res, 404, 'not found')
    } catch (error) {
      log(`设置页 API 处理失败：${error?.message || error}`)
      return sendJson(res, 500, { ok: false, error: String(error?.message || error) })
    }
  }
  return ctx.webServer.register({ kind: 'prefix', path: API_PATH, handler })
}

/**
 * 把设置页 API 挂到 DSH 的 webServer 上。
 *
 * webCtx 有两种来源，形状不同，必须归一化成「服务 + 宿主 ctx」：
 *  - `ctx.inject(['webServer'], cb)` 的 cb 参数：插件上下文，有 `effect`/`webServer`；
 *  - `ctx.get('webServer')` 的返回值：webServer 服务本身，**只有** `register`。
 *
 * 不要用 `ctx.reflect.get('webServer')` 去猜服务。cordis 4 的实现是
 * `_getImpl(name, strict = true)`：先按 `ctx[isolate][name]` 找 impl，找不到就返回
 * undefined；`strict` 时还要求「提供方 fiber 已 active」。所以
 *  - 服务还没 provide 时，strict 与否都是 undefined；
 *  - strict=false 能拿到的是可能尚未 listen 的半成品；
 *  - 它是「一次性快照」，服务换实例时不会通知、也不会重挂路由。
 * 结论：reflect.get 不适合当探测手段；等服务只有 inject 一条可靠路。
 */
export function mountPluginApi(ctx, webCtx, broker, config, log, registry, deps = {}) {
  const host = typeof webCtx?.effect === 'function' ? webCtx : null
  // 注入上下文路径：直接把上下文交给 registerPluginApi，让
  // `ctx.webServer.register` 走 cordis 的 traceable 代理。
  // 不要把 webServer 服务抽出来再调 `.register`：代理会丢 receiver，
  // 抛 `cannot get property "register" without inject`。
  if (host) {
    let available = false
    try {
      available = Boolean(host.webServer)
    } catch {
      /* 注入上下文还没拿到 webServer：走下面的 ctx.get 兜底 */
    }
    if (available) {
      return host.effect(
        () => registerPluginApi(host, broker, config, log, registry, deps),
        'dsh-local-llm: settings-api'
      )
    }
  }
  // 兜底路径：webCtx 本身就是 webServer 服务（没有 effect），
  // 或只有 ctx.get('webServer') 可用。
  const service = resolveWebServer(webCtx, null, ctx)
  if (!service) throw new Error('webServer 服务不可用（没有 register）')
  const owner = ctx
  if (!owner || typeof owner.effect !== 'function') throw new Error('挂载 webServer 路由需要 ctx.effect')
  return owner.effect(
    () => registerPluginApi({ webServer: service }, broker, config, log, registry, deps),
    'dsh-local-llm: settings-api'
  )
}

/**
 * 从「注入上下文」或「服务本体」里取出可用的 webServer；取不到返回 null。
 *
 * 顺序：服务本体 → 宿主 ctx 上的 `webServer` → `ctx.get('webServer')`。
 * 后两步都包了 try/catch：cordis 里在没 inject 的上下文读 `ctx.webServer` 会抛
 * `cannot get property "webServer" without inject`，那是正常拒绝，不是致命错误。
 */
function resolveWebServer(webCtx, host, ctx) {
  // webCtx 可能是「注入上下文」或「webServer 服务本体」。对上下文读
  // webCtx.register 会抛 `cannot get property "register" without inject`，
  // 必须吞掉；对服务本体的 register 则要保留。
  if (webCtx) {
    try {
      if (typeof webCtx.register === 'function') return webCtx
    } catch {
      /* 注入上下文：register 不是服务，继续走 host/ctx */
    }
  }
  for (const holder of [host, ctx]) {
    if (!holder) continue
    try {
      const direct = holder.webServer
      if (direct && typeof direct.register === 'function') return direct
    } catch {
      /* 没 inject 时会抛，交给 ctx.get 再试一次 */
    }
    try {
      const viaGet = typeof holder.get === 'function' ? holder.get('webServer') : null
      if (viaGet && typeof viaGet.register === 'function') return viaGet
    } catch {
      /* get 也可能因为服务未 provide 而失败 */
    }
  }
  return null
}

function publicConfig(config, broker) {
  const installedIds = new Set((broker?.installedModels?.() || []).map((model) => model.id))
  return {
    brokerPort: config.broker.port,
    // 实际端口可能因占用被启动器改过；设置页显示真实端口。
    llamaPort: broker?.server?.port ?? config.llama.port,
    manualStart: true,
    models: config.models.map((model) => ({
      id: model.id,
      name: model.name,
      installed: installedIds.has(model.id),
      vramMb: model.vramMb,
      ctx: model.ctx,
      parallel: model.parallel,
      path: model.path
    })),
    idle: config.idle,
    gpu: config.gpu,
    context: config.context,
    review: config.review,
    image: { enabled: config.image.enabled, tools: config.image.tools, comfyVramMb: config.image.comfyVramMb }
  }
}

export { modelById }
