import http from 'node:http'
import { randomUUID } from 'node:crypto'

const MAX_BODY = 8 * 1024 * 1024

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    let rejected = false
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY && !rejected) {
        rejected = true
        reject(Object.assign(new Error('请求体超过 8 MiB 限制'), { status: 413 }))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (rejected) return
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { reject(Object.assign(new Error('请求体必须是 JSON'), { status: 400 })) }
    })
    req.on('error', reject)
  })
}

function toDshMessages(messages) {
  const callNames = new Map()
  return (messages || []).map((message, index) => {
    const content = typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : Array.isArray(message.content)
        ? message.content.filter(block => block.type === 'text').map(block => ({ type: 'text', text: block.text || '' }))
        : []
    if (message.role === 'tool') {
      return { role: 'tool', toolCallId: message.tool_call_id, content, source: { kind: 'tool', callId: message.tool_call_id } }
    }
    if (message.role === 'assistant') {
      const blocks = [...content]
      if (typeof message.reasoning_content === 'string' && message.reasoning_content) blocks.unshift({ type: 'reasoning', text: message.reasoning_content })
      for (const call of message.tool_calls || []) {
        callNames.set(call.id, call.function?.name)
        blocks.push({ type: 'tool-call', id: call.id, name: call.function?.name || callNames.get(call.id) || 'tool', arguments: call.function?.arguments || '{}' })
      }
      return { role: 'assistant', content: blocks, source: { kind: 'model', provider: 'gateway', model: message.model || 'gateway' } }
    }
    return { role: message.role === 'system' || message.role === 'developer' ? 'system' : 'user', content, source: { kind: 'user' }, id: `gateway_${index}` }
  })
}

function finishReason(kind) {
  if (kind === 'tool-calls') return 'tool_calls'
  if (kind === 'max-tokens') return 'length'
  if (kind === 'error' || kind === 'aborted') return 'stop'
  return 'stop'
}

export function createGateway({ store, catalog, router, logger }) {
  let server
  let actualPort = 0

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (!url.pathname.startsWith('/v1/')) return sendJson(res, 404, { error: { message: 'Only /v1 model routes are exposed', type: 'not_found' } })
    if (!store.authorizeGateway(req.headers.authorization)) {
      res.setHeader('www-authenticate', 'Bearer')
      return sendJson(res, 401, { error: { message: '本机 API 密钥无效，请在“我的模型中心 → 本机 API”复制正确密钥', type: 'invalid_api_key' } })
    }
    try {
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        const models = await catalog.listModels()
        return sendJson(res, 200, { object: 'list', data: models.map(model => ({ id: model.id || model.ref, object: 'model', created: 0, owned_by: model.provider || 'my-model-hub' })) })
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const body = await readBody(req)
        if (typeof body.model !== 'string' || !body.model) return sendJson(res, 400, { error: { message: '缺少 model', type: 'invalid_request_error' } })
        const messages = toDshMessages(body.messages)
        const options = {
          provider: 'my-model-hub', model: body.model, messages,
          ...(typeof body.max_tokens === 'number' ? { maxTokens: body.max_tokens } : {}),
          ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
          ...(Array.isArray(body.stop) ? { stop: body.stop } : {}),
          ...(Array.isArray(body.tools) ? { tools: body.tools.map(tool => tool.function).filter(Boolean) } : {}),
          signal: req.signal,
        }
        const id = `chatcmpl-${randomUUID()}`
        const created = Math.floor(Date.now() / 1000)
        let text = ''
        let reasoning = ''
        const toolCalls = []
        let usage = { inputTokens: 0, outputTokens: 0 }
        let finalFinish = 'stop'
        let streamWanted = body.stream !== false
        if (streamWanted) {
          res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' })
        }
        const writeChunk = delta => {
          if (!streamWanted) return
          const payload = { id, object: 'chat.completion.chunk', created, model: body.model, choices: [{ index: 0, delta, finish_reason: null }] }
          res.write(`data: ${JSON.stringify(payload)}\n\n`)
        }
        for await (const chunk of router.stream(options)) {
          if (chunk.type === 'text-delta') { text += chunk.text; writeChunk({ content: chunk.text }) }
          else if (chunk.type === 'reasoning-delta') { reasoning += chunk.text; writeChunk({ reasoning_content: chunk.text }) }
          else if (chunk.type === 'tool-call-delta') {
            let call = toolCalls.find(item => item.index === chunk.index)
            if (!call) {
              call = { index: chunk.index, id: chunk.id || `call_${chunk.index}`, name: chunk.name || '', args: '' }
              toolCalls.push(call)
            }
            if (chunk.name) call.name += chunk.name
            call.args += chunk.argumentsDelta || ''
            writeChunk({ tool_calls: [{ index: call.index, id: call.id, type: 'function', function: { name: chunk.name, arguments: chunk.argumentsDelta || '' } }] })
          } else if (chunk.type === 'usage') usage = chunk.usage
          else if (chunk.type === 'finish') {
            finalFinish = finishReason(chunk.reason.kind)
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
              const failure = chunk.reason.failure
              if (streamWanted && !res.headersSent) {
                sendJson(res, failure.status || 502, { error: { message: failure.message, code: failure.code } })
              } else if (streamWanted) {
                res.write(`data: ${JSON.stringify({ error: { message: failure.message, code: failure.code } })}\n\n`)
                res.end()
              } else if (!res.headersSent) {
                sendJson(res, failure.status || 502, { error: { message: failure.message, code: failure.code } })
              }
              return
            }
          }
        }
        if (streamWanted) {
          res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finalFinish }], usage: { prompt_tokens: usage.inputTokens + (usage.cacheReadTokens || 0), completion_tokens: usage.outputTokens, total_tokens: usage.totalTokens || usage.inputTokens + usage.outputTokens } })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
        } else {
          const message = { role: 'assistant', content: text || null }
          if (reasoning) message.reasoning_content = reasoning
          if (toolCalls.length) message.tool_calls = toolCalls.sort((a, b) => a.index - b.index).map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.args } }))
          sendJson(res, 200, {
            id, object: 'chat.completion', created, model: body.model,
            choices: [{ index: 0, message, finish_reason: finalFinish }],
            usage: { prompt_tokens: usage.inputTokens + (usage.cacheReadTokens || 0), completion_tokens: usage.outputTokens, total_tokens: usage.totalTokens || usage.inputTokens + usage.outputTokens },
          })
        }
      } else {
        sendJson(res, 405, { error: { message: 'Method not allowed' } })
      }
    } catch (error) {
      if (!res.headersSent) sendJson(res, error.status || 500, { error: { message: error.message, type: 'request_error' } })
      else res.destroy()
    }
  }

  return {
    async start(port = store.get().gatewayPort) {
      if (server) return server
      server = http.createServer((req, res) => { handle(req, res).catch(error => { logger?.warn?.(`gateway: ${error.message}`); if (!res.headersSent) sendJson(res, 500, { error: { message: '本机网关内部错误' } }); else res.destroy() }) })
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, store.get().gatewayHost, resolve)
      })
      actualPort = server.address().port
      return server
    },
    async stop() {
      if (!server) return
      const current = server
      server = undefined
      await new Promise(resolve => current.close(() => resolve()))
      current.closeAllConnections?.()
    },
    address: () => server ? `http://${store.get().gatewayHost}:${actualPort}/v1` : '',
    running: () => Boolean(server),
  }
}
