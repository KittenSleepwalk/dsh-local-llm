/**
 * 服务开关的持久化与探针：state.json 先写后启动、pid/端口校验、http 探针。
 * 用临时目录，不碰真实 ~/.dsh/local-llm。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-local-llm-service-'))
process.env.DSH_LOCAL_LLM_DIR = dir

const service = await import('../lib/service.js')

const config = {
  llama: { host: '127.0.0.1', port: 18971, startTimeoutMs: 5000 },
  models: [{ id: 'm1', path: 'D:/models/spark.gguf' }]
}

const health = (req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok' }))
    return
  }
  if (req.url === '/props') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ model_path: 'D:/models/spark.gguf' }))
    return
  }
  res.writeHead(404)
  res.end()
}

test('state.json 原子写入并读回', () => {
  service.writeServiceState({ running: true, status: 'ready', pid: process.pid, port: 18971, modelId: 'm1' })
  const state = service.readServiceState()
  assert.equal(state.running, true)
  assert.equal(state.status, 'ready')
  assert.equal(state.pid, process.pid)
  assert.equal(state.port, 18971)
  assert.equal(state.modelId, 'm1')
  assert.equal(fs.existsSync(path.join(dir, 'state.json.tmp')), false)
})

test('markServiceStopped 保留端口并清掉 running', () => {
  service.writeServiceState({ running: true, status: 'ready', pid: process.pid, port: 19001 })
  service.markServiceStopped(19001)
  const state = service.readServiceState()
  assert.equal(state.running, false)
  assert.equal(state.status, 'stopped')
  assert.equal(state.port, 19001)
})

test('探针命中健康服务并带回模型路径', async () => {
  const server = http.createServer(health)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    service.writeServiceState({ running: true, status: 'ready', pid: process.pid, port, modelId: 'm1' })
    const hit = await service.probeService(config, { timeoutMs: 3000 })
    assert.ok(hit.running)
    assert.equal(hit.port, port)
    assert.equal(hit.pid, process.pid)
    assert.equal(hit.status, 'ready')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('探针不把只回 /health 的外来服务当作本地服务', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    service.writeServiceState({ running: true, status: 'ready', pid: process.pid, port, modelId: 'm1' })
    const hit = await service.probeService(config, { timeoutMs: 3000 })
    assert.equal(hit.running, false)
    assert.equal(hit.status, 'stale')
    assert.equal(hit.foreign, true)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('探针在 pid 失效时判为 stale', async () => {
  service.writeServiceState({ running: true, status: 'ready', pid: 999999, port: 1, modelId: 'm1' })
  const hit = await service.probeService(config, { timeoutMs: 300 })
  assert.equal(hit.running, false)
  assert.equal(hit.stale, true)
})

test('isPortFree 能识别已占用端口', async () => {
  const server = http.createServer(health)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    assert.equal(await service.isPortFree(port), false)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
