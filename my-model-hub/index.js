/**
 * 我的模型中心 —— DeepSeek Harness 插件入口。
 *
 * 这个插件在 dsh 里注册一个提供方（`my-model-hub`），并把三类模型合并到
 * 同一个模型选择器里：
 *
 * - **免费模型**：来自公共网关的免费池，免密钥；
 * - **自有渠道**：用户自己的 API Key 与地址；
 * - **备用链**：一组模型按顺序兜底，前一个失败就换下一个。
 *
 * 另外附带两个本机能力：用量统计，以及一个只监听 127.0.0.1 的
 * OpenAI 兼容接口，方便其它工具复用这里的模型。
 *
 * 安全边界写在代码里，不只写在文档里：
 *
 * - API Key 只写进本机的 0600 配置文件，永远不会回显到页面；
 * - 管理接口挂在一个比内核 `/api` 更长的前缀下，因此自己实现了一层信任
 *   栅栏（见 src/trust.js）；
 * - 本机接口只绑定回环地址，默认关闭，且每次请求都要带生成的密钥。
 */

import { createAdapter } from './src/adapter.js'
import { createApi, createApiHandler } from './src/http.js'
import { createCatalog } from './src/catalog.js'
import { createGateway } from './src/gateway.js'
import { createLogs } from './src/logs.js'
import { createRouter } from './src/router.js'
import { createStore, PROVIDER_ROUTE } from './src/store.js'
import { connectionAdmissionView, rejectionFor } from './src/trust.js'

export const name = 'my-model-hub'

/** 这个插件只需要模型服务；网页与管理接口都是可选的。 */
export const inject = ['llm']

/** 插件版本，和 package.json 保持一致。 */
export const version = '0.1.0'

/** 管理接口挂载点。 */
const API_PREFIX = '/api/my-model-hub'

/** 免费清单的刷新间隔。 */
const REFRESH_INTERVAL_MS = 10 * 60 * 1000

/**
 * 插件主体。
 *
 * @param ctx - dsh 插件上下文
 * @param config - 用户配置（本版本暂未使用，留给后续扩展）
 */
export function apply (ctx, config) {
  void config
  const logger = ctx.logger ?? console
  const store = createStore()
  const logs = createLogs({ dataDir: store.dataDir })
  const catalog = createCatalog(store)
  const router = createRouter({ store, catalog, logs })
  const adapter = createAdapter({ catalog, router })
  const gateway = createGateway({ store, router, catalog, logs })

  /** 读取配置；读坏时只报错，不覆盖用户文件。 */
  const storeReady = store.load().catch(error => {
    logger.warn?.(`[my-model-hub] ${error?.message ?? error}`)
    return store.get()
  })

  /** 通知宿主模型目录已更新。 */
  const notifyModels = () => {
    try {
      ctx.emit?.('llm/models-updated', PROVIDER_ROUTE)
    } catch {
      // 旧版宿主没有这个事件，模型目录会在下次打开时重建。
    }
  }

  /** 注册适配器。这一步失败会拖垮整个插件，所以放在 effect 里。 */
  ctx.effect(() => {
    const handle = ctx.llm.registerAdapter([PROVIDER_ROUTE], adapter)
    return () => handle()
  }, 'my-model-hub: adapter')

  /** 首次拉取免费清单，并在之后定时刷新。 */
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
    return () => {
      if (timer !== null) clearInterval(timer)
    }
  }, 'my-model-hub: free catalog')

  /** 设置变化后：刷新清单、通知目录、同步网关开关。 */
  const onSettingsChanged = async () => {
    try {
      await catalog.refreshKilo({ force: false })
    } catch {
      // 免费清单失败不影响设置本身。
    }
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

  /** 管理接口。 */
  const api = createApi({ store, catalog, logs, version, onSettingsChanged })
  const apiHandler = createApiHandler(api, API_PREFIX)

  /** 宿主的连接服务：用来做和内核一致的准入判断。 */
  let admittedConnection
  ctx.inject(['connection'], scoped => {
    scoped.effect(() => {
      admittedConnection = typeof scoped.get === 'function' ? scoped.get('connection') : undefined
      return () => { admittedConnection = undefined }
    }, 'my-model-hub: connection trust')
  })
  const fence = connectionAdmissionView(() => admittedConnection ?? (typeof ctx.get === 'function' ? ctx.get('connection') : undefined))

  /**
   * 挂载管理路由。
   *
   * `webServer` 可能不存在（无界面的组合），所以用 inject 挂一个 fiber，
   * 服务缺席时这里安静地等待，而不是让整个插件失效。
   */
  ctx.inject(['webServer'], scoped => {
    const server = scoped.webServer
    scoped.effect(() => server.register({
      kind: 'prefix',
      path: API_PREFIX,
      // 新版宿主会自己在进 handler 前完成鉴权；旧版不认识这个字段，会忽略它，
      // 由下面的信任栅栏接手。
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
    logger.info?.(`my-model-hub: 管理接口已挂载在 ${API_PREFIX}`)
  })

  /** 关闭时释放网关。 */
  ctx.effect(() => () => {
    void gateway.stop()
  }, 'my-model-hub: gateway')

  return { store, catalog, router, gateway, logs, updateSettings: onSettingsChanged }
}

export default { name, inject, apply, version }
