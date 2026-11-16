/**
 * 真机验证设置页 API 的「预算 → 上下文」两条路由（不加载模型、不占显存）：
 *   GET  /plan?budgetMb=…   真实 llama-fit-params 估算
 *   POST /apply {modelId,budgetMb} 按模型保存预算（写 $DSH_HOME/local-llm/config.json）
 *
 * 用法：node tests-live/api-live.mjs
 */
import { registerPluginApi } from '../lib/api.js'
import { resolveConfig } from '../lib/config.js'

const ctx = {
  routes: [],
  webServer: {
    register(spec) {
      this.owner.routes.push(spec)
      return () => {}
    },
    owner: null
  },
  logger: () => () => {}
}
ctx.webServer.owner = ctx

const broker = {
  config: null,
  server: { model: null, status: 'stopped', pid: null, baseUrl: 'http://127.0.0.1:18924' },
  status: () => ({ server: { modelId: null, status: 'stopped' }, active: 0, queued: 0 }),
  async unloadNow() {
    return { unloaded: false, alreadyUnloaded: true }
  },
  async ensureForRequest(id) {
    return { error: { code: 'SKIP', message: `测试模式不真的加载 ${id}` } }
  }
}

const config = resolveConfig({})
broker.config = config
registerPluginApi(ctx, broker, config, (m) => console.log('  ·', m))
const handler = ctx.routes[0].handler

async function call(method, path, body) {
  let status = 0
  let text = ''
  const res = {
    writeHead(code) {
      status = code
    },
    end(chunk) {
      text = chunk || ''
    }
  }
  const req = {
    method,
    url: path,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
    }
  }
  await handler(req, res)
  return { status, body: text ? JSON.parse(text) : null }
}

for (const gb of [4, 5, 6, 8]) {
  const r = await call('GET', `/dsh-local-llm/api/plan?budgetMb=${Math.round(gb * 1024)}&modelId=spark-4b-q5km`)
  const p = r.body?.plan || {}
  console.log(
    `${gb}GB → HTTP ${r.status} ok=${r.body?.ok} ` +
      (p.ok ? `ctx ${p.ctxTotal}（每槽 ${p.ctxSlot}），预计 ${p.totalMb}MB` : `放不下：${p.message}`) +
      (r.body?.warning ? `\n       ⚠ ${r.body.warning}` : '')
  )
}

const bad = await call('GET', '/dsh-local-llm/api/plan?budgetMb=0')
console.log('budgetMb=0 →', bad.status, bad.body?.error)

const applied = await call('POST', '/dsh-local-llm/api/apply', { modelId: 'spark-4b-q5km', budgetMb: 0 })
console.log('apply 0（该模型恢复自动）→', applied.status, applied.body?.ok === true ? '已保存' : JSON.stringify(applied.body))
