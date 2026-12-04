import assert from 'node:assert/strict'
import test from 'node:test'

import { createRouter } from '../src/router.js'
import { createStore, normalizeSettings } from '../src/store.js'

/** A fake upstream that answers with one text chunk. */
function okUpstream (text = '答案', usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }) {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage })}\n\n`
  const bytes = new TextEncoder().encode(payload)
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader () {
        let sent = false
        return { async read () { if (sent) return { done: true }; sent = true; return { done: false, value: bytes } } }
      },
    },
  })
}

function setup ({ settings = {}, upstream } = {}) {
  const normalized = normalizeSettings(settings)
  const store = createStore({ dataDir: '/tmp/mmh-router-test' })
  store.get = () => normalized
  const candidates = []
  const catalog = {
    resolveCandidates (ref) {
      if (ref === 'mine/m1') {
        return [{ kind: 'provider', provider: { id: 'mine' }, model: { id: 'm1', name: 'm1' }, baseUrl: 'https://a.example/v1', apiKey: 'k', displayName: 'mine · m1' }]
      }
      if (ref === 'chain/b') {
        return [
          { kind: 'provider', provider: { id: 'mine' }, model: { id: 'm1', name: 'm1' }, baseUrl: 'https://a.example/v1', apiKey: 'k', displayName: 'mine · m1' },
          { kind: 'provider', provider: { id: 'other' }, model: { id: 'm2', name: 'm2' }, baseUrl: 'https://b.example/v1', apiKey: 'k', displayName: 'other · m2' },
        ]
      }
      return []
    },
  }
  const logs = { records: [], record (entry) { this.records.push(entry) } }
  const router = createRouter({ store, catalog, logs, fetchImpl: upstream })
  return { router, logs, candidates }
}

test('一次成功调用只产生一个候选，并记录用量', async () => {
  const { router, logs } = setup({ upstream: okUpstream('你好') })
  const chunks = []
  for await (const chunk of router.stream({ model: 'mine/m1', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {
    chunks.push(chunk)
  }
  const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
  assert.equal(text, '你好')
  assert.equal(logs.records.length, 1)
  assert.equal(logs.records[0].ok, true)
  assert.equal(logs.records[0].inputTokens, 5)
  assert.equal(logs.records[0].outputTokens, 3)
})

test('首选模型失败时自动切到备用链的下一个', async () => {
  let call = 0
  const upstream = async () => {
    call += 1
    if (call === 1) return { ok: false, status: 500, async text () { return 'boom' } }
    return okUpstream('第二个模型')(await undefined)
  }
  const { router } = setup({ upstream })
  const chunks = []
  for await (const chunk of router.stream({ model: 'chain/b', messages: [] })) {
    chunks.push(chunk)
  }
  const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
  assert.equal(text, '第二个模型')
  assert.equal(call, 2)
})

test('全部候选失败时报出最后一条错误', async () => {
  const { router } = setup({ upstream: async () => ({ ok: false, status: 429, async text () { return 'slow down' } }) })
  await assert.rejects(
    async () => {
      for await (const chunk of router.stream({ model: 'chain/b', messages: [] })) void chunk
    },
    /备用链已尝试全部 2 个模型/,
  )
})

test('找不到模型时给出明确提示', async () => {
  const { router } = setup({ upstream: okUpstream() })
  await assert.rejects(async () => {
    for await (const chunk of router.stream({ model: 'missing/model', messages: [] })) void chunk
  }, /找不到模型/)
})

test('上游返回非事件流时按 JSON 处理', async () => {
  const upstream = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    async text () {
      return JSON.stringify({ choices: [{ message: { content: '一次性答案' } }], usage: { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 } })
    },
  })
  const { router } = setup({ upstream })
  const chunks = []
  for await (const chunk of router.stream({ model: 'mine/m1', messages: [] })) {
    chunks.push(chunk)
  }
  const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
  assert.equal(text, '一次性答案')
  assert.equal(chunks.at(-1).type, 'finish')
})

test('日志不保存提示词与密钥', async () => {
  const { router, logs } = setup({ upstream: okUpstream() })
  for await (const chunk of router.stream({ model: 'mine/m1', messages: [{ role: 'user', content: [{ type: 'text', text: '我的秘密问题' }] }] })) void chunk
  const text = JSON.stringify(logs.records)
  assert.equal(text.includes('我的秘密问题'), false)
  assert.equal(text.includes('"k"'), false)
})
