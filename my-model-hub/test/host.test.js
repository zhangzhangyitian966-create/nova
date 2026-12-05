import assert from 'node:assert/strict'
import test from 'node:test'

import { name, inject, version } from '../index.js'
import { PROVIDER_ROUTE } from '../src/store.js'

test('插件导出符合 dsh 契约', () => {
  assert.equal(name, 'my-model-hub')
  assert.deepEqual(inject, ['llm'])
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.equal(PROVIDER_ROUTE, 'my-model-hub')
})

test('入口可直接导入', async () => {
  const module = await import('../index.js')
  assert.equal(typeof module.apply, 'function')
})
