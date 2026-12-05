import assert from 'node:assert/strict'
import test from 'node:test'

import { createRouter } from '../src/router.js'
import { createStore, normalizeSettings } from '../src/store.js'

function okUpstream (text = '答案') {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`
  const bytes = new TextEncoder().encode(payload)
  return async () => ({
    ok: true, status: 200,
    headers: { get: () => 'text/event-stream' },
    body: { getReader () { let sent = false; return { async read () { if (sent) return { done: true }; sent = true; return { done: false, value: bytes } } } } },
  })
}

function setup ({ upstream } = {}) {
  const normalized = normalizeSettings({})
  const store = createStore({ dataDir: '/tmp/mmh-router-test' })
  store.get = () => normalized
  const catalog = {
    resolveCandidates (ref) {
      if (ref === 'mine/m1') return [{ kind: 'provider', model: { id: 'm1' }, baseUrl: 'https://a.example/v1', apiKey: 'k' }]
      if (ref === 'chain/b') return [
        { kind: 'provider', model: { id: 'm1' }, baseUrl: 'https://a.example/v1', apiKey: 'k' },
        { kind: 'provider', model: { id: 'm2' }, baseUrl: 'https://b.example/v1', apiKey: 'k' },
      ]
      return []
    },
  }
  const logs = { records: [], record (entry) { this.records.push(entry) } }
  const router = createRouter({ store, catalog, logs, fetchImpl: upstream })
  return { router, logs }
}

test('成功调用记录用量', async () => {
  const { router, logs } = setup({ upstream: okUpstream('你好') })
  const chunks = []
  for await (const chunk of router.stream({ model: 'mine/m1', messages: [] })) chunks.push(chunk)
  assert.equal(chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), '你好')
  assert.equal(logs.records.length, 1)
  assert.equal(logs.records[0].ok, true)
  assert.equal(logs.records[0].inputTokens, 5)
  assert.equal(logs.records[0].outputTokens, 3)
})

test('首选失败自动切换备用', async () => {
  let call = 0
  const upstream = async () => {
    call += 1
    if (call === 1) return { ok: false, status: 500, async text () { return 'boom' } }
    return okUpstream('第二个')()
  }
  const { router } = setup({ upstream })
  const chunks = []
  for await (const chunk of router.stream({ model: 'chain/b', messages: [] })) chunks.push(chunk)
  assert.equal(chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), '第二个')
  assert.equal(call, 2)
})

test('全部失败报最后一条错误', async () => {
  const { router } = setup({ upstream: async () => ({ ok: false, status: 429, async text () { return 'slow' } }) })
  await assert.rejects(async () => {
    for await (const chunk of router.stream({ model: 'chain/b', messages: [] })) void chunk
  }, /备用链已尝试全部 2 个模型/)
})

test('找不到模型时明确提示', async () => {
  const { router } = setup({ upstream: okUpstream() })
  await assert.rejects(async () => {
    for await (const chunk of router.stream({ model: 'missing/model', messages: [] })) void chunk
  }, /找不到模型/)
})

test('非事件流按 JSON 处理', async () => {
  const upstream = async () => ({
    ok: true, status: 200, headers: { get: () => 'application/json' },
    async text () { return JSON.stringify({ choices: [{ message: { content: '一次性答案' } }], usage: { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 } }) },
  })
  const { router } = setup({ upstream })
  const chunks = []
  for await (const chunk of router.stream({ model: 'mine/m1', messages: [] })) chunks.push(chunk)
  assert.equal(chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), '一次性答案')
  assert.equal(chunks.at(-1).type, 'finish')
})

test('日志不保存提示词与密钥', async () => {
  const { router, logs } = setup({ upstream: okUpstream() })
  for await (const chunk of router.stream({ model: 'mine/m1', messages: [{ role: 'user', content: [{ type: 'text', text: '我的秘密问题' }] }] })) void chunk
  const text = JSON.stringify(logs.records)
  assert.equal(text.includes('我的秘密问题'), false)
})
