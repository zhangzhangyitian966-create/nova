/**
 * 模型目录：免费清单（10 分钟缓存）、自有渠道、备用链。
 * 所有 id 全限定：kilo/<m>、<provider>/<m>、chain/<id>。
 */
import { parseModelCatalog } from './openai.js'

const CACHE_TTL_MS = 10 * 60 * 1000
const LISTING_TIMEOUT_MS = 20000

export function parseModelRef (ref) {
  if (typeof ref !== 'string') return undefined
  const index = ref.indexOf('/')
  if (index <= 0 || index === ref.length - 1) return undefined
  return { prefix: ref.slice(0, index), rest: ref.slice(index + 1) }
}

export function createCatalog (store, { fetchImpl = globalThis.fetch } = {}) {
  let freeModels = []
  let freeFetchedAt = 0
  let freeWarning = ''
  let refreshing = null

  async function refreshKilo ({ force = false } = {}) {
    if (!force && freeFetchedAt > 0 && Date.now() - freeFetchedAt < CACHE_TTL_MS) {
      return { models: freeModels, cached: true, warning: freeWarning }
    }
    if (refreshing) return refreshing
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
        if (!response.ok) throw new Error(`免费清单接口返回 HTTP ${response.status}`)
        let payload
        try { payload = JSON.parse(text) } catch { throw new Error('免费清单接口返回的内容不是合法 JSON') }
        freeModels = parseModelCatalog(payload)
        freeFetchedAt = Date.now()
        freeWarning = freeModels.length === 0 ? '上游没有返回任何免费模型。' : ''
        return { models: freeModels, cached: false, warning: freeWarning }
      } catch (error) {
        freeWarning = `免费清单暂时无法更新（${error?.message ?? error}），显示的是上一次的结果。`
        return { models: freeModels, cached: true, warning: freeWarning }
      } finally {
        clearTimeout(timer)
        refreshing = null
      }
    })()
    return refreshing
  }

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

  function targetFor (ref) {
    const parsed = parseModelRef(ref)
    if (!parsed) return undefined
    const settings = store.get()
    if (parsed.prefix === 'kilo') {
      const known = freeModels.find(m => m.id === parsed.rest)
      return {
        kind: 'kilo',
        model: parsed.rest,
        baseUrl: settings.kiloBaseUrl.replace(/\/+$/, ''),
        apiKey: '',
        displayName: known?.name ?? parsed.rest,
        contextWindow: known?.contextWindow ?? 0,
        maxTokens: known?.maxTokens ?? 0,
      }
    }
    if (parsed.prefix === 'chain') {
      const chain = settings.chains.find(c => c.id === parsed.rest)
      return chain ? { kind: 'chain', chain, displayName: chain.name } : undefined
    }
    const provider = settings.providers.find(p => p.id === parsed.prefix)
    if (!provider) return undefined
    const model = provider.models.find(m => m.id === parsed.rest)
    if (!model) return undefined
    return {
      kind: 'provider', provider, model,
      baseUrl: provider.baseUrl.replace(/\/+$/, ''),
      apiKey: provider.apiKey,
      displayName: `${provider.name} · ${model.name}`,
      contextWindow: 0,
      maxTokens: 0,
    }
  }

  /** 链按顺序展开；普通模型只有一个候选。 */
  function resolveCandidates (ref) {
    const target = targetFor(ref)
    if (!target) return []
    if (target.kind !== 'chain') return [target]
    const candidates = []
    for (const member of target.chain.models) {
      const resolved = targetFor(member)
      if (resolved && resolved.kind !== 'chain') candidates.push(resolved)
    }
    return candidates
  }

  /** 用 GET /models 测连通性，不产生生成费用。 */
  async function testProvider (id) {
    const provider = store.get().providers.find(p => p.id === id)
    if (!provider) return { ok: false, message: '找不到这个渠道。', code: 'NOT_FOUND' }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), LISTING_TIMEOUT_MS)
    timer.unref?.()
    try {
      const headers = { accept: 'application/json' }
      if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`
      const response = await fetchImpl(`${provider.baseUrl.replace(/\/+$/, '')}/models`, { headers, signal: controller.signal })
      const text = await response.text()
      if (!response.ok) {
        const code = response.status === 401 || response.status === 403 ? 'AUTH_FAILED'
          : (response.status === 404 ? 'MODEL_UNAVAILABLE' : 'UPSTREAM_ERROR')
        return { ok: false, message: `上游返回 HTTP ${response.status}`, code, status: response.status }
      }
      let payload
      try { payload = JSON.parse(text) } catch { return { ok: false, message: '上游返回的内容不是合法 JSON', code: 'UPSTREAM_ERROR' } }
      const count = Array.isArray(payload?.data) ? payload.data.length : 0
      return { ok: true, message: `连接正常，上游返回 ${count} 个模型。`, code: 'OK', modelCount: count }
    } catch (error) {
      return { ok: false, message: `无法连接：${error?.message ?? error}`, code: 'TRANSPORT_ERROR' }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    refreshKilo, listModels, targetFor, resolveCandidates, testProvider,
    freeModels: () => freeModels,
    freeStatus: () => ({ fetchedAt: freeFetchedAt, warning: freeWarning, count: freeModels.length }),
  }
}
