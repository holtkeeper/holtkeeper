import { FLEET_PATH } from '@holtkeeper/analyzer'
import {
  type ChatCommand,
  commandOptions,
  mentionsBot,
  mergeRequestThread,
  parseCommandLine,
  textCard,
} from '@holtkeeper/chat'
import type {
  BranchPushedEvent,
  ForgeEvent,
  GitForge,
  MergeRequest,
  MergeRequestChangedEvent,
  NoteAddedEvent,
  PipelineDoneEvent,
  RepoRef,
  TagPushedEvent,
} from '@holtkeeper/forge'
import { selectionCovers } from '@holtkeeper/jobs'
import {
  type MergeRequestEvent,
  type MergeRequestEventAction,
  type PolicyEvaluation,
  type PolicyMemory,
  combinePolicies,
  createMemory,
  evaluatePolicies,
  policiesSettingKey,
} from '@holtkeeper/mr-policies'
import { releaseTarget } from '@holtkeeper/release'
import { isFixedFinding, isOffNote, replyBody } from '@holtkeeper/review'
import {
  type AuditOutcome,
  type JobStatus,
  type JobTrigger,
  type KvStore,
  canonicalJson,
} from '@holtkeeper/store'
import { z } from 'zod'

import { inFleet } from './access-sync.ts'
import { activityServiceFor } from './activity.ts'
import { appendAudit } from './audit.ts'
import { checkMergeRequestApproval, revokeApproval } from './auto-approve.ts'
import { type ServerDeps, repoKey } from './context.ts'
import { signInProviderFor } from './forge-actors.ts'
import { noteDefaultBranchPush } from './freshness.ts'
import { automaticJobReady } from './jobs.ts'
import { mergeRequestCommands, COMMAND_MARKER } from './mr-commands.ts'
import { noteMergeRequestChange, noteReviewJob } from './mr-status.ts'
import { releaseAnnouncerFor } from './release-announce.ts'
import { queueReleaseCheck } from './release-approvals.ts'
import { releaseServiceFor } from './releases.ts'
import { repoSnapshotIndexerFor } from './repo-snapshots/indexer.ts'
import {
  REQUEST_CAP,
  type RequestOutcome,
  ensureOffNote,
  noteGateState,
  requestReview,
  serverReviewMessages,
} from './review-gate.ts'
import {
  isReviewAnalyzer,
  levelText,
  reviewAnalyzerOf,
  reviewModeFor,
  quietFor,
} from './review-mode.ts'
import { harvestReviewSignals } from './review-signals.ts'
import { RUN_ONLY_ANALYZERS } from './routes/jobs.ts'
import { advanceSlackWatchers } from './slack-ops/watchers.ts'

/** Every note Holtkeeper posts carries this marker. */
const OWN_MARKER = 'holtkeeper:review'

/**
 * How long a replies run waits after the first reply, so the replies a person writes in several
 * threads in a row are answered together.
 */
const REPLY_DELAY_MS = 60_000

/** Bot usernames GitLab gives project and group access tokens, plus GitHub-style `[bot]` names. */
const DEFAULT_BOT_GLOBS = ['project_*_bot*', 'group_*_bot*', '*[bot]']

/** How long a done policy action is remembered (per head commit). */
const POLICY_MEMORY_TTL_SECONDS = 90 * 86_400

interface JobRequest {
  analyzer: string
  repo: RepoRef
  ref?: string
  options?: Record<string, unknown>
}

/** What handling one event did: the jobs it queued, or why it queued nothing. */
export interface EventOutcome {
  enqueued: string[]
  ignored?: string
}

/** Where an event came from: the audit actor and how queued jobs are marked. */
interface EventSource {
  /** E.g. `webhook:gitlab`, `poll`. */
  actor: string
  via: 'webhook' | 'poll'
}

/** Handles a forge event: runs policies and queues the analyzers the config asks for. */
export type EventDispatcher = (event: ForgeEvent, source: EventSource) => Promise<EventOutcome>

const ignore = (reason: string): EventOutcome => ({ enqueued: [], ignored: reason })

/** The policy event for a merge request change, or `undefined` for actions policies do not see. */
export function mergeRequestAction(
  action: string | undefined,
  newCommits: boolean,
  labelsAdded: readonly string[],
): MergeRequestEventAction | undefined {
  if (action === 'open' || action === 'reopen' || action === 'merge') return action
  if (action === 'approved') return 'approve'
  if (action === 'update') return newCommits ? 'update' : labelsAdded.length ? 'label' : undefined
  return undefined
}

/** `PolicyMemory` in the store's key-value part, keys `policy:<engine key>`. */
function kvPolicyMemory(kv: KvStore): PolicyMemory {
  return {
    seen: async (key) => (await kv.get(`policy:${key}`)) !== undefined,
    remember: (key) => kv.set(`policy:${key}`, true, POLICY_MEMORY_TTL_SECONDS),
  }
}

/** The merge request as the forge has it, else as the event describes it. */
const loadMergeRequest = async (
  forge: GitForge | undefined,
  repo: RepoRef,
  iid: number,
  fallback: MergeRequest & { headSha?: string },
): Promise<MergeRequest & { headSha?: string }> => {
  if (forge?.getMergeRequest) {
    try {
      return await forge.getMergeRequest(repo.path, iid)
    } catch {
      // The event is good enough for most conditions; the engine loads what is missing.
    }
  }
  return fallback
}

const stub = (iid: number, state: MergeRequest['state'], headSha?: string) => ({
  id: iid,
  title: '',
  description: '',
  sourceBranch: '',
  targetBranch: '',
  state,
  draft: false,
  labels: [],
  author: '',
  webUrl: '',
  ...(headSha && { headSha }),
})

/**
 * How Holtkeeper reacts to forge events, whether a webhook delivered them or polling found them:
 *
 * - Tags queue `jobs.onTag.analyzers` with `ref` = the tag.
 * - Branch pushes matching `jobs.onPush.branches` queue `jobs.onPush.analyzers` with `ref` = the
 *   pushed commit and `{ branch }` as options; a job of an older commit of that branch still queued
 *   is canceled, so only the newest push runs. A push to the default branch also gives freshness
 *   the new head (`noteDefaultBranchPush`).
 * - Merge request changes run merge request policies (`mergeRequests.policies`), write every
 *   outcome to the audit log, then queue `jobs.onMergeRequest.analyzers` (open, new commits,
 *   reopen) and `jobs.onLabel[label]` for added labels minus the policies' `skipAnalyzers`, plus
 *   their `enqueue` intents, with `{ mergeRequest: iid }` and `ref` = head sha. The review is
 *   built in and never comes from those lists: every non-draft merge request of a tracked
 *   repository is reviewed on open, reopen, new commits and leaving draft while `reviewModeFor`
 *   says automatic; where automatic review is off (repository `requested` mode, the author's
 *   preference, the merge request's own opt-out) one off note with a Start review button is
 *   posted instead (`ensureOffNote`); a repository that offers nothing on its own gets nothing.
 * - Notes: `/holtkeeper review` and any other note mentioning the bot (outside code and quotes)
 *   request a review (`requestReview`, capped per merge request where automatic review is off).
 *   `/holtkeeper <command>`, or `@<bot> <command>` naming a known command or one a policy
 *   matches, runs policies as a `command` event, then goes to the command router
 *   (see `mergeRequestCommands`): `jobs.commands[command]` queues its analyzer, the built-in
 *   `help` answers in the merge request; a reply in a review thread Holtkeeper started
 *   queues `review` with `{ mergeRequest, replies: true }` to run `REPLY_DELAY_MS` later, so the
 *   replies a person writes one after another are answered by one run: a reply arriving while
 *   such a job waits queues nothing, one arriving while it runs queues the next. Only a reply
 *   that mentions the bot (`@<bot username>`) is answered, so developers can discuss a finding
 *   among themselves; with no bot username configured every reply is. Replies without a mention
 *   feed REVIEW.md suggestions at the next review run; replies in threads of findings a later
 *   push fixed are ignored altogether.
 * - Every merge request change and note, whatever else it does, tells `deps.mergeRequestStatus`
 *   (`noteMergeRequestChange`), since resolved or answered threads change the status it shows.
 * - A merge request seen closed or merged that Holtkeeper reviewed has what became of its review
 *   comments read in the background (`harvestReviewSignals`): 👍/👎, whether the commented lines
 *   changed afterwards, the thread's state; a 👎 on unchanged lines becomes a REVIEW.md proposal.
 * - Finished merge request pipelines for the head run policies as `update`, so deferred approvals
 *   and merges happen; only `enqueue` intents are queued.
 *
 * Event and policy jobs of an analyzer `repo.analyzers` turns off on the repository, and those whose options stay invalid with the repository's
 * `analyzers.<kind>` setting (an analyzer not set up there), are left out rather than queued to
 * fail, and so is every job that would carry a ref for an analyzer that reads only the default
 * branch (`defaultBranchOnly`). `RUN_ONLY_ANALYZERS` are never
 * queued from events, policies or note commands; only their own endpoint queues them.
 *
 * Tags, pushes, merge request changes and pipelines also go to the release assistant, in the background;
 * tags also to the release announcements (`releaseAnnouncerFor`).
 * In a repository reviewed only when asked with nothing offered (`mergeRequests.review` mode
 * `requested`, `offer: false`) nothing queues a review or posts by itself and policies run with
 * `quiet` (actions that write on the merge request are skipped) unless a person triggered them
 * with a command; mentions, `/holtkeeper review`, other commands and thread replies are answered as
 * anywhere else. Events by
 * the forge's bot username or carrying Holtkeeper's note marker are ignored. A job already
 * queued or running with the same ref and options is not queued again, so the same change seen
 * by a webhook and by polling runs once.
 */
export function createEventDispatcher(deps: ServerDeps): EventDispatcher {
  const { store, config } = deps
  const analyzers = new Map((deps.analyzers ?? []).map((analyzer) => [analyzer.kind, analyzer]))
  const memory: PolicyMemory = store.kv ? kvPolicyMemory(store.kv) : createMemory()

  const enqueue = async (
    requests: JobRequest[],
    trigger: JobTrigger,
    how: { delayMs?: number; against?: JobStatus[] } = {},
  ) => {
    const now = deps.now().toISOString()
    const runAfter = how.delayMs
      ? new Date(deps.now().getTime() + how.delayMs).toISOString()
      : undefined
    const enqueued: string[] = []
    for (const request of requests) {
      if (deps.analyzers && !analyzers.has(request.analyzer)) continue
      if (RUN_ONLY_ANALYZERS.has(request.analyzer)) continue
      if (request.ref !== undefined && analyzers.get(request.analyzer)?.defaultBranchOnly) continue
      const active = await store.jobs.list({
        status: how.against ?? ['queued', 'running'],
        repo: request.repo,
        analyzer: request.analyzer,
        limit: 500,
      })
      // Stores may hand options back with their keys in another order (Postgres jsonb).
      const options = canonicalJson(request.options ?? {})
      const duplicate = active.some(
        (job) =>
          (job.ref ?? '') === (request.ref ?? '') &&
          (request.options === undefined || canonicalJson(job.options) === options),
      )
      if (duplicate) continue
      const job = await store.jobs.enqueue({
        ...request,
        trigger,
        createdAt: now,
        ...(runAfter && { runAfter }),
      })
      noteReviewJob(deps, job)
      enqueued.push(job.id)
    }
    return enqueued
  }

  const setUp = async (requests: JobRequest[]) => {
    const ready = await Promise.all(
      requests.map(async (request) => {
        const analyzer = analyzers.get(request.analyzer)
        return analyzer !== undefined && automaticJobReady(config, store, analyzer, request)
      }),
    )
    return requests.filter((_, index) => ready[index])
  }

  const botUsername = (repo: RepoRef) => config.jobs.botUsernames?.[repo.forge]
  const fromBot = (repo: RepoRef, username: string | undefined) =>
    botUsername(repo) !== undefined && username === botUsername(repo)

  /** The thread when Holtkeeper started it and someone replied, else `undefined`. */
  const ourThread = async (
    forge: GitForge | undefined,
    repo: RepoRef,
    mergeRequest: number,
    discussionId: string,
  ) => {
    if (!forge?.listDiscussions) return undefined
    const discussion = (await forge.listDiscussions(repo.path, mergeRequest)).find(
      (d) => d.id === discussionId,
    )
    const notes = discussion?.notes.filter((note) => !note.system) ?? []
    const first = notes[0]
    if (!first || notes.length < 2 || first.body.includes(COMMAND_MARKER) || isOffNote(first.body))
      return undefined
    const bot = botUsername(repo)
    return first.body.includes(OWN_MARKER) || (bot !== undefined && first.author === bot)
      ? discussion
      : undefined
  }

  const inBackground = (label: string, work: Promise<unknown>) => {
    const guarded = work.catch((error: unknown) =>
      console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`),
    )
    deps.onBackground?.(guarded)
  }

  const isRepoAnalyzer = (kind: string) => {
    const scope = analyzers.get(kind)?.scope
    return scope !== undefined && scope !== 'fleet'
  }
  const repoAnalyzers = (kinds: readonly string[]) => kinds.filter(isRepoAnalyzer)

  /** Configured analyzers minus what policies skip, plus what they ask for. */
  const withPolicies = (
    kinds: Iterable<string>,
    policy: PolicyEvaluation | undefined,
  ): { analyzer: string; options?: Record<string, unknown> }[] => {
    const skip = policy?.skipAnalyzers ?? []
    const kept =
      skip === '*'
        ? []
        : [...kinds].filter((kind) => !skip.includes(kind)).map((analyzer) => ({ analyzer }))
    const extra = (policy?.enqueue ?? []).filter((intent) => isRepoAnalyzer(intent.analyzer))
    return [
      ...kept,
      ...extra.filter(
        (intent) => !kept.some((k) => k.analyzer === intent.analyzer && !intent.options),
      ),
    ]
  }

  const cancelMergeRequestJobs = async (
    repo: RepoRef,
    mergeRequest: number,
    options: { exceptRef?: string } = {},
  ) => {
    const active = await store.jobs.list({
      status: ['queued', 'running'],
      repo,
      limit: 500,
    })
    const at = deps.now().toISOString()
    for (const job of active) {
      if (job.options.mergeRequest !== mergeRequest || job.options.replies === true) continue
      if (typeof job.options.request === 'object' && job.options.request !== null) continue
      if (job.trigger !== 'webhook' && job.trigger !== 'poll' && job.options.releaseOnly !== true)
        continue
      if (options.exceptRef !== undefined && job.ref === options.exceptRef) continue
      // oxlint-disable-next-line no-await-in-loop -- few jobs per merge request
      await store.jobs.cancel(job.id, at)
      noteReviewJob(deps, job)
    }
  }

  const handlers = (source: EventSource) => {
    const trigger = (fallback: JobTrigger): JobTrigger =>
      source.via === 'poll' ? 'poll' : fallback

    const audit = (
      action: string,
      repo: RepoRef,
      details: Record<string, unknown>,
      options: { author?: string | undefined; outcome?: AuditOutcome } = {},
    ) =>
      appendAudit(store, {
        at: deps.now().toISOString(),
        actor: options.author
          ? { id: `${repo.forge}:${options.author}`, name: options.author, provider: repo.forge }
          : { id: source.actor, name: source.actor, provider: source.via },
        via: source.via === 'poll' ? 'system' : 'webhook',
        action,
        target: { type: 'merge_request', repo: `${repo.forge}:${repo.path}` },
        outcome: options.outcome ?? 'ok',
        details,
      })

    /**
     * Runs the merge request policies that cover the repository and logs every outcome. Without
     * policies nothing is loaded from the forge. Never throws: a failure is logged and treated as
     * "no policy applied".
     */
    const runPolicies = async (
      repo: RepoRef,
      input: Omit<MergeRequestEvent, 'repo' | 'mr' | 'isBot'> & {
        iid: number
        mr: MergeRequest & { headSha?: string }
      },
    ): Promise<PolicyEvaluation | undefined> => {
      const target = repo
      const { policies, invalid } = combinePolicies(
        await store.settings.list(policiesSettingKey),
        target,
      )
      for (const problem of invalid)
        await audit('mr_policy.invalid', repo, { ...problem }, { outcome: 'error' })
      if (policies.length === 0) return undefined
      const botUser = botUsername(repo)
      try {
        const forge = config.forges[repo.forge]?.create()
        if (!forge) return undefined
        const { iid, mr: fallback, ...rest } = input
        const event: MergeRequestEvent = {
          ...rest,
          repo,
          mr: await loadMergeRequest(forge, repo, iid, fallback),
          isBot: botUser !== undefined && input.actor === botUser,
        }
        const result = await evaluatePolicies({
          policies,
          event,
          forge,
          now: deps.now(),
          dryRun: config.dryRun,
          memory,
          ...(botUser !== undefined && { botUser }),
          bots: [...(botUser ? [botUser] : []), ...DEFAULT_BOT_GLOBS],
          quiet: input.action !== 'command' && (await quietFor(deps, repo)) !== undefined,
        })
        for (const outcome of result.outcomes)
          await audit(
            `mr_policy.${outcome.status}`,
            repo,
            {
              mergeRequest: iid,
              event: event.action,
              policy: outcome.policyId,
              action: outcome.action,
              detail: outcome.detail,
            },
            { outcome: outcome.status === 'failed' ? 'error' : 'ok' },
          )
        return result
      } catch (error) {
        await audit(
          'mr_policy.error',
          repo,
          {
            mergeRequest: input.iid,
            error: error instanceof Error ? error.message : String(error),
          },
          { outcome: 'error' },
        )
        return undefined
      }
    }

    const handleTag = async ({ repo, tag, sha }: TagPushedEvent): Promise<EventOutcome> => {
      const onTag = config.jobs?.onTag
      if (!onTag) return ignore('jobs.onTag is not configured')
      if (!selectionCovers(onTag, repo)) return ignore('repository is not in jobs.onTag.repos')
      const requests = onTag.analyzers.map((analyzer): JobRequest =>
        analyzers.get(analyzer)?.scope === 'fleet'
          ? { analyzer, repo: { forge: repo.forge, path: FLEET_PATH } }
          : { analyzer, repo, ref: releaseTarget({ name: tag, sha }) },
      )
      const enqueued = await enqueue(await setUp(requests), trigger('tag'))
      return { enqueued }
    }

    const handlePush = async (event: BranchPushedEvent): Promise<EventOutcome> => {
      await noteDefaultBranchPush(deps, event)
      return handleConfiguredPush(event)
    }

    const handleConfiguredPush = async ({ repo, branch, sha, actor }: BranchPushedEvent) => {
      const onPush = config.jobs?.onPush
      if (!onPush) return ignore('jobs.onPush is not configured')
      if (fromBot(repo, actor)) return ignore('event from the bot user')
      if (onPush.branches && !onPush.branches.some((glob) => new Bun.Glob(glob).match(branch)))
        return ignore('branch is not in jobs.onPush.branches')
      if (!selectionCovers(onPush, repo)) return ignore('repository is not in jobs.onPush.repos')
      const requests = await setUp(
        repoAnalyzers(onPush.analyzers).map((analyzer) => ({
          analyzer,
          repo,
          ref: sha,
          options: { branch },
        })),
      )
      for (const { analyzer } of requests) {
        const stale = await store.jobs.list({ status: ['queued'], repo, analyzer, limit: 500 })
        for (const job of stale)
          if (job.options.branch === branch && job.ref !== sha)
            // oxlint-disable-next-line no-await-in-loop -- few jobs, and order does not matter
            await store.jobs.cancel(job.id, deps.now().toISOString())
      }
      const enqueued = await enqueue(requests, trigger('push'))
      return { enqueued }
    }

    const handleMergeRequest = async (event: MergeRequestChangedEvent): Promise<EventOutcome> => {
      const { repo, mr } = event
      if (fromBot(repo, event.actor)) return ignore('event from the bot user')
      const head = mr.headSha
      const policyAction = mergeRequestAction(
        event.action,
        event.newCommits || event.leftDraft,
        event.labelsAdded,
      )
      const policy = policyAction
        ? await runPolicies(repo, {
            iid: mr.id,
            action: policyAction,
            actor: event.actor,
            ...(event.labelsAdded.length && { labelsAdded: event.labelsAdded }),
            mr,
          })
        : undefined
      if (mr.state === 'closed' || mr.state === 'merged') {
        await cancelMergeRequestJobs(repo, mr.id)
        const bot = botUsername(repo)
        inBackground('review gate: closing failed', noteGateState(deps, repo, mr.id, mr.state))
        inBackground(
          'review signals: reading failed',
          harvestReviewSignals(deps, config.forges[repo.forge]?.create(), repo, mr.id, {
            state: mr.state,
            ...(mr.headSha ? { headSha: mr.headSha } : {}),
            ...(bot ? { botUsername: bot } : {}),
          }),
        )
        return ignore(`merge request is ${mr.state}`)
      }
      if (event.action === 'reopen') await noteGateState(deps, repo, mr.id, 'open')
      if (head && (event.newCommits || event.action === 'reopen'))
        await cancelMergeRequestJobs(repo, mr.id, { exceptRef: head })
      if (event.action === 'update' && event.newCommits && head)
        inBackground(
          'auto-approve: revoking failed',
          revokeApproval(deps, repo, mr.id, 'push', { head }),
        )

      const action =
        event.action === 'open' || event.action === 'reopen'
          ? event.action
          : event.action === 'update' && (event.newCommits || event.leftDraft)
            ? 'update'
            : undefined
      if (action && !mr.draft && head)
        inBackground(
          'auto-approve: approve-all failed',
          checkMergeRequestApproval(deps, repo, mr.id, { onlyApproveAll: true }),
        )
      const builtIn = await builtInReview(event, action, policy)
      const release =
        action && !mr.draft && builtIn.enqueued.length === 0 && head
          ? await queueReleaseCheck(
              deps,
              repo,
              {
                id: mr.id,
                headSha: head,
                sourceBranch: mr.sourceBranch,
                targetBranch: mr.targetBranch,
              },
              trigger('webhook'),
            ).catch(() => [])
          : []

      const kinds = new Set<string>()
      const reasons: string[] = builtIn.reason ? [builtIn.reason] : []
      const onMergeRequest = config.jobs?.onMergeRequest
      const others = (list: readonly string[]) =>
        repoAnalyzers(list).filter((kind) => !isReviewAnalyzer(config, kind))
      const configured = others(onMergeRequest?.analyzers ?? [])
      if (onMergeRequest && configured.length) {
        const actions = onMergeRequest.actions ?? ['open', 'update', 'reopen']
        if (!action) reasons.push(`action ${event.action || '(none)'} brings no new commits`)
        else if (!actions.includes(action)) reasons.push(`action ${action} is not configured`)
        else if (mr.draft && !onMergeRequest.draft) reasons.push('merge request is a draft')
        else if (!selectionCovers(onMergeRequest, repo))
          reasons.push('repository is not in jobs.onMergeRequest.repos')
        else for (const kind of configured) kinds.add(kind)
      }
      for (const label of event.labelsAdded)
        for (const kind of others(config.jobs?.onLabel?.[label] ?? [])) kinds.add(kind)

      const planned = withPolicies(kinds, policy)
      const enqueued = planned.length
        ? await enqueue(
            await setUp(
              planned.map(({ analyzer, options }) => ({
                analyzer,
                repo,
                ...(head ? { ref: head } : {}),
                options: { ...options, mergeRequest: mr.id },
              })),
            ),
            trigger('webhook'),
          )
        : []
      const all = [...builtIn.enqueued, ...release, ...enqueued]
      if (all.length === 0)
        return ignore(
          [...new Set(reasons)].join('; ') ||
            (kinds.size > 0 ? 'policies skipped every analyzer' : 'no analyzers for this event'),
        )
      return { enqueued: all }
    }

    /**
     * The built-in automatic review: every non-draft merge request of a tracked repository on
     * open, reopen, new commits or leaving draft, unless automatic review is off for it (then the
     * single off note, unless the repository offers nothing on its own).
     */
    const builtInReview = async (
      event: MergeRequestChangedEvent,
      action: 'open' | 'reopen' | 'update' | undefined,
      policy: PolicyEvaluation | undefined,
    ): Promise<{ enqueued: string[]; reason?: string }> => {
      const { repo, mr } = event
      const analyzer = reviewAnalyzerOf(config)
      if (!action)
        return { enqueued: [], reason: `action ${event.action || '(none)'} brings no new commits` }
      if (mr.draft) return { enqueued: [], reason: 'merge request is a draft' }
      if (!inFleet(config, repo.forge, repo.path))
        return { enqueued: [], reason: 'repository is not tracked' }
      if (deps.analyzers && !analyzers.has(analyzer))
        return { enqueued: [], reason: `analyzer ${analyzer} is not available` }
      const skip = policy?.skipAnalyzers ?? []
      if (skip === '*' || skip.includes(analyzer))
        return { enqueued: [], reason: 'policies skipped the review' }
      const forge = config.forges[repo.forge]?.create()
      const full =
        mr.authorId === undefined
          ? await forge?.getMergeRequest?.(repo.path, mr.id).catch(() => undefined)
          : undefined
      const authorId = mr.authorId ?? full?.authorId
      const mode = await reviewModeFor(deps, repo, { id: mr.id, authorId })
      if (mode.mode === 'off' && !mode.offer)
        return { enqueued: [], reason: 'automatic review is off and nothing is offered' }
      if (mode.mode === 'off') {
        await ensureOffNote(
          deps,
          repo,
          { id: mr.id, description: full?.description ?? mr.description },
          mode,
        ).catch((error: unknown) =>
          console.error(
            `review gate: off note failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
        return { enqueued: [], reason: `automatic review is off (${levelText(mode.level)})` }
      }
      const head = mr.headSha ?? full?.headSha
      const enqueued = await enqueue(
        await setUp([
          { analyzer, repo, ...(head ? { ref: head } : {}), options: { mergeRequest: mr.id } },
        ]),
        trigger('webhook'),
      )
      return enqueued.length ? { enqueued } : { enqueued, reason: 'review is already queued' }
    }

    const handleNote = async (event: NoteAddedEvent): Promise<EventOutcome> => {
      const { repo, mergeRequest: iid, headSha: head } = event
      if (
        fromBot(repo, event.author) ||
        event.body.includes(OWN_MARKER) ||
        event.body.includes(COMMAND_MARKER)
      )
        return ignore('event from the bot user')
      const jobRequest = (analyzer: string, options: Record<string, unknown>): JobRequest => ({
        analyzer,
        repo,
        ...(head ? { ref: head } : {}),
        options: { mergeRequest: iid, ...options },
      })

      const bot = botUsername(repo)
      const slash = parseCommandLine(event.body)
      const mentioned = slash || !bot ? undefined : parseCommandLine(event.body, { mention: bot })
      const line = slash ?? mentioned
      const policy = line
        ? await runPolicies(repo, {
            iid,
            action: 'command',
            command: line.name,
            actor: event.author,
            mr: stub(iid, event.mergeRequestState, head),
          })
        : undefined
      const knownCommand = (name: string) =>
        name === 'review' ||
        name === 'approve' ||
        name in (config.jobs?.commands ?? {}) ||
        mergeRequestCommands(deps)
          .router()
          .commands.some((command) => command.name === name)
      const isCommand =
        slash !== undefined ||
        (mentioned !== undefined && (knownCommand(mentioned.name) || !!policy?.matched.length))
      const forge = config.forges[repo.forge]?.create()

      /** Answers on the merge request, in the note's thread when it is in one. */
      const answer = async (text: string) => {
        const body = replyBody(text)
        if (event.inThread && event.discussionId && forge?.replyToDiscussion)
          await forge.replyToDiscussion(repo.path, iid, event.discussionId, body)
        else await forge?.commentOnMergeRequest(repo.path, iid, body)
      }

      /** A review request by command or mention, with the answer it needs. */
      const request = async (
        via: 'command' | 'mention',
        options: Record<string, unknown> = {},
      ): Promise<EventOutcome> => {
        const outcome: RequestOutcome = await requestReview(deps, repo, iid, {
          via,
          by: event.author,
          ...(head && { head }),
          ...(Object.keys(options).length && { options }),
        })
        if (event.noteId !== undefined && forge?.addNoteMark)
          inBackground(
            'review request: marking the note failed',
            forge.addNoteMark(repo.path, iid, event.noteId, 'seen'),
          )
        if (outcome.status === 'capped') {
          const messages = await serverReviewMessages(deps, repo, '')
          inBackground(
            'review request: answering failed',
            answer(messages.t('request.capped', { count: REQUEST_CAP })),
          )
          return ignore(`over ${REQUEST_CAP} requested reviews in 24 hours`)
        }
        if (outcome.status === 'refused') return ignore(outcome.reason)
        if (outcome.status === 'already') {
          if (via === 'command')
            inBackground(
              'review request: answering failed',
              answer('`review` is already queued for this merge request.'),
            )
          return ignore('a review of this merge request is already queued')
        }
        if (via === 'command')
          inBackground(
            'review request: answering failed',
            answer(`Queued \`review\` (job ${outcome.jobs.join(', ')}).`),
          )
        await audit(
          'job.command',
          repo,
          { mergeRequest: iid, command: 'review', via, jobs: outcome.jobs },
          { author: event.author },
        )
        return { enqueued: outcome.jobs }
      }

      if (line && isCommand) {
        const intents = withPolicies([], policy)
        const fromPolicies = intents.length
          ? await enqueue(
              await setUp(
                intents.map(({ analyzer, options }) => jobRequest(analyzer, options ?? {})),
              ),
              trigger('webhook'),
            )
          : []
        if (line.name === 'review') {
          const skip = policy?.skipAnalyzers ?? []
          const analyzer = reviewAnalyzerOf(config)
          if (skip === '*' || skip.includes(analyzer))
            return fromPolicies.length
              ? { enqueued: fromPolicies }
              : ignore('policies skipped the review')
          const options = commandOptions(line.args, config.jobs?.commands?.review?.args)
          const checked = analyzers
            .get(analyzer)
            ?.options.safeParse({ ...options, mergeRequest: iid })
          if (checked && !checked.success) {
            inBackground(
              'review request: answering failed',
              answer(
                `**Could not run review**\n\n${z.prettifyError(checked.error)}\n\nUsage: \`/holtkeeper review\``,
              ),
            )
            return ignore('invalid command options')
          }
          const outcome = await request('command', options)
          return fromPolicies.length
            ? { enqueued: [...fromPolicies, ...outcome.enqueued] }
            : outcome
        }
        if (line.name === 'approve') {
          if (event.noteId !== undefined && forge?.addNoteMark)
            inBackground(
              'approve command: marking the note failed',
              forge.addNoteMark(repo.path, iid, event.noteId, 'seen'),
            )
          const outcome = await checkMergeRequestApproval(deps, repo, iid, { allowRevoked: true })
          if (outcome.status !== 'approved') {
            const reply =
              outcome.status === 'already-approved'
                ? 'This merge request is already approved at the current commit.'
                : `Not approved: ${outcome.reason}`
            inBackground('approve command: answering failed', answer(reply))
          }
          await audit(
            'approvals.command',
            repo,
            { mergeRequest: iid, status: outcome.status, reason: outcome.reason },
            { author: event.author },
          )
          return fromPolicies.length
            ? { enqueued: fromPolicies }
            : ignore(`approve command: ${outcome.status}`)
        }

        let queued: string[] = []
        const jobCommand = (
          name: string,
          definition: { analyzer: string; args?: string[] | undefined },
        ): ChatCommand<unknown> => {
          const schema = analyzers.get(definition.analyzer)?.options
          return {
            name,
            summary: `Runs \`${definition.analyzer}\` on this merge request.`,
            ...(definition.args?.length && {
              usage: definition.args.map((arg) => `[${arg}]`).join(' '),
              positional: definition.args,
            }),
            options: z.record(z.string(), z.unknown()).superRefine((value, check) => {
              const checked = schema?.safeParse({ ...value, mergeRequest: iid })
              if (checked && !checked.success)
                for (const issue of checked.error.issues)
                  check.addIssue({ code: 'custom', message: issue.message, path: issue.path })
            }),
            run: async (context) => {
              const job = jobRequest(
                definition.analyzer,
                commandOptions(context.line.args, definition.args),
              )
              const skip = policy?.skipAnalyzers ?? []
              queued =
                skip === '*' || skip.includes(job.analyzer)
                  ? fromPolicies
                  : [...fromPolicies, ...(await enqueue([job], 'command'))]
              await context.reply(
                textCard(
                  '',
                  queued.length
                    ? `Queued \`${name}\` (job ${queued.join(', ')}).`
                    : `\`${name}\` is already queued for this commit.`,
                ),
              )
              await audit(
                'job.command',
                repo,
                { mergeRequest: iid, command: name, jobs: queued },
                { author: event.author },
              )
            },
          }
        }

        const commands = mergeRequestCommands(deps)
        const router = commands.router(
          Object.entries(config.jobs?.commands ?? {})
            .filter(([, definition]) => !deps.analyzers || analyzers.has(definition.analyzer))
            .map(([name, definition]) => jobCommand(name, definition)),
        )
        if (
          !router.commands.some((command) => command.name === line.name) &&
          policy?.matched.length
        )
          return { enqueued: fromPolicies }
        const { surface } = commands
        const outcome = await router.handle(
          {
            surface: surface.id,
            thread: mergeRequestThread(repo, iid, event.inThread ? event.discussionId : undefined),
            actor: {
              provider: signInProviderFor(deps, repo.forge) ?? `forge:${repo.forge}`,
              externalId: event.authorId ?? '',
              ...(event.author && { username: event.author }),
            },
            text: event.body,
            repo,
            mergeRequest: iid,
            ...(head && { headSha: head }),
          },
          surface,
          line,
        )
        if (outcome.status === 'done') {
          if (!config.jobs?.commands?.[line.name])
            await audit(
              'chat.command',
              repo,
              { mergeRequest: iid, command: line.name },
              { author: event.author },
            )
          return { enqueued: queued.length ? queued : fromPolicies }
        }
        if (outcome.status === 'unknown') return ignore(`unknown command ${line.name}`)
        if (outcome.status === 'invalid') return ignore('invalid command options')
        return ignore(
          `command ${line.name} ${outcome.status}${outcome.detail && outcome.status === 'denied' ? `: ${outcome.detail}` : ''}`,
        )
      }

      const discussionId = event.discussionId
      const thread =
        discussionId && event.inThread ? await ourThread(forge, repo, iid, discussionId) : undefined
      if (thread) {
        if (isFixedFinding(thread.notes[0]?.body ?? ''))
          return ignore('the finding of this thread was fixed')
        if (bot && !mentionsBot(event.body, bot)) return ignore('reply does not mention the bot')
        const analyzer = reviewAnalyzerOf(config)
        // No `ref`: the run answers at whatever the head is by then, and replies before and after
        // a push still share one job. A running job has already read the threads, so only a
        // waiting one covers this reply.
        const enqueued = await enqueue(
          [{ analyzer, repo, options: { mergeRequest: iid, replies: true } }],
          'command',
          { delayMs: REPLY_DELAY_MS, against: ['queued'] },
        )
        if (event.noteId !== undefined && forge?.addNoteMark)
          inBackground(
            'replies: marking the note failed',
            forge.addNoteMark(repo.path, iid, event.noteId, 'seen'),
          )
        return { enqueued }
      }
      if (bot && mentionsBot(event.body, bot)) return request('mention')
      return ignore(
        event.inThread ? 'thread was not started by Holtkeeper' : 'note does not mention the bot',
      )
    }

    const handlePipeline = async (event: PipelineDoneEvent): Promise<EventOutcome> => {
      const { repo, mergeRequest: iid, sha } = event
      if (event.status !== 'success' && event.status !== 'failed')
        return ignore(`pipeline is ${event.status}`)
      const client = config.forges[repo.forge]?.create()
      let current: (MergeRequest & { headSha?: string }) | undefined
      if (client?.getMergeRequest) {
        try {
          current = await client.getMergeRequest(repo.path, iid)
          if (current.headSha && current.headSha !== sha)
            return ignore('pipeline is not for the merge request head')
        } catch {
          // Evaluate anyway; the engine checks the head itself.
        }
      }
      const policy = await runPolicies(repo, {
        iid,
        action: 'update',
        actor: event.actor,
        mr: stub(iid, 'open', sha),
      })
      const intents = withPolicies([], policy)
      const policyJobs = intents.length
        ? await enqueue(
            await setUp(
              intents.map(({ analyzer, options }) => ({
                analyzer,
                repo,
                ref: sha,
                options: { ...options, mergeRequest: iid },
              })),
            ),
            trigger('webhook'),
          )
        : []
      const release = current
        ? await queueReleaseCheck(deps, repo, current, trigger('webhook'), {
            banner: event.status === 'success',
          }).catch(() => [])
        : []
      const enqueued = [...policyJobs, ...release]
      if (!enqueued.length) return ignore(policy ? 'policies queued nothing' : 'no policies apply')
      return { enqueued }
    }

    return { handleTag, handlePush, handleMergeRequest, handleNote, handlePipeline }
  }

  return async (event, source) => {
    if (event.kind !== 'note') {
      const work = releaseServiceFor(deps)
        .onEvent(event)
        .catch((error: unknown) => console.error('releases: event failed', error))
      deps.onBackground?.(work)
    }
    if (
      deps.store.slackOps &&
      (event.kind === 'mergeRequest' || event.kind === 'pipeline' || event.kind === 'tag')
    ) {
      const watchWork = advanceSlackWatchers(deps, { repo: repoKey(event.repo) }).catch(
        (error: unknown) => console.error('slack-ops: advancing watchers failed', error),
      )
      deps.onBackground?.(watchWork)
    }
    // Threads resolved or answered change what the merge request shows, also when the event
    // queues nothing (GitLab sends an update when the last thread is resolved).
    if (event.kind === 'mergeRequest')
      noteMergeRequestChange(deps, { repo: event.repo, mergeRequest: event.mr.id })
    else if (event.kind === 'note')
      noteMergeRequestChange(deps, { repo: event.repo, mergeRequest: event.mergeRequest })
    if (event.kind === 'push' || event.kind === 'mergeRequest' || event.kind === 'note')
      deps.onBackground?.(activityServiceFor(deps).markDirty(event.repo))
    if (
      deps.store.repoSnapshots &&
      (event.kind === 'push' ||
        event.kind === 'tag' ||
        (event.kind === 'pipeline' && event.status === 'success') ||
        (event.kind === 'mergeRequest' && event.action === 'merge'))
    ) {
      repoSnapshotIndexerFor(deps).triggerRepoBackground(event.repo, { forcePointers: true })
    }
    const handle = handlers(source)
    if (event.kind === 'tag') {
      const outcome = await handle.handleTag(event)
      const announced = releaseAnnouncerFor(deps).onTag(event.repo, {
        name: event.tag,
        sha: event.sha,
      })
      deps.onBackground?.(announced)
      return outcome
    }
    if (event.kind === 'push') return handle.handlePush(event)
    if (event.kind === 'mergeRequest') return handle.handleMergeRequest(event)
    if (event.kind === 'note') return handle.handleNote(event)
    return handle.handlePipeline(event)
  }
}
