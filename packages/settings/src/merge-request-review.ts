import type { RepoRef } from '@holtkeeper/forge'
import type { SettingEntry } from '@holtkeeper/store'

import {
  type MergeRequestReviewMode,
  mergeRequestReview,
  mergeRequestReviewSchema,
} from './definitions.ts'
import { resolveSetting } from './resolve.ts'

/** How `mergeRequests.review` applies to one repository. */
export interface ResolvedMergeRequestReview {
  mode: MergeRequestReviewMode
  reason?: string
  /** The entry that decided it; absent when none covers the repository and the default applies. */
  entry?: SettingEntry
}

/**
 * `mergeRequests.review` for `repo`: the most specific covering entry, so a repository entry
 * brings automatic review back under a silent folder. A secret or invalid winning value counts as
 * the default (`automatic`), with no entry.
 */
export function resolveMergeRequestReview(
  entries: readonly SettingEntry[],
  repo: RepoRef,
): ResolvedMergeRequestReview {
  const entry = resolveSetting(entries, mergeRequestReview.key, repo)
  if (!entry || entry.secret) return { mode: 'automatic' }
  const parsed = mergeRequestReviewSchema.safeParse(entry.value)
  if (!parsed.success) return { mode: 'automatic' }
  const { mode, reason } = parsed.data
  return reason === undefined ? { mode, entry } : { mode, reason, entry }
}
