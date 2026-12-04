/**
 * Request routing and fallback.
 *
 * The router turns one harness call into upstream requests: it asks the
 * catalogue for the ordered candidates (a single model, or a fallback chain),
 * tries them in turn, and moves on to the next candidate only while nothing
 * has been shown to the user yet.
 *
 * That last rule is the whole point of a fallback chain. Once text or a tool
 * call has been emitted, the answer is already on the screen — switching model
 * mid-answer would produce a broken transcript, so the failure is reported
 * instead.
 */

import { estimateTokens, openAiChunksToDsh, safeUpstreamError, toChatRequest } from './openai.js'

/**
 * Create the router.
 *
 * `logs` records usage; `fetchImpl` exists for the tests.
 */
export function createRouter ({ store, catalog, fetchImpl = globalThis.fetch, logs } = {}) {
  /**
   * Try one candidate and return the harness chunk stream.
   *
   * The returned object carries `chunks` (async iterable), `attempt` (what was
   * actually called) and `failure` (why it failed, if it did).
   */
  async function attempt (options, target) {
    const settings = store.get()
    const timeoutMs = settings.requestTimeoutMs
    const body = toChatRequest(options, { model: target.model ?? target.model?.id ?? '' })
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
        error.attempted = { url, model: target.model?.id ?? '' }
        throw error
      }
      // Some gateways answer a streamed request with a single JSON object.
      const contentType = response.headers?.get?.('content-type') ?? ''
      if (!contentType.includes('text/event-stream')) {
        const text = await response.text()
        let payload
        try {
          payload = JSON.parse(text)
        } catch {
          throw new Error('上游返回的内容既不是事件流也不是合法 JSON。')
        }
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
        return { chunks: chunks, attempted: { url, model: target.model?.id ?? '' }, startedAt }
      }
      return { chunks: openAiChunksToDsh(response.body, { model: target.model?.id ?? '' }), attempted: { url, model: target.model?.id ?? '' }, startedAt }
    } catch (error) {
      if (error?.code === undefined) {
        const aborted = error?.name === 'AbortError' || controller.signal.aborted === true
        const wrapped = new Error(aborted ? '请求超时或被取消。' : `无法连接上游：${error?.message ?? error}`)
        wrapped.code = aborted ? 'TIMEOUT' : 'TRANSPORT_ERROR'
        wrapped.attempted = { url, model: target.model?.id ?? '' }
        throw wrapped
      }
      throw error
    } finally {
      clearTimeout(timer)
      options?.signal?.removeEventListener?.('abort', onAbort)
    }
  }

  /**
   * Run one harness call, walking the candidate list until one works.
   *
   * The stream is returned as a generator so the caller consumes chunks as
   * they arrive.
   */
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
        // The stream broke. If nothing was shown yet, try the next candidate.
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
