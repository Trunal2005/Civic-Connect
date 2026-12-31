import { ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { computeTrustTier } from '@/utils/trustTiers'

const TIER_STYLES = {
  'Ward Ambassador': 'border-purple-300 bg-purple-50 text-purple-800 dark:border-purple-800 dark:bg-purple-950/50 dark:text-purple-300',
  'Civic Steward': 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300',
  'Verified Neighbor': 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300',
  Newcomer: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300',
}

export function TrustTierBadge({
  trustTier = null,
  trustScore = 0,
  showScore = false,
  className = '',
}) {
  const resolvedTier = trustTier || computeTrustTier(trustScore)
  const style = TIER_STYLES[resolvedTier] || TIER_STYLES.Newcomer

  return (
    <Badge
      variant="outline"
      data-testid="trust-tier-badge"
      className={`inline-flex items-center gap-1 text-[10px] font-semibold ${style} ${className}`}
    >
      <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{resolvedTier}</span>
      {showScore && <span className="opacity-75">({Number(trustScore) || 0} pts)</span>}
    </Badge>
  )
}
