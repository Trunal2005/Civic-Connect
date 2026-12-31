import { describe, it, expect, vi } from 'vitest'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: vi.fn((_path, handler) => handler) }))
vi.mock('firebase-admin/app', () => ({ getApps: () => [], initializeApp: vi.fn() }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), GrpcStatus: { ALREADY_EXISTS: 6 } }))
vi.mock('firebase-admin/messaging', () => ({ getMessaging: vi.fn() }))

import {
  sanitizePrivacyText,
  handleResolutionChatMessage,
} from './chatNotifications'

describe('Cloud Function Chat Notifications', () => {
  describe('sanitizePrivacyText', () => {
    it('masks phone numbers and email addresses', () => {
      const text = 'Contact officer at 9876543210 or email officer@civic.gov'
      const sanitized = sanitizePrivacyText(text)
      expect(sanitized).not.toContain('9876543210')
      expect(sanitized).not.toContain('officer@civic.gov')
      expect(sanitized).toContain('[REDACTED_PHONE]')
      expect(sanitized).toContain('[REDACTED_EMAIL]')
    })

    it('returns empty string for falsy input', () => {
      expect(sanitizePrivacyText(null)).toBe('')
      expect(sanitizePrivacyText('')).toBe('')
    })
  })

  describe('handleResolutionChatMessage', () => {
    it('dispatches notification without leaking private phone numbers or emails', async () => {
      const mockCreate = vi.fn().mockResolvedValue({ id: 'notif-1' })
      const mockIssueGet = vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({
          complaintId: 'CMP-2026-8888',
          title: 'Burst Water Pipe',
          reportedBy: 'citizen-uid-456',
          assignedOfficerId: 'officer-uid-789',
        }),
      })

      const mockFirestore = {
        collection: (name) => {
          if (name === 'issues') {
            return { doc: () => ({ get: mockIssueGet }) }
          }
          if (name === 'notifications') {
            return { doc: () => ({ create: mockCreate }) }
          }
          return {}
        },
      }

      const mockMessaging = {
        send: vi.fn().mockResolvedValue('msg-id-123'),
      }

      const snapshot = {
        data: () => ({
          senderId: 'officer-uid-789',
          senderRole: 'officer',
          senderName: 'Officer Sharma',
          content: 'I will be at the site in 15 minutes. Call 9876543210.',
        }),
      }

      const context = {
        params: {
          issueId: 'issue-doc-1',
          messageId: 'msg-999',
        },
      }

      const res = await handleResolutionChatMessage(snapshot, context, {
        firestore: mockFirestore,
        messaging: mockMessaging,
      })

      expect(res.dispatched).toBe(true)
      expect(res.recipientUid).toBe('citizen-uid-456')
      expect(res.pushDispatched).toBe(true)

      // Verify in-app notification doc was saved
      expect(mockCreate).toHaveBeenCalledTimes(1)
      const notifData = mockCreate.mock.calls[0][0]
      expect(notifData.recipientUid).toBe('citizen-uid-456')
      expect(notifData.type).toBe('resolution_chat')
      expect(notifData.issueId).toBe('CMP-2026-8888')
      expect(notifData.message).not.toContain('9876543210')
      expect(notifData.message).toContain('CMP-2026-8888')

      // Verify push payload
      expect(mockMessaging.send).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: 'issue_issue-doc-1',
          notification: expect.objectContaining({
            title: 'Municipal Officer Message',
          }),
        })
      )
    })

    it('returns false when snapshot data or issueId is missing', async () => {
      const res1 = await handleResolutionChatMessage({ data: () => null })
      expect(res1.dispatched).toBe(false)
      expect(res1.reason).toBe('no_data')

      const res2 = await handleResolutionChatMessage({ data: () => ({}) }, { params: {} })
      expect(res2.dispatched).toBe(false)
      expect(res2.reason).toBe('no_issue_id')
    })

    it('suppresses self-notifications when senderId equals recipientUid (#705)', async () => {
      const firestore = {
        collection: (name) => {
          if (name === 'issues') {
            return { doc: () => ({ get: async () => ({ exists: true, data: () => ({ assignedOfficerId: 'user-1' }) }) }) }
          }
          return {}
        },
      }
      const res = await handleResolutionChatMessage(
        { data: () => ({ senderId: 'user-1', senderRole: 'citizen' }) },
        { params: { issueId: 'CMP-1', messageId: 'm1' } },
        { firestore }
      )
      expect(res).toMatchObject({ dispatched: false, reason: 'self_notification' })
    })

    function chatDelivery({ push = true, writeError } = {}) {
      const notifications = new Map()
      const write = vi.fn((id, data) => notifications.set(id, data))
      const messaging = { send: vi.fn().mockResolvedValue('ok') }
      const firestore = {
        collection(name) {
          if (name === 'issues') {
            return { doc: () => ({ get: async () => ({ exists: true, data: () => ({ reportedBy: 'cit-1' }) }) }) }
          }
          if (name === 'users') {
            return { doc: () => ({ get: async () => ({ exists: true, data: () => ({ notificationPreferences: { push } }) }) }) }
          }
          if (name === 'notifications') {
            return {
              doc: (id) => ({
                create: async (data) => {
                  if (writeError) throw writeError
                  if (notifications.has(id)) {
                    throw Object.assign(new Error('Already exists'), { code: 6 })
                  }
                  write(id, data)
                },
              }),
            }
          }
        },
      }
      const snapshot = { data: () => ({ senderId: 'off-1', senderRole: 'officer' }) }
      const deliver = (messageId) => handleResolutionChatMessage(
        snapshot, { params: { issueId: 'CMP-77', messageId } }, { firestore, messaging }
      )
      return { deliver, write, send: messaging.send }
    }

    it('deduplicates replayed message triggers and respects push=false opt-out (#705)', async () => {
      const { deliver, write, send } = chatDelivery({ push: false })
      expect(await deliver('msg-1')).toMatchObject({ dispatched: true, pushDispatched: false })
      expect(await deliver('msg-1')).toMatchObject({
        dispatched: false, skipped: true, reason: 'duplicate_message',
      })
      expect(write).toHaveBeenCalledTimes(1)
      expect(send).not.toHaveBeenCalled()
    })

    it('writes and pushes only once for concurrent deliveries of the same message (#919)', async () => {
      const { deliver, write, send } = chatDelivery()
      const results = await Promise.all([deliver('msg-1'), deliver('msg-1')])

      expect(write).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(1)
      expect(results).toEqual(expect.arrayContaining([
        expect.objectContaining({ dispatched: true, pushDispatched: true }),
        {
          dispatched: false,
          skipped: true,
          reason: 'duplicate_message',
          notificationId: 'chat_CMP-77_msg-1',
          recipientUid: 'cit-1',
          pushDispatched: false,
        },
      ]))
    })

    it('dispatches distinct messages on the same issue independently', async () => {
      const { deliver, write, send } = chatDelivery()
      const results = await Promise.all([deliver('msg-1'), deliver('msg-2')])
      expect(results.map(result => result.notificationId)).toEqual(['chat_CMP-77_msg-1', 'chat_CMP-77_msg-2'])
      expect(write).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('recognizes an already-exists code without sending a push', async () => {
      const writeError = Object.assign(new Error('Duplicate'), { code: 'already-exists' })
      const { deliver, send } = chatDelivery({ writeError })
      expect(await deliver('msg-1')).toMatchObject({ reason: 'duplicate_message', skipped: true })
      expect(send).not.toHaveBeenCalled()
    })

    it('keeps the add fallback for messages without an ID', async () => {
      const add = vi.fn().mockResolvedValue({ id: 'generated' })
      const firestore = {
        collection: (name) => name === 'notifications'
          ? { add }
          : { doc: () => ({ get: async () => ({ exists: false }) }) },
      }
      const result = await handleResolutionChatMessage(
        { data: () => ({ senderId: 'off-1', recipientUid: 'cit-1' }) },
        { params: { issueId: 'CMP-77' } },
        { firestore }
      )
      expect(result).toMatchObject({ dispatched: true, notificationId: null })
      expect(add).toHaveBeenCalledTimes(1)
    })

    it('reports other write failures without sending a push', async () => {
      const writeError = Object.assign(new Error('Unavailable'), { code: 14 })
      const { deliver, write, send } = chatDelivery({ writeError })
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await deliver('msg-1')).toEqual({ dispatched: false, error: 'Unavailable' })
        expect(write).not.toHaveBeenCalled()
        expect(send).not.toHaveBeenCalled()
      } finally {
        log.mockRestore()
      }
    })

    it('masks national IDs and handles long strings without @ safely (#705)', () => {
      expect(sanitizePrivacyText('ID 1234-5678-9012')).toBe('ID [REDACTED_ID]')
      const longClean = 'A'.repeat(50_000)
      expect(sanitizePrivacyText(longClean)).toBe(longClean)
    })
  })
})
