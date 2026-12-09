import type { MergeRequest, PipelineStatus, RepoRef } from '@holtkeeper/forge'

import type { SectionId } from './sections.ts'
import type { Bump } from './settings.ts'
import type { VersionTag } from './version.ts'

/**
 * Where a repository is in its release flow, the most advanced pending step first:
 * `awaiting-version` (the target branch has changes no version holds yet), `proposed` (a release
 * candidate merge request is open), `candidate` (the source branch is ahead of the target),
 * `released` (the newest version holds everything), `idle` (nothing to release), `external`
 * (another tool releases it).
 */
export type ReleaseStage =
  | 'awaiting-version'
  | 'proposed'
  | 'candidate'
  | 'released'
  | 'idle'
  | 'external'

/** A commit as the release assistant reads it. */
export interface ReleaseCommit {
  sha: string
  parents: string[]
  author: { name: string; email: string }
  /** ISO 8601. */
  date: string
  subject: string
  body: string
}

/** A branch head. */
export interface BranchHead {
  name: string
  sha: string
  /** ISO 8601 commit date, when known. */
  date?: string
}

/** The latest pipeline of a branch or tag. */
export interface PipelineState {
  id: number
  status: PipelineStatus
  sha: string
  webUrl: string
}

/** Everything the board and the plans need, read from the forge in one pass. */
export interface ReleaseFacts {
  repo: RepoRef
  webUrl: string
  defaultBranch: string
  target: BranchHead
  /** Absent in trunk mode or when the branch does not exist. */
  source?: BranchHead
  /** Version tags, newest version first. */
  versions: VersionTag[]
  latest?: VersionTag
  /** Commits on the source branch not on the target; capped, see `aheadCapped`. */
  ahead: ReleaseCommit[]
  aheadCapped: boolean
  /** Commits on the target branch since the latest version; capped like `ahead`. */
  unreleased: ReleaseCommit[]
  unreleasedCapped: boolean
  /** Open release candidate merge request. */
  request?: MergeRequest
  /** Newest merged merge request from source to target, when one was merged after the latest version. */
  merged?: MergeRequest & { mergedAt?: string }
  pipelines: { source?: PipelineState; target?: PipelineState }
}

/** Why the next version is what it is. */
export interface BumpReason {
  bump: Bump
  because: string
  /** Entry ids behind the reason. */
  entries: string[]
}

/** One line of the changelog: a commit or several with the same message. */
export interface ReleaseEntry {
  /** Stable across plans while the message stays the same. */
  id: string
  section: SectionId
  type?: string
  scope?: string
  breaking: boolean
  /** What the entry's commits call for, by the commit conventions' `bumpFor`. */
  bump: Bump
  /** Text as written in the commits. */
  title: string
  /** Text shown in the notes. */
  text: string
  tickets: string[]
  mergeRequests: number[]
  commits: { sha: string; subject: string; author: string; date: string }[]
  authors: string[]
  included: boolean
  /** Why an entry is left out. */
  excludedBy?: 'rule' | 'revert'
}

/** What waits for the next release, read only. */
export interface ReleasePlan {
  step: 'propose' | 'version'
  /** Range of the changes: `from` (exclusive, absent for the first release) to `to`. */
  range: { from?: string; to: string; fromLabel?: string; toLabel: string }
  compareUrl?: string
  entries: ReleaseEntry[]
  /** Commits in the range before deduplication. */
  commitCount: number
  capped: boolean
  current?: VersionTag
  suggested: { bump: Bump; version?: string; reasons: BumpReason[] }
  /** The suggested next version. */
  version?: string
  tag?: string
  /** Short digest of the included entries. */
  summary: string
  /** Changelog markdown of the included entries. */
  changelog: string
}

/** Where one environment stands for a version. */
export type DeployStatus =
  | 'no-pipeline'
  | 'missing'
  | 'ready'
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'canceled'
  | 'skipped'

/** One run of a deploy job. */
export interface DeployAttempt {
  jobId: number
  status: PipelineStatus | 'created'
  webUrl: string
  startedAt?: string
  finishedAt?: string
  durationSeconds?: number
}

export interface EnvironmentState {
  name: string
  job?: string
  status: DeployStatus
  /** Newest first, retried runs included. */
  attempts: DeployAttempt[]
  /** What the forge reports as deployed there now, when it tracks environments. */
  current?: { ref: string; sha: string; status: string; at?: string }
}

/** Deploy state of one version. */
export interface DeployState {
  tag: string
  pipeline?: PipelineState
  environments: EnvironmentState[]
}

/**
 * What runs on one environment now: `tag` and `version` it runs (what the forge reports deployed
 * there, else the latest version once its deploy job succeeded), the `status` of the latest
 * version's deploy job there and when that last changed.
 */
export interface EnvironmentSummary {
  name: string
  tag?: string
  version?: string
  status: DeployStatus
  at?: string
}

/** One row of the release board. */
export interface ReleaseBoardRow {
  repo: RepoRef
  stage: ReleaseStage
  mode: 'merge-request' | 'trunk' | 'external'
  webUrl?: string
  source?: string
  target?: string
  latest?: VersionTag
  /** Suggested next version for what is waiting, if anything. */
  next?: string
  bump?: Bump
  ahead: number
  aheadCapped: boolean
  unreleased: number
  unreleasedCapped: boolean
  tickets: string[]
  request?: Pick<MergeRequest, 'id' | 'title' | 'webUrl' | 'draft'>
  pipelines: { source?: PipelineState; target?: PipelineState }
  /** Since when the target branch waits for a version (oldest unreleased commit, else the merge). */
  waitingSince?: string
  /** Why the next version is what it is. */
  reasons: string[]
  /** Changes waiting for the next release that the changelog leaves out. */
  leftOut: number
  /** Tracker tasks among the included waiting changes (the length of `tickets`). */
  tasks: number
  /** One entry per configured environment, in the configured order. */
  environments: EnvironmentSummary[]
  deploy?: DeployState
  error?: string
}
