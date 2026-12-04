import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createStore, defaultSettings, normalizeSettings, publicSettings, resolveDataDir } from '../src/store.js'

async function tempDir () {
  return mkdtemp(path.join(tmpdir(), 'mmh-store-'))
}

test('默认设置包含免费车道，且本机网关默认关闭', () => {
  const settings = defaultSettings()
  assert.equal(settings.kiloEnabled, true)
  assert.equal(settings.gatewayEnabled, false)
  assert.equal(settings.gatewayHost, '127.0.0.1')
  assert.deepEqual(settings.providers, [])
  assert.deepEqual(settings.chains, [])
})

test('数据目录按参数、环境变量、DSH_HOME、默认顺序解析', () => {
  assert.equal(resolveDataDir('/tmp/explicit', {}, []), path.resolve('/tmp/explicit'))
  assert.equal(resolveDataDir(undefined, { MY_MODEL_HUB_HOME: '/tmp/env' }, []), path.resolve('/tmp/env'))
  assert.equal(resolveDataDir(undefined, { DSH_HOME: '/tmp/dsh' }, []), path.join(path.resolve('/tmp/dsh'), 'my-model-hub'))
  assert.equal(resolveDataDir(undefined, {}, ['node', 'x', '--data-dir=/tmp/flag']), path.resolve('/tmp/flag'))
})

test('非法渠道 id 被拒绝，合法渠道保留', () => {
  const settings = normalizeSettings({
    providers: [
      { id: 'MyAPI', baseUrl: 'https://api.example.com/v1', apiKey: 'k', models: [{ id: 'm1' }] },
      { id: 'has space', baseUrl: 'https://api.example.com/v1', models: [] },
      { id: 'ftp://nope', baseUrl: 'https://api.example.com/v1', models: [] },
      { id: '-leading', baseUrl: 'https://api.example.com/v1', models: [] },
    ],
  })
  assert.equal(settings.providers.length, 1)
  assert.equal(settings.providers[0].id, 'myapi')
  assert.equal(settings.providers[0].apiKey, 'k')
})

test('空 API Key 表示保留原有密钥', () => {
  const previous = normalizeSettings({
    providers: [{ id: 'one', baseUrl: 'https://a.example/v1', apiKey: 'secret-key', models: [] }],
  })
  const next = normalizeSettings({
    providers: [{ id: 'one', baseUrl: 'https://b.example/v1', apiKey: '', models: [] }],
  }, previous)
  assert.equal(next.providers[0].apiKey, 'secret-key')
  assert.equal(next.providers[0].baseUrl, 'https://b.example/v1')
})

test('删除渠道后不会复活旧密钥', () => {
  const previous = normalizeSettings({
    providers: [{ id: 'one', baseUrl: 'https://a.example/v1', apiKey: 'secret-key', models: [] }],
  })
  const next = normalizeSettings({ providers: [] }, previous)
  assert.equal(next.providers.length, 0)
  assert.equal(JSON.stringify(next).includes('secret-key'), false)
})

test('网关只能监听回环地址，端口与超时被夹紧', () => {
  const settings = normalizeSettings({
    gatewayHost: '0.0.0.0',
    gatewayPort: 999999,
    requestTimeoutMs: 5,
  })
  assert.equal(settings.gatewayHost, '127.0.0.1')
  assert.equal(settings.gatewayPort, 65535)
  assert.equal(settings.requestTimeoutMs, 10000)
})

test('备用链至少两个模型且不能重复', () => {
  assert.equal(normalizeSettings({ chains: [{ id: 'a', models: ['x/y'] }] }).chains.length, 0)
  assert.equal(normalizeSettings({ chains: [{ id: 'a', models: ['x/y', 'x/y'] }] }).chains.length, 0)
  assert.equal(normalizeSettings({ chains: [{ id: 'a', models: ['x/y', 'p/q'] }] }).chains.length, 1)
})

test('公开设置不泄露密钥，但保留「已保存」信息', () => {
  const settings = normalizeSettings({
    providers: [{ id: 'one', baseUrl: 'https://a.example/v1', apiKey: 'sk-abcdef123456', models: [] }],
    gatewayKey: 'mmh_1234',
  })
  const view = publicSettings(settings)
  assert.equal(JSON.stringify(view).includes('sk-abcdef123456'), false)
  assert.equal(view.providers[0].apiKey.hasKey, true)
  assert.equal(view.providers[0].apiKey.keyHint, '••••3456')
  assert.equal(view.gatewayKey.hasKey, true)
})

test('配置文件以 0600 写入并能被读回', async () => {
  const dir = await tempDir()
  const store = createStore({ dataDir: dir })
  await store.update({ providers: [{ id: 'one', baseUrl: 'https://a.example/v1', apiKey: 'k' }] })
  const info = await stat(store.settingsPath)
  assert.equal(info.mode & 0o777, 0o600)
  const raw = await readFile(store.settingsPath, 'utf8')
  assert.equal(JSON.parse(raw).providers[0].id, 'one')
})

test('损坏的配置文件报错而不是被覆盖', async () => {
  const dir = await tempDir()
  const store = createStore({ dataDir: dir })
  await writeFile(store.settingsPath, '{ not json', 'utf8')
  await assert.rejects(() => store.load(), /无法读取配置/)
  const raw = await readFile(store.settingsPath, 'utf8')
  assert.equal(raw, '{ not json')
})

test('网关密钥可生成、可轮换，且校验是常量时间比较', async () => {
  const dir = await tempDir()
  const store = createStore({ dataDir: dir })
  const key = await store.ensureGatewayKey()
  assert.match(key, /^mmh_[0-9a-f]{48}$/)
  assert.equal(store.authorizeGateway(`Bearer ${key}`), true)
  assert.equal(store.authorizeGateway('Bearer wrong'), false)
  assert.equal(store.authorizeGateway('Bearer mmh_short'), false)
  assert.equal(store.authorizeGateway(undefined), false)
  const rotated = await store.rotateGatewayKey()
  assert.notEqual(rotated, key)
  assert.equal(store.authorizeGateway(`Bearer ${key}`), false)
  assert.equal(store.authorizeGateway(`Bearer ${rotated}`), true)
})
