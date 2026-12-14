import type { MergeRequest } from '@holtkeeper/forge'

import type { ReviewData } from './schema.ts'

/**
 * `source:target` branch globs of merge requests that are not reviewed by default: release
 * candidates from an integration branch into the stable one, and back-merges the other way.
 * Their code was reviewed when it reached the integration branch.
 */
export const DEFAULT_RELEASE_BRANCHES: readonly string[] = [
  'develop:main',
  'develop:master',
  'dev:main',
  'dev:master',
  'development:main',
  'development:master',
  'staging:main',
  'staging:master',
  'release/*:main',
  'release/*:master',
  'main:develop',
  'master:develop',
  'main:development',
  'master:development',
]

const INTEGRATION_BRANCHES = ['develop', 'dev', 'development', 'staging']

/**
 * Branches a release merges into: `main` and `master` when the repository's default branch is an
 * integration branch, otherwise just `defaultBranch`.
 */
export function releaseTargets(defaultBranch: string): string[] {
  return INTEGRATION_BRANCHES.includes(defaultBranch) ? ['main', 'master'] : [defaultBranch]
}

/** Whether `source → target` matches one of the `source:target` globs. */
export function isReleaseMergeRequest(
  mr: Pick<MergeRequest, 'sourceBranch' | 'targetBranch'>,
  pairs: readonly string[],
): boolean {
  return pairs.some((pair) => {
    const separator = pair.indexOf(':')
    if (separator <= 0 || separator === pair.length - 1) return false
    return (
      new Bun.Glob(pair.slice(0, separator)).match(mr.sourceBranch) &&
      new Bun.Glob(pair.slice(separator + 1)).match(mr.targetBranch)
    )
  })
}

/**
 * Whether `mr` matches a release pair and goes into a release target from a branch that is not
 * one, distinguishing releases from back-merges even when `defaultBranch` is an integration branch.
 */
export function isReleaseIntoStable(
  mr: Pick<MergeRequest, 'sourceBranch' | 'targetBranch'>,
  defaultBranch: string,
  pairs: readonly string[],
): boolean {
  if (!isReleaseMergeRequest(mr, pairs)) return false
  const targets = releaseTargets(defaultBranch)
  return targets.includes(mr.targetBranch) && !targets.includes(mr.sourceBranch)
}

/**
 * Why a merge request is not reviewed automatically, or `undefined` when it is: a release or
 * back-merge between the `releaseBranches`.
 */
export function skipReason(
  mr: Pick<MergeRequest, 'sourceBranch' | 'targetBranch'>,
  options: { releaseBranches: readonly string[] },
): string | undefined {
  return isReleaseMergeRequest(mr, options.releaseBranches)
    ? `release merge request ${mr.sourceBranch} → ${mr.targetBranch}`
    : undefined
}

/** The stored data of a merge request that was not reviewed; nothing is posted for it. */
export function skippedReview(
  mr: Pick<MergeRequest, 'id' | 'title' | 'webUrl' | 'sourceBranch' | 'targetBranch' | 'author'> & {
    headSha: string
  },
  reason: string,
): ReviewData {
  return {
    mergeRequest: {
      id: mr.id,
      title: mr.title,
      webUrl: mr.webUrl,
      sourceBranch: mr.sourceBranch,
      targetBranch: mr.targetBranch,
      author: mr.author,
    },
    head: mr.headSha,
    mode: 'skipped',
    verdict: 'skipped',
    summary: `Not reviewed: ${reason}. Review it anyway with \`/holtkeeper review force=true\`.`,
    comments: [],
    threads: [],
    skipped: [],
    stats: {
      files: 0,
      changedLines: 0,
      dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
    },
    approved: false,
    checks: [],
  }
}
