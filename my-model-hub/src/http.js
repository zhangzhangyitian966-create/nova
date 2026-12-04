/**
 * The management API.
 *
 * One same-origin JSON API under `/api/my-model-hub` backs the settings page.
 * It is split in two halves:
 *
 * - `createApi()` answers a plain request description (`method`, `path`,
 *   `body`) and returns a status plus a JSON payload. This half is pure and
 *   directly testable;
 * - `createApiHandler()` wraps that in the Node request/response plumbing the
 *   web server expects.
 *
 * No response ever contains a secret. The settings are returned through
 * `publicSettings()`, which replaces every key with a presence flag and a
 * short hint.
 */

import { publicSettings } from './store.js'

/** Read a JSON request body, refusing anything oversized. */
async function readJsonBody (req, limit = 256 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const error = new Error('请求内容过大。')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    const error = new Error('请求内容不是合法的 JSON。')
    error.status = 400
    throw error
  }
}

/**
 * Create the API.
 *
 * @param store - the settings store
 * @param catalog - the model catalogue
 * @param logs - the usage log
 * @param onSettingsChanged - called after a successful settings write
 */
export function createApi ({ store, catalog, logs, version, onSettingsChanged } = {}) {
  async function handle ({ method, path, body }) {
    const route = path.split('?')[0].replace(/\/+$/, '') || '/'

    if (method === 'GET' && route === '/health') {
      return { status: 200, body: { ok: true, version } }
    }

    if (method === 'GET' && route === '/summary') {
      const settings = store.get()
      const free = catalog.freeStatus()
      return {
        status: 200,
        body: {
          version,
          settings: publicSettings(settings),
          free,
          models: catalog.listModels(),
          gateway: {
            enabled: settings.gatewayEnabled,
            host: settings.gatewayHost,
            port: settings.gatewayPort,
            baseUrl: `http://${settings.gatewayHost}:${settings.gatewayPort}/v1`,
            hasKey: settings.gatewayKey !== '',
          },
        },
      }
    }

    if (method === 'GET' && route === '/settings') {
      return { status: 200, body: { settings: publicSettings(store.get()) } }
    }

    if (method === 'POST' && route === '/settings') {
      const payload = body ?? {}
      const previous = store.get()
      const next = await store.update(payload)
      await onSettingsChanged?.(next, previous)
      return { status: 200, body: { settings: publicSettings(next) } }
    }

    if (method === 'POST' && route === '/refresh') {
      const result = await catalog.refreshKilo({ force: true })
      await onSettingsChanged?.(store.get(), store.get())
      return { status: 200, body: { models: catalog.listModels(), free: catalog.freeStatus(), warning: result.warning } }
    }

    if (method === 'POST' && route.startsWith('/providers/') && route.endsWith('/test')) {
      const id = route.slice('/providers/'.length, -'/test'.length)
      const result = await catalog.testProvider(id)
      return { status: result.ok ? 200 : 502, body: result }
    }

    if (method === 'GET' && route === '/logs') {
      const summary = await logs.summary()
      return { status: 200, body: summary }
    }

    if (method === 'POST' && route === '/logs/clear') {
      if (body?.confirm !== true) {
        return { status: 400, body: { error: '清空日志前需要确认（confirm: true）。', code: 'CONFIRM_REQUIRED' } }
      }
      await logs.clear()
      return { status: 200, body: { ok: true } }
    }

    if (method === 'POST' && route === '/gateway/rotate-key') {
      if (body?.confirm !== true) {
        return { status: 400, body: { error: '更换密钥前需要确认（confirm: true）。', code: 'CONFIRM_REQUIRED' } }
      }
      const key = await store.rotateGatewayKey()
      await onSettingsChanged?.(store.get(), store.get())
      return { status: 200, body: { key, baseUrl: `http://${store.get().gatewayHost}:${store.get().gatewayPort}/v1` } }
    }

    if (method === 'GET' && route === '/gateway/key') {
      const settings = store.get()
      const key = await store.ensureGatewayKey()
      return { status: 200, body: { key, baseUrl: `http://${settings.gatewayHost}:${settings.gatewayPort}/v1` } }
    }

    return { status: 404, body: { error: '没有这个接口。', code: 'NOT_FOUND' } }
  }

  return { handle }
}

/**
 * Wrap the API in the Node request/response contract.
 *
 * `prefix` is the path the route was mounted at; the web server hands the
 * handler the full request URL, so the prefix is stripped here before the
 * route table is consulted.
 *
 * The body is read before the request is turned into a `Request` object:
 * handing a Node stream to `Request` does not work on every supported Node
 * version, and the failure looks like an opaque 500.
 */
export function createApiHandler (api, prefix = '') {
  return async function handler (req, res) {
    let result
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const method = (req.method ?? 'GET').toUpperCase()
      const body = method === 'GET' || method === 'HEAD' ? {} : await readJsonBody(req)
      result = await api.handle({ method, path: stripPrefix(url.pathname, prefix), body })
    } catch (error) {
      const status = typeof error?.status === 'number' ? error.status : 500
      result = { status, body: { error: status === 500 ? '插件内部错误。' : (error?.message ?? '请求失败。'), code: status === 500 ? 'INTERNAL' : 'BAD_REQUEST' } }
    }
    const payload = JSON.stringify(result.body ?? {})
    res.writeHead(result.status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    })
    res.end(payload)
  }
}

/** Remove the mount prefix from a request path. */
function stripPrefix (pathname, prefix) {
  if (prefix === '' || !pathname.startsWith(prefix)) return pathname
  const rest = pathname.slice(prefix.length)
  return rest === '' ? '/' : rest
}
