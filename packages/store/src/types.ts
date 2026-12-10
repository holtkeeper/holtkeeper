import type { Grant, Scope } from '@holtkeeper/access'
import type { Card } from '@holtkeeper/chat'
import type { RepoRef } from '@holtkeeper/forge'

/** ISO 8601 timestamp, e.g. `2026-10-29T12:00:00.000Z`. */
export type Timestamp = string

export interface RotationPolicy {
  enabled: boolean
  /** Rotate when the token expires within this many days. */
  daysBefore: number
  /** Lifetime requested for a new token. */
  lifetimeDays: number
}

/** A forge account or API key. `secret` is always sealed by a `Vault`. */
export interface StoredCredential {
  id: string
  name: string
  /** Who issued it and how it rotates: `gitlab`, `github`, `anthropic`, ... */
  kind: string
  /** Base URL of the service, e.g. `https://gitlab.example.com`. */
  url: string
  /** Which repositories may use it. */
  scope: Scope
  secret: string
  expiresAt?: Timestamp
  rotation?: RotationPolicy
  lastRotatedAt?: Timestamp
  /** Last rotation failure; cleared by a successful rotation. */
  lastError?: string
  /**
   * Kind-specific configuration that is not secret, e.g. an AI provider's endpoint, headers and
   * model map. Stored as given; the service that owns the kind validates it.
   */
  options?: Record<string, unknown>
  /**
   * What a probe found the provider can do, e.g. whether its Messages API runs an agent tool loop.
   * Cleared when the endpoint, secret, kind or options change.
   */
  capabilities?: CredentialCapabilities
  /**
   * When something last used the secret. Moved by `CredentialStore.touch`; `put` keeps the later
   * of the stored and the given value, so a write never moves it back.
   */
  lastUsedAt?: Timestamp
  createdAt: Timestamp
  updatedAt: Timestamp
}

/** Outcome of one capability probe: `unknown` until a probe ran. */
export type CapabilityStatus = 'ok' | 'failed' | 'unknown'

/** Probed capabilities of a credential. */
export interface CredentialCapabilities {
  /** Messages tool use, which the Claude Agent SDK loop needs. */
  agentLoop: CapabilityStatus
  /** When the probe ran. */
  checkedAt: Timestamp
  /** Why the probe failed, without secrets. */
  error?: string
}

export interface CredentialStore {
  list(): Promise<StoredCredential[]>
  get(id: string): Promise<StoredCredential | undefined>
  /** Creates or replaces by id (see `StoredCredential.lastUsedAt`). */
  put(credential: StoredCredential): Promise<void>
  remove(id: string): Promise<void>
  /** Sets `lastUsedAt` to `at` when it is later than the stored value; unknown ids are ignored. */
  touch(id: string, at: Timestamp): Promise<void>
}

/**
 * A setting value for a scope. The same key may exist for several scopes; the most specific one
 * that covers a repository wins (see `@holtkeeper/settings`). Secret values are sealed strings.
 */
export interface SettingEntry {
  id: string
  key: string
  scope: Scope
  value: unknown
  secret: boolean
  updatedAt: Timestamp
  updatedBy?: string
}

export interface SettingStore {
  list(key?: string): Promise<SettingEntry[]>
  get(id: string): Promise<SettingEntry | undefined>
  put(entry: SettingEntry): Promise<void>
  remove(id: string): Promise<void>
}

export interface User {
  id: string
  name: string
  email?: string
  grants: Grant[]
  disabled: boolean
  /** Bumped to invalidate every session of the user. */
  sessionVersion: number
  createdAt: Timestamp
  createdBy?: string
  /** Seed of the generated avatar instead of the user id; set to reroll the avatar. */
  avatarSeed?: string
  /**
   * When the user last made a signed-in request. Moved by `UserStore.touchUser`; `putUser` keeps
   * the later of the stored and the given value, so a write never moves it back.
   */
  lastSeenAt?: Timestamp
  /**
   * An account from before GitLab sign-in that is not an agent account; it cannot sign in any
   * more. Set by a store migration from the audit log; meaningless once the user has a sign-in
   * identity.
   */
  legacy?: boolean
}

/**
 * The sign-in identity of a user at an OAuth provider: `(provider, subject)` is unique, and a user
 * has at most one identity per provider.
 */
export interface Identity {
  /** Provider key, e.g. `gitlab`. */
  provider: string
  /** The provider's stable numeric user id, as a string. */
  subject: string
  userId: string
  email?: string
  username?: string
  avatarUrl?: string
  updatedAt?: Timestamp
}

/** A single-use login link for an agent account. Only the hash is stored. */
export interface LinkToken {
  tokenHash: string
  userId: string
  purpose: 'login'
  expiresAt: Timestamp
  usedAt?: Timestamp
  createdBy?: string
}

/** GitLab-style numeric access level of one person on one repository. */
export interface RepoAccess {
  userId: string
  forge: string
  path: string
  level: number
  /** What wrote the row last: the person's own sign-in or the periodic sweep. */
  source: 'sign-in' | 'sweep'
  syncedAt: Timestamp
}

export interface UserStore {
  listUsers(): Promise<User[]>
  getUser(id: string): Promise<User | undefined>
  findUserByEmail(email: string): Promise<User | undefined>
  putUser(user: User): Promise<void>
  /**
   * Removes the user with its identities, link tokens and repository access; unknown ids are
   * ignored. Audit events naming the user stay.
   */
  removeUser(id: string): Promise<void>
  /** Sets `lastSeenAt` to `at` when it is later than the stored value; unknown ids are ignored. */
  touchUser(id: string, at: Timestamp): Promise<void>

  findIdentity(provider: string, subject: string): Promise<Identity | undefined>
  /** Matches `username` case-insensitively. */
  findIdentityByUsername(provider: string, username: string): Promise<Identity | undefined>
  listIdentities(userId: string): Promise<Identity[]>
  listIdentitiesByProvider(provider: string): Promise<Identity[]>
  /** Creates or replaces by `(provider, subject)`. */
  putIdentity(identity: Identity): Promise<void>
  removeIdentity(provider: string, subject: string): Promise<void>

  putLinkToken(token: LinkToken): Promise<void>
  getLinkToken(tokenHash: string): Promise<LinkToken | undefined>
  /** Sets `usedAt` only if the token exists and is unused; true for exactly one caller. */
  consumeLinkToken(tokenHash: string, at: Timestamp): Promise<boolean>

  /** The user's rows, ordered by forge and path. */
  listRepoAccess(userId: string): Promise<RepoAccess[]>
  /** Replaces every row of the user at once with `rows` (their `userId` is ignored). */
  replaceRepoAccess(userId: string, rows: readonly RepoAccess[]): Promise<void>
  /** Every user's row on one repository. */
  listRepoAccessByRepo(forge: string, path: string): Promise<RepoAccess[]>
  removeRepoAccessForRepo(forge: string, path: string): Promise<void>
}

/**
 * The stored result of an analysis (changelog, licenses, dependency graph, ...). `data` is the
 * analysis kind's own shape; `@holtkeeper/report` turns it into a report.
 */
export interface AnalysisRecord<Data = unknown> {
  id: string
  repo: RepoRef
  kind: string
  /** Release, tag or commit the analysis describes, e.g. `v1.4.0`. */
  ref?: string
  /** Commit the analysis ran on: the checked-out HEAD, or the default-branch head it read. */
  sha?: string
  createdAt: Timestamp
  actor?: string
  data: Data
  /**
   * The kind's structured headline numbers (counts per severity, pass rates, ...), computed from `data` when the record was stored. Stored as given; absent on
   * records stored before metrics existed and on kinds that define none.
   */
  metrics?: AnalysisMetrics
}

/** Plain JSON object of one record's metrics; its shape belongs to the record's kind. */
export type AnalysisMetrics = object

/** An analysis record without its data; `metrics` are kept, so heads answer lists and health. */
export type AnalysisHead = Omit<AnalysisRecord, 'data'>

export interface AnalysisQuery {
  repo?: RepoRef
  kind?: string
  /** Only records created before this time; used for paging and for finding the previous one. */
  before?: Timestamp
  /** Only records created at or after this time; combines with `before` and `limit`. */
  since?: Timestamp
  /** Default 50. */
  limit?: number
}

/** Analysis records, newest first. */
export interface AnalysisStore {
  add(record: Omit<AnalysisRecord, 'id'>): Promise<AnalysisRecord>
  get(id: string): Promise<AnalysisRecord | undefined>
  list(query?: AnalysisQuery): Promise<AnalysisRecord[]>
  /** What `list` returns for the same query, without reading the records' data. */
  heads(query?: AnalysisQuery): Promise<AnalysisHead[]>
  /**
   * The newest record of every (repository, kind) pair, newest first; only pairs of `repo` and
   * of `kind` when given. Among records created at the same time the last added wins.
   */
  latest(query?: Pick<AnalysisQuery, 'repo' | 'kind'>): Promise<AnalysisRecord[]>
  /** What `latest` returns for the same query, without reading the records' data. */
  latestHeads(query?: Pick<AnalysisQuery, 'repo' | 'kind'>): Promise<AnalysisHead[]>
  /**
   * Deletes the records of `kind` for `repo` except the newest `keep` (by creation time, the last
   * added first among equal times) and returns how many it deleted.
   */
  prune(query: { repo: RepoRef; kind: string; keep: number }): Promise<number>
  /** Deletes every record of `repo`, of any kind and ref, and returns how many it deleted. */
  removeRepo(repo: RepoRef): Promise<number>
}

/**
 * What queued a job. `manual` (the panel or API) and `command` (a command in a merge request
 * comment) mean a person asked for it; the others are automatic.
 */
export type JobTrigger =
  | 'schedule'
  | 'manual'
  | 'command'
  | 'webhook'
  | 'tag'
  | 'push'
  | 'poll'
  | 'new-repo'
  | 'freshness'

/** `blocked`: an AI budget refused or stopped the run; it is not retried and is not a failure. */
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'canceled'

/**
 * One run of one analyzer for one repository, or for a forge's whole fleet when the analyzer has
 * fleet scope (then `repo` is `{ forge, path: '*' }`).
 */
export interface Job {
  id: string
  /** Analyzer kind, e.g. `changelog`. */
  analyzer: string
  repo: RepoRef
  /** Release, tag or commit to analyze; the default branch when omitted. */
  ref?: string
  /** Raw analyzer options; the worker validates them with the analyzer's schema. */
  options: Record<string, unknown>
  trigger: JobTrigger
  status: JobStatus
  /** Runs started so far, including the current one. */
  attempts: number
  maxAttempts: number
  /** The job is not claimed before this time. */
  runAfter: Timestamp
  createdAt: Timestamp
  /** Start of the latest attempt. */
  startedAt?: Timestamp
  finishedAt?: Timestamp
  workerId?: string
  heartbeatAt?: Timestamp
  /** Error of the latest failed attempt. */
  error?: string
  /**
   * `errorSignature(error)` of the latest failed attempt, so equal failures of different jobs
   * compare equal; cleared when the job succeeds or is blocked.
   */
  errorSignature?: string
  /** One entry per attempt started, oldest first; the last one is the current or latest attempt. */
  attemptsHistory: JobAttempt[]
  /** The stored result, once the job succeeded. */
  analysisId?: string
  /** Principal id that requested the job, when a person did. */
  actor?: string
  /** Name of the schedule that queued the job, also for its manual runs. */
  schedule?: string
  /** Why the automation that queued the job did, e.g. `sha 1a2b3c4 != head 5d6e7f8`. */
  reason?: string
  /** What the running attempt reported last; cleared whenever the job stops running. */
  progress?: JobProgress
}

/** One step of a running job as its analyzer reports it. */
export interface JobProgressStep {
  id: string
  label: string
  status: 'done' | 'running' | 'pending'
  /** Short detail of the step, e.g. `3 of 5 parts`. */
  detail?: string
}

/** The latest progress a running job reported: its steps, an estimate and what it works on. */
export interface JobProgress {
  steps: JobProgressStep[]
  minutesLeft?: number
  /** What the job works on, e.g. the merge request under review. */
  subject?: { title?: string; author?: string; url?: string }
  /** Agents of the job working right now and in its current step, when it runs several. */
  agents?: { running: number; total: number }
  /** Findings so far, for jobs that look for problems. */
  findings?: number
  updatedAt: Timestamp
}

/** How one attempt of a job ended; `running` while it still runs. */
export type JobAttemptStatus = 'running' | 'succeeded' | 'failed' | 'blocked' | 'canceled'

/**
 * One attempt of a job: `claim` starts it; `complete`, `fail`, `block`, `cancel` or
 * `recoverStale` ends it.
 */
export interface JobAttempt {
  /** 1-based, equal to `Job.attempts` when the attempt started. */
  n: number
  status: JobAttemptStatus
  startedAt: Timestamp
  finishedAt?: Timestamp
  workerId?: string
  error?: string
  /** The step that failed (see `JobStore.fail`), when the worker knew it. */
  step?: string
}

export interface NewJob {
  analyzer: string
  repo: RepoRef
  ref?: string
  options?: Record<string, unknown>
  trigger: JobTrigger
  /** Default 3. */
  maxAttempts?: number
  /** Default `createdAt`. */
  runAfter?: Timestamp
  createdAt: Timestamp
  actor?: string
  schedule?: string
  reason?: string
}

export interface JobQuery {
  status?: JobStatus | JobStatus[]
  repo?: RepoRef
  analyzer?: string
  /** Only jobs queued by this schedule. */
  schedule?: string
  /** Only jobs queued by this kind of event. */
  trigger?: JobTrigger
  /** Only jobs created before this time; used for paging. */
  before?: Timestamp
  /** Only jobs whose `errorSignature` is exactly this. */
  errorSignature?: string
  /** Only jobs whose stored result is this analysis: the job (or jobs) that produced it. */
  analysisId?: string
  /**
   * Only jobs of these repositories (fleet-scope jobs by `{ forge, path: '*' }`); an empty list
   * matches nothing. Lets callers apply visibility before `limit`.
   */
  repos?: RepoRef[]
  /**
   * Only jobs whose id starts with `search.text`, whose repository path or analyzer
   * contains it (all case-insensitive), or whose analyzer is one of `search.analyzers`.
   */
  search?: JobSearch
  /** Default 50. */
  limit?: number
}

/** A text search over jobs; see `JobQuery.search`. */
export interface JobSearch {
  text: string
  /** Analyzer kinds that match as well, e.g. those whose label contains `text`. */
  analyzers?: string[]
}

/** Which jobs `JobStore.count` counts: the filters of `JobQuery`, without paging. */
export interface JobCountQuery extends Omit<JobQuery, 'before' | 'limit'> {
  /** Only jobs created at or after this time. */
  since?: Timestamp
}

/** How many jobs match a `JobCountQuery`, by status. */
export interface JobCounts {
  total: number
  /** Every status, zero included; sums to `total`. */
  byStatus: Record<JobStatus, number>
}

/** Which failed jobs `JobStore.failures` groups. */
export interface JobFailureQuery {
  /** Only jobs that failed for good at or after this time. */
  since: Timestamp
  analyzer?: string
  /** As `JobQuery.repos`. */
  repos?: RepoRef[]
  /** Groups returned at most. Default 50. */
  limit?: number
}

/** Jobs that failed for good with the same analyzer and `errorSignature`. */
export interface JobFailureGroup {
  analyzer: string
  errorSignature: string
  count: number
  /** Distinct repositories  among them. */
  repos: number
  firstAt: Timestamp
  lastAt: Timestamp
  /** The job that failed last, and its raw error. */
  latestJobId: string
  error: string
}

/** A repository (or a forge's fleet, for fleet-scope jobs) that has jobs, as `JobStore.targets` lists it. */
export interface JobTarget {
  repo: RepoRef
}

/** How jobs of one repository may run side by side, by analyzer kind; see `JobStore.claim`. */
export interface ClaimRules {
  /** Kinds whose jobs change their repository and so run alone on it. */
  exclusive?: string[]
  /**
   * Per kind, the kinds whose results its jobs read: a job waits while a job of one of these kinds
   * of its repository is running, or queued ahead of it in claim order.
   */
  after?: Record<string, string[]>
  /**
   * Only jobs due for at least this long, so workers without a delay get new jobs first and this
   * one takes what they leave. Default 0.
   */
  delayMs?: number
  /** Only jobs of these kinds (a dedicated worker pool). Absent: every kind. */
  only?: string[]
  /** Never jobs of these kinds (they belong to another worker pool). */
  except?: string[]
  /**
   * Latency-sensitive kinds: a due job of one of them is claimed before every other due job,
   * however long the queue, and `delayMs` does not hold it back. Only running jobs hold it back:
   * an exclusive job or a job it comes `after` that is merely queued ahead of it does not, so a
   * deep queue in front of that blocker never delays it. The pool, same-analyzer and
   * exclusive-self rules still apply.
   */
  priority?: string[]
}

/**
 * The task queue. State changes are atomic: a job is claimed by at most one worker, and the
 * running jobs of a repository always satisfy the `ClaimRules` they were claimed under. Methods
 * that change a job return it as it is afterwards, or `undefined` when it does not exist or was
 * not in a state the change applies to.
 */
export interface JobStore {
  enqueue(job: NewJob): Promise<Job>
  /**
   * Takes the first queued job in `(priority kind first, runAfter, enqueue order)` with
   * `runAfter <= now` that may start
   * next to the running jobs of its repository, marks it running for `workerId` and counts the
   * attempt. A job may start unless its repository runs a job of the same analyzer, the job is
   * exclusive and anything runs there, or an exclusive job or a job it comes `after` runs there or
   * (except for `priority` kinds) is queued ahead of it, so readers neither overtake nor starve an
   * exclusive job. Without `rules` no kind is exclusive or ordered.
   */
  claim(workerId: string, now: Timestamp, rules?: ClaimRules): Promise<Job | undefined>
  /** Records that `workerId` still works on the job; `false` when it no longer runs it (canceled). */
  heartbeat(id: string, workerId: string, now: Timestamp): Promise<boolean>
  /**
   * Replaces the progress of a job `workerId` runs; `false` when it no longer runs it. `complete`,
   * `fail`, `block`, `cancel` and `recoverStale` clear it.
   */
  progress(id: string, workerId: string, progress: JobProgress): Promise<boolean>
  /** Marks a running job succeeded. */
  complete(id: string, result: { at: Timestamp; analysisId?: string }): Promise<Job | undefined>
  /**
   * Records a failed attempt of a running job, with `step` as the step that failed, and sets
   * `errorSignature` from `error`. With `retryAt` and attempts left it goes back to the queue to
   * run after `retryAt`; otherwise it is failed for good.
   */
  fail(
    id: string,
    failure: { at: Timestamp; error: string; retryAt?: Timestamp; step?: string },
  ): Promise<Job | undefined>
  /** Marks a running job `blocked` for good with the reason in `error`; it is not retried. */
  block(id: string, blocked: { at: Timestamp; error: string }): Promise<Job | undefined>
  /** Cancels a queued or running job; finished jobs are returned unchanged. */
  cancel(id: string, at: Timestamp): Promise<Job | undefined>
  /**
   * Running jobs whose last heartbeat is older than `heartbeatBefore` (their worker died) go back
   * to the queue, or fail when they used up their attempts. Returns the jobs it changed.
   */
  recoverStale(heartbeatBefore: Timestamp, at: Timestamp): Promise<Job[]>
  get(id: string): Promise<Job | undefined>
  /** Newest first. */
  list(query?: JobQuery): Promise<Job[]>
  /** How many jobs match, by status; without a query every job. */
  count(query?: JobCountQuery): Promise<JobCounts>
  /** Failed jobs grouped by analyzer and `errorSignature`, the group that failed last first. */
  failures(query: JobFailureQuery): Promise<JobFailureGroup[]>
  /** Every distinct repository (or fleet) that has jobs, in no particular order. */
  targets(): Promise<JobTarget[]>
}

/** A repository's virtual REVIEW.md, edited in the panel. */
export interface VirtualReviewFile {
  /** `forge:path`. */
  repo: string
  /** Markdown; may be empty. */
  text: string
  /** Read instead of the repository's own root REVIEW.md. */
  useVirtual: boolean
  /** Starts at 1, grows by one with every `putFile`. */
  version: number
  updatedAt: Timestamp
  updatedBy: string
}

/** One stored version of a virtual REVIEW.md. */
export interface ReviewFileRevision {
  repo: string
  version: number
  text: string
  useVirtual: boolean
  author: string
  at: Timestamp
  note?: string
}

/** What `ReviewRulesStore.putFile` takes. */
export interface VirtualReviewFileInput {
  repo: string
  text: string
  useVirtual: boolean
  at: Timestamp
  by: string
  /** Kept on the revision. */
  note?: string
}

/** Where a linked review file lives: a file of another repository, or its virtual REVIEW.md. */
export interface ReviewLinkSource {
  /** `forge:path`. */
  repo: string
  kind: 'file' | 'virtual'
  /** Repository-relative path for `file`. */
  path?: string
}

/** An extra review file an admin linked to a repository. */
export interface ReviewLink {
  id: string
  /** `forge:path` of the repository that reads the file. */
  repo: string
  source: ReviewLinkSource
  createdAt: Timestamp
  createdBy: string
}

/** `open` waits in the queue; `dropped` was turned down; `applied` went into a REVIEW.md. */
export type ProposalStatus = 'open' | 'dropped' | 'applied'

/** Where a proposal came from: a dismissed finding, a down-voted finding, or the rule miner. */
export type ProposalOrigin = 'dismissal' | 'downvote' | 'miner'

/** One event behind a proposal; never names people. */
export interface ProposalEvidence {
  mergeRequest?: number
  noteUrl?: string
  findingTitle?: string
  category?: string
  path?: string
  excerpt?: string
  at: Timestamp
}

/** A suggested change to a repository's REVIEW.md. */
export interface ReviewProposal {
  id: string
  repo: string
  /** Normalized text; the service dedupes on it. */
  key: string
  status: ProposalStatus
  origin: ProposalOrigin
  /** One imperative sentence. */
  text: string
  category?: string
  /** How many times it came up. */
  count: number
  /** Latest events, oldest first. */
  evidence: ProposalEvidence[]
  createdAt: Timestamp
  updatedAt: Timestamp
  decidedAt?: Timestamp
  decidedBy?: string
}

export interface ProposalFilter {
  repo?: string
  status?: readonly ProposalStatus[]
  limit?: number
}

/** Virtual REVIEW.md files with their history, linked review files and REVIEW.md proposals. */
export interface ReviewRulesStore {
  getFile(repo: string): Promise<VirtualReviewFile | undefined>
  /**
   * Writes the virtual file and a revision of it, bumping `version`. With `expectedVersion`,
   * throws `ReviewFileVersionConflictError` unless the stored version (0 for none) equals it, and
   * writes nothing.
   */
  putFile(input: VirtualReviewFileInput, expectedVersion?: number): Promise<VirtualReviewFile>
  /** Revisions, newest first; `limit` defaults to 50. */
  history(repo: string, limit?: number): Promise<ReviewFileRevision[]>
  /** Links of a repository, oldest first. */
  links(repo: string): Promise<ReviewLink[]>
  /** Links that point at `source`, oldest first. */
  linkedTo(source: ReviewLinkSource): Promise<ReviewLink[]>
  /** Adds a link; an existing link of the same repository and source is returned unchanged. */
  addLink(link: ReviewLink): Promise<ReviewLink>
  /** Whether a link was removed. */
  removeLink(id: string): Promise<boolean>
  /** Most recently updated first; `limit` defaults to 200. */
  proposals(filter: ProposalFilter): Promise<ReviewProposal[]>
  getProposal(id: string): Promise<ReviewProposal | undefined>
  /** Creates or replaces by id. */
  putProposal(proposal: ReviewProposal): Promise<ReviewProposal>
  /** Sets the status of the proposals with those ids; returns how many changed. */
  setProposalStatus(
    ids: readonly string[],
    status: ProposalStatus,
    by: string,
    at: Timestamp,
  ): Promise<number>
}

/**
 * What became of one of Holtkeeper's review comments once its merge request ended; see
 * `findingOutcome` of `@holtkeeper/review`.
 *
 * - `fixed`: the code of the commented lines changed after the review.
 * - `resolved`: the thread was resolved while those lines stayed as they were (dismissed, or
 *   fixed somewhere else).
 * - `ignored`: the thread stayed open and the lines stayed as they were.
 * - `unknown`: the forge could not tell (no comparison of the commits, the file's history lost).
 */
export type FindingOutcome = 'fixed' | 'resolved' | 'ignored' | 'unknown'

/**
 * 👍/👎 counts on one of Holtkeeper's review comments, as last read from the forge, and, once the
 * merge request ended, what became of the comment and which run wrote it. Every field after `down`
 * is absent in signals stored before it existed.
 */
export interface ReactionSignal {
  /** `forge:path`. */
  repo: string
  mergeRequest: number
  noteId: string
  /** Finding category of the comment, e.g. `bug`, `style`. */
  category: string
  findingId?: string
  up: number
  down: number
  updatedAt: Timestamp
  /** What became of the comment; set when the merge request is merged or closed. */
  outcome?: FindingOutcome
  /** State of the merge request when `outcome` was read; only `merged` ones are judged. */
  mergeRequestState?: 'merged' | 'closed'
  /** Severity of the finding, as posted. */
  severity?: string
  /** Who found it: `agent` or the quality check's name. */
  source?: string
  /** Provider id of the model of the review run that first posted the finding. */
  model?: string
  /** Prompt fingerprint of that run (`ReviewData.promptVersion`). */
  promptVersion?: string
  /** Notes in the thread written by people other than Holtkeeper. */
  humanReplies?: number
}

/** Review status of a merge request as a Slack message shows it, from in progress to done. */
export type SlackReviewStatus = 'reviewing' | 'clean' | 'minor' | 'changes' | 'skipped'

/**
 * A fact about a merge request a Slack message can show beside its review status: open threads of
 * people, an approval, the merge.
 */
export type SlackMergeRequestMark = 'comments' | 'approved' | 'merged'

/**
 * A Slack message that links a merge request Holtkeeper follows: one per message and merge
 * request, so a message linking two merge requests has two.
 */
export interface SlackMessageLink {
  /** Slack channel id, e.g. `C0123ABCD`. */
  channel: string
  /** The message's `ts`. */
  ts: string
  /** `forge:path` of the merge request's repository, lowercased. */
  repo: string
  /** The repository's path in its own case, for display; absent on rows stored before it. */
  path?: string
  mergeRequest: number
  /** The status last known for this merge request; absent until one is known. */
  status?: SlackReviewStatus
  /** Head commit `status` describes, when known. */
  head?: string
  /** Emoji name currently on the message, shared by every link of the message. */
  reaction?: string
  /** Marks last known for this merge request; absent where marks are off or before they are read. */
  marks?: SlackMergeRequestMark[]
  /** Mark emoji currently on the message, shared by every link of the message. */
  markReactions?: string[]
  createdAt: Timestamp
  updatedAt: Timestamp
}

/** The reply in a Slack message's thread that lists the status of each merge request it links. */
export interface SlackStatusReply {
  /** Channel of the message and the reply. */
  channel: string
  /** `ts` of the message the reply answers. */
  ts: string
  /** `ts` of the reply. */
  replyTs: string
  /** The text the reply was last set to. */
  text: string
  createdAt: Timestamp
  updatedAt: Timestamp
}

/** Slack messages that link merge requests, kept until `prune`. */
export interface SlackMessageStore {
  /** Adds the link or replaces the one with the same channel, `ts`, repository and merge request. */
  put(link: SlackMessageLink): Promise<void>
  /** Links of one message, by repository and merge request. */
  ofMessage(channel: string, ts: string): Promise<SlackMessageLink[]>
  /** Links to one merge request, oldest message first. */
  ofMergeRequest(repo: string, mergeRequest: number): Promise<SlackMessageLink[]>
  /**
   * Deletes the message's link to one merge request, or every link and the status reply of the
   * message without `target`; returns how many links it deleted.
   */
  delete(
    channel: string,
    ts: string,
    target?: { repo: string; mergeRequest: number },
  ): Promise<number>
  /** The status reply of a message, if one was stored. */
  replyOf(channel: string, ts: string): Promise<SlackStatusReply | undefined>
  /** Adds the status reply of a message or replaces the one with the same channel and `ts`. */
  putReply(reply: SlackStatusReply): Promise<void>
  /**
   * Deletes links created before `before`, and status replies created before it whose message
   * has no links left; returns how many links it deleted.
   */
  prune(before: Timestamp): Promise<number>
}

/** The reply notes already looked at, and reaction counts and outcomes of review comments. */
export interface ReviewSignalStore {
  /**
   * Marks a source as handled; `true` only for the first caller of `key`, atomically across
   * processes sharing the store.
   */
  claim(key: string, at: Timestamp): Promise<boolean>
  /** Forgets a claim, so the source may be handled again (e.g. after a failed call). */
  release(key: string): Promise<void>
  /** Creates or replaces the counts of one comment (by repo, merge request and note). */
  putReactions(signal: ReactionSignal): Promise<void>
  /**
   * The signals of every comment on `repo`'s merge requests, only those of `mergeRequests` when
   * given; of every repository when `repo` is absent.
   */
  reactions(filter?: {
    repo?: string
    mergeRequests?: readonly number[]
  }): Promise<ReactionSignal[]>
}

/**
 * Why the bot does not review a merge request on its own: the repository setting, the author's
 * preference, the per-merge-request opt-out, or a silent repository.
 */
export type ReviewGateLevel = 'repository' | 'personal' | 'merge-request' | 'silent'

/** How someone asked for a review of a merge request automatic review leaves alone. */
export type ReviewRequestVia = 'mention' | 'button' | 'command' | 'mcp'

/**
 * The "automatic review is off" state of one merge request: its single off note, the per-merge-
 * request opt-out and the review requests it got.
 */
export interface ReviewGate {
  repo: RepoRef
  mergeRequest: number
  level: ReviewGateLevel
  /** The note that says automatic review is off; absent while it is being posted and in silent repositories. */
  noteId?: string
  /** Set when someone turned automatic review off for this merge request alone. */
  optedOutAt?: Timestamp
  requestedAt?: Timestamp
  requestedBy?: string
  requestedVia?: ReviewRequestVia
  requestedHead?: string
  /** Requests in the window starting at `requestsSince`. */
  requests: number
  requestsSince?: Timestamp
  /** Set when the merge request is closed or merged; cleared on reopen. */
  closedAt?: Timestamp
  createdAt: Timestamp
  updatedAt: Timestamp
}

/** One `ReviewGate` per merge request. */
export interface ReviewGateStore {
  get(repo: RepoRef, mergeRequest: number): Promise<ReviewGate | undefined>
  /** Inserts when absent; `false` when a gate already exists, atomically across processes. */
  create(gate: ReviewGate): Promise<boolean>
  /** Writes only when the stored `updatedAt` equals `expectedUpdatedAt`; `false` otherwise. */
  update(gate: ReviewGate, expectedUpdatedAt: Timestamp): Promise<boolean>
  remove(repo: RepoRef, mergeRequest: number): Promise<void>
  /** Drops gates closed before `before`; returns how many. */
  prune(before: Timestamp): Promise<number>
}

/** A repository's virtual APPROVALS.md: auto-approve settings and rules edited in Holtkeeper. */
export interface VirtualApprovalsFile {
  /** `forge:path`. */
  repo: string
  /** The whole file, frontmatter included; may be empty. */
  text: string
  /** Starts at 1, grows by one with every `putFile`. */
  version: number
  updatedAt: Timestamp
  updatedBy: string
}

/** One stored version of a virtual APPROVALS.md. */
export interface ApprovalsFileRevision {
  repo: string
  version: number
  text: string
  author: string
  at: Timestamp
  note?: string
}

/** What `ApprovalStore.putFile` takes. */
export interface VirtualApprovalsFileInput {
  repo: string
  text: string
  at: Timestamp
  by: string
  /** Kept on the revision. */
  note?: string
}

/**
 * What auto-approve decided for one merge request at one head: `approved` (Holtkeeper approved),
 * `declined` (a guard, condition or rule said no, or the AI was unsure), `would-approve` (the
 * switch is off; the dry run counts it), `revoked` (an approval was taken back).
 */
export type ApprovalOutcome = 'approved' | 'declined' | 'would-approve' | 'revoked'

/** One auto-approve decision, kept for the dry run and the audit. */
export interface ApprovalDecision {
  id: string
  /** `forge:path`. */
  repo: string
  mergeRequest: number
  title: string
  author: string
  webUrl?: string
  /** The head commit the decision was made at. */
  head: string
  /** `release`: the release conditions; `rule`: the plain-language rules. */
  kind: 'release' | 'rule'
  outcome: ApprovalOutcome
  /** The rule that matched, e.g. `Release MRs` or a rule section heading. */
  rule?: string
  /** One sentence on why. */
  reason: string
  /** Each condition that was checked and whether it held. */
  conditions?: { id: string; ok: boolean }[]
  at: Timestamp
}

/** Which decisions `ApprovalStore.decisions` returns. */
export interface ApprovalDecisionFilter {
  repo: string
  mergeRequest?: number
  /** Only decisions at or after this time. */
  since?: Timestamp
  /** Newest first; default 500. */
  limit?: number
}

/** Virtual APPROVALS.md files with their history, and auto-approve decisions. */
export interface ApprovalStore {
  getFile(repo: string): Promise<VirtualApprovalsFile | undefined>
  /**
   * Writes the virtual file and a revision of it, bumping `version`. With `expectedVersion`,
   * throws `ApprovalsFileVersionConflictError` unless the stored version (0 for none) equals it,
   * and writes nothing.
   */
  putFile(input: VirtualApprovalsFileInput, expectedVersion?: number): Promise<VirtualApprovalsFile>
  /** Revisions, newest first; `limit` defaults to 50. */
  history(repo: string, limit?: number): Promise<ApprovalsFileRevision[]>
  /** Adds a decision; one with the same id replaces it. */
  record(decision: ApprovalDecision): Promise<void>
  /** Decisions of a repository, newest first, then by id. */
  decisions(filter: ApprovalDecisionFilter): Promise<ApprovalDecision[]>
}

/** Where an AI run's `costUsd` came from: the provider's report, our price table, or nowhere. */
export type AiCostSource = 'reported' | 'computed' | 'unknown'

/** How an AI run ended. `denied-budget` runs never reached the model. */
export type AiRunOutcome = 'ok' | 'error' | 'denied-budget'

/** One LLM agent run with what it used and cost. Token counts are summed over every model call. */
export interface AiUsageRecord {
  id: string
  at: Timestamp
  repo: RepoRef
  /** `review`, `refactor`, `triage`, ... */
  taskKind: string
  /** Analyzer kind that started the run, when an analyzer did. */
  analyzer?: string
  jobId?: string
  analysisId?: string
  /** Principal id, or `system` / `agent:<name>` for unattended runs. */
  actor: string
  /**
   * A person started the work (a click in the panel, chat, a command on a merge request), so it
   * could spend the budget reserve; `false` for automatic work (schedules, triggers, freshness).
   */
  interactive: boolean
  /** What the run worked on in a few words, e.g. `MR !42` or `v2.3.0`, when the caller said. */
  subject?: string
  /** Merge request (iid) the run worked on, when it worked on one. */
  mergeRequest?: number
  /**
   * Step of the work within `taskKind`, when the caller named one; reviews use `ReviewPhase`
   * values (`initial`, `update`, `recheck`, `reply`).
   */
  phase?: string
  /** Credential id or name the run was billed to, or `anthropic`. */
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** 0 when `costSource` is `unknown`. */
  costUsd: number
  costSource: AiCostSource
  durationMs: number
  turns: number
  outcome: AiRunOutcome
  error?: string
  /** Artifact id of the run's JSONL transcript, when one was written. */
  transcriptRef?: string
}

/** A new AI usage record; `interactive` defaults to `false`. */
export type NewAiUsageRecord = Omit<AiUsageRecord, 'id' | 'interactive'> & { interactive?: boolean }

/** Who started AI runs: a person (`interactive`) or automation (`automatic`). */
export type AiRunOrigin = 'interactive' | 'automatic'

/** Filters for AI usage. Every given field must match; `from` is inclusive, `to` exclusive. */
export interface AiUsageFilter {
  from?: Timestamp
  to?: Timestamp
  repo?: RepoRef
  actor?: string
  /** `interactive` records only, or automatic ones only. */
  origin?: AiRunOrigin
  model?: string
  provider?: string
  taskKind?: string
  /** Records whose `taskKind` is one of these; an empty list matches nothing. */
  taskKinds?: string[]
  analyzer?: string
  outcome?: AiRunOutcome
  jobId?: string
  /**
   * Records covered by at least one of these scopes (`scopeCoversRepo` with the record's repo). An empty list matches nothing; absent means no restriction.
   */
  scopes?: Scope[]
}

export interface AiUsageQuery extends AiUsageFilter {
  /** Only records before this time; used for paging. */
  before?: Timestamp
  /** Default 50. */
  limit?: number
}

/**
 * What aggregates can be split by. `day` is `YYYY-MM-DD`, `week` the Monday starting the ISO week
 * (`YYYY-MM-DD`), `month` `YYYY-MM`, all in UTC; `repo` is `forge:path`. Missing analyzers are `''`.
 * `origin` is `interactive` or `automatic` (`AiRunOrigin`). `phase` and `mergeRequest` (the iid in
 * decimal) are `''` on records without them.
 */
export type AiUsageDimension =
  | 'day'
  | 'week'
  | 'month'
  | 'repo'
  | 'model'
  | 'provider'
  | 'taskKind'
  | 'analyzer'
  | 'origin'
  | 'phase'
  | 'mergeRequest'

/** Sums over a set of AI usage records. */
export interface AiUsageTotals {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  /** Every record, denied ones included. */
  runs: number
  /** Records with outcome `error`. */
  errors: number
  /** Records with outcome `denied-budget`. */
  denied: number
  /** Records whose cost is unknown (`costSource` `unknown`), denied ones excluded. */
  unknownCost: number
  /** Mean duration of runs that were not denied; 0 when there are none. */
  avgDurationMs: number
}

/** One group of an aggregate: the dimension values it stands for and its sums. */
export interface AiUsageBucket extends AiUsageTotals {
  key: Partial<Record<AiUsageDimension, string>>
}

export interface AiUsageAggregateQuery {
  from?: Timestamp
  to?: Timestamp
  /** Empty or absent: one bucket over everything that matches. */
  groupBy?: AiUsageDimension[]
  filter?: AiUsageFilter
}

/** AI usage history. Append-only. */
export interface AiUsageStore {
  append(record: NewAiUsageRecord): Promise<AiUsageRecord>
  /** Newest first. */
  list(query?: AiUsageQuery): Promise<AiUsageRecord[]>
  /**
   * Sums per distinct combination of `groupBy` values, sorted by those values ascending in
   * `groupBy` order. No matching records, no buckets. `from`/`to` narrow `filter` further.
   */
  aggregate(query?: AiUsageAggregateQuery): Promise<AiUsageBucket[]>
}

/** Kinds of configuration documents the panel manages. */
export type ConfigDocumentType = 'forge' | 'repoTraits' | 'schedule' | 'trigger'

/** A webhook Holtkeeper registered on the forge for this forge document. */
export interface RegisteredWebhook {
  /** The forge's id of the hook. */
  hookId: string
  scope: 'group' | 'project'
  /** Group or project path the hook belongs to. */
  target: string
  url: string
  /** Events the hook was registered for; missing on hooks registered before this was recorded. */
  events?: string[]
}

/** The webhook of a managed forge: a generated secret and where it is registered. */
export interface ForgeWebhook {
  /** Sealed by a `Vault`; never returned by APIs. */
  secret: string
  createdAt: Timestamp
  registered?: RegisteredWebhook[]
}

/** The SSH key a managed forge issued for its token's account, kept as an `ssh` credential. */
export interface ForgeSshKey {
  credentialId: string
  createdAt: Timestamp
}

/** A forge managed in the panel. The token comes from the credential `credentialId`. */
export interface ForgeDocumentData {
  kind: 'gitlab' | 'github'
  url: string
  credentialId: string
  /** Jobs read this forge's package registries with its token, through the egress proxy. Default on. */
  packages?: boolean
  /**
   * The egress proxy also keeps the package files jobs download from this forge's registries
   * (npm, Maven, PyPI, generic) in its download cache. Cached copies outlive the token's access.
   * Default off; needs `packages`.
   */
  cachePackages?: boolean
  /** Username Holtkeeper posts as on this forge; its own events and merge requests are ignored. */
  botUsername?: string
  /**
   * Path globs of folders Holtkeeper works on (`acme/**`); see `fleetPatterns` of
   * `@holtkeeper/core`.
   */
  include?: string[]
  /** Path globs left out of the fleet even when included. */
  exclude?: string[]
  webhook?: ForgeWebhook
  sshKey?: ForgeSshKey
}

/** Traits for repositories matching `pattern`, as `repos.<pattern>` of the effective config. */
export interface RepoTraitsDocumentData {
  pattern: string
  forge?: string
  traits: Record<string, string | number | boolean>
}

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

/** Local time window on some days; `to` not after `from` runs past midnight. Times are `HH:MM`. */
export interface ScheduleWindow {
  days: Weekday[]
  from: string
  to: string
}

/** When a schedule may run; see `@holtkeeper/jobs` smart schedules. */
export interface ScheduleWindows {
  allow?: ScheduleWindow[]
  deny?: ScheduleWindow[]
  skipWeekends?: boolean
  skipNights?: { from: string; to: string }
  /** `YYYY-MM-DD` local dates. */
  holidays?: string[]
}

/** A schedule managed in the panel; the document id is the schedule's config `name`. */
export interface ScheduleDocumentData {
  /** Display name. */
  name: string
  enabled: boolean
  analyzers: string[]
  /** Repositories matching these path patterns; every repository when absent. */
  repos?: string[]
  options?: Record<string, Record<string, unknown>>
  cron?: string
  /** `15m`, `1h`, `6h`, `1d`, ... */
  every?: string
  timezone?: string
  windows?: ScheduleWindows
  jitterMinutes?: number
  spread?: boolean
}

/** Which repositories a trigger covers: those matching one of `repos`; every repository when absent. */
export interface TriggerTarget {
  repos?: string[]
}

/**
 * An event trigger managed in the panel. Document ids are fixed per entry: `tag`, `push`,
 * `merge-request`, `new-repo`, `label:<label>` and `command:<name>`.
 */
export type TriggerDocumentData =
  | ({ on: 'tag'; analyzers: string[] } & TriggerTarget)
  | ({ on: 'push'; analyzers: string[]; branches?: string[] } & TriggerTarget)
  | ({
      on: 'mergeRequest'
      analyzers: string[]
      actions?: ('open' | 'update' | 'reopen')[]
      draft?: boolean
    } & TriggerTarget)
  | ({ on: 'newRepo'; analyzers?: string[]; exclude?: string[] } & TriggerTarget)
  | { on: 'label'; label: string; analyzers: string[] }
  | { on: 'command'; command: string; analyzer: string; args?: string[] }

/** The data shape of each configuration document type. */
export interface ConfigDocumentDataMap {
  forge: ForgeDocumentData
  repoTraits: RepoTraitsDocumentData
  schedule: ScheduleDocumentData
  trigger: TriggerDocumentData
}

/**
 * One configuration document. `(type, id)` is unique; `version` starts at 1 and grows by one with
 * every `put`.
 */
export interface ConfigDocument<T extends ConfigDocumentType = ConfigDocumentType> {
  type: T
  id: string
  data: ConfigDocumentDataMap[T]
  version: number
  updatedAt: Timestamp
  updatedBy?: string
}

/** A configuration document of any type, discriminated by `type`. */
export type AnyConfigDocument = { [T in ConfigDocumentType]: ConfigDocument<T> }[ConfigDocumentType]

/** What `ConfigStore.put` takes: the document without the version the store assigns. */
export type ConfigDocumentInput<T extends ConfigDocumentType = ConfigDocumentType> = Omit<
  ConfigDocument<T>,
  'version'
>

/** A previous version of a configuration document. */
export interface ConfigRevision<T extends ConfigDocumentType = ConfigDocumentType> {
  version: number
  data: ConfigDocumentDataMap[T]
  updatedAt: Timestamp
  updatedBy?: string
}

/** Configuration managed in the panel. Documents keep every previous version until removed. */
export interface ConfigStore {
  /** Creates or replaces by `(type, id)`; replacing keeps the previous version in the history. */
  put<T extends ConfigDocumentType>(input: ConfigDocumentInput<T>): Promise<ConfigDocument<T>>
  get<T extends ConfigDocumentType>(type: T, id: string): Promise<ConfigDocument<T> | undefined>
  /** Documents ordered by type, then id. */
  list<T extends ConfigDocumentType>(type: T): Promise<ConfigDocument<T>[]>
  list(): Promise<AnyConfigDocument[]>
  /** Previous versions, newest first; empty for unknown documents. */
  history<T extends ConfigDocumentType>(type: T, id: string): Promise<ConfigRevision<T>[]>
  /** Removes the document and its history. */
  remove(type: ConfigDocumentType, id: string): Promise<void>
}

/**
 * Small key-value state with optional expiry (e.g. what merge request policies already did).
 * Values are JSON-serializable; expired keys read as missing.
 */
export interface KvStore {
  get(key: string): Promise<unknown>
  /** `ttlSeconds` must be positive; without it the key never expires. */
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>
  delete(key: string): Promise<void>
  /** Removes keys expired at `now` (default: the current time); returns how many. */
  sweep(now?: Date): Promise<number>
  /**
   * Takes or renews the lease on `key` for `holder`, atomically across processes sharing the
   * store: granted when the key holds no lease live at `now` (default: the current time) or when
   * `holder` already holds it; the lease then expires `ttlSeconds` after `now`. Resolves with the
   * lease as it is afterwards, so the caller holds it when `holder` matches. The lease is the
   * key's value. Required when several processes share one store (leader election); the memory,
   * SQLite and Postgres stores implement it.
   */
  acquireLease?(key: string, holder: string, ttlSeconds: number, now?: Date): Promise<KvLease>
  /** Drops the lease on `key` when `holder` holds it; `false` when it did not. */
  releaseLease?(key: string, holder: string): Promise<boolean>
  /**
   * Writes `value` only when the key's live value equals `expected` (compared as JSON, key order
   * ignored; `undefined` means missing), atomically across processes sharing the store. `true`
   * when written. Required for store-backed limiter state; memory, SQLite and Postgres implement it.
   */
  compareAndSet?(
    key: string,
    expected: unknown,
    value: unknown,
    ttlSeconds?: number,
  ): Promise<boolean>
}

/** A time-limited claim on a `KvStore` key, see `KvStore.acquireLease`. */
export interface KvLease {
  holder: string
  expiresAt: Timestamp
}

/** How an audited action reached Holtkeeper. */
export type AuditVia = 'ui' | 'api' | 'webhook' | 'job' | 'system'

/** `denied` covers rejected authentication and authorization (401, 403). */
export type AuditOutcome = 'ok' | 'denied' | 'error'

/** Who acted, as known at the time; `provider` is the auth provider or `webhook`, `job`, `system`. */
export interface AuditActor {
  id: string
  name: string
  provider: string
}

/** What an action was about. `repo` is `forge:path` when the object belongs to a repository. */
export interface AuditTarget {
  type: string
  id?: string
  repo?: string
}

/** One changed field (dotted path for nested objects). Secret values are `«redacted»`. */
export interface AuditChange {
  field: string
  before?: unknown
  after?: unknown
}

/** The HTTP request behind an event; absent for jobs and system events. */
export interface AuditRequest {
  method: string
  path: string
  /** Route template, e.g. `/api/credentials/:id`. */
  route?: string
  params?: Record<string, string>
  ip?: string
  userAgent?: string
  durationMs?: number
}

/** What callers append; the store adds `id`, `seq` and the hash chain. */
export interface AuditEventInput {
  at: Timestamp
  actor: AuditActor
  via: AuditVia
  /** Dotted `<object>.<verb>`, e.g. `credential.update`. */
  action: string
  target: AuditTarget
  outcome: AuditOutcome
  /** HTTP status, when there was a request. */
  status?: number
  request?: AuditRequest
  changes?: AuditChange[]
  details?: Record<string, unknown>
}

/**
 * One entry of the append-only audit log. `seq` grows by one per append and is never reused.
 * `hash` is the SHA-256 (hex) of the canonical JSON of every other field, `prevHash` the previous
 * event's `hash` (64 zeros for the first event), so editing, inserting or removing an event
 * breaks the chain.
 */
export interface AuditEvent extends AuditEventInput {
  id: string
  seq: number
  prevHash: string
  hash: string
}

/**
 * Filters for the audit log; every given field must match. `action` is a prefix (`credential`
 * matches `credential.update`), `actor` an actor id, `repo` exact `forge:path`; `repos` keeps
 * only events whose `target.repo` is one of the list (an empty list matches nothing); `from` is
 * inclusive, `to` exclusive.
 */
export interface AuditFilter {
  actor?: string
  action?: string
  targetType?: string
  targetId?: string
  repo?: string
  repos?: readonly string[]
  outcome?: AuditOutcome
  via?: AuditVia
  from?: Timestamp
  to?: Timestamp
}

export interface AuditQuery extends AuditFilter {
  /** `nextCursor` of the previous page. */
  cursor?: string
  /** Default 50. */
  limit?: number
}

/** A page of events, newest first; `nextCursor` is absent on the last page. */
export interface AuditPage {
  events: AuditEvent[]
  nextCursor?: string
}

/** Inclusive `seq` bounds; open ends mean the oldest kept and the newest event. */
export interface AuditChainRange {
  fromSeq?: number
  toSeq?: number
}

/**
 * Result of checking the hash chain. `broken` names the first event that fails: its `hash` does
 * not match its content (`hash`), its `prevHash` does not match the event before it (`link`), an
 * event before it that was not swept is missing (`gap`), or events after it up to the end of the
 * range are missing (`tail`; `seq` is then the last event found, `id` empty when none was).
 */
export interface AuditVerification {
  ok: boolean
  checked: number
  firstSeq?: number
  lastSeq?: number
  broken?: { seq: number; id: string; reason: 'hash' | 'link' | 'gap' | 'tail' }
}

/** How many matching events one value of a summary dimension has. */
export interface AuditCount {
  key: string
  count: number
}

/**
 * Aggregate of the events matching a filter. `days` are UTC calendar days (`YYYY-MM-DD`) that
 * have events, oldest first. `actions` (full action names), `actors` (actor ids, `name` from the
 * actor's newest matching event) and `repos` (events without `target.repo` are left out) are
 * sorted by count, most first, then by key.
 */
export interface AuditSummary {
  total: number
  days: AuditCount[]
  actions: AuditCount[]
  actors: (AuditCount & { name: string })[]
  repos: AuditCount[]
}

/**
 * The append-only audit log. Appends are serialized so the chain has no forks. Nothing edits
 * events; `sweep` only drops the oldest ones.
 */
export interface AuditStore {
  append(event: AuditEventInput): Promise<AuditEvent>
  get(id: string): Promise<AuditEvent | undefined>
  /** Newest first (by `seq`). */
  list(query?: AuditQuery): Promise<AuditPage>
  count(filter?: AuditFilter): Promise<number>
  /** Counts of the matching events by day, action, actor and repository (see `AuditSummary`). */
  summary(filter?: AuditFilter): Promise<AuditSummary>
  /** Every distinct `target.repo` among the kept events, sorted. */
  repos(): Promise<string[]>
  /** Every matching event, oldest first, read in batches. */
  export(filter?: AuditFilter): AsyncIterable<AuditEvent>
  /**
   * Retention: removes the oldest events up to (not including) the first one at or after
   * `before`, so the kept events stay one unbroken chain. Returns how many it removed.
   */
  sweep(before: Timestamp): Promise<number>
  /** Recomputes hashes and links in the range; the oldest kept event anchors the chain. */
  verifyChain(range?: AuditChainRange): Promise<AuditVerification>
}

/** Package ecosystem of a third-party library, in OSV spelling. */
export type LibraryEcosystem = 'npm' | 'Go'

/** A third-party library. Go majors (`/v2`, `/v3`) are one library named by the module path without the suffix. */
export interface LibraryRef {
  ecosystem: LibraryEcosystem
  name: string
}

/**
 * Why a version is indexed: `used` by some repository, the newest `patch` of a used minor, the
 * newest `minor` of a used major, the newest release of a `major` above the highest used one,
 * the `first` release of such a major, or the newest stable release (`latest`).
 */
export type LibraryVersionRole = 'used' | 'patch' | 'minor' | 'major' | 'first' | 'latest'

/** A place documents of a library come from. */
export type LibrarySourceKind =
  | 'registry'
  | 'archive'
  | 'api'
  | 'repository'
  | 'releases'
  | 'source'
  | 'issues'
  | 'site'
  | 'size'

/** Outcome of the last fetch of one source. `missing`: the source does not exist for it. */
export interface LibrarySourceStatus {
  status: 'ok' | 'missing' | 'failed' | 'skipped'
  at: Timestamp
  message?: string
}

/** Where a library's code lives, from registry metadata. */
export interface LibraryRepository {
  /** `github.com`, `gitlab.com`, ... */
  host: string
  /** `owner/name` on that host. */
  path: string
  /** Folder of the package inside a monorepo repository, without leading or trailing slashes. */
  directory?: string
  url: string
}

/** One indexed library. */
export interface LibraryRecord extends LibraryRef {
  description?: string
  homepage?: string
  repository?: LibraryRepository
  /** Newest stable release the registry knows. */
  latest?: string
  /** Library-wide sources: `registry`, `issues`, `site`. */
  sources: Partial<Record<LibrarySourceKind, LibrarySourceStatus>>
  /** Opaque incremental position of the issue index. */
  issuesCursor?: string
  updatedAt: Timestamp
}

/** What one published npm package version weighs; nothing of it is built or run. */
export interface LibraryPackageSize {
  /** Gzip bytes of the JS and CSS the main entrypoint (`.`) loads; absent without one. */
  main?: number
  /** Gzip bytes of every JS and CSS file the package ships. */
  gzip: number
  /** Entrypoints measured. */
  entrypoints: number
  /** Entrypoints declared, when there were more than were measured. */
  entrypointsFound?: number
  /** Bytes of every file in the archive. */
  unpacked: number
  /** Files in the archive. */
  files: number
  /** Runtime dependencies the manifest declares. */
  dependencies: number
}

/** One indexed version of a library. */
export interface LibraryVersionRecord extends LibraryRef {
  version: string
  publishedAt?: Timestamp
  /** Registry deprecation message. */
  deprecated?: string
  /** Empty once the version left the matrix; see `leftAt`. */
  roles: LibraryVersionRole[]
  /** Repositories resolving to this version, as `forge:path`. */
  usedBy: string[]
  /** Tag of the version in `LibraryRecord.repository`, when one was found. */
  tag?: string
  /** Commit of the version (npm `gitHead`, or the tag's commit). */
  commit?: string
  /** Artifact id of the version's API as JSON `ApiPackage[]` of `@holtkeeper/api-surface`. */
  api?: string
  /** Artifact id of a ZIP of the version's source, made on demand. */
  sourceArchive?: string
  /** What the published npm package weighs, measured from its archive by the `size` source. */
  size?: LibraryPackageSize
  /** Per-version sources: `archive`, `api`, `repository`, `releases`, `source`, `size`. */
  sources: Partial<Record<LibrarySourceKind, LibrarySourceStatus>>
  /** When the version last left the matrix; cleared when it returns. */
  leftAt?: Timestamp
  updatedAt: Timestamp
}

/** A section of a library document. Identical sections of several versions are one chunk. */
export interface LibraryChunk extends LibraryRef {
  /** Stable for the same library, source, path, headings and text. */
  id: string
  /** Versions that ship this chunk, highest first. */
  versions: string[]
  source: 'archive' | 'repository' | 'releases' | 'site'
  /** File path inside the package or repository, or the URL path of a page. */
  path: string
  /** Heading path from the document title down to the section. */
  headings: string[]
  /** GitHub-style slug of the last heading. */
  anchor?: string
  /** Markdown of the section. */
  text: string
  url?: string
}

/** A chunk with its relevance; higher is better, comparable within one result only. */
export interface LibraryChunkHit {
  chunk: LibraryChunk
  score: number
}

export interface LibraryChunkFilter {
  ecosystem?: LibraryEcosystem
  name?: string
  /** Only chunks shipped by this version. */
  version?: string
  source?: LibraryChunk['source']
  /** Exact path. */
  path?: string
}

/** LLM summary of an issue thread. */
export interface LibraryIssueDigest {
  problem: string
  /** Error messages and symptoms as reported. */
  symptoms: string[]
  affected?: string
  fixedIn?: string
  workaround?: string
  at: Timestamp
}

/** An issue or discussion of a library's repository. */
export interface LibraryIssue extends LibraryRef {
  /** `<host>/<owner>/<repo>#<number>`. */
  id: string
  number: number
  kind: 'issue' | 'discussion'
  title: string
  state: 'open' | 'closed'
  labels: string[]
  url: string
  /** First message, trimmed. */
  body: string
  /** Accepted answer or the most useful maintainer reply, trimmed. */
  answer?: string
  /** Pull requests that closed or reference it. */
  pulls: number[]
  /** Release that shipped the fix, when known. */
  fixedIn?: string
  reactions: number
  comments: number
  createdAt: Timestamp
  updatedAt: Timestamp
  closedAt?: Timestamp
  digest?: LibraryIssueDigest
}

export interface LibraryIssueHit {
  issue: LibraryIssue
  score: number
}

/** How much the index holds of one library. */
export interface LibraryStats {
  /** Version records, the ones in their grace period included. */
  versions: number
  chunks: number
  issues: number
}

/**
 * Third-party library documentation: libraries, their indexed versions, document chunks and
 * issues. Search treats any text as plain words; quoted phrases match as phrases.
 */
export interface LibraryStore {
  putLibrary(record: LibraryRecord): Promise<void>
  getLibrary(ref: LibraryRef): Promise<LibraryRecord | undefined>
  /** By ecosystem, then name. `query` keeps names containing it, case-insensitively. */
  listLibraries(filter?: { ecosystem?: LibraryEcosystem; query?: string }): Promise<LibraryRecord[]>
  /** Removes the library with its versions, chunks and issues. */
  removeLibrary(ref: LibraryRef): Promise<void>

  /** Creates or replaces by `(ecosystem, name, version)`. */
  putVersion(record: LibraryVersionRecord): Promise<void>
  getVersion(ref: LibraryRef, version: string): Promise<LibraryVersionRecord | undefined>
  /** Every version of the library, highest semantic version first. */
  listVersions(ref: LibraryRef): Promise<LibraryVersionRecord[]>
  /** Removes the version and drops it from its chunks; chunks left without versions go. */
  removeVersion(ref: LibraryRef, version: string): Promise<void>

  /**
   * Makes `chunks` (their `versions` ignored) exactly the chunks `version` ships from `source`:
   * the version is added to each, chunks stored before are reused by id, and the version is
   * dropped from its other chunks of that source. Chunks left without versions go.
   */
  replaceChunks(
    ref: LibraryRef,
    version: string,
    source: LibraryChunk['source'],
    chunks: Omit<LibraryChunk, 'versions'>[],
  ): Promise<void>
  /** Matching chunks in path order, then document order. `limit` defaults to 200. */
  listChunks(filter: LibraryChunkFilter, limit?: number): Promise<LibraryChunk[]>
  /** Blank text returns nothing; heading matches weigh more than text. `limit` defaults to 20. */
  searchChunks(
    text: string,
    filter?: LibraryChunkFilter,
    limit?: number,
  ): Promise<LibraryChunkHit[]>

  /** Creates or replaces by id. */
  putIssues(issues: LibraryIssue[]): Promise<void>
  getIssue(id: string): Promise<LibraryIssue | undefined>
  /** Title, digest and body matches, in that weight order. `limit` defaults to 20. */
  searchIssues(
    text: string,
    filter?: { ecosystem?: LibraryEcosystem; name?: string; state?: LibraryIssue['state'] },
    limit?: number,
  ): Promise<LibraryIssueHit[]>

  /**
   * Counts of every stored library (zeros included), keyed by `<ecosystem>:<name>`, in one
   * query; only libraries of `ecosystem` when given.
   */
  libraryStats(filter?: { ecosystem?: LibraryEcosystem }): Promise<Map<string, LibraryStats>>
}

/** Database engine behind a `DatabaseInspector`. */
export type DatabaseEngine = 'postgres' | 'sqlite'

/** Client connections to the database, by state. */
export interface DatabaseConnections {
  active: number
  idle: number
  idleInTransaction: number
  /** Connections waiting for a lock. */
  waiting: number
  total: number
  max: number
}

/** One streaming replica as the primary sees it. */
export interface DatabaseReplica {
  name: string
  state: string
  /** `async`, `sync`, `quorum` or `potential`. */
  sync: string
  /** WAL bytes the replica has not replayed yet; missing without the right to see it. */
  lagBytes?: number
  replayLagSeconds?: number
}

/** The database as a whole. Fields an engine cannot report are left out. */
export interface DatabaseOverview {
  engine: DatabaseEngine
  version: string
  /** Size of the whole database (all schemas for Postgres, the main file for SQLite). */
  bytes: number
  /** Allocated but unused space a vacuum would return (SQLite freelist). */
  freeBytes?: number
  startedAt?: Timestamp
  /** Share of block reads served from the buffer cache since `statsResetAt`, 0..1. */
  cacheHitRatio?: number
  commits?: number
  rollbacks?: number
  deadlocks?: number
  statsResetAt?: Timestamp
  connections?: DatabaseConnections
  /** Whether this connection reached a read-only standby. */
  standby?: boolean
  /** Streaming replicas; missing when the engine has none or they cannot be listed. */
  replicas?: DatabaseReplica[]
}

/** One table of the store's schema. Counters missing when the engine keeps no statistics. */
export interface DatabaseTable {
  name: string
  /** Row count; an estimate on Postgres. */
  rows: number
  /** Heap (main fork) bytes. */
  dataBytes: number
  indexBytes: number
  /** Out-of-line storage of large values (Postgres TOAST). */
  toastBytes: number
  totalBytes: number
  deadRows?: number
  lastVacuumAt?: Timestamp
  lastAnalyzeAt?: Timestamp
  seqScans?: number
  indexScans?: number
}

/** One index of the store's schema. */
export interface DatabaseIndex {
  name: string
  table: string
  bytes: number
  /** Scans since statistics were reset; missing when the engine keeps none. */
  scans?: number
  /** The `CREATE INDEX` statement. */
  definition: string
  unique: boolean
  primary: boolean
}

/** Execution statistics of one normalized statement. */
export interface DatabaseQueryStat {
  id: string
  /** Normalized text: literals replaced by `$1`, `$2`, … */
  query: string
  calls: number
  totalMs: number
  meanMs: number
  maxMs: number
  rows: number
  /** Share of shared blocks found in the cache, 0..1. */
  cacheHitRatio?: number
}

/** Order of `DatabaseInspector.queries`: total time, mean time or call count, highest first. */
export type DatabaseQuerySort = 'total' | 'mean' | 'calls'

/** Statement statistics, or why the engine has none. */
export type DatabaseQueries =
  | {
      available: true
      queries: DatabaseQueryStat[]
      resetAt?: Timestamp
      /** Whether `resetQueries` is allowed for the store's user. */
      resettable: boolean
    }
  | { available: false; reason: string }

/** One client connection other than the inspector's own. */
export interface DatabaseSession {
  pid: number
  user?: string
  application?: string
  client?: string
  /** `active`, `idle`, `idle in transaction`, … */
  state: string
  /** The running or last statement, cut to 1000 characters. */
  query?: string
  connectedAt?: Timestamp
  transactionStartedAt?: Timestamp
  queryStartedAt?: Timestamp
  /** `Lock:transactionid` and the like while waiting. */
  waitingFor?: string
  /** Sessions holding the locks this one waits for. */
  blockedBy: number[]
}

/** One applied schema migration. */
export interface DatabaseMigration {
  version: number
  appliedAt: Timestamp
}

/**
 * Read-only introspection of the database a store lives in, for the admin UI. Every method is
 * safe to call at any time and touches only catalog and statistics views, never the store's rows.
 * Tables and indexes are those of the store's own schema.
 */
export interface DatabaseInspector {
  readonly engine: DatabaseEngine
  overview(): Promise<DatabaseOverview>
  /** Largest first. */
  tables(): Promise<DatabaseTable[]>
  /** Largest first. */
  indexes(): Promise<DatabaseIndex[]>
  /** The top `limit` (default 50) statements by `sort` (default `total`) of this database. */
  queries(options?: { sort?: DatabaseQuerySort; limit?: number }): Promise<DatabaseQueries>
  /** Clears statement statistics; missing when the engine has none. Throws without the right. */
  resetQueries?(): Promise<void>
  /** Client connections to this database, longest-running statement first. */
  sessions(): Promise<DatabaseSession[]>
  /** Applied schema migrations, oldest first. */
  migrations(): Promise<DatabaseMigration[]>
}

/** Who wrote a chat message: a person, Holtkeeper's agent, or Holtkeeper itself (command answers, notices). */
export type ChatAuthorType = 'human' | 'agent' | 'system'

/**
 * The running summary of a thread's older messages. It covers every message up to and including
 * `uptoMessageId`; prompts use it instead of those messages.
 */
export interface ChatThreadSummary {
  text: string
  uptoMessageId: string
  /** Estimated tokens of the messages the summary stands for. */
  tokens: number
}

/**
 * A chat thread. Scoped to a repository (`repo`, `forge:path`) it is visible to people who may
 * read that repository; unscoped it is visible to everyone with chat
 * access. `updatedAt` moves with every new message.
 */
export interface ChatThread {
  id: string
  title: string
  /**
   * Set while `title` is a placeholder waiting to be named from the first message; cleared once a
   * title is generated or a person sets one. Absent means the title is final.
   */
  titlePending?: boolean
  repo?: string
  createdBy: string
  createdAt: Timestamp
  updatedAt: Timestamp
  archived: boolean
  /** The agent answers every human message, not only those that mention it. */
  autoReply: boolean
  /** Principal ids of people who wrote or were mentioned, in order of first appearance. */
  participants: string[]
  /**
   * Repositories (`forge:path`) people attached to the thread as context, in the order given and
   * without duplicates; empty when none.
   */
  contextRepos: string[]
  /**
   * The name and email each poster last wrote under, by principal id, so prompts can scrub them
   * also for people without a `users` account (header sign-in).
   */
  people?: ChatPerson[]
  summary?: ChatThreadSummary
  /** Set while the agent writes a reply. */
  replyingSince?: Timestamp
  /** Who holds the reply claim (see `ChatThreadPatch.claimReply`); set with `replyingSince`. */
  replyingBy?: string
}

/** How a poster of a chat thread signed in: never shown to the model. */
export interface ChatPerson {
  id: string
  name?: string
  email?: string
}

/** What `ChatStore.createThread` takes. */
export type ChatThreadInput = Omit<
  ChatThread,
  'updatedAt' | 'archived' | 'participants' | 'contextRepos'
> &
  Partial<Pick<ChatThread, 'participants' | 'contextRepos'>>

/** Which threads `ChatStore.listThreads` returns. */
export interface ChatThreadFilter {
  /** `false` (default) unarchived threads, `true` only archived ones, `'all'` both. */
  archived?: boolean | 'all'
  /**
   * Only threads whose title contains this text, ignoring case and surrounding blanks; blank text
   * filters nothing.
   */
  q?: string
}

/** Fields of a thread `ChatStore.updateThread` may change; `null` clears an optional one. */
export interface ChatThreadPatch {
  /** A title a person set; it clears `titlePending`. */
  title?: string
  /**
   * A title named from the first message: applied, clearing `titlePending`, only while the stored
   * thread still has `titlePending`; otherwise ignored, so a person's title is never replaced.
   */
  generatedTitle?: string
  archived?: boolean
  autoReply?: boolean
  participants?: string[]
  /** Replaces `contextRepos`; duplicates are dropped, first occurrence kept. */
  contextRepos?: string[]
  /** Appends the ids not yet among `participants`, in order, to the thread as stored. */
  addParticipants?: string[]
  /** Replaces the entries of `people` with these ids, or adds them, as stored. */
  rememberPeople?: ChatPerson[]
  summary?: ChatThreadSummary | null
  /**
   * Takes the reply claim (`replyingSince = at`, `replyingBy = by`) when nobody holds it or the
   * held claim started before `staleBefore`; otherwise the claim stays as it is.
   */
  claimReply?: { by: string; at: Timestamp; staleBefore: Timestamp }
  /** Drops the reply claim when `by` still holds it. */
  releaseReply?: string
}

/** One tool the agent used for a reply and how often. */
export interface ChatToolUse {
  tool: string
  calls: number
}

/**
 * Something a chat message refers to, stored with the message so views never parse bodies:
 * a repository, a job, an agent task, a knowledge note or a merge request. `repo` (`forge:path`)
 * is set whenever the thing belongs to a repository, so readers can hide what they may not see.
 */
export type ChatMessageRef =
  | { kind: 'repo'; repo: string }
  | { kind: 'job'; id: string; repo?: string }
  | { kind: 'note'; id: string }
  | { kind: 'mr'; repo: string; iid: number }

/**
 * One message of a thread. `seq` is assigned by the store, grows with every message of the
 * store and orders messages; cursors are `seq` values.
 */
export interface ChatMessage {
  id: string
  threadId: string
  seq: number
  authorType: ChatAuthorType
  /** Principal id of a human author; absent for the agent and system. */
  authorId?: string
  /** Markdown. */
  body: string
  card?: Card
  toolTrace?: ChatToolUse[]
  costUsd?: number
  transcriptRef?: string
  /** Lowercased names after `@` in the body, e.g. `holtkeeper`. */
  mentions: string[]
  /** What the message refers to, in the order the writer gave; empty when nothing. */
  refs: ChatMessageRef[]
  createdAt: Timestamp
  /** When the card, body or refs were last changed in place. */
  updatedAt?: Timestamp
}

/** What `ChatStore.addMessage` takes; `refs` default to none. */
export type ChatMessageInput = Omit<ChatMessage, 'seq' | 'updatedAt' | 'refs'> &
  Partial<Pick<ChatMessage, 'refs'>>

/** One human author of a thread and how many messages they wrote. */
export interface ChatContextParticipant {
  /** Principal id. */
  id: string
  messages: number
}

/** Totals over every message of one thread, for its context column. */
export interface ChatThreadContext {
  messageCount: number
  /** Sum of the messages' `costUsd`; 0 when none has one. */
  costUsd: number
  /**
   * The thread's `contextRepos` in their order, then the repositories of message `refs` not among
   * them, in order of first mention; no duplicates.
   */
  repos: string[]
  /** Calls per tool summed over every `toolTrace`, most calls first, then by tool name. */
  tools: ChatToolUse[]
  /** Human authors in order of their first message. */
  participants: ChatContextParticipant[]
}

/** Which messages `ChatStore.listMessages` returns. */
export interface ChatMessageQuery {
  /** Only messages with a greater `seq`; the oldest of them first. */
  after?: number
  /** Only messages with a smaller `seq`; the newest of them, still returned oldest first. */
  before?: number
  /** Also messages changed in place at or after this time, whatever their `seq`. */
  changedSince?: Timestamp
  /** Default 50, at most 500. */
  limit?: number
}

/** How far one person has read one thread. */
export interface ChatThreadRead {
  threadId: string
  userId: string
  lastReadMessageId: string
  lastReadSeq: number
}

/** Chat threads, their messages and how far each person has read them. */
export interface ChatStore {
  createThread(thread: ChatThreadInput): Promise<ChatThread>
  getThread(id: string): Promise<ChatThread | undefined>
  /** Threads that pass `filter` (see `ChatThreadFilter`), most recently updated first. */
  listThreads(filter?: ChatThreadFilter): Promise<ChatThread[]>
  /** Applies `patch`; `undefined` when the thread does not exist. */
  updateThread(id: string, patch: ChatThreadPatch): Promise<ChatThread | undefined>
  /** Stores a message with the next `seq` and moves the thread's `updatedAt` to its `createdAt`. */
  addMessage(message: ChatMessageInput): Promise<ChatMessage>
  getMessage(id: string): Promise<ChatMessage | undefined>
  /**
   * Replaces the card, body or refs of a message and stamps `updatedAt`; `undefined` when it is
   * gone.
   */
  updateMessage(
    id: string,
    patch: { card?: Card; body?: string; refs?: ChatMessageRef[]; updatedAt: Timestamp },
  ): Promise<ChatMessage | undefined>
  /** Messages of a thread, oldest first (see `ChatMessageQuery`). */
  listMessages(threadId: string, query?: ChatMessageQuery): Promise<ChatMessage[]>
  /** Moves the person's read marker to `messageId`; never backwards. No-op for unknown messages. */
  markRead(threadId: string, userId: string, messageId: string): Promise<void>
  /** The person's read markers. */
  reads(userId: string): Promise<ChatThreadRead[]>
  /**
   * Messages after the person's read marker that others wrote, per thread of `threadIds` with any;
   * a thread without a marker counts all of them.
   */
  unreadCounts(userId: string, threadIds: readonly string[]): Promise<Record<string, number>>
  /** Messages per thread of `threadIds` with any, counted without reading them. */
  messageCounts(threadIds: readonly string[]): Promise<Record<string, number>>
  /** Totals over the thread's messages (see `ChatThreadContext`); `undefined` for unknown threads. */
  context(threadId: string): Promise<ChatThreadContext | undefined>
  /** Mutes or unmutes the thread for one person; muting twice or unmuting an unmuted thread is a no-op. */
  setMuted(threadId: string, userId: string, muted: boolean): Promise<void>
  /** Ids of the threads the person muted, sorted. */
  mutedThreads(userId: string): Promise<string[]>
  /** Drops the person's read markers and mutes; threads and messages they wrote stay. */
  forgetUser(userId: string): Promise<void>
}

/** Everything Holtkeeper persists. Implementations: in-memory, SQLite, Postgres. */
export interface Store {
  analyses: AnalysisStore
  credentials: CredentialStore
  settings: SettingStore
  users: UserStore
  jobs: JobStore
  /** Virtual REVIEW.md files, linked review files and REVIEW.md proposals. */
  reviewRules: ReviewRulesStore
  /** Reply claims and reaction counts of review comments. */
  reviewSignals: ReviewSignalStore
  /** Off notes, per-merge-request opt-outs and review requests of merge requests. */
  reviewGates: ReviewGateStore
  /** Virtual APPROVALS.md files and auto-approve decisions. */
  approvals: ApprovalStore
  aiUsage: AiUsageStore
  chat: ChatStore
  /** Panel-managed configuration; servers without it have no forges or triggers. */
  config?: ConfigStore
  /** Small expiring state; servers without it keep such state in memory. */
  kv?: KvStore
  /** Tamper-evident audit log of who did what; Settings › Audit log reads it. */
  audit: AuditStore
  /** Third-party library docs; servers without it index no libraries. */
  libraries?: LibraryStore
  /** Slack messages that link merge requests; servers without it show no review status in Slack. */
  slackMessages?: SlackMessageStore
  /** Per-person repository activity from forge feeds; servers without it offer no activity filters. */
  activity?: ActivityStore
  /** Introspection of the underlying database; stores without one (memory) leave it out. */
  database?: DatabaseInspector
  close(): Promise<void>
}

/** One person's contributions to one repository on one UTC day (see `ActivityStore`). */
export interface RepoActivityDay {
  forge: string
  path: string
  /** Forge user id (numeric on GitLab) and the last username seen for it. */
  userId: string
  username: string
  /** UTC day, `YYYY-MM-DD`. */
  day: string
  commits: number
  mergeRequests: number
  reviews: number
  comments: number
  /** Time of the latest event that day. */
  lastAt: Timestamp
}

/** Per-person, per-repository daily activity read from forge activity feeds. */
export interface ActivityStore {
  /**
   * Replaces every row of `repo` on `fromDay` and later with `rows` (all of `repo`, day ≥
   * `fromDay`), atomically.
   */
  replaceFrom(repo: RepoRef, fromDay: string, rows: readonly RepoActivityDay[]): Promise<void>
  /** Rows of the given forge users on `sinceDay` and later, in any repository. */
  forUsers(
    users: readonly { forge: string; userId: string }[],
    sinceDay: string,
  ): Promise<RepoActivityDay[]>
  /** Deletes rows before `beforeDay`; returns how many. */
  prune(beforeDay: string): Promise<number>
}
