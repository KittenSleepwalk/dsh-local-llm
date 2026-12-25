/**
 * `local` provider 的 LlmAdapter 实现（鸭子类型，不 import @deepseek-ai/*）。
 *
 * 关键点：`stream()` 在做任何网络请求之前先跑一遍显存规则判定（broker.decide），
 * 判定不通过时只发一个 error finish —— 这条错误由 DSH 渲染成聊天里的 turn-error，
 * 不写入模型上下文；判定通过后转发给本地 llama-server 的 OpenAI 兼容接口。
 */

import fs from 'node:fs'

import { modelById } from './config.js'
import { formatReviewBlock } from './review.js'
import { httpJson } from './llama.js'

/** 取最后一条 user 消息的文本（给复核当问题）。 */
function lastUserText(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i]
    if (message?.role !== 'user') continue
    const text = textOfBlocks(message.content)
    if (text.trim()) return text
  }
  return ''
}

function textOfBlocks(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') parts.push(String(block.text ?? ''))
    else if (block.type === 'reasoning') continue
    else if (block.type === 'image') parts.push('[图片已省略：本地模型只接受文本]')
    else if (block.type === 'file') parts.push('[附件已省略：本地模型只接受文本]')
    else if (block.type === 'tool-call') continue
    else if (typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

export function toOpenAiMessages(options) {
  const out = []
  if (options.system && String(options.system).trim()) out.push({ role: 'system', content: String(options.system) })
  for (const message of options.messages || []) {
    if (!message) continue
    const role = message.role
    if (role === 'system') {
      out.push({ role: 'system', content: textOfBlocks(message.content) })
      continue
    }
    if (role === 'developer') {
      out.push({ role: 'system', content: textOfBlocks(message.content) })
      continue
    }
    if (role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: String(message.source?.callId ?? message.toolCallId ?? ''),
        content: textOfBlocks(message.content)
      })
      continue
    }
    if (role === 'assistant') {
      const toolCalls = []
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'tool-call') {
          toolCalls.push({
            id: String(block.id),
            type: 'function',
            function: { name: String(block.name), arguments: String(block.arguments ?? '{}') }
          })
        }
      }
      const entry = { role: 'assistant', content: textOfBlocks(message.content) }
      if (toolCalls.length) entry.tool_calls = toolCalls
      out.push(entry)
      continue
    }
    out.push({ role: 'user', content: textOfBlocks(message.content) })
  }
  return out
}

function toOpenAiTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return undefined
  return tools
    .filter((tool) => tool && tool.name)
    .map((tool) => ({
      type: 'function',
      function: {
        name: String(tool.name),
        description: String(tool.description || ''),
        parameters: tool.parameters || { type: 'object', properties: {} }
      }
    }))
}

const FINISH_MAP = {
  stop: { kind: 'stop' },
  length: { kind: 'max-tokens' },
  tool_calls: { kind: 'tool-calls' },
  function_call: { kind: 'tool-calls' }
}

/**
 * 插件内部错误码 → `@deepseek-ai/dsh-llm` 的规范失败码（`LLM_FAILURE_CODES`）。
 *
 * 宿主按 `failure.code` 路由重试策略、错误文案与可恢复性判断，规范集之外的字符串在
 * 消费侧只能落到 `UNKNOWN`，所以 broker / 传输层的 `LOCAL_LLM_*` 内部码必须先在这里
 * 收窄。内部码与规范码的对应关系同步写在 AGENT.md §5 与 docs/DEVELOPER.md §4.8。
 */
const FAILURE_CODE_MAP = {
  LOCAL_LLM_DISABLED: 'INVALID_CONFIG',
  LOCAL_LLM_UNKNOWN_MODEL: 'UNKNOWN_MODEL',
  LOCAL_LLM_NO_MODELS: 'INVALID_CONFIG',
  LOCAL_LLM_MODEL_REQUIRED: 'INVALID_CONFIG',
  LOCAL_LLM_MODEL_FILE_MISSING: 'MODEL_UNSUPPORTED',
  LOCAL_LLM_VRAM_LOW: 'MODEL_UNSUPPORTED',
  LOCAL_LLM_GPU_BUSY: 'RATE_LIMIT',
  LOCAL_LLM_PLAN_FAILED: 'INVALID_CONFIG',
  LOCAL_LLM_NOT_STARTED: 'INVALID_CONFIG',
  LOCAL_LLM_LOAD_FAILED: 'SERVER',
  LOCAL_LLM_QUEUE_TIMEOUT: 'TIMEOUT',
  LOCAL_LLM_UNREACHABLE: 'TRANSPORT',
  LOCAL_LLM_EMPTY: 'EMPTY_RESPONSE',
  LOCAL_LLM_STREAM_FAILED: 'STREAM_CLOSED',
  LOCAL_LLM_DISPOSED: 'REGISTRATION_DISPOSED'
}

/**
 * 失败码的唯一出口：内部码收窄成规范码，`HTTP_<status>` 按状态码生成。
 * 已传入的规范码原样放行（例如 broker 以后新增码前先按本表登记）。
 */
function failureCode(code, status) {
  const mapped = typeof code === 'string' ? FAILURE_CODE_MAP[code] : undefined
  if (mapped) return mapped
  if (typeof code === 'string' && code && !code.startsWith('LOCAL_LLM_')) return code
  if (Number.isFinite(status) && status >= 400) return `HTTP_${status}`
  return 'UNKNOWN'
}

export class LocalLlmAdapter {
  constructor(config, broker, options = {}) {
    this.name = 'local-llm'
    this.config = config
    this.broker = broker
    this.log = options.log || (() => {})
    /**
     * 复核回调，由 index.js 注入：`({question, answer, signal}) => Promise<result>`。
     * 没有配置/没有注入时完全不参与，零开销。
     */
    this.review = options.review || null
  }

  providerInfo(provider) {
    return { id: provider, name: 'local' }
  }

  /**
   * 宿主在注册路由时会无条件调用这个方法（不是可选属性）。返回 undefined 表示
   * 沿用宿主默认的重试策略：`#failureChunk` 已经把内部码收窄成规范码，所以
   * TRANSPORT / TIMEOUT / SERVER / RATE_LIMIT 这些可重试码由宿主按退避重试，
   * MODEL_UNSUPPORTED / INVALID_CONFIG 这类终态码不会重试。
   */
  providerRetryPolicy() {
    return undefined
  }

  /** 本地模型不做按图计价。 */
  imageRequestPricing() {
    return undefined
  }

  /**
   * 默认保持图片原始尺寸与原始字节（本地模型实际上只接受文本，图片早在
   * toOpenAiMessages 里被替换成占位符）。
   *
   * `ImageRequestTarget` 是四字段结构：`width` / `height` 是最大请求尺寸，
   * `maxImageBytes` 是硬字节上限，`imageTargetBytes` 是期望字节目标且不得大于硬上限。
   * 少一个字段宿主的请求序列化就会拿到 undefined 预算。
   */
  imageRequestTarget(_provider, _model, image) {
    const width = Math.max(1, Math.floor(Number(image?.width) || 1))
    const height = Math.max(1, Math.floor(Number(image?.height) || 1))
    const maxImageBytes = Math.max(1, Math.floor(Number(image?.bytes) || 1))
    return { width, height, maxImageBytes, imageTargetBytes: maxImageBytes }
  }

  modelEntry(model) {
    return {
      provider: 'local',
      id: model.id,
      name: model.name,
      description: `预计占用 ${model.vramMb}MB 显存 · 空闲 ${
        Math.round(((this.config.idle.baseMs + (model.weightsMb / 1024) * this.config.idle.perGbMs) / 1000) || 0)
      }s 自动卸载`,
      inputModalities: ['text']
    }
  }

  async listModels() {
    // 服务没启动时不在模型选择器里罗列 local 模型：开关关掉 = 模型列表也不出现。
    // 启动/停止后由 index.js 发 llm/models-updated，目录会重新拉取。
    // 只列「已安装好（GGUF 在磁盘上）」的模型：清单里残留的缺文件条目不再出现在选择器里。
    if (!this.broker?.server?.ready) return []
    return (this.config.models || [])
      .filter((model) => Boolean(model?.path) && fs.existsSync(model.path))
      .map((model) => this.modelEntry(model))
  }

  async resolveModel(provider, modelId) {
    const model = modelById(this.config, modelId) || (this.broker?.server?.ready ? this.broker.server.model : null)
    if (!model) {
      throw Object.assign(new Error(`本地模型服务没有加载任何模型（请求的是 ${modelId || '(未指定)'}）`), {
        code: 'LOCAL_LLM_NO_MODELS'
      })
    }
    // 已加载/已规划时用真实上下文（按显存预算算出来的），否则用配置上限估算
    const planned = this.broker?.plans?.get(model.id)
    const totalCtx =
      (this.broker?.server?.model?.id === model.id && this.broker?.server?.ctx) || planned?.ctxTotal || model.ctx || 8192
    return {
      ...this.modelEntry(model),
      id: modelId,
      context: { contextWindow: Math.max(1024, Math.floor(totalCtx / Math.max(1, model.parallel || 1))) },
      defaultMaxTokens: model.maxTokens || 2048
    }
  }

  async prepareCall(provider, modelId, signal) {
    const model = await this.resolveModel(provider, modelId, signal)
    return { model, stream: (options) => this.stream({ ...options, provider, model: modelId }) }
  }

  /** 终态：失败。`code` 收窄成规范码后交给宿主路由。 */
  #failureChunk(code, message, status) {
    return {
      type: 'finish',
      reason: { kind: 'error', failure: { message: String(message), code: failureCode(code, status) } }
    }
  }

  /** 终态：调用方取消。规范用 `aborted`，不是 `error`。 */
  #abortedChunk(message = '请求已取消') {
    return {
      type: 'finish',
      reason: { kind: 'aborted', failure: { message: String(message), code: 'ABORTED' } }
    }
  }

  async *stream(options) {
    const requestedId = options.model
    const decision = await this.broker.ensureForRequest(requestedId)
    if (decision.error) {
      yield this.#failureChunk(decision.error.code, decision.error.message)
      return
    }
    const activeModel = decision.model
    let release
    try {
      release = await this.broker.acquire()
    } catch (error) {
      yield this.#failureChunk(error.code || 'LOCAL_LLM_QUEUE_TIMEOUT', String(error.message || error))
      return
    }

    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (options.signal) {
      if (options.signal.aborted) controller.abort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      this.broker.server.touch()
      const body = {
        model: activeModel.id,
        messages: toOpenAiMessages(options),
        stream: true,
        stream_options: { include_usage: true },
        temperature: options.temperature ?? 0.7,
        max_tokens: options.maxTokens ?? activeModel.maxTokens ?? 2048
      }
      const tools = toOpenAiTools(options.tools)
      if (tools) body.tools = tools
      if (Array.isArray(options.stop) && options.stop.length) body.stop = options.stop
      // Spark 2.6 的对话模板默认开启思维链；agent 场景下默认关掉，
      // 否则小模型会把上千 token 花在 reasoning 上。模型配置 thinking: true 可打开。
      if (typeof activeModel.thinking === 'boolean') {
        body.chat_template_kwargs = { enable_thinking: activeModel.thinking }
      }

      const url = `${this.broker.server.baseUrl}/v1/chat/completions`
      let response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify(body),
          signal: controller.signal
        })
      } catch (error) {
        if (controller.signal.aborted) {
          yield this.#abortedChunk()
          return
        }
        yield this.#failureChunk(
          'LOCAL_LLM_UNREACHABLE',
          `连不上本地 llama-server（${url}）：${String(error?.message || error)}`
        )
        return
      }

      if (!response.ok || !response.body) {
        const text = await response.text().catch(() => '')
        // 5xx 归为可重试的 provider 故障；4xx 用规范里的 HTTP_<status>。
        const code = response.status >= 500 ? 'SERVER' : `HTTP_${response.status}`
        yield this.#failureChunk(code, `本地模型返回 HTTP ${response.status}：${text.slice(0, 500) || '(无内容)'}`)
        return
      }

      const blocks = new Map()
      const usage = { inputTokens: 0, outputTokens: 0 }
      let finishReason = { kind: 'stop' }
      let sawAny = false
      const decoder = new TextDecoder()
      let buffer = ''

      const stream = response.body
      const reader = stream.getReader?.()
      const iterable = reader
        ? (async function* () {
            while (true) {
              const { done, value } = await reader.read()
              if (done) return
              yield decoder.decode(value, { stream: true })
            }
          })()
        : (async function* () {
            for await (const chunk of stream) yield decoder.decode(chunk, { stream: true })
          })()

      const consume = (data) => {
        if (data === '[DONE]') return { done: true }
        let payload
        try {
          payload = JSON.parse(data)
        } catch {
          return {}
        }
        const choice = payload.choices?.[0]
        if (payload.usage) {
          usage.inputTokens = Number(payload.usage.prompt_tokens || 0)
          usage.outputTokens = Number(payload.usage.completion_tokens || 0)
        }
        if (payload.timings) {
          if (!usage.inputTokens) usage.inputTokens = Number(payload.timings.prompt_n || 0)
          if (!usage.outputTokens) usage.outputTokens = Number(payload.timings.predicted_n || 0)
        }
        if (!choice) return {}
        const delta = choice.delta || {}
        const emit = []
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          if (!blocks.has('reasoning')) {
            let index = 0
            for (const other of blocks.values()) index = Math.max(index, other.index + 1)
            blocks.set('reasoning', { index, type: 'reasoning', text: '', closed: false })
            emit.push({ type: 'block-start', index, blockType: 'reasoning' })
          }
          const block = blocks.get('reasoning')
          block.text += delta.reasoning_content
          emit.push({ type: 'reasoning-delta', index: block.index, text: delta.reasoning_content })
          sawAny = true
        }
        if (typeof delta.content === 'string' && delta.content) {
          if (!blocks.has('text')) {
            let index = 0
            for (const other of blocks.values()) index = Math.max(index, other.index + 1)
            blocks.set('text', { index, type: 'text', text: '', closed: false })
            emit.push({ type: 'block-start', index, blockType: 'text' })
          }
          const block = blocks.get('text')
          block.text += delta.content
          emit.push({ type: 'text-delta', index: block.index, text: delta.content })
          sawAny = true
        }
        for (const toolCall of delta.tool_calls || []) {
          const wireIndex = Number(toolCall.index ?? 0)
          const key = `tool:${wireIndex}`
          let block = blocks.get(key)
          if (!block) {
            let index = 0
            for (const other of blocks.values()) index = Math.max(index, other.index + 1)
            block = {
              index,
              type: 'tool-call',
              id: String(toolCall.id || `call_${Date.now()}_${wireIndex}`),
              name: String(toolCall.function?.name || ''),
              arguments: '',
              closed: false
            }
            blocks.set(key, block)
            emit.push({ type: 'block-start', index, blockType: 'tool-call' })
            emit.push({ type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: '' })
          }
          if (toolCall.id) block.id = String(toolCall.id)
          if (toolCall.function?.name) block.name = String(toolCall.function.name)
          const argumentsDelta = String(toolCall.function?.arguments || '')
          if (argumentsDelta) {
            block.arguments += argumentsDelta
            emit.push({ type: 'tool-call-delta', index: block.index, id: block.id, argumentsDelta })
          }
          sawAny = true
        }
        if (choice.finish_reason && FINISH_MAP[choice.finish_reason]) finishReason = FINISH_MAP[choice.finish_reason]
        return { emit }
      }

      // 读取 SSE（不依赖 ReadableStream 的 asyncIterator 在各宿主的差异）
      const pending = []
      let closed = false
      const pump = (async () => {
        try {
          for await (const chunk of iterable) {
            buffer += chunk
            let newlineIndex
            while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, newlineIndex).replace(/\r$/, '')
              buffer = buffer.slice(newlineIndex + 1)
              if (!line.startsWith('data:')) continue
              const data = line.slice(5).trim()
              if (!data) continue
              const result = consume(data)
              if (result?.emit?.length) pending.push(...result.emit)
              if (result?.done) {
                closed = true
                return
              }
            }
          }
        } finally {
          closed = true
        }
      })()

      while (!closed || pending.length) {
        if (pending.length) {
          const item = pending.shift()
          yield item
          continue
        }
        if (controller.signal.aborted) break
        await Promise.race([pump, new Promise((resolve) => setTimeout(resolve, 30))])
        if (closed && !pending.length) break
      }
      await pump.catch(() => {})

      if (controller.signal.aborted && finishReason.kind === 'stop') {
        for (const block of blocks.values()) {
          if (!block.closed) {
            block.closed = true
            yield { type: 'block-end', index: block.index, block: this.#blockOf(block) }
          }
        }
        yield this.#abortedChunk()
        return
      }

      for (const block of [...blocks.values()].sort((a, b) => a.index - b.index)) {
        if (block.closed) continue
        block.closed = true
        yield { type: 'block-end', index: block.index, block: this.#blockOf(block) }
      }

      if (!sawAny) {
        yield this.#failureChunk('LOCAL_LLM_EMPTY', '本地模型没有返回任何内容（可能是上下文超长或模型异常）。')
        return
      }

      // 自动 API 复核：开关打开才跑；失败只记日志，不影响已经产出的回答。
      if (this.review && this.config.review?.auto && !controller.signal.aborted) {
        const answerText = [...blocks.values()]
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
        if (answerText.trim()) {
          let reviewResult = null
          try {
            reviewResult = await this.review({
              question: lastUserText(options.messages),
              answer: answerText,
              signal: options.signal
            })
          } catch (error) {
            this.log(`API 复核跳过：${String(error?.message || error)}`)
          }
          if (reviewResult?.ok) {
            let index = 0
            for (const other of blocks.values()) index = Math.max(index, other.index + 1)
            const text = `\n\n${formatReviewBlock(reviewResult)}`
            yield { type: 'block-start', index, blockType: 'text' }
            yield { type: 'text-delta', index, text }
            yield { type: 'block-end', index, block: { type: 'text', text: text.slice(2) } }
          }
        }
      }

      // 规范要求 usage 出现在终态 finish 之前；本地服务没报时也发一次零计数，
      // 让宿主的用量账本不出现缺口。
      usage.totalTokens = usage.inputTokens + usage.outputTokens
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: finishReason }
    } catch (error) {
      if (controller.signal.aborted) yield this.#abortedChunk()
      else yield this.#failureChunk('LOCAL_LLM_STREAM_FAILED', `本地模型流式请求失败：${String(error?.message || error)}`)
    } finally {
      try {
        options.signal?.removeEventListener?.('abort', onAbort)
      } catch {
        /* ignore */
      }
      try {
        release?.()
      } catch {
        /* ignore */
      }
    }
  }

  #blockOf(block) {
    if (block.type === 'tool-call') {
      return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments || '{}' }
    }
    if (block.type === 'reasoning') return { type: 'reasoning', text: block.text }
    return { type: 'text', text: block.text }
  }
}

export { httpJson }
