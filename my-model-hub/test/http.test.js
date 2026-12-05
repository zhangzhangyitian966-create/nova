import assert from 'node:assert/strict'
import test from 'node:test'

import { createApi, createApiHandler } from '../src/http.js'
import { createStore, normalizeSettings } from '../src/store.js'

function setup (settings = {}) {
  const normalized = normalizeSettings(settings)
  const store = createStore({ dataDir: '/tmp/mmh-http-test' })
  store.get = () => normalized
  const catalog = {
    listModels () { return [{ id: 'kilo/free-a', name: '免费 · A', description: '', contextWindow: 0, maxTokens: 0, inputModalities: ['text'] }] },
    freeStatus () { return { fetchedAt: 1, warning: '', count: 1 } },
    async refreshKilo () { return { models: [], warning: '' } },
    async testProvider (id) { return id === 'mine' ? { ok: true, message: '正常' } : { ok: false, code: 'AUTH_FAILED' } },
  }
  const logs = { async summary () { return { totalRequests: 1, successRate: 1, recent: [] } }, async clear () {} }
  return { api: createApi({ store, catalog, logs, version: '0.1.0' }) }
}

test('健康检查', async () => {
  const { api } = setup()
  const result = await api.handle({ method: 'GET', path: '/health' })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
})

test('汇总含模型与脱敏设置', async () => {
  const { api } = setup({ providers: [{ id: 'mine', baseUrl: 'https://a.example/v1', apiKey: 'sk-secret', models: [] }] })
  const result = await api.handle({ method: 'GET', path: '/summary' })
  assert.equal(result.status, 200)
  assert.equal(result.body.models.length, 1)
  assert.equal(JSON.stringify(result.body).includes('sk-secret'), false)
})

test('设置接口不回显密钥', async () => {
  const { api } = setup({ providers: [{ id: 'mine', baseUrl: 'https://a.example/v1', apiKey: 'sk-secret', models: [] }] })
  const result = await api.handle({ method: 'GET', path: '/settings' })
  assert.equal(JSON.stringify(result.body).includes('sk-secret'), false)
  assert.equal(result.body.settings.providers[0].apiKey.hasKey, true)
})

test('渠道测试返回 200/502', async () => {
  const { api } = setup()
  assert.equal((await api.handle({ method: 'POST', path: '/providers/mine/test' })).status, 200)
  assert.equal((await api.handle({ method: 'POST', path: '/providers/other/test' })).status, 502)
})

test('清空日志与轮换密钥需要确认', async () => {
  const { api } = setup()
  assert.equal((await api.handle({ method: 'POST', path: '/logs/clear', body: {} })).status, 400)
  assert.equal((await api.handle({ method: 'POST', path: '/gateway/rotate-key', body: {} })).status, 400)
})

test('未知接口 404', async () => {
  const { api } = setup()
  assert.equal((await api.handle({ method: 'GET', path: '/nope' })).status, 404)
})

test('挂载前缀会被剥离', async () => {
  const { api } = setup()
  const handler = createApiHandler(api, '/api/my-model-hub')
  let status = 0
  let payload = ''
  await handler({ method: 'GET', url: '/api/my-model-hub/health' }, {
    writeHead (code) { status = code },
    end (body) { payload = body },
  })
  assert.equal(status, 200)
  assert.equal(JSON.parse(payload).ok, true)
})
