import path from 'node:path'
import { createStore } from './src/store.js'
import { createCatalog } from './src/catalog.js'
import { createUsageLogs } from './src/logs.js'
import { createRouter } from './src/router.js'
import { createAdapter, PROVIDER_ROUTE } from './src/adapter.js'
import { createApiHandler } from './src/http.js'
import { createGateway } from './src/gateway.js'

export const name = 'my-model-hub'
export const inject = ['llm']

export function apply(ctx) {
  let store
  try {
    const dshHome = process.env.DSH_HOME
    const dataDir = process.env.MY_MODEL_HUB_HOME || (dshHome ? path.join(dshHome, 'my-model-hub') : undefined)
    store = createStore({ dataDir })
  } catch (error) {
    ctx.logger?.error?.(`my-model-hub 未启动：${error.message}`)
    throw error
  }
  const logs = createUsageLogs({ dataDir: store.dataDir, limit: store.get().logLimit })
  const catalog = createCatalog(store)
  const router = createRouter({ store, catalog, logs })
  const adapter = createAdapter({ catalog, router, logger: ctx.logger })
  const gateway = createGateway({ store, catalog, router, logger: ctx.logger })
  const api = createApiHandler({
    store, catalog, logs, version: '0.1.0',
    onSettingsChanged: async () => { notifyModels(); await syncGateway() },
  })

  const registration = ctx.llm.registerAdapter([PROVIDER_ROUTE], adapter)
  const notifyModels = () => {
    try { ctx.emit?.('llm/models-updated', PROVIDER_ROUTE) } catch { /* older hosts may not declare the event */ }
  }
  notifyModels()
  ctx.effect?.(() => {
    const timer = setInterval(() => { catalog.refreshKilo({ force: true }).catch(() => {}) }, 10 * 60 * 1000)
    timer.unref?.()
    return () => clearInterval(timer)
  })
  ctx.effect?.(() => async () => { await gateway.stop() })

  async function syncGateway() {
    const enabled = store.get().gatewayEnabled
    if (enabled && !gateway.running()) {
      try {
        await gateway.start()
        ctx.logger?.info?.(`my-model-hub 本机 API：${gateway.address()}/v1`)
      } catch (error) {
        ctx.logger?.warn?.(`my-model-hub 网关启动失败：${error.message}`)
      }
    } else if (!enabled && gateway.running()) {
      await gateway.stop()
    }
  }
  void syncGateway()

  // The webServer service may appear after this plugin. Keep the route scoped.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], scoped => {
      const server = scoped.webServer
      scoped.effect(() => server.register({
        kind: 'prefix',
        path: '/api/my-model-hub',
        auth: 'required',
        handler: async (req, res) => {
          try {
            const chunks = []
            let size = 0
            for await (const chunk of req) {
              size += chunk.length
              if (size > 256 * 1024) throw Object.assign(new Error('请求内容过大'), { status: 413 })
              chunks.push(chunk)
            }
            const url = new URL(req.url, 'http://127.0.0.1')
            const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
            const request = new Request(url, { method: req.method, headers: req.headers, body })
            const response = await api(request, url)
            res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
            res.end(Buffer.from(await response.arrayBuffer()))
          } catch (error) {
            res.writeHead(error.status || 500, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: error.message }))
          }
        },
      }))
    })
  }

  // Refresh once in the background; a failure never prevents DSH from loading.
  catalog.refreshKilo().then(notifyModels).catch(() => {})
  ctx.logger?.info?.(`my-model-hub 已启动，数据目录：${store.dataDir}`)

  return {
    store,
    catalog,
    router,
    gateway,
    async updateSettings(patch) {
      const next = await store.update(patch)
      if (registration.replace) registration.replace([PROVIDER_ROUTE])
      notifyModels()
      await syncGateway()
      return store.publicView()
    },
  }
}
