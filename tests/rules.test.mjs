/** 纯规则测试：显存判定、进程命名、空闲时长、配置合并。不加载模型、不碰显卡。 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG, idleTimeoutMs, mergeConfig, modelBudgetMb, modelById } from '../lib/config.js'
import { describeProcess, judgeFits } from '../lib/gpu.js'
import { TEST_MODEL, testConfig } from './fixtures.mjs'

const config = testConfig()

function sample(overrides = {}) {
  return {
    available: true,
    totalMb: 16376,
    usedMb: 2200,
    freeMb: 14176,
    util: 5,
    processes: [],
    ...overrides
  }
}

test('显存充足时允许加载模型', () => {
  const verdict = judgeFits(sample(), 5900, config, { selfPids: [] })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.requiredMb, 5900 + config.gpu.safetyMb)
})

test('利用率打满时拒绝，并给出占用进程（游戏名被翻译）', () => {
  const verdict = judgeFits(
    sample({
      util: 96,
      usedMb: 12000,
      freeMb: 4376,
      processes: [
        { pid: 4242, name: 'DeltaForceClient-Win64-Shipping.exe', usedMb: 9000, label: '[游戏] 三角洲行动', exe: 'DeltaForceClient-Win64-Shipping.exe' }
      ]
    }),
    5900,
    config,
    { selfPids: [] }
  )
  assert.equal(verdict.ok, false)
  assert.equal(verdict.code, 'LOCAL_LLM_GPU_BUSY')
  assert.match(verdict.reason, /96/)
  assert.equal(verdict.blockers[0].label, '[游戏] 三角洲行动')
})

test('空闲显存不够时给出缺口，且换模型可回收旧显存', () => {
  const tight = sample({ usedMb: 12000, freeMb: 4376 })
  const withoutReclaim = judgeFits(tight, 5900, config, { selfPids: [] })
  assert.equal(withoutReclaim.ok, false)
  assert.equal(withoutReclaim.code, 'LOCAL_LLM_VRAM_LOW')

  const withReclaim = judgeFits(tight, 5900, config, { selfPids: [], reclaimMb: 4800 })
  assert.equal(withReclaim.ok, true)
})

test('有其它计算进程时额外要求竞争余量', () => {
  const busy = sample({
    util: 60,
    usedMb: 6000,
    freeMb: 10376,
    processes: [{ pid: 77, name: 'render.exe', usedMb: 3800, label: 'render.exe', exe: 'render.exe' }]
  })
  // 5900 + 1024 + 1500 = 8424 < 10376 → 仍然可以
  assert.equal(judgeFits(busy, 5900, config, { selfPids: [] }).ok, true)
  // 9000 + 1024 + 1500 = 11524 > 10376 → 不够
  const verdict = judgeFits(busy, 9000, config, { selfPids: [] })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.requiredMb, 9000 + config.gpu.safetyMb + config.gpu.competitionFreeMb)
})

test('自己的 llama-server 进程不算竞争者', () => {
  const own = sample({
    usedMb: 6000,
    freeMb: 10376,
    processes: [{ pid: 999, name: 'llama-server.exe', usedMb: 5800, label: '[本地模型] llama.cpp（本插件）', exe: 'llama-server.exe' }]
  })
  assert.equal(judgeFits(own, 5900, config, { selfPids: [999] }).ok, true)
  assert.equal(judgeFits(own, 5900, config, { selfPids: [] }).blockers.length, 1)
})

test('读不到显卡时降级放行，而不是直接失败', () => {
  const verdict = judgeFits({ available: false, error: 'nvidia-smi not found' }, 5900, config, {})
  assert.equal(verdict.ok, true)
  assert.equal(verdict.degraded, true)
})

test('进程名映射成用户能看懂的名字', () => {
  assert.equal(describeProcess('C:\\Games\\DeltaForce\\DeltaForceClient-Win64-Shipping.exe', 9000, 1).label, '[游戏] 三角洲行动')
  assert.equal(describeProcess('python.exe', 3000, 2).label, '[计算] Python')
  assert.equal(describeProcess('unknown-app.exe', 100, 3).label, 'unknown-app.exe')
})

test('空闲卸载时长随模型体积增长，且有上下限', () => {
  const small = idleTimeoutMs({ weightsMb: 300 }, config)
  const large = idleTimeoutMs({ weightsMb: 4096 }, config)
  const huge = idleTimeoutMs({ weightsMb: 1024 * 32 }, config)
  assert.ok(small < large)
  assert.ok(large <= config.idle.maxMs)
  assert.equal(huge, config.idle.maxMs)
  assert.ok(small >= config.idle.minMs)
})

test('配置深合并：模型按 id 覆盖，其余字段保留', () => {
  const merged = mergeConfig(testConfig(), {
    models: [{ id: TEST_MODEL.id, vramMb: 7000 }],
    idle: { baseMs: 5000 }
  })
  assert.equal(modelById(merged, TEST_MODEL.id).vramMb, 7000)
  assert.equal(modelById(merged, TEST_MODEL.id).ctx, TEST_MODEL.ctx)
  // 默认没有内置模型，只给了这一个 → 合并后仍只有一个
  assert.equal(merged.models.length, 1)
  assert.equal(merged.idle.baseMs, 5000)
  assert.equal(merged.idle.maxMs, DEFAULT_CONFIG.idle.maxMs)
})

test('每个模型有独立预算，且优先于全局预算', () => {
  const own = mergeConfig(DEFAULT_CONFIG, {
    context: { budgets: { 'spark-4b-q5km': 8192, 'spark-4b-iq4xs': 0 } },
    models: []
  })
  assert.equal(modelBudgetMb(own, 'spark-4b-q5km'), 8192)
  // 显式写了 0 = 这个模型自动，不再继承全局
  assert.equal(modelBudgetMb(own, 'spark-4b-iq4xs'), 0)
  // 没写过的模型才回落到全局
  assert.equal(modelBudgetMb(own, 'no-such-model'), 0)
  const withGlobal = mergeConfig(own, { context: { vramBudgetMb: 6144 } })
  assert.equal(modelBudgetMb(withGlobal, 'spark-4b-q5km'), 8192)
  assert.equal(modelBudgetMb(withGlobal, 'spark-4b-iq4xs'), 0)
  assert.equal(modelBudgetMb(withGlobal, 'no-such-model'), 6144)
})
