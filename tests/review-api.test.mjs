/**
 * 复核相关 HTTP 路由测试（/review、/review/models、/review/config）。
 * 用临时运行目录，避免写脏真实的 ~/.dsh/local-llm/config.json。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-local-llm-review-'))
process.env.DSH_LOCAL_LLM_DIR = tmp

const { registerPluginApi } = await import('../lib/api.js')
const { resolveConfig, CONFIG_FILE } = await import('../lib/config.js')

function fakeRes() {
  const out = { status: 0, body: '' }
  return {
    out,
    writeHead(status) {
      out.status = status
    },
    end(text) {
      out.body = text || ''
    }
  }
}

function fakeBroker() {
  return {
    server: { model: null, status: 'stopped' },
    status() {
      return { status: 'stopped', modelId: null, active: 0, queued: 0 }
    },
    async unloadNow() {
      return { unloaded: true }
    },
    async ensureForRequest(id) {
      return { model: { id } }
    }
  }
}

function makeCtx() {
  const routes = []
  return {
    routes,
    webServer: { register: (spec) => (routes.push(spec), () => {}) }
  }
}

async function call(handler, { method = 'GET', url, body } = {}) {
  const res = fakeRes()
  const req = {
    url,
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
    }
  }
  await handler(req, res)
  let parsed = null
  try {
    parsed = res.out.body ? JSON.parse(res.out.body) : null
  } catch {
    parsed = { raw: res.out.body }
  }
  return { status: res.out.status, body: parsed }
}

function deps(overrides = {}) {
  return {
    listReviewModels: async () => [{ provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-flash', name: 'V4 Flash' }],
    reviewTarget: () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash', auto: false }),
    readAnswer: async (sessionId, messageId) =>
      sessionId === 'nope' ? null : { question: '1+1?', answer: '等于 3', messageId },
    review: async ({ answer }) => ({
      ok: true,
      verdict: 'needs_fix',
      label: '建议修正',
      issues: ['算术错误'],
      corrected: '等于 2',
      provider: 'deepseek-official',
      model: 'deepseek-v4-flash',
      ms: 88
    }),
    ...overrides
  }
}

test('GET /review/models 返回远端模型清单并排除 local', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), resolveConfig({}), () => {}, null, deps())
  const res = await call(ctx.routes[0].handler, { url: '/dsh-local-llm/api/review/models' })
  assert.equal(res.status, 200)
  assert.equal(res.body.models.length, 1)
  assert.equal(res.body.models[0].provider, 'deepseek-official')
  assert.ok(!res.body.models.some((m) => m.provider === 'local'))
})

test('POST /review 用 sessionId 取回答并复核', async () => {
  const ctx = makeCtx()
  let seen = null
  const hook = deps({ review: async (payload) => ((seen = payload), { ok: true, verdict: 'ok', label: '通过', issues: [], corrected: '', ms: 5 }) })
  registerPluginApi(ctx, fakeBroker(), resolveConfig({}), () => {}, null, hook)
  const res = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/review',
    body: { sessionId: 's1', messageId: 'm1' }
  })
  assert.equal(res.status, 200)
  assert.equal(seen.answer, '等于 3')
  assert.equal(seen.question, '1+1?')
  assert.equal(res.body.result.verdict, 'ok')
})

test('POST /review 没有回答时返回 400', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), resolveConfig({}), () => {}, null, deps())
  const res = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/review',
    body: { sessionId: 'nope' }
  })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /没有找到/)
})

test('POST /review 未配置复核模型时返回 409', async () => {
  const ctx = makeCtx()
  const hook = deps({ review: async () => ({ ok: false, error: 'NOT_CONFIGURED' }) })
  registerPluginApi(ctx, fakeBroker(), resolveConfig({}), () => {}, null, hook)
  const res = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/review',
    body: { text: '答案' }
  })
  assert.equal(res.status, 409)
  assert.equal(res.body.error, 'NOT_CONFIGURED')
})

test('POST /review/config 拒绝 local provider', async () => {
  const ctx = makeCtx()
  registerPluginApi(ctx, fakeBroker(), resolveConfig({}), () => {}, null, deps())
  const res = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/review/config',
    body: { auto: true, provider: 'local', model: 'spark-4b-q5km' }
  })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /local/)
})

test('POST /review/config 保存开关与模型并写进 config.json', async () => {
  const ctx = makeCtx()
  const config = resolveConfig({})
  registerPluginApi(ctx, fakeBroker(), config, () => {}, null, deps())
  const res = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/review/config',
    body: { auto: true, provider: 'deepseek-official', model: 'deepseek-v4-flash' }
  })
  assert.equal(res.status, 200)
  assert.equal(config.review.auto, true)
  assert.equal(config.review.provider, 'deepseek-official')
  const written = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
  assert.equal(written.review.auto, true)
  assert.equal(written.review.model, 'deepseek-v4-flash')
})

test('POST /review/config 允许清空选择（只保留手动复核）', async () => {
  const ctx = makeCtx()
  const config = resolveConfig({})
  registerPluginApi(ctx, fakeBroker(), config, () => {}, null, deps())
  const res = await call(ctx.routes[0].handler, {
    method: 'POST',
    url: '/dsh-local-llm/api/review/config',
    body: { auto: false, provider: '', model: '' }
  })
  assert.equal(res.status, 200)
  assert.equal(config.review.provider, '')
  assert.equal(config.review.auto, false)
})

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})
