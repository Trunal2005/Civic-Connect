import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addDoc, collection, onSnapshot, serverTimestamp } from 'firebase/firestore'
import { db } from './services'
import { logAdminAudit, subscribeToAdminAudit } from './adminAudit'

vi.mock('./services', () => ({ db: {} }))
vi.mock('firebase/firestore', () => ({
  addDoc: vi.fn(),
  collection: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(),
}))

const audit = { complaintId: 'issue-42', actorId: 'admin-7', actionType: 'status_change' }
const auditRef = { path: 'issues/issue-42/adminAudit' }
const timestamp = Symbol('server timestamp')

beforeEach(() => {
  collection.mockReturnValue(auditRef)
  serverTimestamp.mockReturnValue(timestamp)
})

describe('logAdminAudit', () => {
  it('writes admin details and defaults to the complaint audit collection', async () => {
    const saved = { id: 'entry-1' }
    addDoc.mockResolvedValueOnce(saved)

    await expect(logAdminAudit(audit)).resolves.toBe(saved)

    expect(collection).toHaveBeenCalledWith(db, 'issues', audit.complaintId, 'adminAudit')
    expect(serverTimestamp).toHaveBeenCalledOnce()
    expect(addDoc).toHaveBeenCalledOnce()
    expect(addDoc).toHaveBeenCalledWith(auditRef, {
      ...audit,
      actorRole: 'admin',
      previousValue: null,
      newValue: null,
      remarks: '',
      timestamp,
    })
  })

  it('preserves supplied values and remarks', async () => {
    const entry = { ...audit, previousValue: 'Pending', newValue: 'Resolved', remarks: 'Verified on site' }
    await logAdminAudit(entry)
    expect(addDoc).toHaveBeenCalledWith(auditRef, { ...entry, actorRole: 'admin', timestamp })
  })

  it.each(['complaintId', 'actorId', 'actionType'])('rejects a missing %s before writing', async field => {
    const entry = { ...audit }
    delete entry[field]
    await expect(logAdminAudit(entry)).rejects.toThrow('Complaint ID, administrator ID and action type are required')
    expect(addDoc).not.toHaveBeenCalled()
  })

  it('propagates the original Firestore write error', async () => {
    const error = new Error('Permission denied')
    addDoc.mockRejectedValueOnce(error)
    await expect(logAdminAudit(audit)).rejects.toBe(error)
  })
})

describe('subscribeToAdminAudit', () => {
  it('emits newest entries first with document IDs and clears them on an empty update', () => {
    const onChange = vi.fn()
    subscribeToAdminAudit(audit.complaintId, onChange, vi.fn())
    expect(collection).toHaveBeenCalledWith(db, 'issues', audit.complaintId, 'adminAudit')
    const [ref, emit] = onSnapshot.mock.calls[0]
    expect(ref).toBe(auditRef)

    const older = { timestamp: new Date(1000), remarks: 'Assigned' }
    const newer = { timestamp: { toMillis: () => 2000 }, remarks: 'Resolved' }
    emit({ docs: [
      { id: 'legacy', data: () => ({ remarks: 'Undated' }) },
      { id: 'a', data: () => older },
      { id: 'b', data: () => newer },
    ] })
    expect(onChange).toHaveBeenNthCalledWith(1, [
      { id: 'b', ...newer },
      { id: 'a', ...older },
      { id: 'legacy', remarks: 'Undated' },
    ])

    emit({ docs: [] })
    expect(onChange).toHaveBeenNthCalledWith(2, [])
  })

  it('forwards listener failures to onError and unsubscribes on cleanup', () => {
    const unsubscribe = vi.fn()
    onSnapshot.mockReturnValueOnce(unsubscribe)
    const onChange = vi.fn()
    const onError = vi.fn()
    const cleanup = subscribeToAdminAudit(audit.complaintId, onChange, onError)
    const error = new Error('Listener failed')
    onSnapshot.mock.calls[0][2](error)

    expect(onError).toHaveBeenCalledWith(error)
    expect(onChange).not.toHaveBeenCalled()
    expect(unsubscribe).not.toHaveBeenCalled()
    cleanup()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('returns safe cleanup without starting a listener when the complaint ID is missing', () => {
    const cleanup = subscribeToAdminAudit(undefined, vi.fn(), vi.fn())
    expect(() => cleanup()).not.toThrow()
    expect(onSnapshot).not.toHaveBeenCalled()
  })
})
