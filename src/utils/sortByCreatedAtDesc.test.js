import { describe, expect, it } from 'vitest'
import { resolveCreatedAtSortValue, sortByCreatedAtDesc } from './sortByCreatedAtDesc'

describe('sortByCreatedAtDesc multi-format timestamp sorting (#842)', () => {
  it('handles null, undefined, non-array inputs, and null elements safely', () => {
    expect(sortByCreatedAtDesc(null)).toEqual([])
    expect(sortByCreatedAtDesc(undefined)).toEqual([])
    expect(sortByCreatedAtDesc([null, { id: 'a', createdAt: 1000 }, undefined])).toEqual([
      { id: 'a', createdAt: 1000 },
    ])
  })

  it('sorts mixed Timestamp, { seconds }, Date, ISO strings, pending null, and malformed dates cleanly', () => {
    const tBase = Date.UTC(2026, 10, 10, 12, 0, 0)
    const items = [
      { id: 'bad', createdAt: 'not-a-date' },
      { id: 'iso-old', createdAt: new Date(tBase - 30_000).toISOString() },
      { id: 'plain-obj', createdAt: { seconds: Math.floor((tBase - 10_000) / 1000), nanoseconds: 0 } },
      { id: 'date-mid', createdAt: new Date(tBase - 20_000) },
      { id: 'ts-new', createdAt: { toMillis: () => tBase } },
      { id: 'pending', createdAt: null },
    ]

    const sorted = sortByCreatedAtDesc(items)
    expect(sorted.map((i) => i.id)).toEqual([
      'pending',
      'ts-new',
      'plain-obj',
      'date-mid',
      'iso-old',
      'bad',
    ])
  })

  it('never produces NaN and supports deterministic tie-breaking', () => {
    expect(resolveCreatedAtSortValue('invalid')).toBe(-Infinity)
    expect(resolveCreatedAtSortValue(null)).toBe(Infinity)

    const tied = [
      { id: 'b', createdAt: 5000 },
      { id: 'a', createdAt: 5000 },
    ]
    expect(sortByCreatedAtDesc(tied, { deterministicTieBreak: true }).map((i) => i.id)).toEqual([
      'a',
      'b',
    ])
  })
})
