import type { RepoReviewSetup, RepoSummary } from '@holtkeeper/api'

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

const setupGap: Record<RepoReviewSetup['missing'][number], string> = {
  bot: 'bot is not a member',
  webhook: 'no webhook',
  automatic: 'automatic review is off',
}

/**
 * The one-sentence summary of a repository card: at most three facts joined by ` · `, worst
 * first (review setup gaps, critical and high vulnerabilities, license violations), then what is
 * merely worth knowing (reviews of the last 30 days, a missing REVIEW.md, waiting proposals).
 * Deterministic and without AI.
 */
export function repoSummaryText(summary: Omit<RepoSummary, 'summary'>): string {
  const facts: string[] = []
  const { review, latestAudit, cells, reviews, rules } = summary
  if (review.state === 'incomplete')
    facts.push(
      `Automatic review not set up: ${review.missing
        .filter((part) => part !== 'automatic')
        .map((part) => setupGap[part])
        .join(', ')}`,
    )
  const critical = latestAudit?.severities.critical ?? 0
  const high = latestAudit?.severities.high ?? 0
  if (critical) facts.push(plural(critical, 'critical vulnerability', 'critical vulnerabilities'))
  if (cells.licenses?.tone === 'bad') facts.push(`licenses: ${cells.licenses.value}`)
  if (high) facts.push(plural(high, 'high vulnerability', 'high vulnerabilities'))
  if (review.state === 'off' && review.offer === false)
    facts.push(
      review.offReason ? `Reviews only when asked: ${review.offReason}` : 'Reviews only when asked',
    )
  else if (review.state === 'off')
    facts.push(
      review.offReason ? `Automatic review off: ${review.offReason}` : 'Automatic review off',
    )
  if (reviews?.last30d) facts.push(`${plural(reviews.last30d, 'review')} in 30 days`)
  if (rules && !rules.reviewMd && rules.page === 'computed') facts.push('no review rules')
  if (rules?.proposals) facts.push(plural(rules.proposals, 'rules suggestion'))
  if (!facts.length)
    return latestAudit || summary.lastAnalysedAt ? 'Nothing needs attention' : 'Not analysed yet'
  const text = facts.slice(0, 3).join(' · ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
