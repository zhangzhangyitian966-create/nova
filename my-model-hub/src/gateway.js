/**
 * The local OpenAI-compatible gateway.
 *
 * A small HTTP server on the loopback interface that speaks the OpenAI chat
 * API, so other tools on this machine can use the models the plugin manages.
 *
 * The safety rules are not negotiable:
 *
 * - it binds the loopback address only, never a routable interface;
 * - it is off by default;
 * - it requires a generated `mmh_…` key on every request, compared in
 *   constant time;
 * - it accepts only the two endpoints it implements.
 */

import { createServer } from 'node:http'

/** The largest request body the gateway accepts. */
const MAX_BODY_BYTES = 8 * 1024 * 1024

/** Read the request body, refusing anything oversized. */
async function readBody (req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求内容过大。')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Create the gateway.
 *
 * `router` performs the actual model call; `store` holds the settings and the
 * gateway key.
 */
export function createGateway ({ store, router, catalog, logs } = {}) {
  let server = null
  let address = null

  function currentSettings () {
    return store.get()
  }

  /** The model list the gateway advertises. */
  function modelsPayload () {
    const models = []
    for (const model of catalog?.listModels?.() ?? []) {
      models.push({ id: model.id, object: 'model', created: 0, owned_by: 'my-model-hub' })
    }
    return { object: 'list', data: models }
  }

  /** Turn a harness chunk stream into an OpenAI chat completion body. */
  function collectCompletion (chunks) {
    let text = ''
    const toolCalls = new Map()
    let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    let finishReason = 'stop'
    for (const chunk of chunks) {
      if (chunk.type === 'text-delta') {
        text += chunk.text
        continue
      }
      if (chunk.type === 'tool-call-delta') {
        const current = toolCalls.get(chunk.index) ?? { id: chunk.id, name: chunk.name, arguments: '' }
        if (chunk.name) current.name = chunk.name
        if (chunk.id) current.id = chunk.id
        current.arguments += chunk.argumentsDelta
        toolCalls.set(chunk.index, current)
        continue
      }
      if (chunk.type === 'usage') {
        usage = {
          prompt_tokens: chunk.usage.inputTokens ?? 0,
          completion_tokens: chunk.usage.outputTokens ?? 0,
          total_tokens: chunk.usage.totalTokens ?? 0,
        }
        continue
      }
      if (chunk.type === 'finish') {
        finishReason = chunk.reason?.kind === 'tool-calls' ? 'tool_calls' : (chunk.reason?.kind === 'max-tokens' ? 'length' : 'stop')
      }
    }
    const calls = [...toolCalls.values()].map(call => ({
      id: call.id,
      type: 'function',
      function: { name: call.name ?? '', arguments: call.arguments },
    }))
    return { text, calls, usage, finishReason }
  }

  /** Stream the answer as OpenAI SSE chunks. */
  async function streamCompletion (res, model, request) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    const base = { id: `chatcmpl-${Date.now().toString(36)}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model }
    const send = (delta, finishReason = null) => {
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`)
    }
    send({ role: 'assistant', content: '' })
    const chunks = router.stream({
      provider: 'my-model-hub',
      model,
      messages: request.messages ?? [],
      maxTokens: request.max_tokens ?? undefined,
      temperature: request.temperature ?? undefined,
      stop: request.stop ?? undefined,
    })
    const collected = []
    for await (const chunk of chunks) {
      collected.push(chunk)
      if (chunk.type === 'text-delta') send({ content: chunk.text })
      if (chunk.type === 'tool-call-delta') {
        send({ tool_calls: [{ index: chunk.index, id: chunk.id, type: 'function', function: { name: chunk.name, arguments: chunk.argumentsDelta } }] })
      }
    }
    const usage = collected.find(chunk => chunk.type === 'usage')?.usage
    if (usage) {
      res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: usage.inputTokens ?? 0, completion_tokens: usage.outputTokens ?? 0, total_tokens: usage.totalTokens ?? 0 } })}\n\n`)
    }
    const finish = collected.find(chunk => chunk.type === 'finish')
    const reason = finish?.reason?.kind === 'tool-calls' ? 'tool_calls' : (finish?.reason?.kind === 'max-tokens' ? 'length' : 'stop')
    send({}, reason)
    res.write('data: [DONE]\n\n')
    res.end()
  }

  /** Answer one request. */
  async function handle (req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/'

    if (!store.authorizeGateway(req.headers.authorization)) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: '缺少或错误的网关密钥。', type: 'invalid_request_error' } }))
      return
    }

    if (path === '/v1/models') {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: { message: '方法不被允许。', type: 'invalid_request_error' } }))
        return
      }
      const payload = JSON.stringify(modelsPayload())
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) })
      res.end(payload)
      return
    }

    if (path === '/v1/chat/completions') {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: { message: '方法不被允许。', type: 'invalid_request_error' } }))
        return
      }
      let request
      try {
        const text = await readBody(req)
        request = JSON.parse(text === '' ? '{}' : text)
      } catch (error) {
        const status = error?.status ?? 400
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: { message: error?.message ?? '请求内容不是合法的 JSON。', type: 'invalid_request_error' } }))
        return
      }
      const model = typeof request.model === 'string' ? request.model : ''
      if (model === '') {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: { message: '缺少 model 字段。', type: 'invalid_request_error' } }))
        return
      }
      try {
        if (request.stream === true) {
          await streamCompletion(res, model, request)
          return
        }
        const chunks = []
        for await (const chunk of router.stream({
          provider: 'my-model-hub',
          model,
          messages: request.messages ?? [],
          maxTokens: request.max_tokens ?? undefined,
          temperature: request.temperature ?? undefined,
          stop: request.stop ?? undefined,
        })) {
          chunks.push(chunk)
        }
        const result = collectCompletion(chunks)
        const message = { role: 'assistant', content: result.text === '' ? null : result.text }
        if (result.calls.length > 0) message.tool_calls = result.calls
        const payload = JSON.stringify({
          id: `chatcmpl-${Date.now().toString(36)}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, message, finish_reason: result.finishReason }],
          usage: {
            prompt_tokens: result.usage.prompt_tokens,
            completion_tokens: result.usage.completion_tokens,
            total_tokens: result.usage.total_tokens,
          },
        })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) })
        res.end(payload)
      } catch (error) {
        const payload = JSON.stringify({ error: { message: error?.message ?? '模型调用失败。', type: 'upstream_error' } })
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        res.end(payload)
        logs?.record?.({ model, ok: false, durationMs: 0, code: error?.code ?? 'UPSTREAM_ERROR', message: error?.message ?? '' })
      }
      return
    }

    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: { message: '没有这个接口。', type: 'invalid_request_error' } }))
  }

  return {
    /** Start listening. Only the loopback interface is allowed. */
    async start () {
      const settings = currentSettings()
      if (settings.gatewayEnabled !== true) {
        throw new Error('本机 API 没有开启。请先在设置里打开「本机 API」。')
      }
      const host = settings.gatewayHost
      if (host !== '127.0.0.1' && host !== '::1') {
        throw new Error('本机 API 只能监听 127.0.0.1 或 ::1。')
      }
      await store.ensureGatewayKey()
      server = createServer((req, res) => {
        handle(req, res).catch(error => {
          if (res.headersSent) {
            res.destroy()
            return
          }
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: { message: '网关内部错误。', type: 'internal_error' } }))
          void error
        })
      })
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(settings.gatewayPort, host, () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      address = server.address()
      return { host, port: typeof address === 'object' && address !== null ? address.port : settings.gatewayPort }
    },

    /** Stop listening. */
    async stop () {
      if (server === null) return
      const current = server
      server = null
      address = null
      await new Promise(resolve => current.close(() => resolve()))
    },

    /** The address the gateway listens on, or undefined when it is off. */
    address () {
      return address
    },

    /** The public base URL of the gateway. */
    baseUrl () {
      const settings = currentSettings()
      return `http://${settings.gatewayHost}:${settings.gatewayPort}/v1`
    },
  }
}
