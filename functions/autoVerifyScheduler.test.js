import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: vi.fn((_opts, handler) => handler) }))
vi.mock('firebase-admin/app', () => ({ getApps: () => [], initializeApp: vi.fn() }))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  Timestamp: { fromDate: (d) => ({ toMillis: () => d.getTime() }) },
  FieldValue: { serverTimestamp: () => 'SERVER_TS' },
}))

vi.mock('../src/firebase/services', () => ({ db: {} }))
vi.mock('firebase/firestore', () => ({ serverTimestamp: () => 'SERVER_TS' }))

import {
  GENESIS_AUDIT_HASH,
  buildChainedComplaintEvent,
  verifyAuditChain,
} from '../src/firebase/complaintEvents.js'
import { processExpiredPendingVerifications } from './autoVerifyScheduler.js'

describe('processExpiredPendingVerifications', () => {
  let mockDocs = []
  let transactionUpdates = []
  let transactionSets = []

  const mockDb = {
    collection: vi.fn((colName) => {
      if (colName === 'issues') {
        return {
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          get: vi.fn(async () => ({
            empty: mockDocs.length === 0,
            size: mockDocs.length,
            docs: mockDocs,
          })),
        }
      }
      if (colName === 'notifications') {
        return {
          doc: vi.fn(() => ({
            id: 'mock-notif-id',
            path: 'notifications/mock-notif-id',
          })),
        }
      }
      return {}
    }),
    runTransaction: vi.fn(async (callback) => {
      const mockTransaction = {
        get: vi.fn(async (docRef) => {
          if (docRef.sequenceQuery) return { empty: !docRef.hasSequence }
          const doc = mockDocs.find((d) => d.id === docRef.id)
          return {
            exists: !!doc,
            id: doc?.id,
            data: () => doc?.data,
          }
        }),
        update: vi.fn((docRef, data) => {
          transactionUpdates.push({ docRef, data })
        }),
        create: vi.fn((docRef, data) => {
          transactionSets.push({ docRef, data })
        }),
        set: vi.fn((docRef, data) => {
          transactionSets.push({ docRef, data })
        }),
      }
      return callback(mockTransaction)
    }),
  }

  beforeEach(() => {
    mockDocs = []
    transactionUpdates = []
    transactionSets = []
    vi.clearAllMocks()
  })

  it('handles empty query gracefully', async () => {
    const result = await processExpiredPendingVerifications(new Date(), mockDb)
    expect(result.processedCount).toBe(0)
    expect(result.autoVerifiedCount).toBe(0)
    expect(result.skippedCount).toBe(0)
  })

  it('auto-verifies an expired Pending Verification complaint', async () => {
    const pastDate = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    const issueDoc = {
      id: 'issue-1',
      ref: {
        id: 'issue-1',
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({ id: 'event-1' })),
          orderBy: () => ({ limit: () => ({ sequenceQuery: true }) }),
        })),
      },
      data: {
        complaintId: 'CMP-101',
        auditEventCount: 0,
        auditChainHeadHash: GENESIS_AUDIT_HASH,
        status: 'Pending Verification',
        verificationDeadline: { toMillis: () => pastDate.getTime() },
        reportedBy: 'citizen-123',
      },
    }
    mockDocs = [issueDoc]

    const result = await processExpiredPendingVerifications(new Date(), mockDb)

    expect(result.processedCount).toBe(1)
    expect(result.autoVerifiedCount).toBe(1)
    expect(result.skippedCount).toBe(0)

    // Check transaction update
    expect(transactionUpdates).toHaveLength(1)
    expect(transactionUpdates[0].data.status).toBe('Resolved')
    expect(transactionUpdates[0].data.autoVerified).toBe(true)
    expect(transactionUpdates[0].data.verificationOutcome).toBe('AUTO_VERIFIED')

    // Check transaction audit event and notification
    expect(transactionSets).toHaveLength(2)
    const auditEvent = transactionSets.find((s) => s.data.action === 'Resolution auto-verified')
    expect(auditEvent).toBeDefined()
    expect(auditEvent.data.previousStatus).toBe('Pending Verification')
    expect(auditEvent.data.newStatus).toBe('Resolved')

    const notification = transactionSets.find((s) => s.data.recipientUid === 'citizen-123')
    expect(notification).toBeDefined()
    expect(notification.data.issueId).toBe('CMP-101')
  })

  it('skips a complaint whose status changed to Disputed in the transaction re-check', async () => {
    const pastDate = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    const issueDoc = {
      id: 'issue-disputed',
      ref: {
        id: 'issue-disputed',
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({ id: 'event-2' })),
        })),
      },
      data: {
        complaintId: 'CMP-202',
        status: 'Disputed', // Citizen disputed right as the scheduler ran
        verificationDeadline: { toMillis: () => pastDate.getTime() },
        reportedBy: 'citizen-456',
      },
    }
    mockDocs = [issueDoc]

    const result = await processExpiredPendingVerifications(new Date(), mockDb)

    expect(result.processedCount).toBe(1)
    expect(result.autoVerifiedCount).toBe(0)
    expect(result.skippedCount).toBe(1)
    expect(transactionUpdates).toHaveLength(0)
    expect(transactionSets).toHaveLength(0)
  })

  it('skips a complaint whose deadline has not expired yet', async () => {
    const futureDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
    const issueDoc = {
      id: 'issue-future',
      ref: {
        id: 'issue-future',
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({ id: 'event-3' })),
        })),
      },
      data: {
        complaintId: 'CMP-303',
        status: 'Pending Verification',
        verificationDeadline: { toMillis: () => futureDate.getTime() },
        reportedBy: 'citizen-789',
      },
    }
    mockDocs = [issueDoc]

    const result = await processExpiredPendingVerifications(new Date(), mockDb)

    expect(result.processedCount).toBe(1)
    expect(result.autoVerifiedCount).toBe(0)
    expect(result.skippedCount).toBe(1)
    expect(transactionUpdates).toHaveLength(0)
  })

  function expiredIssue(metadata, hasSequence = false) {
    const events = {
      doc: (id) => ({ id, path: `issues/issue-chain/events/${id}` }),
      orderBy: (field) => ({
        limit: (count) => ({ sequenceQuery: field === 'sequence' && count === 1, hasSequence }),
      }),
    }
    return {
      id: 'issue-chain',
      ref: { id: 'issue-chain', collection: () => events },
      data: {
        status: 'Pending Verification',
        verificationDeadline: { toMillis: () => 1 },
        reportedBy: 'citizen-123',
        ...metadata,
      },
    }
  }

  it.each([{}, { auditSequence: 3, lastEventHash: 'a'.repeat(64) }])(
    'extends a verified history exactly once with legacy fields %j (#640, #920)',
    async (legacy) => {
      const first = await buildChainedComplaintEvent({
        sequence: 1,
        action: 'Submitted resolution',
        previousStatus: 'In Progress',
        newStatus: 'Pending Verification',
      })
      const issue = expiredIssue({
        auditEventCount: 1,
        auditChainHeadHash: first.eventHash,
        // Stale scheduler fields must never override the lifecycle metadata.
        ...legacy,
      }, true)
      mockDocs = [issue]
      expect((await verifyAuditChain([first], issue.data)).status).toBe('verified')

      const result = await processExpiredPendingVerifications(new Date(), mockDb)
      expect(result.autoVerifiedCount).toBe(1)
      const { data: event, docRef } = transactionSets.find(s => s.data.action)
      const updated = { ...issue.data, ...transactionUpdates[0].data }
      expect([first.sequence, event.sequence]).toEqual([1, 2])
      expect(event.prevHash).toBe(first.eventHash)
      expect(docRef.id).toBe(event.eventHash)
      expect(updated).toMatchObject({
        status: 'Resolved',
        auditEventCount: 2,
        auditChainHeadHash: event.eventHash,
      })
      expect(await verifyAuditChain([first, event], updated)).toMatchObject({
        status: 'verified', verifiedCount: 2, errors: [],
      })

      issue.data = updated
      const retry = await processExpiredPendingVerifications(new Date(), mockDb)
      expect(retry.skippedCount).toBe(1)
      expect(transactionUpdates).toHaveLength(1)
      expect(transactionSets).toHaveLength(2)
      expect(transactionSets.filter(s => s.data.recipientUid)).toHaveLength(1)
    }
  )

  it('starts at genesis for an unchained legacy history', async () => {
    mockDocs = [expiredIssue({})]
    await processExpiredPendingVerifications(new Date(), mockDb)
    const event = transactionSets[0].data
    expect(event).toMatchObject({ sequence: 1, prevHash: GENESIS_AUDIT_HASH })
    const history = [{ action: 'Legacy update' }, event]
    expect(await verifyAuditChain(history, transactionUpdates[0].data)).toMatchObject({
      status: 'verified', legacyCount: 1, verifiedCount: 1,
    })
  })

  it.each([
    [{}, true],
    [{ auditSequence: 3, lastEventHash: 'abc123prevhash' }, true],
    [{ auditEventCount: 1 }, false],
    [{ auditChainHeadHash: 'a'.repeat(64) }, false],
    [{ auditEventCount: 1, auditChainHeadHash: GENESIS_AUDIT_HASH }, false],
    [{ auditEventCount: 1, auditChainHeadHash: 'invalid' }, false],
    [{ auditEventCount: -1, auditChainHeadHash: 'a'.repeat(64) }, false],
  ])('does not reset an ambiguous chain with metadata %j', async (metadata, hasSequence) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockDocs = [expiredIssue(metadata, hasSequence)]
    const result = await processExpiredPendingVerifications(new Date(), mockDb)
    expect(result.skippedCount).toBe(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('needs reconciliation'))
    expect(transactionUpdates).toHaveLength(0)
    expect(transactionSets).toHaveLength(0)
  })

  it('drains multiple pages via startAfter cursor pagination (#640)', async () => {
    const makeDoc = (id) => {
      const issue = expiredIssue({ reportedBy: null })
      return { ...issue, id, ref: { ...issue.ref, id } }
    }
    const allDocs = [makeDoc('i1'), makeDoc('i2'), makeDoc('i3')]
    mockDocs = allDocs

    let cursorIdx = 0
    const pagedDb = {
      collection: vi.fn((colName) => {
        if (colName !== 'issues') return { doc: vi.fn(() => ({ id: 'n' })) }
        const q = {
          where: vi.fn(() => q),
          orderBy: vi.fn(() => q),
          startAfter: vi.fn((doc) => {
            cursorIdx = allDocs.findIndex((d) => d.id === doc.id) + 1
            return q
          }),
          limit: vi.fn((lim) => ({
            get: vi.fn(async () => {
              const slice = allDocs.slice(cursorIdx, cursorIdx + lim)
              return { empty: slice.length === 0, size: slice.length, docs: slice }
            }),
          })),
        }
        return q
      }),
      runTransaction: mockDb.runTransaction,
    }

    const result = await processExpiredPendingVerifications(new Date(), pagedDb, 2, { maxPages: 5 })
    expect(result.pagesProcessed).toBe(2)
    expect(result.processedCount).toBe(3)
    expect(result.autoVerifiedCount).toBe(3)
  })
})
