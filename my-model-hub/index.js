import { createAdapter } from './src/adapter.js'
import { createApi, createApiHandler } from './src/http.js'
import { createCatalog } from './src/catalog.js'
import { createGateway } from './src/gateway.js'
import { createLogs } from './src/logs.js'
import { createRouter } from './src/router.js'
import { createStore, PROVIDER_ROUTE } from './src/store.js'
import { connectionAdmissionView, rejectionFor } from './src/trust.js'

export const name = 'my-model-hub'
export const inject = ['llm']
export const version = '0.1.0'

const API_PREFIX = '/api/my-model-hub'
const REFRESH_INTERVAL_MS = 10 * 60 * 1000

export function apply (ctx, config) {
  void config
  const logger = ctx.logger ?? console
  const store = createStore()
  const logs = createLogs({ dataDir: store.dataDir })
  const catalog = createCatalog(store)
  const router = createRouter({ store, catalog, logs })
  const adapter = createAdapter({ catalog, router })
  const gateway = createGateway({ store, router, catalog, logs })

  const storeReady = store.load().catch(error => {
    logger.warn?.(`[my-model-hub] ${error?.message ?? error}`)
    return store.get()
  })

  const notifyModels = () => {
    try { ctx.emit?.('llm/models-updated', PROVIDER_ROUTE) } catch { /* 旧版宿主没有这个事件 */ }
  }

  ctx.effect(() => {
    const handle = ctx.llm.registerAdapter([PROVIDER_ROUTE], adapter)
    return () => handle()
  }, 'my-model-hub: adapter')

  ctx.effect(() => {
    let timer = null
    const tick = async () => {
      await storeReady
      try {
        await catalog.refreshKilo()
        notifyModels()
      } catch (error) {
        logger.warn?.(`[my-model-hub] 免费清单刷新失败：${error?.message ?? error}`)
      }
    }
    void tick()
    timer = setInterval(() => void tick(), REFRESH_INTERVAL_MS)
    timer.unref?.()
    return () => { if (timer !== null) clearInterval(timer) }
  }, 'my-model-hub: free catalog')

  const onSettingsChanged = async () => {
    try { await catalog.refreshKilo({ force: false }) } catch { /* 免费清单失败不影响设置 */ }
    notifyModels()
    const settings = store.get()
    try {
      if (settings.gatewayEnabled === true) {
        if (gateway.address() === null) await gateway.start()
      } else if (gateway.address() !== null) {
        await gateway.stop()
      }
    } catch (error) {
      logger.warn?.(`[my-model-hub] 本机 API 状态同步失败：${error?.message ?? error}`)
    }
  }

  const api = createApi({ store, catalog, logs, version, onSettingsChanged })
  const apiHandler = createApiHandler(api, API_PREFIX)

  let admittedConnection
  ctx.inject(['connection'], scoped => {
    scoped.effect(() => {
      admittedConnection = typeof scoped.get === 'function' ? scoped.get('connection') : undefined
      return () => { admittedConnection = undefined }
    }, 'my-model-hub: connection trust')
  })
  const fence = connectionAdmissionView(() => admittedConnection ?? (typeof ctx.get === 'function' ? ctx.get('connection') : undefined))

  ctx.inject(['webServer'], scoped => {
    const server = scoped.webServer
    scoped.effect(() => server.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      handler: async (req, res, peer) => {
        const rejection = rejectionFor(req, fence, decision => {
          logger.warn?.(`[my-model-hub] 拒绝了一个管理请求（${decision.source}/${decision.reason}）。`)
        }, peer)
        if (rejection !== undefined) {
          res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
          return
        }
        await apiHandler(req, res)
      },
    }), 'my-model-hub: api routes')
  })

  ctx.effect(() => () => { void gateway.stop() }, 'my-model-hub: gateway')

  return { store, catalog, router, gateway, logs, updateSettings: onSettingsChanged }
}

export default { name, inject, apply, version }
