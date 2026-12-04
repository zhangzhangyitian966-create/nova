/**
 * OpenAI-compatible wire conversions.
 *
 * The harness speaks its own message and stream vocabulary; every upstream we
 * talk to (the free gateway, a user's own OpenAI-compatible endpoint) speaks
 * OpenAI's. This module owns both directions of that translation:
 *
 * - `toChatRequest()` turns a harness request into an OpenAI chat request;
 * - `openAiChunksToDsh()` turns an OpenAI SSE stream into harness chunks.
 *
 * Two rules shape the code. The harness's tool arguments are raw JSON strings
 * that must survive the round trip untouched, and no secret may ever reach an
 * error message — the upstream URL and the API key are scrubbed before an
 * error is described to the user.
 */

/** Collect the text of a content block list. */
function textOf (blocks) {
  const parts = []
  for (const block of blocks ?? []) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/** Tool calls declared by an assistant message, in the order they appear. */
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

/**
 * Build the OpenAI chat request body for one harness call.
 *
 * `reasoning_content` is deliberately not forwarded: several OpenAI-compatible
 * upstreams reject unknown fields, and the visible text is what the harness
 * consumes anyway. Tool results whose call was dropped from the history are
 * discarded as well — an orphan `tool` message is a 400 on most gateways.
 */
export function toChatRequest (options, { model } = {}) {
  const messages = []
  const systemText = typeof options?.system === 'string' ? options.system.trim() : ''
  if (systemText !== '') messages.push({ role: 'system', content: systemText })

  const toolCallIds = new Set()
  for (const message of options?.messages ?? []) {
    if (message?.role === 'system' || message?.role === 'developer') {
      const text = textOf(message.content)
      if (text !== '') messages.push({ role: 'system', content: text })
      continue
    }
    if (message?.role === 'user') {
      const text = textOf(message.content)
      if (text !== '') messages.push({ role: 'user', content: text })
      continue
    }
    if (message?.role === 'assistant') {
      const text = textOf(message.content)
      const toolCalls = toolCallsOf(message)
      for (const call of toolCalls) toolCallIds.add(call.id)
      if (text === '' && toolCalls.length === 0) continue
      const entry = { role: 'assistant', content: text === '' ? null : text }
      if (toolCalls.length > 0) entry.tool_calls = toolCalls
      messages.push(entry)
      continue
    }
    if (message?.role === 'tool') {
      const callId = String(message.toolCallId ?? '')
      if (callId === '' || !toolCallIds.has(callId)) continue
      const text = textOf(message.content)
      messages.push({ role: 'tool', tool_call_id: callId, content: text })
    }
  }

  const body = { model, messages }
  if (typeof options?.maxTokens === 'number' && options.maxTokens > 0) body.max_tokens = options.maxTokens
  if (typeof options?.temperature === 'number') body.temperature = options.temperature
  if (Array.isArray(options?.stop) && options.stop.length > 0) body.stop = options.stop
  if (Array.isArray(options?.tools) && options.tools.length > 0) {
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

/**
 * Keep only the free entries of an OpenAI-style model listing.
 *
 * A model counts as free when the listing says so, or when its id carries the
 * `:free` suffix and both prices are zero. Everything else is dropped: it
 * would answer 401 without a key.
 */
export function parseModelCatalog (payload) {
  const data = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : [])
  const models = []
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (id === '') continue
    const isFree = entry.isFree === true ||
      (id.endsWith(':free') && priceOf(entry, 'prompt') === 0 && priceOf(entry, 'completion') === 0)
    if (!isFree) continue
    const contextWindow = numberOf(entry.context_length ?? entry.contextWindow ?? entry.context_window)
    const maxTokens = numberOf(entry.max_output_tokens ?? entry.maxTokens ?? entry.max_completion_tokens)
    models.push({
      id,
      name: typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : id,
      description: typeof entry.description === 'string' ? entry.description : '',
      contextWindow: contextWindow ?? 0,
      maxTokens: maxTokens ?? 0,
      inputModalities: ['text'],
      supportsTools: entry.supports_tools !== false,
      supportsReasoning: entry.supports_reasoning === true,
      mayTrainOnYourPrompts: entry.mayTrainOnYourPrompts === true,
    })
  }
  return models
}

function priceOf (entry, kind) {
  const direct = entry[kind]
  if (typeof direct === 'number') return direct
  const nested = entry.pricing
  if (nested && typeof nested === 'object' && typeof nested[kind] === 'number') return nested[kind]
  return undefined
}

function numberOf (value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}

/**
 * An SSE reader that yields the `data:` payload of every event.
 *
 * Handles CRLF line endings, comment lines and the `[DONE]` sentinel, and
 * tolerates events that arrive split across network chunks.
 */
export function createSseParser () {
  let buffer = ''
  return {
    /** Feed a chunk of text and receive the complete data payloads it carried. */
    push (text) {
      buffer += text
      const payloads = []
      for (;;) {
        // The event separator is a blank line; both LF and CRLF line endings
        // are in the wild, so the boundary is matched in either spelling.
        const lf = buffer.indexOf('\n\n')
        const crlf = buffer.indexOf('\r\n\r\n')
        let index
        let width
        if (lf >= 0 && (crlf < 0 || lf < crlf)) {
          index = lf
          width = 2
        } else if (crlf >= 0) {
          index = crlf
          width = 4
        } else {
          break
        }
        const raw = buffer.slice(0, index)
        buffer = buffer.slice(index + width)
        const payload = readEvent(raw)
        if (payload !== undefined) payloads.push(payload)
      }
      return payloads
    },
    /** Flush the tail of the stream at end of body. */
    flush () {
      const rest = buffer.trim()
      buffer = ''
      if (rest === '') return []
      const payload = readEvent(rest)
      return payload === undefined ? [] : [payload]
    },
  }
}

function readEvent (raw) {
  const lines = raw.split(/\r?\n/)
  const data = []
  for (const line of lines) {
    if (line.startsWith(':')) continue
    if (!line.startsWith('data:')) continue
    data.push(line.slice(5).replace(/^ /, ''))
  }
  if (data.length === 0) return undefined
  const joined = data.join('\n')
  if (joined === '[DONE]') return '[DONE]'
  return joined
}

/**
 * Convert an OpenAI SSE stream into harness chunks.
 *
 * The returned function is an async generator over the raw response body. It
 * emits `block-start`/`text-delta`/`reasoning-delta`/`tool-call-delta` while
 * the answer streams in, and closes every block with `block-end` before the
 * single `usage` and `finish` chunks. The harness requires usage before
 * finish and nothing after it.
 */
export async function * openAiChunksToDsh (body, { model } = {}) {
  const parser = createSseParser()
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const blocks = new Map()
  const order = []
  let nextIndex = 0
  let usage = null
  let finishReason = null

  const openBlock = (type) => {
    const index = nextIndex++
    blocks.set(index, { type, text: '', id: undefined, name: undefined, arguments: '' })
    order.push(index)
    return index
  }

  const readEvent = async function * (raw) {
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      return
    }
    const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
    const delta = choice?.delta ?? choice?.message ?? {}
    const reasoning = typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : (typeof delta.reasoning === 'string' ? delta.reasoning : '')
    if (reasoning !== '') {
      let index = order.find(item => blocks.get(item).type === 'reasoning')
      if (index === undefined) {
        index = openBlock('reasoning')
        yield { type: 'block-start', index, blockType: 'reasoning' }
      }
      blocks.get(index).text += reasoning
      yield { type: 'reasoning-delta', index, text: reasoning }
    }
    const text = typeof delta.content === 'string' ? delta.content : ''
    if (text !== '') {
      let index = order.find(item => blocks.get(item).type === 'text')
      if (index === undefined) {
        index = openBlock('text')
        yield { type: 'block-start', index, blockType: 'text' }
      }
      blocks.get(index).text += text
      yield { type: 'text-delta', index, text }
    }
    const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : []
    for (const call of toolCalls) {
      if (typeof call?.index === 'number') {
        const index = call.index
        if (!blocks.has(index)) {
          blocks.set(index, { type: 'tool-call', text: '', id: undefined, name: undefined, arguments: '' })
          order.push(index)
          yield { type: 'block-start', index, blockType: 'tool-call' }
        }
        const block = blocks.get(index)
        if (typeof call.id === 'string' && call.id !== '') block.id = call.id
        if (typeof call.function?.name === 'string' && call.function.name !== '') block.name = call.function.name
        const args = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
        if (args !== '') {
          block.arguments += args
          yield { type: 'tool-call-delta', index, id: block.id ?? '', name: block.name, argumentsDelta: args }
        }
        continue
      }
      // A provider that does not number its tool calls: key by call id.
      const id = typeof call?.id === 'string' ? call.id : ''
      let index = order.find(item => {
        const block = blocks.get(item)
        return block.type === 'tool-call' && block.id !== undefined && block.id === id
      })
      if (index === undefined) {
        index = openBlock('tool-call')
        const block = blocks.get(index)
        block.id = id === '' ? `call_${index}` : id
        yield { type: 'block-start', index, blockType: 'tool-call' }
      }
      const block = blocks.get(index)
      if (typeof call.function?.name === 'string' && call.function.name !== '') block.name = call.function.name
      const args = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
      if (args !== '') {
        block.arguments += args
        yield { type: 'tool-call-delta', index, id: block.id ?? '', name: block.name, argumentsDelta: args }
      }
    }
    if (payload?.usage && typeof payload.usage === 'object') usage = payload.usage
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason !== '') finishReason = choice.finish_reason
  }

  let finished = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const text = decoder.decode(value, { stream: true })
    for (const raw of parser.push(text)) {
      if (raw === '[DONE]') {
        finished = true
        break
      }
      yield * readEvent(raw)
    }
    if (finished) break
  }
  if (!finished) {
    for (const raw of parser.flush()) {
      if (raw === '[DONE]') break
      yield * readEvent(raw)
    }
  }

  for (const index of order) {
    const block = blocks.get(index)
    if (block.type === 'tool-call') {
      let parsed
      try {
        parsed = JSON.parse(block.arguments === '' ? '{}' : block.arguments)
      } catch {
        throw new Error('模型返回的工具调用参数不是完整有效的 JSON，无法继续该轮对话。')
      }
      yield {
        type: 'block-end',
        index,
        block: { type: 'tool-call', id: block.id ?? `call_${index}`, name: block.name ?? '', arguments: JSON.stringify(parsed) },
      }
      continue
    }
    yield {
      type: 'block-end',
      index,
      block: block.type === 'reasoning' ? { type: 'reasoning', text: block.text } : { type: 'text', text: block.text },
    }
  }

  const hasToolCall = [...blocks.values()].some(block => block.type === 'tool-call')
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

/**
 * Describe an upstream failure without leaking anything secret.
 *
 * The API key and any key-like query parameter are removed from the message,
 * and the URL is replaced by its origin plus path.
 */
export function safeUpstreamError (status, payload, url, apiKey) {
  const raw = typeof payload === 'string'
    ? payload
    : (payload?.error?.message ?? payload?.message ?? payload?.error ?? '')
  const text = typeof raw === 'string' ? raw : ''
  let code = 'UPSTREAM_ERROR'
  if (status === 403) code = 'REGION_BLOCKED'
  else if (status === 429) code = 'RATE_LIMITED'
  else if (status === 404) code = 'MODEL_UNAVAILABLE'
  else if (status === 401 || status === 402) code = 'AUTH_FAILED'
  const cleaned = scrub(text, apiKey).slice(0, 400)
  const where = scrubUrl(url)
  const message = cleaned === ''
    ? `上游返回 HTTP ${status}`
    : `上游返回 HTTP ${status}：${cleaned}`
  const error = new Error(`${message}（${where}）`)
  error.code = code
  error.status = status
  return error
}

function scrub (text, apiKey) {
  let out = text
  if (typeof apiKey === 'string' && apiKey !== '') out = out.split(apiKey).join('***')
  return out.replace(/(sk-[A-Za-z0-9_-]{6,})/g, 'sk-***').replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1***')
}

function scrubUrl (url) {
  if (typeof url !== 'string' || url === '') return '上游地址未记录'
  try {
    const parsed = new URL(url)
    parsed.search = ''
    parsed.username = ''
    parsed.password = ''
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return '上游地址未记录'
  }
}

/** A rough token estimate used when the upstream reports no usage. */
export function estimateTokens (text) {
  if (typeof text !== 'string' || text === '') return 0
  return Math.max(1, Math.ceil(text.length / 4))
}
