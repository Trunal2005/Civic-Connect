import { describe, expect, it } from 'vitest'
import {
  SLA_BREACH_BONUS_POINTS,
  getComplaintWorkloadPoints,
  getDepartmentRecommendation,
  getDepartmentWorkload,
  getWorkloadSummary,
} from './departmentWorkload'

const NOW = new Date('2026-12-08T12:00:00Z').getTime()

describe('getDepartmentWorkload', () => {
  it('counts open tickets and calculates severity and age weighted scores', () => {
    const result = getDepartmentWorkload([
      { department: 'Roads', status: 'Pending', severity: 'Urgent', createdAt: NOW - 48 * 3600000 },
      { department: 'Roads', status: 'In Progress', severity: 'Low', createdAt: NOW },
      { department: 'Water', status: 'Reopened', severity: 'High', createdAt: NOW },
    ], { nowMs: NOW })

    expect(result[0]).toMatchObject({
      department: 'Roads',
      count: 2,
      workloadScore: 8,
      highSeverityCount: 1,
      agingCount: 1,
    })
    expect(result[1].workloadScore).toBe(3)
  })

  it('excludes resolved, rejected and unassigned complaints', () => {
    expect(getDepartmentWorkload([
      { department: 'Roads', status: 'Resolved' },
      { department: 'Roads', status: 'Rejected' },
      { department: '', status: 'Pending' },
      { status: 'In Progress' },
    ])).toEqual([])
  })

  it('supports configurable capacity thresholds', () => {
    const complaints = Array.from({ length: 3 }, () => ({
      department: 'Water',
      status: 'Pending',
      severity: 'Low',
    }))

    expect(getDepartmentWorkload(complaints, { threshold: 2 })[0].isOverCapacity).toBe(true)
    expect(getDepartmentWorkload(complaints, { threshold: 3 })[0].isOverCapacity).toBe(false)
  })

  it('maps complaint categories to recommended departments', () => {
    expect(getDepartmentRecommendation('Water Leakage').department).toBe('Water')
    expect(getDepartmentRecommendation('Potholes & Road Damage').department).toBe('Roads')
    expect(getDepartmentRecommendation('Other')).toBeNull()
  })

  it('adds an age component to complaint workload points', () => {
    expect(getComplaintWorkloadPoints({
      severity: 'High',
      createdAt: NOW - 48 * 3600000,
    }, NOW).totalPoints).toBe(5)
  })
})

describe('getResourceAllocationRecommendations', () => {
  it('distributes available resources according to ward demand', async () => {
    const { getResourceAllocationRecommendations } = await import('./departmentWorkload')

    const result = getResourceAllocationRecommendations(
      [
        { department: 'Roads', ward: 'Ward 1', status: 'Pending', severity: 'Urgent' },
        { department: 'Roads', ward: 'Ward 1', status: 'Pending', severity: 'High' },
        { department: 'Roads', ward: 'Ward 2', status: 'Pending', severity: 'Low' },
      ],
      [{ department: 'Roads', available: 4 }]
    )

    expect(result).toHaveLength(2)
    expect(result.reduce((sum, item) => sum + item.recommendedResources, 0)).toBe(4)
    expect(result.find((item) => item.ward === 'Ward 1').recommendedResources)
      .toBeGreaterThan(result.find((item) => item.ward === 'Ward 2').recommendedResources)
  })

  it('does not exceed available resources', async () => {
    const { getResourceAllocationRecommendations } = await import('./departmentWorkload')

    const result = getResourceAllocationRecommendations(
      Array.from({ length: 10 }, () => ({
        department: 'Water',
        ward: 'Ward 1',
        status: 'Pending',
        severity: 'Urgent',
      })),
      [{ department: 'Water', available: 2 }]
    )

    expect(result.reduce((sum, item) => sum + item.recommendedResources, 0)).toBeLessThanOrEqual(2)
  })

  it('returns no recommendations when there is no open demand', async () => {
    const { getResourceAllocationRecommendations } = await import('./departmentWorkload')

    expect(getResourceAllocationRecommendations(
      [{ department: 'Roads', ward: 'Ward 1', status: 'Resolved' }],
      [{ department: 'Roads', available: 5 }]
    )).toEqual([])
  })
})

describe('validateWorkerAssignmentEligibility', () => {
  it('accepts an eligible worker', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    expect(validateWorkerAssignmentEligibility({
      department: 'Roads',
      active: true,
      available: true,
      activeComplaints: 2,
      maxCapacity: 5,
    }, 'Roads')).toEqual({
      eligible: true,
      reasons: [],
    })
  })

  it('rejects department mismatches', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    const result = validateWorkerAssignmentEligibility({
      department: 'Water',
      active: true,
    }, 'Roads')

    expect(result.eligible).toBe(false)
    expect(result.reasons[0].code).toBe('DEPARTMENT_MISMATCH')
  })

  it('rejects inactive and unavailable workers', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    const result = validateWorkerAssignmentEligibility({
      department: 'Roads',
      active: false,
      available: false,
    }, 'Roads')

    expect(result.reasons.map((reason) => reason.code)).toEqual([
      'WORKER_INACTIVE',
      'WORKER_UNAVAILABLE',
    ])
  })

  it('enforces configurable workload limits', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    const result = validateWorkerAssignmentEligibility({
      department: 'Roads',
      activeComplaints: 4,
    }, 'Roads', { maxWorkload: 4 })

    expect(result.eligible).toBe(false)
    expect(result.reasons[0].code).toBe('WORKLOAD_LIMIT_REACHED')
  })

  it('supports existing worker capacity fields', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    const result = validateWorkerAssignmentEligibility({
      department: 'Roads',
      activeCount: 2,
      capacity: 5,
    }, 'Roads')

    expect(result.eligible).toBe(true)
  })

  it('handles incomplete worker records safely', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    expect(validateWorkerAssignmentEligibility(null, 'Roads').eligible).toBe(false)

    const result = validateWorkerAssignmentEligibility({}, 'Roads')

    expect(result.eligible).toBe(false)
    expect(result.reasons.map((reason) => reason.code)).toContain('MISSING_DEPARTMENT')
  })

  it('returns structured reasons for multiple eligibility failures', async () => {
    const { validateWorkerAssignmentEligibility } = await import('./departmentWorkload')

    const result = validateWorkerAssignmentEligibility({
      department: 'Water',
      active: false,
      available: false,
      activeComplaints: 5,
    }, 'Roads', { maxWorkload: 5 })

    expect(result.reasons.map((reason) => reason.code)).toEqual([
      'DEPARTMENT_MISMATCH',
      'WORKER_INACTIVE',
      'WORKER_UNAVAILABLE',
      'WORKLOAD_LIMIT_REACHED',
    ])
  })
})


describe('SLA-weighted workload, unassigned telemetry & load-balanced fallback (#837)', () => {
  it('adds SLA breach bonus points for breached open tickets', () => {
    const breached = getComplaintWorkloadPoints(
      { department: 'Public Safety', status: 'Pending', severity: 'High', createdAt: NOW - 200 * 3600000 },
      NOW,
      { includeSlaBreach: true }
    )
    expect(breached.isSlaBreached).toBe(true)
    expect(breached.breachPoints).toBe(SLA_BREACH_BONUS_POINTS)
    expect(breached.totalPoints).toBe(3 + 3 + SLA_BREACH_BONUS_POINTS)
  })

  it('tracks unassigned open tickets and breached counts in getWorkloadSummary', () => {
    const summary = getWorkloadSummary([
      { department: '', status: 'Pending', createdAt: NOW - 10 * 3600000 },
      { department: 'Public Safety', status: 'Pending', severity: 'High', createdAt: NOW - 200 * 3600000 },
      { department: 'Roads', status: 'Resolved', createdAt: NOW - 200 * 3600000 },
    ], { nowMs: NOW })

    expect(summary.totalOpenCount).toBe(2)
    expect(summary.unassignedCount).toBe(1)
    expect(summary.breachedCount).toBe(1)
    expect(summary.departments).toHaveLength(1)
  })

  it('suggests alternativeDepartment and loadRatio when primary department is over capacity', () => {
    const rec = getDepartmentRecommendation(
      'Potholes & Road Damage',
      [
        { department: 'Roads', count: 25, workloadScore: 80, isOverCapacity: true },
        { department: 'Sanitation', count: 4, workloadScore: 8, isOverCapacity: false },
      ],
      20
    )
    expect(rec.isOverCapacity).toBe(true)
    expect(rec.loadRatio).toBe(1.25)
    expect(rec.alternativeDepartment).toBe('Sanitation')
  })
})
