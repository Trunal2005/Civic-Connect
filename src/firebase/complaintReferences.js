import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
} from 'firebase/firestore'
import { db } from './services'

function sanitizeReferenceInput(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('/')) return ''
  return trimmed
}

/**
 * Resolves a citizen's complaint reference (document ID or tracking ID) to its Firestore document ID.
 *
 * Accepts either:
 * - The Firestore document ID
 * - The public complaint tracking ID (e.g. 'CMP-2026-0001')
 *
 * Supports `{ requireOwnership = false, customDb = db }` so sensitive edit/appeal flows can
 * restrict resolution strictly to `reportedBy === userId` or `mergedReporters`.
 */
export async function resolveCitizenComplaintDocumentId(
  issueId,
  userId,
  { requireOwnership = false, customDb = db } = {}
) {
  const cleanIssueId = sanitizeReferenceInput(issueId)
  const cleanUserId = typeof userId === 'string' ? userId.trim() : ''
  if (!cleanIssueId || !cleanUserId) return null

  // 1. First, check whether the supplied reference is already a document ID.
  try {
    const directSnapshot = await getDoc(doc(customDb, 'issues', cleanIssueId))

    if (directSnapshot.exists()) {
      const data = directSnapshot.data() || {}
      const isOwner = data.reportedBy === cleanUserId
      const mergedReporters = data.mergedReporters || data.mergedFromUids || []
      const isMergedReporter = Array.isArray(mergedReporters) && mergedReporters.includes(cleanUserId)

      if (isOwner || isMergedReporter) {
        return directSnapshot.id
      }

      if (requireOwnership) {
        return null
      }

      // Readable civic complaint (e.g. viewed via map pin or duplicate detection)
      return directSnapshot.id
    }
  } catch (error) {
    // A public tracking ID may not be a readable document ID.
    // Continue to the scoped lookups only for permission errors.
    if (error?.code !== 'permission-denied') {
      throw error
    }
  }

  // 2. Resolve tracking ID within current citizen's owned complaints.
  const ownerQuery = query(
    collection(customDb, 'issues'),
    where('complaintId', '==', cleanIssueId),
    where('reportedBy', '==', cleanUserId),
    limit(1),
  )

  const ownerSnapshot = await getDocs(ownerQuery)
  if (!ownerSnapshot.empty) {
    return ownerSnapshot.docs[0].id
  }

  // 3. Resolve tracking ID within consolidated tickets where citizen is a merged reporter.
  try {
    const mergedQuery = query(
      collection(customDb, 'issues'),
      where('complaintId', '==', cleanIssueId),
      where('mergedReporters', 'array-contains', cleanUserId),
      limit(1),
    )

    const mergedSnapshot = await getDocs(mergedQuery)
    if (!mergedSnapshot.empty) {
      return mergedSnapshot.docs[0].id
    }
  } catch (error) {
    if (error?.code !== 'permission-denied') {
      throw error
    }
  }

  return null
}

/**
 * Resolves multiple complaint references in bounded concurrent chunks, deduplicating inputs.
 */
export async function resolveCitizenComplaintDocumentIds(
  issueIds = [],
  userId,
  { requireOwnership = false, customDb = db, concurrency = 5 } = {}
) {
  const results = new Map()
  if (!Array.isArray(issueIds) || issueIds.length === 0 || !userId) {
    return results
  }

  const uniqueRefs = [...new Set(issueIds.filter((id) => typeof id === 'string' && id.trim()))]
  const chunkSize = Math.max(1, Number(concurrency) || 5)

  for (let i = 0; i < uniqueRefs.length; i += chunkSize) {
    const chunk = uniqueRefs.slice(i, i + chunkSize)
    const resolved = await Promise.all(
      chunk.map(async (ref) => [
        ref,
        await resolveCitizenComplaintDocumentId(ref, userId, { requireOwnership, customDb }),
      ])
    )
    for (const [ref, docId] of resolved) {
      results.set(ref, docId)
    }
  }

  return results
}
