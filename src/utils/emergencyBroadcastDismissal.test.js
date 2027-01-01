// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EMERGENCY_BANNER_DISMISS_KEY,
  dismissBroadcast,
  getBroadcastDismissKey,
  getBroadcastDismissStorageKey,
  isBroadcastDismissed,
  persistDismissedBroadcastKey,
  readDismissedBroadcastKey,
  readDismissedBroadcastMap,
  subscribeBroadcastDismissal,
} from './emergencyBroadcastDismissal'

describe('emergencyBroadcastDismissal persistence and quota guardrails (Issue #874)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('derives dismiss key from id or title:message and handles empty/invalid broadcasts', () => {
    expect(getBroadcastDismissKey({ id: '  alert-1  ' })).toBe('alert-1')
    expect(getBroadcastDismissKey({ title: 'Flood', message: 'Evacuate' })).toBe('Flood:Evacuate')
    expect(getBroadcastDismissKey({})).toBe('')
    expect(getBroadcastDismissKey(null)).toBe('')
  })

  it('persists and reads dismissal key reliably', () => {
    expect(persistDismissedBroadcastKey('alert-1')).toBe(true)
    expect(readDismissedBroadcastKey()).toBe('alert-1')
    expect(localStorage.getItem(EMERGENCY_BANNER_DISMISS_KEY)).toBe('alert-1')
  })

  it('handles storage quota errors and unavailable storage gracefully', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    expect(persistDismissedBroadcastKey('alert-2')).toBe(false)

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage disabled')
    })
    expect(readDismissedBroadcastKey()).toBe('')
  })

  it('ignores empty or whitespace-only keys', () => {
    expect(persistDismissedBroadcastKey('')).toBe(false)
    expect(persistDismissedBroadcastKey('   ')).toBe(false)
    expect(persistDismissedBroadcastKey(null)).toBe(false)
  })
})


describe('user-scoped multi-alert dismissal, TTL pruning & cross-tab sync (#844)', () => {
  beforeEach(() => {
    const store = new Map()
    const mockStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    }
    vi.stubGlobal('localStorage', mockStorage)
    Object.defineProperty(window, 'localStorage', { value: mockStorage, configurable: true })
  })

  it('isolates dismissals per user and tracks multiple alerts simultaneously', () => {
    const nowMs = 10_000
    expect(dismissBroadcast({ id: 'alert-a' }, { userId: 'user-1', nowMs })).toBe(true)
    expect(dismissBroadcast({ id: 'alert-b' }, { userId: 'user-1', nowMs })).toBe(true)

    expect(isBroadcastDismissed({ id: 'alert-a' }, { userId: 'user-1', nowMs })).toBe(true)
    expect(isBroadcastDismissed({ id: 'alert-b' }, { userId: 'user-1', nowMs })).toBe(true)
    expect(isBroadcastDismissed({ id: 'alert-a' }, { userId: 'user-2', nowMs })).toBe(false)
  })

  it('prunes expired dismissal entries automatically', () => {
    const nowMs = 50_000
    dismissBroadcast({ id: 'short-lived' }, { userId: 'user-1', ttlMs: 2_000, nowMs })
    expect(isBroadcastDismissed({ id: 'short-lived' }, { userId: 'user-1', nowMs: nowMs + 1_000 })).toBe(true)
    expect(isBroadcastDismissed({ id: 'short-lived' }, { userId: 'user-1', nowMs: nowMs + 5_000 })).toBe(false)
    expect(readDismissedBroadcastMap({ userId: 'user-1', nowMs: nowMs + 5_000 })).toEqual({})
  })

  it('notifies subscribers on cross-tab storage events', () => {
    const onChange = vi.fn()
    const unsubscribe = subscribeBroadcastDismissal(onChange, { userId: 'user-1' })
    window.dispatchEvent(new StorageEvent('storage', { key: getBroadcastDismissStorageKey('user-1') }))
    expect(onChange).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
