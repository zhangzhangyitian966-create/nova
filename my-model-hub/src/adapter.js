/**
 * The harness adapter.
 *
 * DSH talks to providers through one adapter interface; this file implements
 * it for the plugin's single provider route (`my-model-hub`). Every model —
 * free, the user's own channel, a fallback chain — is served by this one
 * adapter, so the harness sees one provider with many models.
 *
 * The metadata this adapter returns is validated by the harness before it is
 * shown. Two rules from that validation shape the code:
 *
 * - `context` may only carry `contextWindow`; an output-token limit belongs
 *   in `defaultMaxTokens`, not in `context`;
 * - `provider` and `id` must be exactly the ones that were asked for.
 *
 * Getting either wrong does not produce a visible error — the harness hides
 * the whole provider group, and the model simply never appears in the picker.
 */

import { PROVIDER_ROUTE } from './store.js'

/**
 * Create the adapter.
 *
 * `catalog` supplies the model list and the fallback expansion; `router`
 * performs the request.
 */
export function createAdapter ({ catalog, router } = {}) {
  return {
    /** Display metadata for our one provider route. */
    providerInfo (provider) {
      if (provider !== PROVIDER_ROUTE) {
        throw new Error(`未知的提供方路由：${provider}`)
      }
      return { id: PROVIDER_ROUTE, name: '我的模型中心' }
    },

    /** We have no provider-specific retry policy; the defaults are fine. */
    providerRetryPolicy () {
      return undefined
    },

    /** No image pricing: the first version is text-only. */
    imageRequestPricing () {
      return undefined
    },

    /** No image target: the first version is text-only. */
    imageRequestTarget () {
      return undefined
    },

    /** Every model the plugin currently offers. */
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

    /** Exact metadata for one model id. */
    async resolveModel (provider, model) {
      if (provider !== PROVIDER_ROUTE) {
        throw new Error(`未知的提供方路由：${provider}`)
      }
      const known = catalog.listModels().find(item => item.id === model)
      if (known === undefined) {
        throw new Error(`找不到模型「${model}」，请刷新模型列表。`)
      }
      const info = {
        provider: PROVIDER_ROUTE,
        id: model,
        name: known.name,
        inputModalities: ['text'],
      }
      if (known.description !== '') info.description = known.description
      if (known.contextWindow > 0) info.context = { contextWindow: known.contextWindow }
      if (known.maxTokens > 0) info.defaultMaxTokens = known.maxTokens
      return info
    },

    /**
     * Bind the model metadata and the eventual call to one generation.
     *
     * Resolving the candidates up front means a stale chain is reported
     * before the request leaves, instead of halfway through the answer.
     */
    async prepareCall (provider, model, signal) {
      if (provider !== PROVIDER_ROUTE) {
        throw new Error(`未知的提供方路由：${provider}`)
      }
      const info = await this.resolveModel(provider, model)
      const candidates = catalog.resolveCandidates(model)
      if (candidates.length === 0) {
        throw new Error(`模型「${model}」没有可用的目标，请检查模型列表。`)
      }
      return {
        model: info,
        stream: (options) => router.stream({ ...options, provider, model }),
      }
    },

    /** Stream one call. */
    async * stream (options) {
      yield * router.stream(options)
    },
  }
}
