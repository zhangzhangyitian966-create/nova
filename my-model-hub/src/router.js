import { estimateTokens, openAiChunksToDsh, safeUpstreamError, toChatRequest } from './openai.js'

export function createRouter ({ store, catalog, fetchImpl = globalThis.fetch, logs } = {}) {
  async function attempt (options, target) {
    const settings = store.get()
    const timeoutMs = settings.requestTimeoutMs
    const modelId = typeof target.model === 'string' ? target.model : target.model?.id ?? ''
    const body = toChatRequest(options, { model: modelId })
    if ((!body.max_tokens || body.max_tokens <= 0) && settings.defaultMaxTokens > 0) {
      body.max_tokens = settings.defaultMaxTokens
    }
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    options?.signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()

    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'http-referer': 'https://kilo.ai/',
      'x-title': 'My Model Hub',
    }
    if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`
    const url = `${target.baseUrl.replace(/\/+$/, '')}/chat/completions`

    const startedAt = Date.now()
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        const error = safeUpstreamError(response.status, text, url, target.apiKey)
        error.attempted = { url, model: modelId }
        throw error
      }
      const contentType = response.headers?.get?.('content-type') ?? ''
      if (!contentType.includes('text/event-stream')) {
        const text = await response.text()
        let payload
        try { payload = JSON.parse(text) } catch { throw new Error('上游返回的内容既不是事件流也不是合法 JSON。') }
        const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
        const content = typeof choice?.message?.content === 'string' ? choice.message.content : ''
        const usage = payload?.usage ?? {}
        const chunks = []
        chunks.push({ type: 'block-start', index: 0, blockType: 'text' })
        if (content !== '') chunks.push({ type: 'text-delta', index: 0, text: content })
        chunks.push({ type: 'block-end', index: 0, block: { type: 'text', text: content } })
        chunks.push({
          type: 'usage',
          usage: {
            inputTokens: usage.prompt_tokens ?? estimateTokens(JSON.stringify(body.messages)),
            outputTokens: usage.completion_tokens ?? estimateTokens(content),
            cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
            totalTokens: usage.total_tokens ?? 0,
          },
        })
        chunks.push({ type: 'finish', reason: { kind: 'stop' } })
        return { chunks, attempted: { url, model: modelId }, startedAt }
      }
      return { chunks: openAiChunksToDsh(response.body), attempted: { url, model: modelId }, startedAt }
    } catch (error) {
      if (error?.code === undefined) {
        const aborted = error?.name === 'AbortError' || controller.signal.aborted === true
        const wrapped = new Error(aborted ? '请求超时或被取消。' : `无法连接上游：${error?.message ?? error}`)
        wrapped.code = aborted ? 'TIMEOUT' : 'TRANSPORT_ERROR'
        wrapped.attempted = { url, model: modelId }
        throw wrapped
      }
      throw error
    } finally {
      clearTimeout(timer)
      options?.signal?.removeEventListener?.('abort', onAbort)
    }
  }

  async function * stream (options) {
    const candidates = catalog.resolveCandidates(options?.model ?? '')
    if (candidates.length === 0) {
      throw new Error(`找不到模型「${options?.model ?? ''}」，请在「我的模型中心」里重新选择。`)
    }
    const failures = []
    let emitted = false
    for (const target of candidates) {
      let result
      try {
        result = await attempt(options, target)
      } catch (error) {
        failures.push(error)
        if (options?.signal?.aborted === true) throw error
        continue
      }
      const startedAt = result.startedAt
      let firstTokenMs = 0
      const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }
      try {
        for await (const chunk of result.chunks) {
          if (chunk.type === 'text-delta' || chunk.type === 'tool-call-delta' || chunk.type === 'reasoning-delta') {
            if (firstTokenMs === 0) firstTokenMs = Date.now() - startedAt
            emitted = true
          }
          if (chunk.type === 'usage') {
            usage.inputTokens = chunk.usage?.inputTokens ?? 0
            usage.outputTokens = chunk.usage?.outputTokens ?? 0
            usage.cacheReadTokens = chunk.usage?.cacheReadTokens ?? 0
          }
          yield chunk
        }
      } catch (error) {
        if (emitted) {
          logs?.record?.({ model: options?.model, ok: false, durationMs: Date.now() - startedAt, code: error?.code ?? 'STREAM_ERROR', message: error?.message ?? '' })
          throw error
        }
        failures.push(error)
        continue
      }
      logs?.record?.({
        model: options?.model,
        ok: true,
        durationMs: Date.now() - startedAt,
        firstTokenMs,
        ...usage,
      })
      return
    }
    const last = failures[failures.length - 1]
    if (failures.length === 1) {
      logs?.record?.({ model: options?.model, ok: false, durationMs: 0, code: last?.code ?? 'UPSTREAM_ERROR', message: last?.message ?? '' })
      throw last
    }
    const message = `备用链已尝试全部 ${failures.length} 个模型。最后一个错误：${last?.message ?? '未知错误'}`
    const error = new Error(message)
    error.code = last?.code ?? 'UPSTREAM_ERROR'
    logs?.record?.({ model: options?.model, ok: false, durationMs: 0, code: error.code, message })
    throw error
  }

  return { stream, attempt }
}
