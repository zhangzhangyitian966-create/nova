/**
 * OpenAI 兼容线协议 ⇄ DSH 消息/流词汇。
 * 工具参数全程保持原始 JSON 字符串；错误信息抹除密钥。
 */

function textOf (blocks) {
  const parts = []
  for (const block of blocks ?? []) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function toolCallsOf (message) {
  const calls = []
  for (const block of message?.content ?? []) {
    if (block?.type === 'tool-call') {
      calls.push({
        id: String(block.id ?? ''),
        type: 'function',
        function: { name: String(block.name ?? ''), arguments: typeof block.arguments === 'string' ? block.arguments : '' },
      })
    }
  }
  return calls
}

/** harness 请求 → OpenAI chat body。 */
export function toChatRequest (options, { model } = {}) {
  const messages = []
  const systemText = typeof options?.system === 'string' ? options.system.trim() : ''
  if (systemText) messages.push({ role: 'system', content: systemText })

  const toolCallIds = new Set()
  for (const message of options?.messages ?? []) {
    if (message?.role === 'system' || message?.role === 'developer') {
      const text = textOf(message.content)
      if (text) messages.push({ role: 'system', content: text })
      continue
    }
    if (message?.role === 'user') {
      const text = textOf(message.content)
      if (text) messages.push({ role: 'user', content: text })
      continue
    }
    if (message?.role === 'assistant') {
      const text = textOf(message.content)
      const toolCalls = toolCallsOf(message)
      for (const call of toolCalls) toolCallIds.add(call.id)
      if (!text && toolCalls.length === 0) continue
      const entry = { role: 'assistant', content: text === '' ? null : text }
      if (toolCalls.length) entry.tool_calls = toolCalls
      messages.push(entry)
      continue
    }
    if (message?.role === 'tool') {
      const callId = String(message.toolCallId ?? '')
      if (!callId || !toolCallIds.has(callId)) continue
      messages.push({ role: 'tool', tool_call_id: callId, content: textOf(message.content) })
    }
  }

  const body = { model, messages }
  if (typeof options?.maxTokens === 'number' && options.maxTokens > 0) body.max_tokens = options.maxTokens
  if (typeof options?.temperature === 'number') body.temperature = options.temperature
  if (Array.isArray(options?.stop) && options.stop.length) body.stop = options.stop
  if (Array.isArray(options?.tools) && options.tools.length) {
    body.tools = options.tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters: tool.parameters && typeof tool.parameters === 'object' ? tool.parameters : { type: 'object', properties: {} },
      },
    }))
  }
  body.stream = true
  body.stream_options = { include_usage: true }
  return body
}

function priceOf (entry, kind) {
  if (typeof entry[kind] === 'number') return entry[kind]
  const nested = entry.pricing
  if (nested && typeof nested === 'object' && typeof nested[kind] === 'number') return nested[kind]
  return undefined
}

function numberOf (value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}

/** 只保留免费条目：isFree === true，或 :free 且 prompt/completion 价格均为 0。 */
export function parseModelCatalog (payload) {
  const data = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : [])
  const models = []
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!id) continue
    const isFree = entry.isFree === true ||
      (id.endsWith(':free') && priceOf(entry, 'prompt') === 0 && priceOf(entry, 'completion') === 0)
    if (!isFree) continue
    models.push({
      id,
      name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id,
      description: typeof entry.description === 'string' ? entry.description : '',
      contextWindow: numberOf(entry.context_length ?? entry.contextWindow ?? entry.context_window) ?? 0,
      maxTokens: numberOf(entry.max_output_tokens ?? entry.maxTokens ?? entry.max_completion_tokens) ?? 0,
      inputModalities: ['text'],
      supportsTools: entry.supports_tools !== false,
      supportsReasoning: entry.supports_reasoning === true,
      mayTrainOnYourPrompts: entry.mayTrainOnYourPrompts === true,
    })
  }
  return models
}

function readEvent (raw) {
  const data = []
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith(':')) continue
    if (!line.startsWith('data:')) continue
    data.push(line.slice(5).replace(/^ /, ''))
  }
  return data.length ? data.join('\n') : undefined
}

/** SSE 解析：CRLF、注释、跨 chunk、[DONE]。 */
export function createSseParser () {
  let buffer = ''
  return {
    push (text) {
      buffer += text
      const payloads = []
      for (;;) {
        const lf = buffer.indexOf('\n\n')
        const crlf = buffer.indexOf('\r\n\r\n')
        let index, width
        if (lf >= 0 && (crlf < 0 || lf < crlf)) { index = lf; width = 2 } else if (crlf >= 0) { index = crlf; width = 4 } else break
        const payload = readEvent(buffer.slice(0, index))
        buffer = buffer.slice(index + width)
        if (payload !== undefined) payloads.push(payload)
      }
      return payloads
    },
    flush () {
      const rest = buffer.trim()
      buffer = ''
      if (!rest) return []
      const payload = readEvent(rest)
      return payload === undefined ? [] : [payload]
    },
  }
}

/**
 * OpenAI SSE → DSH chunks。
 * 顺序：block-start/delta…/block-end（每个块）→ usage → 唯一 finish。
 */
export async function * openAiChunksToDsh (body) {
  const parser = createSseParser()
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const blocks = new Map()
  const order = []
  let nextIndex = 0
  let usage = null
  let finishReason = null

  const openBlock = type => {
    const index = nextIndex++
    blocks.set(index, { type, text: '', id: undefined, name: undefined, arguments: '' })
    order.push(index)
    return index
  }

  function * handlePayload (raw) {
    let payload
    try { payload = JSON.parse(raw) } catch { return }
    const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
    const delta = choice?.delta ?? choice?.message ?? {}

    const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content
      : (typeof delta.reasoning === 'string' ? delta.reasoning : '')
    if (reasoning) {
      let index = order.find(i => blocks.get(i).type === 'reasoning')
      if (index === undefined) {
        index = openBlock('reasoning')
        yield { type: 'block-start', index, blockType: 'reasoning' }
      }
      blocks.get(index).text += reasoning
      yield { type: 'reasoning-delta', index, text: reasoning }
    }

    const text = typeof delta.content === 'string' ? delta.content : ''
    if (text) {
      let index = order.find(i => blocks.get(i).type === 'text')
      if (index === undefined) {
        index = openBlock('text')
        yield { type: 'block-start', index, blockType: 'text' }
      }
      blocks.get(index).text += text
      yield { type: 'text-delta', index, text }
    }

    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      if (typeof call?.index === 'number') {
        const index = call.index
        if (!blocks.has(index)) {
          blocks.set(index, { type: 'tool-call', text: '', id: undefined, name: undefined, arguments: '' })
          if (!order.includes(index)) order.push(index)
          yield { type: 'block-start', index, blockType: 'tool-call' }
        }
        const block = blocks.get(index)
        if (typeof call.id === 'string' && call.id) block.id = call.id
        if (typeof call.function?.name === 'string' && call.function.name) block.name = call.function.name
        const args = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
        if (args) {
          block.arguments += args
          yield { type: 'tool-call-delta', index, id: block.id ?? '', name: block.name, argumentsDelta: args }
        }
        continue
      }
      const id = typeof call?.id === 'string' ? call.id : ''
      let index = order.find(i => blocks.get(i).type === 'tool-call' && blocks.get(i).id === id && id !== '')
      if (index === undefined) {
        index = openBlock('tool-call')
        const block = blocks.get(index)
        block.id = id || `call_${index}`
        yield { type: 'block-start', index, blockType: 'tool-call' }
      }
      const block = blocks.get(index)
      if (typeof call.function?.name === 'string' && call.function.name) block.name = call.function.name
      const args = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
      if (args) {
        block.arguments += args
        yield { type: 'tool-call-delta', index, id: block.id ?? '', name: block.name, argumentsDelta: args }
      }
    }

    if (payload?.usage && typeof payload.usage === 'object') usage = payload.usage
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason
  }

  let stopped = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    for (const raw of parser.push(decoder.decode(value, { stream: true }))) {
      if (raw === '[DONE]') { stopped = true; break }
      yield * handlePayload(raw)
    }
    if (stopped) break
  }
  if (!stopped) {
    for (const raw of parser.flush()) {
      if (raw === '[DONE]') break
      yield * handlePayload(raw)
    }
  }

  for (const index of order) {
    const block = blocks.get(index)
    if (block.type === 'tool-call') {
      let parsed
      try { parsed = JSON.parse(block.arguments === '' ? '{}' : block.arguments) } catch {
        throw new Error('模型返回的工具调用参数不是完整有效的 JSON，无法继续该轮对话。')
      }
      yield {
        type: 'block-end', index,
        block: { type: 'tool-call', id: block.id ?? `call_${index}`, name: block.name ?? '', arguments: JSON.stringify(parsed) },
      }
    } else {
      yield {
        type: 'block-end', index,
        block: block.type === 'reasoning' ? { type: 'reasoning', text: block.text } : { type: 'text', text: block.text },
      }
    }
  }

  const hasToolCall = [...blocks.values()].some(b => b.type === 'tool-call')
  yield {
    type: 'usage',
    usage: {
      inputTokens: numberOf(usage?.prompt_tokens) ?? 0,
      outputTokens: numberOf(usage?.completion_tokens) ?? 0,
      cacheReadTokens: numberOf(usage?.prompt_tokens_details?.cached_tokens) ?? 0,
      totalTokens: numberOf(usage?.total_tokens) ?? 0,
    },
  }
  yield {
    type: 'finish',
    reason: finishReason === 'tool_calls' || hasToolCall
      ? { kind: 'tool-calls' }
      : (finishReason === 'length' ? { kind: 'max-tokens' } : { kind: 'stop' }),
  }
}

function scrub (text, apiKey) {
  let out = text
  if (typeof apiKey === 'string' && apiKey) out = out.split(apiKey).join('***')
  return out.replace(/(sk-[A-Za-z0-9_-]{6,})/g, 'sk-***').replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1***')
}

function scrubUrl (url) {
  if (typeof url !== 'string' || !url) return '上游地址未记录'
  try {
    const parsed = new URL(url)
    parsed.search = ''
    parsed.username = ''
    parsed.password = ''
    return `${parsed.origin}${parsed.pathname}`
  } catch { return '上游地址未记录' }
}

/** 上游失败 → 可读、脱敏、带错误码的异常。 */
export function safeUpstreamError (status, payload, url, apiKey) {
  const raw = typeof payload === 'string' ? payload : (payload?.error?.message ?? payload?.message ?? payload?.error ?? '')
  const text = typeof raw === 'string' ? raw : ''
  let code = 'UPSTREAM_ERROR'
  if (status === 403) code = 'REGION_BLOCKED'
  else if (status === 429) code = 'RATE_LIMITED'
  else if (status === 404) code = 'MODEL_UNAVAILABLE'
  else if (status === 401 || status === 402) code = 'AUTH_FAILED'
  const cleaned = scrub(text, apiKey).slice(0, 400)
  const message = cleaned ? `上游返回 HTTP ${status}：${cleaned}` : `上游返回 HTTP ${status}`
  const error = new Error(`${message}（${scrubUrl(url)}）`)
  error.code = code
  error.status = status
  return error
}

export function estimateTokens (text) {
  if (typeof text !== 'string' || text === '') return 0
  return Math.max(1, Math.ceil(text.length / 4))
}
