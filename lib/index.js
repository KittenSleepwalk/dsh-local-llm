/**
 * dsh-local-llm 插件入口。
 *
 * 启动时做四件事（全部是本地、确定性的，不调用任何大模型）：
 *  1. 注册 `local` provider 的 LlmAdapter —— 模型列表里就会多出「local / Spark X2.6 4B」。
 *  2. 起常驻 broker HTTP 服务（127.0.0.1:18923，OpenAI 兼容），llama-server 由它按需拉起。
 *  3. 注册两个运维工具（local_llm_status / local_llm_unload），聊天里也能查状态、手动卸载。
 *  4. 注册使用说明书 SKILL，并挂上绘画让路钩子（tools/execute 前后）。
 *
 * 注意：本文件不 import 任何 @deepseek-ai/* 包 —— 本地 link 安装时 Node 会从物理路径
 * 向上找 node_modules 而失败；宿主能力全部通过 ctx 取得。
 */

import fs from 'node:fs'

import { API_PATH, ensureDirs, modelById, readUserConfig, resolveConfig, resetConfigCache, writeUserConfig } from './config.js'
import { LocalLlmAdapter } from './adapter.js'
import { LocalLlmBroker } from './broker.js'
import { mountPluginApi, startBrokerServer } from './api.js'
import { SKILL_CONTENT, SKILL_DESCRIPTION, SKILL_NAME } from './skill.js'
import { clearPlanCache } from './vram.js'
import { ModelRegistry, humanBytes } from './registry.js'
import { formatReviewBlock, listReviewModels, runReview } from './review.js'
import { reviewTargetOf } from './config.js'

export const name = 'dsh-local-llm'
export const inject = ['llm', 'tools']

const LOG_PREFIX = '[local-llm]'

function getToolRegistry(ctx) {
  const candidates = []
  try {
    candidates.push(ctx.reflect?.get?.('tools', false))
  } catch {
    /* ignore */
  }
  try {
    candidates.push(ctx.reflect?.get?.('tools'))
  } catch {
    /* ignore */
  }
  try {
    candidates.push(ctx.get?.('tools'))
  } catch {
    /* ignore */
  }
  for (const candidate of candidates) {
    if (candidate && typeof candidate.register === 'function') return candidate
  }
  return null
}

function pickToolName(exec) {
  const name = exec?.name || exec?.tool?.name || exec?.toolName
  return typeof name === 'string' ? name : ''
}

export function apply(ctx, patchConfig) {
  resetConfigCache()
  const config = resolveConfig(patchConfig)
  ensureDirs()

  const log = (message) => {
    try {
      console.log(`${LOG_PREFIX} ${message}`)
    } catch {
      /* ignore */
    }
  }

  if (!config.enabled) {
    log('配置 enabled=false，插件不启用本地模型服务')
    return
  }

  const broker = new LocalLlmBroker(config, {
    log,
    // 旧的自动拉起路径全部关闭：只有输入框下方的开关（或显式 /service/start）能启动服务。
    manualStart: true,
    // 服务状态变化 → 通知 DSH 重新拉取 local 模型目录（开关关掉时模型列表里不出现 local）。
    onServiceChange: () => {
      try {
        ctx.emit?.('llm/models-updated', 'local')
      } catch {
        /* 宿主没有 emit 时忽略，模型列表最迟在下次打开时刷新 */
      }
    }
  })

  /**
   * 复核入口：把「问题 + 整段回答」交给远端大模型（单轮、无工具、不走子智能体）。
   * 只在 review.auto 打开时由 adapter 自动调用；也供工具/设置页手动调用。
   */
  const reviewAnswer = async ({ question, answer, provider, model, signal } = {}) => {
    const target = {
      ...(reviewTargetOf(config) || { maxAnswerChars: 8000, timeoutMs: 60000, maxTokens: 1200 }),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {})
    }
    if (!target.provider || !target.model || target.provider === 'local') return { ok: false, error: 'NOT_CONFIGURED' }
    return runReview({ llm: ctx.llm, target, question, answer, signal, log })
  }

  const adapter = new LocalLlmAdapter(config, broker, { log, review: reviewAnswer })
  const registry = new ModelRegistry(config, { log })
  if (config.registry?.resumePending) {
    const pending = registry.resumePending()
    if (pending.length) log(`发现 ${pending.length} 个未完成的模型下载（.part），可续传`)
  }

  const reviewDeps = {
    review: reviewAnswer,
    readAnswer: (sessionId, messageId) => readAnswer(sessionId, messageId),
    listReviewModels: () => listReviewModels(ctx.llm, { log }),
    reviewTarget: () => reviewTargetOf(config)
  }

  /* 1) 注册模型 provider：运营商显示为 local */
  ctx.effect(
    () => ctx.llm.registerAdapter(['local'], adapter),
    'dsh-local-llm: adapter(local)'
  )
  log(`已注册 provider "local"，模型：${config.models.map((m) => m.id).join(', ')}`)

  // DSH 启动时只做一次探针：上次手动开着的服务如果还活着，就接管它并让开关显示绿色；
  // 否则保持停止（不 spawn、不预热），等用户点开关。
  broker.resumeService().catch((error) => log(`启动探针失败：${error?.message || error}`))

  /* 2) 常驻 broker HTTP 服务 + 生命周期 */
  ctx.effect(() => {
    let server = null
    let closed = false
    startBrokerServer(broker, config, log)
      .then((instance) => {
        if (closed) instance?.close?.()
        else server = instance
      })
      .catch((error) => log(`broker HTTP 启动失败：${error?.message || error}`))
    return async () => {
      closed = true
      try {
        server?.close?.()
      } catch {
        /* ignore */
      }
      server = null
      await broker.dispose()
    }
  }, 'dsh-local-llm: broker')

  /* 3) 运维工具：聊天里可直接查状态 / 手动卸载 */
  const tools = getToolRegistry(ctx)
  if (tools) {
    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_status',
          description:
            '查看本地语言模型的运行状态：当前加载的模型、显存占用、空闲卸载倒计时、并发槽位、最近一次模型选择判定与原因、以及占用显卡的主要进程。全部来自 nvidia-smi 与本地规则，不调用大模型。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute() {
            const { sampleGpu, formatMb } = await import('./gpu.js')
            const gpu = await sampleGpu(config)
            const status = broker.status()
            const lines = [
              `插件：dsh-local-llm（broker http://${config.broker.host}:${config.broker.port}）`,
              `模型状态：${status.server.modelId ? `${status.server.modelId}（${status.server.status}）` : '未加载'}`,
              status.drawing ? '绘画让路：正在为本地绘图模型腾显存（完成后自动装回）' : null,
              `并发：活动 ${status.active} / 排队 ${status.queued}（单模型 --parallel，不新开进程）`,
              status.budget?.ctxTotal
                ? `上下文：每槽 ${status.budget.ctxSlot} / 总 ${status.budget.ctxTotal} token（${status.budget.modelBudgetMb ? `该模型预算 ${status.budget.modelBudgetMb}MB` : '该模型预算自动'}）`
                : `上下文：未加载（${status.budget?.modelBudgetMb ? `该模型预算 ${status.budget.modelBudgetMb}MB` : '该模型预算自动'}）`,
              status.budget?.budgets && Object.keys(status.budget.budgets).length
                ? `各模型预算：${Object.entries(status.budget.budgets)
                    .map(([id, mb]) => `${id} ${mb > 0 ? `${mb}MB` : '自动'}`)
                    .join('，')}`
                : null,
              status.idleMs ? `空闲卸载：${Math.round(status.idleMs / 1000)}s 后（模型越大留得越久）` : '空闲卸载：未计时',
              gpu.available
                ? `显存：已用 ${formatMb(gpu.usedMb)} / 总 ${formatMb(gpu.totalMb)}，空闲 ${formatMb(gpu.freeMb)}，利用率 ${gpu.util}%`
                : `显存：读取失败（${gpu.error || 'unknown'}）`,
              gpu.processes?.some((p) => p.usedMb >= 200)
                ? `占用显卡的进程：${gpu.processes
                    .filter((p) => p.usedMb >= 200)
                    .slice(0, 4)
                    .map((p) => `${p.label}(${p.exe}, ${formatMb(p.usedMb)})`)
                    .join('、')}`
                : '占用显卡的进程：无（除本插件外）',
              `模型清单：${config.models
                .map(
                  (m) =>
                    `${m.id}（约 ${m.vramMb}MB${m.path && fs.existsSync(m.path) ? '' : '，文件缺失'}）`
                )
                .join('、') || '（空——先在设置页安装一个，或让助手注册）'}`,
              registry.tasks().filter((t) => t.state === 'downloading' || t.state === 'queued' || t.state === 'paused').length
                ? `正在下载：${registry
                    .tasks()
                    .filter((t) => ['downloading', 'queued', 'paused'].includes(t.state))
                    .map((t) => `${t.id} ${t.percent == null ? '' : `${t.percent}%`} ${t.state}`)
                    .join('，')}`
                : null,
              config.review?.auto && reviewTargetOf(config)
                ? `API 复核：自动（${config.review.provider}/${config.review.model}）——每条回答结束后自动送审`
                : reviewTargetOf(config)
                  ? `API 复核：仅手动（${config.review.provider}/${config.review.model}）`
                  : 'API 复核：未配置复核模型',
              status.lastDecision
                ? `最近判定：${JSON.stringify(status.lastDecision.verdict || status.lastDecision.error || status.lastDecision.modelId)}`
                : '最近判定：暂无'
            ]
            return { text: lines.filter(Boolean).join('\n') }
          }
        }),
      'dsh-local-llm: tool(local_llm_status)'
    )

    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_unload',
          description:
            '立即卸载显存里的本地语言模型（释放显存），不必等空闲自动卸载。用于用户马上要玩游戏、跑绘图或其他要用显卡的任务时。卸载后服务开关会变灰，需要用户重新打开开关才会再加载。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute() {
            const result = await broker.unloadNow('tool-call')
            return {
              text: result.alreadyUnloaded
                ? '本地语言模型本来就没有加载，显存是空的。'
                : `已卸载 ${result.modelId || '本地语言模型'}，显存已释放。服务开关已关闭，需要重新打开开关才会加载。`
            }
          }
        }),
      'dsh-local-llm: tool(local_llm_unload)'
    )

    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_set_budget',
          description:
            '给某个本地模型设置允许占用的显存上限（MB），并按这个预算重新计算该模型的上下文长度；如果它正在显存里就立即重载，不在就只保存。传 0 表示这个模型恢复自动预算。每个模型各自一份预算，上下文由 llama.cpp 显存估算器反推，不调用大模型。',
          parameters: {
            type: 'object',
            properties: {
              modelId: {
                type: 'string',
                description: '模型 id（见 local_llm_status 的模型清单）；留空则用当前加载的模型，服务没启动时用清单里已安装的第一个模型'
              },
              budgetMb: { type: 'number', description: '这个模型允许占用的显存，单位 MB；0 = 该模型自动' }
            },
            required: ['modelId', 'budgetMb'],
            additionalProperties: false
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute(args) {
            const budgetMb = Math.round(Number(args?.budgetMb))
            if (!Number.isFinite(budgetMb) || budgetMb < 0) {
              return { text: 'budgetMb 必须是 >= 0 的整数（MB，0 = 该模型自动）。' }
            }
            const wanted = String(args?.modelId || '').trim()
            const model =
              (wanted && modelById(config, wanted)) || broker.server.model || broker.installedModels?.()[0]
            if (!model) return { text: '没有可用的本地模型。' }
            if (wanted && !modelById(config, wanted)) {
              return { text: `未知模型：${wanted}；可选：${config.models.map((m) => m.id).join('、')}` }
            }
            if (budgetMb > 0) {
              const { planForModel } = await import('./vram.js')
              const plan = await planForModel({ config, model, budgetMb })
              if (!plan.ok) return { text: `${model.id} 的这个预算放不下：${plan.message}` }
            }
            const budgets = { ...(readUserConfig().context?.budgets || {}), [model.id]: budgetMb }
            writeUserConfig({ context: { budgets } })
            config.context = { ...(config.context || {}), budgets }
            broker.config.context = { ...(broker.config.context || {}), budgets }
            clearPlanCache()
            const loadedHere = broker.server.model?.id === model.id && broker.server.status === 'ready'
            if (!loadedHere) {
              return {
                text: budgetMb
                  ? `已为 ${model.id} 保存显存预算 ${budgetMb}MB；它当前不在显存里，下次用到时按这个预算加载。`
                  : `已清除 ${model.id} 的显存预算（改为自动）；它当前不在显存里。`
              }
            }
            await broker.unloadNow('budget-tool')
            const result = await broker.startService(model.id)
            if (result.error) return { text: `按新预算重载失败：${result.error.message}` }
            const plan = result.plan
            return {
              text: budgetMb
                ? `已为 ${model.id} 设置显存预算 ${budgetMb}MB：每槽 ${plan?.ctxSlot ?? '?'} token，预计占用 ${plan?.totalMb ?? '?'}MB。`
                : `已把 ${model.id} 恢复为自动预算：每槽 ${plan?.ctxSlot ?? '?'} token，预计占用 ${plan?.totalMb ?? '?'}MB。`
            }
          }
        }),
      'dsh-local-llm: tool(local_llm_set_budget)'
    )

    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_register_model',
          description:
            '下载一个 GGUF 模型并注册进本地模型清单（provider=local），下载在后台进行、立刻返回任务 id，之后用 local_llm_download_status 查进度。支持 huggingface/hf-mirror 链接（自动跟随重定向）或本机已有 .gguf 路径；支持断点续传、字节数与可选 sha256 校验；注册后模型立刻出现在模型列表里，不用重启 DSH。只下载开源模型文件，不执行模型里的任何内容。',
          parameters: {
            type: 'object',
            properties: {
              source: { type: 'string', description: 'GGUF 的 http(s) 下载链接，或本机已有的 .gguf 绝对路径' },
              id: { type: 'string', description: '模型 id（小写字母/数字/._-，<=48 字符）；留空则从文件名推断' },
              name: { type: 'string', description: '显示名称；留空用 id' },
              ctx: { type: 'number', description: '总上下文（每槽 = 它 ÷ parallel）；留空沿用清单里第一个模型的 ctx' },
              parallel: { type: 'number', description: '并发槽位，默认 2' },
              sha256: { type: 'string', description: '可选：期望的 sha256，校验失败会删掉文件' },
              overwrite: { type: 'boolean', description: '同 id 已存在时是否覆盖' }
            },
            required: ['source'],
            additionalProperties: false
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute(args) {
            try {
              const result = await registry.register(args || {})
              if (result.state === 'done') {
                return {
                  text: `已注册模型 ${result.model.id}：${result.model.name}，约 ${result.model.vramMb}MB 显存，ctx ${result.model.ctx}（每槽 ${Math.floor(result.model.ctx / Math.max(1, result.model.parallel || 1))}）。已写入本地模型清单，模型列表里立刻可见。`
                }
              }
              const task = result.task
              return {
                text: `已开始下载 ${task.id}（模型 ${task.id}）：${humanBytes(task.receivedBytes)}${task.totalBytes ? ` / ${humanBytes(task.totalBytes)}` : ''}。下载在后台进行，用 local_llm_download_status 传 taskId="${task.taskId}" 查进度；完成后会自动校验并注册进模型清单。`
              }
            } catch (error) {
              return { text: `注册失败：${error?.message || error}` }
            }
          }
        }),
      'dsh-local-llm: tool(local_llm_register_model)'
    )

    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_download_status',
          description:
            '查看本地模型下载任务的进度与结果，或取消某个下载。不传 taskId 时列出全部任务和已注册模型；传了 taskId 只返回那一条。下载完成后这里会显示已注册的模型 id、文件大小与 sha256。',
          parameters: {
            type: 'object',
            properties: {
              taskId: { type: 'string', description: 'download 任务 id（register 返回）；留空列出全部' },
              cancel: { type: 'boolean', description: 'true = 取消这个下载任务' }
            },
            additionalProperties: false
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute(args) {
            const taskId = String(args?.taskId || '').trim()
            if (taskId && args?.cancel === true) {
              const result = registry.cancel(taskId)
              return { text: result.ok ? `已取消下载任务 ${taskId}（.part 文件保留，可续传）。` : `取消失败：${result.error}` }
            }
            const tasks = taskId ? [registry.task(taskId)].filter(Boolean) : registry.tasks()
            const models = registry.models()
            const lines = []
            if (!taskId) {
              lines.push(
                `已注册模型：${models.length ? models.map((m) => `${m.id}（${m.vramMb}MB${m.exists ? '' : '，文件缺失'}）`).join('、') : '无'}`
              )
            }
            if (!tasks.length) {
              lines.push(taskId ? `没有任务 ${taskId}。` : '当前没有下载任务。')
            }
            for (const task of tasks) {
              lines.push(
                `任务 ${task.taskId}：模型 ${task.id}，状态 ${task.state}，${humanBytes(task.receivedBytes)}${task.totalBytes ? ` / ${humanBytes(task.totalBytes)}（${task.percent}%）` : ''}${
                  task.speedBps ? `，${humanBytes(task.speedBps)}/s` : ''
                }${task.etaMs ? `，剩余约 ${Math.round(task.etaMs / 1000)}s` : ''}${task.error ? `，错误：${task.error}` : ''}`
              )
            }
            return { text: lines.join('\n') }
          }
        }),
      'dsh-local-llm: tool(local_llm_download_status)'
    )

    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_remove_model',
          description:
            '把一个本地模型从清单里移除（清单里没有默认/兜底之分，装哪个、删哪个都由用户决定）。默认只解除注册、保留 GGUF 文件；deleteFile=true 时连文件一起删。',
          parameters: {
            type: 'object',
            properties: {
              modelId: { type: 'string', description: '要移除的模型 id（见 local_llm_status 的模型清单）' },
              deleteFile: { type: 'boolean', description: 'true = 连同 GGUF 文件一起删除，默认 false' }
            },
            required: ['modelId'],
            additionalProperties: false
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute(args) {
            try {
              const result = registry.remove(args?.modelId, { deleteFile: args?.deleteFile === true })
              const left = result.models.map((m) => m.id).join('、')
              return {
                text: `已移除模型 ${result.removed}${result.deletedBytes ? `，并删除文件 ${humanBytes(result.deletedBytes)}` : '（文件保留）'}。剩下的模型：${left || '（无）'}。`
              }
            } catch (error) {
              return { text: `移除失败：${error?.message || error}` }
            }
          }
        }),
      'dsh-local-llm: tool(local_llm_remove_model)'
    )


  /** 从会话里取出某条助手回答的文本与对应问题（按 messageId，取不到就取最后一条）。 */
  async function readAnswer(sessionId, messageId) {
    if (!sessionId) return null
    let sessions = null
    for (const get of [() => ctx.get?.('sessions'), () => ctx.reflect?.get?.('sessions', false), () => ctx.reflect?.get?.('sessions')]) {
      try {
        const candidate = get()
        if (candidate && typeof candidate.get === 'function') {
          sessions = candidate
          break
        }
      } catch {
        /* ignore */
      }
    }
    if (!sessions) return null
    const session = await sessions.get(sessionId)
    if (!session) return null
    const messages = session.deriveMessages?.() || []
    const textOf = (message) => {
      const content = message?.content
      if (typeof content === 'string') return content
      if (!Array.isArray(content)) return ''
      return content
        .filter((block) => block?.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('')
    }
    let index = messageId ? messages.findIndex((m) => m?.id === messageId || m?.messageId === messageId) : -1
    if (index < 0) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'assistant') {
          index = i
          break
        }
      }
    }
    if (index < 0) return null
    let question = ''
    for (let i = index - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') {
        question = textOf(messages[i])
        break
      }
    }
    return { question, answer: textOf(messages[index]), messageId: messages[index]?.id }
  }



    ctx.effect(
      () =>
        tools.register({
          name: 'local_llm_review',
          description:
            '把本地模型的一段回答交给远端大模型复核（判断对错、给问题清单与修正版答案）。用于用户手动点击复核，或智能体自己写完答案后自查。只发「问题 + 整段回答」，单轮调用，不开子智能体；复核结果不会改动原回答。',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', description: '要复核的回答正文；不传则用 sessionId(+messageId) 从会话里取最后一条助手回答' },
              question: { type: 'string', description: '对应的问题（可选；不传则从会话里取）' },
              sessionId: { type: 'string', description: '会话 id（配合 messageId 使用）' },
              messageId: { type: 'string', description: '要复核的那条助手消息 id（可选）' },
              provider: { type: 'string', description: '临时指定复核用的 provider（默认用设置里的）' },
              model: { type: 'string', description: '临时指定复核用的模型 id（默认用设置里的）' }
            }
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { text: { type: 'string' } }
            },
            render: (_args, value) => [{ type: 'text', text: value.text }]
          },
          async execute(args) {
            let answer = String(args?.text || '')
            let question = String(args?.question || '')
            if (!answer && args?.sessionId) {
              const found = await readAnswer(args.sessionId, args?.messageId)
              if (found) {
                answer = found.answer
                question = question || found.question
              }
            }
            if (!answer.trim()) {
              return { text: '没有找到要复核的回答：请传 text，或传 sessionId(+messageId) 指定会话里的回答。' }
            }
            const result = await reviewAnswer({ question, answer, provider: args?.provider, model: args?.model })
            if (!result?.ok) {
              return { text: `复核没跑成（${result?.error || 'UNKNOWN'}）：${result?.message || '检查设置里是否选了复核模型，或远端模型是否可用'}` }
            }
            return { text: formatReviewBlock(result) }
          }
        }),
      'dsh-local-llm: tool(local_llm_review)'
    )

    log('已注册工具：local_llm_status / local_llm_unload / local_llm_set_budget / local_llm_register_model / local_llm_download_status / local_llm_review / local_llm_remove_model')
  } else {
    log('没有找到 tools 服务，跳过运维工具注册')
  }

  /* 4) 绘画让路：本地 ComfyUI 出图前先判断显存，必要时卸语言模型；画完立刻装回 */
  ctx.effect(
    () =>
      ctx.on('tools/execute', async (exec, next) => {
        const toolName = pickToolName(exec)
        if (!broker.imageToolMatches(toolName)) return next()
        let ticket
        try {
          ticket = await broker.yieldToDrawing(toolName)
        } catch (error) {
          log(`绘画让路失败（继续执行绘画）：${error?.message || error}`)
          ticket = { skipped: true }
        }
        try {
          return await next()
        } finally {
          if (ticket && !ticket.skipped) {
            broker.finishDrawing().catch((error) => log(`绘画结束装回模型失败：${error?.message || error}`))
          }
        }
      }),
    'dsh-local-llm: drawing-yield'
  )

  /* 5) 设置页 API（可选：没有 webServer 也不影响模型功能） */
  const mountSettingsApi = (webCtx) => {
    try {
      mountPluginApi(ctx, webCtx, broker, config, log, registry, reviewDeps)
      log(`设置页接口：${API_PATH}`)
    } catch (error) {
      log(`设置页接口注册失败：${error?.message || error}`)
    }
  }
  // 只用 inject 挂载：`ctx.get('webServer')` 是「此刻已 active 才拿得到」的一次性快照，
  // 在 webServer 重新 provide（端口变了 / 插件重载）时不会触发重挂，设置页就会长期 404。
  // inject 由 cordis 托管：服务换实例会先卸载旧 effect 再跑一遍回调，路由自动跟上。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], mountSettingsApi)
  } else {
    // 极端兜底：没有 ctx.inject 的宿主里，只能尝试一次性取服务。
    let live = null
    try {
      live = ctx.get?.('webServer') ?? null
    } catch (error) {
      log(`设置页接口探测 webServer 失败：${error?.message || error}`)
    }
    if (live) mountSettingsApi(live)
    else log('设置页接口跳过：当前 cordis 没有 ctx.inject')
  }

  /* 6) SKILL 使用说明书：注册为运行时技能；同时安装脚本会写一份到 $DSH_HOME/skills */
  ctx.inject?.(['skills'], (skillsCtx) => {
    try {
      skillsCtx.effect(
        () =>
          skillsCtx.skills.register({
            name: SKILL_NAME,
            description: SKILL_DESCRIPTION,
            whenToUse: '用户问本地模型为什么没加载/为什么用了兜底/怎么卸载/怎么让绘画让路时',
            source: 'plugin',
            content: SKILL_CONTENT
          }),
        'dsh-local-llm: skill'
      )
      log(`已注册技能 ${SKILL_NAME}`)
    } catch (error) {
      log(`技能注册失败（不影响模型功能）：${error?.message || error}`)
    }
  })

  /* 7) 不再预热：DSH 启动时不自动加载模型。用户点开关才启动。 */

  /* 8) 每 60s 轻量自检：DSH 里杀掉 llama-server 后状态能自动收敛，不会卡在错误状态 */
  ctx.effect(() => {
    const timer = setInterval(async () => {
      try {
        broker.server.reconcile?.()
        // 探针：接管的进程被外部杀掉时，开关要在下一次轮询内变灰。
        await broker.serviceState({ fresh: true })
      } catch (error) {
        log(`自检失败：${error?.message || error}`)
      }
    }, 60000)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'dsh-local-llm: watchdog')
}
