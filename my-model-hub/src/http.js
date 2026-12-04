const PREFIX = '/api/my-model-hub'
const MAX_BODY = 256 * 1024

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
}

async function bodyJson(request) {
  const text = await request.text()
  if (text.length > MAX_BODY) throw Object.assign(new Error('请求内容过大'), { status: 413 })
  if (!text) return {}
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch {
    throw Object.assign(new Error('请求必须是有效 JSON 对象'), { status: 400 })
  }
}

/** Framework-independent management API. DSH authentication wraps this route. */
export function createApiHandler({ store, catalog, logs, version, onSettingsChanged }) {
  return async function handle(request, url) {
    const pathname = url.pathname.replace(/\/+$/, '')
    if (!pathname.startsWith(PREFIX)) return json({ error: 'Not found' }, 404)
    const route = pathname.slice(PREFIX.length) || '/health'
    const method = request.method.toUpperCase()
    try {
      if (route === '/health' && (method === 'GET' || method === 'HEAD')) return json({ ok: true, version, service: 'my-model-hub' })
      if (route === '/summary' && method === 'GET') {
        return json({
          version,
          settings: store.publicView(),
          catalog: catalog.status(),
          models: await catalog.listModels(),
          usage: logs.summary(url.searchParams.get('day') || undefined),
        })
      }
      if (route === '/settings' && method === 'GET') return json(store.publicView())
      if (route === '/settings' && method === 'POST') {
        const patch = await bodyJson(request)
        const next = await store.update(patch)
        await onSettingsChanged?.(next, patch)
        return json(store.publicView())
      }
      if (route === '/refresh' && method === 'POST') {
        await catalog.refreshKilo({ force: true })
        return json({ ok: true, catalog: catalog.status(), models: await catalog.listModels() })
      }
      const testMatch = route.match(/^\/providers\/([a-z0-9_-]{2,48})\/test$/)
      if (testMatch && method === 'POST') return json(await catalog.testProvider(testMatch[1]))
      if (route === '/logs' && method === 'GET') return json(logs.summary(url.searchParams.get('day') || undefined))
      if (route === '/logs/clear' && method === 'POST') {
        const body = await bodyJson(request)
        if (body.confirm !== true) return json({ error: '请确认清空运行日志' }, 400)
        logs.clear()
        return json({ ok: true })
      }
      if (route === '/gateway/rotate-key' && method === 'POST') {
        const body = await bodyJson(request)
        if (body.confirm !== true) return json({ error: '请确认轮换密钥；旧密钥会立即失效' }, 400)
        return json({ ok: true, gatewayKey: store.rotateGatewayKey() })
      }
      if (route === '/gateway/key' && method === 'GET') {
        return json({ gatewayKey: store.ensureGatewayKey(), baseUrl: `http://${store.get().gatewayHost}:${store.get().gatewayPort}/v1` })
      }
      return json({ error: method === 'GET' || method === 'POST' ? '接口不存在' : '不支持的请求方法' }, method === 'GET' || method === 'POST' ? 404 : 405)
    } catch (error) {
      const status = error.status || (/无效|必须|重复|允许|需要|过长|不是有效|不存在|不在|只能/.test(error.message) ? 400 : 502)
      return json({ error: String(error.message || '操作失败').slice(0, 800), code: error.code || 'MANAGEMENT_ERROR' }, status)
    }
  }
}
