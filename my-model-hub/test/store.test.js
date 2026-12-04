import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, publicSettings, normalizeSettings } from '../src/store.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-store-'))
}

test('defaults enable only the keyless Kilo lane and bind the gateway to loopback', () => {
  const settings = normalizeSettings({})
  assert.equal(settings.kiloEnabled, true)
  assert.equal(settings.gatewayEnabled, false)
  assert.equal(settings.gatewayHost, '127.0.0.1')
  assert.deepEqual(settings.providers, [])
  assert.deepEqual(settings.chains, [])
  assert.equal(settings.logLimit, 200)
})

test('saving a provider never returns its API key and preserves it on blank update', async () => {
  const dir = tempDir()
  const store = createStore({ dataDir: dir })
  await store.update({
    providers: [{ id: 'work', name: '工作渠道', baseUrl: 'https://example.com/v1', apiKey: 'sk-secret-1234', models: [{ id: 'model-a' }] }],
  })
  const view = store.publicView()
  assert.equal(view.providers[0].hasKey, true)
  assert.equal(view.providers[0].keyHint, '1234')
  assert.equal(JSON.stringify(view).includes('sk-secret'), false)
  assert.equal(JSON.stringify(view).includes('apiKey'), false)

  await store.update({ providers: [{ ...view.providers[0], apiKey: '' }] })
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))
  assert.equal(raw.providers[0].apiKey, 'sk-secret-1234')
  assert.equal((fs.statSync(path.join(dir, 'settings.json')).mode & 0o077), 0)
})

test('deleting a provider removes its stored key and does not resurrect it on later saves', async () => {
  const store = createStore({ dataDir: tempDir() })
  const provider = { id: 'work', baseUrl: 'https://example.com/v1', apiKey: 'sk-delete-me', models: [{ id: 'm' }] }
  await store.update({ providers: [provider] })
  await store.update({ providers: [] })
  assert.deepEqual(store.get().providers, [])
  await store.update({ kiloEnabled: true })
  assert.deepEqual(store.get().providers, [])
  const raw = fs.readFileSync(path.join(store.dataDir, 'settings.json'), 'utf8')
  assert.equal(raw.includes('sk-delete-me'), false)
})

test('provider ids are safe route keys and unsafe gateway hosts are rejected', async () => {
  const store = createStore({ dataDir: tempDir() })
  await assert.rejects(store.update({ providers: [{ id: 'bad id!', baseUrl: 'https://example.com/v1', models: [] }] }), /小写字母/)
  await assert.rejects(store.update({ gatewayHost: '0.0.0.0' }), /127\.0\.0\.1/)
  await assert.rejects(store.update({ gatewayPort: 70000 }), /端口/)
})

test('chains only accept unique model references and preserve explicit order', async () => {
  const store = createStore({ dataDir: tempDir() })
  await assert.rejects(store.update({ chains: [{ id: 'safe', name: '安全链', models: ['kilo/a', 'kilo/a'] }] }), /重复/)
  const next = await store.update({ chains: [{ id: 'safe', name: '安全链', models: ['kilo/b', 'kilo/a'] }] })
  assert.deepEqual(next.chains[0].models, ['kilo/b', 'kilo/a'])
})

test('gateway key is generated once and rotated without exposing management data', async () => {
  const store = createStore({ dataDir: tempDir() })
  const first = store.ensureGatewayKey()
  assert.match(first, /^mmh_[a-f0-9]{48}$/)
  assert.equal(store.ensureGatewayKey(), first)
  const second = store.rotateGatewayKey()
  assert.notEqual(second, first)
  assert.equal(store.publicView().gatewayKey, undefined)
  assert.equal(store.authorizeGateway('Bearer wrong'), false)
  assert.equal(store.authorizeGateway(`Bearer ${second}`), true)
})

test('corrupt settings fail loudly instead of silently erasing credentials', () => {
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, 'settings.json'), '{broken')
  assert.throws(() => createStore({ dataDir: dir }), /无法读取/)
})

test('publicSettings strips arbitrary secret fields recursively', () => {
  const clean = publicSettings({ providers: [{ token: 'x', apiKey: 'y', name: 'ok' }], managementKey: 'z' })
  assert.deepEqual(clean, { providers: [{ hasKey: true, keyHint: '', name: 'ok' }] })
})
