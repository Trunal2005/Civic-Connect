import { getSlaDurationHours, isSlaBreached, parseTimestamp } from './sla'

export const STANDARD_DEPARTMENTS = [
  'Roads',
  'Sanitation',
  'Electricity',
  'Water',
  'Public Safety',
]

const STANDARD_DEPT_LOOKUP = new Map([
  ...STANDARD_DEPARTMENTS.map((dept) => [dept.toLowerCase(), dept]),
  ['roads & infrastructure', 'Roads'],
  ['public works department', 'Roads'],
  ['sanitation & waste management', 'Sanitation'],
  ['waste management & sanitation', 'Sanitation'],
  ['public health & sanitation', 'Sanitation'],
  ['street lighting & electrical', 'Electricity'],
  ['electrical & power infrastructure', 'Electricity'],
  ['water supply & drainage', 'Water'],
  ['water works & sewerage board', 'Water'],
  ['municipal enforcement', 'Public Safety'],
  ['traffic & mobility', 'Public Safety'],
])

/**
 * Safely divides numerator by denominator, returning null when denominator <= 0.
 *
 * @param {number} numerator
 * @param {number} denominator
 * @returns {number | null}
 */
export function safeDivide(numerator, denominator) {
  if (
    typeof numerator !== 'number' ||
    typeof denominator !== 'number' ||
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return null
  }
  return numerator / denominator
}

/**
 * Normalizes a department name, returning null for unassigned/empty values.
 *
 * @param {string} department
 * @returns {string | null}
 */
export function normalizeAssignedDepartment(department) {
  if (typeof department !== 'string') return null
  const trimmed = department.trim()
  if (!trimmed || trimmed.toLowerCase() === 'unassigned') return null
  return STANDARD_DEPT_LOOKUP.get(trimmed.toLowerCase()) || trimmed
}

/**
 * Maps SLA compliance % to a semantic visual tone.
 *
 * @param {number | null} slaComplianceRate
 * @returns {'good' | 'warning' | 'critical' | 'neutral'}
 */
export function getSlaComplianceTone(slaComplianceRate) {
  if (typeof slaComplianceRate !== 'number' || !Number.isFinite(slaComplianceRate)) {
    return 'neutral'
  }
  if (slaComplianceRate >= 85) return 'good'
  if (slaComplianceRate >= 65) return 'warning'
  return 'critical'
}

/**
 * Maps overdue backlog count to a semantic visual tone.
 *
 * @param {number} overdueBacklog
 * @returns {'good' | 'warning' | 'critical'}
 */
export function getBacklogTone(overdueBacklog) {
  if (typeof overdueBacklog !== 'number' || overdueBacklog <= 0) return 'good'
  if (overdueBacklog <= 2) return 'warning'
  return 'critical'
}

/**
 * Maps average resolution turnaround (hours) against department SLA target.
 *
 * @param {number | null} avgResolutionHours
 * @param {number} slaTargetHours
 * @returns {'good' | 'warning' | 'critical' | 'neutral'}
 */
export function getTurnaroundTone(avgResolutionHours, slaTargetHours) {
  if (
    typeof avgResolutionHours !== 'number' ||
    !Number.isFinite(avgResolutionHours) ||
    typeof slaTargetHours !== 'number' ||
    slaTargetHours <= 0
  ) {
    return 'neutral'
  }
  if (avgResolutionHours <= slaTargetHours * 0.75) return 'good'
  if (avgResolutionHours <= slaTargetHours) return 'warning'
  return 'critical'
}

function isComplaintSlaCompliant(complaint, nowMs) {
  const statusLower = (complaint.status || '').toLowerCase()
  if (statusLower === 'rejected') return true
  if (complaint.slaPause?.isPaused === true) return true

  if (statusLower === 'resolved') {
    const createdMs = parseTimestamp(complaint.createdAt)
    const resolvedMs =
      parseTimestamp(complaint.resolvedAt) || parseTimestamp(complaint.updatedAt)

    if (!createdMs || !resolvedMs) return true

    const effectiveDeadlineMs = parseTimestamp(complaint.effectiveSlaDeadline)
    const durationHours = getSlaDurationHours(complaint.category, complaint.department)
    const targetMs = effectiveDeadlineMs || createdMs + durationHours * 3600000
    return resolvedMs <= targetMs
  }

  return !isSlaBreached(complaint, nowMs)
}

function createDepartmentBucket(department) {
  return {
    department,
    slaTargetHours: getSlaDurationHours(null, department),
    totalAssigned: 0,
    resolvedCount: 0,
    resolvedWithDurationCount: 0,
    totalResolutionHours: 0,
    slaCompliantCount: 0,
    overdueBacklog: 0,
  }
}

/**
 * Computes Municipal Department Performance & SLA Compliance Scorecards
 * across assigned complaints.
 *
 * @param {Array<Object>} [complaints=[]]
 * @param {number} [nowMs=Date.now()]
 * @returns {{
 *   departments: Array<{
 *     department: string,
 *     slaTargetHours: number,
 *     totalAssigned: number,
 *     resolvedCount: number,
 *     avgResolutionHours: number | null,
 *     slaComplianceRate: number | null,
 *     overdueBacklog: number,
 *     complianceTone: 'good' | 'warning' | 'critical' | 'neutral',
 *     backlogTone: 'good' | 'warning' | 'critical',
 *     turnaroundTone: 'good' | 'warning' | 'critical' | 'neutral',
 *   }>,
 *   summary: {
 *     totalAssigned: number,
 *     totalResolved: number,
 *     avgResolutionHours: number | null,
 *     slaComplianceRate: number | null,
 *     overdueBacklog: number,
 *   }
 * }}
 */
export function calculateDepartmentScorecards(complaints = [], nowMs = Date.now()) {
  const buckets = new Map(
    STANDARD_DEPARTMENTS.map((dept) => [dept, createDepartmentBucket(dept)])
  )

  let summaryAssigned = 0
  let summaryResolved = 0
  let summaryResolvedWithDuration = 0
  let summaryTotalResolutionHours = 0
  let summarySlaCompliant = 0
  let summaryOverdueBacklog = 0

  if (Array.isArray(complaints)) {
    for (const complaint of complaints) {
      if (!complaint || typeof complaint !== 'object') continue
      const department = normalizeAssignedDepartment(complaint.department)
      if (!department) continue

      if (!buckets.has(department)) {
        buckets.set(department, createDepartmentBucket(department))
      }

      const bucket = buckets.get(department)
      bucket.totalAssigned += 1
      summaryAssigned += 1

      const statusLower = (complaint.status || '').toLowerCase()
      const isResolved = statusLower === 'resolved'
      const isRejected = statusLower === 'rejected'

      if (isResolved) {
        bucket.resolvedCount += 1
        summaryResolved += 1

        const createdMs = parseTimestamp(complaint.createdAt)
        const resolvedMs =
          parseTimestamp(complaint.resolvedAt) || parseTimestamp(complaint.updatedAt)

        if (createdMs && resolvedMs) {
          const durationHours = Math.max(0, resolvedMs - createdMs) / 3600000
          bucket.resolvedWithDurationCount += 1
          bucket.totalResolutionHours += durationHours
          summaryResolvedWithDuration += 1
          summaryTotalResolutionHours += durationHours
        }
      }

      if (isComplaintSlaCompliant(complaint, nowMs)) {
        bucket.slaCompliantCount += 1
        summarySlaCompliant += 1
      }

      if (
        !isResolved &&
        !isRejected &&
        complaint.slaPause?.isPaused !== true &&
        isSlaBreached(complaint, nowMs)
      ) {
        bucket.overdueBacklog += 1
        summaryOverdueBacklog += 1
      }
    }
  }

  const departments = Array.from(buckets.values())
    .map((bucket) => {
      const avgRaw = safeDivide(
        bucket.totalResolutionHours,
        bucket.resolvedWithDurationCount
      )
      const complianceRaw = safeDivide(bucket.slaCompliantCount, bucket.totalAssigned)

      const avgResolutionHours =
        avgRaw !== null ? Math.round(avgRaw * 10) / 10 : null
      const slaComplianceRate =
        complianceRaw !== null ? Math.round(complianceRaw * 1000) / 10 : null

      return {
        department: bucket.department,
        slaTargetHours: bucket.slaTargetHours,
        totalAssigned: bucket.totalAssigned,
        resolvedCount: bucket.resolvedCount,
        avgResolutionHours,
        slaComplianceRate,
        overdueBacklog: bucket.overdueBacklog,
        complianceTone: getSlaComplianceTone(slaComplianceRate),
        backlogTone: getBacklogTone(bucket.overdueBacklog),
        turnaroundTone: getTurnaroundTone(avgResolutionHours, bucket.slaTargetHours),
      }
    })
    .sort((a, b) => b.totalAssigned - a.totalAssigned || a.department.localeCompare(b.department))

  const summaryAvgRaw = safeDivide(
    summaryTotalResolutionHours,
    summaryResolvedWithDuration
  )
  const summaryComplianceRaw = safeDivide(summarySlaCompliant, summaryAssigned)

  return {
    departments,
    summary: {
      totalAssigned: summaryAssigned,
      totalResolved: summaryResolved,
      avgResolutionHours:
        summaryAvgRaw !== null ? Math.round(summaryAvgRaw * 10) / 10 : null,
      slaComplianceRate:
        summaryComplianceRaw !== null
          ? Math.round(summaryComplianceRaw * 1000) / 10
          : null,
      overdueBacklog: summaryOverdueBacklog,
    },
  }
}


/**
 * Computes a composite 0-100 department health index and grade from SLA compliance,
 * turnaround efficiency against target, and overdue backlog.
 */
export function computeDepartmentHealthScore(scorecard) {
  if (!scorecard || !Number(scorecard.totalAssigned)) {
    return { score: null, grade: 'N/A', status: 'neutral' }
  }

  const compliance = Number.isFinite(scorecard.slaComplianceRate)
    ? Math.min(100, Math.max(0, scorecard.slaComplianceRate))
    : 100

  let turnaroundScore = 100
  if (
    Number.isFinite(scorecard.avgResolutionHours) &&
    Number.isFinite(scorecard.slaTargetHours) &&
    scorecard.slaTargetHours > 0
  ) {
    const ratio = scorecard.avgResolutionHours / scorecard.slaTargetHours
    turnaroundScore = Math.max(0, Math.min(100, 100 - Math.max(0, ratio - 0.5) * 50))
  }

  const backlogPenalty = Math.min(30, Math.max(0, Number(scorecard.overdueBacklog) || 0) * 5)
  const rawScore = compliance * 0.65 + turnaroundScore * 0.35 - backlogPenalty
  const score = Math.round(Math.max(0, Math.min(100, rawScore)))

  let grade = 'F'
  let status = 'critical'
  if (score >= 90) {
    grade = 'A'
    status = 'good'
  } else if (score >= 75) {
    grade = 'B'
    status = 'good'
  } else if (score >= 60) {
    grade = 'C'
    status = 'warning'
  } else if (score >= 45) {
    grade = 'D'
    status = 'warning'
  }

  return { score, grade, status }
}

/**
 * Deterministically ranks department scorecards by composite health score descending.
 */
export function rankDepartmentScorecards(scorecards = []) {
  if (!Array.isArray(scorecards)) return []
  return scorecards
    .filter(Boolean)
    .map((card) => ({
      ...card,
      health: computeDepartmentHealthScore(card),
    }))
    .sort((a, b) => {
      const scoreA = a.health.score ?? -1
      const scoreB = b.health.score ?? -1
      if (scoreB !== scoreA) return scoreB - scoreA
      const compA = a.slaComplianceRate ?? -1
      const compB = b.slaComplianceRate ?? -1
      if (compB !== compA) return compB - compA
      const backA = a.overdueBacklog ?? Infinity
      const backB = b.overdueBacklog ?? Infinity
      if (backA !== backB) return backA - backB
      return String(a.department || '').localeCompare(String(b.department || ''))
    })
}

/**
 * Computes period-over-period trend deltas for each department across two reporting windows.
 */
export function compareDepartmentScorecards(currentDepartments = [], previousDepartments = []) {
  const prevMap = new Map(
    (Array.isArray(previousDepartments) ? previousDepartments : [])
      .filter((d) => d?.department)
      .map((d) => [d.department, d])
  )

  return (Array.isArray(currentDepartments) ? currentDepartments : [])
    .filter((d) => d?.department)
    .map((curr) => {
      const prev = prevMap.get(curr.department)
      if (!prev) {
        return {
          department: curr.department,
          slaComplianceDelta: null,
          avgResolutionHoursDelta: null,
          overdueBacklogDelta: null,
          trend: 'stable',
        }
      }

      const slaComplianceDelta =
        curr.slaComplianceRate != null && prev.slaComplianceRate != null
          ? Math.round((curr.slaComplianceRate - prev.slaComplianceRate) * 10) / 10
          : null

      const avgResolutionHoursDelta =
        curr.avgResolutionHours != null && prev.avgResolutionHours != null
          ? Math.round((curr.avgResolutionHours - prev.avgResolutionHours) * 10) / 10
          : null

      const overdueBacklogDelta =
        (Number(curr.overdueBacklog) || 0) - (Number(prev.overdueBacklog) || 0)

      let signal = 0
      if (slaComplianceDelta !== null) {
        if (slaComplianceDelta >= 3) signal += 1
        else if (slaComplianceDelta <= -3) signal -= 1
      }
      if (overdueBacklogDelta < 0) signal += 1
      else if (overdueBacklogDelta > 0) signal -= 1

      const trend = signal > 0 ? 'improving' : signal < 0 ? 'declining' : 'stable'

      return {
        department: curr.department,
        slaComplianceDelta,
        avgResolutionHoursDelta,
        overdueBacklogDelta,
        trend,
      }
    })
}
