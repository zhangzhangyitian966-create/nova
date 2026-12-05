import assert from 'node:assert/strict'
import test from 'node:test'

import { createCatalog, parseModelRef } from '../src/catalog.js'
import { createStore, normalizeSettings } from '../src/store.js'

function storeWith (settings) {
  const store = createStore({ dataDir: '/tmp/mmh-catalog-test' })
  const normalized = normalizeSettings(settings)
  store.get = () => normalized
  return { store }
}

const emptyResponse = async () => ({ ok: true, status: 200, async text () { return '{}' } })

test('模型引用按第一个斜杠拆分', () => {
  assert.deepEqual(parseModelRef('kilo/deepseek-v4'), { prefix: 'kilo', rest: 'deepseek-v4' })
  assert.equal(parseModelRef('noslash'), undefined)
  assert.equal(parseModelRef('/leading'), undefined)
  assert.equal(parseModelRef('trailing/'), undefined)
})

test('免费清单转成全限定 id', async () => {
  const { store } = storeWith({})
  const catalog = createCatalog(store, { fetchImpl: async () => ({
    ok: true, status: 200,
    async text () { return JSON.stringify({ data: [{ id: 'free-a', name: 'Free A', isFree: true }, { id: 'paid' }] }) },
  }) })
  await catalog.refreshKilo({ force: true })
  const models = catalog.listModels()
  assert.equal(models.length, 1)
  assert.equal(models[0].id, 'kilo/free-a')
  assert.match(models[0].name, /^免费 · /)
})

test('清单失败时保留旧列表并提示', async () => {
  const { store } = storeWith({})
  let fail = false
  const catalog = createCatalog(store, { fetchImpl: async () => {
    if (fail) throw new Error('断网')
    return { ok: true, status: 200, async text () { return JSON.stringify({ data: [{ id: 'free-a', isFree: true }] }) } }
  } })
  await catalog.refreshKilo({ force: true })
  fail = true
  const result = await catalog.refreshKilo({ force: true })
  assert.equal(result.models.length, 1)
  assert.match(result.warning, /无法更新/)
})

test('自有渠道与备用链进入同一列表', () => {
  const { store } = storeWith({
    providers: [
      { id: 'mine', name: '我的渠道', baseUrl: 'https://a.example/v1', models: [{ id: 'gpt-4o', name: 'gpt-4o' }] },
      { id: 'other', name: '别的', baseUrl: 'https://b.example/v1', models: [{ id: 'qwen', name: 'qwen' }] },
    ],
    chains: [{ id: 'backup', name: '兜底', models: ['mine/gpt-4o', 'other/qwen'] }],
  })
  const catalog = createCatalog(store, { fetchImpl: emptyResponse })
  const ids = catalog.listModels().map(m => m.id)
  assert.ok(ids.includes('mine/gpt-4o'))
  assert.ok(ids.includes('chain/backup'))
})

test('备用链按顺序展开', () => {
  const { store } = storeWith({
    providers: [
      { id: 'mine', name: 'A', baseUrl: 'https://a.example/v1', models: [{ id: 'm1', name: 'm1' }] },
      { id: 'other', name: 'B', baseUrl: 'https://b.example/v1', models: [{ id: 'm2', name: 'm2' }] },
    ],
    chains: [{ id: 'backup', name: '兜底', models: ['other/m2', 'mine/m1'] }],
  })
  const catalog = createCatalog(store, { fetchImpl: emptyResponse })
  const candidates = catalog.resolveCandidates('chain/backup')
  assert.equal(candidates[0].model.id, 'm2')
  assert.equal(candidates[1].model.id, 'm1')
})

test('未知模型解析为空', () => {
  const { store } = storeWith({})
  const catalog = createCatalog(store, { fetchImpl: emptyResponse })
  assert.deepEqual(catalog.resolveCandidates('nope/none'), [])
})

test('渠道测试携带密钥请求 /models', async () => {
  const { store } = storeWith({ providers: [{ id: 'mine', name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'secret', models: [] }] })
  let seen
  const catalog = createCatalog(store, { fetchImpl: async (url, init) => {
    seen = { url, headers: init?.headers }
    return { ok: true, status: 200, async text () { return JSON.stringify({ data: [{ id: 'm1' }] }) } }
  } })
  const result = await catalog.testProvider('mine')
  assert.equal(result.ok, true)
  assert.equal(result.modelCount, 1)
  assert.equal(seen.url, 'https://a.example/v1/models')
  assert.equal(seen.headers.authorization, 'Bearer secret')
})

test('渠道测试失败给出错误码', async () => {
  const { store } = storeWith({ providers: [{ id: 'mine', name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'bad', models: [] }] })
  const catalog = createCatalog(store, { fetchImpl: async () => ({ ok: false, status: 401, async text () { return '{}' } }) })
  const result = await catalog.testProvider('mine')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'AUTH_FAILED')
})
