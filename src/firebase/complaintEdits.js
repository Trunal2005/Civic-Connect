import { doc, runTransaction, serverTimestamp } from 'firebase/firestore'
import { auth, db } from './services'
import { buildComplaintEvent } from './complaintEvents'
import { getComplaintEditError } from '@/utils/complaintEdit'
import { sanitizeText, sanitizeMarkdown } from '@/utils/sanitize'

export class ComplaintEditError extends Error {}

function normalizedField(field, value) {
  if (typeof value !== 'string') return value
  if (field === 'description') return sanitizeMarkdown(value)
  return sanitizeText(value)
}

function generateEventId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `edit-${crypto.randomUUID()}`
  }
  return `edit-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

export function saveComplaintEdits(
  baseline,
  draft,
  ownerUid,
  { customDb = db, customAuth = auth } = {}
) {
  const session = customAuth.currentUser
  function assertCurrentSession() {
    if (!session || session.uid !== ownerUid || customAuth.currentUser !== session) {
      throw new ComplaintEditError('Your sign-in session changed. Sign in again and reopen the complaint to edit it.')
    }
  }

  const ref = doc(customDb, 'issues', baseline.id)
  // The form validates strings before saving. Trimming both sides keeps a
  // formatting-only edit from rewriting a field from an older snapshot.
  const changes = ['title', 'description', 'address']
    .map(field => [field, normalizedField(field, draft[field])])
    .filter(([field, value]) => value !== normalizedField(field, baseline[field]))

  return runTransaction(customDb, async transaction => {
    assertCurrentSession()
    const current = (await transaction.get(ref)).data()
    assertCurrentSession()
    if (!current) throw new ComplaintEditError('This complaint no longer exists')
    if (current.reportedBy !== ownerUid) {
      throw new ComplaintEditError('You can only edit your own complaints')
    }
    if (current.status !== 'Pending') {
      throw new ComplaintEditError('This complaint is no longer Pending and cannot be edited')
    }

    const patch = {}
    for (const [field, value] of changes) {
      const persisted = normalizedField(field, current[field])
      if (persisted === value) continue
      if (persisted !== normalizedField(field, baseline[field])) {
        throw new ComplaintEditError(
          `The complaint ${field} changed elsewhere. Copy your draft and reopen the complaint to review the latest details.`,
        )
      }
      patch[field] = value
    }

    const error = getComplaintEditError({ ...current, ...patch })
    if (error) throw new ComplaintEditError(error)
    const changedFields = Object.keys(patch)
    if (changedFields.length === 0) return false

    const nextEditCount = Math.max(0, Number(current.editCount) || 0) + 1
    transaction.update(ref, {
      ...patch,
      editCount: nextEditCount,
      lastEditedBy: ownerUid,
      updatedAt: serverTimestamp(),
    })

    if (typeof transaction.set === 'function') {
      const eventRef = doc(customDb, 'issues', baseline.id, 'events', generateEventId())
      transaction.set(
        eventRef,
        buildComplaintEvent({
          actorUid: ownerUid,
          action: 'Complaint edited',
          previousStatus: current.status,
          newStatus: current.status,
          remarks: `Citizen updated fields: ${changedFields.join(', ')}.`,
        })
      )
    }

    return true
  })
}
