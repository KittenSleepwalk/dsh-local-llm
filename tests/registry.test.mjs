import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'

import { resolveConfig } from '../lib/config.js'
import { ModelRegistry } from '../lib/registry.js'
import { LocalLlmAdapter } from '../lib/adapter.js'

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-llm-${tag}-`))
}

function makeRegistry(options = {}) {
  const config = resolveConfig({})
  config.models = config.models.map((m) => ({ ...m, path: path.join(tmpDir('m'), `${m.id}.gguf`) }))
  for (const model of config.models) fs.writeFileSync(model.path, 'GGUF')
  const saved = []
  const registry = new ModelRegistry(config, {
    modelsDir: options.modelsDir,
    estimate: async () => ({ vramMb: 4321 }),
    save: (patch) => saved.push(patch),
    log: () => {}
  })
  return { config, registry, saved }
}

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const value = predicate()
      if (value) return resolve(value)
      if (Date.now() - started > timeoutMs) return reject(new Error('等待超时'))
      setTimeout(tick, 25)
    }
    tick()
  })
}

test('注册本机已存在的 .gguf：写进内存清单与配置，模型列表立刻可见', async () => {
  const { config, registry, saved } = makeRegistry()
  const file = path.join(tmpDir('src'), 'Tiny-Model-Q4.gguf')
  fs.writeFileSync(file, Buffer.alloc(3 * 1024 * 1024, 7))

  const result = await registry.register({ source: file, id: 'tiny-q4', name: 'Tiny Q4', ctx: 32768 })
  assert.equal(result.state, 'done')
  assert.equal(result.model.id, 'tiny-q4')
  assert.equal(result.model.weightsMb, 3)
  assert.equal(result.model.vramMb, 4321)
  assert.equal(result.model.ctx, 32768)
  assert.equal(result.model.parallel, 2)
  assert.equal(config.models.at(-1).id, 'tiny-q4')
  assert.equal(saved.length, 1)
  assert.ok(saved[0].models.some((m) => m.id === 'tiny-q4'))
  assert.equal(saved[0].models.length, config.models.length)

  const adapter = new LocalLlmAdapter(config, { plans: new Map(), server: {} })
  const models = await adapter.listModels()
  assert.ok(models.some((m) => m.id === 'tiny-q4'))
})

test('role=primary 会把原主模型降为兜底，并排在第一位', async () => {
  const { config, registry } = makeRegistry()
  const file = path.join(tmpDir('src'), 'big.gguf')
  fs.writeFileSync(file, Buffer.alloc(1024 * 1024, 1))
  const before = config.models[0].id
  await registry.register({ source: file, id: 'new-primary', role: 'primary' })
  assert.equal(config.models[0].id, 'new-primary')
  assert.equal(config.models.find((m) => m.id === before).role, 'fallback')
})

test('HTTP 下载：跟随重定向、校验字节数、注册并写入清单', async () => {
  const payload = crypto.randomBytes(256 * 1024)
  const sha = crypto.createHash('sha256').update(payload).digest('hex')
  const { server, port } = await serve((req, res) => {
    if (req.url === '/redirect.gguf') {
      res.writeHead(302, { location: '/real.gguf' })
      return res.end()
    }
    if (req.url === '/real.gguf') {
      res.writeHead(200, { 'content-length': payload.length })
      return res.end(payload)
    }
    res.writeHead(404).end()
  })
  try {
    const modelsDir = tmpDir('models')
    const { config, registry } = makeRegistry({ modelsDir })
    const started = await registry.register({
      source: `http://127.0.0.1:${port}/redirect.gguf`,
      id: 'downloaded-q4',
      name: 'Downloaded Q4',
      sha256: sha
    })
    assert.equal(started.ok, true)
    const taskId = started.task.taskId
    const done = await waitFor(() => {
      const task = registry.task(taskId)
      return task && task.state === 'done' ? task : null
    })
    assert.equal(done.state, 'done')
    assert.equal(done.percent, 100)
    assert.equal(done.sha256, sha)
    const file = path.join(modelsDir, 'redirect.gguf')
    assert.equal(fs.statSync(file).size, payload.length)
    assert.deepEqual(fs.readFileSync(file), payload)
    assert.equal(fs.existsSync(`${file}.part`), false)
    assert.ok(config.models.some((m) => m.id === 'downloaded-q4'))
  } finally {
    server.close()
  }
})

test('断点续传：已有 .part 时发 Range，续传后文件完整', async () => {
  const payload = Buffer.alloc(64 * 1024, 9)
  let rangeHeader = ''
  const { server, port } = await serve((req, res) => {
    rangeHeader = req.headers.range || ''
    const start = Number(String(rangeHeader).replace(/\D+/g, '')) || 0
    res.writeHead(206, {
      'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
      'content-length': payload.length - start
    })
    res.end(payload.subarray(start))
  })
  try {
    const modelsDir = tmpDir('resume')
    fs.writeFileSync(path.join(modelsDir, 'half.gguf.part'), payload.subarray(0, 20000))
    const { config, registry } = makeRegistry({ modelsDir })
    const started = await registry.register({ source: `http://127.0.0.1:${port}/half.gguf`, id: 'half' })
    await waitFor(() => {
      const task = registry.task(started.task.taskId)
      return task && task.state === 'done'
    })
    assert.equal(rangeHeader, 'bytes=20000-')
    assert.deepEqual(fs.readFileSync(path.join(modelsDir, 'half.gguf')), payload)
    assert.ok(config.models.some((m) => m.id === 'half'))
  } finally {
    server.close()
  }
})

test('字节数不符：报错、保留 .part、不注册', async () => {
  const { server, port } = await serve((req, res) => {
    res.writeHead(200, { 'content-length': 1000, connection: 'close' })
    res.end(Buffer.alloc(500, 3))
  })
  try {
    const modelsDir = tmpDir('short')
    const { config, registry } = makeRegistry({ modelsDir })
    const started = await registry.register({ source: `http://127.0.0.1:${port}/short.gguf`, id: 'short' })
    const failed = await waitFor(() => {
      const task = registry.task(started.task.taskId)
      return task && task.state === 'error' ? task : null
    })
    assert.match(failed.error, /不完整|连接中断|提前结束/)
    assert.ok(fs.existsSync(path.join(modelsDir, 'short.gguf.part')))
    assert.equal(config.models.some((m) => m.id === 'short'), false)
  } finally {
    server.close()
  }
})

test('sha256 不符：删除半成品、报错、不注册', async () => {
  const { server, port } = await serve((req, res) => {
    const body = Buffer.alloc(4096, 5)
    res.writeHead(200, { 'content-length': body.length })
    res.end(body)
  })
  try {
    const modelsDir = tmpDir('sha')
    const { config, registry } = makeRegistry({ modelsDir })
    const started = await registry.register({
      source: `http://127.0.0.1:${port}/bad.gguf`,
      id: 'bad',
      sha256: '0'.repeat(64)
    })
    const failed = await waitFor(() => {
      const task = registry.task(started.task.taskId)
      return task && task.state === 'error' ? task : null
    })
    assert.match(failed.error, /sha256/)
    assert.equal(fs.existsSync(path.join(modelsDir, 'bad.gguf.part')), false)
    assert.equal(config.models.some((m) => m.id === 'bad'), false)
  } finally {
    server.close()
  }
})

test('取消下载：状态变 cancelled，不再注册', async () => {
  let closed = 0
  const { server, port } = await serve((req, res) => {
    res.writeHead(200, { 'content-length': 10 * 1024 * 1024 })
    const timer = setInterval(() => res.write(Buffer.alloc(64 * 1024, 1)), 20)
    res.on('close', () => {
      clearInterval(timer)
      closed += 1
    })
  })
  try {
    const modelsDir = tmpDir('cancel')
    const { registry } = makeRegistry({ modelsDir })
    const started = await registry.register({ source: `http://127.0.0.1:${port}/slow.gguf`, id: 'slow' })
    await waitFor(() => Number(registry.task(started.task.taskId).receivedBytes) > 0)
    const result = registry.cancel(started.task.taskId)
    assert.equal(result.ok, true)
    assert.equal(registry.task(started.task.taskId).state, 'cancelled')
    await waitFor(() => closed > 0)
  } finally {
    server.close()
  }
})

test('同 id 已存在时默认拒绝，overwrite 才允许', async () => {
  const { registry } = makeRegistry()
  const file = path.join(tmpDir('dup'), 'dup.gguf')
  fs.writeFileSync(file, Buffer.alloc(1024, 1))
  await registry.register({ source: file, id: 'dup' })
  await assert.rejects(() => registry.register({ source: `http://127.0.0.1:1/x.gguf`, id: 'dup' }), /已存在/)
  const ok = await registry.register({ source: file, id: 'dup', overwrite: true })
  assert.equal(ok.state, 'done')
})

test('remove 把模型从清单里移除并持久化，文件默认保留', () => {
  const { config, registry, saved } = makeRegistry()
  const target = config.models[1]
  const result = registry.remove(target.id)
  assert.equal(result.removed, target.id)
  assert.equal(config.models.length, 1)
  assert.equal(fs.existsSync(target.path), true)
  assert.equal(saved.at(-1).models.length, 1)
})

test('remove 带 deleteFile 会删掉 GGUF；最后一个模型与未知 id 被拒绝', () => {
  const { config, registry } = makeRegistry()
  const target = config.models[1]
  const result = registry.remove(target.id, { deleteFile: true })
  assert.ok(result.deletedBytes > 0)
  assert.equal(fs.existsSync(target.path), false)

  assert.throws(() => registry.remove(config.models[0].id), /至少要保留一个/)
  assert.throws(() => registry.remove('nope'), /未知的本地模型/)
})
