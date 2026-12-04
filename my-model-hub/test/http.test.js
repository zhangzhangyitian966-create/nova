import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/store.js'
import { createCatalog } from '../src/catalog.js'
import { createUsageLogs } from '../src/logs.js'
import { createApiHandler } from '../src/http.js'

function setup() {
  const store = createStore({ dataDir: `/tmp/mmh-http-${Date.now()}-${Math.random()}` })
  const logs = createUsageLogs({ dataDir: store.dataDir })
  const catalog = createCatalog(store, { fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'free-a', isFree: true }] })) })
  const handler = createApiHandler({ store, catalog, logs, version: 'test' })
  return { store, logs, catalog, handler }
}

async function call(handler, path, { method = 'GET', body, token, origin } = {}) {
  const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(origin ? { origin } : {}) }
  const request = new Request(`http://127.0.0.1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const response = await handler(request, new URL(request.url))
  return { status: response.status, data: await response.json().catch(() => null), headers: response.headers }
}

test('health is public and never reveals settings', async () => {
  const { handler } = setup()
  const result = await call(handler, '/api/my-model-hub/health')
  assert.equal(result.status, 200)
  assert.equal(result.data.ok, true)
  assert.equal(result.data.version, 'test')
  assert.equal(result.data.gatewayKey, undefined)
})

test('summary and settings contain no plaintext key or message content', async () => {
  const { handler, store } = setup()
  await store.update({ providers: [{ id: 'work', baseUrl: 'https://example.com/v1', apiKey: 'super-secret', models: [{ id: 'm' }] }] })
  const result = await call(handler, '/api/my-model-hub/summary')
  assert.equal(result.status, 200)
  assert.equal(result.data.models.length, 2)
  assert.equal(JSON.stringify(result.data).includes('super-secret'), false)
  assert.equal(result.data.settings.providers[0].hasKey, true)
})

test('POST settings validates and preserves a key when omitted', async () => {
  const { handler } = setup()
  const created = await call(handler, '/api/my-model-hub/settings', { method: 'POST', body: { providers: [{ id: 'work', baseUrl: 'https://example.com/v1', apiKey: 'abcdefgh1234', models: [{ id: 'm1' }] }] } })
  assert.equal(created.status, 200)
  assert.equal(created.data.providers[0].keyHint, '1234')
  const updated = await call(handler, '/api/my-model-hub/settings', { method: 'POST', body: { providers: [{ id: 'work', name: 'Renamed', baseUrl: 'https://example.com/v1', models: [{ id: 'm1' }] }] } })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.providers[0].name, 'Renamed')
  assert.equal(updated.data.providers[0].hasKey, true)
})

test('invalid settings return 400 without replacing old configuration', async () => {
  const { handler, store } = setup()
  const before = store.get().kiloEnabled
  const result = await call(handler, '/api/my-model-hub/settings', { method: 'POST', body: { gatewayHost: '0.0.0.0' } })
  assert.equal(result.status, 400)
  assert.match(result.data.error, /127/)
  assert.equal(store.get().kiloEnabled, before)
})

test('provider test and model refresh return actionable data', async () => {
  const { handler, store } = setup()
  await store.update({ providers: [{ id: 'work', baseUrl: 'https://example.com/v1', apiKey: 'x', models: [] }] })
  const testResult = await call(handler, '/api/my-model-hub/providers/work/test', { method: 'POST' })
  assert.equal(testResult.status, 200)
  assert.equal(testResult.data.ok, true)
  const refresh = await call(handler, '/api/my-model-hub/refresh', { method: 'POST' })
  assert.equal(refresh.status, 200)
  assert.equal(refresh.data.ok, true)
})

test('log clear and gateway key rotation are explicit POST actions', async () => {
  const { handler, store, logs } = setup()
  logs.record({ at: new Date().toISOString(), model: 'kilo/a', ok: true })
  const cleared = await call(handler, '/api/my-model-hub/logs/clear', { method: 'POST', body: { confirm: true } })
  assert.equal(cleared.status, 200)
  assert.equal(logs.recent().length, 0)
  const oldKey = store.ensureGatewayKey()
  const rotated = await call(handler, '/api/my-model-hub/gateway/rotate-key', { method: 'POST', body: { confirm: true } })
  assert.equal(rotated.status, 200)
  assert.match(rotated.data.gatewayKey, /^mmh_/)
  assert.notEqual(rotated.data.gatewayKey, oldKey)
  assert.equal(store.authorizeGateway(`Bearer ${rotated.data.gatewayKey}`), true)
})

test('unknown API route and unsupported method return structured errors', async () => {
  const { handler } = setup()
  assert.equal((await call(handler, '/api/my-model-hub/nope')).status, 404)
  assert.equal((await call(handler, '/api/my-model-hub/settings', { method: 'DELETE' })).status, 405)
})
