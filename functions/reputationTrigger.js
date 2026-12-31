/**
 * Cloud Function trigger (`onIssueStatusChanged`) to update citizen civic reputation:
 * - Resolved: +10 trustScore, +1 verifiedReportsCount
 * - Upvoted: +2 trustScore per new upvote
 * - Rejected (spam): -15 trustScore, +1 rejectedReportsCount
 */

import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'

function getAdminDb() {
  const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
  return getFirestore(app)
}

function computeTrustTier(score) {
  const s = Math.max(0, Number(score) || 0)
  if (s >= 100) return 'Ward Ambassador'
  if (s >= 50) return 'Civic Steward'
  if (s >= 20) return 'Verified Neighbor'
  return 'Newcomer'
}

export async function handleIssueReputationUpdate(change, _context = {}, customDb = null) {
  const beforeData = (change?.before && typeof change.before.data === 'function')
    ? (change.before.data() || {})
    : (change?.before || {})
  const afterData = (change?.after && typeof change.after.data === 'function')
    ? (change.after.data() || {})
    : (change?.after || {})

  const reporterUid = afterData.reportedBy || beforeData.reportedBy
  if (!reporterUid || typeof reporterUid !== 'string' || reporterUid.startsWith('system:') || reporterUid.startsWith('whatsapp:')) {
    return { skipped: true, reason: 'No citizen reporter UID' }
  }

  const beforeStatus = String(beforeData.status || '').trim().toLowerCase()
  const afterStatus = String(afterData.status || '').trim().toLowerCase()

  const beforeUpvotes = Number(beforeData.upvotesCount || 0)
  const afterUpvotes = Number(afterData.upvotesCount || 0)
  const upvoteDelta = Math.max(0, afterUpvotes - beforeUpvotes)

  let scoreDelta = upvoteDelta * 2
  let verifiedDelta = 0
  let rejectedDelta = 0

  if (afterStatus === 'resolved' && beforeStatus !== 'resolved') {
    scoreDelta += 10
    verifiedDelta += 1
  } else if (afterStatus === 'rejected' && beforeStatus !== 'rejected') {
    scoreDelta -= 15
    rejectedDelta += 1
  }

  if (scoreDelta === 0 && verifiedDelta === 0 && rejectedDelta === 0) {
    return { skipped: true, reason: 'No reputation-affecting change' }
  }

  const db = customDb || getAdminDb()
  const userRef = db.collection('users').doc(reporterUid)

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef)
    const userData = snap.exists ? (snap.data() || {}) : {}

    const nextScore = Math.max(0, (Number(userData.trustScore) || 0) + scoreDelta)
    const nextVerified = Math.max(0, (Number(userData.verifiedReportsCount) || 0) + verifiedDelta)
    const nextRejected = Math.max(0, (Number(userData.rejectedReportsCount) || 0) + rejectedDelta)
    const nextTier = computeTrustTier(nextScore)

    tx.set(
      userRef,
      {
        trustScore: nextScore,
        trustTier: nextTier,
        verifiedReportsCount: nextVerified,
        rejectedReportsCount: nextRejected,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
  })

  return {
    success: true,
    reporterUid,
    scoreDelta,
    verifiedDelta,
    rejectedDelta,
  }
}

export const onIssueStatusChanged = onDocumentUpdated(
  'issues/{issueId}',
  async (event) => handleIssueReputationUpdate(event.data, { params: event.params })
)
