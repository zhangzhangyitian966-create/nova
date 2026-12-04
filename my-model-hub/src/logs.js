import fs from 'node:fs'
import path from 'node:path'

export function createUsageLogs(options = {}) {
  const dataDir = options.dataDir
  const file = path.join(dataDir, 'usage.jsonl')
  const limit = Number(options.limit || 200)
  let rows = []
  if (fs.existsSync(file)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    rows = lines.slice(-1000).flatMap(line => {
      try {
        const row = JSON.parse(line)
        if (!row || typeof row.model !== 'string') return []
        return [sanitize(row)]
      } catch { return [] }
    }).slice(-limit)
  }

  function sanitize(row) {
    return {
      at: String(row.at || new Date().toISOString()),
      model: String(row.model || 'unknown').slice(0, 300),
      ok: row.ok === true,
      durationMs: Number.isFinite(row.durationMs) ? Math.max(0, Math.round(row.durationMs)) : undefined,
      firstTokenMs: Number.isFinite(row.firstTokenMs) ? Math.max(0, Math.round(row.firstTokenMs)) : undefined,
      inputTokens: Number.isFinite(row.inputTokens) ? Math.max(0, Math.round(row.inputTokens)) : 0,
      outputTokens: Number.isFinite(row.outputTokens) ? Math.max(0, Math.round(row.outputTokens)) : 0,
      cacheReadTokens: Number.isFinite(row.cacheReadTokens) ? Math.max(0, Math.round(row.cacheReadTokens)) : 0,
      code: typeof row.code === 'string' ? row.code.slice(0, 80) : undefined,
      message: typeof row.message === 'string' ? row.message.slice(0, 500) : undefined,
    }
  }

  function save() {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const temp = `${file}.tmp`
    fs.writeFileSync(temp, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''), { mode: 0o600 })
    fs.renameSync(temp, file)
    try { fs.chmodSync(file, 0o600) } catch { /* Windows */ }
  }

  return {
    record(input) {
      rows.push(sanitize(input))
      if (rows.length > limit) rows = rows.slice(-limit)
      try { save() } catch { /* Usage persistence must not abort model generation. */ }
    },
    recent() { return [...rows].reverse() },
    summary(day) {
      const selected = day && /^\d{4}-\d{2}-\d{2}$/.test(day)
        ? rows.filter(row => row.at.startsWith(day))
        : rows
      const successfulRequests = selected.filter(row => row.ok).length
      const totalDuration = selected.reduce((sum, row) => sum + (row.durationMs || 0), 0)
      const durations = selected.filter(row => Number.isFinite(row.durationMs))
      return {
        day: day || 'all',
        totalRequests: selected.length,
        successfulRequests,
        failedRequests: selected.length - successfulRequests,
        successRate: selected.length ? Math.round(successfulRequests / selected.length * 1000) / 10 : null,
        inputTokens: selected.reduce((sum, row) => sum + row.inputTokens, 0),
        outputTokens: selected.reduce((sum, row) => sum + row.outputTokens, 0),
        cacheReadTokens: selected.reduce((sum, row) => sum + row.cacheReadTokens, 0),
        totalTokens: selected.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0),
        averageDurationMs: durations.length ? Math.round(totalDuration / durations.length) : null,
        averageFirstTokenMs: (() => {
          const values = selected.filter(row => Number.isFinite(row.firstTokenMs))
          return values.length ? Math.round(values.reduce((sum, row) => sum + row.firstTokenMs, 0) / values.length) : null
        })(),
        byModel: Object.entries(selected.reduce((groups, row) => {
          groups[row.model] ||= { requests: 0, ok: 0, inputTokens: 0, outputTokens: 0 }
          groups[row.model].requests++
          if (row.ok) groups[row.model].ok++
          groups[row.model].inputTokens += row.inputTokens
          groups[row.model].outputTokens += row.outputTokens
          return groups
        }, {})).map(([model, value]) => ({ model, ...value })),
        recent: [...selected].reverse().slice(0, 100),
      }
    },
    clear() { rows = []; save() },
  }
}
