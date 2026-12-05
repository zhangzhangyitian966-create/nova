import { publicSettings } from './store.js'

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
      if (body?.confirm !== true) return { status: 400, body: { error: '清空日志前需要确认（confirm: true）。', code: 'CONFIRM_REQUIRED' } }
      await logs.clear()
      return { status: 200, body: { ok: true } }
    }

    if (method === 'POST' && route === '/gateway/rotate-key') {
      if (body?.confirm !== true) return { status: 400, body: { error: '更换密钥前需要确认（confirm: true）。', code: 'CONFIRM_REQUIRED' } }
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

function stripPrefix (pathname, prefix) {
  if (prefix === '' || !pathname.startsWith(prefix)) return pathname
  const rest = pathname.slice(prefix.length)
  return rest === '' ? '/' : rest
}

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
      result = {
        status,
        body: {
          error: status === 500 ? '插件内部错误。' : (error?.message ?? '请求失败。'),
          code: status === 500 ? 'INTERNAL' : 'BAD_REQUEST',
        },
      }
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
