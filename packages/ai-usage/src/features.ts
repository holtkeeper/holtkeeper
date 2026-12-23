/** Product areas spend is reported and filtered by, derived from a run's task kind. */
export type AiFeature =
  | 'reviews'
  | 'ask'
  | 'knowledge'
  | 'libraries'
  | 'releases'
  | 'slack-ops'
  | 'security'
  | 'vision'
  | 'indexing'
  | 'other'

/** Display name of each feature. */
export const featureLabel: Record<AiFeature, string> = {
  reviews: 'Reviews',
  ask: 'MCP answers',
  knowledge: 'Review rules',
  libraries: 'Library digests',
  releases: 'Releases and QA',
  'slack-ops': 'Slack ops',
  security: 'Vulnerability triage',
  vision: 'Vision and diagrams',
  indexing: 'Knowledge index',
  other: 'Other',
}

/** A feature with a fixed list of task kinds: every one but `other`. */
export type FilterableFeature = Exclude<AiFeature, 'other'>

/** The task kinds each named feature covers; `other` is every kind none of them lists. */
export const featureTaskKinds: Readonly<Record<FilterableFeature, readonly string[]>> = {
  reviews: ['review', 'review-plan', 'review-verify', 'review-split', 'triage', 'translate'],
  ask: ['ask'],
  knowledge: ['review-rules-draft', 'rule-miner', 'guide', 'knowledge-bootstrap', 'learning'],
  libraries: ['library-digest'],
  releases: ['release-notes', 'release-compare-parse', 'qa-notes', 'upgrade-plan', 'upgrade-check'],
  'slack-ops': ['slack-ops', 'chat', 'chat-summary'],
  security: ['security-triage'],
  vision: ['vision-describe', 'vision-jira', 'vision-figma', 'vision-confluence'],
  indexing: ['embedding', 'atlassian-embedding'],
}

/** Features a filter can narrow to, in display order. */
export const filterableFeatures: readonly FilterableFeature[] = [
  'reviews',
  'ask',
  'knowledge',
  'libraries',
  'releases',
  'slack-ops',
  'security',
  'vision',
  'indexing',
]

/** Whether `value` names a feature a filter can narrow to. */
export const isFilterableFeature = (value: string): value is FilterableFeature =>
  filterableFeatures.some((feature) => feature === value)

/** The feature a run of `taskKind` belongs to; unknown and empty kinds are `other`. */
export function featureOf(taskKind: string): AiFeature {
  return (
    filterableFeatures.find((feature) => featureTaskKinds[feature].includes(taskKind)) ?? 'other'
  )
}
