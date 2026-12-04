import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SETTINGS_FILE = 'settings.json'
const ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/
const SECRET_KEYS = new Set(['apikey', 'authorization', 'credential', 'credentials', 'forwardkey', 'managementkey', 'gatewaykey', 'secret', 'token'])

export function defaultSettings() {
  return {
    kiloEnabled: true,
    kiloBaseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    requestTimeoutMs: 180000,
    defaultMaxTokens: 16384,
    providers: [],
    chains: [],
    gatewayEnabled: false,
    gatewayHost: '127.0.0.1',
    gatewayPort: 18910,
    gatewayKey: '',
    logLimit: 200,
  }
}

function text(value, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function modelsOf(input) {
  if (!Array.isArray(input)) return []
  const seen = new Set()
  const models = []
  for (const row of input) {
    const id = text(typeof row === 'string' ? row : row?.id, 240)
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({ id, name: text(row?.name, 240) || id })
  }
  return models
}

export function normalizeSettings(input = {}, previous = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('配置必须是对象')
  const base = { ...defaultSettings(), ...previous, ...input }
  if (typeof base.kiloEnabled !== 'boolean') throw new Error('免费渠道开关无效')
  if (typeof base.gatewayEnabled !== 'boolean') throw new Error('网关开关无效')
  if (!['127.0.0.1', '::1'].includes(base.gatewayHost)) throw new Error('本机网关只允许监听 127.0.0.1 或 ::1')
  const port = Number(base.gatewayPort)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('网关端口必须是 1024–65535 的整数')
  const timeout = Number(base.requestTimeoutMs)
  if (!Number.isInteger(timeout) || timeout < 10000 || timeout > 600000) throw new Error('请求超时必须在 10–600 秒之间')
  const maxTokens = Number(base.defaultMaxTokens)
  if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 131072) throw new Error('默认输出上限必须在 256–131072 之间')
  const logLimit = Number(base.logLimit)
  if (!Number.isInteger(logLimit) || logLimit < 20 || logLimit > 1000) throw new Error('日志保留数量必须在 20–1000 之间')
  const kiloBaseUrl = text(base.kiloBaseUrl, 500).replace(/\/+$/, '')
  if (base.kiloEnabled) assertHttpUrl(kiloBaseUrl, '免费模型 API 地址')

  const providerIds = new Set()
  const providers = (Array.isArray(base.providers) ? base.providers : []).map(row => {
    const id = text(row?.id, 48)
    if (!ID_RE.test(id)) throw new Error(`渠道 ID「${id}」无效：需为 2–48 位小写字母、数字、_ 或 -`)
    if (providerIds.has(id)) throw new Error(`渠道 ID「${id}」重复`)
    providerIds.add(id)
    const baseUrl = text(row?.baseUrl, 500).replace(/\/+$/, '')
    assertHttpUrl(baseUrl, `渠道 ${id} 的 API 地址`)
    const oldKey = previous.providers?.find(item => item.id === id)?.apiKey
    const apiKey = typeof row?.apiKey === 'string' && row.apiKey !== '' ? row.apiKey.trim() : (oldKey || '')
    if (apiKey.length > 4096) throw new Error(`渠道 ${id} 的 API Key 过长`)
    return {
      id,
      name: text(row?.name, 100) || id,
      baseUrl,
      apiKey,
      enabled: row?.enabled !== false,
      models: modelsOf(row?.models),
    }
  })

  const chainIds = new Set()
  const chains = (Array.isArray(base.chains) ? base.chains : []).map(row => {
    const id = text(row?.id, 48)
    if (!ID_RE.test(id)) throw new Error(`备用链 ID「${id}」无效`)
    if (chainIds.has(id)) throw new Error(`备用链 ID「${id}」重复`)
    chainIds.add(id)
    const models = Array.isArray(row?.models) ? row.models.map(item => text(item, 300)).filter(Boolean) : []
    if (models.length < 2 || models.length > 20) throw new Error(`备用链 ${id} 必须包含 2–20 个模型`)
    if (new Set(models).size !== models.length) throw new Error(`备用链 ${id} 中存在重复模型`)
    for (const model of models) parseModelRef(model)
    return { id, name: text(row?.name, 100) || id, enabled: row?.enabled !== false, models }
  })

  return {
    kiloEnabled: base.kiloEnabled,
    kiloBaseUrl,
    requestTimeoutMs: timeout,
    defaultMaxTokens: maxTokens,
    providers,
    chains,
    gatewayEnabled: base.gatewayEnabled,
    gatewayHost: base.gatewayHost,
    gatewayPort: port,
    gatewayKey: typeof base.gatewayKey === 'string' ? base.gatewayKey : '',
    logLimit,
  }
}

function assertHttpUrl(value, label) {
  let url
  try { url = new URL(value) } catch { throw new Error(`${label}不是有效 URL`) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label}必须是不带账号、查询参数和锚点的 http(s) 地址`)
  }
}

export function parseModelRef(ref) {
  const value = text(ref, 300)
  const slash = value.indexOf('/')
  if (slash < 1 || slash === value.length - 1) throw new Error(`模型引用「${value}」应为「渠道/模型」`)
  const provider = value.slice(0, slash)
  if (!['kilo', 'chain', ...Array.from({ length: 0 })].includes(provider) && !ID_RE.test(provider)) {
    throw new Error(`模型引用「${value}」的渠道无效`)
  }
  return { provider, model: value.slice(slash + 1) }
}

export function publicSettings(settings) {
  if (Array.isArray(settings)) return settings.map(publicSettings)
  if (settings && typeof settings === 'object') {
    const out = {}
    for (const [key, value] of Object.entries(settings)) {
      if (key === 'apiKey') {
        out.hasKey = typeof value === 'string' && value.length > 0
        out.keyHint = typeof value === 'string' && value.length >= 4 ? value.slice(-4) : ''
        continue
      }
      if (SECRET_KEYS.has(key.toLowerCase())) continue
      out[key] = publicSettings(value)
    }
    return out
  }
  return settings
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
    try { fs.chmodSync(file, 0o600) } catch { /* Windows has no POSIX modes. */ }
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { force: true })
  }
}

export function createStore(options = {}) {
  const dataDir = options.dataDir || process.env.MY_MODEL_HUB_HOME || path.join(os.homedir(), '.my-model-hub')
  const file = path.join(dataDir, SETTINGS_FILE)
  let current = defaultSettings()
  if (fs.existsSync(file)) {
    let parsed
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
      throw new Error(`无法读取 ${file}：文件可能已损坏。请先备份该文件，再修复或移走它；为避免丢失密钥，插件不会自动覆盖。原始错误：${error.message}`)
    }
    current = normalizeSettings(parsed)
  } else {
    current.gatewayKey = `mmh_${crypto.randomBytes(24).toString('hex')}`
    atomicWrite(file, JSON.stringify(current, null, 2))
  }

  function persist(next) {
    const normalized = normalizeSettings(next, current)
    if (!normalized.gatewayKey) normalized.gatewayKey = current.gatewayKey || `mmh_${crypto.randomBytes(24).toString('hex')}`
    atomicWrite(file, `${JSON.stringify(normalized, null, 2)}\n`)
    current = normalized
    return current
  }

  return {
    dataDir,
    file,
    get: () => current,
    publicView: () => publicSettings(current),
    update: async patch => persist({ ...current, ...patch }),
    ensureGatewayKey: () => {
      if (!current.gatewayKey) persist({ ...current })
      return current.gatewayKey
    },
    rotateGatewayKey: () => {
      current.gatewayKey = `mmh_${crypto.randomBytes(24).toString('hex')}`
      persist(current)
      return current.gatewayKey
    },
    authorizeGateway(header) {
      const expected = `Bearer ${current.gatewayKey}`
      return typeof header === 'string' && header.length === expected.length && crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected))
    },
    provider(id) { return current.providers.find(row => row.id === id && row.enabled) },
  }
}
