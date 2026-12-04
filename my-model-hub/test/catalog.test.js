import assert from 'node:assert/strict'
import test from 'node:test'

import { createCatalog, parseModelRef } from '../src/catalog.js'
import { createStore, normalizeSettings } from '../src/store.js'

function storeWith (settings) {
  const store = createStore({ dataDir: '/tmp/mmh-catalog-test' })
  const normalized = normalizeSettings(settings)
  store.get = () => normalized
  return { store, settings: normalized }
}

test('模型引用按第一个斜杠拆分', () => {
  assert.deepEqual(parseModelRef('kilo/deepseek-v4'), { prefix: 'kilo', rest: 'deepseek-v4' })
  assert.deepEqual(parseModelRef('mine/gpt-4o'), { prefix: 'mine', rest: 'gpt-4o' })
  assert.equal(parseModelRef('noslash'), undefined)
  assert.equal(parseModelRef('/leading'), undefined)
  assert.equal(parseModelRef('trailing/'), undefined)
})

test('免费清单被拉取并转成全限定模型 id', async () => {
  const { store } = storeWith({})
  const catalog = createCatalog(store, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async text () {
        return JSON.stringify({ data: [{ id: 'free-a', name: 'Free A', isFree: true }, { id: 'paid', name: 'Paid' }] })
      },
    }),
  })
  await catalog.refreshKilo({ force: true })
  const models = catalog.listModels()
  assert.equal(models.length, 1)
  assert.equal(models[0].id, 'kilo/free-a')
  assert.match(models[0].name, /^免费 · /)
})

test('免费清单拉取失败时保留旧列表并给出提示', async () => {
  const { store } = storeWith({})
  let fail = false
  const catalog = createCatalog(store, {
    fetchImpl: async () => {
      if (fail) throw new Error('网络断了')
      return {
        ok: true,
        status: 200,
        async text () { return JSON.stringify({ data: [{ id: 'free-a', isFree: true }] }) },
      }
    },
  })
  await catalog.refreshKilo({ force: true })
  assert.equal(catalog.listModels().length, 1)
  fail = true
  const result = await catalog.refreshKilo({ force: true })
  assert.equal(result.models.length, 1)
  assert.match(result.warning, /无法更新/)
})

test('自有渠道与备用链进入同一个模型列表', () => {
  const { store } = storeWith({
    providers: [
      { id: 'mine', name: '我的渠道', baseUrl: 'https://a.example/v1', apiKey: 'k', models: [{ id: 'gpt-4o', name: 'gpt-4o' }] },
      { id: 'other', name: '别的渠道', baseUrl: 'https://b.example/v1', models: [{ id: 'qwen', name: 'qwen' }] },
    ],
    chains: [{ id: 'backup', name: '兜底', models: ['mine/gpt-4o', 'other/qwen'] }],
  })
  const catalog = createCatalog(store, { fetchImpl: async () => ({ ok: true, status: 200, async text () { return '{}' } }) })
  const ids = catalog.listModels().map(model => model.id)
  assert.ok(ids.includes('mine/gpt-4o'))
  assert.ok(ids.includes('chain/backup'))
  assert.match(catalog.listModels().find(model => model.id === 'mine/gpt-4o').name, /我的渠道 · gpt-4o/)
})

test('备用链展开为有序候选列表', () => {
  const { store } = storeWith({
    providers: [
      { id: 'mine', name: 'A', baseUrl: 'https://a.example/v1', models: [{ id: 'm1', name: 'm1' }] },
      { id: 'other', name: 'B', baseUrl: 'https://b.example/v1', models: [{ id: 'm2', name: 'm2' }] },
    ],
    chains: [{ id: 'backup', name: '兜底', models: ['other/m2', 'mine/m1'] }],
  })
  const catalog = createCatalog(store, { fetchImpl: async () => ({ ok: true, status: 200, async text () { return '{}' } }) })
  const candidates = catalog.resolveCandidates('chain/backup')
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].model.id, 'm2')
  assert.equal(candidates[1].model.id, 'm1')
})

test('未知模型解析为空', () => {
  const { store } = storeWith({})
  const catalog = createCatalog(store, { fetchImpl: async () => ({ ok: true, status: 200, async text () { return '{}' } }) })
  assert.deepEqual(catalog.resolveCandidates('nope/none'), [])
  assert.equal(catalog.targetFor('nope/none'), undefined)
})

test('渠道连通性测试不带密钥也会请求模型清单', async () => {
  const { store } = storeWith({
    providers: [{ id: 'mine', name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'secret', models: [] }],
  })
  let seen = null
  const catalog = createCatalog(store, {
    fetchImpl: async (url, init) => {
      seen = { url, headers: init?.headers }
      return { ok: true, status: 200, async text () { return JSON.stringify({ data: [{ id: 'm1' }] }) } }
    },
  })
  const result = await catalog.testProvider('mine')
  assert.equal(result.ok, true)
  assert.equal(result.modelCount, 1)
  assert.equal(seen.url, 'https://a.example/v1/models')
  assert.equal(seen.headers.authorization, 'Bearer secret')
})

test('渠道测试失败时给出可读的错误', async () => {
  const { store } = storeWith({
    providers: [{ id: 'mine', name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'bad', models: [] }],
  })
  const catalog = createCatalog(store, {
    fetchImpl: async () => ({ ok: false, status: 401, async text () { return '{}' } }),
  })
  const result = await catalog.testProvider('mine')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'AUTH_FAILED')
})
