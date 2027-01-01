export const EMERGENCY_BANNER_DISMISS_KEY =
  'civic-connect:emergency-broadcast:dismissed'

/**
 * Every publish creates a new document, so the ID uniquely identifies one
 * alert. A newer alert therefore automatically re-appears after dismissal.
 */
export function getBroadcastDismissKey(broadcast) {
  if (!broadcast || typeof broadcast !== 'object') return ''
  if (typeof broadcast.id === 'string' && broadcast.id.trim()) {
    return broadcast.id.trim()
  }
  if (typeof broadcast.id === 'number' && Number.isFinite(broadcast.id)) {
    return String(broadcast.id)
  }
  const title = typeof broadcast.title === 'string' ? broadcast.title.trim() : ''
  const message = typeof broadcast.message === 'string' ? broadcast.message.trim() : ''
  if (!title && !message) return ''
  return `${title}:${message}`
}

export function readDismissedBroadcastKey() {
  if (typeof localStorage === 'undefined') return ''
  try {
    const val = localStorage.getItem(EMERGENCY_BANNER_DISMISS_KEY)
    return typeof val === 'string' ? val.trim() : ''
  } catch {
    return ''
  }
}

export function persistDismissedBroadcastKey(key) {
  if (typeof key !== 'string' || !key.trim()) return false
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(EMERGENCY_BANNER_DISMISS_KEY, key.trim())
    return true
  } catch {
    // Storage can be unavailable or quota-exceeded in private/sandboxed contexts.
    return false
  }
}


export const DEFAULT_DISMISSAL_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_DISMISSED_HISTORY = 25

/**
 * Returns the storage key scoped to a user ID when provided, or the global key otherwise.
 */
export function getBroadcastDismissStorageKey(userId = null) {
  if (typeof userId === 'string' && userId.trim()) {
    const safeUid = userId.trim().replace(/[^a-zA-Z0-9_-]/g, '_')
    return `${EMERGENCY_BANNER_DISMISS_KEY}:map:${safeUid}`
  }
  return `${EMERGENCY_BANNER_DISMISS_KEY}:map`
}

/**
 * Reads and prunes expired entries from the multi-alert dismissal map.
 */
export function readDismissedBroadcastMap({ userId = null, nowMs = Date.now() } = {}) {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(getBroadcastDismissStorageKey(userId))
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const pruned = {}
    for (const [key, expiresAt] of Object.entries(parsed)) {
      if (typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > nowMs) {
        pruned[key] = expiresAt
      }
    }
    return pruned
  } catch {
    return {}
  }
}

/**
 * Records dismissal of a specific broadcast in a user-scoped, TTL-pruned multi-alert map.
 */
export function dismissBroadcast(
  broadcast,
  { userId = null, ttlMs = DEFAULT_DISMISSAL_TTL_MS, nowMs = Date.now() } = {}
) {
  const key = getBroadcastDismissKey(broadcast)
  if (!key || typeof localStorage === 'undefined') return false

  const map = readDismissedBroadcastMap({ userId, nowMs })
  map[key] = nowMs + Math.max(1000, Number(ttlMs) || DEFAULT_DISMISSAL_TTL_MS)

  const entries = Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_DISMISSED_HISTORY)

  try {
    localStorage.setItem(getBroadcastDismissStorageKey(userId), JSON.stringify(Object.fromEntries(entries)))
    return true
  } catch {
    return false
  }
}

/**
 * Checks whether a broadcast is currently dismissed for the given user (or legacy global key).
 */
export function isBroadcastDismissed(broadcast, { userId = null, nowMs = Date.now() } = {}) {
  const key = getBroadcastDismissKey(broadcast)
  if (!key) return false
  const map = readDismissedBroadcastMap({ userId, nowMs })
  if (typeof map[key] === 'number' && map[key] > nowMs) {
    return true
  }
  if (!userId) {
    return readDismissedBroadcastKey() === key
  }
  return false
}

/**
 * Subscribes to cross-tab emergency broadcast dismissal updates via `storage` events.
 */
export function subscribeBroadcastDismissal(onChange, { userId = null } = {}) {
  if (typeof window === 'undefined' || !window.addEventListener || typeof onChange !== 'function') {
    return () => {}
  }
  const mapKey = getBroadcastDismissStorageKey(userId)
  const handler = (event) => {
    if (event.key === mapKey || (!userId && event.key === EMERGENCY_BANNER_DISMISS_KEY)) {
      onChange()
    }
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}
