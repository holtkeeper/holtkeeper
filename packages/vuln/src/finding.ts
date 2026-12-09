import type { Finding, Severity } from './types.ts'

const order: Severity[] = ['unknown', 'low', 'medium', 'high', 'critical']

/** Positive when `a` is more severe than `b`. */
export const compareSeverity = (a: Severity, b: Severity) => order.indexOf(a) - order.indexOf(b)

/** Maps a CVSS base score to a severity using the CVSS v3 qualitative scale. */
export function severityFromScore(score: number): Severity {
  if (!Number.isFinite(score) || score <= 0) return 'unknown'
  if (score >= 9) return 'critical'
  if (score >= 7) return 'high'
  if (score >= 4) return 'medium'
  return 'low'
}

/** Whether `id` names the finding's advisory, by primary id or by alias. */
export const matchesId = (finding: Finding, id: string) =>
  finding.id === id || finding.aliases.includes(id)
