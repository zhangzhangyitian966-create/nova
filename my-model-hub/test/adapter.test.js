import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/store.js'
import { createCatalog } from '../src/catalog.js'
import { createAdapter } from '../src/adapter.js'

test('DSH adapter advertises fully qualified model ids and resolves exact metadata', async () => {
  const store = createStore({ dataDir: `/tmp/mmh-adapter-${Date.now()}-${Math.random()}` })
  await store.update({ providers: [{ id: 'work', name: 'Work', baseUrl: 'https://work.example/v1', models: [{ id: 'm1', name: 'Model One' }] }] })
  const catalog = createCatalog(store, { fetchImpl: async () => new Response(JSON.stringify({ data: [] })) })
  const adapter = createAdapter({ catalog, router: { stream: async function* () {} }, logger: { warn() {} } })
  const models = await adapter.listModels('my-model-hub')
  assert.deepEqual(models.map(m => m.id), ['work/m1'])
  assert.equal(models[0].provider, 'my-model-hub')
  assert.equal(models[0].name, 'Work · Model One')
  const resolved = await adapter.resolveModel('my-model-hub', 'work/m1')
  assert.equal(resolved.id, 'work/m1')
  assert.equal(resolved.name, 'Work · Model One')
  assert.equal(resolved.context, undefined)
  assert.equal(resolved.defaultMaxTokens, 16384)
  assert.equal('maxOutputTokens' in (resolved.context || {}), false)
})

test('DSH adapter stream delegates options unchanged to router', async () => {
  let received
  const adapter = createAdapter({ catalog: { listModels: async () => [], resolveCandidates() {} }, router: { stream: async function* (options) { received = options; yield { type: 'finish', reason: { kind: 'stop' } } } }, logger: { warn() {} } })
  const input = { provider: 'my-model-hub', model: 'kilo/a', messages: [] }
  const chunks = []
  for await (const chunk of adapter.stream(input)) chunks.push(chunk)
  assert.equal(received, input)
  assert.equal(chunks[0].type, 'finish')
})

test('invalid model resolution returns a safe error instead of an empty picker crash', async () => {
  const adapter = createAdapter({ catalog: { listModels: async () => [], resolveCandidates: () => { throw new Error('未配置渠道') } }, router: { stream() {} }, logger: { warn() {} } })
  await assert.rejects(adapter.resolveModel('my-model-hub', 'bad/model'), /未配置渠道/)
})

test('provider display name is Chinese and stable', () => {
  const adapter = createAdapter({ catalog: {}, router: {}, logger: {} })
  assert.deepEqual(adapter.providerInfo('my-model-hub'), { id: 'my-model-hub', name: '我的模型中心' })
})

test('adapter supplies all methods checked by DSH 0.2 registration and request paths', () => {
  const adapter = createAdapter({ catalog: { listModels: async () => [] }, router: {}, logger: {} })
  assert.equal(adapter.providerRetryPolicy('my-model-hub'), undefined)
  assert.equal(adapter.imageRequestPricing('my-model-hub', 'm'), undefined)
  assert.equal(typeof adapter.imageRequestTarget('my-model-hub', 'm', { width: 10, height: 20, bytes: 100 }), 'object')
  assert.equal(typeof adapter.prepareCall, 'function')
})
