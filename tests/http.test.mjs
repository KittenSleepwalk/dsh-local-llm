/** broker HTTP 表面测试：/health、/v1/models、/admin/*、/v1/chat/completions 代理。 */

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { startBrokerServer } from '../lib/api.js'
import { TEST_MODEL, testConfig } from './fixtures.mjs'

async function listen(server, port = 0) {
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return server.address().port
}

async function close(server) {
  if (!server) return
  await new Promise((resolve) => server.close(resolve))
}

test('broker HTTP：健康检查、模型清单、状态、卸载与代理', async () => {
  const upstream = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const parsed = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(`data: {"choices":[{"delta":{"content":"model=${parsed.model}"}}]}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
  const upstreamPort = await listen(upstream)
  const config = testConfig({ broker: { port: 18933 } })

  let unloaded = 0
  const broker = {
    server: { model: TEST_MODEL, status: 'ready', baseUrl: `http://127.0.0.1:${upstreamPort}` },
    status: () => ({
      enabled: true,
      server: { status: 'ready', modelId: TEST_MODEL.id, pid: 123 },
      active: 0,
      queued: 0,
      drawing: false,
      stats: {}
    }),
    ensureForRequest: async (id) => (id === 'bad' ? { error: { code: 'LOCAL_LLM_VRAM_LOW', message: '不够' } } : { model: TEST_MODEL }),
    startService: async (id) => (id === 'bad' ? { error: { code: 'LOCAL_LLM_VRAM_LOW', message: '不够' } } : { model: TEST_MODEL }),
    acquire: async () => () => {},
    unloadNow: async () => {
      unloaded += 1
      return { ok: true }
    }
  }

  const server = await startBrokerServer(broker, config, () => {})
  const base = `http://127.0.0.1:${config.broker.port}`
  try {
    const health = await (await fetch(`${base}/health`)).json()
    assert.equal(health.ok, true)
    assert.equal(health.model, TEST_MODEL.id)

    const models = await (await fetch(`${base}/v1/models`)).json()
    assert.equal(models.object, 'list')
    assert.equal(models.data[0].owned_by, 'local')

    const status = await (await fetch(`${base}/admin/status`)).json()
    assert.equal(status.ok, true)
    assert.ok(status.gpu)

    const unload = await (await fetch(`${base}/admin/unload`, { method: 'POST' })).json()
    assert.equal(unload.ok, true)
    assert.equal(unloaded, 1)

    const bad = await fetch(`${base}/admin/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'bad' })
    })
    assert.equal(bad.status, 409)

    const stream = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: TEST_MODEL.id, messages: [{ role: 'user', content: 'hi' }] })
    })
    const text = await stream.text()
    assert.match(text, new RegExp(`model=${TEST_MODEL.id}`))
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await close(upstream)
  }
})

test('端口被占用时降级为 null，不抛错', async () => {
  const blocker = http.createServer()
  const port = await listen(blocker)
  const config = testConfig({ broker: { port } })
  const server = await startBrokerServer(
    { server: { model: null, status: 'stopped' }, status: () => ({}), ensureForRequest: async () => ({}), acquire: async () => () => {}, unloadNow: async () => ({}) },
    config,
    () => {}
  )
  assert.equal(server, null)
  await close(blocker)
})
