import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'

process.env.MY_MODEL_HUB_HOME = `/tmp/mmh-host-${Date.now()}-${Math.random()}`

test('plugin registers model route and mounts authenticated management prefix', async () => {
  const { apply } = await import('../index.js')
  let adapterRoutes
  let webRoute
  let modelsUpdated = 0
  const effects = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    llm: { registerAdapter(routes) { adapterRoutes = routes; return { replace() {} } } },
    on() {},
    emit(event, provider) { if (event === 'llm/models-updated' && provider === 'my-model-hub') modelsUpdated++ },
    effect(fn) { effects.push(fn) },
    inject(deps, callback) {
      assert.deepEqual(deps, ['webServer'])
      const scoped = { webServer: { register(route) { webRoute = route; return () => {} } }, effect(fn) { if (typeof fn === 'function') fn() } }
      callback(scoped)
    },
  }
  const plugin = apply(ctx)
  assert.ok(modelsUpdated >= 1)
  assert.deepEqual(adapterRoutes, ['my-model-hub'])
  assert.equal(webRoute.path, '/api/my-model-hub')
  assert.equal(webRoute.auth, 'required')

  const req = Readable.from([Buffer.from(JSON.stringify({ gatewayEnabled: false }))])
  req.method = 'POST'
  req.url = '/api/my-model-hub/settings'
  req.headers = { 'content-type': 'application/json' }
  const chunks = []
  const res = {
    headers: {},
    writeHead(status, headers) { this.status = status; this.headers = headers; return this },
    end(body) { chunks.push(body); this.ended = true },
  }
  await webRoute.handler(req, res)
  assert.equal(res.status, 200)
  const payload = JSON.parse(Buffer.concat(chunks).toString())
  assert.equal(payload.gatewayEnabled, false)
  assert.equal(plugin.store.publicView().gatewayEnabled, false)
})
