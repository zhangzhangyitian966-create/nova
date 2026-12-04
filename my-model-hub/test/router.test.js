import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/store.js'
import { createCatalog } from '../src/catalog.js'
import { createRouter } from '../src/router.js'

function sse(rows) {
  return new Response(rows.map(row => `data: ${JSON.stringify(row)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

const okRow = { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } }
const userRequest = { model: 'kilo/auto', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 100 }

function setup(fetchImpl) {
  const dir = `/tmp/mmh-router-${Date.now()}-${Math.random()}`
  const store = createStore({ dataDir: dir })
  const catalog = createCatalog(store, { fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'a', isFree: true }, { id: 'b', isFree: true }] })) })
  const logs = createMemoryLog()
  const router = createRouter({ store, catalog, fetchImpl, logs })
  return { store, catalog, router, logs }
}

function createMemoryLog() {
  return { rows: [], record(row) { this.rows.push(row) }, summary() { return {} } }
}

test('router streams a successful response and records token usage', async () => {
  const { router, logs } = setup(async () => sse([okRow]))
  const events = []
  for await (const chunk of router.stream(userRequest)) events.push(chunk)
  assert.equal(events.filter(e => e.type === 'text-delta').map(e => e.text).join(''), 'OK')
  assert.equal(events.at(-1).type, 'finish')
  assert.equal(logs.rows.length, 1)
  assert.equal(logs.rows[0].ok, true)
  assert.equal(logs.rows[0].inputTokens, 8)
  assert.equal(logs.rows[0].outputTokens, 2)
  assert.equal(logs.rows[0].model, 'kilo/auto')
  assert.equal(logs.rows[0].prompt, undefined)
})

test('router falls back before first content and logs each failed target', async () => {
  let call = 0
  const { store, router, logs } = setup(async () => {
    call++
    if (call === 1) return new Response(JSON.stringify({ error: { message: 'This model is not available in your country' } }), { status: 403 })
    return sse([okRow])
  })
  await store.update({ chains: [{ id: 'safe', name: 'safe', models: ['kilo/a', 'kilo/b'] }] })
  const events = []
  for await (const chunk of router.stream({ ...userRequest, model: 'chain/safe' })) events.push(chunk)
  assert.equal(events.filter(e => e.type === 'text-delta').map(e => e.text).join(''), 'OK')
  assert.equal(logs.rows.length, 2)
  assert.equal(logs.rows[0].ok, false)
  assert.equal(logs.rows[0].code, 'REGION_BLOCKED')
  assert.equal(logs.rows[1].ok, true)
  assert.match(logs.rows[1].model, /^kilo\/b$/)
})

test('router does not switch after visible text has started', async () => {
  let call = 0
  const { store, router } = setup(async () => {
    call++
    if (call === 1) return sse([{ choices: [{ delta: { content: 'partial' } }] }])
    return sse([okRow])
  })
  await store.update({ chains: [{ id: 'safe', models: ['kilo/a', 'kilo/b'] }] })
  const events = []
  await assert.rejects(async () => {
    for await (const chunk of router.stream({ ...userRequest, model: 'chain/safe' })) {
      events.push(chunk)
      if (chunk.type === 'text-delta') throw new Error('simulated consumer abort')
    }
  }, /simulated consumer abort/)
  assert.equal(call, 1)
})

test('all candidates failing returns a safe Chinese error listing attempts', async () => {
  const { store, router } = setup(async () => new Response(JSON.stringify({ error: { code: 'rate_limit', message: 'rate limit exceeded' } }), { status: 429 }))
  await store.update({ chains: [{ id: 'safe', models: ['kilo/a', 'kilo/b'] }] })
  const events = []
  for await (const chunk of router.stream({ ...userRequest, model: 'chain/safe' })) events.push(chunk)
  const finish = events.find(e => e.type === 'finish')
  assert.equal(finish.reason.kind, 'error')
  assert.match(finish.reason.failure.message, /备用链.*2/)
  assert.equal(finish.reason.failure.status, 429)
})

test('non-streaming JSON response is accepted even when stream was requested', async () => {
  const { router } = setup(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'complete' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } }), { status: 200, headers: { 'content-type': 'application/json' } }))
  const events = []
  for await (const chunk of router.stream(userRequest)) events.push(chunk)
  assert.equal(events.filter(e => e.type === 'text-delta').map(e => e.text).join(''), 'complete')
})

test('abort signal cancels upstream without trying fallback', async () => {
  let call = 0
  const controller = new AbortController()
  const { store, router } = setup(async (url, init) => {
    call++
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error) }, { once: true })
      controller.abort()
    })
  })
  await store.update({ chains: [{ id: 'safe', models: ['kilo/a', 'kilo/b'] }] })
  const events = []
  for await (const chunk of router.stream({ ...userRequest, model: 'chain/safe', signal: controller.signal })) events.push(chunk)
  assert.equal(call, 1)
  assert.equal(events.at(-1).reason.kind, 'aborted')
})

test('request body includes max tokens and never logs message contents', async () => {
  let body
  const { router, logs } = setup(async (url, init) => { body = JSON.parse(init.body); return sse([okRow]) })
  for await (const _ of router.stream({ ...userRequest, system: 'SECRET SYSTEM', tools: [{ name: 'x', description: 'x', parameters: {} }] })) { /* consume */ }
  assert.equal(body.max_tokens, 100)
  assert.equal(body.stream, true)
  assert.equal(body.tools.length, 1)
  assert.equal(JSON.stringify(logs.rows).includes('SECRET SYSTEM'), false)
})
