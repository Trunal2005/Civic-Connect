import type { Request, Response } from 'express'
import { FieldPath, Timestamp } from 'firebase-admin/firestore'
import { describe, expect, it, vi } from 'vitest'
import { publicRouter } from './public.js'

const { collection } = vi.hoisted(() => ({ collection: vi.fn() }))
vi.mock('firebase-admin/firestore', async importOriginal => ({
  ...await importOriginal<typeof import('firebase-admin/firestore')>(),
  getFirestore: () => ({ collection }),
}))

// Already in descending Firestore order. The two middle rows tie on time,
// and the public complaint IDs deliberately differ from the document IDs.
const rows = [
  { id: 'a', complaintId: 'A', nanos: 123400000 },
  { id: 'z', complaintId: 'B', nanos: 123200000 },
  { id: 'b', complaintId: 'C', nanos: 123200000 },
  { id: 'c', complaintId: 'D', nanos: 122000000 },
].map(({ id, complaintId, nanos }) => ({
  id,
  data: () => ({ complaintId, createdAt: new Timestamp(1700000000, nanos), latitude: 8, longitude: 76 }),
}))

function mockIssues() {
  collection.mockImplementation(() => {
    let remaining = rows
    let limit = rows.length
    return {
      orderBy: vi.fn().mockReturnThis(),
      startAfter(time: Timestamp | Date, id: string) {
        const boundary = time instanceof Date ? Timestamp.fromDate(time) : time
        remaining = rows.filter(row => {
          const t = row.data().createdAt
          if (t.seconds !== boundary.seconds) return t.seconds < boundary.seconds
          if (t.nanoseconds !== boundary.nanoseconds) return t.nanoseconds < boundary.nanoseconds
          return row.id < id
        })
        return this
      },
      limit(n: number) { limit = n; return this },
      get: async () => ({ docs: remaining.slice(0, limit) }),
    }
  })
}

type Page = {
  hasMore: boolean
  nextCursor: string | null
  data?: { id: string; createdAt: string }[]
  features?: { properties: { id: string; createdAt: string } }[]
}

// Exercise the real router without binding a port or connecting to Firestore.
function page(feed: string, cursor?: string) {
  return new Promise<Page>((resolve, reject) => {
    const req = { method: 'GET', url: '/complaints.' + feed, query: { limit: '1', cursor }, headers: {} }
    const res = { setHeader: vi.fn(), json: resolve }
    publicRouter(req as unknown as Request, res as unknown as Response, reject)
  })
}

describe.each(['json', 'geojson'])('complaints.%s pagination', feed => {
  it('returns each sub-millisecond and tied timestamp exactly once in descending order', async () => {
    mockIssues()
    let cursor: string | undefined
    for (const row of rows) {
      const result = await page(feed, cursor)
      const records = result.data ?? result.features?.map(feature => feature.properties)
      expect(records).toHaveLength(1)
      expect(records?.[0]).toMatchObject({
        id: row.data().complaintId,
        createdAt: row.data().createdAt.toDate().toISOString(),
      })
      if (row === rows.at(-1)) {
        expect(result).toMatchObject({ hasMore: false, nextCursor: null })
      } else {
        expect(result.hasMore).toBe(true)
        expect(result.nextCursor).toEqual(expect.any(String))
        cursor = result.nextCursor!
      }
    }
    const query = collection.mock.results[0].value
    expect(query.orderBy.mock.calls).toEqual([['createdAt', 'desc'], [FieldPath.documentId(), 'desc']])
  })

  it('ignores an out-of-range timestamp instead of using a partial cursor', async () => {
    mockIssues()
    const c = { seconds: 1700000000, nanoseconds: 1000000000 }
    const cursor = Buffer.from(JSON.stringify({ c, id: 'a' })).toString('base64url')
    const result = await page(feed, cursor)
    expect((result.data ?? result.features)?.[0]).toMatchObject({ id: 'A' })
  })

  it('still accepts a legacy ISO cursor', async () => {
    mockIssues()
    const cursor = Buffer.from(JSON.stringify({ c: '2023-11-14T22:13:20.123Z', id: 'a' })).toString('base64url')
    const result = await page(feed, cursor)
    expect((result.data ?? result.features)?.[0]).toMatchObject({ id: 'D' })
    expect(result).toMatchObject({ hasMore: false, nextCursor: null })
  })
})
