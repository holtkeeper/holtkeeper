import type { ActivityPeriod, ActivityRepo, RepoFilter } from '@holtkeeper/api'

const periods: readonly ActivityPeriod[] = ['6m', '3m', '1m']

/** The activity periods the filter offers, longest first. */
export const ACTIVITY_PERIODS = periods

/** Months each period stands for, for labels such as "last 3 months". */
export const periodMonths: Readonly<Record<ActivityPeriod, number>> = { '1m': 1, '3m': 3, '6m': 6 }

/** A stored or typed filter, or `undefined` when it is not one of the known filters. */
export function parseRepoFilter(value: unknown): RepoFilter | undefined {
  if (value === 'all') return 'all'
  if (typeof value !== 'string' || !value.startsWith('activity-')) return undefined
  const period = parsePeriod(value.slice('activity-'.length))
  return period && activityFilter(period)
}

/** One of the known periods, or `undefined`. */
export const parsePeriod = (value: string): ActivityPeriod | undefined =>
  periods.find((each) => each === value)

/** The period of an activity filter; `undefined` for `all`. */
export const periodOf = (filter: RepoFilter): ActivityPeriod | undefined =>
  filter === 'all' ? undefined : parsePeriod(filter.slice('activity-'.length))

/** The filter of one period. */
export const activityFilter = (period: ActivityPeriod): RepoFilter => `activity-${period}`

/**
 * The filter before the viewer picks one: the last 3 months of activity when the viewer is linked
 * to a forge account and was active somewhere in them, else everything.
 */
export function defaultRepoFilter(
  activity3m: { linked: boolean; repos: readonly unknown[] } | undefined,
): RepoFilter {
  return activity3m?.linked && activity3m.repos.length > 0 ? 'activity-3m' : 'all'
}

/**
 * The items a filter keeps, in order: under `all` the items unchanged; under an activity filter
 * only items whose repository key (`forge:path`) is among `activity`, ordered by its rank (equal
 * ranks keep their order). Items without a key are dropped under an activity filter.
 */
export function applyRepoFilter<T>(
  items: readonly T[],
  keyOf: (item: T) => string | undefined,
  filter: RepoFilter,
  activity: readonly Pick<ActivityRepo, 'repo'>[],
): T[] {
  if (filter === 'all') return [...items]
  const rank = new Map(activity.map((entry, index) => [entry.repo, index]))
  return items
    .map((item, index) => ({ item, index, rank: rank.get(keyOf(item) ?? '') }))
    .filter((entry): entry is { item: T; index: number; rank: number } => entry.rank !== undefined)
    .toSorted((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item)
}
