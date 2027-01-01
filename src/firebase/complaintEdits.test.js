// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { currentUser: { uid: 'owner-1' } },
  runTransaction: vi.fn(),
  txUpdate: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db, col, id) => `${col}/${id}`),
  runTransaction: mocks.runTransaction,
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
}))

vi.mock('./services', () => ({
  auth: mocks.auth,
  db: {},
}))

import { ComplaintEditError, saveComplaintEdits } from './complaintEdits'

const baseline = {
  id: 'cmp-1',
  title: 'Pothole on Main St',
  description: 'Large pothole near the intersection.',
  address: '123 Main Street',
  reportedBy: 'owner-1',
  status: 'Pending',
}

describe('complaintEdits transaction ownership and sanitization diffing (Issue #909)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.currentUser = { uid: 'owner-1' }
    mocks.runTransaction.mockImplementation(async (_db, fn) =>
      fn({
        get: async () => ({ data: () => ({ ...baseline }) }),
        update: mocks.txUpdate,
      })
    )
  })

  it('saves authorized sanitized edits and returns true', async () => {
    const ok = await saveComplaintEdits(
      baseline,
      { ...baseline, title: '<b>Updated Pothole</b>' },
      'owner-1'
    )
    expect(ok).toBe(true)
    expect(mocks.txUpdate).toHaveBeenCalledWith(
      'issues/cmp-1',
      expect.objectContaining({ title: 'Updated Pothole' })
    )
  })

  it('rejects unauthorized edits when reportedBy does not match ownerUid', async () => {
    mocks.runTransaction.mockImplementation(async (_db, fn) =>
      fn({
        get: async () => ({ data: () => ({ ...baseline, reportedBy: 'other-user' }) }),
        update: mocks.txUpdate,
      })
    )

    await expect(
      saveComplaintEdits(baseline, { ...baseline, title: 'New Title' }, 'owner-1')
    ).rejects.toThrow(ComplaintEditError)
    expect(mocks.txUpdate).not.toHaveBeenCalled()
  })

  it('returns false when input is unchanged after sanitization', async () => {
    const ok = await saveComplaintEdits(
      baseline,
      { ...baseline, title: '  Pothole on Main St  ' },
      'owner-1'
    )
    expect(ok).toBe(false)
    expect(mocks.txUpdate).not.toHaveBeenCalled()
  })

  it('records atomic audit event, increments editCount, and supports customDb/customAuth DI (#841)', async () => {
    const txSet = vi.fn()
    const customAuth = { currentUser: { uid: 'owner-1' } }
    const customDb = { __custom: true }
    mocks.runTransaction.mockImplementation(async (dbArg, fn) => {
      expect(dbArg).toBe(customDb)
      return fn({
        get: async () => ({ data: () => ({ ...baseline, editCount: 2 }) }),
        update: mocks.txUpdate,
        set: txSet,
      })
    })

    const ok = await saveComplaintEdits(
      baseline,
      { ...baseline, title: 'Updated Title', address: '456 Oak Ave' },
      'owner-1',
      { customDb, customAuth }
    )
    expect(ok).toBe(true)
    expect(mocks.txUpdate).toHaveBeenCalledWith(
      'issues/cmp-1',
      expect.objectContaining({
        title: 'Updated Title',
        address: '456 Oak Ave',
        editCount: 3,
        lastEditedBy: 'owner-1',
      })
    )
    expect(txSet).toHaveBeenCalledWith(
      expect.stringContaining('issues/cmp-1'),
      expect.objectContaining({
        actorUid: 'owner-1',
        action: 'Complaint edited',
        remarks: 'Citizen updated fields: title, address.',
      })
    )
  })
})
