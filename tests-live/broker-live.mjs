/**
 * 真机联调：不经过 DSH，直接驱动 broker，验证
 *  1) 真实加载主模型（显存增量、加载耗时）
 *  2) 单进程并发 2 个请求（同一模型多槽，而不是开两个 llama-server）
 *  3) 空闲自动卸载（短 idle 配置）
 *  4) 显存不足规则（用超大 safetyMb 强制判负，验证错误里带占用进程）
 *
 * 用法：
 *   node tests-live/broker-live.mjs            # 1+2+3
 *   node tests-live/broker-live.mjs gate       # 只跑 4
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { resolveConfig, resetConfigCache, CONFIG_FILE } from '../lib/config.js'
import { LocalLlmBroker } from '../lib/broker.js'
import { sampleGpu, formatMb } from '../lib/gpu.js'
import { writeFileSync, rmSync, existsSync } from 'node:fs'

const mode = process.argv[2] || 'main'
const log = (msg) => console.log(`[live] ${msg}`)

function restoreConfig() {
  try {
    rmSync(CONFIG_FILE, { force: true })
  } catch {
    /* ignore */
  }
  resetConfigCache()
}

async function chat(baseUrl, text) {
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'spark-4b-q5km',
      messages: [{ role: 'user', content: text }],
      max_tokens: 64,
      chat_template_kwargs: { enable_thinking: false }
    })
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
  const body = await res.json()
  return body.choices?.[0]?.message?.content || ''
}

const before = await sampleGpu(resolveConfig())
log(`初始显存：已用 ${formatMb(before.usedMb)}，空闲 ${formatMb(before.freeMb)}，利用率 ${before.util}%`)

if (mode === 'gate') {
  // 故意把安全余量调到比整卡还大，强制规则判负
  writeFileSync(CONFIG_FILE, JSON.stringify({ gpu: { safetyMb: 40000 } }), 'utf8')
  resetConfigCache()
  const config = resolveConfig()
  const broker = new LocalLlmBroker(config, { log: (m) => console.log(`  ${m}`) })
  try {
    const decision = await broker.ensureForRequest('spark-4b-q5km')
    assert.ok(decision.error, '预期规则判负')
    assert.equal(decision.error.code, 'LOCAL_LLM_VRAM_LOW')
    log(`判负码：${decision.error.code}`)
    log(`聊天提示：\n${decision.error.message}`)
    assert.match(decision.error.message, /显存|显卡/)
  } finally {
    await broker.dispose()
    restoreConfig()
  }
  log('gate 场景通过（模型未加载，显存没被占用）')
  process.exit(0)
}

// 短空闲：4 秒
writeFileSync(CONFIG_FILE, JSON.stringify({ idle: { baseMs: 4000, perGbMs: 0, minMs: 4000, maxMs: 4000 } }), 'utf8')
resetConfigCache()
const config = resolveConfig()
const broker = new LocalLlmBroker(config, { log: (m) => console.log(`  ${m}`) })

try {
  const t0 = Date.now()
  const decision = await broker.ensureForRequest('spark-4b-q5km')
  assert.ok(!decision.error, `规则判负：${decision.error?.message}`)
  const loadMs = Date.now() - t0
  const status = broker.status()
  const after = await sampleGpu(config)
  log(`模型已加载：${status.server.modelId} pid=${status.server.pid} 耗时 ${(loadMs / 1000).toFixed(1)}s`)
  log(`显存：已用 ${formatMb(after.usedMb)}（增量 ${formatMb(after.usedMb - before.usedMb)}），利用率 ${after.util}%`)
  assert.ok(after.usedMb - before.usedMb > 2500, '显存增量应大于 2.5GB')

  // 并发 2 个请求：应命中同一 pid，不新起第二个 llama-server
  const pids = new Set()
  const results = await Promise.all([
    chat(broker.server.baseUrl, '用一句话说明什么是递归。').then((text) => {
      pids.add(broker.server.pid)
      return text
    }),
    chat(broker.server.baseUrl, '用一句话说明什么是哈希表。').then((text) => {
      pids.add(broker.server.pid)
      return text
    })
  ])
  log(`并发 2 请求：${results.map((r) => `${r.slice(0, 24)}…`).join(' | ')}`)
  assert.equal(pids.size, 1, '并发期间必须只有一个 llama-server 进程')
  assert.equal(broker.server.pid !== null, true)

  // 空闲自动卸载
  await new Promise((resolve) => setTimeout(resolve, 7000))
  const idleStatus = broker.status()
  const freed = await sampleGpu(config)
  log(`空闲 7s 后：status=${idleStatus.server.status} loaded=${Boolean(idleStatus.server.modelId)}`)
  log(`显存回落到 ${formatMb(freed.usedMb)}（释放 ${formatMb(after.usedMb - freed.usedMb)}）`)
  assert.equal(idleStatus.server.status, 'stopped', '空闲后应已卸载')
  assert.ok(after.usedMb - freed.usedMb > 2000, '卸载后显存应释放')
  log('主流程通过：加载 / 单进程并发 / 空闲卸载 / 显存释放')
} finally {
  await broker.dispose()
  restoreConfig()
}
