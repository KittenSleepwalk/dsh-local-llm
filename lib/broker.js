/**
 * 本地模型调度器（broker）。
 *
 * 所有决策都是确定性规则，不调用任何大语言模型：
 *  - 选哪个模型：显存/利用率阈值 + 模型体积排序（够用的大模型优先，不够再退兜底）
 *  - 什么时候卸：空闲计时器（模型越大等越久）+ 手动卸载 + 绘画让路
 *  - 多任务：同一个 llama-server 的 --parallel 槽位 + FIFO 队列，绝不新开第二个模型进程
 */

import fs from 'node:fs'

import { idleTimeoutMs, modelBudgetMb, modelById } from './config.js'
import { formatMb, formatUnavailableMessage, judgeFits, sampleGpu } from './gpu.js'
import { LlamaServer } from './llama.js'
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
    this.stats = {
      requests: 0,
      fallbackUses: 0,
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

  /** 候选顺序：请求的模型优先，其余按显存需求升序（兜底小模型在前）。 */
  candidates(requestedId) {
    const requested = modelById(this.config, requestedId)
    const rest = this.config.models
      .filter((m) => m.id !== requested?.id)
      .slice()
      .sort((a, b) => (a.vramMb || 0) - (b.vramMb || 0))
    return requested ? [requested, ...rest] : rest
  }

  async decide(requestedId) {
    const sample = await this.sampleGpu(this.config)
    const loaded = this.server.ready ? this.server.model : null
    const loadedVram = loaded ? loaded.vramMb || 0 : 0
    const attempted = []

    const requested = modelById(this.config, requestedId)
    if (!requested) {
      return {
        error: {
          code: 'LOCAL_LLM_UNKNOWN_MODEL',
          message: `未知的本地模型 id：${requestedId}。可用：${this.config.models.map((m) => m.id).join(', ')}`
        },
        sample
      }
    }

    // 1) 请求的模型已经在显存里 → 直接复用（不再重判，避免来回抖动）
    if (loaded && loaded.id === requested.id) {
      this.lastDecision = { at: Date.now(), modelId: requested.id, reused: true, sample, ctx: this.server.ctx }
      return { model: requested, reused: true, sample }
    }

    // 2) 请求的模型不在显存里：按预算算上下文，再看装不装得下（换模型时可回收当前模型的显存）
    const primary = await this.evaluate(requested, sample, loaded)
    if (primary.ok) {
      this.lastDecision = {
        at: Date.now(),
        modelId: requested.id,
        verdict: primary.verdict,
        plan: primary.plan,
        budgetMb: primary.priced.budgetMb,
        sample,
        reused: false
      }
      return {
        model: requested,
        verdict: primary.verdict,
        plan: primary.plan,
        budgetMb: primary.priced.budgetMb,
        sample,
        evict: loaded && loaded.id !== requested.id ? loaded : null
      }
    }
    attempted.push({ id: requested.id, name: requested.name, requiredMb: primary.verdict.requiredMb })

    // 3) 请求的模型装不下：若当前显存里已经是一个兜底模型，直接继续用它（不折腾）
    if (loaded && loaded.id !== requested.id) {
      this.lastDecision = {
        at: Date.now(),
        modelId: loaded.id,
        verdict: primary.verdict,
        sample,
        reused: true,
        fallback: true
      }
      return { model: loaded, reused: true, sample, reason: primary.verdict.reason }
    }

    // 4) 依次尝试兜底模型（体积升序）
    const rest = this.config.models
      .filter((m) => m.id !== requested.id)
      .slice()
      .sort((a, b) => (a.vramMb || 0) - (b.vramMb || 0))
    for (const candidate of rest) {
      const alt = await this.evaluate(candidate, sample, loaded)
      if (alt.ok) {
        this.stats.fallbackUses += 1
        this.lastDecision = {
          at: Date.now(),
          modelId: candidate.id,
          verdict: alt.verdict,
          plan: alt.plan,
          budgetMb: alt.priced.budgetMb,
          sample,
          fallback: true,
          blockedModel: requested.id,
          blockedReason: primary.verdict.reason
        }
        return { model: candidate, verdict: alt.verdict, plan: alt.plan, budgetMb: alt.priced.budgetMb, sample, fallback: true }
      }
      attempted.push({ id: candidate.id, name: candidate.name, requiredMb: alt.verdict.requiredMb })
    }

    this.stats.rejects += 1
    const message = formatUnavailableMessage(primary.verdict, sample, attempted)
    this.lastDecision = { at: Date.now(), error: primary.verdict.reason, sample, attempted }
    return { error: { code: primary.verdict.code || 'LOCAL_LLM_VRAM_LOW', message }, sample, verdict: primary.verdict }
  }

  /** 为一次对话请求确保模型就绪（含换模型、兜底、失败说明）。 */
  async ensureForRequest(requestedId) {
    if (!this.config.enabled) {
      return { error: { code: 'LOCAL_LLM_DISABLED', message: '本地模型插件已在配置里禁用（enabled=false）。' } }
    }
    if (this.drawingDepth > 0) {
      // 绘画进行中：语言模型已让路，等画完再服务，避免抢显存
      await this.waitDrawingDone(this.config.image.restoreTimeoutMs || 120000)
    }

    const decision = await this.decide(requestedId)
    if (decision.error) return decision

    const target = decision.model
    const loaded = this.server.ready ? this.server.model : null
    if (!loaded || loaded.id !== target.id) {
      if (loaded) {
        this.log(`切换模型：${loaded.id} → ${target.id}（${decision.verdict?.reason || decision.reason || ''}）`)
        await this.server.stop({ reason: 'switch-model' })
      }
      try {
        await this.server.start(target, { ctx: decision.plan?.ctxTotal })
      } catch (error) {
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
    if (!this.server.ready && !this.server.pid) {
      return { ok: true, alreadyUnloaded: true, reason }
    }
    await this.server.stop({ reason })
    this.stats.unloads += 1
    this.log(`已卸载本地模型${model ? `：${model.id}` : ''}（${reason}）`)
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
    const model = modelById(this.config, saved.modelId)
    if (!model) return { ok: false, restored: false }
    try {
      await this.ensureForRequest(saved.modelId)
      this.server.touch()
      this.scheduleIdleUnload()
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
    await this.server.stop({ reason: 'dispose' })
  }
}
