export const TRUST_TIERS = Object.freeze([
  { name: 'Ward Ambassador', minScore: 100 },
  { name: 'Civic Steward', minScore: 50 },
  { name: 'Verified Neighbor', minScore: 20 },
  { name: 'Newcomer', minScore: 0 },
])

export function computeTrustTier(trustScore = 0) {
  const score = Math.max(0, Number(trustScore) || 0)
  for (const tier of TRUST_TIERS) {
    if (score >= tier.minScore) return tier.name
  }
  return 'Newcomer'
}
