/**
 * The model catalogue.
 *
 * One provider route (`my-model-hub`) carries every model the plugin offers,
 * and each model id is fully qualified so the harness picker can tell them
 * apart:
 *
 * - `kilo/<model>`      — a free model from the public gateway;
 * - `<provider>/<model>` — a model behind the user's own API key;
 * - `chain/<id>`        — a fallback chain, expanded at request time.
 *
 * The free list is cached for ten minutes and refreshed on demand. A failed
 * refresh keeps the previous list — a transient network error must not empty
 * the picker — and records a warning the page shows.
 */

import { parseModelCatalog } from './openai.js'

/** How long a fetched free list stays fresh. */
const CACHE_TTL_MS = 10 * 60 * 1000

/** How long one listing request may take. */
const LISTING_TIMEOUT_MS = 20000

/** Split a qualified model id into its prefix and the rest. */
export function parseModelRef (ref) {
  if (typeof ref !== 'string') return undefined
  const index = ref.indexOf('/')
  if (index <= 0) return undefined
  const prefix = ref.slice(0, index)
  const rest = ref.slice(index + 1)
  if (rest === '') return undefined
  return { prefix, rest }
}

/**
 * Create the catalogue.
 *
 * `fetchImpl` exists so the tests can answer the listing without a network.
 */
export function createCatalog (store, { fetchImpl = globalThis.fetch } = {}) {
  let freeModels = []
  let freeFetchedAt = 0
  let freeWarning = ''
  let refreshing = null

  async function refreshKilo ({ force = false } = {}) {
    if (!force && freeFetchedAt > 0 && Date.now() - freeFetchedAt < CACHE_TTL_MS) {
      return { models: freeModels, cached: true, warning: freeWarning }
    }
    if (refreshing !== null) return refreshing
    refreshing = (async () => {
      const settings = store.get()
      if (settings.kiloEnabled === false) {
        freeModels = []
        freeFetchedAt = Date.now()
        freeWarning = ''
        return { models: freeModels, cached: false, warning: freeWarning }
      }
      const url = `${settings.kiloBaseUrl.replace(/\/+$/, '')}/models`
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), LISTING_TIMEOUT_MS)
      timer.unref?.()
      try {
        const response = await fetchImpl(url, {
          headers: { accept: 'application/json', 'http-referer': 'https://kilo.ai/', 'x-title': 'My Model Hub' },
          signal: controller.signal,
        })
        const text = await response.text()
        if (!response.ok) {
          throw new Error(`免费清单接口返回 HTTP ${response.status}`)
        }
        let payload
        try {
          payload = JSON.parse(text)
        } catch {
          throw new Error('免费清单接口返回的内容不是合法 JSON')
        }
        freeModels = parseModelCatalog(payload)
        freeFetchedAt = Date.now()
        freeWarning = freeModels.length === 0 ? '上游没有返回任何免费模型。' : ''
        return { models: freeModels, cached: false, warning: freeWarning }
      } catch (error) {
        // Keep the previous list; the picker stays usable while upstream is down.
        freeWarning = `免费清单暂时无法更新（${error?.message ?? error}），显示的是上一次的结果。`
        return { models: freeModels, cached: true, warning: freeWarning }
      } finally {
        clearTimeout(timer)
        refreshing = null
      }
    })()
    return refreshing
  }

  /** Every model the plugin currently offers, with display names. */
  function listModels () {
    const settings = store.get()
    const models = []
    for (const model of freeModels) {
      models.push({
        id: `kilo/${model.id}`,
        name: `免费 · ${model.name}`,
        description: model.description,
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        inputModalities: ['text'],
        supportsTools: model.supportsTools,
        mayTrainOnYourPrompts: model.mayTrainOnYourPrompts,
      })
    }
    for (const provider of settings.providers) {
      for (const model of provider.models) {
        models.push({
          id: `${provider.id}/${model.id}`,
          name: `${provider.name} · ${model.name}`,
          description: '',
          contextWindow: 0,
          maxTokens: 0,
          inputModalities: ['text'],
          supportsTools: true,
          mayTrainOnYourPrompts: false,
        })
      }
    }
    for (const chain of settings.chains) {
      models.push({
        id: `chain/${chain.id}`,
        name: `备用链 · ${chain.name}`,
        description: chain.models.join(' → '),
        contextWindow: 0,
        maxTokens: 0,
        inputModalities: ['text'],
        supportsTools: true,
        mayTrainOnYourPrompts: false,
      })
    }
    return models
  }

  /**
   * Resolve a qualified model id to the concrete upstream target.
   *
   * Returns `undefined` when the model is unknown — except for free models,
   * which stay routable even when the listing could not be refreshed.
   */
  function targetFor (ref) {
    const parsed = parseModelRef(ref)
    if (parsed === undefined) return undefined
    const settings = store.get()
    if (parsed.prefix === 'kilo') {
      const known = freeModels.find(model => model.id === parsed.rest)
      return {
        kind: 'kilo',
        model: parsed.rest,
        baseUrl: settings.kiloBaseUrl.replace(/\/+$/, ''),
        apiKey: '',
        known: known !== undefined,
        displayName: known?.name ?? parsed.rest,
        contextWindow: known?.contextWindow ?? 0,
        maxTokens: known?.maxTokens ?? 0,
      }
    }
    if (parsed.prefix === 'chain') {
      const chain = settings.chains.find(item => item.id === parsed.rest)
      if (chain === undefined) return undefined
      return { kind: 'chain', chain, displayName: chain.name }
    }
    const provider = settings.providers.find(item => item.id === parsed.prefix)
    if (provider === undefined) return undefined
    const model = provider.models.find(item => item.id === parsed.rest)
    if (model === undefined) return undefined
    return {
      kind: 'provider',
      provider,
      model,
      baseUrl: provider.baseUrl.replace(/\/+$/, ''),
      apiKey: provider.apiKey,
      displayName: `${provider.name} · ${model.name}`,
      contextWindow: 0,
      maxTokens: 0,
    }
  }

  /**
   * Expand a model reference into the ordered list of candidates to try.
   *
   * A plain model yields one candidate; a chain yields its members in order.
   */
  function resolveCandidates (ref) {
    const target = targetFor(ref)
    if (target === undefined) return []
    if (target.kind !== 'chain') return [target]
    const candidates = []
    for (const member of target.chain.models) {
      const resolved = targetFor(member)
      if (resolved !== undefined && resolved.kind !== 'chain') candidates.push(resolved)
    }
    return candidates
  }

  /**
   * Check one of the user's own channels by listing its models.
   *
   * Listing is free of charge, so this is the cheapest way to tell a wrong key
   * from a wrong address.
   */
  async function testProvider (id) {
    const settings = store.get()
    const provider = settings.providers.find(item => item.id === id)
    if (provider === undefined) {
      return { ok: false, message: '找不到这个渠道。', code: 'NOT_FOUND' }
    }
    const url = `${provider.baseUrl.replace(/\/+$/, '')}/models`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), LISTING_TIMEOUT_MS)
    timer.unref?.()
    try {
      const headers = { accept: 'application/json' }
      if (provider.apiKey !== '') headers.authorization = `Bearer ${provider.apiKey}`
      const response = await fetchImpl(url, { headers, signal: controller.signal })
      const text = await response.text()
      if (!response.ok) {
        const code = response.status === 401 || response.status === 403
          ? 'AUTH_FAILED'
          : (response.status === 404 ? 'MODEL_UNAVAILABLE' : 'UPSTREAM_ERROR')
        return { ok: false, message: `上游返回 HTTP ${response.status}`, code, status: response.status }
      }
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        return { ok: false, message: '上游返回的内容不是合法 JSON', code: 'UPSTREAM_ERROR' }
      }
      const count = Array.isArray(payload?.data) ? payload.data.length : 0
      return { ok: true, message: `连接正常，上游返回 ${count} 个模型。`, code: 'OK', modelCount: count }
    } catch (error) {
      return { ok: false, message: `无法连接：${error?.message ?? error}`, code: 'TRANSPORT_ERROR' }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    refreshKilo,
    listModels,
    targetFor,
    resolveCandidates,
    testProvider,
    /** Read-only view of the free list, for the settings page. */
    freeModels () {
      return freeModels
    },
    freeStatus () {
      return { fetchedAt: freeFetchedAt, warning: freeWarning, count: freeModels.length }
    },
  }
}
