import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/store.js'
import { createCatalog } from '../src/catalog.js'

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('catalog combines live free models, explicit own models and named chains', async () => {
  const requests = []
  const store = createStore({ dataDir: '/tmp/mmh-catalog-test-' + process.pid + '-' + Math.random() })
  await store.update({ providers: [{ id: 'work', name: '工作', baseUrl: 'https://work.example/v1', apiKey: 'secret', models: [{ id: 'deepseek-chat', name: 'DeepSeek' }] }], chains: [{ id: 'safe', name: '安全链', models: ['kilo/auto', 'work/deepseek-chat'] }] })
  const catalog = createCatalog(store, { fetchImpl: async (url, init) => { requests.push({ url, init }); return response({ data: [{ id: 'auto', name: 'Auto', isFree: true }] }) } })
  await catalog.refreshKilo()
  const models = await catalog.listModels()
  assert.deepEqual(models.map(m => m.id), ['kilo/auto', 'work/deepseek-chat', 'chain/safe'])
  assert.equal(models[0].name, '免费 · Auto')
  assert.equal(models[1].name, '工作 · DeepSeek')
  assert.equal(models[2].name, '备用链 · 安全链')
  assert.equal(requests[0].init.headers.authorization, undefined)
})

test('catalog refresh failure preserves stale free rows and exposes a warning', async () => {
  const store = createStore({ dataDir: '/tmp/mmh-catalog-fail-' + process.pid + '-' + Math.random() })
  let calls = 0
  const catalog = createCatalog(store, { fetchImpl: async () => {
    calls++
    if (calls === 1) return response({ data: [{ id: 'old', isFree: true }] })
    return response({ error: { message: 'down' } }, 503)
  } })
  await catalog.refreshKilo()
  await assert.rejects(catalog.refreshKilo({ force: true }), /暂时异常/)
  const models = await catalog.listModels()
  assert.equal(models[0].id, 'kilo/old')
  assert.match(catalog.status().warning, /刷新失败/)
})

test('disabled free lane disappears while own providers remain', async () => {
  const store = createStore({ dataDir: '/tmp/mmh-catalog-off-' + process.pid + '-' + Math.random() })
  await store.update({ kiloEnabled: false, providers: [{ id: 'own', baseUrl: 'http://127.0.0.1:11434/v1', models: [{ id: 'llama' }] }] })
  let called = false
  const catalog = createCatalog(store, { fetchImpl: async () => { called = true; return response({ data: [] }) } })
  const models = await catalog.listModels()
  assert.equal(called, false)
  assert.deepEqual(models.map(m => m.id), ['own/llama'])
})

test('resolving a chain returns ordered targets and rejects unknown references', async () => {
  const store = createStore({ dataDir: '/tmp/mmh-resolve-' + process.pid + '-' + Math.random() })
  await store.update({ providers: [{ id: 'work', baseUrl: 'https://work.example/v1', apiKey: 'secret', models: [{ id: 'm1' }] }], chains: [{ id: 'safe', models: ['kilo/a', 'work/m1'] }] })
  const catalog = createCatalog(store, { fetchImpl: async () => response({ data: [] }) })
  const targets = catalog.resolveCandidates('chain/safe')
  assert.deepEqual(targets.map(t => t.ref), ['kilo/a', 'work/m1'])
  assert.equal(targets[1].apiKey, 'secret')
  assert.equal(targets[1].baseUrl, 'https://work.example/v1')
  assert.throws(() => catalog.resolveCandidates('missing/model'), /未配置/)
  assert.throws(() => catalog.resolveCandidates('work/unknown'), /不在/)
})

test('provider connection test uses model listing and never spends a generation', async () => {
  const store = createStore({ dataDir: '/tmp/mmh-test-provider-' + process.pid + '-' + Math.random() })
  await store.update({ providers: [{ id: 'work', baseUrl: 'https://work.example/v1', apiKey: 'secret', models: [] }] })
  let request
  const catalog = createCatalog(store, { fetchImpl: async (url, init) => { request = { url, init }; return response({ data: [{ id: 'discovered' }] }) } })
  const result = await catalog.testProvider('work')
  assert.equal(result.ok, true)
  assert.deepEqual(result.models, ['discovered'])
  assert.equal(request.url, 'https://work.example/v1/models')
  assert.equal(request.init.headers.authorization, 'Bearer secret')
  assert.equal(request.init.method, 'GET')
})
