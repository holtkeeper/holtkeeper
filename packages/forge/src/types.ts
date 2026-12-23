import type { WebhookEvent } from './webhooks.ts'

/** Identifies a repository: the config's forge id plus the repository's full path. */
export interface RepoRef {
  forge: string
  path: string
}

/** Repository metadata as the forge reports it. */
export interface Repository {
  path: string
  name: string
  defaultBranch: string
  webUrl: string
  cloneUrl: string
  archived: boolean
  /** ISO 8601 time of the repository's latest activity, when the forge reports it. */
  lastActivityAt?: string
}

/** Filters for `GitForge.listMemberRepositories`. */
export interface MemberRepositoryQuery {
  search?: string
  limit?: number
  /** Only repositories where the account has at least this role. */
  minRole?: ForgeRole
  /** Only repositories active at or after this ISO 8601 time. */
  lastActivityAfter?: string
}

/** Filters for `GitForge.listBranches`. */
export interface BranchQuery {
  /** Substring or prefix matched against branch names by the forge. */
  search?: string
  /** At most this many branches; all matching when omitted. */
  limit?: number
}

/** Filters for `GitForge.searchMergeRequests`. */
export interface GlobalMergeRequestQuery {
  search: string
  state?: MergeRequestState | 'all'
  updatedAfter?: string
  /** At most this many, newest update first. Default 100. */
  limit?: number
}

/** A merge request found across repositories, paired with its repository path. */
export interface FoundMergeRequest extends MergeRequestRecord {
  repo: string
}

/** Filters for `GitForge.searchCommits`. */
export interface GlobalCommitQuery {
  search: string
  /** At most this many commits. Default 100. */
  limit?: number
}

/** A commit found across repositories, paired with its repository path. */
export interface FoundCommit extends CommitRecord {
  repo: string
}

export type MergeRequestState = 'open' | 'merged' | 'closed'

/** A merge request (GitLab) or pull request (GitHub); `id` is the per-repository number. */
export interface MergeRequest {
  id: number
  title: string
  description: string
  sourceBranch: string
  targetBranch: string
  state: MergeRequestState
  draft: boolean
  labels: string[]
  author: string
  /** The author's stable user id (numeric on GitLab), when the source reports it. */
  authorId?: string
  webUrl: string
}

/** Fields of a merge request Holtkeeper may change: title, draft, labels, state. */
export interface UpdateMergeRequestInput {
  title?: string
  description?: string
  labels?: string[]
  targetBranch?: string
  draft?: boolean
  state?: 'open' | 'closed'
}

/** Input for creating a merge request. */
export interface CreateMergeRequestInput {
  sourceBranch: string
  targetBranch: string
  title: string
  description?: string
  squash?: boolean
  removeSourceBranch?: boolean
  labels?: readonly string[]
}

/** Outcome of arming auto-merge on a merge request. */
export interface AutoMergeResult {
  state: 'merged' | 'auto-merge-armed' | 'pending-pipeline' | 'blocked'
  reason?: string
  blockers?: string[]
}

/** Input for creating a Git tag (and optional forge release). */
export interface CreateTagInput {
  tag: string
  ref: string
  message?: string
  releaseDescription?: string
}

/** Provider statuses normalized to one set. */
export type PipelineStatus =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'canceled'
  | 'skipped'
  | 'manual'

export interface Pipeline {
  id: number
  ref: string
  sha: string
  status: PipelineStatus
  webUrl: string
}

export interface Job {
  id: number
  name: string
  stage: string
  status: PipelineStatus
  webUrl: string
}

/** A merge request with its timestamps, for history insights. Times are ISO 8601. */
export interface MergeRequestRecord extends MergeRequest {
  createdAt: string
  updatedAt: string
  /** Set once merged. */
  mergedAt?: string
  /** Set once closed without merging. */
  closedAt?: string
  /** Author date of the oldest commit, when the provider returns it without extra requests. */
  firstCommitAt?: string
  /** Number of changed files, when the provider returns it without extra requests. */
  changesCount?: number
  /** The commit the merge request currently points at, when the list carries it. */
  headSha?: string
  /** The merge commit merging it created on the target branch, when it was merged with one. */
  mergeCommitSha?: string
  /** The commit its changes were squashed into on the target branch, when it was squashed. */
  squashCommitSha?: string
}

/** Filters for `listMergeRequests`; omitted fields do not filter. */
export interface MergeRequestQuery {
  /** Default `all`. */
  state?: MergeRequestState | 'all'
  /** Only merge requests updated at or after this ISO 8601 time. */
  updatedAfter?: string
  targetBranch?: string
  /** At most this many, newest update first; all matching when omitted. */
  limit?: number
}

/** One job attempt of a pipeline, including attempts that were retried. */
export interface JobRun extends Job {
  pipelineId: number
  createdAt: string
  startedAt?: string
  finishedAt?: string
  durationSeconds?: number
  queuedSeconds?: number
  /** True when a later attempt of the same job in the same pipeline replaced this one. */
  retried: boolean
  /** True when the job may fail without failing the pipeline. */
  allowFailure: boolean
  /** Branch or tag of the job's pipeline, when the read reports it. */
  ref?: string
  /** Commit of the job's pipeline, when the read reports it. */
  sha?: string
  /** True when the pipeline ran for a tag rather than a branch, when the read reports it. */
  tag?: boolean
}

/** An image read from a forge, e.g. an avatar. */
export interface ForgeImage {
  data: Uint8Array
  contentType: string
}

/** One job of the latest pipeline of a ref, as `listPipelineJobs` reports it. */
export interface PipelineJob extends Job {
  pipelineId: number
  /** The job waits for a person to start it (or was started by one), as far as the forge tells. */
  manual: boolean
  /** Environment the job deploys to, when the forge reports one. */
  environment?: string
  /** When the job was created, when the forge reports it. ISO 8601. */
  createdAt?: string
  /** When the job finished, if it did. ISO 8601. */
  finishedAt?: string
}

/** Filters for `listPipelineJobs`; omitted fields use the defaults stated there. */
export interface PipelineJobQuery {
  /** Branch or tag whose latest pipeline is read; the default branch when omitted. */
  ref?: string
  /** At most this many jobs; all when omitted. */
  limit?: number
}

/** A deploy environment of a repository, as the forge lists it. */
export interface ForgeEnvironment {
  name: string
  /** `available` while it can be deployed to; stopped environments are left out by the forge. */
  state: 'available' | 'stopping' | 'stopped'
}

/** Deployment statuses normalized to one set. */
export type DeploymentStatus =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'canceled'
  | 'skipped'
  | 'blocked'

/** A deployment to an environment. */
export interface Deployment {
  id: number
  environment: string
  status: DeploymentStatus
  sha: string
  ref: string
  createdAt: string
  /** When the deployment job finished, if it did. */
  finishedAt?: string
}

/** Filters for `listDeployments`; omitted fields do not filter. */
export interface DeploymentQuery {
  environment?: string
  /** Only deployments updated at or after this ISO 8601 time. */
  after?: string
  /** At most this many, newest first; all matching when omitted. */
  limit?: number
  /** Only deployments in this status. */
  status?: DeploymentStatus
}

/** A tag with the date of the commit it points to. */
export interface TagRecord {
  name: string
  sha: string
  /** Commit date of the tagged commit. */
  committedAt: string
  /** When an annotated tag was created; absent for lightweight tags. */
  createdAt?: string
}

/** A commit as the forge lists it. Times are ISO 8601. */
export interface CommitRecord {
  sha: string
  /** Parent shas; two or more for merge commits. */
  parents: string[]
  authorName: string
  authorEmail: string
  authoredAt: string
  /** First line of the message. */
  title: string
  /** The whole message, title included. */
  message: string
  webUrl?: string
}

/** Filters for `listCommits`. */
export interface CommitQuery {
  /** Branch, tag or commit whose history is listed. */
  ref: string
  /** Leaves out commits reachable from this ref, like `git log since..ref`. */
  since?: string
  /** Only commits committed at or after this ISO 8601 time, like `git log --since`. */
  after?: string
  /** At most this many, newest first; all when omitted. */
  limit?: number
}

/**
 * Rules the forge enforces on every push, as regular expression sources in the forge's own
 * dialect (GitLab: RE2). Absent fields are not enforced.
 */
export interface PushRules {
  /** Every commit message must match. */
  commitMessage?: string
  /** No commit message may match. */
  commitMessageNegative?: string
  /** Names of new branches must match. */
  branchName?: string
}

/** What `GitForge.getPushRules` found. */
export type PushRulesResult =
  | { status: 'read'; rules: PushRules }
  | { status: 'none' }
  | { status: 'denied' }

/** A branch with its head commit, for branch hygiene. Times are ISO 8601. */
export interface BranchRecord {
  name: string
  sha: string
  /** Commit date of the head commit. */
  committedAt: string
  /** Author of the head commit, when the forge reports it. */
  authorName?: string
  authorEmail?: string
  /** The head commit is reachable from the default branch (squash merges do not count). */
  merged: boolean
  protected: boolean
  default: boolean
  webUrl?: string
}

/** An entry of a repository tree, with its path from the repository root. */
export interface TreeEntry {
  path: string
  type: 'file' | 'dir'
  sha?: string
}

/** Filters for `listFiles`; omitted fields use the defaults stated there. */
export interface ListFilesOptions {
  /** Directory to list, relative to the root; the root when omitted. */
  path?: string
  /** Branch, tag or commit; the default branch when omitted. */
  ref?: string
  /** Lists the whole subtree instead of direct children. Default `false`. */
  recursive?: boolean
  /** At most this many entries. Default 10 000. */
  limit?: number
}

/**
 * Provider-neutral access to a Git hosting service. Repositories are addressed by full path.
 * Methods reject on transport or permission errors; lookups that may miss return `undefined`.
 */
/** The three commits a merge request diff is computed from; positions of review comments need them. */
export interface DiffRefs {
  baseSha: string
  startSha: string
  headSha: string
}

/** One changed file of a merge request. `diff` is the unified diff body (`@@` hunks). */
export interface DiffFile {
  oldPath: string
  newPath: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  diff: string
  binary?: boolean
  /** The forge left the diff out because it is too large. */
  collapsed?: boolean
}

export interface MergeRequestDiff {
  refs: DiffRefs
  files: DiffFile[]
}

/**
 * A review comment on a line (or a range ending at `line`) of the merge request diff. Lines refer
 * to the new version unless `side` is `old`. A `suggestion` replaces lines `startLine..line` (or just
 * `line`) of the new version; forges render it as a change the author can apply with one click.
 */
export interface ReviewComment {
  path: string
  line: number
  startLine?: number
  side?: 'new' | 'old'
  body: string
  suggestion?: { replacement: string }
  /**
   * A comment on the changed image `path` itself rather than on a line, for forges with
   * `imageComments`; `width` and `height` are the image's pixel size. `line` is ignored.
   */
  image?: { width: number; height: number }
}

export interface DiscussionNote {
  id: number | string
  author: string
  /** The author's stable user id, when the forge reports it. */
  authorId?: string
  body: string
  createdAt: string
  system: boolean
}

/** A comment thread on a merge request, on a diff line or general. */
export interface Discussion {
  id: string
  resolvable: boolean
  resolved: boolean
  notes: DiscussionNote[]
  position?: { path: string; line: number; side: 'new' | 'old'; headSha: string }
}

/** An emoji reaction on a merge request note. */
export interface NoteReaction {
  /** As the forge names it, e.g. `thumbsup` on GitLab, `+1` on GitHub. */
  name: string
  user: string
}

/**
 * A mark Holtkeeper leaves on someone's note as an emoji reaction of its own account: `seen` says
 * the note is queued for an answer, `done` that it was handled and needs none.
 */
export type NoteMark = 'seen' | 'done'

export interface ReviewSubmission {
  refs: DiffRefs
  comments: ReviewComment[]
  /** Overall review text, posted as one general comment. */
  summary?: string
  /** `approve` also approves where the forge supports it. */
  event?: 'comment' | 'approve' | 'request_changes'
}

export interface ReviewOutcome {
  posted: number
  /** Comments the forge rejected, e.g. a line outside the diff. */
  failed: { comment: ReviewComment; error: string }[]
}

/** A CI/CD variable pipelines of a repository receive, as the forge stores it. */
export interface CiVariable {
  key: string
  value: string
  /** Environments it applies to; `*` for all. */
  environmentScope: string
}

/** Whose CI/CD variables to read: one repository's own, or one group's (not its parents'). */
export interface CiVariableScope {
  kind: 'repo' | 'group'
  path: string
}

/** One contribution to a repository from the forge's activity feed. Times are ISO 8601. */
export interface RepositoryActivity {
  /** The feed's id for the event; stable across reads. */
  id: string
  at: string
  /** The forge's stable user id (numeric on GitLab, as a string) and the username at that time. */
  actor: { id: string; username: string }
  kind: 'push' | 'mergeRequest' | 'review' | 'comment'
  /** Commits a push carried; 1 for every other kind. */
  count: number
}

/** What `GitForge.listRepositoryActivity` reads. */
export interface RepositoryActivityQuery {
  /** Only events on or after this UTC day (`YYYY-MM-DD`). */
  sinceDay: string
}

export interface GitForge {
  readonly kind: string
  /** `submitReview` can post `ReviewComment.image` comments on changed image files. */
  readonly imageComments?: boolean

  listRepositories(namespace: string): AsyncIterable<Repository>
  getRepository(repo: string): Promise<Repository>
  /** File contents at `ref` (default branch when omitted), or `undefined` if it does not exist. */
  readFile(repo: string, file: string, ref?: string): Promise<string | undefined>
  /**
   * Files and directories under `options.path` without a clone; empty when the path or ref does
   * not exist. Submodules are left out. Optional so adapters can add it later.
   */
  listFiles?(repo: string, options?: ListFilesOptions): Promise<TreeEntry[]>

  findMergeRequest(
    repo: string,
    query: { sourceBranch: string; targetBranch?: string; state?: MergeRequestState },
  ): Promise<MergeRequest | undefined>
  updateMergeRequest(
    repo: string,
    id: number,
    input: UpdateMergeRequestInput,
  ): Promise<MergeRequest>
  commentOnMergeRequest(repo: string, id: number, body: string): Promise<void>

  /** Newest first, one page; `updatedAfter` (ISO 8601) keeps pipelines changed since then. */
  listPipelines(
    repo: string,
    query: { ref?: string; sha?: string; updatedAfter?: string },
  ): Promise<Pipeline[]>
  listJobs(repo: string, pipelineId: number): Promise<Job[]>

  /**
   * Read-only history for history insights. Optional so adapters can add them later; callers
   * check for presence. Lists are newest first and return at most `limit` items.
   */
  listMergeRequests?(repo: string, query?: MergeRequestQuery): Promise<MergeRequestRecord[]>
  /** Every job attempt of a pipeline, retried attempts included. */
  listJobRuns?(repo: string, pipelineId: number): Promise<JobRun[]>
  listDeployments?(repo: string, query?: DeploymentQuery): Promise<Deployment[]>
  /** The repository's deploy environments that are not stopped, at most `limit` (default 100). */
  listEnvironments?(repo: string, query?: { limit?: number }): Promise<ForgeEnvironment[]>
  /**
   * Jobs of the latest pipeline of `query.ref` (latest attempts only, in pipeline order); empty when
   * the ref has no pipeline.
   */
  listPipelineJobs?(repo: string, query?: PipelineJobQuery): Promise<PipelineJob[]>
  /** Tags, most recently updated first. */
  listTags?(repo: string, query?: { limit?: number }): Promise<TagRecord[]>
  /** Branches of the repository, the default branch included, in no particular order. */
  listBranches?(repo: string, query?: BranchQuery): Promise<BranchRecord[]>
  /**
   * Merge requests matching `query.search` across every repository the credentials can read,
   * tracked or untracked. Optional so adapters can add it.
   */
  searchMergeRequests?(query: GlobalMergeRequestQuery): Promise<FoundMergeRequest[]>
  /**
   * Commits matching `query.search` across every repository the credentials can read; returns `[]`
   * when global commit search is disabled on the forge instance.
   */
  searchCommits?(query: GlobalCommitQuery): Promise<FoundCommit[]>
  /**
   * Commits reachable from `query.ref` and not from `query.since`, newest first. Rejects when
   * `ref` does not exist.
   */
  listCommits?(repo: string, query: CommitQuery): Promise<CommitRecord[]>
  /**
   * Shas of the commits a merge request brings, newest first, as the forge lists them for its
   * latest version. For merges that leave no merge or squash commit (fast-forward), these are the
   * commits that landed on the target branch.
   */
  listMergeRequestCommits?(repo: string, id: number): Promise<string[]>
  /**
   * The commit the default branch points at, in one cheap request; `undefined` for an empty
   * repository.
   */
  headCommit?(repo: string): Promise<string | undefined>
  /**
   * The push rules of the repository: `read` with the rules (possibly none set), `none` when the
   * repository or the forge edition has no push rules, `denied` when the token may not read them.
   */
  getPushRules?(repo: string): Promise<PushRulesResult>
  /**
   * Link to a file of the repository at `ref` in the forge's web UI, at `line` when given; `..`
   * segments of `path` are dropped, so the link stays inside the repository.
   */
  fileWebUrl?(repo: string, path: string, ref: string, line?: number): string
  /** Link to the repository's home page in the forge's web UI; built locally, no request. */
  repoWebUrl?(repo: string): string
  /**
   * Link to the folder `path` (relative to the repository root, `''` or `.` for the root) at `ref`
   * in the forge's web UI; built locally, no request. `ref` may hold `/` and `@`; `..` segments of
   * `path` are dropped, so the link stays inside the repository.
   */
  treeWebUrl?(repo: string, path: string, ref: string): string
  /** Web URL of the forge's editor for the file `path` on branch `ref`. */
  fileEditUrl?(repo: string, path: string, ref: string): string

  // Code review. Optional so forges can add them one by one.

  /** One merge request by its number, with the commit it currently points at. */
  getMergeRequest?(repo: string, id: number): Promise<MergeRequest & { headSha: string }>
  /** The merge request's latest diff, with the refs review comments must be positioned against. */
  getMergeRequestDiff?(repo: string, id: number): Promise<MergeRequestDiff>
  /** Diff between two commits of the repository, e.g. what changed since the last review. */
  compareCommits?(repo: string, from: string, to: string): Promise<DiffFile[]>
  listDiscussions?(repo: string, id: number): Promise<Discussion[]>
  /** Usernames of the accounts that approved the merge request now; empty when nobody did. */
  listApprovals?(repo: string, id: number): Promise<string[]>
  /**
   * Approves the merge request as the token's account. With `sha` the forge refuses when the
   * source branch head is no longer that commit, so an approval never covers commits nobody
   * checked. Approving again is not an error.
   */
  approveMergeRequest?(repo: string, id: number, options?: { sha?: string }): Promise<void>
  /** Takes back the token account's approval; a merge request it did not approve is not an error. */
  unapproveMergeRequest?(repo: string, id: number): Promise<void>
  /** Emoji reactions on one note of a merge request; forges without reactions leave it out. */
  listNoteReactions?(repo: string, id: number, noteId: number | string): Promise<NoteReaction[]>
  /** The marks the token's own account left on a note; forges without reactions leave it out. */
  noteMarks?(repo: string, id: number, noteId: number | string): Promise<NoteMark[]>
  /** Leaves `mark` on a note; a mark that is already there is not an error. */
  addNoteMark?(repo: string, id: number, noteId: number | string, mark: NoteMark): Promise<void>
  /** Takes the token account's own `mark` off a note; a mark that is not there is not an error. */
  removeNoteMark?(repo: string, id: number, noteId: number | string, mark: NoteMark): Promise<void>
  /** Posts all comments as one review where the forge supports batching (GitLab draft notes). */
  submitReview?(repo: string, id: number, review: ReviewSubmission): Promise<ReviewOutcome>
  replyToDiscussion?(repo: string, id: number, discussionId: string, body: string): Promise<void>
  /**
   * Posts a note on a merge request: a reply in `discussionId` when given, else a standalone
   * comment that is not a resolvable thread. Returns the note id for `updateMergeRequestNote`.
   */
  postMergeRequestNote?(
    repo: string,
    id: number,
    body: string,
    options?: { discussionId?: string },
  ): Promise<{ noteId: number; discussionId?: string }>
  /** Replaces the body of a note of the token's own account. */
  updateMergeRequestNote?(repo: string, id: number, noteId: number, body: string): Promise<void>
  /** Deletes a note of the token's own account; a note that is already gone is not an error. */
  deleteMergeRequestNote?(repo: string, id: number, noteId: number): Promise<void>
  resolveDiscussion?(
    repo: string,
    id: number,
    discussionId: string,
    resolved: boolean,
  ): Promise<void>

  /** Creates a merge request from `sourceBranch` into `targetBranch`. */
  createMergeRequest?(
    repo: string,
    input: CreateMergeRequestInput,
  ): Promise<MergeRequest & { headSha?: string }>
  /** Enables auto-merge when the pipeline succeeds, or merges immediately if ready. */
  setMergeRequestAutoMerge?(
    repo: string,
    id: number,
    options?: { sha?: string; squash?: boolean },
  ): Promise<AutoMergeResult>
  /** Creates a tag on `ref`, optionally publishing a release description for it. */
  createTag?(repo: string, input: CreateTagInput): Promise<TagRecord>
  /** Starts a manual pipeline job. */
  playJob?(repo: string, jobId: number): Promise<PipelineJob>
  /** Retries a failed or canceled pipeline job. */
  retryJob?(repo: string, jobId: number): Promise<PipelineJob>
  /** Returns the redacted tail of a job log (up to `maxChars`), or `undefined` when unavailable. */
  getJobLogTail?(repo: string, jobId: number, maxChars?: number): Promise<string | undefined>

  /** The account behind the token, e.g. the identity for commits signed with its SSH key. */
  getCurrentUser?(): Promise<ForgeUser>
  /**
   * Replaces the avatar of the account behind the token. Callers pass only files
   * `checkAccountAvatar` accepts; the forge may still reject one, e.g. a file it cannot decode.
   * Forges whose API cannot change avatars leave it out. Not a repository write, so the read-only
   * and comments-off wrappers let it through.
   */
  setCurrentUserAvatar?(file: AccountAvatarFile): Promise<void>
  /**
   * The repository's avatar image, else the nearest parent group's; `undefined` when none of them
   * has one. `contentType` is a raster or SVG image type.
   */
  getRepositoryAvatar?(repo: string): Promise<ForgeImage | undefined>
  /**
   * Repositories the forge's credentials are a member of, directly or through a group: the ones
   * Holtkeeper is related to, not everything the forge lets it see. Unarchived only, most recently
   * active first, at most `limit` (default 50). `search` matches names and paths.
   */
  listMemberRepositories?(query?: MemberRepositoryQuery): Promise<Repository[]>
  /**
   * Every active member of the repository, direct or inherited through groups, with their
   * effective level. Errors carry the HTTP `status` (404 when the repository is gone).
   */
  listRepositoryMembers?(repo: string): Promise<ForgeMember[]>
  /**
   * The effective role of one user on the repository, direct or inherited through groups;
   * `undefined` when the user is not an active member. Errors carry the HTTP `status` (403 when
   * the credentials may not read members).
   */
  memberAccess?(repo: string, userId: string): Promise<{ role: ForgeRole } | undefined>
  /**
   * Makes the account `userId` a direct member of `repo` with `role`, or raises its direct
   * membership to it; a role that is already as high stays. Throws when the token's account may
   * not manage members there.
   */
  grantAccess?(repo: string, userId: string, role: ForgeRole): Promise<void>

  /**
   * Contributions to `repo` on or after `query.sinceDay`, oldest first: pushes with their commit
   * counts, merge requests opened, approvals and merges, comments. Absent when the forge has no
   * activity feed.
   */
  listRepositoryActivity?(
    repo: string,
    query: RepositoryActivityQuery,
  ): AsyncIterable<RepositoryActivity>

  // CI/CD settings. Optional so forges can add them one by one.

  /**
   * CI/CD variables defined directly on a repository or group, without inherited ones. Masked,
   * hidden and file variables are left out, so values are never secrets the forge protects.
   * `undefined` when the token may not read them (they usually need maintainer access) or the
   * scope does not exist.
   */
  listCiVariables?(scope: CiVariableScope): Promise<CiVariable[] | undefined>
  /**
   * Tags of a container image in this forge's own registry, e.g.
   * `registry.example.com/group/project/image` (no tag); `undefined` when this forge does not
   * serve the image or the token may not read it.
   */
  listImageTags?(image: string): Promise<string[] | undefined>
  /**
   * Base URL of the npm registry this forge runs for one repository (packages it publishes are
   * read there with the forge token), e.g. GitLab's project-level npm endpoint. `undefined` when
   * the forge has none.
   */
  npmRegistry?(repo: string): string | undefined

  // SSH keys. Optional so forges can add them one by one.

  /** Registers a public key for the token's own user or as a deploy key of one repository. */
  registerSshKey?(key: SshKeyRegistration): Promise<{ id: string }>
  /** Keys registered in `scope`; for `deploy`, the keys enabled on that repository. */
  listSshKeys?(scope: SshKeyListScope): Promise<SshKeyRecord[]>
  /** Removes a key from `scope`; a deploy key stays on the other repositories it is enabled on. */
  removeSshKey?(id: string, scope: SshKeyListScope): Promise<void>
  /** Enables an already registered deploy key on one more repository. */
  enableDeployKey?(id: string, scope: Extract<SshKeyScope, { kind: 'deploy' }>): Promise<void>

  // Webhooks. Optional so forges can add them one by one.

  /**
   * Makes sure a hook with `hook.url` exists on the group or project and has this secret and these
   * events; an existing hook with the same URL is updated instead of duplicated.
   */
  ensureWebhook?(target: WebhookTarget, hook: WebhookSpec): Promise<WebhookRegistration>
  /** Removes the hooks `ensureWebhook` reported; hooks that are already gone are ignored. */
  removeWebhook?(hooks: RegisteredHook[]): Promise<void>
  /**
   * Whether the forge still delivers to `hook`. The hook is found by its id, else by `url` on the
   * same target; a hook whose URL is not `url` is never reported, so callers only ever see their
   * own hooks. `missing` when neither exists.
   */
  webhookStatus?(hook: RegisteredHook, url: string): Promise<WebhookStatus>
  /**
   * Makes the forge deliver again to a hook it disabled after failed deliveries. Callers pass a
   * hook `webhookStatus` matched. Rejects when the forge still cannot deliver to it. Prefers a test
   * delivery Holtkeeper's receiver ignores, so re-enabling does not look like real activity.
   */
  enableWebhook?(hook: RegisteredHook): Promise<void>
}

/**
 * Something that happened on a forge, from a webhook delivery or found by polling. Holtkeeper
 * reacts to it the same way whatever its source.
 */
export type ForgeEvent =
  | TagPushedEvent
  | BranchPushedEvent
  | MergeRequestChangedEvent
  | NoteAddedEvent
  | PipelineDoneEvent

/** A tag was created or moved. */
export interface TagPushedEvent {
  kind: 'tag'
  repo: RepoRef
  tag: string
  sha: string
}

/** Commits were pushed to a branch, or a branch was created. Deleted branches are not reported. */
export interface BranchPushedEvent {
  kind: 'push'
  repo: RepoRef
  branch: string
  /** The branch head after the push. */
  sha: string
  /** Username of whoever pushed; empty when unknown (polling). */
  actor: string
  /** The branch head before the push; absent for a new branch or when unknown. */
  before?: string
  /** Every path the pushed commits added, changed or removed; absent when the source does not know all of them. */
  files?: string[]
  /** The repository's default branch, when the source tells. */
  defaultBranch?: string
}

/**
 * A merge request changed. `action` follows GitLab: `open`, `reopen`, `update`, `merge`, `close`,
 * `approved`; `update` covers new commits, label changes, leaving draft and edits.
 */
export interface MergeRequestChangedEvent {
  kind: 'mergeRequest'
  repo: RepoRef
  action: string
  /** Username of whoever caused it; empty when unknown. */
  actor: string
  /** Commits were pushed since the previous state. */
  newCommits: boolean
  /** The merge request just left draft. */
  leftDraft: boolean
  labelsAdded: string[]
  /** The merge request after the change, as far as the source knows it. */
  mr: MergeRequest & { headSha?: string }
}

/** A comment on a merge request. */
export interface NoteAddedEvent {
  kind: 'note'
  repo: RepoRef
  mergeRequest: number
  mergeRequestState: MergeRequestState
  headSha?: string
  author: string
  /** The author's stable user id (numeric on GitLab), when the source reports it. */
  authorId?: string
  body: string
  /** The note's id on the forge, when the source reports it. */
  noteId?: number | string
  discussionId?: string
  /** The note is part of a thread (a diff or discussion note), not a standalone comment. */
  inThread: boolean
}

/** A merge request pipeline finished. */
export interface PipelineDoneEvent {
  kind: 'pipeline'
  repo: RepoRef
  mergeRequest: number
  pipelineId: number
  status: PipelineStatus
  sha: string
  actor: string
}

/** Where a webhook goes: a group (all its projects) or one project, by full path. */
export interface WebhookTarget {
  group?: string
  project?: string
}

export interface WebhookSpec {
  url: string
  secret: string
  events: WebhookEvent[]
}

/** One hook on the forge. */
export interface RegisteredHook {
  id: string
  scope: 'group' | 'project'
  /** Group or project path. */
  target: string
}

/**
 * Delivery state of a hook: `temporarily_disabled` hooks come back on their own at
 * `disabledUntil`, `disabled` ones stay off until re-enabled.
 */
export type WebhookState = 'enabled' | 'temporarily_disabled' | 'disabled' | 'missing'

/** What `webhookStatus` found. `id` is the matched hook's id; absent when `missing`. */
export interface WebhookStatus {
  state: WebhookState
  id?: string
  /** When a temporarily disabled hook delivers again on its own, ISO 8601. */
  disabledUntil?: string
}

/**
 * What `ensureWebhook` set up. `id` is the first hook's id. When a group hook is not available
 * (e.g. GitLab Free), the forge may fall back to one hook per project and says so in `fallback`.
 */
export interface WebhookRegistration {
  id: string
  hooks: RegisteredHook[]
  fallback?: string
}

/** What a config holds under `forges`; `create` is called lazily, when a task needs the forge. */
export interface ForgeDefinition {
  kind: string
  url: string
  create(): GitForge
  /**
   * HTTPS basic-auth credentials that let `git clone` and `git fetch` reach this forge's
   * repositories. Resolves secrets when called; absent when the forge cannot provide them.
   */
  gitCredentials?(): { username: string; password: string }
  /**
   * The same forge with its HTTP `fetch` replaced by `wrap(current fetch)`, e.g. to apply shared
   * rate limits. Absent when the adapter does not use `fetch`.
   */
  withFetch?(wrap: (fetch: ForgeFetch) => ForgeFetch): ForgeDefinition
  /**
   * The same forge acting as the person an OAuth access token belongs to instead of the configured
   * account. Calls go through `fetch` when given, else through this forge's own. Absent when the
   * adapter does not take such tokens.
   */
  withAccessToken?: (token: string, fetch?: ForgeFetch) => ForgeDefinition
  /**
   * The `fetch` the adapter calls, with every `withFetch` wrapper applied (shared rate limits),
   * for tools that reach the forge API on their own. Absent when the adapter does not use `fetch`.
   */
  fetch?: ForgeFetch
}

/** The `fetch` shape forge adapters call; the global `fetch` satisfies it. */
export type ForgeFetch = (input: string, init: RequestInit) => Promise<Response>

/** The forge account behind a token. `email` is the one commits should use to show as verified. */
export interface ForgeUser {
  /** The forge's stable numeric user id, as a string, when the forge reports one. */
  id?: string
  username: string
  name: string
  email?: string
  /** URL of the account's current avatar image, when the forge reports one. */
  avatarUrl?: string
  /** The account's profile page on the forge, when the forge reports it. */
  webUrl?: string
  /**
   * For a service account a group owns: the group page where its owners change the account's name
   * and username, which the account's own token cannot. Absent for ordinary users.
   */
  manageUrl?: string
}

/** A member's role on a repository, lowest first. */
export type ForgeRole = 'guest' | 'reporter' | 'developer' | 'maintainer' | 'owner'

/** One active member of a repository with their effective access level on it. */
export interface ForgeMember {
  /** The forge's stable numeric user id, as a string. */
  id: string
  username: string
  name: string
  /** GitLab-style numeric level: 10 guest, 15 planner, 20 reporter, 30 developer, 40 maintainer, 50 owner. */
  level: number
  state: 'active' | 'blocked' | 'other'
}

/** An image for `setCurrentUserAvatar`. `filename` carries the extension forges check. */
export interface AccountAvatarFile {
  bytes: Uint8Array
  filename: string
  contentType: string
}

/** What an SSH key may be used for: git over SSH, commit signing, or both. */
export type SshKeyUsage = 'auth' | 'signing' | 'auth_and_signing'

/**
 * Where a key is registered: on the account behind the forge token (`user`) or as a deploy key of
 * one repository, which can only authenticate git transport.
 */
export type SshKeyScope = { kind: 'user' } | { kind: 'deploy'; repo: string; canPush: boolean }

/** A scope to list or remove keys in; deploy keys are addressed by repository alone. */
export type SshKeyListScope = { kind: 'user' } | { kind: 'deploy'; repo: string }

/** A public key to register. `publicKey` is one OpenSSH line (`ssh-ed25519 AAAA… comment`). */
export interface SshKeyRegistration {
  title: string
  publicKey: string
  usage: SshKeyUsage
  /** ISO 8601; the forge stops accepting the key afterwards. */
  expiresAt?: string
  scope: SshKeyScope
}

/** A registered key as the forge reports it. */
export interface SshKeyRecord {
  id: string
  title: string
  publicKey: string
  usage: SshKeyUsage
  expiresAt?: string
  createdAt?: string
  /** Deploy keys only. */
  canPush?: boolean
}
