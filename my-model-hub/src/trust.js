/**
 * Trust fence for the plugin's HTTP surface.
 *
 * The plugin's API lives under `/api/my-model-hub`, a prefix longer than the
 * kernel's own `/api`. Web-server dispatch is longest-prefix-wins, so these
 * routes answer before the kernel's admission check — which means the plugin
 * has to make the same decision itself.
 *
 * Two layers, in order:
 *
 * 1. the host's own connection service when it is mounted: the exact
 *    admission decision the kernel applies to its own routes, so the plugin is
 *    never weaker than the application it runs in;
 * 2. a structural replica for compositions without that service: loopback
 *    host only, no cross-site fetches, and an `Origin`/`Referer` that matches
 *    the `Host` authority whenever the client supplies one.
 */

/** Hostnames a same-machine caller can legitimately use. */
const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

/**
 * Is this address one a same-machine caller can reach?
 *
 * The local gateway may only bind such an address: binding a routable
 * interface would hand the user's key to the whole network on the strength of
 * a string in a settings file.
 */
export function isLoopbackHost (value) {
  const raw = String(value ?? '').trim()
  if (raw === '::1') return true
  const authority = authorityOf(raw, 'http')
  return authority !== null && LOOPBACK_NAMES.has(authority.hostname)
}

/**
 * A late-binding view of the host's connection service.
 *
 * The composition may publish `connection` long after plugins load, so the
 * service is read per request rather than captured once. Hosts before
 * dsh 0.1.7 carry the same decision under the older name `requestRejection`.
 */
export function connectionAdmissionView (service) {
  return {
    get admit () {
      const current = typeof service === 'function' ? service() : service
      if (current === undefined) return undefined
      if (typeof current.admit !== 'function' && typeof current.requestRejection === 'function') {
        return req => {
          const status = current.requestRejection(req)
          return status === undefined ? undefined : { rejection: status }
        }
      }
      return req => current.admit(req)
    },
  }
}

/**
 * Decide one request.
 *
 * @returns the HTTP status to reject with, or `undefined` to let it run.
 */
export function rejectionFor (req, connection, onRejection, peer) {
  // Hosts that authorize routes themselves pass the admitted peer in.
  if (peer !== undefined) {
    if (peer?.principal?.kind === 'owner' && peer.signal?.aborted === false) return undefined
    return 403
  }
  let decision
  try {
    const admit = connection?.admit
    if (typeof admit === 'function') {
      const admission = admit.call(connection, req)
      const status = admission && typeof admission === 'object' ? admission.rejection : undefined
      if (status === undefined) return undefined
      decision = { status, source: 'connection', reason: 'host-rejected' }
    } else {
      const reject = connection?.requestRejection
      if (typeof reject === 'function') {
        const status = reject.call(connection, req)
        if (status === undefined) return undefined
        decision = { status, source: 'connection', reason: 'host-rejected' }
      }
    }
  } catch {
    // A failing host service must never become an open door.
    decision = { status: 503, source: 'connection', reason: 'admission-error' }
  }
  if (decision === undefined) {
    const reason = structuralReason(req)
    if (reason === undefined) return undefined
    decision = { status: 403, source: 'structural', reason }
  }
  try {
    onRejection?.(decision)
  } catch {
    // Diagnostics are observational; they cannot change the decision.
  }
  return decision.status
}

/** The structural replica of the host's fence. */
export function structuralRejection (req) {
  return structuralReason(req) === undefined ? undefined : 403
}

/** Return a fixed reason without exposing caller-supplied strings. */
function structuralReason (req) {
  const host = authorityOf(req.headers?.host, 'http')
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return 'host-not-loopback'
  const site = String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase()
  if (site === 'cross-site') return 'cross-site'
  for (const header of ['origin', 'referer']) {
    const raw = req.headers?.[header]
    if (typeof raw !== 'string' || raw.trim() === '') continue
    const authority = authorityOf(raw.trim())
    if (authority === null) return `${header}-invalid`
    if (authority.scheme !== host.scheme || authority.hostname !== host.hostname || authority.port !== host.port) {
      return `${header}-mismatch`
    }
  }
  return undefined
}

/** Split a Host/Origin/Referer value into scheme, hostname and port. */
function authorityOf (value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let url
  try {
    url = new URL(value.includes('://') ? value.trim() : `${defaultScheme ?? 'http'}://${value.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  return { scheme: url.protocol.replace(':', ''), hostname: url.hostname.toLowerCase(), port }
}
