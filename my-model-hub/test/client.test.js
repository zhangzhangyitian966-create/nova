import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

/**
 * 用一个最小的浏览器/宿主桩执行 client.js。
 *
 * 不验证 React 渲染细节，只验证最容易让整个设置页消失的三件事：
 * lazy-CJS 的导出写法、apply 能被调用、settings.section 能注册成功。
 */
async function loadClient () {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let registered = null
  let styleDisposer = null

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol('Fragment'),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useRef: () => ({ current: [] }),
  }

  const document = {
    baseURI: 'http://127.0.0.1:18940/',
    head: { appendChild () {} },
    createElement () {
      return { setAttribute () {}, remove () {}, textContent: '' }
    },
  }

  const window = {}
  window.__ModuleLoader__ = {
    load ({ factory }) {
      const moduleExports = factory(name => {
        if (name === 'react') return fakeReact
        throw new Error(`测试里没有提供模块：${name}`)
      })
      window.__exports = moduleExports
    },
  }

  const context = { window, document, console, setTimeout, clearTimeout, fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }) }
  vm.runInNewContext(source, context, { filename: 'client.js' })

  const ctx = {
    effect (fn) { styleDisposer = fn() },
    slots: {
      inject (slot, register) {
        assert.equal(slot, 'settings.section')
        register()
      },
      register (options, component) {
        registered = { options, component }
        return () => {}
      },
    },
  }

  return {
    exports: window.__exports,
    apply () { window.__exports.apply(ctx) },
    registered: () => registered,
    styleDisposer: () => styleDisposer,
  }
}

test('client.js 以 lazy-CJS 约定导出 apply/name/inject', async () => {
  const client = await loadClient()
  assert.equal(typeof client.exports.apply, 'function')
  assert.equal(client.exports.name, 'my-model-hub-client')
  assert.equal(JSON.stringify(client.exports.inject), JSON.stringify(['slots']))
})

test('apply 注册「我的模型中心」设置分区', async () => {
  const client = await loadClient()
  client.apply()
  const registration = client.registered()
  assert.ok(registration)
  assert.equal(registration.options.name, 'settings.section')
  assert.equal(registration.options.id, 'my-model-hub')
  assert.equal(registration.options.label(), '我的模型中心')
  assert.equal(typeof registration.component, 'function')
})
