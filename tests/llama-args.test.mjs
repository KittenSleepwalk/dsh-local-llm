/**
 * llama-server 启动参数拼装（不 spawn 进程）。
 * 重点守住三条坑：-c 是总上下文、量化 KV 依赖 flash-attn、ctx 可由显存预算覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG, mergeConfig } from '../lib/config.js'
import { LlamaServer } from '../lib/llama.js'

const config = mergeConfig(DEFAULT_CONFIG, {
  llama: { bin: 'Z:\\fake\\llama-server.exe', kvType: 'q8_0', port: 18999 }
})
const model = config.models[0]

function valueAfter(args, flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : null
}

test('默认用模型配置的 ctx 与 --parallel，并带上量化 KV', () => {
  const server = new LlamaServer(config, { log: () => {} })
  const args = server.buildArgs(model)
  assert.equal(valueAfter(args, '-c'), String(model.ctx))
  assert.equal(valueAfter(args, '--parallel'), String(model.parallel))
  assert.equal(valueAfter(args, '-ctk'), 'q8_0')
  assert.equal(valueAfter(args, '-ctv'), 'q8_0')
  assert.equal(valueAfter(args, '-fa'), 'on')
  assert.equal(valueAfter(args, '-ngl'), '99')
  assert.ok(args.includes('--no-webui'))
})

test('显存预算算出的 ctx 会覆盖模型默认值', () => {
  const server = new LlamaServer(config, { log: () => {} })
  const args = server.buildArgs(model, { ctx: 35584 })
  assert.equal(valueAfter(args, '-c'), '35584')
  assert.notEqual(valueAfter(args, '-c'), String(model.ctx))
})

test('回退到不带 flash-attn 时必须丢掉量化 KV，否则 llama.cpp 起不来', () => {
  const server = new LlamaServer(config, { log: () => {} })
  const args = server.buildArgs(model, { withFlashAttn: false })
  assert.equal(args.includes('-fa'), false)
  assert.equal(args.includes('-ctk'), false)
  assert.equal(args.includes('-ctv'), false)
})
