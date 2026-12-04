export const PROVIDER_ROUTE = 'my-model-hub'

/** Structurally compatible with DSH LlmAdapter; no pinned host import is required. */
export function createAdapter({ catalog, router, logger }) {
  return {
    providerInfo(provider) {
      return { id: provider, name: '我的模型中心' }
    },
    providerRetryPolicy() {
      // DSH's outer retry loop owns policy; router handles pre-content fallback.
      return undefined
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(provider, model, image) {
      return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
    },
    async listModels() {
      const models = await catalog.listModels()
      return models.map(model => ({
        provider: PROVIDER_ROUTE,
        id: model.id || model.ref,
        name: model.name || model.id,
        ...(model.description ? { description: model.description } : {}),
        // v1 projects durable images to text placeholders; never advertise vision yet.
        inputModalities: ['text'],
        ...(model.supportsTools === false ? {} : {}),
      }))
    },
    async resolveModel(provider, model, signal) {
      const candidates = catalog.resolveCandidates(model)
      const target = candidates[0]
      const rows = await catalog.listModels().catch(() => [])
      const row = rows.find(item => (item.id || item.ref) === model)
      return {
        provider,
        id: model,
        name: row?.name || target?.name || model,
        ...(row?.contextWindow ? { context: { contextWindow: row.contextWindow } } : {}),
        defaultMaxTokens: row?.maxTokens || 16384,
        inputModalities: ['text'],
      }
    },
    prepareCall(provider, model, signal) {
      // Validate early; actual configuration is captured per upstream attempt.
      catalog.resolveCandidates(model)
      return Promise.resolve({
        model: { provider, id: model, name: model },
        stream: options => this.stream(options),
      })
    },
    stream(options) {
      return router.stream(options)
    },
  }
}
