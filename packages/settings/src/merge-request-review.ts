import type { RepoRef } from '@holtkeeper/forge'
import type { SettingEntry } from '@holtkeeper/store'

import { mergeRequestReview, mergeRequestReviewSchema } from './definitions.ts'
import { resolveSetting } from './resolve.ts'

/** How `mergeRequests.review` applies to one repository. */
export type ResolvedMergeRequestReview = (
  | { mode: 'automatic' }
  | { mode: 'requested'; offer: boolean }
) & {
  reason?: string
  /** The entry that decided it; absent when none covers the repository and the default applies. */
  entry?: SettingEntry
}

/**
 * `mergeRequests.review` for `repo`: the most specific covering entry, so a repository entry
 * brings automatic review back under a folder reviewed only when asked. A secret or invalid
 * winning value counts as the default (`automatic`), with no entry. A stored `silent` value reads
 * as `requested` without an offer.
 */
export function resolveMergeRequestReview(
  entries: readonly SettingEntry[],
  repo: RepoRef,
): ResolvedMergeRequestReview {
  const entry = resolveSetting(entries, mergeRequestReview.key, repo)
  if (!entry || entry.secret) return { mode: 'automatic' }
  const parsed = mergeRequestReviewSchema.safeParse(entry.value)
  if (!parsed.success) return { mode: 'automatic' }
  return { ...parsed.data, entry }
}
