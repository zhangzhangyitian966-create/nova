import assert from 'node:assert/strict'
import test from 'node:test'

import { name, inject, version } from '../index.js'
import { PROVIDER_ROUTE } from '../src/store.js'

test('插件导出的契约符合 dsh 的要求', () => {
  assert.equal(name, 'my-model-hub')
  assert.deepEqual(inject, ['llm'])
  assert.equal(typeof version, 'string')
  assert.match(version, /^\d+\.\d+\.\d+$/)
})

test('提供方路由与注册处一致', () => {
  assert.equal(PROVIDER_ROUTE, 'my-model-hub')
})

test('插件文件能被 Node 直接解析', async () => {
  const module = await import('../index.js')
  assert.equal(typeof module.apply, 'function')
})
