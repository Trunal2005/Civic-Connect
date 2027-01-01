/**
 * Resolves a complaint's `createdAt` field into a comparable numeric timestamp.
 * - Pending optimistic writes (`null`/`undefined`) map to `Infinity` (sorted newest-first).
 * - Malformed timestamps map to `-Infinity` (sorted oldest, never `NaN`).
 */
export function resolveCreatedAtSortValue(createdAt) {
  if (createdAt == null) return Infinity

  if (typeof createdAt?.toMillis === 'function') {
    const ms = createdAt.toMillis()
    return Number.isFinite(ms) ? ms : -Infinity
  }

  if (typeof createdAt?.toDate === 'function') {
    const d = createdAt.toDate()
    const ms = d instanceof Date ? d.getTime() : NaN
    return Number.isFinite(ms) ? ms : -Infinity
  }

  if (createdAt instanceof Date) {
    const ms = createdAt.getTime()
    return Number.isFinite(ms) ? ms : -Infinity
  }

  if (typeof createdAt === 'object' && typeof createdAt.seconds === 'number') {
    if (!Number.isFinite(createdAt.seconds)) return -Infinity
    const nanos = Number.isFinite(createdAt.nanoseconds) ? createdAt.nanoseconds : 0
    return createdAt.seconds * 1000 + Math.floor(nanos / 1e6)
  }

  if (typeof createdAt === 'number') {
    if (!Number.isFinite(createdAt)) return -Infinity
    return createdAt < 1e11 ? createdAt * 1000 : createdAt
  }

  if (typeof createdAt === 'string') {
    if (!createdAt.trim()) return Infinity
    const ms = Date.parse(createdAt)
    return Number.isFinite(ms) ? ms : -Infinity
  }

  return -Infinity
}

/**
 * Sorts complaints newest-first across all timestamp formats without mutating the input.
 */
export function sortByCreatedAtDesc(list, { deterministicTieBreak = false } = {}) {
  if (!Array.isArray(list)) return []

  return list
    .filter(Boolean)
    .sort((a, b) => {
      const ta = resolveCreatedAtSortValue(a.createdAt)
      const tb = resolveCreatedAtSortValue(b.createdAt)
      if (tb !== ta) return tb - ta

      if (deterministicTieBreak) {
        return String(a.id || a.complaintId || '').localeCompare(
          String(b.id || b.complaintId || '')
        )
      }
      return 0
    })
}
