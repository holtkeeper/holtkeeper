import type { ActivityPeriod, ActivityRepo, RepoFilter } from '@holtkeeper/api'
import { useCallback } from 'react'

import { useMyActivity, usePreferences, useSetPreferences } from '../../api/queries.ts'
import {
  applyRepoFilter,
  defaultRepoFilter,
  parseRepoFilter,
  periodOf,
} from '../../lib/repo-filter.ts'

/** The viewer's repository filter, what it keeps and how to change it. */
export interface RepoFilterState {
  filter: RepoFilter
  setFilter: (filter: RepoFilter) => void
  /** The period of an activity filter; `undefined` under `all`. */
  period: ActivityPeriod | undefined
  /**
   * Preferences (and, under an activity filter, the activity) are loaded; until then lists show
   * their placeholder rather than unfiltered data.
   */
  ready: boolean
  /** The viewer has a forge account activity can be matched to. */
  linked: boolean
  /** Ranked repositories of the filter's period; empty under `all`. */
  activity: readonly ActivityRepo[]
  /** Keeps and orders the items the filter shows; `keyOf` names an item's `forge:path`. */
  apply: <T>(items: readonly T[], keyOf: (item: T) => string | undefined) => T[]
}

/**
 * The repository filter of the signed-in viewer: the one stored in preferences, else the default
 * (`defaultRepoFilter` over the last 3 months). Changing it saves it.
 */
export function useRepoFilter(): RepoFilterState {
  const preferences = usePreferences()
  const save = useSetPreferences()
  const stored = parseRepoFilter(preferences.data?.repoFilter)
  const probe = useMyActivity(preferences.isPending ? undefined : '3m')
  const filter =
    stored ?? (preferences.isPending ? 'all' : defaultRepoFilter(probe.data ?? undefined))
  const period = periodOf(filter)
  const activity = useMyActivity(period)
  const linked = (probe.data ?? activity.data)?.linked ?? false
  const settledDefault = stored !== undefined || probe.isSuccess || probe.isError
  const ready =
    !preferences.isPending && settledDefault && (period === undefined || !activity.isPending)
  const repos = activity.data?.repos ?? []
  const { mutate } = save
  const setFilter = useCallback((next: RepoFilter) => mutate({ repoFilter: next }), [mutate])
  return {
    filter,
    setFilter,
    period,
    ready,
    linked,
    activity: period === undefined ? [] : repos,
    apply: (items, keyOf) => applyRepoFilter(items, keyOf, filter, repos),
  }
}
