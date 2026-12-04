import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createUsageLogs } from '../src/logs.js'

test('usage logs persist only request metadata and calculate honest aggregates', () => {
  const dir = `/tmp/mmh-logs-${Date.now()}-${Math.random()}`
  const logs = createUsageLogs({ dataDir: dir, limit: 200 })
  logs.record({ at: '2026-12-04T01:00:00.000Z', model: 'kilo/a', ok: true, durationMs: 2000, firstTokenMs: 500, inputTokens: 100, outputTokens: 30, cacheReadTokens: 20 })
  logs.record({ at: '2026-12-04T01:01:00.000Z', model: 'kilo/a', ok: false, durationMs: 1000, code: 'RATE_LIMITED', message: '稍后重试' })
  const summary = logs.summary('2026-12-04')
  assert.equal(summary.totalRequests, 2)
  assert.equal(summary.successfulRequests, 1)
  assert.equal(summary.successRate, 50)
  assert.equal(summary.inputTokens, 100)
  assert.equal(summary.outputTokens, 30)
  assert.equal(summary.cacheReadTokens, 20)
  assert.equal(summary.averageDurationMs, 1500)
  assert.equal(summary.recent.length, 2)
  assert.equal(summary.recent[0].message, '稍后重试')

  const reopened = createUsageLogs({ dataDir: dir, limit: 200 })
  assert.equal(reopened.recent().length, 2)
  assert.equal(fs.readFileSync(`${dir}/usage.jsonl`, 'utf8').includes('prompt'), false)
})

test('old records are trimmed to the configured limit', () => {
  const dir = `/tmp/mmh-logs-trim-${Date.now()}-${Math.random()}`
  const logs = createUsageLogs({ dataDir: dir, limit: 2 })
  for (let i = 0; i < 5; i++) logs.record({ at: new Date().toISOString(), model: `m${i}`, ok: true })
  assert.deepEqual(logs.recent().map(row => row.model), ['m4', 'm3'])
})

test('clearing logs removes only usage history', () => {
  const dir = `/tmp/mmh-logs-clear-${Date.now()}-${Math.random()}`
  const logs = createUsageLogs({ dataDir: dir })
  logs.record({ at: new Date().toISOString(), model: 'm', ok: true })
  logs.clear()
  assert.deepEqual(logs.recent(), [])
  assert.equal(fs.existsSync(`${dir}/settings.json`), false)
})
