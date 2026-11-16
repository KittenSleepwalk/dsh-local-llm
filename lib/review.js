/**
 * API 复核（review）：把本地小模型的回答交给远端大模型审校。
 *
 * 设计要点（对应需求里的几个决策）：
 * 1. 发什么：**整段答案 + 用户的问题**一次发完。按节点拆分逐次发送会 N 倍放大
 *    延迟与费用，而且相邻节点缺上下文时更容易误判；一次发完还能让审校模型看到
 *    答案的结构（列表、代码块、结论）。
 * 2. 走谁：**不开子智能体**。子智能体本身也要一轮 LLM 调用＋工具循环，为了审校
 *    再养一个 agent 不划算；这里直接 `ctx.llm.stream()` 单轮调用，无工具、无历史。
 * 3. 返回什么：结构化 JSON `{verdict, issues[], corrected}`。`ok` 时只要一行确认；
 *    `needs_fix`/`wrong` 时给"问题清单 + 修正后的完整答案"，让用户能直接复制。
 * 4. 失败降级：远端调不通/输出不是 JSON 时，**绝不影响本地回答**——调用方拿到
 *    `{ok:false, error}` 后静默跳过。
 */

const REVIEW_SYSTEM = [
  '你是严格的答案审校员，负责检查一个小型本地模型的回答是否正确、完整、可用。',
  '规则：',
  '1. 只依据常识与问题本身判断，不要臆造事实；不确定时 verdict 用 "needs_fix" 并在 issues 里说明不确定点。',
  '2. 回答里有代码/命令时，检查语法与是否回答了问题；有事实陈述时，检查明显错误。',
  '3. 不要重写用户的问题，不要输出与审校无关的客套话。',
  '4. 必须只输出一个 JSON 对象，不要 markdown 代码块，不要前后解释。',
  'JSON 结构：{"verdict":"ok|needs_fix|wrong","issues":["最多 3 条，每条不超过 40 字"],"corrected":"verdict 为 ok 时留空；否则给出修正后的完整答案"}'
].join('\n')

export const REVIEW_VERDICTS = ['ok', 'needs_fix', 'wrong']

export const REVIEW_LABELS = {
  ok: '通过',
  needs_fix: '建议修正',
  wrong: '答案有误'
}

export function buildReviewPrompt({ question, answer, maxAnswerChars = 8000 }) {
  const trimmed = String(answer ?? '')
  const truncated = trimmed.length > maxAnswerChars
  const body = truncated ? `${trimmed.slice(0, maxAnswerChars)}\n…（答案过长，后 ${trimmed.length - maxAnswerChars} 字已截断，仅审校以上部分）` : trimmed
  const lines = ['## 用户的问题', String(question ?? '（未取到问题，请只按自洽性判断）').trim() || '（空）', '', '## 待审校的回答', body || '（空回答）']
  if (truncated) lines.push('', '注意：回答被截断过，如果问题只与后半段有关请说明无法判断。')
  return lines.join('\n')
}

/** 从模型输出里抠出 JSON（容忍 ```json 包裹、前后废话、尾随逗号）。 */
export function parseReviewOutput(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: false, error: 'EMPTY' }
  let candidate = raw
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) candidate = fence[1].trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start >= 0 && end > start) candidate = candidate.slice(start, end + 1)
  candidate = candidate.replace(/,\s*([}\]])/g, '$1')
  let parsed
  try {
    parsed = JSON.parse(candidate)
  } catch {
    // 兜底：模型没按 JSON 回，就按关键词给个粗判，至少别吞掉结论
    const verdict = /(?:通过|正确|没有问题|\bok\b)/i.test(raw) ? 'ok' : 'needs_fix'
    return { ok: true, verdict, issues: [], corrected: verdict === 'ok' ? '' : '', raw, degraded: true }
  }
  const verdict = REVIEW_VERDICTS.includes(parsed.verdict) ? parsed.verdict : 'needs_fix'
  const issues = Array.isArray(parsed.issues)
    ? parsed.issues.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 3)
    : parsed.issues
      ? [String(parsed.issues).trim()]
      : []
  return {
    ok: true,
    verdict,
    issues,
    corrected: typeof parsed.corrected === 'string' ? parsed.corrected.trim() : '',
    raw
  }
}

/**
 * 调远端模型做一次审校（单轮、无工具）。
 * @param {object} params
 * @param {{listProviders:Function,listModels:Function,stream:Function}} params.llm DSH llm 服务
 * @param {{provider:string,model:string,maxAnswerChars?:number,timeoutMs?:number}} params.target
 * @param {string} params.question
 * @param {string} params.answer
 * @param {AbortSignal} [params.signal]
 */
export async function runReview({ llm, target, question, answer, signal, log }) {
  if (!llm?.stream) return { ok: false, error: 'NO_LLM' }
  if (!target?.provider || !target?.model) return { ok: false, error: 'NOT_CONFIGURED' }
  // 本地模型复核本地模型没有独立校验意义，直接拒绝
  if (target.provider === 'local') return { ok: false, error: 'NOT_CONFIGURED' }
  const timeoutMs = Number(target.timeoutMs) > 0 ? Number(target.timeoutMs) : 60000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onOuterAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener?.('abort', onOuterAbort, { once: true })
  }
  const started = Date.now()
  let text = ''
  try {
    const stream = llm.stream({
      provider: target.provider,
      model: target.model,
      system: REVIEW_SYSTEM,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: buildReviewPrompt({ question, answer, maxAnswerChars: target.maxAnswerChars }) }]
        }
      ],
      temperature: 0,
      maxTokens: target.maxTokens > 0 ? target.maxTokens : 1200,
      signal: controller.signal,
      purpose: undefined
    })
    for await (const chunk of stream) {
      if (!chunk) continue
      if (chunk.type === 'text-delta') text += chunk.text || ''
      else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && !text) text = chunk.block.text || ''
      else if (chunk.type === 'finish') {
        const reason = chunk.reason
        if (reason && typeof reason === 'object' && reason.kind === 'error') {
          return { ok: false, error: reason.failure?.code || 'FAILED', message: reason.failure?.message || '复核模型调用失败' }
        }
      }
    }
  } catch (error) {
    return { ok: false, error: controller.signal.aborted ? 'TIMEOUT' : 'FAILED', message: String(error?.message || error) }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onOuterAbort)
  }
  const parsed = parseReviewOutput(text)
  if (!parsed.ok) return { ok: false, error: parsed.error || 'PARSE_FAILED' }
  const result = {
    ok: true,
    verdict: parsed.verdict,
    issues: parsed.issues,
    corrected: parsed.corrected,
    label: REVIEW_LABELS[parsed.verdict],
    degraded: Boolean(parsed.degraded),
    provider: target.provider,
    model: target.model,
    ms: Date.now() - started
  }
  log?.(`API 复核完成：${target.provider}/${target.model} → ${result.verdict}（${result.ms}ms）`)
  return result
}

/** 把复核结果渲染成聊天里的一段文字（追加在本地回答之后）。 */
export function formatReviewBlock(result) {
  if (!result?.ok) return ''
  const head = `🔎 API 复核 · ${result.provider}/${result.model} · 结论：${result.label || REVIEW_LABELS[result.verdict] || result.verdict}（${result.ms}ms）`
  const lines = [head]
  if (result.issues?.length) {
    lines.push('问题：')
    for (const issue of result.issues) lines.push(`- ${issue}`)
  }
  if (result.corrected) {
    lines.push('修正后：')
    lines.push(result.corrected)
  }
  if (!result.issues?.length && !result.corrected) lines.push('没有发现需要修改的地方。')
  return lines.join('\n')
}

/** 列出可作复核用的远端模型（排除 local）。 */
export async function listReviewModels(llm, { log } = {}) {
  if (!llm?.listProviders) return []
  const out = []
  let providers = []
  try {
    providers = llm.listProviders() || []
  } catch {
    providers = []
  }
  for (const provider of providers) {
    const id = typeof provider === 'string' ? provider : provider?.id
    if (!id || id === 'local') continue
    const name = typeof provider === 'string' ? id : provider?.name || id
    try {
      const models = (await llm.listModels(id)) || []
      for (const model of models) {
        if (!model?.id) continue
        out.push({ provider: id, providerName: name, id: model.id, name: model.name || model.id })
      }
    } catch (error) {
      log?.(`列模型失败：${id} ${String(error?.message || error)}`)
    }
  }
  return out
}
