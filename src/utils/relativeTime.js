/**
 * Parses Firestore Timestamp, serialized `{ seconds, nanoseconds }`, Date, Unix s/ms, or ISO strings.
 */
export function parseAnyTimestamp(timestamp) {
  if (!timestamp) return null

  let date = null
  if (typeof timestamp?.toDate === 'function') {
    date = timestamp.toDate()
  } else if (typeof timestamp?.toMillis === 'function') {
    date = new Date(timestamp.toMillis())
  } else if (timestamp instanceof Date) {
    date = timestamp
  } else if (typeof timestamp === 'object' && typeof timestamp.seconds === 'number') {
    const nanos = Number(timestamp.nanoseconds) || 0
    date = new Date(timestamp.seconds * 1000 + Math.floor(nanos / 1e6))
  } else if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
    date = new Date(timestamp < 1e11 ? timestamp * 1000 : timestamp)
  } else if (typeof timestamp === 'string') {
    date = new Date(timestamp)
  }

  if (!date || Number.isNaN(date.getTime())) return null
  return date
}

function formatWithIntlRelative(diffSec, date, nowDate, locale) {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const absSec = Math.abs(diffSec)
  const sign = diffSec >= 0 ? -1 : 1

  if (absSec < 60) return rtf.format(0, 'second')
  const absMin = Math.floor(absSec / 60)
  if (absMin < 60) return rtf.format(sign * absMin, 'minute')
  const absHours = Math.floor(absMin / 60)
  if (absHours < 24) return rtf.format(sign * absHours, 'hour')
  const absDays = Math.floor(absHours / 24)
  if (absDays <= 7) return rtf.format(sign * absDays, 'day')

  const sameYear = date.getFullYear() === nowDate.getFullYear()
  return date.toLocaleDateString(
    locale,
    sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' }
  )
}

/**
 * Formats a timestamp into relative time ("Just now", "10m ago", "Yesterday", etc.)
 * with optional Intl.RelativeTimeFormat locale and future-date support.
 */
export function formatRelativeTime(timestamp, now = new Date(), { locale = 'en', includeFuture = false } = {}) {
  const date = parseAnyTimestamp(timestamp)
  if (!date) return ''

  const nowDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  const diffMs = nowDate.getTime() - date.getTime()
  const cleanLocale = String(locale || 'en').trim() || 'en'
  const isDefaultEnglish = cleanLocale.toLowerCase().startsWith('en') && !includeFuture

  if (!isDefaultEnglish && typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function') {
    if (diffMs < 0 && !includeFuture) {
      return formatWithIntlRelative(0, date, nowDate, cleanLocale)
    }
    return formatWithIntlRelative(Math.trunc(diffMs / 1000), date, nowDate, cleanLocale)
  }

  // Future dates or tiny drift
  if (diffMs < 0) return 'Just now'

  const diffSec = Math.floor(diffMs / 1000)
  const diffMin = Math.floor(diffSec / 60)
  const diffHours = Math.floor(diffMin / 60)

  if (diffSec < 60) {
    return 'Just now'
  }

  if (diffMin < 60) {
    return `${diffMin}m ago`
  }

  // Check if calendar day is same as nowDate
  const isSameDay =
    date.getDate() === nowDate.getDate() &&
    date.getMonth() === nowDate.getMonth() &&
    date.getFullYear() === nowDate.getFullYear()

  if (diffHours < 24 && isSameDay) {
    return `${diffHours}h ago`
  }

  // Check if calendar day is yesterday
  const yesterday = new Date(nowDate)
  yesterday.setDate(nowDate.getDate() - 1)
  const isYesterday =
    date.getDate() === yesterday.getDate() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getFullYear() === yesterday.getFullYear()

  if (isYesterday) {
    return 'Yesterday'
  }

  const currentYear = nowDate.getFullYear()
  const dateYear = date.getFullYear()

  if (currentYear === dateYear) {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  }

  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Returns relative label, localized full date-time tooltip, and ISO-8601 string for <time> elements.
 */
export function formatAccessibleDateTime(timestamp, now = new Date(), { locale = 'en-US' } = {}) {
  const date = parseAnyTimestamp(timestamp)
  if (!date) return { relative: '', full: '', iso: '' }
  return {
    relative: formatRelativeTime(date, now, { locale }),
    full: date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    iso: date.toISOString(),
  }
}
