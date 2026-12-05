import assert from 'node:assert/strict'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createLogs } from '../src/logs.js'

const tempDir = () => mkdtemp(path.join(tmpdir(), 'mmh-logs-'))

test('只保存允许的字段', async () => {
  const logs = createLogs({ dataDir: await tempDir() })
  await logs.record({ model: 'kilo/a', ok: true, durationMs: 120, inputTokens: 10, prompt: '秘密', apiKey: 'sk-x' })
  const entries = await logs.read()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].durationMs, 120)
  assert.equal('prompt' in entries[0], false)
  assert.equal('apiKey' in entries[0], false)
})

test('日志权限 0600', async () => {
  const logs = createLogs({ dataDir: await tempDir() })
  await logs.record({ model: 'a', ok: true })
  assert.equal((await stat(logs.logPath)).mode & 0o777, 0o600)
})

test('汇总请求数、成功率与按模型统计', async () => {
  const logs = createLogs({ dataDir: await tempDir() })
  await logs.record({ model: 'kilo/a', ok: true, durationMs: 100, inputTokens: 10, outputTokens: 5 })
  await logs.record({ model: 'kilo/a', ok: false, durationMs: 50, code: 'RATE_LIMITED' })
  await logs.record({ model: 'mine/m1', ok: true, durationMs: 200, inputTokens: 3, outputTokens: 2 })
  const summary = await logs.summary()
  assert.equal(summary.totalRequests, 3)
  assert.ok(Math.abs(summary.successRate - 2 / 3) < 1e-9)
  assert.equal(summary.inputTokens, 13)
  assert.equal(summary.outputTokens, 7)
  assert.equal(summary.byModel.length, 2)
  assert.equal(summary.byModel[0].requests, 2)
})

test('最近记录排在最前', async () => {
  const logs = createLogs({ dataDir: await tempDir() })
  const now = Date.now()
  await logs.record({ model: 'first', ok: true, at: now - 60000 })
  await logs.record({ model: 'second', ok: true, at: now })
  const summary = await logs.summary()
  assert.equal(summary.recent[0].model, 'second')
})

test('清空日志不影响设置', async () => {
  const logs = createLogs({ dataDir: await tempDir() })
  await logs.record({ model: 'a', ok: true })
  await logs.clear()
  assert.deepEqual(await logs.read(), [])
})
