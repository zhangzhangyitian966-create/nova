import { parseModelCatalog, safeUpstreamError } from './openai.js'
import { parseModelRef } from './store.js'

export const KILO_ROUTE = 'kilo'
export const CHAIN_ROUTE = 'chain'

export function createCatalog(store, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  let kiloModels = []
  let lastSuccessAt = 0
  let lastError = ''
  let pendingRefresh

  async function refreshKilo({ force = false, signal } = {}) {
    const settings = store.get()
    if (!settings.kiloEnabled) {
      kiloModels = []
      return []
    }
    if (!force && lastSuccessAt && Date.now() - lastSuccessAt < 10 * 60 * 1000) return kiloModels
    if (pendingRefresh && !force) return pendingRefresh
    pendingRefresh = (async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 20000)
      timer.unref?.()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, { once: true })
      try {
        const response = await fetchImpl(`${settings.kiloBaseUrl}/models`, {
          method: 'GET',
          headers: { accept: 'application/json', 'http-referer': 'https://kilo.ai/', 'x-title': 'My Model Hub' },
          signal: controller.signal,
        })
        const text = await response.text()
        let payload
        try { payload = JSON.parse(text) } catch { payload = { error: { message: text.slice(0, 300) } } }
        if (!response.ok) throw safeUpstreamError(response.status, payload, settings.kiloBaseUrl)
        kiloModels = parseModelCatalog(payload)
        lastSuccessAt = Date.now()
        lastError = ''
        return kiloModels
      } catch (error) {
        if (error.status) {
          lastError = `免费模型清单刷新失败：${error.message}`
          throw error
        }
        lastError = '免费模型清单刷新失败：无法连接上游。请检查网络或代理设置；已保留上次成功获取的列表。'
        const wrapped = new Error(lastError)
        wrapped.code = 'CATALOG_NETWORK'
        throw wrapped
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        pendingRefresh = undefined
      }
    })()
    return pendingRefresh
  }

  function ownModels() {
    const rows = []
    for (const provider of store.get().providers) {
      if (!provider.enabled) continue
      for (const model of provider.models) {
        rows.push({
          ref: `${provider.id}/${model.id}`,
          provider: provider.id,
          id: `${provider.id}/${model.id}`,
          upstreamModel: model.id,
          name: `${provider.name} · ${model.name}`,
          description: '自有 OpenAI 兼容渠道',
          owned: true,
        })
      }
    }
    return rows
  }

  async function listModels() {
    const rows = []
    const settings = store.get()
    if (settings.kiloEnabled) {
      if (!kiloModels.length && !pendingRefresh) {
        try { await refreshKilo() } catch { /* stale catalog and warning remain available */ }
      }
      rows.push(...kiloModels.map(model => ({
        ...model,
        id: `${KILO_ROUTE}/${model.id}`,
        upstreamModel: model.id,
        ref: `${KILO_ROUTE}/${model.id}`,
        provider: KILO_ROUTE,
        name: `免费 · ${model.name}`,
        description: model.mayTrainOnYourPrompts ? '免费公共池：提示词可能被上游记录，请勿发送敏感内容' : '无需 API Key；可用性取决于当前网络与上游',
      })))
    }
    rows.push(...ownModels())
    for (const chain of settings.chains) {
      if (!chain.enabled) continue
      rows.push({
        ref: `${CHAIN_ROUTE}/${chain.id}`,
        provider: CHAIN_ROUTE,
        id: `${CHAIN_ROUTE}/${chain.id}`,
        upstreamModel: chain.id,
        name: `备用链 · ${chain.name}`,
        description: `按顺序尝试 ${chain.models.join(' → ')}`,
        chain: true,
      })
    }
    return rows
  }

  function targetFor(ref) {
    const { provider, model } = parseModelRef(ref)
    if (provider === KILO_ROUTE) {
      const known = kiloModels.find(row => row.id === model)
      return { ref, provider, model, name: known?.name || model, baseUrl: store.get().kiloBaseUrl, apiKey: '', free: true, meta: known || { id: model } }
    }
    const config = store.provider(provider)
    if (!config) throw new Error(`渠道「${provider}」未配置、不存在或已停用`)
    const known = config.models.find(row => row.id === model)
    if (!known) throw new Error(`模型「${model}」不在渠道 ${provider} 的列表中；请先在设置中添加`)
    return { ref, provider, model, name: known.name, baseUrl: config.baseUrl, apiKey: config.apiKey, free: false, meta: known }
  }

  function resolveCandidates(ref) {
    const parsed = parseModelRef(ref)
    if (parsed.provider === CHAIN_ROUTE) {
      const chain = store.get().chains.find(row => row.id === parsed.model && row.enabled)
      if (!chain) throw new Error(`备用链「${parsed.model}」不存在或已停用`)
      return chain.models.map(targetFor)
    }
    return [targetFor(ref)]
  }

  async function testProvider(id) {
    const provider = store.provider(id)
    if (!provider) throw new Error('渠道不存在或已停用')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    try {
      const response = await fetchImpl(`${provider.baseUrl}/models`, {
        method: 'GET',
        headers: { accept: 'application/json', ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}) },
        signal: controller.signal,
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw safeUpstreamError(response.status, payload, provider.baseUrl, provider.apiKey)
      const models = (Array.isArray(payload.data) ? payload.data : []).map(row => row.id).filter(id => typeof id === 'string')
      return { ok: true, models, message: `连接成功，发现 ${models.length} 个模型。此测试只读取模型列表，不产生对话费用。` }
    } catch (error) {
      if (error.status) throw error
      const wrapped = new Error('无法连接渠道，请检查 API 地址、网络和代理设置')
      wrapped.code = 'PROVIDER_CONNECT'
      throw wrapped
    } finally { clearTimeout(timer) }
  }

  return {
    refreshKilo,
    listModels,
    resolveCandidates,
    targetFor,
    testProvider,
    status: () => ({ kiloCount: kiloModels.length, lastSuccessAt, warning: lastError, refreshing: Boolean(pendingRefresh) }),
  }
}
