import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createGateway } from '../src/gateway.js'
import { createStore } from '../src/store.js'

async function tempDir () {
  return mkdtemp(path.join(tmpdir(), 'mmh-gw-'))
}

async function setup ({ port = 18977, upstream } = {}) {
  const dir = await tempDir()
  const store = createStore({ dataDir: dir })
  await store.update({ gatewayEnabled: true, gatewayPort: port })
  const router = {
    async * stream () {
      if (upstream !== undefined) return upstream()
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: '网关答案' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '网关答案' } }
      yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const catalog = { listModels () { return [{ id: 'kilo/free-a', name: '免费 · A' }] } }
  const gateway = createGateway({ store, router, catalog })
  const key = await store.ensureGatewayKey()
  await gateway.start()
  return { gateway, store, key, base: `http://127.0.0.1:${port}` }
}

test('没有密钥的请求被拒绝', async () => {
  const { base, gateway } = await setup()
  try {
    const response = await fetch(`${base}/v1/models`)
    assert.equal(response.status, 401)
  } finally {
    await gateway.stop()
  }
})

test('带密钥可以列出模型', async () => {
  const { base, gateway, key } = await setup()
  try {
    const response = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${key}` } })
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.data[0].id, 'kilo/free-a')
  } finally {
    await gateway.stop()
  }
})

test('非流式请求返回完整的 chat.completion', async () => {
  const { base, gateway, key } = await setup()
  try {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'kilo/free-a', messages: [{ role: 'user', content: 'hi' }] }),
    })
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.object, 'chat.completion')
    assert.equal(payload.choices[0].message.content, '网关答案')
    assert.equal(payload.usage.total_tokens, 6)
  } finally {
    await gateway.stop()
  }
})

test('流式请求返回 SSE 事件流并以 [DONE] 收尾', async () => {
  const { base, gateway, key } = await setup()
  try {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'kilo/free-a', messages: [], stream: true }),
    })
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.ok(text.includes('"chat.completion.chunk"'))
    assert.ok(text.includes('网关答案'))
    assert.ok(text.trimEnd().endsWith('data: [DONE]'))
  } finally {
    await gateway.stop()
  }
})

test('未实现的接口返回 404', async () => {
  const { base, gateway, key } = await setup()
  try {
    const response = await fetch(`${base}/v1/embeddings`, { headers: { authorization: `Bearer ${key}` } })
    assert.equal(response.status, 404)
  } finally {
    await gateway.stop()
  }
})
