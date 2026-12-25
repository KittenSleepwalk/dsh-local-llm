/**
 * 设置页 API（lib/api.js 的 registerPluginApi）测试。
 * 用假 webServer 捕获路由，用假 broker 验证：
 *   GET  /state 返回状态 + 显卡 + 公开配置
 *   POST /unload 触发手动卸载
 *   POST /load 在判负时回 409，成功时回模型 id
 *   GET  /gpu
 * 不启动真实 HTTP 服务，也不需要真的加载模型。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { registerPluginApi } from '../lib/api.js'
import { DEFAULT_CONFIG } from '../lib/config.js'
import { TEST_MODEL, testConfig } from './fixtures.mjs'

function fakeRes() {
  const out = { status: 0, headers: null, body: '' }
  return {
    out,
    writeHead(status, headers) {
      out.status = status
      out.headers = headers
    },
    end(text) {
      out.body = text || ''
    }
  }
}

function fakeBroker(overrides = {}) {
  return {
    state: {
      status: 'ready',
      order: 1,
      lastDecision: { code: 'LOCAL_LLM_OK' }
    },
    server: { model: { id: 'spark-4b-q5km' }, status: 'ready', pid: 4242, baseUrl: 'http://127.0.0.1:1' },
    unloaded: 0,
    loaded: [],
    status() {
      return {
        status: 'ready',
        model: 'spark-4b-q5km',
        pid: 4242,
        slots: { used: 0, capacity: 2 },
        lastDecision: { code: 'LOCAL_LLM_OK' }
      }
    },
    async unloadNow(reason) {
      this.unloaded += 1
      return { unloaded: true, modelId: 'spark-4b-q5km', reason }
    },
    async serviceState() {
      return { running: true, status: 'ready', port: 18971, modelId: 'spark-4b-q5km' }
    },
    async startService(id) {
      this.loaded.push(id || 'spark-4b-q5km')
      if (this.failNext) return { error: { code: 'LOCAL_LLM_VRAM_LOW', message: '显存不够' } }
      return { model: { id: id || 'spark-4b-q5km' }, verdict: { code: 'LOCAL_LLM_OK' } }
    },
    async stopService(reason) {
      this.unloaded += 1
      return { ok: true, modelId: 'spark-4b-q5km', reason }
    },
    async ensureForRequest(id) {
      this.loaded.push(id)
      if (this.failNext) return { error: { code: 'LOCAL_LLM_VRAM_LOW', message: '显存不够' } }
      return { model: { id }, verdict: { code: 'LOCAL_LLM_OK' } }
    },
    installedModels() {
      return [TEST_MODEL]
    },
    ...overrides
  }
}

function makeCtx() {
  const routes = []
  return {
    routes,
    webServer: {
      register(spec) {
        routes.push(spec)
        return () => {}
      }
    },
    logger: () => () => {}
  }
}

async function call(handler, { method = 'GET', url = '/dsh-local-llm/api/state', body } = {}) {
  const res = fakeRes()
  const req = {
    url,
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
    }
  }
  await handler(req, res)
  const text = res.out.body || ''
  let parsed = null
  try { parsed = text ? JSON.parse(text) : null } catch { parsed = { raw: text } }
  return { status: res.out.status, body: parsed }
}

test('注册前缀路由 /dsh-local-llm/api', () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {})
  assert.equal(ctx.routes.length, 1)
  assert.equal(ctx.routes[0].kind, 'prefix')
  assert.equal(ctx.routes[0].path, '/dsh-local-llm/api')
  assert.equal(typeof ctx.routes[0].handler, 'function')
})

test('GET /state 返回状态、显卡与公开配置', async () => {
  const ctx = makeCtx()
  const config = testConfig()
  registerPluginApi(ctx, fakeBroker(), config, () => {})
  const { status, body } = await call(ctx.routes[0].handler)

  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.model, 'spark-4b-q5km')
  assert.ok(Array.isArray(body.gpu.processes), 'gpu 必须带进程列表')
  assert.equal(typeof body.gpu.available, 'boolean')
  assert.equal(body.config.brokerPort, DEFAULT_CONFIG.broker.port)
  // 默认没有内置模型：配置里只有夹具里的这一个
  assert.equal(body.config.models.length, 1)
  assert.equal(body.config.models[0].id, TEST_MODEL.id)
  // 新语义用 installed 取代 role（primary/fallback 概念已删除）
  assert.equal(body.config.models[0].installed, true)
  assert.equal('role' in body.config.models[0], false)
  // 不泄露绝对路径以外的运行细节也可接受，但 path 是本机路径、设置页需要展示
  assert.ok(body.config.models[0].path.endsWith('.gguf'))
})

test('GET /ui-asset 只提供白名单中的设置页徽记', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {})
  const handler = ctx.routes[0].handler

  const ok = fakeRes()
  await handler({ method: 'GET', url: '/dsh-local-llm/api/ui-asset?name=logo-emblem' }, ok)
  assert.equal(ok.out.status, 200)
  assert.equal(ok.out.headers['Content-Type'], 'image/png')
  assert.ok(Buffer.isBuffer(ok.out.body))
  assert.deepEqual([...ok.out.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])

  for (const name of ['', 'nope', '../package.json', 'logo-emblem/../package.json']) {
    const bad = fakeRes()
    await handler({ method: 'GET', url: '/dsh-local-llm/api/ui-asset?name=' + encodeURIComponent(name) }, bad)
    assert.equal(bad.out.status, 404)
  }
})

test('POST /unload 触发手动卸载并回状态', async () => {
  const ctx = makeCtx()
  const broker = fakeBroker()
  registerPluginApi(ctx, broker, testConfig(), () => {})
  const { status, body } = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/unload'
    , body: {}
  })

  assert.equal(status, 200)
  assert.equal(broker.unloaded, 1)
  assert.equal(body.ok, true)
  assert.equal(body.service.running, true)
  assert.equal(body.state.model, 'spark-4b-q5km')
})

test('POST /load 成功返回模型 id', async () => {
  const ctx = makeCtx()
  const broker = fakeBroker()
  registerPluginApi(ctx, broker, testConfig(), () => {})
  const { status, body } = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/load',
    body: { model: TEST_MODEL.id }
  })

  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.deepEqual(broker.loaded, [TEST_MODEL.id])
})

test('POST /load 判负时回 409 并带错误码', async () => {
  const ctx = makeCtx()
  const broker = fakeBroker()
  broker.failNext = true
  registerPluginApi(ctx, broker, testConfig(), () => {})
  const { status, body } = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/load',
    body: { model: TEST_MODEL.id }
  })

  assert.equal(status, 409)
  assert.equal(body.ok, false)
  assert.equal(body.error.code, 'LOCAL_LLM_VRAM_LOW')
})

test('GET /gpu 只回显卡采样', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {})
  const { status, body } = await call(ctx.routes[0].handler, { url: '/dsh-local-llm/api/gpu' })
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(typeof body.gpu.totalMb, 'number')
})

test('未知路径回 404', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {})
  const { status } = await call(ctx.routes[0].handler, { url: '/dsh-local-llm/api/nope' })
  assert.equal(status, 404)
})

test('POST /apply 未知模型回 404，且不会去写配置', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {})
  const { status, body } = await call(ctx.routes[0].handler, {
    url: '/dsh-local-llm/api/apply',
    method: 'POST',
    body: { modelId: 'nope', budgetMb: 8192 }
  })
  assert.equal(status, 404)
  assert.equal(body.ok, false)
})

test('POST /apply 负预算回 400', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {})
  const { status } = await call(ctx.routes[0].handler, {
    url: '/dsh-local-llm/api/apply',
    method: 'POST',
    body: { modelId: 'spark-4b-q5km', budgetMb: -1 }
  })
  assert.equal(status, 400)
})

function fakeRegistry() {
  return {
    registered: [],
    cancelled: [],
    models() {
      return [{ id: TEST_MODEL.id, name: 'Spark', weightsMb: 2863, vramMb: 7574, ctx: 196608, parallel: 2, exists: true }]
    },
    tasks() {
      return [{ taskId: 'dl-1', id: 'new-model', state: 'downloading', percent: 42 }]
    },
    task(id) {
      return id === 'dl-1' ? { taskId: 'dl-1', id: 'new-model', state: 'downloading' } : null
    },
    async register(spec) {
      if (!spec.source) throw Object.assign(new Error('缺少 source'), { code: 'BAD_SOURCE' })
      if (spec.id === 'spark-4b-q5km') throw Object.assign(new Error('已存在'), { code: 'ID_EXISTS' })
      this.registered.push(spec)
      return { ok: true, state: 'downloading', task: { taskId: 'dl-2', id: spec.id || 'auto' } }
    },
    cancel(id) {
      this.cancelled.push(id)
      return { ok: true, taskId: id, state: 'cancelled' }
    }
  }
}

test('GET /models 与 /downloads 返回注册表内容', async () => {
  const ctx = makeCtx()
  const registry = fakeRegistry()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {}, registry)
  const models = await call(ctx.routes[0].handler, { url: '/dsh-local-llm/api/models' })
  assert.equal(models.status, 200)
  assert.equal(models.body.models[0].id, 'spark-4b-q5km')
  const downloads = await call(ctx.routes[0].handler, { url: '/dsh-local-llm/api/downloads' })
  assert.equal(downloads.status, 200)
  assert.equal(downloads.body.tasks[0].taskId, 'dl-1')
  const one = await call(ctx.routes[0].handler, { url: '/dsh-local-llm/api/downloads?taskId=dl-1' })
  assert.equal(one.body.tasks[0].state, 'downloading')
})

test('POST /models/register 走注册表，错误码映射到 HTTP', async () => {
  const ctx = makeCtx()
  const registry = fakeRegistry()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {}, registry)

  const ok = await call(ctx.routes[0].handler, {
    url: '/dsh-local-llm/api/models/register',
    method: 'POST',
    body: { source: 'https://example.com/x.gguf', id: 'new-model' }
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.task.taskId, 'dl-2')
  assert.equal(registry.registered.length, 1)

  const bad = await call(ctx.routes[0].handler, {
    url: '/dsh-local-llm/api/models/register',
    method: 'POST',
    body: { id: 'x' }
  })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /source/)

  const dup = await call(ctx.routes[0].handler, {
    url: '/dsh-local-llm/api/models/register',
    method: 'POST',
    body: { source: '/tmp/a.gguf', id: 'spark-4b-q5km' }
  })
  assert.equal(dup.status, 409)
  assert.match(dup.body.error, /已存在/)
})

test('POST /downloads/cancel 调用注册表取消', async () => {
  const ctx = makeCtx()
  const registry = fakeRegistry()
  registerPluginApi(ctx, fakeBroker(), testConfig(), () => {}, registry)
  const res = await call(ctx.routes[0].handler, {
    url: '/dsh-local-llm/api/downloads/cancel',
    method: 'POST',
    body: { taskId: 'dl-1' }
  })
  assert.equal(res.status, 200)
  assert.deepEqual(registry.cancelled, ['dl-1'])
})
