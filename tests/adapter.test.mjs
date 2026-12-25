/**
 * Adapter 测试：用一个本地假 llama-server（SSE）验证 chunk 映射、工具调用、
 * 错误 finish，以及「判定不过时根本不发请求」。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { LocalLlmAdapter, toOpenAiMessages } from '../lib/adapter.js'
import { TEST_MODEL, testConfig } from './fixtures.mjs'

const config = testConfig()

function fakeBroker({ model = TEST_MODEL, error = null, baseUrl } = {}) {
  return {
    ensureForRequest: async () => (error ? { error } : { model }),
    acquire: async () => () => {},
    // 手动开关模型：服务跑着时 listModels 才返回 local 模型
    server: { ready: true, baseUrl, touch() {} }
  }
}

async function withServer(handler, fn) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    return await fn(baseUrl)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

async function collect(adapter, options) {
  const chunks = []
  for await (const chunk of adapter.stream(options)) chunks.push(chunk)
  return chunks
}

const userMessage = { role: 'user', content: [{ type: 'text', text: '你好' }] }

test('SSE 文本流映射为 block-start / text-delta / block-end / finish', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{"content":"好"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":2}}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
  }, async (baseUrl) => {
    const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl }), {})
    const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
    const types = chunks.map((c) => c.type)
    assert.deepEqual(types, ['block-start', 'text-delta', 'text-delta', 'block-end', 'usage', 'finish'])
    assert.equal(chunks[0].blockType, 'text')
    assert.equal(chunks[1].text + chunks[2].text, '你好')
    assert.equal(chunks[3].block.text, '你好')
    assert.deepEqual(chunks[5].reason, { kind: 'stop' })
  })
})

test('工具调用增量聚合成完整 block', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n')
    res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a.txt\\"}"}}]}}]}\n\n')
    res.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
  }, async (baseUrl) => {
    const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl }), {})
    const chunks = await collect(adapter, {
      provider: 'local',
      model: TEST_MODEL.id,
      messages: [userMessage],
      tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } }]
    })
    const finish = chunks.at(-1)
    assert.deepEqual(finish.reason, { kind: 'tool-calls' })
    const blockEnd = chunks.find((c) => c.type === 'block-end')
    assert.equal(blockEnd.block.type, 'tool-call')
    assert.equal(blockEnd.block.name, 'read_file')
    assert.deepEqual(JSON.parse(blockEnd.block.arguments), { path: 'a.txt' })
    assert.equal(blockEnd.block.id, 'call_1')
  })
})

test('判定不通过时只发 error finish（规范码），不碰网络', async () => {
  let touched = false
  const broker = fakeBroker({ baseUrl: 'http://127.0.0.1:1' })
  broker.ensureForRequest = async () => {
    touched = true
    return { error: { code: 'LOCAL_LLM_VRAM_LOW', message: '显存不够：[游戏] 三角洲行动' } }
  }
  const adapter = new LocalLlmAdapter(config, broker, {})
  const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
  assert.equal(touched, true)
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].type, 'finish')
  assert.equal(chunks[0].reason.kind, 'error')
  assert.equal(chunks[0].reason.failure.code, 'MODEL_UNSUPPORTED', '内部码必须收窄成宿主规范码')
  assert.match(chunks[0].reason.failure.message, /三角洲行动/)
})

test('上游 HTTP 错误转成 error finish', async () => {
  await withServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' })
    res.end('boom')
  }, async (baseUrl) => {
    const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl }), {})
    const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'SERVER', '5xx 归为可重试的 provider 故障')
  })
})

test('上游 4xx 用规范码 HTTP_<status>', async () => {
  await withServer((req, res) => {
    res.writeHead(422, { 'Content-Type': 'text/plain' })
    res.end('bad request')
  }, async (baseUrl) => {
    const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl }), {})
    const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
    assert.equal(chunks.at(-1).reason.failure.code, 'HTTP_422')
  })
})

test('未知内部错误码收窄为 UNKNOWN，不把私有码透传给宿主', async () => {
  const broker = fakeBroker({ baseUrl: 'http://127.0.0.1:1' })
  broker.ensureForRequest = async () => ({ error: { code: 'LOCAL_LLM_BRAND_NEW', message: '还没登记的码' } })
  const adapter = new LocalLlmAdapter(config, broker, {})
  const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
  assert.equal(chunks[0].reason.failure.code, 'UNKNOWN')
  assert.match(chunks[0].reason.failure.message, /还没登记的码/)
})

test('调用方取消产出 aborted finish，而不是 error', async () => {
  const controller = new AbortController()
  controller.abort()
  const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl: 'http://127.0.0.1:1' }), {})
  const chunks = await collect(adapter, {
    provider: 'local',
    model: TEST_MODEL.id,
    messages: [userMessage],
    signal: controller.signal
  })
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].reason.kind, 'aborted')
  assert.equal(chunks[0].reason.failure.code, 'ABORTED')
})

test('上游没有任何内容时产出 EMPTY_RESPONSE', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
  }, async (baseUrl) => {
    const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl }), {})
    const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
    assert.equal(chunks.length, 1)
    assert.equal(chunks[0].reason.kind, 'error')
    assert.equal(chunks[0].reason.failure.code, 'EMPTY_RESPONSE')
  })
})

test('imageRequestTarget 给出完整的四字段预算', () => {
  const adapter = new LocalLlmAdapter(config, fakeBroker(), {})
  const target = adapter.imageRequestTarget('local', TEST_MODEL.id, { width: 800, height: 600, bytes: 123456 })
  assert.deepEqual(target, { width: 800, height: 600, maxImageBytes: 123456, imageTargetBytes: 123456 })
})

test('消息转换：system/developer/tool 与工具调用', () => {
  const messages = toOpenAiMessages({
    system: 'be nice',
    messages: [
      { role: 'developer', content: [{ type: 'text', text: 'dev rule' }] },
      { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image', data: 'x' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool-call', id: 'call_9', name: 'x', arguments: '{"a":1}' }
        ]
      },
      { role: 'tool', source: { kind: 'tool', callId: 'call_9' }, content: [{ type: 'text', text: 'result' }] }
    ]
  })
  assert.deepEqual(messages[0], { role: 'system', content: 'be nice' })
  assert.deepEqual(messages[1], { role: 'system', content: 'dev rule' })
  assert.equal(messages[2].role, 'user')
  assert.match(messages[2].content, /hi/)
  assert.match(messages[2].content, /图片已省略/)
  assert.equal(messages[3].tool_calls[0].id, 'call_9')
  assert.deepEqual(messages[4], { role: 'tool', tool_call_id: 'call_9', content: 'result' })
})

test('模型列表与解析都带 local 运营商和显存说明', async () => {
  const adapter = new LocalLlmAdapter(config, fakeBroker(), {})
  const models = await adapter.listModels()
  assert.equal(models.length, config.models.length)
  assert.equal(models[0].provider, 'local')
  assert.match(models[0].description, /显存/)
  const resolved = await adapter.resolveModel('local', TEST_MODEL.id)
  assert.equal(
    resolved.context.contextWindow,
    Math.floor(TEST_MODEL.ctx / TEST_MODEL.parallel),
    "contextWindow 必须是每个并发槽位可用上下文（llama -c 是总上下文）"
  )
  assert.equal(adapter.providerInfo('local').name, 'local')
})

test('resolveModel 不回退到配置里的第一个模型：未知 id 且服务未就绪时报 NO_MODELS', async () => {
  const adapter = new LocalLlmAdapter(
    config,
    { ...fakeBroker(), server: { ready: false, baseUrl: undefined, touch() {} } },
    {}
  )
  await assert.rejects(
    () => adapter.resolveModel('local', 'no-such-model'),
    (error) => error.code === 'LOCAL_LLM_NO_MODELS'
  )
})

test('服务就绪时未知 id 解析为当前已加载的模型', async () => {
  const loaded = { ...TEST_MODEL, id: 'actually-loaded', name: 'Loaded' }
  const broker = fakeBroker()
  broker.server.model = loaded
  const adapter = new LocalLlmAdapter(config, broker, {})
  const resolved = await adapter.resolveModel('local', 'no-such-model')
  assert.equal(resolved.id, 'no-such-model')
  assert.equal(resolved.name, 'Loaded')
})

test('config.review.auto 打开时，回答后追加 API 复核文本块', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"1+1=3"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
  }, async (baseUrl) => {
    const reviewConfig = testConfig({ review: { auto: true, provider: 'deepseek-official', model: 'deepseek-v4-flash' } })
    let seen = null
    const adapter = new LocalLlmAdapter(reviewConfig, fakeBroker({ baseUrl }), {
      review: async (payload) => {
        seen = payload
        return {
          ok: true,
          verdict: 'needs_fix',
          label: '建议修正',
          issues: ['算术错误'],
          corrected: '1+1=2',
          provider: 'deepseek-official',
          model: 'deepseek-v4-flash',
          ms: 42
        }
      }
    })
    const chunks = await collect(adapter, { provider: 'local', model: reviewConfig.models[0].id, messages: [userMessage] })
    assert.equal(seen.question, '你好')
    assert.match(seen.answer, /1\+1=3/)
    const ends = chunks.filter((c) => c.type === 'block-end')
    assert.equal(ends.length, 2)
    assert.match(ends[1].block.text, /API 复核/)
    assert.match(ends[1].block.text, /算术错误/)
    assert.equal(chunks.at(-1).type, 'finish')
  })
})

test('config.review.auto 关闭时不调用复核', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
  }, async (baseUrl) => {
    let called = 0
    const adapter = new LocalLlmAdapter(config, fakeBroker({ baseUrl }), {
      review: async () => {
        called += 1
        return { ok: true, verdict: 'ok', issues: [], corrected: '', ms: 1 }
      }
    })
    const chunks = await collect(adapter, { provider: 'local', model: TEST_MODEL.id, messages: [userMessage] })
    assert.equal(called, 0)
    assert.equal(chunks.filter((c) => c.type === 'block-end').length, 1)
  })
})

test('复核抛错时回答照常结束', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
    res.write('data: [DONE]\n\n')
    res.end()
  }, async (baseUrl) => {
    const reviewConfig = testConfig({ review: { auto: true, provider: 'deepseek-official', model: 'x' } })
    const adapter = new LocalLlmAdapter(reviewConfig, fakeBroker({ baseUrl }), {
      review: async () => {
        throw new Error('boom')
      }
    })
    const chunks = await collect(adapter, { provider: 'local', model: reviewConfig.models[0].id, messages: [userMessage] })
    assert.equal(chunks.filter((c) => c.type === 'block-end').length, 1)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })
  })
})
