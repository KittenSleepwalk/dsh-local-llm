/**
 * 真机联调：模型注册（不下载、不写真实配置）
 *
 * 用本机已有的 GGUF 走一遍「登记 → 出现在模型清单 → 重复 id 拒绝 → adapter.listModels 可见」，
 * 只改内存里的 config，不写 $DSH_HOME/local-llm/config.json。
 *
 * 用法：node tests-live/registry-live.mjs
 */
import path from 'node:path'
import assert from 'node:assert/strict'

import { ModelRegistry } from '../lib/registry.js'
import { LocalLlmAdapter } from '../lib/adapter.js'
import { resolveConfig, MODELS_DIR } from '../lib/config.js'

const config = resolveConfig({})
const saved = []
const registry = new ModelRegistry(config, {
  save: (patch) => saved.push(patch),
  estimate: async () => ({ vramMb: 4000 }),
  log: (line) => console.log('  ' + line)
})

const fallback = config.models.find((m) => m.role === 'fallback') || config.models[1]
const file = path.join(MODELS_DIR, path.basename(fallback.path))
console.log(`[1] 本机模型文件：${file}`)

const result = await registry.register({
  source: file,
  id: 'live-test-copy',
  name: '真机注册测试副本',
  role: 'fallback'
})
assert.equal(result.ok, true)
assert.equal(result.state, 'done')
assert.equal(result.model.id, 'live-test-copy')
console.log(`[2] 登记成功：${result.model.id}（${result.model.weightsMb}MB，预计显存 ${result.model.vramMb}MB）`)

const list = registry.models()
assert.ok(list.some((m) => m.id === 'live-test-copy'))
console.log(`[3] 清单：${list.map((m) => `${m.id}(${m.role})`).join(', ')}`)

const adapter = new LocalLlmAdapter(config, { server: {} })
const models = await adapter.listModels('local')
assert.ok(models.some((m) => m.id === 'live-test-copy'))
console.log(`[4] adapter.listModels 立刻可见：${models.map((m) => m.id).join(', ')}`)

await assert.rejects(
  () => registry.register({ source: file, id: 'live-test-copy' }),
  (err) => err.code === 'ID_EXISTS'
)
console.log('[5] 重复 id 被拒绝（ID_EXISTS）')

assert.equal(saved.length, 1)
assert.equal(saved[0].models[0].id, 'live-test-copy')
console.log(`[6] 持久化补丁已生成（未落盘）：${JSON.stringify(saved[0]).slice(0, 120)}…`)

console.log('\nregistry live: 全部通过')
