/**
 * 真机（但不真占显存）验证「预算 → 上下文」集成链路：
 *   - 真实 config + 真实 llama-fit-params 估算器
 *   - 注入假显卡采样（空闲 14GB）与假 LlamaServer（只记录参数，不 spawn）
 * 输出每个预算下的 ctx、是否调用 start、以及传给 llama-server 的 -c 值。
 *
 * 用法：node tests-live/budget-live.mjs
 */
import { resolveConfig } from '../lib/config.js'
import { LocalLlmBroker } from '../lib/broker.js'

class RecordingServer {
  constructor() {
    this.status = 'stopped'
    this.model = null
    this.child = null
    this.pid = null
    this.ctx = null
    this.starts = []
    this.stops = 0
    this.loadMs = 0
    this.lastUsed = 0
    this.baseUrl = 'http://127.0.0.1:18924'
  }
  get ready() {
    return this.status === 'ready' && this.child !== null
  }
  async start(model, options = {}) {
    this.starts.push({ id: model.id, ctx: options.ctx })
    this.model = model
    this.ctx = options.ctx ?? model.ctx
    this.child = { pid: 9999 }
    this.pid = 9999
    this.status = 'ready'
  }
  async stop() {
    this.stops += 1
    this.child = null
    this.pid = null
    this.model = null
    this.ctx = null
    this.status = 'stopped'
  }
  touch() {
    this.lastUsed = Date.now()
  }
  snapshot() {
    return {
      status: this.status,
      modelId: this.model?.id ?? null,
      pid: this.pid,
      ctx: this.ctx,
      loadMs: this.loadMs,
      lastUsed: this.lastUsed,
      lastError: '',
      baseUrl: this.baseUrl
    }
  }
}

const idleGpu = {
  available: true,
  totalMb: 16376,
  usedMb: 2000,
  freeMb: 14376,
  util: 5,
  processes: [{ pid: 1234, name: 'explorer.exe', label: 'explorer.exe', usedMb: 300 }]
}

const config = resolveConfig({})
const server = new RecordingServer()
const broker = new LocalLlmBroker(config, { log: (m) => console.log('  ·', m), server, sampleGpu: async () => idleGpu })

console.log('模型：', config.models.map((m) => `${m.id}（${m.name}）`).join('、'))
console.log('默认预算：', config.context.vramBudgetMb > 0 ? `${config.context.vramBudgetMb}MB` : '自动')
console.log('')

for (const gb of [3.5, 4, 5, 6, 8, 10]) {
  const budgetMb = Math.round(gb * 1024)
  config.context.vramBudgetMb = budgetMb
  await broker.unloadNow('bench')
  const startedAt = Date.now()
  const result = await broker.ensureForRequest(config.models[0].id)
  const elapsed = Date.now() - startedAt
  if (result.error) {
    console.log(`${gb}GB → 失败 ${result.error.code}：${result.error.message.split('\n')[0]}`)
    continue
  }
  const last = server.starts[server.starts.length - 1]
  console.log(
    `${String(gb).padStart(4)}GB → ${result.model.id}  ctx ${last.ctx}（每槽 ${result.plan?.ctxSlot}），` +
      `预计 ${result.plan?.totalMb}MB，实际传入 -c ${last.ctx}，${elapsed}ms`
  )
}

console.log('')
console.log('状态里的预算字段：', JSON.stringify(broker.status().budget))
await broker.dispose()
