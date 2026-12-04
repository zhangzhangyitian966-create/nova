import { createSseParser, openAiChunksToDsh, safeUpstreamError, toChatRequest, estimateTokens } from './openai.js'

function abortError() {
  const error = new Error('请求已取消')
  error.code = 'ABORTED'
  return error
}

function errorFinish(error, aborted = false) {
  const failure = error.failure || { message: error.message || '模型请求失败', code: error.code || 'UPSTREAM_ERROR' }
  return { type: 'finish', reason: { kind: aborted ? 'aborted' : 'error', failure } }
}

function started(chunk) {
  return chunk.type === 'text-delta' || chunk.type === 'tool-call-delta' ||
    (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
}

export function createRouter({ store, catalog, fetchImpl = globalThis.fetch, logs }) {
  async function* attempt(target, options, startedState) {
    const settings = store.get()
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, settings.requestTimeoutMs)
    timer.unref?.()
    const onAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const startedAt = Date.now()
    const firstByteAt = { value: 0 }
    let usage
    let outputChars = 0
    let emitted = false
    let response
    try {
      const body = toChatRequest({ ...options, model: target.model, maxTokens: options.maxTokens || settings.defaultMaxTokens })
      response = await fetchImpl(`${target.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'http-referer': 'https://kilo.ai/',
          'x-title': 'My Model Hub',
          ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) {
        const payload = await response.json().catch(async () => ({ error: { message: await response.text().catch(() => '') } }))
        throw safeUpstreamError(response.status, payload, target.baseUrl, target.apiKey)
      }
      if (!response.body) throw new Error('上游没有返回响应流')
      const converter = openAiChunksToDsh()
      const contentType = response.headers.get('content-type') || ''
      const parser = createSseParser()
      const decoder = new TextDecoder()
      let jsonBuffer = ''
      let done = false

      async function emitPayload(payload) {
        if (payload === '[DONE]') { done = true; return [] }
        const chunks = converter.push(payload)
        for (const chunk of chunks) {
          if (chunk.type === 'usage') usage = chunk.usage
          if (chunk.type === 'text-delta') outputChars += chunk.text.length
          if (started(chunk)) {
            emitted = true
            startedState.value = true
            if (!firstByteAt.value) firstByteAt.value = Date.now()
          }
        }
        return chunks
      }

      if (contentType.includes('application/json')) {
        jsonBuffer = await response.text()
        let payload
        try { payload = JSON.parse(jsonBuffer) } catch { throw new Error('上游返回了无法解析的 JSON') }
        if (payload.error) throw safeUpstreamError(response.status, payload, target.baseUrl, target.apiKey)
        for (const chunk of await emitPayload(payload)) yield chunk
      } else {
        const reader = response.body.getReader()
        while (!done) {
          const { value, done: readerDone } = await reader.read()
          if (value) {
            if (!firstByteAt.value) firstByteAt.value = Date.now()
            const text = decoder.decode(value, { stream: true })
            // Some gateways label an SSE body as JSON; detect by body shape lazily.
            if (!contentType.includes('text/event-stream') && text.trimStart().startsWith('{') && !text.includes('data:')) {
              jsonBuffer += text
              continue
            }
            for (const payload of parser.push(text)) {
              for (const chunk of await emitPayload(payload)) yield chunk
            }
          }
          if (readerDone) break
        }
        if (jsonBuffer) {
          let payload
          try { payload = JSON.parse(jsonBuffer + decoder.decode()) } catch { throw new Error('上游响应既不是有效 SSE，也不是有效 JSON') }
          for (const chunk of await emitPayload(payload)) yield chunk
        }
        for (const payload of parser.push(decoder.decode())) {
          for (const chunk of await emitPayload(payload)) yield chunk
        }
      }
      for (const chunk of converter.end()) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
          const error = new Error(chunk.reason.failure.message)
          error.code = chunk.reason.failure.code
          error.failure = chunk.reason.failure
          throw error
        }
        yield chunk
      }
      logs.record({
        at: new Date().toISOString(), model: target.ref, ok: true,
        durationMs: Date.now() - startedAt, firstTokenMs: firstByteAt.value ? firstByteAt.value - startedAt : undefined,
        inputTokens: usage?.inputTokens ?? estimateTokens((options.messages || []).map(m => m.content?.map?.(b => b.text || '').join(' ') || '').join('\n')),
        outputTokens: usage?.outputTokens ?? Math.ceil(outputChars / 4),
        cacheReadTokens: usage?.cacheReadTokens,
      })
    } catch (error) {
      const aborted = options.signal?.aborted || error.name === 'AbortError'
      const finalError = aborted ? abortError() : timedOut ? Object.assign(new Error('模型响应超时，可尝试备用模型'), { code: 'TIMEOUT' }) : error
      logs.record({
        at: new Date().toISOString(), model: target.ref, ok: false,
        durationMs: Date.now() - startedAt, code: finalError.code || 'UPSTREAM_ERROR',
        message: String(finalError.message || '请求失败').slice(0, 500),
      })
      throw finalError
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      controller.signal.addEventListener('abort', () => {}, { once: true })
      if (options.signal?.aborted) controller.abort()
    }
  }

  return {
    async *stream(options) {
      const candidates = catalog.resolveCandidates(options.model)
      const startedState = { value: false }
      const failures = []
      for (let index = 0; index < candidates.length; index++) {
        const target = candidates[index]
        try {
          yield* attempt(target, options, startedState)
          return
        } catch (error) {
          if (options.signal?.aborted || error.code === 'ABORTED') {
            yield errorFinish(error, true)
            return
          }
          if (startedState.value || index === candidates.length - 1) {
            if (candidates.length > 1 && index === candidates.length - 1 && !startedState.value) {
              const last = error.failure || { message: error.message, code: error.code || 'UPSTREAM_ERROR' }
              yield errorFinish({ ...error, failure: { ...last, message: `备用链已尝试全部 ${candidates.length} 个模型。最后错误：${last.message}` } })
            } else {
              yield errorFinish(error)
            }
            return
          }
          failures.push({ model: target.ref, message: error.message, code: error.code })
        }
      }
      yield errorFinish(new Error('没有可用的模型候选'))
    },
  }
}
