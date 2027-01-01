import { describe, it, expect, vi } from 'vitest'
import {
  resolveComplaintWard,
  validateComplaintJurisdiction,
  filterComplaintsForAnalytics,
  calculateWardHealthScorecards,
  exportWardScorecardsCsv,
  computeWardConfidence,
  detectWardRegressions,
  summarizeAnalyticsExclusions,
} from './wardHealthScorecard'

import { downloadCsv } from './csv'

vi.mock('./csv', async importOriginal => ({ ...await importOriginal(), downloadCsv: vi.fn() }))

describe('filterComplaintsForAnalytics', () => {
  const nowMs = 1700000000000 // fixed reference time
  const dayMs = 24 * 60 * 60 * 1000

  const mockComplaints = [
    {
      id: 'c1',
      category: 'Potholes & Road Damage',
      status: 'Resolved',
      createdAt: nowMs - 10 * dayMs, // 10 days ago
      resolvedAt: nowMs - 9.5 * dayMs, // resolved in 12h (fast)
    },
    {
      id: 'c2',
      category: 'Water Leakage',
      status: 'Resolved',
      createdAt: nowMs - 45 * dayMs, // 45 days ago
      resolvedAt: nowMs - 43 * dayMs, // resolved in 48h (standard)
    },
    {
      id: 'c3',
      category: 'Garbage & Sanitation',
      status: 'Pending',
      createdAt: nowMs - 120 * dayMs, // 120 days ago (old)
    },
  ]

  it('filters by timeWindow (30 days vs 90 days vs 365 days)', () => {
    const last30 = filterComplaintsForAnalytics(mockComplaints, { timeWindow: '30' }, nowMs)
    expect(last30).toHaveLength(1)
    expect(last30[0].id).toBe('c1')

    const last90 = filterComplaintsForAnalytics(mockComplaints, { timeWindow: '90' }, nowMs)
    expect(last90).toHaveLength(2)

    const all = filterComplaintsForAnalytics(mockComplaints, { timeWindow: 'all' }, nowMs)
    expect(all).toHaveLength(3)
  })

  it('filters by category', () => {
    const water = filterComplaintsForAnalytics(mockComplaints, { category: 'Water Leakage' }, nowMs)
    expect(water).toHaveLength(1)
    expect(water[0].id).toBe('c2')
  })

  it('filters by resolution speed (fast, standard, slow)', () => {
    const fast = filterComplaintsForAnalytics(mockComplaints, { resolutionSpeed: 'fast' }, nowMs)
    expect(fast).toHaveLength(1)
    expect(fast[0].id).toBe('c1')

    const standard = filterComplaintsForAnalytics(mockComplaints, { resolutionSpeed: 'standard' }, nowMs)
    expect(standard).toHaveLength(1)
    expect(standard[0].id).toBe('c2')
  })
})

describe('calculateWardHealthScorecards', () => {
  const nowMs = Date.now()
  const mockWards = [
    {
      wardId: 'WARD-01',
      wardName: 'Central Civic Core',
      zoneName: 'Zone A',
      councilorOffice: 'Office 1',
      helpline: '1800-11-2201',
      positions: [[28.61, 77.202], [28.61, 77.216]],
      center: [28.61, 77.209],
    },
    {
      wardId: 'WARD-02',
      wardName: 'Heritage Ward',
      zoneName: 'Zone B',
      councilorOffice: 'Office 2',
      helpline: '1800-11-2202',
      positions: [[28.616, 77.216], [28.622, 77.232]],
      center: [28.62, 77.22],
    },
  ]

  const complaints = [
    {
      id: 'comp-1',
      wardId: 'WARD-01',
      category: 'Streetlight Issues',
      status: 'Resolved',
      createdAt: nowMs - 12 * 3600 * 1000,
      resolvedAt: nowMs - 2 * 3600 * 1000, // 10h ART
      feedback: { rating: 5 },
    },
    {
      id: 'comp-2',
      wardId: 'WARD-01',
      category: 'Potholes & Road Damage',
      status: 'Resolved',
      createdAt: nowMs - 20 * 3600 * 1000,
      resolvedAt: nowMs - 6 * 3600 * 1000, // 14h ART
      feedback: { rating: 4 },
    },
    {
      id: 'comp-3',
      wardId: 'WARD-02',
      category: 'Water Leakage',
      status: 'Pending',
      createdAt: nowMs - 100 * 3600 * 1000, // breached SLA
    },
  ]

  it('keeps complaints without a matching ward unassigned', () => {
    const complaint = {
      id: 'unassigned-1',
      status: 'Pending',
      createdAt: nowMs,
      address: 'Unknown location',
    }

    expect(resolveComplaintWard(complaint, mockWards)).toBeNull()

    const result = calculateWardHealthScorecards(
      [complaint],
      mockWards,
      {},
      nowMs
    )

    expect(result.wardScorecards.every((ward) => ward.totalIssues === 0)).toBe(true)
    expect(result.unassignedComplaints).toEqual([complaint])
    expect(result.citywideSummary.totalComplaints).toBe(1)
  })

  it('computes ART, SLA Compliance Rate, CSI, and Health Score for each ward', () => {
    const { wardScorecards, citywideSummary } = calculateWardHealthScorecards(
      complaints,
      mockWards,
      {},
      nowMs
    )

    expect(wardScorecards).toHaveLength(2)

    const ward1 = wardScorecards.find((w) => w.wardId === 'WARD-01')
    expect(ward1).toBeDefined()
    expect(ward1.totalIssues).toBe(2)
    expect(ward1.resolvedIssues).toBe(2)
    expect(ward1.averageResolutionTimeHours).toBe(12) // (10 + 14) / 2
    expect(ward1.slaComplianceRate).toBe(100)
    expect(ward1.citizenSatisfactionStars).toBe(4.5)
    expect(ward1.healthScore).toBeGreaterThanOrEqual(85)
    expect(ward1.healthGrade).toBe('A')
    expect(ward1.budgetPriority).toContain('Baseline')

    const ward2 = wardScorecards.find((w) => w.wardId === 'WARD-02')
    expect(ward2).toBeDefined()
    expect(ward2.totalIssues).toBe(1)
    expect(ward2.resolvedIssues).toBe(0)
    expect(ward2.slaComplianceRate).toBe(0)
    expect(ward2.healthScore).toBeLessThan(60)

    // Citywide summary
    expect(citywideSummary.totalComplaints).toBe(3)
    expect(citywideSummary.resolvedComplaints).toBe(2)
    expect(citywideSummary.topPerformingWard.wardId).toBe('WARD-01')
    expect(citywideSummary.mostDistressedWard.wardId).toBe('WARD-02')
  })
})

describe('exportWardScorecardsCsv', () => {
  it('builds CSV rows and triggers download', () => {
    const scorecards = [
      {
        wardId: 'WARD-01',
        wardName: 'Connaught',
        zoneName: 'Central',
        totalIssues: 10,
        resolvedIssues: 8,
        openIssues: 2,
        averageResolutionTimeHours: 14.5,
        slaComplianceRate: 90,
        citizenSatisfactionStars: 4.5,
        healthScore: 88,
        healthGrade: 'A',
        budgetPriority: 'Low',
        topCategory: 'Roads',
        councilorOffice: 'Main Office',
        helpline: '112',
      },
    ]

    const filters = { category: 'Water' }
    exportWardScorecardsCsv(scorecards, filters, new Date(), {
      filters, evaluated: 10, status: 'Partial', period: 'All dates', policyVersion: '1.0.0',
    })
    expect(downloadCsv).toHaveBeenCalledWith(expect.stringContaining('.csv'),
      expect.stringContaining('Partial | All dates | category Water | 10 records evaluated | Policy v1.0.0'))

  })
})

describe('validateComplaintJurisdiction', () => {
  const wards = [
    {
      wardId: 'WARD-01',
      positions: [
        [28.61, 77.202],
        [28.61, 77.216],
        [28.622, 77.216],
        [28.622, 77.202],
        [28.61, 77.202],
      ],
    },
    {
      wardId: 'WARD-02',
      positions: [
        [28.61, 77.216],
        [28.61, 77.232],
        [28.622, 77.232],
        [28.622, 77.216],
        [28.61, 77.216],
      ],
    },
  ]

  it('accepts complaints assigned to their geographic ward', () => {
    const result = validateComplaintJurisdiction(
      { wardId: 'WARD-01', latitude: 28.615, longitude: 77.209 },
      wards
    )

    expect(result.status).toBe('valid')
    expect(result.isValid).toBe(true)
    expect(result.detectedWardId).toBe('WARD-01')
  })

  it('detects complaints assigned to the wrong ward', () => {
    const result = validateComplaintJurisdiction(
      { wardId: 'WARD-01', latitude: 28.615, longitude: 77.225 },
      wards
    )

    expect(result.status).toBe('mismatch')
    expect(result.isValid).toBe(false)
    expect(result.assignedWardId).toBe('WARD-01')
    expect(result.detectedWardId).toBe('WARD-02')
  })

  it('identifies complaints without an assigned ward', () => {
    const result = validateComplaintJurisdiction(
      { latitude: 28.615, longitude: 77.209 },
      wards
    )

    expect(result.status).toBe('unassigned')
    expect(result.detectedWardId).toBe('WARD-01')
  })

  it('identifies coordinates outside configured ward boundaries', () => {
    const result = validateComplaintJurisdiction(
      { wardId: 'WARD-01', latitude: 28.7, longitude: 77.3 },
      wards
    )

    expect(result.status).toBe('outside_boundaries')
    expect(result.detectedWardId).toBeNull()
  })

  it('rejects missing or invalid coordinates', () => {
    const result = validateComplaintJurisdiction(
      { wardId: 'WARD-01', latitude: 95, longitude: 77 },
      wards
    )

    expect(result.status).toBe('invalid_coordinates')
    expect(result.isValid).toBe(false)
  })

  it('accepts coordinates exactly on a ward boundary', () => {
    const result = validateComplaintJurisdiction(
      { wardId: 'WARD-01', latitude: 28.615, longitude: 77.202 },
      wards
    )

    expect(result.status).toBe('valid')
  })

  it('compares ward IDs without case sensitivity', () => {
    const result = validateComplaintJurisdiction(
      { wardId: 'ward-01', latitude: 28.615, longitude: 77.209 },
      wards
    )

    expect(result.status).toBe('valid')
  })
})


describe('wardHealthScorecard confidence, regression detection & exclusions (#838)', () => {
  it('classifies sample confidence tiers and smooths low-volume ward scores', () => {
    expect(computeWardConfidence(0, 100)).toEqual({ confidence: 'low', smoothedScore: null })
    const low = computeWardConfidence(1, 100, { priorScore: 75, priorWeight: 10 })
    const high = computeWardConfidence(30, 100, { priorScore: 75, priorWeight: 10 })
    expect(low.confidence).toBe('low')
    expect(high.confidence).toBe('high')
    expect(high.smoothedScore).toBeGreaterThan(low.smoothedScore)
  })

  it('detects SLA drops, backlog spikes, and turnaround degradations across windows', () => {
    const alerts = detectWardRegressions(
      [{ wardId: 'W1', wardName: 'Ward 1', slaComplianceRate: 60, overdueBacklog: 8, avgResolutionHours: 40 }],
      [{ wardId: 'W1', wardName: 'Ward 1', slaComplianceRate: 85, overdueBacklog: 2, avgResolutionHours: 20 }]
    )
    expect(alerts.map((a) => a.type)).toEqual(['sla_drop', 'backlog_spike', 'turnaround_degradation'])
    expect(alerts[0].severity).toBe('high')
  })

  it('summarizes excluded complaints missing createdAt or resolvedAt durations', () => {
    const nowMs = 1700000000000
    const summary = summarizeAnalyticsExclusions(
      [
        { id: '1', status: 'Pending' },
        { id: '2', status: 'Pending', createdAt: nowMs + 60_000 },
        { id: '3', status: 'Resolved', createdAt: nowMs - 60_000 },
      ],
      nowMs
    )
    expect(summary).toEqual({
      total: 3,
      missingCreatedAt: 1,
      futureCreatedAt: 1,
      missingResolvedDuration: 1,
    })
  })
})
