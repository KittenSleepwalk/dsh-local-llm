import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MODEL_CANDIDATES,
  candidateById,
  candidateInstallPrompt,
  candidateInstallSpec,
  candidateInstalled,
  candidatesFor
} from '../lib/candidates.js'

test('候选列表固定六档：1.7B/4B × Q4_K_M/Q5_K_M/IQ4_XS × 16G/8G', () => {
  assert.equal(MODEL_CANDIDATES.length, 6)
  const ids = MODEL_CANDIDATES.map((item) => item.id)
  assert.equal(new Set(ids).size, 6)
  assert.ok(candidateById('spark-1.7b-q4km-16g-1m'))
  assert.ok(candidateById('spark-1.7b-q4km-8g-0.5m'))
  assert.ok(candidateById('spark-4b-q5km-16g-0.5m'))
  assert.ok(candidateById('spark-4b-q5km-8g-0.25m'))
  assert.ok(candidateById('spark-4b-iq4xs-16g-0.5m'))
  assert.ok(candidateById('spark-4b-iq4xs-8g-0.25m'))
  assert.equal(candidateById('nope'), null)
})

test('上下文档位与并行数：16G 1M/0.5M，8G 0.5M/0.25M，每槽按并行均分', () => {
  const byId = Object.fromEntries(MODEL_CANDIDATES.map((item) => [item.id, item]))
  assert.equal(byId['spark-1.7b-q4km-16g-1m'].ctx, 1048576)
  assert.equal(byId['spark-1.7b-q4km-8g-0.5m'].ctx, 524288)
  assert.equal(byId['spark-4b-q5km-16g-0.5m'].ctx, 524288)
  assert.equal(byId['spark-4b-q5km-8g-0.25m'].ctx, 262144)
  assert.equal(byId['spark-4b-iq4xs-16g-0.5m'].ctx, 524288)
  assert.equal(byId['spark-4b-iq4xs-8g-0.25m'].ctx, 262144)
  for (const item of MODEL_CANDIDATES) assert.equal(item.parallel, 2)
})

test('安装参数同时带官方源与镜像源，默认 overwrite、不含 role', () => {
  const candidate = candidateById('spark-4b-iq4xs-8g-0.25m')
  const spec = candidateInstallSpec(candidate)
  assert.equal(spec.id, candidate.id)
  // 新语义删除了 primary/fallback 概念，安装参数不再携带 role
  assert.equal('role' in spec, false)
  assert.equal(spec.parallel, candidate.parallel)
  assert.equal(spec.maxTokens, 2048)
  assert.equal(spec.ctx, 262144)
  assert.equal(spec.overwrite, true)
  assert.equal(spec.sources.length, 2)
  assert.match(spec.sources[0], /^https:\/\/huggingface\.co\//)
  assert.match(spec.sources[1], /^https:\/\/hf-mirror\.com\//)
})

test('失败提示词包含目标路径、两个源与工具用法', () => {
  const prompt = candidateInstallPrompt(candidateById('spark-1.7b-q4km-16g-1m'), 'HTTP 503')
  assert.match(prompt, /local_llm_register_model/)
  assert.match(prompt, /huggingface\.co/)
  assert.match(prompt, /hf-mirror\.com/)
  assert.match(prompt, /Spark-X2\.6-1\.7B-Q4_K_M\.gguf/)
  assert.match(prompt, /HTTP 503/)
})

test('已安装判定：按 id 或同名文件都算', () => {
  const candidate = candidateById('spark-4b-q5km-16g-0.5m')
  assert.equal(candidateInstalled(candidate, []), false)
  assert.equal(candidateInstalled(candidate, [{ id: candidate.id, path: 'x.gguf' }]), true)
  assert.equal(
    candidateInstalled(candidate, [
      { id: 'other', path: 'D:/models/' + candidate.file, ctx: candidate.ctx, parallel: candidate.parallel }
    ]),
    true
  )
  // 同一份权重、不同上下文档位算未安装（可以再注册一份）
  assert.equal(
    candidateInstalled(candidate, [
      { id: 'other', path: 'D:/models/' + candidate.file, ctx: 196608, parallel: 2 }
    ]),
    false
  )
})

test('candidatesFor 把 installed 标记与 prompt 一起返回', () => {
  const list = candidatesFor([{ id: 'spark-4b-q5km-16g-0.5m', path: 'x.gguf' }])
  const installed = list.find((item) => item.id === 'spark-4b-q5km-16g-0.5m')
  assert.equal(installed.installed, true)
  assert.match(installed.installPrompt, /local_llm_register_model/)
  assert.equal(list.filter((item) => item.installed).length, 1)
})
