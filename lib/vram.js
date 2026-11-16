/**
 * 显存预算 → 上下文长度 的换算。
 *
 * 全部由 llama.cpp 自带的 `llama-fit-params.exe` 估算（它读 GGUF 元数据 +
 * 当前显卡参数，输出 权重/上下文/计算缓冲 三部分 MiB），不是拍脑袋的系数：
 *
 *   CUDA0 2857 3796 921
 *
 * 本模块只负责：探针缓存、线性求解、把结果对齐到 256 token、给出每槽可用长度。
 * 不调用任何大模型。
 */
import { execFile } from 'node:child_process'
import path from 'node:path'

const CACHE_TTL_MS = 10 * 60 * 1000
const cache = new Map()

export const MIN_SLOT_CTX = 8192
export const CTX_ALIGN = 256

/** 解析 llama-fit-params -fitp on 的输出，取第一块 CUDA 设备的估算。 */
export function parseFitOutput(stdout) {
  if (!stdout) return null
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = line.match(/^CUDA0\s+(\d+)\s+(\d+)\s+(\d+)\s*$/)
    if (!m) continue
    const modelMb = Number(m[1])
    const ctxMb = Number(m[2])
    const computeMb = Number(m[3])
    return { modelMb, ctxMb, computeMb, totalMb: modelMb + ctxMb + computeMb }
  }
  return null
}

export function fitBin(config) {
  return config?.llama?.fitBin || path.join(path.dirname(config?.llama?.bin || ''), 'llama-fit-params.exe')
}

function probeKey(model, ctx, config) {
  return [
    model?.path || model?.id,
    model?.parallel || 1,
    config?.llama?.kvType || 'f16',
    ctx
  ].join('|')
}

/** 单次估算；同参数 10 分钟内复用。 */
export async function probeMemory({ config, model, ctx, timeoutMs = 20000 }) {
  const key = probeKey(model, ctx, config)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value

  const bin = fitBin(config)
  const parallel = Math.max(1, model?.parallel || 1)
  const args = [
    '-m', model.path,
    '-c', String(ctx),
    '--parallel', String(parallel),
    '-ngl', String(model.ngl ?? 99),
    '-fa', 'on',
    '-fitp', 'on'
  ]
  const kv = config?.llama?.kvType
  if (kv) args.push('-ctk', String(kv), '-ctv', String(kv))
  if (Array.isArray(config?.llama?.extraArgs)) args.push(...config.llama.extraArgs)

  const stdout = await new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 << 20 }, (err, out) => {
      resolve(err && !out ? '' : out)
    })
  })
  const value = parseFitOutput(stdout)
  if (value) cache.set(key, { at: Date.now(), value })
  return value
}

export function clearPlanCache() {
  cache.clear()
}

function alignDown(ctx, align = CTX_ALIGN) {
  return Math.max(align, Math.floor(ctx / align) * align)
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value))
}

/**
 * 求「预算 budgetMb 下能开多长上下文」。
 *
 * probe 可注入（测试用），签名 async (ctx) => {totalMb,...} | null。
 * 返回 {ok:false, reason} 或完整计划。
 */
export async function fitContextToBudget({
  budgetMb,
  minSlotCtx = MIN_SLOT_CTX,
  parallel = 2,
  maxCtx = 196608,
  tolMb = 64,
  probe
}) {
  const minCtx = Math.min(maxCtx, alignDown(Math.max(2048, minSlotCtx * parallel)))
  const budget = Math.floor(Number(budgetMb) || 0)
  if (budget <= 0) return { ok: false, reason: 'BUDGET_INVALID', message: '可用显存预算必须大于 0' }

  const first = await probe(minCtx)
  if (!first) return { ok: false, reason: 'FIT_UNAVAILABLE', message: '无法调用 llama-fit-params 估算显存' }
  if (first.totalMb > budget) {
    return {
      ok: false,
      reason: 'BUDGET_TOO_SMALL',
      message: `预算 ${budget}MB 连最小上下文（每槽 ${minSlotCtx} token）都放不下：需要 ${first.totalMb}MB`,
      minimumMb: first.totalMb
    }
  }

  const top = await probe(maxCtx)
  if (top && top.totalMb <= budget) {
    return buildPlan(maxCtx, top, budget, parallel, maxCtx)
  }

  let lo = { ctx: minCtx, row: first }
  let hi = top ? { ctx: maxCtx, row: top } : null
  let best = lo

  // 用两点斜率给初值，再用割线迭代收敛（fit-params 的曲线分段线性，2~4 次足够）
  let guess = maxCtx
  if (hi) {
    const slope = (hi.row.totalMb - lo.row.totalMb) / (hi.ctx - lo.ctx)
    if (slope > 0) guess = lo.ctx + (budget - lo.row.totalMb) / slope
  }
  let ctx = alignDown(clamp(guess, minCtx, maxCtx))

  for (let i = 0; i < 5; i += 1) {
    ctx = alignDown(clamp(ctx, lo.ctx, hi ? hi.ctx : maxCtx))
    const row = await probe(ctx)
    if (!row) break
    if (row.totalMb <= budget) {
      if (row.totalMb > best.row.totalMb) best = { ctx, row }
      lo = { ctx, row }
      if (budget - row.totalMb <= tolMb) break
      const spare = budget - row.totalMb
      const next = hi
        ? ctx + ((hi.ctx - ctx) * spare) / Math.max(1, hi.row.totalMb - row.totalMb)
        : ctx + (spare / Math.max(1, row.totalMb / Math.max(1, ctx)))
      const aligned = alignDown(next)
      if (aligned <= ctx) break
      ctx = aligned
    } else {
      hi = { ctx, row }
      const next = lo.ctx + ((ctx - lo.ctx) * (budget - lo.row.totalMb)) / Math.max(1, row.totalMb - lo.row.totalMb)
      const aligned = alignDown(next)
      if (aligned >= ctx) {
        ctx = alignDown(ctx - CTX_ALIGN)
      } else {
        ctx = aligned
      }
    }
  }

  return buildPlan(best.ctx, best.row, budget, parallel, maxCtx)
}

function buildPlan(ctxTotal, row, budgetMb, parallel, maxCtx) {
  const slots = Math.max(1, parallel)
  const ctxSlot = Math.floor(ctxTotal / slots)
  return {
    ok: true,
    ctxTotal,
    ctxSlot,
    parallel: slots,
    maxCtx,
    modelMb: row.modelMb,
    kvMb: row.ctxMb,
    computeMb: row.computeMb,
    totalMb: row.totalMb,
    budgetMb,
    spareMb: Math.max(0, budgetMb - row.totalMb)
  }
}

/** 给 UI 用：预算 + 模型 → 计划（计划失败时把最小需求带回去）。 */
export async function planForModel({ config, model, budgetMb }) {
  return fitContextToBudget({
    budgetMb,
    parallel: model?.parallel || 1,
    maxCtx: model?.ctx || 196608,
    minSlotCtx: config?.context?.minSlotCtx || MIN_SLOT_CTX,
    probe: (ctx) => probeMemory({ config, model, ctx })
  })
}
