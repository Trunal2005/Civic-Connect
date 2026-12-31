/**
 * Cloud Function Trigger for Threaded Citizen-to-Officer Resolution Chat Channel
 * Dispatches real-time web push & badge notifications while keeping phone numbers and emails completely private.
 */

import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, GrpcStatus } from 'firebase-admin/firestore'
import { getMessaging } from 'firebase-admin/messaging'

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi
const AADHAAR_SSN_REGEX = /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}\b|\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g
const PHONE_REGEX = /(\+?\d{1,3}[-.\s]?)?\(?\d{3,5}\)?[-.\s]?\d{3,5}[-.\s]?\d{3,5}/g

/**
 * Sanitizes notification text to guarantee zero PII exposure (ReDoS-safe email guard + ID/phone masking).
 */
export function sanitizePrivacyText(text) {
  if (!text || typeof text !== 'string') return ''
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

/**
 * Pure handler for message creation in issues/{issueId}/messages/{messageId}
 */
export async function handleResolutionChatMessage(snapshot, context = {}, options = {}) {
  try {
    const data = snapshot && typeof snapshot.data === 'function' ? snapshot.data() : null
    if (!data) return { dispatched: false, reason: 'no_data' }

    const issueId = context.params?.issueId || data.issueId
    if (!issueId) return { dispatched: false, reason: 'no_issue_id' }

    const senderRole = data.senderRole || 'citizen'
    const senderId = data.senderId

    const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
    const firestore = options.firestore || getFirestore(app)

    // Lookup issue to resolve the other party
    let recipientUid = data.recipientUid || null
    // Chat uses the document ID; people know the complaint by its complaintId.
    let displayId = issueId
    try {
      const issueDoc = await firestore.collection('issues').doc(issueId).get()
      if (issueDoc.exists) {
        const issueData = issueDoc.data() || {}
        displayId = issueData.complaintId || issueId
        if (!recipientUid) {
          recipientUid =
            senderRole === 'citizen'
              ? issueData.assignedOfficerId || null
              : issueData.reportedBy || null
        }
      }
    } catch (err) {
      console.warn('[ChatNotifications] Could not fetch parent issue:', err.message)
    }

    // Suppress self-notifications when sender and recipient match
    if (senderId && recipientUid && senderId === recipientUid) {
      return { dispatched: false, reason: 'self_notification', recipientUid }
    }

    const messageId = String(context.params?.messageId || '').trim()
    const deterministicNotifId = messageId ? `chat_${issueId}_${messageId}` : null

    // Check push opt-out preference when recipientUid is known
    let pushAllowed = true
    if (recipientUid && firestore) {
      try {
        const usersCol = firestore.collection('users')
        if (typeof usersCol?.doc === 'function') {
          const userSnap = await usersCol.doc(recipientUid).get()
          if (userSnap?.exists && userSnap.data()?.notificationPreferences?.push === false) {
            pushAllowed = false
          }
        }
      } catch (err) {
        console.warn('[ChatNotifications] Could not read user push preference:', err.message)
      }
    }

    const title =
      senderRole === 'citizen'
        ? 'Citizen Message Received'
        : 'Municipal Officer Message'

    // Generic body preserving complete privacy (no phone numbers, IDs, or email addresses)
    const body = sanitizePrivacyText(
      `New resolution update regarding complaint #${displayId}.`
    )

    const notificationPayload = {
      recipientUid,
      recipientRole: senderRole === 'citizen' ? 'admin' : 'citizen',
      senderUid: senderId,
      issueId: displayId,
      type: 'resolution_chat',
      title,
      message: body,
      read: false,
      createdAt: new Date(),
    }

    const notifications = firestore.collection('notifications')
    if (deterministicNotifId) {
      // Only the invocation that creates the notification may send the push.
      try {
        await notifications.doc(deterministicNotifId).create(notificationPayload)
      } catch (err) {
        if (err.code !== GrpcStatus.ALREADY_EXISTS && err.code !== 'already-exists') throw err
        return {
          dispatched: false,
          skipped: true,
          reason: 'duplicate_message',
          notificationId: deterministicNotifId,
          recipientUid,
          pushDispatched: false,
        }
      }
    } else {
      await notifications.add(notificationPayload)
    }

    // Dispatch Web Push notification via FCM if allowed and messaging instance is provided
    let pushDispatched = false
    if (options.messaging && pushAllowed) {
      try {
        await options.messaging.send({
          topic: `issue_${issueId}`,
          notification: { title, body },
          data: {
            issueId,
            type: 'resolution_chat',
            messageId,
          },
        })
        pushDispatched = true
      } catch (pushErr) {
        console.warn('[ChatNotifications] Web Push notification skipped or failed:', pushErr.message)
      }
    }

    return {
      dispatched: true,
      recipientUid,
      pushDispatched,
      pushAllowed,
      notificationId: deterministicNotifId,
      title,
      body,
    }
  } catch (err) {
    console.error('[ChatNotifications] Failed to process message notification:', err)
    return { dispatched: false, error: err.message }
  }
}

/**
 * Cloud Function Trigger on new message document
 */
export const onResolutionMessageCreated = onDocumentCreated(
  'issues/{issueId}/messages/{messageId}',
  async (event) => {
    const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
    const firestore = getFirestore(app)
    let messaging = null
    try {
      messaging = getMessaging(app)
    } catch {
      // Messaging might not be configured in mock/emulator environments
    }

    return handleResolutionChatMessage(event.data, event, {
      firestore,
      messaging,
    })
  }
)
