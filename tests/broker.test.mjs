/**
 * Broker 测试：空闲卸载、手动卸载、单模型并发槽位、绘画让路。
 * 用替身 LlamaServer，不启动真实进程；懒加载路径单独在集成测试里跑。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { mergeConfig } from '../lib/config.js'
import { LocalLlmBroker } from '../lib/broker.js'
import { TEST_MODEL, makeModel, testConfig } from './fixtures.mjs'

class FakeServer {
  constructor(model = null) {
    this.status = model ? 'ready' : 'stopped'
    this.model = model
    this.child = model ? { pid: 4321 } : null
    this.pid = model ? 4321 : null
    this.baseUrl = 'http://127.0.0.1:1'
    this.starts = 0
    this.stops = 0
    this.loadMs = 0
    this.lastUsed = 0
  }
  get ready() {
    return this.status === 'ready' && this.child !== null
  }
  async start(model) {
    this.starts += 1
    this.model = model
    this.child = { pid: 4321 }
    this.pid = 4321
    this.status = 'ready'
    this.loadMs = 12
    this.lastUsed = Date.now()
  }
  async stop() {
    this.stops += 1
    this.child = null
    this.pid = null
    this.model = null
    this.status = 'stopped'
    this.loadMs = 0
  }
  touch() {
    this.lastUsed = Date.now()
  }
  snapshot() {
    return {
      status: this.status,
      modelId: this.model?.id ?? null,
      pid: this.pid,
      loadMs: this.loadMs,
      lastUsed: this.lastUsed,
      lastError: '',
      baseUrl: this.baseUrl
    }
  }
}

const fastIdle = testConfig({
  idle: { baseMs: 60, perGbMs: 0, minMs: 60, maxMs: 60 },
  image: { comfyVramMb: 999999 },
  // 测试不依赖真实显卡与真实 GGUF 探针：走静态计划，模型需求压到很小
  context: { auto: false },
  models: [{ ...TEST_MODEL, vramMb: 100, weightsMb: 100 }]
})

/** 假的显卡采样：空闲、显存充足，保证规则判定与真实机器无关 */
const idleGpu = {
  available: true,
  totalMb: 16376,
  usedMb: 2000,
  freeMb: 14376,
  util: 5,
  processes: []
}

function makeBroker(server, config = fastIdle) {
  return new LocalLlmBroker(config, { log: () => {}, server, sampleGpu: async () => idleGpu })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('空闲到点自动卸载（模型越大等越久由 idleTimeoutMs 决定）', async () => {
  const server = new FakeServer(fastIdle.models[0])
  const broker = makeBroker(server)
  broker.scheduleIdleUnload()
  assert.ok(broker.status().idleMs > 0)
  await sleep(220)
  assert.equal(server.stops, 1)
  assert.equal(broker.status().server.modelId, null)
  await broker.dispose()
})

test('手动卸载立即生效，重复卸载是幂等的', async () => {
  const server = new FakeServer(fastIdle.models[0])
  const broker = makeBroker(server)
  const first = await broker.unloadNow('settings-button')
  assert.equal(Boolean(first.alreadyUnloaded), false)
  assert.equal(broker.status().server.status, 'stopped')
  const second = await broker.unloadNow('settings-button')
  assert.equal(second.alreadyUnloaded, true)
  assert.equal(server.stops, 1)
  await broker.dispose()
})

test('并发槽位：第 3 个请求排队，释放后按 FIFO 进入', async () => {
  const server = new FakeServer(fastIdle.models[0])
  const broker = makeBroker(server)
  const release1 = await broker.acquire()
  const release2 = await broker.acquire()
  assert.equal(broker.status().active, 2)

  let acquired = false
  const pending = broker.acquire({ timeoutMs: 5000 }).then((release) => {
    acquired = true
    return release
  })
  assert.equal(broker.status().queued, 1)
  await sleep(50)
  assert.equal(acquired, false)

  release1()
  const release3 = await pending
  assert.equal(acquired, true)
  assert.equal(broker.status().active, 2)
  release2()
  release3()
  assert.equal(broker.status().active, 0)
  await broker.dispose()
})

test('并发队列超时返回 LOCAL_LLM_QUEUE_TIMEOUT', async () => {
  const server = new FakeServer(fastIdle.models[0])
  const broker = makeBroker(server)
  const release1 = await broker.acquire()
  const release2 = await broker.acquire()
  await assert.rejects(() => broker.acquire({ timeoutMs: 80 }), (error) => {
    assert.equal(error.code, 'LOCAL_LLM_QUEUE_TIMEOUT')
    return true
  })
  release1()
  release2()
  await broker.dispose()
})

test('绘画让路：显存不够 ComfyUI 时先卸语言模型，画完装回', async () => {
  const server = new FakeServer(fastIdle.models[0])
  const broker = makeBroker(server)
  const startCalls = []
  broker.startService = async (id) => {
    startCalls.push(id)
    return { model: fastIdle.models[0] }
  }

  const ticket = await broker.yieldToDrawing('generate_image')
  assert.equal(ticket.skipped, false)
  assert.equal(ticket.unloaded, true)
  assert.equal(server.stops, 1)
  assert.equal(broker.status().drawing, true)

  const restored = await broker.finishDrawing()
  assert.equal(restored.restored, true)
  assert.deepEqual(startCalls, [fastIdle.models[0].id])
  assert.equal(broker.status().drawing, false)
  await broker.dispose()
})

test('远程绘画后端不卸载语言模型', async () => {
  const file = path.join(os.tmpdir(), `dsh-local-llm-image-${Date.now()}.json`)
  fs.writeFileSync(file, JSON.stringify({ comfy: { mode: 'remote' } }), 'utf8')
  const config = mergeConfig(fastIdle, { image: { configFile: file } })
  const server = new FakeServer(config.models[0])
  const broker = makeBroker(server, config)
  const ticket = await broker.yieldToDrawing('generate_image')
  assert.equal(ticket.skipped, true)
  assert.equal(ticket.remote, true)
  assert.equal(server.stops, 0)
  fs.unlinkSync(file)
  await broker.dispose()
})

test('未知模型直接报错，不会误加载', async () => {
  const server = new FakeServer(null)
  const broker = makeBroker(server)
  const result = await broker.ensureForRequest('no-such-model')
  assert.equal(result.error.code, 'LOCAL_LLM_UNKNOWN_MODEL')
  assert.equal(server.starts, 0)
  await broker.dispose()
})

test('没指定模型且已安装多个：ensureForRequest 报 MODEL_REQUIRED', async () => {
  const second = makeModel({ id: 'spark-4b-iq4xs', name: 'Spark IQ4_XS' })
  const config = testConfig({ models: [TEST_MODEL, second] })
  const broker = makeBroker(new FakeServer(null), config)
  const result = await broker.ensureForRequest(undefined)
  assert.equal(result.error.code, 'LOCAL_LLM_MODEL_REQUIRED')
  assert.match(result.error.message, /已安装 2 个模型/)
  assert.match(result.error.message, new RegExp(TEST_MODEL.id))
  assert.match(result.error.message, new RegExp(second.id))
  assert.equal(result.error.models.length, 2)
  assert.deepEqual(
    result.error.models.map((item) => item.id).sort(),
    [TEST_MODEL.id, second.id].sort()
  )
  await broker.dispose()
})

test('没指定模型且已安装多个：startService 报 MODEL_REQUIRED 并列出全部候选', async () => {
  const second = makeModel({ id: 'spark-4b-iq4xs', name: 'Spark IQ4_XS' })
  const config = testConfig({ models: [TEST_MODEL, second] })
  const broker = makeBroker(new FakeServer(null), config)
  const result = await broker.startService(undefined)
  assert.equal(result.error.code, 'LOCAL_LLM_MODEL_REQUIRED')
  assert.equal(result.error.models.length, 2)
  assert.deepEqual(
    result.error.models.map((item) => item.id).sort(),
    [TEST_MODEL.id, second.id].sort()
  )
  await broker.dispose()
})

test('没指定模型且没有已安装模型：报 NO_MODELS', async () => {
  const broker = makeBroker(new FakeServer(null), testConfig({ models: [] }))
  const result = await broker.ensureForRequest(undefined)
  assert.equal(result.error.code, 'LOCAL_LLM_NO_MODELS')
  await broker.dispose()
})

test('绘画进行中：语言模型请求会等画完再处理', async () => {
  const server = new FakeServer(null)
  const broker = makeBroker(server)
  // 这条只验证“等画完”的排队语义，用旧自动路径隔离手动开关门禁。
  broker.manualStart = false
  broker.drawingDepth = 1
  const started = Date.now()
  const waiting = broker.ensureForRequest(fastIdle.models[0].id)
  await sleep(120)
  broker.drawingDepth = 0
  const result = await waiting
  assert.ok(Date.now() - started >= 100)
  assert.equal(result.model?.id, fastIdle.models[0].id)
  await broker.dispose()
})
