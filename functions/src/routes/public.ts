import crypto from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { FieldPath, getFirestore, Timestamp } from 'firebase-admin/firestore'
import '../admin.js'

export const publicRouter = Router()

export const DEFAULT_PUBLIC_LIMIT = 200
export const MAX_PUBLIC_LIMIT = 500

const EMAIL_REGEX = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const AADHAAR_SSN_REGEX = /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}\b|\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g
const PHONE_REGEX = /(\+?\d[\d\s\-().]{6,}\d)/g

export function fuzzCoordinate(value: unknown, decimals = 3): number | null {
  const num = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  if (!Number.isFinite(num)) return null
  const factor = Math.pow(10, decimals)
  return Math.round(num * factor) / factor
}

export function scrubPiiText(text: unknown): string {
  if (typeof text !== 'string') return ''
  let out = text
  if (out.includes('@')) {
    out = out.replace(EMAIL_REGEX, '[REDACTED_EMAIL]')
  }
  return out
    .replace(AADHAAR_SSN_REGEX, '[REDACTED_ID]')
    .replace(PHONE_REGEX, (match) => {
      const digits = match.replace(/\D/g, '')
      return digits.length >= 7 ? '[REDACTED_PHONE]' : match
    })
    .trim()
}

function toIsoDate(value: unknown): string | null {
  if (!value) return null
  if (typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString()
  }
  const d = new Date(value as string | number)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function clampLimit(raw: unknown): number {
  const parsed = Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PUBLIC_LIMIT
  return Math.min(MAX_PUBLIC_LIMIT, parsed)
}

function encodeCursor(createdAt: unknown, id: string): string {
  // Date is suitable for display, but loses the fractional precision used by orderBy.
  const c = createdAt instanceof Timestamp
    ? { seconds: createdAt.seconds, nanoseconds: createdAt.nanoseconds }
    : toIsoDate(createdAt)
  return Buffer.from(JSON.stringify({ c, id }), 'utf8').toString('base64url')
}

function decodeCursor(raw: unknown): { createdAt: Timestamp | Date | null; id: string } | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const { c, id } = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (typeof id !== 'string' || !id) return null
    if (c == null) return { createdAt: null, id }

    // Previously issued cursors contain an ISO date string.
    if (typeof c === 'string') {
      const date = new Date(c)
      return Number.isNaN(date.getTime()) ? null : { createdAt: date, id }
    }
    if (!Number.isInteger(c.seconds) || !Number.isInteger(c.nanoseconds)) return null
    return { createdAt: new Timestamp(c.seconds, c.nanoseconds), id }
  } catch {
    return null
  }
}

function computeETag(payload: unknown): string {
  const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32)
  return `"${digest}"`
}

function sendWithETag(req: Request, res: Response, contentType: string, stablePayload: unknown, generatedAt: string) {
  const etag = computeETag(stablePayload)
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Cache-Control', 'public, max-age=300')
  res.setHeader('ETag', etag)
  res.setHeader('Content-Type', contentType)

  if (req.headers['if-none-match'] === etag) {
    res.status(304).end()
    return
  }

  res.json({
    ...(stablePayload as Record<string, unknown>),
    generatedAt,
  })
}

export function anonymizeIssue(docId: string, data: Record<string, unknown>) {
  const lat = fuzzCoordinate(data.latitude ?? (data.location as Record<string, unknown>)?.lat, 3)
  const lng = fuzzCoordinate(data.longitude ?? (data.location as Record<string, unknown>)?.lng, 3)

  return {
    id: String(data.complaintId || docId),
    title: scrubPiiText(data.title || 'Civic Issue'),
    category: String(data.category || 'Other'),
    department: String(data.department || 'General Municipal Operations'),
    status: String(data.status || 'Pending'),
    priority: String(data.priority || data.severity || 'Medium'),
    wardId: String(data.wardId || data.ward || 'WARD-01'),
    wardName: String(data.wardName || data.wardId || 'Ward'),
    zoneName: String(data.zoneName || ''),
    latitude: lat,
    longitude: lng,
    upvotesCount: Number(data.upvotesCount || data.endorsementCount || 0),
    createdAt: toIsoDate(data.createdAt),
    resolvedAt: toIsoDate(data.resolvedAt),
  }
}

async function fetchPaginatedIssues(req: Request) {
  const pageLimit = clampLimit(req.query.limit)
  const cursor = decodeCursor(req.query.cursor)
  const db = getFirestore()

  let q = db
    .collection('issues')
    .orderBy('createdAt', 'desc')
    .orderBy(FieldPath.documentId(), 'desc')

  if (cursor) {
    q = cursor.createdAt ? q.startAfter(cursor.createdAt, cursor.id) : q.startAfter(cursor.id)
  }

  const snapshot = await q.limit(pageLimit + 1).get()
  const hasMore = snapshot.docs.length > pageLimit
  const docs = hasMore ? snapshot.docs.slice(0, pageLimit) : snapshot.docs
  const lastDoc = docs[docs.length - 1]
  const nextCursor = hasMore && lastDoc
    ? encodeCursor(lastDoc.data()?.createdAt, lastDoc.id)
    : null

  return { docs, hasMore, nextCursor, pageLimit }
}

/**
 * Public Open Data GeoJSON feed for GIS tools (QGIS, ArcGIS) with deterministic
 * cursor pagination, ETag conditional caching, PII/ID redaction, and ~100m coordinate fuzzing.
 */
publicRouter.get('/complaints.geojson', async (req, res, next) => {
  try {
    const { docs, hasMore, nextCursor } = await fetchPaginatedIssues(req)

    const features = []
    for (const docSnap of docs) {
      const clean = anonymizeIssue(docSnap.id, docSnap.data() || {})
      if (clean.latitude === null || clean.longitude === null) continue

      features.push({
        type: 'Feature',
        id: clean.id,
        geometry: {
          type: 'Point',
          coordinates: [clean.longitude, clean.latitude],
        },
        properties: {
          id: clean.id,
          title: clean.title,
          category: clean.category,
          department: clean.department,
          status: clean.status,
          priority: clean.priority,
          wardId: clean.wardId,
          wardName: clean.wardName,
          zoneName: clean.zoneName,
          upvotesCount: clean.upvotesCount,
          createdAt: clean.createdAt,
          resolvedAt: clean.resolvedAt,
        },
      })
    }

    sendWithETag(
      req,
      res,
      'application/geo+json; charset=utf-8',
      {
        type: 'FeatureCollection',
        count: features.length,
        hasMore,
        nextCursor,
        features,
      },
      new Date().toISOString()
    )
  } catch (err) {
    next(err)
  }
})

/**
 * Public Open Data JSON feed with deterministic cursor pagination and ETag caching.
 */
publicRouter.get('/complaints.json', async (req, res, next) => {
  try {
    const { docs, hasMore, nextCursor } = await fetchPaginatedIssues(req)
    const records = docs.map((d) => anonymizeIssue(d.id, d.data() || {}))

    sendWithETag(
      req,
      res,
      'application/json; charset=utf-8',
      {
        count: records.length,
        hasMore,
        nextCursor,
        data: records,
      },
      new Date().toISOString()
    )
  } catch (err) {
    next(err)
  }
})
