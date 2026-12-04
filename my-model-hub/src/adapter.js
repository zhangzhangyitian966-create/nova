/**
 * DSH LlmAdapter。
 * 注意：context 只接受 { contextWindow }；输出上限放 defaultMaxTokens；
 * provider/id 必须与请求一致。任一条不满足，宿主会隐藏整个 provider 分组。
 */
import { PROVIDER_ROUTE } from './store.js'

export function createAdapter ({ catalog, router } = {}) {
  return {
    providerInfo (provider) {
      if (provider !== PROVIDER_ROUTE) throw new Error(`未知的提供方路由：${provider}`)
      return { id: PROVIDER_ROUTE, name: '我的模型中心' }
    },
    providerRetryPolicy () { return undefined },
    imageRequestPricing () { return undefined },
    imageRequestTarget () { return undefined },

    async listModels (provider) {
      if (provider !== PROVIDER_ROUTE) return []
      return catalog.listModels().map(model => ({
        provider: PROVIDER_ROUTE,
        id: model.id,
        name: model.name,
        description: model.description,
        context: model.contextWindow > 0 ? { contextWindow: model.contextWindow } : undefined,
        defaultMaxTokens: model.maxTokens > 0 ? model.maxTokens : undefined,
        inputModalities: model.inputModalities,
      }))
    },

    async resolveModel (provider, model) {
      if (provider !== PROVIDER_ROUTE) throw new Error(`未知的提供方路由：${provider}`)
      const known = catalog.listModels().find(item => item.id === model)
      if (!known) throw new Error(`找不到模型「${model}」，请刷新模型列表。`)
      const info = {
        provider: PROVIDER_ROUTE,
        id: model,
        name: known.name,
        inputModalities: ['text'],
      }
      if (known.description) info.description = known.description
      if (known.contextWindow > 0) info.context = { contextWindow: known.contextWindow }
      if (known.maxTokens > 0) info.defaultMaxTokens = known.maxTokens
      return info
    },

    async prepareCall (provider, model) {
      if (provider !== PROVIDER_ROUTE) throw new Error(`未知的提供方路由：${provider}`)
      const info = await this.resolveModel(provider, model)
      if (catalog.resolveCandidates(model).length === 0) {
        throw new Error(`模型「${model}」没有可用的目标，请检查模型列表。`)
      }
      return {
        model: info,
        stream: options => router.stream({ ...options, provider, model }),
      }
    },

    async * stream (options) {
      yield * router.stream(options)
    },
  }
}
