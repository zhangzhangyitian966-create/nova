import assert from 'node:assert/strict'
import test from 'node:test'

import { createApi, createApiHandler } from '../src/http.js'
import { createStore, normalizeSettings } from '../src/store.js'

function setup (settings = {}) {
  const normalized = normalizeSettings(settings)
  const store = createStore({ dataDir: '/tmp/mmh-http-test' })
  store.get = () => normalized
  const catalog = {
    listModels () {
      return [{ id: 'kilo/free-a', name: '免费 · A', description: '', contextWindow: 0, maxTokens: 0, inputModalities: ['text'] }]
    },
    freeStatus () {
      return { fetchedAt: 1, warning: '', count: 1 }
    },
    async refreshKilo () {
      return { models: [], cached: false, warning: '' }
    },
    async testProvider (id) {
      return id === 'mine' ? { ok: true, message: '连接正常', code: 'OK' } : { ok: false, message: '失败', code: 'AUTH_FAILED' }
    },
  }
  const logs = { async summary () { return { totalRequests: 1, successRate: 1, recent: [] } }, async clear () {} }
  const api = createApi({ store, catalog, logs, version: '0.1.0' })
  return { api, store }
}

test('健康检查是公开的', async () => {
  const { api } = setup()
  const result = await api.handle({ method: 'GET', path: '/health' })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
})

test('汇总接口返回模型与脱敏后的设置', async () => {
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

test('渠道测试接口报告成功与失败', async () => {
  const { api } = setup()
  const good = await api.handle({ method: 'POST', path: '/providers/mine/test' })
  assert.equal(good.status, 200)
  assert.equal(good.body.ok, true)
  const bad = await api.handle({ method: 'POST', path: '/providers/other/test' })
  assert.equal(bad.status, 502)
  assert.equal(bad.body.ok, false)
})

test('清空日志与更换密钥都需要显式确认', async () => {
  const { api } = setup()
  const clear = await api.handle({ method: 'POST', path: '/logs/clear', body: {} })
  assert.equal(clear.status, 400)
  assert.equal(clear.body.code, 'CONFIRM_REQUIRED')
  const rotate = await api.handle({ method: 'POST', path: '/gateway/rotate-key', body: {} })
  assert.equal(rotate.status, 400)
})

test('未知接口返回 404', async () => {
  const { api } = setup()
  const result = await api.handle({ method: 'GET', path: '/nope' })
  assert.equal(result.status, 404)
  assert.equal(result.body.code, 'NOT_FOUND')
})

test('挂载前缀会被剥离后再路由', async () => {
  const { api } = setup()
  const handler = createApiHandler(api, '/api/my-model-hub')
  const req = { method: 'GET', url: '/api/my-model-hub/health', headers: {} }
  let status = 0
  let payload = ''
  const res = {
    writeHead (code) { status = code },
    end (body) { payload = body },
  }
  await handler(req, res)
  assert.equal(status, 200)
  assert.equal(JSON.parse(payload).ok, true)
})
