/**
 * Usage log.
 *
 * One JSON line per request, appended to a private file. The log records what
 * the statistics page needs — model, duration, token counts, outcome — and
 * deliberately records nothing else: no prompt text, no answer text, no key.
 *
 * A log you would not show a stranger is a log that should not exist.
 */

import { appendFile, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** The fields one log line may contain. */
const FIELDS = ['at', 'model', 'ok', 'durationMs', 'firstTokenMs', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'code', 'message']

/** Keep only the fields we are willing to store. */
function pick (entry) {
  const out = { at: typeof entry?.at === 'number' ? entry.at : Date.now() }
  for (const field of FIELDS) {
    if (field === 'at') continue
    const value = entry?.[field]
    if (value === undefined || value === null) continue
    if (field === 'ok') {
      out.ok = value === true
      continue
    }
    if (typeof value === 'number') {
      out[field] = Math.trunc(value)
      continue
    }
    if (field === 'model' || field === 'code') {
      out[field] = String(value).slice(0, 200)
      continue
    }
    if (field === 'message') {
      out.message = String(value).slice(0, 300)
      continue
    }
  }
  return out
}

/**
 * Create the log store.
 *
 * The file lives next to the settings file, with the same 0600 permission.
 */
export function createLogs ({ dataDir } = {}) {
  const dir = dataDir
  const logPath = path.join(dir, 'usage.jsonl')

  async function ensureDir () {
    await mkdir(dir, { recursive: true, mode: 0o700 })
  }

  return {
    logPath,

    /** Append one usage record. Failures here must never break a chat. */
    async record (entry) {
      try {
        await ensureDir()
        await appendFile(logPath, `${JSON.stringify(pick(entry))}\n`, { mode: 0o600 })
        await chmod(logPath, 0o600).catch(() => {})
      } catch {
        // A log write that fails is not worth interrupting the conversation.
      }
    },

    /** Read every stored record, newest last. */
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
        if (line.trim() === '') continue
        try {
          entries.push(JSON.parse(line))
        } catch {
          // A truncated line (a crash mid-write) is skipped, not fatal.
        }
      }
      return entries
    },

    /** Aggregate one day's usage for the statistics page. */
    async summary (day) {
      const entries = await this.read()
      const target = typeof day === 'string' && day !== '' ? day : dayKey(new Date())
      const scoped = entries.filter(entry => dayKey(new Date(entry.at ?? 0)) === target)
      const successful = scoped.filter(entry => entry.ok === true)
      const byModel = new Map()
      for (const entry of scoped) {
        const key = String(entry.model ?? '未知模型')
        const current = byModel.get(key) ?? { model: key, requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, totalMs: 0 }
        current.requests += 1
        if (entry.ok !== true) current.failures += 1
        current.inputTokens += entry.inputTokens ?? 0
        current.outputTokens += entry.outputTokens ?? 0
        current.totalMs += entry.durationMs ?? 0
        byModel.set(key, current)
      }
      const totalMs = successful.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0)
      const recent = [...scoped].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 50)
      return {
        day: target,
        totalRequests: scoped.length,
        successRate: scoped.length === 0 ? 0 : successful.length / scoped.length,
        inputTokens: scoped.reduce((sum, entry) => sum + (entry.inputTokens ?? 0), 0),
        outputTokens: scoped.reduce((sum, entry) => sum + (entry.outputTokens ?? 0), 0),
        averageDurationMs: successful.length === 0 ? 0 : Math.round(totalMs / successful.length),
        byModel: [...byModel.values()].sort((a, b) => b.requests - a.requests),
        recent,
      }
    },

    /** Empty the log. The settings file is untouched. */
    async clear () {
      await ensureDir()
      await writeFile(logPath, '', { mode: 0o600 })
      await chmod(logPath, 0o600).catch(() => {})
    },

    /** Remove the log file entirely. */
    async remove () {
      await rm(logPath, { force: true })
    },
  }
}

/** `YYYY-MM-DD` for a moment in time, in local time. */
function dayKey (date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
