import type {
  ActivityPeriod,
  AiUsagePeriodKind,
  JobProgress,
  LiveReview,
  ReviewFindingCounts,
  ReviewQualityRow,
  ReviewRow,
  ReviewScope,
} from '@holtkeeper/api'

import { ACTIVITY_PERIODS } from './repo-filter.ts'
import { searchEntry, searchEnum, searchText } from './search-params.ts'
import { type SortState, type SortValue, sortRows } from './table-sort.ts'

/** Verdicts of a review run, in display order. */
export const reviewVerdicts = [
  'looks-good',
  'needs-changes',
  'skipped',
] as const satisfies readonly ReviewRow['verdict'][]

/** Modes of a review run, in display order. */
export const reviewModes = [
  'full',
  'incremental',
  'reply',
  'skipped',
] as const satisfies readonly ReviewRow['mode'][]

/** Periods (days) the review list looks back over; 30 is the server's default. */
export const reviewPeriods = [7, 30, 90] as const

/** Days the review list looks back over. */
export type ReviewPeriod = (typeof reviewPeriods)[number]

const reviewSheetTabs = ['findings', 'summary'] as const

/** A tab of the review sheet. */
export type ReviewSheetTab = (typeof reviewSheetTabs)[number]

/** The review scopes in the order of the header switch, with their words. */
export const reviewScopes = [
  { id: 'mine', label: 'My MRs' },
  { id: 'active', label: 'My repositories' },
  { id: 'all', label: 'All I can access' },
] as const satisfies readonly { id: ReviewScope; label: string }[]

const scopeIds = reviewScopes.map((scope) => scope.id)

/** The `localStorage` key that remembers the last chosen review scope. */
export const REVIEW_SCOPE_KEY = 'holtkeeper.reviews.scope'

/**
 * The scope the Reviews pages show: the one in the URL, else the remembered one, else `mine` for a
 * viewer with a GitLab identity and `all` otherwise.
 */
export function reviewScopeOf(
  search: ReviewScope | undefined,
  stored: string | null,
  linked: boolean,
): ReviewScope {
  return search ?? searchEnum(stored, scopeIds) ?? (linked ? 'mine' : 'all')
}

/** Columns the review list sorts by. */
export type ReviewSortKey = 'when' | 'findings' | 'cost'

/**
 * Search parameters of Reviews › Live: `scope` and its activity `period` narrow every section;
 * `q`, `verdict`, `mode`, `author` and `days` filter the review list; `review` opens a run in the
 * sheet on its `tab`. `repo` (`forge:path`) is set by the hub's embedded list only.
 */
export interface ReviewsSearch {
  scope?: ReviewScope
  period?: ActivityPeriod
  repo?: string
  q?: string
  verdict?: ReviewRow['verdict']
  mode?: ReviewRow['mode']
  author?: string
  days?: ReviewPeriod
  review?: string
  tab?: ReviewSheetTab
}

const statsRanges = ['week', 'month', '30d'] as const satisfies readonly AiUsagePeriodKind[]

/** Search parameters of Reviews › Statistics: the scope, its activity period and the range. */
export interface ReviewStatsSearch {
  scope?: ReviewScope
  period?: ActivityPeriod
  /** The calendar range the figures cover; `week` when absent. */
  range?: AiUsagePeriodKind
}

/** `ReviewStatsSearch` from raw search values; unknown values are dropped. */
export const parseReviewStatsSearch = (search: Record<string, unknown>): ReviewStatsSearch => ({
  ...searchEntry('scope', searchEnum(search.scope, scopeIds)),
  ...searchEntry('period', searchEnum(search.period, ACTIVITY_PERIODS)),
  ...searchEntry('range', searchEnum(search.range, statsRanges)),
})

const period = (value: unknown): ReviewPeriod | undefined => {
  const days = typeof value === 'string' ? Number(value) : value
  return reviewPeriods.find((option) => option === days)
}

const mergeRequestLink = (value: unknown) => {
  const match = typeof value === 'string' ? /^(.+:.+)!(\d+)$/.exec(value) : null
  return match ? { repo: match[1]!, q: `!${match[2]}` } : {}
}

/**
 * `ReviewsSearch` from raw search values; unknown and empty values are dropped. A link's `mr`
 * (`forge:path!iid`) becomes that repository and a search for the merge request.
 */
export const parseReviewsSearch = (search: Record<string, unknown>): ReviewsSearch => ({
  ...mergeRequestLink(search.mr),
  ...searchEntry('scope', searchEnum(search.scope, scopeIds)),
  ...searchEntry('period', searchEnum(search.period, ACTIVITY_PERIODS)),
  ...searchEntry('repo', searchText(search.repo)),
  ...searchEntry('q', searchText(search.q)),
  ...searchEntry('verdict', searchEnum(search.verdict, reviewVerdicts)),
  ...searchEntry('mode', searchEnum(search.mode, reviewModes)),
  ...searchEntry('author', searchText(search.author)),
  ...searchEntry('days', period(search.days)),
  ...searchEntry('review', searchText(search.review)),
  ...searchEntry('tab', searchEnum(search.tab, reviewSheetTabs)),
})

/** Verdicts in words. */
export const verdictLabel: Record<ReviewRow['verdict'], string> = {
  'looks-good': 'Looks good',
  'needs-changes': 'Needs changes',
  skipped: 'Skipped',
}

/** Status tone of a verdict. */
export const verdictTone: Record<ReviewRow['verdict'], 'success' | 'warning' | 'default'> = {
  'looks-good': 'success',
  'needs-changes': 'warning',
  skipped: 'default',
}

/** Modes in words. */
export const modeLabel: Record<ReviewRow['mode'], string> = {
  full: 'Full review',
  incremental: 'Incremental',
  reply: 'Reply to a thread',
  skipped: 'Skipped',
}

const reviewSeverities = [
  'critical',
  'major',
  'minor',
  'info',
] as const satisfies readonly (keyof ReviewFindingCounts)[]

/** Review finding severities in words. */
export const reviewSeverityLabel: Record<keyof ReviewFindingCounts, string> = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
  info: 'Info',
}

/** Status tone of a review finding severity. */
export const reviewSeverityTone: Record<
  keyof ReviewFindingCounts,
  'danger' | 'warning' | 'info' | 'default'
> = {
  critical: 'danger',
  major: 'warning',
  minor: 'info',
  info: 'default',
}

/** Segments of a severity bar, worst first, each labelled in words. */
export const severitySegments = (counts: ReviewFindingCounts) =>
  reviewSeverities.map((severity) => ({
    value: counts[severity],
    tone: reviewSeverityTone[severity],
    label: reviewSeverityLabel[severity].toLowerCase(),
  }))

/** "2 critical · 1 major", worst first, leaving out empty severities; empty without findings. */
export const severityText = (counts: ReviewFindingCounts): string =>
  reviewSeverities
    .filter((severity) => counts[severity] > 0)
    .map((severity) => `${counts[severity]} ${reviewSeverityLabel[severity].toLowerCase()}`)
    .join(' · ')

/** The `since` of `GET /api/reviews` for `days`; `undefined` keeps the server's 30 days. */
export const reviewSince = (days: ReviewPeriod | undefined, now: Date = new Date()) =>
  days === undefined || days === 30
    ? undefined
    : new Date(now.getTime() - days * 86_400_000).toISOString()

/**
 * Rows matching the filters the server does not apply: `q` against the merge request number,
 * title, author and repository path (case-insensitive), `mode` and `author`.
 */
export function filterReviews(
  rows: readonly ReviewRow[],
  filter: Pick<ReviewsSearch, 'q' | 'mode' | 'author'>,
): ReviewRow[] {
  const needle = filter.q?.trim().toLowerCase().replace(/^!/, '')
  return rows.filter((row) => {
    if (filter.mode && row.mode !== filter.mode) return false
    if (filter.author && row.mergeRequest.author !== filter.author) return false
    if (!needle) return true
    return [
      String(row.mergeRequest.iid),
      row.mergeRequest.title,
      row.mergeRequest.author ?? '',
      row.repo.path,
    ].some((text) => text.toLowerCase().includes(needle))
  })
}

/** Distinct merge request authors of `rows`, alphabetically. */
export const reviewAuthors = (rows: readonly ReviewRow[]): string[] =>
  [
    ...new Set(rows.flatMap((row) => (row.mergeRequest.author ? [row.mergeRequest.author] : []))),
  ].toSorted((a, b) => a.localeCompare(b))

const sortValue = (row: ReviewRow, key: ReviewSortKey): SortValue =>
  key === 'when' ? row.createdAt : key === 'findings' ? row.findings : row.costUsd

/** `rows` sorted by a column; without a sort they keep the server's newest-first order. */
export const sortReviews = (rows: readonly ReviewRow[], sort: SortState<ReviewSortKey>) =>
  sortRows(rows, sort, sortValue)

/** Sums over review rows, for the summary strip. */
export interface ReviewTotals {
  reviews: number
  verdicts: Record<ReviewRow['verdict'], number>
  findings: number
  severities: ReviewFindingCounts
  resolved: number
  costUsd: number
}

/** Sums over `rows`; rows without a cost add nothing to it. */
export function reviewTotals(rows: readonly ReviewRow[]): ReviewTotals {
  const totals: ReviewTotals = {
    reviews: rows.length,
    verdicts: { 'looks-good': 0, 'needs-changes': 0, skipped: 0 },
    findings: 0,
    severities: { critical: 0, major: 0, minor: 0, info: 0 },
    resolved: 0,
    costUsd: 0,
  }
  for (const row of rows) {
    totals.verdicts[row.verdict] += 1
    totals.findings += row.findings
    totals.resolved += row.resolved
    totals.costUsd += row.costUsd ?? 0
    for (const severity of reviewSeverities) totals.severities[severity] += row.severities[severity]
  }
  return totals
}

const tokens = (count: number) =>
  count >= 1_000_000
    ? `${(count / 1_000_000).toFixed(1)}M`
    : count >= 1000
      ? `${Math.round(count / 1000)}k`
      : String(count)

/** "96k in · 8k out · 3 turns" from a run's usage; parts it lacks are left out. */
export const tokenText = (usage: { inputTokens?: number; outputTokens?: number; turns: number }) =>
  [
    usage.inputTokens !== undefined ? `${tokens(usage.inputTokens)} in` : undefined,
    usage.outputTokens !== undefined ? `${tokens(usage.outputTokens)} out` : undefined,
    usage.turns ? `${usage.turns} turn${usage.turns === 1 ? '' : 's'}` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(' · ')

/** The bar of one group: what became of its comments, fixed first. */
export const outcomeSegments = (row: ReviewQualityRow) => [
  { value: row.fixed, tone: 'success' as const, label: 'fixed' },
  { value: row.resolved, tone: 'info' as const, label: 'resolved' },
  { value: row.ignored, tone: 'warning' as const, label: 'ignored' },
  { value: row.unknown, tone: 'default' as const, label: 'unknown' },
]

/** A share as a whole percent; a dash when nothing was judged. */
export const shareText = (share: number | undefined) =>
  share === undefined ? '—' : `${Math.round(share * 100)}%`

/** Tone of the acceptance tag: most comments fixed is good, few is a warning. */
export const acceptanceTone = (share: number | undefined) =>
  share === undefined ? 'default' : share >= 0.7 ? 'success' : share >= 0.4 ? 'warning' : 'danger'

/** One step of the live strip: done, the running one in the accent with its detail, or pending. */
export interface StepSegment {
  id: string
  label: string
  state: 'done' | 'running' | 'pending'
  detail?: string
}

/** The live step strip of a review: one segment per reported step, empty before the first report. */
export const stepSegments = (progress: JobProgress | undefined): StepSegment[] =>
  (progress?.steps ?? []).map((step) => ({
    id: step.id,
    label: step.label,
    state: step.status,
    ...(step.detail ? { detail: step.detail } : {}),
  }))

const minutesSince = (from: string, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

/** A live review as a row: title, `!iid`, who and why, elapsed and remaining minutes, staleness. */
export interface LiveRow {
  key: string
  title: string
  iid: string
  author?: string
  trigger: string
  /** Minutes since it started (running) or was queued. */
  elapsed: number
  minutesLeft?: number
  /** Minutes without a progress update, when the server marked the run stale. */
  staleFor?: number
}

/** `review` as a live row, times against `now`. */
export function liveRowOf(review: LiveReview, now: Date = new Date()): LiveRow {
  const { mergeRequest, progress } = review
  return {
    key: review.jobId,
    title: mergeRequest.title ?? `!${mergeRequest.iid}`,
    iid: `!${mergeRequest.iid}`,
    ...(mergeRequest.author ? { author: mergeRequest.author } : {}),
    trigger: review.kind === 'reply' ? `${review.trigger} · reply` : review.trigger,
    elapsed: minutesSince(review.startedAt ?? review.createdAt, now),
    ...(progress?.minutesLeft !== undefined ? { minutesLeft: progress.minutesLeft } : {}),
    ...(review.stale && progress ? { staleFor: minutesSince(progress.updatedAt, now) } : {}),
  }
}
