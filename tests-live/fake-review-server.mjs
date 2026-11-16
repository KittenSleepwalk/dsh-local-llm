/**
 * 假远端模型：OpenAI 兼容 SSE，固定返回一段复核 JSON。
 * 用来在不产生真实 API 费用的前提下验证「复核」整条链路。
 */
import http from 'node:http'

const PORT = Number(process.env.FAKE_REVIEW_PORT || 19001)
const REPLY = process.env.FAKE_REVIEW_REPLY || JSON.stringify({
  verdict: 'needs_fix',
  issues: ['1+1 的结果写错了'],
  corrected: '1 + 1 = 2'
})

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(404).end('not found')
    return
  }
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    process.stdout.write(`[fake-review] ${req.method} ${req.url} body=${body.length}B\n`)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const payload = { choices: [{ delta: { content: REPLY } }] }
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
})

server.listen(PORT, '127.0.0.1', () => process.stdout.write(`[fake-review] listening on ${PORT}\n`))
