/**
 * 本地模型调度器（broker）。
 *
 * 所有决策都是确定性规则，不调用任何大语言模型：
 *  - 选哪个模型：只判用户请求的那一个模型装不装得下（不自动换别的模型）
 *  - 什么时候卸：空闲计时器（模型越大等越久）+ 手动卸载 + 绘画让路
 *  - 多任务：同一个 llama-server 的 --parallel 槽位 + FIFO 队列，绝不新开第二个模型进程
 */

import fs from 'node:fs'

import { idleTimeoutMs, modelBudgetMb, modelById } from './config.js'
import { formatMb, formatUnavailableMessage, judgeFits, sampleGpu } from './gpu.js'
import { LlamaServer } from './llama.js'
import { markServiceStopped, pickPort, probeService, readServiceState, writeServiceState } from './service.js'
import { planForModel } from './vram.js'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class LocalLlmBroker {
  constructor(config, options = {}) {
    this.config = config
    this.log = options.log || (() => {})
    // 允许注入替身（沙盒测试用），生产路径永远是真实 LlamaServer
    this.server = options.server || new LlamaServer(config, { log: this.log })
    this.sampleGpu = options.sampleGpu || sampleGpu
    this.active = 0
    this.queue = []
    this.idleTimer = null
    this.drawingDepth = 0
    this.drawingSaved = null
    this.lastDecision = null
    /** 手动启动的开关：true 时 ensureForRequest 绝不自动拉起服务。 */
    this.manualStart = options.manualStart !== false
    /** 手动开关打开后「钉住」服务，空闲卸载不生效；关开关时解除。 */
    this.pinned = false
    this.startingService = null
    this.serviceCache = null
    this.serviceCacheAt = 0
    this.drawingStopped = false
    this.onServiceChange = options.onServiceChange || null
    this.stats = {
      requests: 0,
      unloads: 0,
      rejects: 0,
      drawingYields: 0,
      startedAt: Date.now()
    }
  }

  /* ─────────────── 状态 ─────────────── */

  status() {
    return {
      enabled: this.config.enabled,
      server: this.server.snapshot(),
      active: this.active,
      queued: this.queue.length,
      drawing: this.drawingDepth > 0,
      drawingSaved: this.drawingSaved,
      idleUnloadAt: this.idleTimer ? this.idleDueAt : null,
      idleMs: this.server.model ? idleTimeoutMs(this.server.model, this.config) : null,
      decision: this.lastDecision,
      /** 本次加载的显存预算与上下文计划（用户填了 vramBudgetMb 时它就是硬上限） */
      budget: {
        vramBudgetMb: Number(this.config.context?.vramBudgetMb) || 0,
        /** 每个模型各自的预算（0 = 自动），设置页按模型展示 */
        budgets: { ...(this.config.context?.budgets || {}) },
        modelId: this.server.model?.id || null,
        modelBudgetMb: this.server.model ? modelBudgetMb(this.config, this.server.model.id) : 0,
        reserveMb: Number(this.config.context?.reserveMb ?? 512),
        ctxTotal: this.server.ctx,
        ctxSlot: this.server.ctx
          ? Math.floor(this.server.ctx / Math.max(1, this.server.model?.parallel || 1))
          : null
      },
      stats: { ...this.stats }
    }
  }

  /* ─────────────── 服务生命周期（手动开关 / 探针） ─────────────── */

  #notifyService() {
    this.serviceCache = null
    this.serviceCacheAt = 0
    try {
      this.onServiceChange?.()
    } catch {
      /* ignore */
    }
  }

  /**
   * 服务当前状态。只读：必要时读状态文件 + /health，绝不启动进程。
   * @param {{fresh?: boolean}} options fresh=true 跳过 1.5s 缓存
   */
  async serviceState(options = {}) {
    const fresh = options.fresh === true
    if (!fresh && this.serviceCache && Date.now() - this.serviceCacheAt < 1500) return this.serviceCache
    let state
    if (this.server.ready && !this.server.adopted) {
      state = {
        running: true,
        status: 'ready',
        port: this.server.port,
        pid: this.server.pid,
        modelId: this.server.model?.id ?? null,
        startedAt: this.server.startedAt || null
      }
    } else {
      const probed = await probeService(this.config)
      if (probed.running) {
        if (!this.server.ready) {
          const saved = readServiceState()
          this.server.adopt({ ...probed, modelId: probed.modelId || saved?.modelId, ctx: saved?.ctx })
        }
        state = {
          running: true,
          status: 'ready',
          port: this.server.port,
          pid: this.server.pid,
          modelId: this.server.model?.id ?? probed.modelId ?? null,
          startedAt: probed.startedAt || null
        }
      } else {
        if (this.server.adopted) this.server.detach(probed.status)
        state = {
          running: false,
          status: probed.status || 'stopped',
          port: probed.port ?? null,
          pid: probed.pid ?? null,
          modelId: probed.modelId ?? null,
          stale: Boolean(probed.stale || probed.foreign)
        }
      }
    }
    this.serviceCache = state
    this.serviceCacheAt = Date.now()
    return state
  }

  /** DSH 启动时只做一次探针：如果上次的服务还活着就接管，否则保持停止。 */
  async resumeService() {
    const state = await this.serviceState({ fresh: true })
    if (state.running) {
      this.pinned = true
      this.#notifyService()
      this.log(`探针命中已有本地模型服务：${state.modelId || '-'} @ ${state.port}`)
    }
    return state
  }

  /** 手动启动服务；同一时刻只允许一个启动过程。 */
  async startService(modelId) {
    if (this.startingService) return this.startingService
    this.startingService = this.#startService(modelId).finally(() => {
      this.startingService = null
    })
    return this.startingService
  }

  /** 已安装好的模型：清单里有这条、且 GGUF 文件确实在磁盘上。 */
  installedModels() {
    return (this.config.models || []).filter((model) => Boolean(model?.path) && fs.existsSync(model.path))
  }

  async #startService(modelId) {
    if (!this.config.enabled) {
      return { error: { code: 'LOCAL_LLM_DISABLED', message: '本地模型插件已在配置里禁用（enabled=false）。' } }
    }
    if (this.drawingDepth > 0) {
      return { error: { code: 'LOCAL_LLM_DRAWING', message: '正在绘画（ComfyUI 占用显存），画完再启动本地模型。' } }
    }
    // 没有「默认模型」：只有用户明确点了哪个、或者只装了一个模型时才自动选。
    const installed = this.installedModels()
    const requestedId = modelId ? String(modelId) : installed.length === 1 ? installed[0].id : ''
    if (!requestedId) {
      if (!installed.length) {
        return {
          error: {
            code: 'LOCAL_LLM_NO_MODELS',
            message: '还没有安装本地模型：先在 设置 → 本地语言模型 → 模型候选列表 里安装一个，再打开开关。'
          }
        }
      }
      return {
        error: {
          code: 'LOCAL_LLM_MODEL_REQUIRED',
          message: `已安装 ${installed.length} 个模型，请选择要加载哪一个：${installed.map((m) => m.id).join('、')}`,
          models: installed.map((m) => ({ id: m.id, name: m.name, vramMb: m.vramMb, sizeMb: m.weightsMb }))
        }
      }
    }
    const requestedModel = modelById(this.config, requestedId)
    if (!requestedModel) {
      return {
        error: {
          code: 'LOCAL_LLM_UNKNOWN_MODEL',
          message: `未知的本地模型 id：${requestedId}。已安装：${installed.map((m) => m.id).join('、') || '（无）'}`
        }
      }
    }
    if (!requestedModel.path || !fs.existsSync(requestedModel.path)) {
      // 文件缺失时明确报错，不再偷偷换一个模型顶上。
      return {
        error: {
          code: 'LOCAL_LLM_MODEL_FILE_MISSING',
          message: `模型文件不存在：${requestedModel.name}（${requestedModel.path || '(未填写路径)'}）。重新安装它，或改选已安装的模型：${installed.map((m) => m.id).join('、') || '（无）'}`
        }
      }
    }
    const requested = requestedId

    if (this.server.ready && this.server.model?.id === requested) {
      this.pinned = true
      this.clearIdle()
      this.server.touch()
      this.#notifyService()
      return { ok: true, reused: true, model: this.server.model, port: this.server.port }
    }

    // 换模型：先停旧进程，再按新端口启动。
    if (this.server.ready || this.server.pid) {
      await this.server.stop({ reason: 'manual-switch' })
      markServiceStopped(this.server.port)
    }

    const decision = await this.decide(requested)
    if (decision.error) return decision
    const target = decision.model
    const tried = new Set()
    const saved = readServiceState()
    // 只允许回收状态文件里记录的旧进程，避免误杀同端口的其它程序。
    this.server.stalePid = saved?.pid && saved.status !== 'stopped' ? saved.pid : null
    let lastError = ''

    for (let attempt = 0; attempt < 5; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const port = await pickPort(this.config, {
        exclude: [...tried, this.config.broker?.port]
      })
      if (!port) {
        lastError = '找不到可用端口（18971 附近都被占用）'
        break
      }
      tried.add(port)
      // 关键顺序：先写状态文件保存新端口，再 spawn；DSH 重启后探针才能命中。
      writeServiceState({
        running: false,
        status: 'starting',
        port,
        pid: null,
        modelId: target.id,
        startedAt: Date.now(),
        ctx: decision.plan?.ctxTotal ?? null,
        error: null
      })
      this.server.port = port
      try {
        // eslint-disable-next-line no-await-in-loop
        await this.server.start(target, { ctx: decision.plan?.ctxTotal })
        writeServiceState({
          running: true,
          status: 'ready',
          port,
          pid: this.server.pid,
          modelId: target.id,
          startedAt: this.server.startedAt,
          ctx: this.server.ctx,
          error: null
        })
        this.server.touch()
        this.pinned = true
        this.clearIdle()
        this.lastDecision = { ...(this.lastDecision || {}), at: Date.now(), modelId: target.id, manual: true }
        this.#notifyService()
        this.log(`手动启动本地模型服务：${target.id} @ ${port}`)
        return { ok: true, model: target, port, plan: decision.plan, budgetMb: decision.budgetMb }
      } catch (error) {
        lastError = String(error?.message || error)
        // eslint-disable-next-line no-await-in-loop
        await this.server.stop({ reason: 'start-failed' })
        writeServiceState({
          status: 'error',
          port,
          pid: null,
          modelId: target.id,
          error: lastError
        })
        if (error?.code === 'EADDRINUSE') continue
        break
      }
    }

    this.#notifyService()
    return {
      error: {
        code: 'LOCAL_LLM_LOAD_FAILED',
        message: `本地模型服务启动失败：${target.name}\n${lastError || '未知错误'}`
      }
    }
  }

  /** 手动关闭服务：正在生成时拒绝，避免把请求打断。 */
  async stopService(reason = 'manual') {
    if (this.active > 0 || this.queue.length > 0) {
      return {
        error: {
          code: 'LOCAL_LLM_BUSY',
          message: `正在生成（${this.active} 个进行中、${this.queue.length} 个排队），等回答结束再关闭。`
        }
      }
    }
    // 绘画让路期间用户关开关：记下来，画完不要偷偷把模型装回去。
    if (this.drawingDepth > 0) this.drawingStopped = true
    this.pinned = false
    const result = await this.unload(reason)
    this.#notifyService()
    return { ok: true, ...result }
  }

  /* ─────────────── 显存预算 → 上下文 ─────────────── */

  /**
   * 这次加载允许模型用多少显存，并据此算出能开多长的上下文。
   * 预算是硬上限：用户填了 vramBudgetMb 就绝不超过它；没填就用当前可回收的显存。
   */
  async planForLoad(model, sample, loaded) {
    const ctxCfg = this.config.context || {}
    const reserve = Number(ctxCfg.reserveMb ?? 512)
    const reclaimMb = loaded && loaded.id !== model.id ? loaded.vramMb || 0 : 0
    const competitors = (sample.processes || []).filter(
      (p) => p.pid !== this.server.pid && (p.usedMb || 0) >= 200
    )
    const availableMb = Math.max(
      0,
      (sample.freeMb || 0) +
        reclaimMb -
        (this.config.gpu.safetyMb || 0) -
        reserve -
        (competitors.length ? this.config.gpu.competitionFreeMb || 0 : 0)
    )
    const cap = modelBudgetMb(this.config, model.id) || null
    const budgetMb = cap === null ? availableMb : Math.min(availableMb, cap)

    if (ctxCfg.auto === false) {
      return {
        budgetMb,
        availableMb,
        capMb: cap,
        plan: {
          ok: true,
          static: true,
          ctxTotal: model.ctx || 8192,
          ctxSlot: Math.floor((model.ctx || 8192) / Math.max(1, model.parallel || 1)),
          totalMb: model.vramMb || 0
        }
      }
    }

    let plan
    try {
      plan = await planForModel({ config: this.config, model, budgetMb })
    } catch (error) {
      plan = { ok: false, reason: 'FIT_UNAVAILABLE', message: String(error?.message || error) }
    }
    if (plan && !plan.ok && plan.reason === 'FIT_UNAVAILABLE') {
      // 没有估算器（非 Windows / 没放 llama-fit-params）时退回静态估算
      plan = {
        ok: true,
        static: true,
        ctxTotal: model.ctx || 8192,
        ctxSlot: Math.floor((model.ctx || 8192) / Math.max(1, model.parallel || 1)),
        totalMb: model.vramMb || 0
      }
    }
    // 用户明确填了预算、但当前可用显存更少时，把这两个数都说清楚，
    // 否则报错里的「预算」会让人误以为自己填的数被忽略了
    if (plan && !plan.ok && cap === null) {
      plan.message = plan.message.replace(`预算 ${budgetMb}MB`, `当前可用 ${budgetMb}MB`)
    }
    if (plan && !plan.ok && cap !== null && availableMb < cap) {
      plan.message = `${plan.message}（当前只有 ${availableMb}MB 可分配，低于你设置的 ${cap}MB；先关掉占显卡的程序再试）`
    }
    this.plans = this.plans || new Map()
    if (plan?.ok) this.plans.set(model.id, plan)
    return { budgetMb, availableMb, capMb: cap, plan }
  }

  /** 把一个候选模型判成「能装 / 不能装」，带上计划里的上下文长度。 */
  async evaluate(model, sample, loaded) {
    const priced = await this.planForLoad(model, sample, loaded)
    const plan = priced.plan
    if (!plan?.ok) {
      return {
        ok: false,
        priced,
        plan,
        verdict: {
          ok: false,
          code: plan?.reason === 'BUDGET_TOO_SMALL' ? 'LOCAL_LLM_VRAM_LOW' : 'LOCAL_LLM_PLAN_FAILED',
          requiredMb: plan?.minimumMb || model.vramMb,
          freeMb: sample.freeMb,
          util: sample.util,
          reason: plan?.message || '显存预算不足'
        }
      }
    }
    const verdict = judgeFits(sample, plan.totalMb, this.config, {
      reclaimMb: loaded && loaded.id !== model.id ? loaded.vramMb || 0 : 0,
      selfPids: [this.server.pid]
    })
    return { ok: verdict.ok, priced, plan, verdict }
  }

  /* ─────────────── 选模型 ─────────────── */

  async decide(requestedId) {
    const sample = await this.sampleGpu(this.config)
    const loaded = this.server.ready ? this.server.model : null

    const requested = modelById(this.config, requestedId)
    if (!requested) {
      return {
        error: {
          code: 'LOCAL_LLM_UNKNOWN_MODEL',
          message: `未知的本地模型 id：${requestedId}。已安装：${this.installedModels().map((m) => m.id).join('、') || '（无）'}`
        },
        sample
      }
    }
    if (!requested.path || !fs.existsSync(requested.path)) {
      return {
        error: {
          code: 'LOCAL_LLM_MODEL_FILE_MISSING',
          message: `模型文件不存在：${requested.name}（${requested.path || '(未填写路径)'}）。重新安装它，或改选已安装的模型：${this.installedModels().map((m) => m.id).join('、') || '（无）'}`
        },
        sample
      }
    }

    // 1) 请求的模型已经在显存里 → 直接复用（不再重判，避免来回抖动）
    if (loaded && loaded.id === requested.id) {
      this.lastDecision = { at: Date.now(), modelId: requested.id, reused: true, sample, ctx: this.server.ctx }
      return { model: requested, reused: true, sample }
    }

    // 2) 请求的模型不在显存里：按预算算上下文，再看装不装得下（换模型时可回收当前模型的显存）。
    //    没有兜底候选：装不下就报错，由用户自己换一个模型，绝不偷偷顶上别的小模型。
    const evaluated = await this.evaluate(requested, sample, loaded)
    if (evaluated.ok) {
      this.lastDecision = {
        at: Date.now(),
        modelId: requested.id,
        verdict: evaluated.verdict,
        plan: evaluated.plan,
        budgetMb: evaluated.priced.budgetMb,
        sample,
        reused: false
      }
      return {
        model: requested,
        verdict: evaluated.verdict,
        plan: evaluated.plan,
        budgetMb: evaluated.priced.budgetMb,
        sample,
        evict: loaded && loaded.id !== requested.id ? loaded : null
      }
    }

    this.stats.rejects += 1
    const message = formatUnavailableMessage(evaluated.verdict, sample, [
      { id: requested.id, name: requested.name, requiredMb: evaluated.verdict.requiredMb }
    ])
    this.lastDecision = { at: Date.now(), error: evaluated.verdict.reason, sample, modelId: requested.id }
    return {
      error: { code: evaluated.verdict.code || 'LOCAL_LLM_VRAM_LOW', message },
      sample,
      verdict: evaluated.verdict
    }
  }

  /** 为一次对话请求确保模型就绪（只加载请求的这个模型，没有兜底）。 */
  async ensureForRequest(requestedId) {
    if (!this.config.enabled) {
      return { error: { code: 'LOCAL_LLM_DISABLED', message: '本地模型插件已在配置里禁用（enabled=false）。' } }
    }
    const installed = this.installedModels()
    // 请求没带模型 id 时：优先沿用显存里已经加载的那个；否则只有「唯一已安装模型」才自动用。
    let targetId = requestedId ? String(requestedId) : ''
    if (!targetId) {
      targetId = (this.server.ready && this.server.model?.id) || (installed.length === 1 ? installed[0].id : '')
      if (!targetId) {
        return {
          error: installed.length
            ? {
                code: 'LOCAL_LLM_MODEL_REQUIRED',
                message: `已安装 ${installed.length} 个模型，请先在模型选择器里选一个 local 模型：${installed.map((model) => model.id).join('、')}`,
                models: installed.map((model) => ({
                  id: model.id,
                  name: model.name,
                  vramMb: model.vramMb,
                  sizeMb: model.weightsMb
                }))
              }
            : {
                code: 'LOCAL_LLM_NO_MODELS',
                message: '还没有安装本地模型：先在 设置 → 本地语言模型 → 模型候选列表 里安装一个。'
              }
        }
      }
    }
    // 先校验模型 id：未知模型比“服务没开”更具体，也避免把拼错的 id 当成服务问题。
    if (!modelById(this.config, targetId)) {
      return {
        error: {
          code: 'LOCAL_LLM_UNKNOWN_MODEL',
          message: `未知本地模型：${targetId}；已安装：${installed.map((model) => model.id).join('、') || '（无）'}`
        }
      }
    }
    if (this.manualStart && !this.server.ready) {
      return {
        error: {
          code: 'LOCAL_LLM_NOT_STARTED',
          message: '本地模型服务未启动。请先在输入框下方打开「本地模型」开关，再选择 local 模型。'
        }
      }
    }
    if (this.drawingDepth > 0) {
      // 绘画进行中：语言模型已让路，等画完再服务，避免抢显存
      await this.waitDrawingDone(this.config.image.restoreTimeoutMs || 120000)
    }

    const decision = await this.decide(targetId)
    if (decision.error) return decision

    const target = decision.model
    const loaded = this.server.ready ? this.server.model : null
    if (!loaded || loaded.id !== target.id) {
      if (loaded) {
        this.log(`切换模型：${loaded.id} → ${target.id}（${decision.verdict?.reason || decision.reason || ''}）`)
        await this.server.stop({ reason: 'switch-model' })
      }
      writeServiceState({
        status: 'starting',
        port: this.server.port,
        pid: null,
        modelId: target.id,
        startedAt: Date.now(),
        ctx: decision.plan?.ctxTotal ?? null,
        error: null
      })
      try {
        await this.server.start(target, { ctx: decision.plan?.ctxTotal })
        writeServiceState({
          running: true,
          status: 'ready',
          port: this.server.port,
          pid: this.server.pid,
          modelId: target.id,
          startedAt: this.server.startedAt,
          ctx: this.server.ctx,
          error: null
        })
        this.#notifyService()
      } catch (error) {
        writeServiceState({
          status: 'error',
          port: this.server.port,
          pid: null,
          modelId: target.id,
          error: String(error?.message || error)
        })
        return {
          error: {
            code: 'LOCAL_LLM_LOAD_FAILED',
            message: `本地模型加载失败：${target.name}\n${String(error?.message || error)}`
          }
        }
      }
      this.server.model = target
    }
    this.server.touch()
    this.scheduleIdleUnload()
    return decision
  }

  /* ─────────────── 并发槽位（单模型多任务） ─────────────── */

  async acquire(options = {}) {
    const parallel = Math.max(1, Number(this.server.model?.parallel || 1))
    if (this.active < parallel) {
      this.active += 1
      this.clearIdle()
      return () => this.release()
    }
    const timeoutMs = options.timeoutMs ?? this.config.concurrency.queueTimeoutMs
    const waiter = { resolve: null, reject: null, timer: null, enqueuedAt: Date.now() }
    const promise = new Promise((resolve, reject) => {
      waiter.resolve = resolve
      waiter.reject = reject
      waiter.timer = setTimeout(() => {
        const index = this.queue.indexOf(waiter)
        if (index >= 0) this.queue.splice(index, 1)
        reject(
          Object.assign(new Error(`本地模型并发队列超时（${Math.round(timeoutMs / 1000)}s）：已在处理 ${this.active} 个任务`), {
            code: 'LOCAL_LLM_QUEUE_TIMEOUT'
          })
        )
      }, timeoutMs)
    })
    this.queue.push(waiter)
    this.log(`请求排队：第 ${this.queue.length} 位（并行槽位 ${parallel} 已满）`)
    return promise
  }

  release() {
    this.active = Math.max(0, this.active - 1)
    const next = this.queue.shift()
    if (next) {
      clearTimeout(next.timer)
      this.active += 1
      next.resolve(() => this.release())
    }
    if (this.active === 0) this.scheduleIdleUnload()
  }

  /* ─────────────── 空闲卸载 ─────────────── */

  clearIdle() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    this.idleDueAt = null
  }

  scheduleIdleUnload() {
    this.clearIdle()
    // 手动开关打开后服务是「钉住」的，不因空闲自动关掉；用户关开关才停。
    if (this.pinned) return
    if (!this.server.ready || !this.server.model) return
    const ms = idleTimeoutMs(this.server.model, this.config)
    this.idleDueAt = Date.now() + ms
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      this.idleDueAt = null
      if (this.active > 0 || this.queue.length > 0 || this.drawingDepth > 0) {
        this.scheduleIdleUnload()
        return
      }
      this.unload(`空闲 ${Math.round(ms / 1000)}s，自动卸载（模型越大保留越久）`).catch((error) =>
        this.log(`空闲卸载失败：${error?.message || error}`)
      )
    }, ms)
    this.idleTimer.unref?.()
  }

  /** 手动/自动卸载。 */
  async unload(reason = 'manual') {
    this.clearIdle()
    const model = this.server.model
    const port = this.server.port
    this.pinned = false
    if (!this.server.ready && !this.server.pid) {
      markServiceStopped(port)
      return { ok: true, alreadyUnloaded: true, reason }
    }
    await this.server.stop({ reason })
    markServiceStopped(port)
    this.stats.unloads += 1
    this.log(`已卸载本地模型${model ? `：${model.id}` : ''}（${reason}）`)
    this.#notifyService()
    return { ok: true, reason, modelId: model?.id ?? null }
  }

  /** 设置页「立即卸载」：正在生成时先等一小会儿。 */
  async unloadNow(reason = 'manual') {
    const deadline = Date.now() + 5000
    while ((this.active > 0 || this.queue.length > 0) && Date.now() < deadline) {
      await sleep(200)
    }
    return this.unload(reason)
  }

  /* ─────────────── 绘画让路 ─────────────── */

  isRemoteImageBackend() {
    try {
      const file = this.config.image.configFile
      if (!file || !fs.existsSync(file)) return false
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      const mode = raw?.comfy?.mode
      if (mode === 'remote') return true
      if (mode === 'local') return false
      // auto：看 baseUrl 是否指向本机
      const baseUrl = String(raw?.baseUrl || '')
      if (baseUrl && !/127\.0\.0\.1|localhost|\[::1\]/.test(baseUrl)) return true
      return false
    } catch {
      return false
    }
  }

  imageToolMatches(toolName) {
    if (!this.config.image.enabled) return false
    return (this.config.image.tools || []).includes(toolName)
  }

  /** 绘画开始：若显存不够 ComfyUI 用，就先卸语言模型；返回一个恢复函数。 */
  async yieldToDrawing(toolName) {
    if (!this.imageToolMatches(toolName)) return { skipped: true }
    if (this.isRemoteImageBackend()) {
      this.log(`绘画工具 ${toolName} 走远程后端，无需卸载语言模型`)
      return { skipped: true, remote: true }
    }
    const wasLoaded = this.server.ready
    const savedModel = this.server.model
    if (this.drawingDepth === 0) this.drawingStopped = false
    this.drawingDepth += 1
    if (this.drawingSaved === null) this.drawingSaved = { modelId: savedModel?.id ?? null, wasLoaded }
    this.clearIdle()

    let unloaded = false
    if (wasLoaded) {
      const sample = await this.sampleGpu(this.config)
      const need = this.config.image.comfyVramMb || 11000
      if (!sample.available || sample.freeMb < need) {
        this.log(
          `绘画让路：空闲 ${sample.available ? formatMb(sample.freeMb) : '未知'} < ComfyUI 需要 ${formatMb(need)}，卸载 ${savedModel?.id}`
        )
        await this.server.stop({ reason: `drawing:${toolName}` })
        this.stats.drawingYields += 1
        unloaded = true
      } else {
        this.log(`绘画让路：空闲 ${formatMb(sample.freeMb)} ≥ ${formatMb(need)}，语言模型可以留在显存里`)
      }
    }
    return { skipped: false, wasLoaded, unloaded, modelId: savedModel?.id ?? null }
  }

  /** 绘画结束：把刚才卸掉的语言模型装回来。 */
  async finishDrawing() {
    this.drawingDepth = Math.max(0, this.drawingDepth - 1)
    if (this.drawingDepth > 0) return { pending: true }
    const saved = this.drawingSaved
    this.drawingSaved = null
    if (!saved?.wasLoaded || !saved.modelId) return { ok: true, restored: false }
    // 用户在绘画期间关掉了开关：不要偷偷把服务再拉起来。
    if (this.drawingStopped) return { ok: true, restored: false, skipped: 'service-off' }
    const model = modelById(this.config, saved.modelId)
    if (!model) return { ok: false, restored: false }
    try {
      const result = await this.startService(saved.modelId)
      if (result.error) throw new Error(result.error.message)
      this.server.touch()
      this.log(`绘画结束，已重新加载语言模型 ${saved.modelId}`)
      return { ok: true, restored: true, modelId: saved.modelId }
    } catch (error) {
      this.log(`绘画结束后重载语言模型失败：${error?.message || error}`)
      return { ok: false, restored: false, error: String(error?.message || error) }
    }
  }

  async waitDrawingDone(timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (this.drawingDepth > 0 && Date.now() < deadline) await sleep(300)
  }

  async dispose() {
    this.clearIdle()
    for (const waiter of this.queue.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(Object.assign(new Error('插件已卸载'), { code: 'LOCAL_LLM_DISPOSED' }))
    }
    const port = this.server.port
    await this.server.stop({ reason: 'dispose' })
    markServiceStopped(port)
  }
}
