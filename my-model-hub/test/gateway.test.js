import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/store.js'
import { createCatalog } from '../src/catalog.js'
import { createUsageLogs } from '../src/logs.js'
import { createGateway } from '../src/gateway.js'

function setup(fetchImpl) {
  const store = createStore({ dataDir: `/tmp/mmh-gateway-${Date.now()}-${Math.random()}` })
  const logs = createUsageLogs({ dataDir: store.dataDir })
  const catalog = createCatalog(store, { fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'free-a', isFree: true }] })) })
  const router = {
    async *stream(options) {
      assert.equal(options.model, 'kilo/free-a')
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'hello' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'hello' } }
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const gateway = createGateway({ store, catalog, router, logger: { warn() {} } })
  return { store, catalog, gateway }
}

async function withServer(gateway, run) {
  const server = await gateway.start(0)
  const port = server.address().port
  try { await run(`http://127.0.0.1:${port}`) } finally { await gateway.stop() }
}

test('gateway rejects missing and wrong bearer keys', async () => {
  const { store, gateway } = setup()
  const key = store.ensureGatewayKey()
  assert.ok(key)
  await withServer(gateway, async base => {
    const denied = await fetch(`${base}/v1/models`)
    assert.equal(denied.status, 401)
    const wrong = await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer wrong' } })
    assert.equal(wrong.status, 401)
  })
})

test('authenticated models endpoint returns OpenAI ids and no management data', async () => {
  const { store, gateway } = setup()
  await withServer(gateway, async base => {
    const response = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${store.ensureGatewayKey()}` } })
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.object, 'list')
    assert.equal(payload.data[0].id, 'kilo/free-a')
    assert.equal(JSON.stringify(payload).includes('apiKey'), false)
  })
})

test('streaming chat completions emits OpenAI SSE chunks and usage', async () => {
  const { store, gateway } = setup()
  await withServer(gateway, async base => {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${store.ensureGatewayKey()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'kilo/free-a', messages: [{ role: 'user', content: 'hi' }], stream: true }),
    })
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.match(text, /data: \{/)
    assert.match(text, /"content":"hello"/)
    assert.match(text, /"prompt_tokens":3/)
    assert.match(text, /data: \[DONE\]/)
  })
})

test('non-streaming chat returns one complete OpenAI response', async () => {
  const { store, gateway } = setup()
  await withServer(gateway, async base => {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${store.ensureGatewayKey()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'kilo/free-a', messages: [{ role: 'user', content: 'hi' }], stream: false }),
    })
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.choices[0].message.content, 'hello')
    assert.equal(payload.choices[0].finish_reason, 'stop')
    assert.equal(payload.usage.total_tokens, 5)
  })
})

test('gateway only permits model routes and caps request body size', async () => {
  const { store, gateway } = setup()
  await withServer(gateway, async base => {
    const headers = { authorization: `Bearer ${store.ensureGatewayKey()}`, 'content-type': 'application/json' }
    const other = await fetch(`${base}/api/my-model-hub/settings`, { headers })
    assert.equal(other.status, 404)
    const huge = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers, body: JSON.stringify({ model: 'kilo/free-a', messages: [], pad: 'x'.repeat(9 * 1024 * 1024) }) })
    assert.equal(huge.status, 413)
  })
})
