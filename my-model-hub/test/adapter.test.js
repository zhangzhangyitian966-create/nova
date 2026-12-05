import assert from 'node:assert/strict'
import test from 'node:test'

import { createAdapter } from '../src/adapter.js'

function catalogWith (models = []) {
  return {
    listModels () { return models },
    resolveCandidates (ref) {
      return models.some(m => m.id === ref) ? [{ kind: 'provider', model: { id: 'm' }, baseUrl: 'https://a.example/v1', apiKey: '' }] : []
    },
  }
}

test('适配器实现宿主要求的全部方法', () => {
  const adapter = createAdapter({ catalog: catalogWith(), router: {} })
  for (const method of ['providerInfo', 'providerRetryPolicy', 'imageRequestPricing', 'imageRequestTarget', 'listModels', 'resolveModel', 'prepareCall', 'stream']) {
    assert.equal(typeof adapter[method], 'function', method)
  }
})

test('提供方 id 与路由一致', () => {
  const info = createAdapter({ catalog: catalogWith(), router: {} }).providerInfo('my-model-hub')
  assert.equal(info.id, 'my-model-hub')
  assert.ok(info.name.length > 0)
})

test('模型元数据只带合法字段', async () => {
  const adapter = createAdapter({ catalog: catalogWith([{ id: 'kilo/free-a', name: '免费 · A', description: '说明', contextWindow: 128000, maxTokens: 8192, inputModalities: ['text'] }]), router: {} })
  const info = await adapter.resolveModel('my-model-hub', 'kilo/free-a')
  assert.equal(info.provider, 'my-model-hub')
  assert.equal(info.id, 'kilo/free-a')
  assert.equal(info.context.contextWindow, 128000)
  assert.equal('maxOutputTokens' in info.context, false)
  assert.equal(info.defaultMaxTokens, 8192)
  assert.deepEqual(info.inputModalities, ['text'])
})

test('没有上下文窗口时不输出 context', async () => {
  const adapter = createAdapter({ catalog: catalogWith([{ id: 'mine/m1', name: '我的 · m1', description: '', contextWindow: 0, maxTokens: 0, inputModalities: ['text'] }]), router: {} })
  const info = await adapter.resolveModel('my-model-hub', 'mine/m1')
  assert.equal(info.context, undefined)
  assert.equal(info.defaultMaxTokens, undefined)
})

test('列表 id 全部全限定', async () => {
  const adapter = createAdapter({ catalog: catalogWith([
    { id: 'kilo/a', name: 'A', description: '', contextWindow: 0, maxTokens: 0, inputModalities: ['text'] },
    { id: 'mine/b', name: 'B', description: '', contextWindow: 0, maxTokens: 0, inputModalities: ['text'] },
  ]), router: {} })
  const models = await adapter.listModels('my-model-hub')
  assert.equal(models.length, 2)
  for (const model of models) {
    assert.equal(model.provider, 'my-model-hub')
    assert.ok(model.id.includes('/'))
  }
})

test('未知模型报错', async () => {
  const adapter = createAdapter({ catalog: catalogWith(), router: {} })
  await assert.rejects(() => adapter.resolveModel('my-model-hub', 'nope/none'), /找不到模型/)
})

test('prepareCall 绑定模型与 stream', async () => {
  const adapter = createAdapter({
    catalog: catalogWith([{ id: 'kilo/a', name: 'A', description: '', contextWindow: 0, maxTokens: 0, inputModalities: ['text'] }]),
    router: { async * stream () { yield { type: 'finish', reason: { kind: 'stop' } } } },
  })
  const prepared = await adapter.prepareCall('my-model-hub', 'kilo/a')
  assert.equal(prepared.model.id, 'kilo/a')
  const chunks = []
  for await (const chunk of prepared.stream({ messages: [] })) chunks.push(chunk)
  assert.equal(chunks.length, 1)
})

test('不提供图片能力', () => {
  const adapter = createAdapter({ catalog: catalogWith(), router: {} })
  assert.equal(adapter.imageRequestPricing('my-model-hub', 'm'), undefined)
  assert.equal(adapter.imageRequestTarget('my-model-hub', 'm'), undefined)
  assert.equal(adapter.providerRetryPolicy('my-model-hub'), undefined)
})
