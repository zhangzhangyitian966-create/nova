/**
 * 用量日志：每行一条 JSON，0600。
 * 只记录模型、成败、耗时、首字延迟、Token 与错误码/短消息；
 * 不保存提示词、回答或密钥。
 */
import { appendFile, chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const FIELDS = ['model', 'ok', 'durationMs', 'firstTokenMs', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'code', 'message']

function pick (entry) {
  const out = { at: typeof entry?.at === 'number' ? entry.at : Date.now() }
  for (const field of FIELDS) {
    const value = entry?.[field]
    if (value === undefined || value === null) continue
    if (field === 'ok') { out.ok = value === true; continue }
    if (typeof value === 'number') { out[field] = Math.trunc(value); continue }
    if (field === 'model' || field === 'code') out[field] = String(value).slice(0, 200)
    else if (field === 'message') out.message = String(value).slice(0, 300)
  }
  return out
}

function dayKey (date) {
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${m}-${d}`
}

export function createLogs ({ dataDir } = {}) {
  const logPath = path.join(dataDir, 'usage.jsonl')

  return {
    logPath,

    async record (entry) {
      try {
        await mkdir(dataDir, { recursive: true, mode: 0o700 })
        await appendFile(logPath, `${JSON.stringify(pick(entry))}\n`, { mode: 0o600 })
        await chmod(logPath, 0o600).catch(() => {})
      } catch {
        // 日志失败不应打断对话。
      }
    },

    async read () {
      let raw
      try {
        raw = await readFile(logPath, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
      const entries = []
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try { entries.push(JSON.parse(line)) } catch { /* 跳过崩溃留下的半行 */ }
      }
      return entries
    },

    async summary (day) {
      const target = typeof day === 'string' && day ? day : dayKey(new Date())
      const entries = await this.read()
      const scoped = entries.filter(e => dayKey(new Date(e.at ?? 0)) === target)
      const successful = scoped.filter(e => e.ok === true)
      const byModel = new Map()
      for (const entry of scoped) {
        const key = String(entry.model ?? '未知模型')
        const row = byModel.get(key) ?? { model: key, requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, totalMs: 0 }
        row.requests += 1
        if (entry.ok !== true) row.failures += 1
        row.inputTokens += entry.inputTokens ?? 0
        row.outputTokens += entry.outputTokens ?? 0
        row.totalMs += entry.durationMs ?? 0
        byModel.set(key, row)
      }
      const totalMs = successful.reduce((sum, e) => sum + (e.durationMs ?? 0), 0)
      return {
        day: target,
        totalRequests: scoped.length,
        successRate: scoped.length === 0 ? 0 : successful.length / scoped.length,
        inputTokens: scoped.reduce((s, e) => s + (e.inputTokens ?? 0), 0),
        outputTokens: scoped.reduce((s, e) => s + (e.outputTokens ?? 0), 0),
        averageDurationMs: successful.length === 0 ? 0 : Math.round(totalMs / successful.length),
        byModel: [...byModel.values()].sort((a, b) => b.requests - a.requests),
        recent: [...scoped].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 50),
      }
    },

    async clear () {
      await mkdir(dataDir, { recursive: true, mode: 0o700 })
      await writeFile(logPath, '', { mode: 0o600 })
      await chmod(logPath, 0o600).catch(() => {})
    },
  }
}
