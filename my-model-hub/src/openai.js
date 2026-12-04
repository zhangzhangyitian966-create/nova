/** Minimal OpenAI Chat Completions wire conversion shared by DSH and the local gateway. */

function blocksOf(message, type) {
  return (message?.content || []).filter(block => block?.type === type)
}

function textOf(message) {
  if (typeof message?.content === 'string') return message.content
  if (Array.isArray(message?.content)) {
    return message.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
  }
  return ''
}

export function toChatRequest(options) {
  const messages = []
  const declaredCalls = new Set()
  if (options.system) messages.push({ role: 'system', content: String(options.system) })
  const pendingResults = []

  function flushResults() {
    while (pendingResults.length) messages.push(pendingResults.shift())
  }

  for (const message of options.messages || []) {
    if (message.role === 'tool') {
      const id = String(message.toolCallId || message.source?.callId || '')
      if (!declaredCalls.has(id)) continue
      pendingResults.push({ role: 'tool', tool_call_id: id, content: textOf(message) })
      continue
    }
    flushResults()
    if (message.role === 'system' || message.role === 'developer') {
      const content = textOf(message)
      if (content) messages.push({ role: message.role === 'developer' ? 'system' : 'system', content })
    } else if (message.role === 'user') {
      const content = textOf(message)
      if (content) messages.push({ role: 'user', content })
    } else if (message.role === 'assistant') {
      const content = textOf(message)
      const calls = blocksOf(message, 'tool-call').map(call => {
        const id = String(call.id)
        declaredCalls.add(id)
        return { id, type: 'function', function: { name: call.name, arguments: String(call.arguments || '') } }
      })
      if (!content && !calls.length) continue
      const row = { role: 'assistant', content: content || null }
      if (calls.length) row.tool_calls = calls
      messages.push(row)
    }
  }
  flushResults()

  const body = {
    model: options.model,
    messages,
    stream: options.stream !== false,
  }
  if (body.stream) body.stream_options = { include_usage: true }
  if (Array.isArray(options.tools) && options.tools.length) {
    body.tools = options.tools.map(tool => ({
      type: 'function',
      function: { name: tool.name, description: tool.description || '', parameters: tool.parameters || { type: 'object', properties: {} } },
    }))
  }
  if (Number.isFinite(options.maxTokens)) body.max_tokens = options.maxTokens
  if (Number.isFinite(options.temperature)) body.temperature = options.temperature
  if (Array.isArray(options.stop) && options.stop.length) body.stop = options.stop
  if (options.reasoningEffort && options.reasoningEffort !== 'off') body.reasoning_effort = options.reasoningEffort
  return body
}

export function parseModelCatalog(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : []
  return rows.filter(model => {
    if (model?.isFree === true) return true
    if (typeof model?.id !== 'string' || !/:free$/i.test(model.id)) return false
    const prompt = Number(model.pricing?.prompt)
    const completion = Number(model.pricing?.completion)
    return Number.isFinite(prompt) && Number.isFinite(completion) && prompt === 0 && completion === 0
  }).map(model => {
    const input = Array.isArray(model.architecture?.input_modalities) ? model.architecture.input_modalities : ['text']
    const contextWindow = Number(model.context_length || model.top_provider?.context_length)
    const maxTokens = Number(model.top_provider?.max_completion_tokens || model.top_provider?.max_tokens)
    const params = new Set(model.supported_parameters || [])
    return {
      id: model.id,
      name: model.name || model.id,
      description: typeof model.description === 'string' ? model.description.slice(0, 500) : '',
      contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined,
      maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : undefined,
      inputModalities: input.includes('image') ? ['text', 'image'] : ['text'],
      supportsTools: params.has('tools'),
      supportsReasoning: params.has('reasoning') || params.has('include_reasoning'),
      mayTrainOnYourPrompts: model.mayTrainOnYourPrompts === true,
    }
  })
}

export function createSseParser() {
  let buffer = ''
  return {
    push(text) {
      buffer += String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      const events = []
      let boundary
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const data = raw.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (!data) continue
        if (data === '[DONE]') { events.push('[DONE]'); continue }
        try { events.push(JSON.parse(data)) } catch { /* Ignore non-JSON gateway status frames. */ }
      }
      return events
    },
    finish() {
      buffer = ''
    },
  }
}

const FINISHES = { stop: 'stop', length: 'max-tokens', max_tokens: 'max-tokens', tool_calls: 'tool-calls', function_call: 'tool-calls', content_filter: 'error' }

export function openAiChunksToDsh() {
  let textIndex = -1
  let reasoningIndex = -1
  let text = ''
  let reasoning = ''
  let ended = false
  let usage
  let finishReason
  const calls = new Map()

  return {
    push(payload) {
      if (ended) return []
      const out = []
      if (payload?.usage && Number.isFinite(payload.usage.prompt_tokens)) {
        const cached = Number(payload.usage.prompt_tokens_details?.cached_tokens || 0)
        const prompt = Number(payload.usage.prompt_tokens || 0)
        const output = Number(payload.usage.completion_tokens || 0)
        usage = {
          inputTokens: Math.max(0, prompt - cached),
          outputTokens: output,
          totalTokens: Number(payload.usage.total_tokens || prompt + output),
          ...(cached ? { cacheReadTokens: cached } : {}),
          ...(Number(payload.usage.completion_tokens_details?.reasoning_tokens) ? { reasoningTokens: Number(payload.usage.completion_tokens_details.reasoning_tokens) } : {}),
        }
      }
      const choice = payload?.choices?.[0]
      if (!choice) return out
      const delta = choice.delta || choice.message || {}
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        if (reasoningIndex < 0) {
          reasoningIndex = 0
          out.push({ type: 'block-start', index: reasoningIndex, blockType: 'reasoning' })
        }
        reasoning += delta.reasoning_content
        out.push({ type: 'reasoning-delta', index: reasoningIndex, text: delta.reasoning_content })
      }
      if (typeof delta.content === 'string' && delta.content) {
        if (textIndex < 0) {
          textIndex = reasoningIndex >= 0 ? reasoningIndex + 1 : 0
          out.push({ type: 'block-start', index: textIndex, blockType: 'text' })
        }
        text += delta.content
        out.push({ type: 'text-delta', index: textIndex, text: delta.content })
      }
      for (const call of delta.tool_calls || []) {
        const callIndex = Number(call.index || 0)
        let state = calls.get(callIndex)
        if (!state) {
          const index = (textIndex >= 0 ? textIndex : reasoningIndex) + 1 + calls.size
          state = { index, id: '', name: '', args: '' }
          calls.set(callIndex, state)
          out.push({ type: 'block-start', index, blockType: 'tool-call' })
        }
        if (call.id) state.id = call.id
        if (call.function?.name) state.name += call.function.name
        const args = call.function?.arguments || ''
        if (args) {
          state.args += args
          out.push({ type: 'tool-call-delta', index: state.index, id: state.id || `call_${callIndex}`, name: call.function?.name || undefined, argumentsDelta: args })
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason
      return out
    },
    end() {
      if (ended) return []
      ended = true
      const out = []
      if (textIndex >= 0) out.push({ type: 'block-end', index: textIndex, block: { type: 'text', text } })
      if (reasoningIndex >= 0) out.push({ type: 'block-end', index: reasoningIndex, block: { type: 'reasoning', text: reasoning } })
      for (const state of [...calls.values()].sort((a, b) => a.index - b.index)) {
        let args
        try { args = JSON.parse(state.args || '{}') } catch { throw new Error(`模型返回的工具调用 ${state.name || state.id} 参数不是完整有效 JSON`) }
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(`工具调用 ${state.name} 的参数必须是 JSON 对象`)
        out.push({ type: 'block-end', index: state.index, block: { type: 'tool-call', id: state.id || `call_${state.index}`, name: state.name, arguments: state.args || '{}' } })
      }
      if (usage) out.push({ type: 'usage', usage })
      if (!finishReason && !textIndex && !calls.size) {
        out.push({ type: 'finish', reason: { kind: 'error', failure: { message: '模型没有返回正文或工具调用', code: 'EMPTY_RESPONSE' } } })
      } else {
        const kind = FINISHES[finishReason] || 'stop'
        out.push({ type: 'finish', reason: kind === 'error'
          ? { kind: 'error', failure: { message: '上游内容过滤或生成失败', code: 'UPSTREAM_FINISH_ERROR' } }
          : { kind } })
      }
      return out
    },
  }
}

export function safeUpstreamError(status, payload, url = '', apiKey = '') {
  const raw = payload?.error?.message || payload?.message || (typeof payload?.error === 'string' ? payload.error : '') || `上游返回 HTTP ${status}`
  let message = String(raw).slice(0, 500)
  let code = String(payload?.error?.code || payload?.error?.type || payload?.code || `HTTP_${status}`).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)
  if (/region|country|not available in your/i.test(message)) {
    code = 'REGION_BLOCKED'
    message = '当前网络出口或地区不能使用这个免费模型。可换用自有 API 渠道，或更换网络出口后重试。'
  } else if (status === 429 || /rate limit|quota|too many requests/i.test(message)) {
    code = code === 'HTTP_429' ? 'RATE_LIMITED' : code
    message = '请求过于频繁或免费额度已用尽。请稍后重试，或切换到备用模型/自有 API Key。'
  } else if (status === 401 || status === 403 || /auth|api key|paid_model/i.test(message)) {
    message = status === 403 && code === 'REGION_BLOCKED' ? message : '上游拒绝访问。请检查 API Key、账户权限或该模型是否需要付费；免费渠道不需要 Key。'
  } else if (status === 404 || /model.*not found|unavailable/i.test(message)) {
    code = 'MODEL_UNAVAILABLE'
    message = '上游找不到或已下架这个模型，请刷新模型列表并改选其他模型。'
  } else if (status >= 500) {
    message = `模型服务暂时异常（HTTP ${status}），可尝试备用模型。`
  }
  for (const secret of [apiKey, ...String(url).match(/(?:api_key|key|token)=([^&\s]+)/gi) || []]) {
    if (secret) message = message.split(secret).join('[已隐藏]')
  }
  message = message.replace(/https?:\/\/[^\s)]+/g, '[上游地址]')
  const error = new Error(message)
  error.code = code
  error.status = status
  error.failure = { message, code, ...(status ? { status } : {}) }
  return error
}

export function estimateTokens(text) {
  const value = String(text || '')
  if (!value) return 0
  const cjk = (value.match(/[\u3400-\u9fff]/g) || []).length
  return Math.ceil((value.length - cjk) / 4 + cjk)
}
