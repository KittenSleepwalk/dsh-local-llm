/**
 * 显存预算 → 上下文 的求解测试。
 * 用假的 probe（线性曲线）验证：预算上限、对齐、每槽换算、放不下时的报错。
 * 不启动 llama.cpp，不依赖真实显卡。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CTX_ALIGN,
  MIN_SLOT_CTX,
  clearPlanCache,
  fitContextToBudget,
  parseFitOutput,
  probeMemory
} from '../lib/vram.js'

/** 伪造估算器：权重 3000MB + 每 token 0.02MB 上下文 + 500MB 计算缓冲，按 2 槽计 */
function linearProbe() {
  const calls = []
  const probe = async (ctx) => {
    calls.push(ctx)
    return {
      modelMb: 3000,
      ctxMb: Math.round(ctx * 0.02),
      computeMb: 500,
      totalMb: 3000 + Math.round(ctx * 0.02) + 500
    }
  }
  probe.calls = calls
  return probe
}

test('parseFitOutput 取第一块 CUDA 设备的三段显存', () => {
  const value = parseFitOutput('load_backend: loaded CUDA\nCUDA0 2857 3796 921\n')
  assert.deepEqual(value, { modelMb: 2857, ctxMb: 3796, computeMb: 921, totalMb: 7574 })
  assert.equal(parseFitOutput('no fit output'), null)
  assert.equal(parseFitOutput(''), null)
})

test('预算刚好放得下最大上下文时直接取上限', async () => {
  const probe = linearProbe()
  const plan = await fitContextToBudget({ budgetMb: 10000, parallel: 2, maxCtx: 32768, probe })
  assert.equal(plan.ok, true)
  assert.equal(plan.ctxTotal, 32768)
  assert.equal(plan.ctxSlot, 16384)
  assert.ok(plan.totalMb <= 10000)
})

test('预算不足最大上下文时按预算反推，并且不超过预算', async () => {
  const probe = linearProbe()
  const budget = 5000
  const plan = await fitContextToBudget({ budgetMb: budget, parallel: 2, maxCtx: 196608, probe })
  assert.equal(plan.ok, true)
  assert.ok(plan.totalMb <= budget, `预计 ${plan.totalMb} 不应超过预算 ${budget}`)
  assert.ok(budget - plan.totalMb <= 128, `剩余 ${budget - plan.totalMb} 应贴近预算`)
  assert.equal(plan.ctxTotal % CTX_ALIGN, 0, '上下文要对齐到 256')
  assert.equal(plan.ctxSlot, Math.floor(plan.ctxTotal / 2))
  assert.equal(plan.modelMb + plan.kvMb + plan.computeMb, plan.totalMb)
})

test('连最小上下文都放不下时明确报 BUDGET_TOO_SMALL 并给最小需求', async () => {
  const probe = linearProbe()
  const plan = await fitContextToBudget({ budgetMb: 100, parallel: 2, minSlotCtx: MIN_SLOT_CTX, probe })
  assert.equal(plan.ok, false)
  assert.equal(plan.reason, 'BUDGET_TOO_SMALL')
  assert.ok(plan.minimumMb > 100)
  assert.match(plan.message, /放不下/)
})

test('预算非法时报 BUDGET_INVALID，不调用估算器', async () => {
  let called = 0
  const plan = await fitContextToBudget({
    budgetMb: 0,
    probe: async () => {
      called += 1
      return null
    }
  })
  assert.equal(plan.ok, false)
  assert.equal(plan.reason, 'BUDGET_INVALID')
  assert.equal(called, 0)
})

test('估算器不可用时报 FIT_UNAVAILABLE（调用方据此退回静态计划）', async () => {
  const plan = await fitContextToBudget({ budgetMb: 4096, probe: async () => null })
  assert.equal(plan.ok, false)
  assert.equal(plan.reason, 'FIT_UNAVAILABLE')
})

test('probeMemory 没有可执行文件时返回 null，不会抛异常', async () => {
  clearPlanCache()
  const value = await probeMemory({
    config: { llama: { fitBin: 'Z:\\no\\such\\llama-fit-params.exe', kvType: 'q8_0' } },
    model: { id: 'x', path: 'Z:\\no\\such.gguf', parallel: 2 },
    ctx: 8192,
    timeoutMs: 3000
  })
  assert.equal(value, null)
})
