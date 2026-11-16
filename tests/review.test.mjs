/**
 * API 复核（lib/review.js）单元测试：
 *  - 提示词组装/截断
 *  - JSON 解析的容错（代码块、尾随逗号、完全不是 JSON 的关键词兜底）
 *  - runReview 走假 llm 流，返回 verdict/issues/corrected
 *  - 远端报错/超时/未配置时不抛异常，只返回 {ok:false}
 *  - 模型列表过滤掉 local
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildReviewPrompt,
  formatReviewBlock,
  listReviewModels,
  parseReviewOutput,
  runReview
} from '../lib/review.js'

function fakeLlm(chunks) {
  return {
    providers: [],
    listProviders() {
      return this.providers
    },
    async listModels(provider) {
      if (provider === 'deepseek-official') return [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }]
      if (provider === 'local') return [{ id: 'spark-4b-q5km' }]
      throw new Error('unknown provider')
    },
    async *stream(options) {
      this.lastOptions = options
      for (const chunk of chunks) yield chunk
    }
  }
}

test('buildReviewPrompt 带问题与答案，超长时截断并说明', () => {
  const prompt = buildReviewPrompt({ question: '1+1=?', answer: 'x'.repeat(50), maxAnswerChars: 10 })
  assert.match(prompt, /1\+1=\?/)
  assert.match(prompt, /xxxxxxxxxx/)
  assert.ok(!prompt.includes('x'.repeat(11)))
  assert.match(prompt, /截断/)
})

test('parseReviewOutput 解析纯 JSON', () => {
  const parsed = parseReviewOutput('{"verdict":"needs_fix","issues":["算错了"],"corrected":"等于 2"}')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.verdict, 'needs_fix')
  assert.deepEqual(parsed.issues, ['算错了'])
  assert.equal(parsed.corrected, '等于 2')
})

test('parseReviewOutput 容忍代码块与尾随逗号', () => {
  const parsed = parseReviewOutput('```json\n{"verdict":"ok","issues":[],"corrected":"",}\n```')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.verdict, 'ok')
})

test('parseReviewOutput 非 JSON 时按关键词兜底', () => {
  const parsed = parseReviewOutput('我觉得这个回答通过，没有问题。')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.verdict, 'ok')
  assert.equal(parsed.degraded, true)
})

test('runReview 聚合文本增量并返回结构化结果', async () => {
  const llm = fakeLlm([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '{"verdict":"wrong","issues":["事实错误"],' },
    { type: 'text-delta', index: 0, text: '"corrected":"正确答案"}' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '' } },
    { type: 'finish', reason: { kind: 'stop' } }
  ])
  const result = await runReview({
    llm,
    target: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    question: '首都是哪里',
    answer: '上海'
  })
  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'wrong')
  assert.deepEqual(result.issues, ['事实错误'])
  assert.equal(result.corrected, '正确答案')
  assert.equal(result.label, '答案有误')
  assert.equal(llm.lastOptions.provider, 'deepseek-official')
  assert.equal(llm.lastOptions.temperature, 0)
})

test('runReview 在远端 error finish 时返回 ok:false（不抛异常）', async () => {
  const llm = fakeLlm([
    { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: '太频繁' } } }
  ])
  const result = await runReview({
    llm,
    target: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    question: 'q',
    answer: 'a'
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'RATE_LIMIT')
})

test('runReview 未配置目标时直接返回 NOT_CONFIGURED', async () => {
  const result = await runReview({ llm: fakeLlm([]), target: { provider: '', model: '' }, question: 'q', answer: 'a' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'NOT_CONFIGURED')
})

test('runReview 遇到 local provider 直接拒绝', async () => {
  const result = await runReview({
    llm: fakeLlm([]),
    target: { provider: 'local', model: 'spark-4b-q5km' },
    question: 'q',
    answer: 'a'
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'NOT_CONFIGURED')
})

test('listReviewModels 排除 local 并汇总远端模型', async () => {
  const llm = fakeLlm([])
  llm.providers = [
    { id: 'deepseek-official', name: 'DeepSeek' },
    { id: 'local', name: 'local' }
  ]
  const models = await listReviewModels(llm)
  assert.deepEqual(models, [
    { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }
  ])
})

test('formatReviewBlock 带结论、问题与修正', () => {
  const text = formatReviewBlock({
    ok: true,
    verdict: 'needs_fix',
    label: '建议修正',
    provider: 'deepseek-official',
    model: 'deepseek-v4-flash',
    ms: 1200,
    issues: ['单位写错'],
    corrected: '应为 3.5 GB'
  })
  assert.match(text, /API 复核/)
  assert.match(text, /建议修正/)
  assert.match(text, /单位写错/)
  assert.match(text, /应为 3.5 GB/)
})
