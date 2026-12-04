/**
 * 配置存储：渠道、备用链、网关开关与密钥。
 * 配置文件 0600 原子写入；损坏时只报错，不静默覆盖。
 * publicSettings() 会把所有密钥替换成 { hasKey, keyHint }，永不回显原文。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export const PROVIDER_ROUTE = 'my-model-hub'

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1'])
const SECRET_KEYS = new Set(['apiKey', 'gatewayKey', 'token', 'secret', 'password'])

export function defaultSettings () {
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

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

function clampInt (value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function normalizeProvider (input, previous) {
  if (!isPlainObject(input)) return undefined
  const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : ''
  if (!ID_PATTERN.test(id)) return undefined
  const prior = previous?.providers?.find(item => item?.id === id)
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : ''
  if (!/^https?:\/\//i.test(baseUrl)) return undefined
  // 空 Key = 保留已保存的 Key（浏览器从未拿到原文）。
  const apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() !== ''
    ? input.apiKey.trim()
    : (typeof prior?.apiKey === 'string' ? prior.apiKey : '')
  const models = Array.isArray(input.models)
    ? input.models.map(model => {
      if (typeof model === 'string') return { id: model.trim(), name: model.trim() }
      if (!isPlainObject(model)) return undefined
      const modelId = typeof model.id === 'string' ? model.id.trim() : ''
      if (modelId === '') return undefined
      return { id: modelId, name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : modelId }
    }).filter(Boolean)
    : []
  return {
    id,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : id,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    models,
  }
}

function normalizeChain (input, previous) {
  if (!isPlainObject(input)) return undefined
  const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : ''
  if (!ID_PATTERN.test(id)) return undefined
  const prior = previous?.chains?.find(item => item?.id === id)
  const models = Array.isArray(input.models)
    ? [...new Set(input.models.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()))]
    : (Array.isArray(prior?.models) ? [...prior.models] : [])
  if (models.length < 2 || models.length > 20) return undefined
  return {
    id,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : id,
    models,
  }
}

/** 校验外部输入；非法条目丢弃而不是半应用。 */
export function normalizeSettings (input, previous = defaultSettings()) {
  const source = isPlainObject(input) ? input : {}
  const merged = { ...defaultSettings(), ...previous }
  const settings = { ...defaultSettings() }

  settings.kiloEnabled = source.kiloEnabled === undefined ? merged.kiloEnabled === true : source.kiloEnabled === true
  settings.kiloBaseUrl = typeof source.kiloBaseUrl === 'string' && /^https?:\/\//i.test(source.kiloBaseUrl.trim())
    ? source.kiloBaseUrl.trim().replace(/\/+$/, '')
    : merged.kiloBaseUrl
  settings.requestTimeoutMs = clampInt(source.requestTimeoutMs, merged.requestTimeoutMs, 10000, 600000)
  settings.defaultMaxTokens = clampInt(source.defaultMaxTokens, merged.defaultMaxTokens, 256, 262144)

  if (Array.isArray(source.providers)) {
    const seen = new Set()
    settings.providers = source.providers.map(p => normalizeProvider(p, previous)).filter(p => {
      if (p === undefined || seen.has(p.id)) return false
      seen.add(p.id)
      return true
    })
  } else {
    settings.providers = Array.isArray(merged.providers) ? merged.providers : []
  }

  if (Array.isArray(source.chains)) {
    const seen = new Set()
    settings.chains = source.chains.map(c => normalizeChain(c, previous)).filter(c => {
      if (c === undefined || seen.has(c.id)) return false
      seen.add(c.id)
      return true
    })
  } else {
    settings.chains = Array.isArray(merged.chains) ? merged.chains : []
  }

  settings.gatewayEnabled = source.gatewayEnabled === undefined ? merged.gatewayEnabled === true : source.gatewayEnabled === true
  settings.gatewayHost = LOOPBACK_HOSTS.has(source.gatewayHost) ? source.gatewayHost : merged.gatewayHost
  settings.gatewayPort = clampInt(source.gatewayPort, merged.gatewayPort, 1024, 65535)
  settings.gatewayKey = typeof source.gatewayKey === 'string' && source.gatewayKey.trim() ? source.gatewayKey.trim() : merged.gatewayKey
  settings.logLimit = clampInt(source.logLimit, merged.logLimit, 20, 5000)
  return settings
}

function keyHint (value) {
  if (typeof value !== 'string' || value === '') return ''
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`
}

/** 生成可发给浏览器的安全设置视图。 */
export function publicSettings (settings) {
  const walk = value => {
    if (Array.isArray(value)) return value.map(walk)
    if (!isPlainObject(value)) return value
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEYS.has(key)) {
        out[key] = { hasKey: typeof item === 'string' && item !== '', keyHint: keyHint(item) }
      } else {
        out[key] = walk(item)
      }
    }
    return out
  }
  return walk(settings)
}

/** 数据目录：--data-dir > MY_MODEL_HUB_HOME > DSH_HOME/my-model-hub > ~/.my-model-hub。 */
export function resolveDataDir (explicit, env = process.env, argv = process.argv) {
  if (typeof explicit === 'string' && explicit.trim()) return path.resolve(explicit.trim())
  const index = argv.findIndex(item => item === '--data-dir' || item.startsWith('--data-dir='))
  if (index >= 0) {
    const raw = argv[index].includes('=') ? argv[index].slice('--data-dir='.length) : argv[index + 1]
    if (typeof raw === 'string' && raw.trim()) return path.resolve(raw.trim())
  }
  if (typeof env.MY_MODEL_HUB_HOME === 'string' && env.MY_MODEL_HUB_HOME.trim()) return path.resolve(env.MY_MODEL_HUB_HOME.trim())
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim()) return path.join(path.resolve(env.DSH_HOME.trim()), 'my-model-hub')
  return path.join(homedir(), '.my-model-hub')
}

export function createStore ({ dataDir } = {}) {
  const dir = resolveDataDir(dataDir)
  const settingsPath = path.join(dir, 'settings.json')
  let current = defaultSettings()

  async function writeAtomic (settings) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tempPath = `${settingsPath}.${process.pid}.tmp`
    await writeFile(tempPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
    await rename(tempPath, settingsPath)
    await chmod(settingsPath, 0o600).catch(() => {})
  }

  return {
    dataDir: dir,
    settingsPath,
    get () { return current },

    async load () {
      let raw
      try {
        raw = await readFile(settingsPath, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') { current = defaultSettings(); return current }
        throw new Error(`无法读取配置（${settingsPath}）：${error?.message ?? error}`)
      }
      try {
        current = normalizeSettings(JSON.parse(raw), defaultSettings())
      } catch (error) {
        throw new Error(`无法读取配置（${settingsPath}）：文件不是合法 JSON，已保留原文件，未覆盖。${error?.message ?? error}`)
      }
      return current
    },

    async update (patch) {
      current = normalizeSettings(patch, current)
      await writeAtomic(current)
      return current
    },

    async persist () { await writeAtomic(current); return current },

    async ensureGatewayKey () {
      if (current.gatewayKey) return current.gatewayKey
      current = { ...current, gatewayKey: `mmh_${randomBytes(24).toString('hex')}` }
      await writeAtomic(current)
      return current.gatewayKey
    },

    async rotateGatewayKey () {
      current = { ...current, gatewayKey: `mmh_${randomBytes(24).toString('hex')}` }
      await writeAtomic(current)
      return current.gatewayKey
    },

    authorizeGateway (header) {
      const expected = current.gatewayKey
      if (!expected || typeof header !== 'string') return false
      const match = /^Bearer\s+(.+)$/i.exec(header.trim())
      if (!match) return false
      const given = Buffer.from(match[1].trim(), 'utf8')
      const target = Buffer.from(expected, 'utf8')
      if (given.length !== target.length) return false
      return timingSafeEqual(given, target)
    },
  }
}
