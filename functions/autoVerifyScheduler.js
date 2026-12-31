/**
 * Auto-verification scheduled function and sweep processor for Issue #253.
 * Automatically verifies expired complaints in "Pending Verification" status.
 */

import crypto from 'node:crypto'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore'

export const DEFAULT_MAX_PAGES = 10

const GENESIS_AUDIT_HASH = '0'.repeat(64)

async function buildAutoVerifyEvent(transaction, events, data) {
  const count = data.auditEventCount ?? 0
  const prevHash = data.auditChainHeadHash ?? GENESIS_AUDIT_HASH

  // Never guess the next link from the old scheduler's incompatible fields.
  if (!Number.isSafeInteger(count) || count < 0 || count >= Number.MAX_SAFE_INTEGER) return null
  if (typeof prevHash !== 'string' || !/^[0-9a-f]{64}$/.test(prevHash)) return null
  if ((count === 0) !== (prevHash === GENESIS_AUDIT_HASH)) return null

  if (count === 0) {
    // Firestore orderBy excludes unsequenced legacy events. A sequenced event
    // without a usable parent head needs reconciliation, not another genesis.
    const existing = await transaction.get(events.orderBy('sequence').limit(1))
    if (!existing.empty) return null
  }

  // Match canonicalAuditPayload in src/firebase/complaintEvents.js exactly.
  // Only functions/ is deployed, so keep the client SDK out of this runtime.
  const payload = {
    sequence: count + 1,
    prevHash,
    actorUid: 'system:auto-verifier',
    action: 'Resolution auto-verified',
    previousStatus: 'Pending Verification',
    newStatus: 'Resolved',
    remarks: 'Automatically resolved after 5-day citizen review window elapsed without dispute',
  }
  return {
    ...payload,
    eventHash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
    timestamp: FieldValue.serverTimestamp(),
  }
}

export function getAdminDb() {
  const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
  return getFirestore(app)
}

/**
 * Sweep and atomically resolve all Pending Verification complaints whose 5-day review deadline has passed.
 *
 * Concurrency & Idempotency Safeguards:
 * 1. Queries strictly for `status == 'Pending Verification'` and `verificationDeadline <= now`.
 * 2. Processes each complaint inside an atomic Firestore transaction.
 * 3. Inside the transaction, re-reads the complaint from the server and validates:
 *    - Still exists
 *    - Status is STILL 'Pending Verification' (rejects if citizen disputed or accepted in the interim)
 *    - Verification deadline has genuinely expired against server time
 * 4. Atomically transitions to 'Resolved', sets `autoVerified: true`, records an audit event, and adds a notification.
 */
export async function processExpiredPendingVerifications(
  nowDate = new Date(),
  db = getAdminDb(),
  batchLimit = 100,
  { maxPages = DEFAULT_MAX_PAGES } = {}
) {
  const nowTimestamp = Timestamp.fromDate(nowDate)
  const safeMaxPages = Math.max(1, Number(maxPages) || DEFAULT_MAX_PAGES)

  let processedCount = 0
  let autoVerifiedCount = 0
  let skippedCount = 0
  let pagesProcessed = 0
  let lastDoc = null
  const errors = []

  while (pagesProcessed < safeMaxPages) {
    let baseQuery = db
      .collection('issues')
      .where('status', '==', 'Pending Verification')
      .where('verificationDeadline', '<=', nowTimestamp)

    if (typeof baseQuery.orderBy === 'function') {
      baseQuery = baseQuery.orderBy('verificationDeadline', 'asc')
    }
    if (lastDoc && typeof baseQuery.startAfter === 'function') {
      baseQuery = baseQuery.startAfter(lastDoc)
    }

    const querySnap = await baseQuery.limit(batchLimit).get()
    if (!querySnap || querySnap.empty) {
      break
    }

    pagesProcessed += 1
    processedCount += querySnap.size

    for (const docSnap of querySnap.docs) {
      const issueRef = docSnap.ref
      const issueId = docSnap.id

      try {
        const outcome = await db.runTransaction(async (transaction) => {
          const freshSnap = await transaction.get(issueRef)
          if (!freshSnap.exists) {
            return { skipped: true, reason: 'Document deleted' }
          }

          const data = freshSnap.data() || {}

          // Crucial re-check: Citizen might have disputed or accepted concurrently
          if (data.status !== 'Pending Verification') {
            return { skipped: true, reason: `Status changed to ${data.status}` }
          }

          const deadline = data.verificationDeadline
          const deadlineMs = deadline?.toMillis ? deadline.toMillis() : (deadline?.seconds ? deadline.seconds * 1000 : null)

          if (!deadlineMs || deadlineMs > nowDate.getTime()) {
            return { skipped: true, reason: 'Deadline not expired in fresh snapshot' }
          }

          const events = issueRef.collection('events')
          const event = await buildAutoVerifyEvent(transaction, events, data)
          if (!event) {
            return { skipped: true, needsReconciliation: true }
          }

          // Apply atomic resolution with audit hash-chain head update
          transaction.update(issueRef, {
            status: 'Resolved',
            autoVerified: true,
            autoVerifiedAt: FieldValue.serverTimestamp(),
            resolvedAt: FieldValue.serverTimestamp(),
            verificationOutcome: 'AUTO_VERIFIED',
            auditChainHeadHash: event.eventHash,
            auditEventCount: event.sequence,
            updatedAt: FieldValue.serverTimestamp(),
          })

          // Match the lifecycle document ID and never overwrite an earlier event.
          transaction.create(events.doc(event.eventHash), event)

          // Notify citizen
          if (data.reportedBy) {
            const notifRef = db.collection('notifications').doc()
            transaction.set(notifRef, {
              recipientUid: data.reportedBy,
              recipientRole: 'citizen',
              senderUid: 'system',
              issueId: data.complaintId || issueId,
              type: 'status_update',
              title: 'Complaint Automatically Resolved',
              message: 'Your complaint was automatically marked resolved as the 5-day verification period concluded without dispute.',
              read: false,
              createdAt: FieldValue.serverTimestamp(),
            })
          }

          return { autoVerified: true }
        })

        if (outcome.autoVerified) {
          autoVerifiedCount++
        } else {
          skippedCount++
          if (outcome.needsReconciliation) {
            console.warn(`[AutoVerifier] Skipped issue ${issueId}: audit metadata needs reconciliation`)
          }
        }
      } catch (err) {
        console.error(`[AutoVerifier] Error processing issue ${issueId}:`, err)
        errors.push({ issueId, error: err.message })
      }
    }

    lastDoc = querySnap.docs[querySnap.docs.length - 1]
    if (querySnap.size < batchLimit || typeof baseQuery.startAfter !== 'function') {
      break
    }
  }

  return {
    processedCount,
    autoVerifiedCount,
    skippedCount,
    pagesProcessed,
    errors,
  }
}

/**
 * Cloud Function scheduler trigger: Runs every hour to auto-verify expired complaints.
 */
export const autoVerifyExpiredResolutions = onSchedule(
  {
    schedule: 'every 1 hours',
    timeZone: 'UTC',
    retryCount: 3,
    memory: '256MiB',
  },
  async () => {
    console.log('[AutoVerifier] Starting scheduled resolution auto-verification sweep...')
    const result = await processExpiredPendingVerifications()
    console.log('[AutoVerifier] Sweep complete:', JSON.stringify(result))
    return result
  }
)
