import { ToolError } from '@holtkeeper/agent-tools'
import { weekRange } from '@holtkeeper/ai-usage'
import type { AuthProvider } from '@holtkeeper/auth'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { Discussion, GitForge, MergeRequest, RepoRef } from '@holtkeeper/forge'
import {
  type ReviewData,
  type ReviewFinding,
  commentFinding,
  isOurNote,
  reviewDataSchema,
  reviewRef,
  userReplyAuthorOf,
  userReplyMarker,
} from '@holtkeeper/review'
import type { Job, JobProgress, JobStatus, Store } from '@holtkeeper/store'

import { inFleet } from './access-sync.ts'
import { plainRepoLabel, repoLabel } from './api-surface/repo-arg.ts'
import { reviewTargetOf } from './mr-status.ts'
import type { RequestOutcome } from './review-gate.ts'
import { isReviewAnalyzer, levelText, reviewAnalyzerOf, reviewModeFor } from './review-mode.ts'
import type { ReviewToolsAccess } from './tools/reviews.ts'

/** Review records of a repository `mergeRequestReviewStatus` reads, newest first. */
const RECORD_SCAN = 100

/** Further pages of `RECORD_SCAN` records it looks through for a merge request's newest run. */
const OLDER_PAGES = 20

/** Review runs of one merge request it returns at most, newest first. */
const RUNS = 5

/** Jobs of a repository it reads to find the merge request's review jobs, newest first. */
const JOB_SCAN = 200

/** One stored review run of a merge request. */
interface ReviewRun {
  createdAt: string
  data: ReviewData
}

/** A review job of the merge request that is waiting or running. */
interface ActiveReviewJob {
  id: string
  status: 'queued' | 'running'
  createdAt: string
  startedAt?: string
  /** The head commit it reviews. */
  ref?: string
  progress?: JobProgress
}

/** The newest review job that ended without a stored review, newer than the newest run. */
interface FailedReviewJob {
  id: string
  status: Extract<JobStatus, 'failed' | 'blocked' | 'canceled'>
  at: string
  /** The commit the job was for, when it named one. */
  ref?: string
  /** First line of the error. */
  error?: string
}

/** An unresolved inline thread a Holtkeeper review opened. */
interface OpenReviewThread {
  discussionId: string
  path?: string
  line?: number
  severity?: ReviewFinding['severity']
  category?: string
  title: string
  /** Replies after the finding, other than Holtkeeper's own. */
  replies: number
}

/** One message inside a Holtkeeper review discussion thread. */
interface ReviewThreadMessage {
  id: string
  author: string
  role: 'bot' | 'user'
  createdAt: string
  body: string
}

/** Full Holtkeeper review thread (open or resolved) with its conversation history. */
export interface ReviewDiscussionThread extends OpenReviewThread {
  findingId?: string
  body: string
  suggestion?: string
  resolved: boolean
  resolvable: boolean
  messages: ReviewThreadMessage[]
  lastSpeaker: 'bot' | 'user'
}

/** Everything `review_status` says about one merge request. */
export interface MergeRequestReviewStatus {
  repo: RepoRef
  mergeRequest: MergeRequest & { headSha?: string }
  /**
   * Whether new commits queue a review by themselves, and why not when they do not; `level` when
   * automatic review is off for this merge request (repository, author preference or its own),
   * and `offer: false` when the repository offers nothing on its own.
   */
  automatic: {
    enabled: boolean
    reason?: string
    level?: 'repository' | 'personal' | 'merge-request'
    offer?: boolean
  }
  active?: ActiveReviewJob
  failed?: FailedReviewJob
  /** Runs that reviewed the merge request (or skipped it), newest first; thread replies left out. */
  runs: ReviewRun[]
  /**
   * The newest head a review run covered, runs that found nothing new since an earlier head
   * included; absent when no run of the merge request is known.
   */
  reviewedHead?: string
  /** Whether the run that covered `reviewedHead` found nothing new since an earlier head. */
  nothingNewSince?: boolean
  /**
   * Whether the stored runs were read far enough: `false` when the repository has more review
   * records than were scanned (`RECORD_SCAN` times `OLDER_PAGES` more) and none of this merge
   * request was among them, so an older run of it may exist.
   */
  runsComplete: boolean
  /** Unresolved Holtkeeper threads; absent when the forge cannot list discussions. */
  openThreads?: OpenReviewThread[]
  /** Every Holtkeeper finding thread (open and resolved) with full reply messages. */
  threads?: ReviewDiscussionThread[]
  /** Queued or running job answering thread replies on this merge request, if any. */
  replyJob?: ActiveReviewJob
  /** Whether the caller has permission to reply to or resolve threads on this repository. */
  canAct?: boolean
}

/** What `mergeRequestReviewStatus` reads. */
interface ReviewStatusDeps {
  store: Pick<Store, 'analyses' | 'jobs' | 'settings' | 'reviewGates' | 'users'> &
    Partial<Pick<Store, 'kv'>>
  config: HoltkeeperConfig
  /** Matches merge request authors to Holtkeeper users for their review preference. */
  auth?: AuthProvider
  /** The forge client of the repository's forge. */
  forge: GitForge
}

/** What `reviewToolsAccess` needs to answer and to queue reviews. */
export interface ReviewToolsDeps {
  store: ReviewStatusDeps['store'] & Partial<Pick<Store, 'kv'>>
  config: HoltkeeperConfig
  /** Told about a queued review job. */
  onQueued?: (job: Job) => void
  /**
   * Records a review request where automatic review is off (`requestReview` with `via: 'mcp'`);
   * without it nothing is queued there.
   */
  request?: (repo: RepoRef, mergeRequest: number) => Promise<RequestOutcome>
  /** Display name of the MCP caller when posting thread replies on their behalf. */
  actorName?: string
  /** Principal id of the MCP caller when queueing reply jobs. */
  actorId?: string
  /** Whether the caller may mutate discussions (reply / resolve); defaults to `canRead`. */
  canAct?: (target: RepoRef) => boolean
  /** Optional forge authenticated directly as the caller (e.g. GitLab OAuth write token). */
  personalForge?: (repo: RepoRef) => Promise<GitForge | undefined>
  /** Called when a personal forge answers 401 so the token can be marked expired. */
  onPersonalUnauthorized?: () => Promise<void>
  auth?: AuthProvider
  now?: () => Date
}

/**
 * How long a request waits for the automatic review of new commits before it queues one itself,
 * so a webhook that is seconds away and the request do not both start a review.
 */
const AUTOMATIC_REVIEW_GRACE_MS = 60_000

const firstLine = (text: string) =>
  text
    .split('\n')
    .find((line) => line.trim())
    ?.trim() ?? text

// A run that found nothing new since an earlier head says nothing about the merge request.
const nothingNew = (data: ReviewData) =>
  data.mode === 'skipped' && !data.skipped.some((file) => file.reason === 'too-large')

/**
 * The merge request a source branch or number names: an open one for a branch when there is one,
 * else the newest of any state; `undefined` when none.
 */
async function findMergeRequest(
  forge: GitForge,
  repo: RepoRef,
  query: { mergeRequest?: number; branch?: string },
): Promise<(MergeRequest & { headSha?: string }) | undefined> {
  if (query.mergeRequest !== undefined) {
    if (forge.getMergeRequest) return forge.getMergeRequest(repo.path, query.mergeRequest)
    return undefined
  }
  if (!query.branch) return undefined
  const open = await forge.findMergeRequest(repo.path, {
    sourceBranch: query.branch,
    state: 'open',
  })
  const found = open ?? (await forge.findMergeRequest(repo.path, { sourceBranch: query.branch }))
  if (!found || !forge.getMergeRequest) return found
  return forge.getMergeRequest(repo.path, found.id)
}

/** Whether a new commit on `mr` queues the built-in automatic review, and why not. */
async function automaticReview(
  deps: Pick<ReviewStatusDeps, 'store' | 'config' | 'auth'>,
  repo: RepoRef,
  mr: Pick<MergeRequest, 'id' | 'draft' | 'authorId'>,
): Promise<MergeRequestReviewStatus['automatic']> {
  if (!inFleet(deps.config, repo.forge, repo.path))
    return { enabled: false, reason: 'Holtkeeper does not track this repository' }
  const mode = await reviewModeFor(deps, repo, { id: mr.id, authorId: mr.authorId })
  if (mode.mode === 'off')
    return {
      enabled: false,
      level: mode.level,
      offer: mode.offer,
      reason: `automatic review is off (${mode.offer ? levelText(mode.level) : 'reviews only when someone asks'})${mode.reason ? `: ${mode.reason}` : ''}`,
    }
  if (mr.draft)
    return { enabled: false, reason: 'draft merge requests are not reviewed automatically' }
  return { enabled: true }
}

const cleanNoteBody = (body: string): string =>
  body
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/^\*\*[^*]+\*\*\s*\*\(via Holtkeeper MCP\)\*:\s*/u, '')
    .trim()

/** Holtkeeper finding threads (open and resolved) with their conversation messages. */
function collectThreads(
  discussions: readonly Discussion[],
  findings: ReadonlyMap<string, ReviewFinding>,
  botUsername: string | undefined,
): ReviewDiscussionThread[] {
  const result: ReviewDiscussionThread[] = []
  for (const discussion of discussions) {
    if (!discussion.resolvable) continue
    const notes = discussion.notes.filter((note) => !note.system)
    const [first, ...rest] = notes
    const marked = first && commentFinding(first.body)
    if (!first || !marked) continue
    const finding = findings.get(marked.findingId)
    const title =
      finding?.title ??
      /— \*\*(.+?)\*\*/u.exec(first.body)?.[1] ??
      firstLine(cleanNoteBody(first.body)).replaceAll('*', '')
    const path = finding?.path ?? discussion.position?.path
    const line = finding?.line ?? discussion.position?.line
    const body = finding?.body ?? cleanNoteBody(first.body)

    const messages: ReviewThreadMessage[] = rest
      .filter((note) => !commentFinding(note.body))
      .map((note): ReviewThreadMessage => {
        const proxyAuthor = userReplyAuthorOf(note.body)
        const ours =
          isOurNote(note, botUsername) ||
          (proxyAuthor === undefined && note.author === first.author)
        const isBot = proxyAuthor === undefined && ours
        return {
          id: String(note.id),
          author: isBot ? 'Holtkeeper' : (proxyAuthor ?? note.author),
          role: isBot ? 'bot' : 'user',
          createdAt: note.createdAt,
          body: cleanNoteBody(note.body),
        }
      })
      .filter((msg) => msg.body.length > 0)

    const humanReplies = messages.filter((msg) => msg.role === 'user').length
    const lastSpeaker = messages.at(-1)?.role ?? 'bot'

    result.push({
      discussionId: discussion.id,
      ...(marked.findingId ? { findingId: marked.findingId } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(line !== undefined ? { line } : {}),
      severity: finding?.severity ?? marked.severity,
      category: marked.category,
      title,
      body,
      ...(finding?.suggestion?.replacement ? { suggestion: finding.suggestion.replacement } : {}),
      resolved: discussion.resolved,
      resolvable: discussion.resolvable,
      replies: humanReplies,
      messages,
      lastSpeaker,
    })
  }
  return result
}

/**
 * The review state of one merge request, from stored review runs and jobs plus the forge's open
 * threads: the newest runs (thread replies and runs that found nothing new left out), a waiting
 * or running review job, the newest review job that failed since the last run, whether reviews
 * are off or run by themselves on new commits, and the unresolved threads Holtkeeper opened.
 * The caller checks that the asker may read the repository's analyses.
 */
async function mergeRequestReviewStatus(
  deps: ReviewStatusDeps,
  repo: RepoRef,
  mergeRequest: MergeRequest & { headSha?: string },
): Promise<MergeRequestReviewStatus> {
  const { store, config, forge } = deps
  const ref = reviewRef(mergeRequest.id)
  const [records, jobs, automatic, discussions] = await Promise.all([
    store.analyses.list({ repo, kind: 'review', limit: RECORD_SCAN }),
    store.jobs.list({ repo, limit: JOB_SCAN }),
    automaticReview(deps, repo, mergeRequest),
    forge.listDiscussions?.(repo.path, mergeRequest.id).catch(() => undefined),
  ])

  const runs: ReviewRun[] = []
  const findings = new Map<string, ReviewFinding>()
  let reviewedHead: string | undefined
  let nothingNewSince = false
  let seen = false
  for (const record of records) {
    if (record.ref !== ref) continue
    seen = true
    const parsed = reviewDataSchema.safeParse(record.data)
    if (!parsed.success) continue
    if (parsed.data.mode !== 'reply' && reviewedHead === undefined) {
      reviewedHead = parsed.data.head
      nothingNewSince = nothingNew(parsed.data)
    }
    for (const finding of parsed.data.comments)
      if (!findings.has(finding.id)) findings.set(finding.id, finding)
    if (parsed.data.mode === 'reply' || nothingNew(parsed.data)) continue
    if (runs.length < RUNS) runs.push({ createdAt: record.createdAt, data: parsed.data })
  }

  const reviews: Job[] = jobs.filter(
    (job) => reviewTargetOf(config, job)?.mergeRequest === mergeRequest.id,
  )
  const replyRunning = jobs.find(
    (job) =>
      isReviewAnalyzer(config, job.analyzer) &&
      job.options['replies'] === true &&
      Number(job.options['mergeRequest']) === mergeRequest.id &&
      (job.status === 'queued' || job.status === 'running'),
  )
  const running = reviews.find((job) => job.status === 'queued' || job.status === 'running')
  const succeeded = reviews.find((job) => job.status === 'succeeded' && job.ref)
  reviewedHead ??= succeeded?.ref

  // A busy repository pushes a merge request's runs out of the first window: look further back
  // for its newest run before calling it unreviewed.
  let complete = seen || succeeded !== undefined || records.length < RECORD_SCAN
  let before = records.at(-1)?.createdAt
  for (let page = 0; !complete && before !== undefined && page < OLDER_PAGES; page++) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read until the merge request shows up
    const heads = await store.analyses.heads({ repo, kind: 'review', before, limit: RECORD_SCAN })
    for (const head of heads.filter((item) => item.ref === ref)) {
      // oxlint-disable-next-line no-await-in-loop -- stops at the first run found
      const parsed = reviewDataSchema.safeParse((await store.analyses.get(head.id))?.data)
      if (!parsed.success || parsed.data.mode === 'reply') continue
      reviewedHead = parsed.data.head
      nothingNewSince = nothingNew(parsed.data)
      complete = true
      break
    }
    complete ||= heads.length < RECORD_SCAN
    before = heads.at(-1)?.createdAt
  }
  const lastRun = runs[0]?.createdAt ?? ''
  const ended = reviews.find(
    (job) =>
      (job.status === 'failed' || job.status === 'blocked' || job.status === 'canceled') &&
      (job.finishedAt ?? job.createdAt) > lastRun,
  )

  const allThreads = discussions
    ? collectThreads(discussions, findings, config.jobs.botUsernames?.[repo.forge])
    : undefined

  return {
    repo,
    mergeRequest,
    automatic,
    ...(running && {
      active: {
        id: running.id,
        status: running.status === 'running' ? 'running' : 'queued',
        createdAt: running.createdAt,
        ...(running.startedAt && { startedAt: running.startedAt }),
        ...(running.ref && { ref: running.ref }),
        ...(running.progress && { progress: running.progress }),
      },
    }),
    ...(replyRunning && {
      replyJob: {
        id: replyRunning.id,
        status: replyRunning.status === 'running' ? 'running' : 'queued',
        createdAt: replyRunning.createdAt,
        ...(replyRunning.startedAt && { startedAt: replyRunning.startedAt }),
        ...(replyRunning.progress && { progress: replyRunning.progress }),
      },
    }),
    ...(ended && {
      failed: {
        id: ended.id,
        status:
          ended.status === 'blocked'
            ? 'blocked'
            : ended.status === 'failed'
              ? 'failed'
              : 'canceled',
        at: ended.finishedAt ?? ended.createdAt,
        ...(ended.ref && { ref: ended.ref }),
        ...(ended.error && { error: firstLine(ended.error) }),
      },
    }),
    runs,
    ...(reviewedHead && { reviewedHead }),
    ...(nothingNewSince && { nothingNewSince }),
    runsComplete: complete,
    ...(allThreads && {
      openThreads: allThreads
        .filter((thread) => !thread.resolved)
        .map((thread) => ({
          discussionId: thread.discussionId,
          ...(thread.path !== undefined && { path: thread.path }),
          ...(thread.line !== undefined && { line: thread.line }),
          ...(thread.severity !== undefined && { severity: thread.severity }),
          ...(thread.category !== undefined && { category: thread.category }),
          title: thread.title,
          replies: thread.replies,
        })),
      threads: allThreads,
    }),
  }
}

/** The HTTP status a forge client's error carries, when it has one. */
const statusOf = (error: unknown) => {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
  return typeof status === 'number' ? status : undefined
}

const DAY_SECONDS = 24 * 60 * 60

const parseRepo = (value: string): RepoRef | undefined => {
  const separator = value.indexOf(':')
  return separator > 0 && separator < value.length - 1
    ? { forge: value.slice(0, separator), path: value.slice(separator + 1) }
    : undefined
}

/**
 * `code_review` for one caller: repositories the caller may read analyses of (`canRead`) on a
 * configured forge, merge requests found through the forge, the state from
 * `mergeRequestReviewStatus`. `review` also makes sure a review of the head is coming: when the
 * merge request is open, no review job waits or runs and no run covers the head, it queues a plain review of the head (trigger `command`, the
 * same job a webhook queues, so the two never run twice). A run that found nothing new since an
 * earlier head covers the head too. While reviews start by themselves on new commits it first
 * waits `AUTOMATIC_REVIEW_GRACE_MS` from the first request for that head (remembered in
 * `store.kv`; without it the wait is skipped). A review of the head the AI budget stopped is not
 * queued again within that budget week, one that failed once more per head, a canceled one never; concurrent requests
 * queue one job (a claim in `store.kv`). When the stored runs could not be read to the end it
 * queues nothing rather than review a head twice. Anything it cannot do is a
 * `ToolError` the agent can act on.
 */
export function reviewToolsAccess(
  deps: ReviewToolsDeps,
  canRead: (target: RepoRef) => boolean,
): ReviewToolsAccess {
  const now = deps.now ?? (() => new Date())

  const nameOf = repoLabel(() => deps.config)

  const find = async (input: string, query: { mergeRequest?: number; branch?: string }) => {
    const repo = parseRepo(input)
    const forge = repo && deps.config.forges[repo.forge]?.create()
    if (!repo || !forge || !canRead(repo))
      throw new ToolError(
        `No repository ${plainRepoLabel(input)} you may read reviews of; pass its path, e.g. group/app.`,
      )
    const value = nameOf(input)
    const bot = deps.config.jobs?.botUsernames?.[repo.forge]
    const who = `Holtkeeper${bot ? ` (forge user ${bot})` : ''}`
    const mr = await findMergeRequest(forge, repo, query).catch((error: unknown) => {
      const status = statusOf(error)
      const reason = firstLine(error instanceof Error ? error.message : String(error))
      if (status === 404 && query.mergeRequest !== undefined) return undefined
      if (status === 401 || status === 403 || status === 404)
        throw new ToolError(
          `${who} could not read merge requests of ${value}: ${reason}. Ask a maintainer to give it access to the repository; it needs to read merge requests and comment on them.`,
        )
      throw new ToolError(
        `The forge did not answer for ${value}: ${reason}. Try again in a moment.`,
      )
    })
    if (!mr)
      throw new ToolError(
        query.branch === undefined
          ? `Holtkeeper sees no merge request !${query.mergeRequest} in ${value}. Check the number, and that ${who} has access to the repository.`
          : `Holtkeeper reviews merge requests, and there is none from branch ${query.branch} in ${value}. Push the branch, open a merge request and call code_review again.`,
      )
    return { repo, forge, mr }
  }

  const status: ReviewToolsAccess['status'] = async (value, query) => {
    const { repo, forge, mr } = await find(value, query)
    const current = await mergeRequestReviewStatus({ ...deps, forge }, repo, mr)
    return { ...current, canAct: (deps.canAct ?? canRead)(repo) }
  }

  return {
    status,
    async act(value, input) {
      const { repo, forge, mr } = await find(value, input)
      const mayAct = (deps.canAct ?? canRead)(repo)
      if (!mayAct) {
        throw new ToolError(
          `You have read-only access to ${nameOf(value)} and cannot reply to or resolve merge request threads.`,
        )
      }
      const discussionId = input.discussionId.trim()
      if (!discussionId) throw new ToolError('Pass discussionId of the review thread.')
      if (!forge.listDiscussions) {
        throw new ToolError(`Forge ${forge.kind} does not support merge request discussions.`)
      }
      const discussions = await forge.listDiscussions(repo.path, mr.id)
      const target = discussions.find((d) => d.id === discussionId)
      if (!target) {
        throw new ToolError(
          `Discussion ${discussionId} was not found on ${nameOf(value)}!${mr.id}.`,
        )
      }

      const actions: string[] = []
      let replyQueued = false
      let actingForge = await deps.personalForge?.(repo).catch(() => undefined)

      if (input.reply !== undefined && input.reply.trim().length > 0) {
        if (actingForge?.replyToDiscussion) {
          try {
            await actingForge.replyToDiscussion(repo.path, mr.id, discussionId, input.reply.trim())
            actions.push(`posted reply directly as you to thread \`${discussionId}\``)
          } catch (error) {
            if (statusOf(error) === 401) {
              await deps.onPersonalUnauthorized?.()
              actingForge = undefined
            } else {
              throw error
            }
          }
        }
        if (!actingForge?.replyToDiscussion) {
          if (!forge.replyToDiscussion) {
            throw new ToolError(`Forge ${forge.kind} cannot post replies to discussions.`)
          }
          const author = deps.actorName?.trim() || 'Developer'
          const formatted = `**${author}** *(via Holtkeeper MCP)*:\n\n${input.reply.trim()}\n\n${userReplyMarker(author)}`
          await forge.replyToDiscussion(repo.path, mr.id, discussionId, formatted)
          actions.push(`posted reply to thread \`${discussionId}\``)
        }

        if (input.resolve !== true && mr.state === 'open') {
          const analyzer = reviewAnalyzerOf(deps.config)
          const existingJobs = await deps.store.jobs.list({ repo, analyzer, limit: JOB_SCAN })
          const alreadyWaiting = existingJobs.some(
            (job) =>
              job.status === 'queued' &&
              job.options['replies'] === true &&
              Number(job.options['mergeRequest']) === mr.id,
          )
          if (!alreadyWaiting) {
            const createdAt = now().toISOString()
            const job = await deps.store.jobs.enqueue({
              analyzer,
              repo,
              options: { mergeRequest: mr.id, replies: true },
              trigger: 'command',
              createdAt,
              ...(deps.actorId ? { actor: deps.actorId } : {}),
            })
            deps.onQueued?.(job)
            replyQueued = true
          }
        }
      }

      if (input.resolve !== undefined) {
        if (!target.resolvable) {
          throw new ToolError(`Discussion ${discussionId} is not a resolvable thread.`)
        }
        let resolvedAsUser = false
        if (actingForge?.resolveDiscussion) {
          try {
            await actingForge.resolveDiscussion(repo.path, mr.id, discussionId, input.resolve)
            resolvedAsUser = true
          } catch (error) {
            if (statusOf(error) === 401) {
              await deps.onPersonalUnauthorized?.()
              actingForge = undefined
            } else {
              throw error
            }
          }
        }
        if (!resolvedAsUser) {
          if (!forge.resolveDiscussion) {
            throw new ToolError(`Forge ${forge.kind} cannot resolve or reopen discussions.`)
          }
          await forge.resolveDiscussion(repo.path, mr.id, discussionId, input.resolve)
        }
        actions.push(
          `${input.resolve ? 'resolved' : 'reopened'} thread \`${discussionId}\`${resolvedAsUser ? ' directly as you' : ''}`,
        )
      }

      const refreshed = await mergeRequestReviewStatus({ ...deps, forge }, repo, mr)
      return {
        status: { ...refreshed, canAct: mayAct },
        actionSummary: actions.length ? `Updated thread: ${actions.join(' and ')}.` : 'No changes.',
        ...(replyQueued ? { replyQueued: true } : {}),
      }
    },
    async review(value, query) {
      const { repo, forge, mr } = await find(value, query)
      const mayAct = (deps.canAct ?? canRead)(repo)
      const current = {
        ...(await mergeRequestReviewStatus({ ...deps, forge }, repo, mr)),
        canAct: mayAct,
      }
      const head = mr.headSha
      if (mr.state !== 'open' || current.active || !head || current.reviewedHead === head)
        return { status: current }
      if (!current.runsComplete) return { status: current, request: 'unknown' }

      const { kv } = deps.store
      const key = (what: string) => `review-${what}:${repo.forge}:${repo.path}!${mr.id}:${head}`
      const ended = current.failed?.ref === head ? current.failed : undefined
      // The budget is weekly: a review it stopped may run again once a new week began.
      const blocked = ended?.status === 'blocked' && ended.at >= weekRange(now()).from
      if (blocked) return { status: current, request: 'blocked' }
      const retry = ended !== undefined && ended.status !== 'blocked'
      if (retry) {
        // One more try per head after a failure; a canceled review stays canceled.
        if (ended.status === 'canceled' || !kv || (await kv.get(key('retry'))) !== undefined)
          return { status: current, request: 'failed' }
      } else if (current.automatic.enabled && kv) {
        const first = Number(await kv.get(key('request'))) || 0
        if (!first) {
          await kv.set(key('request'), now().getTime(), DAY_SECONDS)
          return { status: current, request: 'automatic' }
        }
        if (now().getTime() - first < AUTOMATIC_REVIEW_GRACE_MS)
          return { status: current, request: 'automatic' }
      }

      if (current.automatic.level) {
        if (!deps.request) return { status: current, request: 'off' }
        const outcome = await deps.request(repo, mr.id)
        if (outcome.status === 'capped') return { status: current, request: 'capped' }
        if (outcome.status === 'refused') return { status: current, request: 'off' }
        const createdAt = now().toISOString()
        return {
          status: {
            ...current,
            active: {
              id: outcome.status === 'queued' ? (outcome.jobs[0] ?? '') : '',
              status: 'queued',
              createdAt,
              ref: head,
            },
          },
          ...(outcome.status === 'queued' && { request: 'requested' as const }),
        }
      }

      const analyzer = reviewAnalyzerOf(deps.config)
      const claim = `${key('queued')}:${ended ? `after:${ended.id}` : 'first'}`
      const claimed =
        !kv?.compareAndSet ||
        (await kv.compareAndSet(claim, undefined, now().getTime(), DAY_SECONDS))
      const release = async (error: unknown): Promise<never> => {
        try {
          if (claimed && kv?.compareAndSet) await kv.delete(claim)
        } catch {
          // The claim then expires by itself.
        }
        throw error
      }
      const waiting = (
        await deps.store.jobs.list({ repo, analyzer, limit: JOB_SCAN }).catch(release)
      ).find(
        (job) =>
          (job.status === 'queued' || job.status === 'running') &&
          reviewTargetOf(deps.config, job)?.mergeRequest === mr.id,
      )
      if (waiting || !claimed)
        return {
          status: {
            ...current,
            active: {
              id: waiting?.id ?? '',
              status: waiting?.status === 'running' ? 'running' : 'queued',
              createdAt: waiting?.createdAt ?? now().toISOString(),
              ref: waiting?.ref ?? head,
            },
          },
        }

      const createdAt = now().toISOString()
      const job = await deps.store.jobs
        .enqueue({
          analyzer,
          repo,
          ref: head,
          options: { mergeRequest: mr.id },
          trigger: 'command',
          createdAt,
        })
        .catch(release)
      if (retry) await kv?.set(key('retry'), now().getTime(), DAY_SECONDS)
      deps.onQueued?.(job)
      return {
        status: {
          ...current,
          active: { id: job.id, status: 'queued', createdAt, ref: head },
        },
        request: 'queued',
      }
    },
  }
}
