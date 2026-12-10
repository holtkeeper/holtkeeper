import type { MergeRequest, RepoRef } from '@holtkeeper/forge'
import { agentTranslator, kvMessageStore, resolveMessages } from '@holtkeeper/messages'
import {
  type ReviewMessages,
  englishReviewMessages,
  isOurNote,
  isSummaryNote,
  offNote,
  reviewLocale,
  reviewMessageCatalog,
  stepRow,
} from '@holtkeeper/review'
import type {
  AuditActor,
  Job,
  JobProgress,
  ReviewGate,
  ReviewGateLevel,
  ReviewRequestVia,
} from '@holtkeeper/store'
import { z } from 'zod'

import { appendAudit } from './audit.ts'
import { type ServerDeps, repoKey } from './context.ts'
import { scopedAnalyzerOptions } from './jobs.ts'
import { kvTasks } from './kv-tasks.ts'
import { noteReviewJob } from './mr-status.ts'
import {
  type ReviewActionContext,
  type ReviewEnd,
  canceledActions,
  finishedActions,
  publicUrlOfConfig,
  resumedActions,
  startReviewActions,
  signingSecretOf,
  startedActions,
  withAutoReviewState,
} from './review-actions.ts'
import { mcpPromoUrl } from './review-intro.ts'
import { type ReviewMode, levelText, reviewAnalyzerOf, reviewModeFor } from './review-mode.ts'

/** Requested reviews one merge request may get in `REQUEST_WINDOW_MS`. */
export const REQUEST_CAP = 10
const REQUEST_WINDOW_MS = 86_400_000
/** A gate whose off note was never recorded is retried after this long (a crash mid-post). */
const PENDING_NOTE_MS = 10 * 60_000
/** Closed gates are dropped after this long. */
const CLOSED_KEEP_MS = 30 * 86_400_000

/** How long a finished background translation of the review texts keeps others from starting. */
const TRANSLATION_KEEP_SECONDS = 3600

const translationTasks = new WeakMap<object, ReturnType<typeof kvTasks<{ locale: string }>>>()

/**
 * Translates the review's fixed texts into `locale` in the background with `repo`'s automatic
 * agent (one `fast` call for the missing texts, validated and stored like a review's own
 * translation), at most once an hour per locale across processes. Never blocks or throws.
 */
function queueReviewTranslation(
  deps: Pick<ServerDeps, 'store' | 'now' | 'automaticAgentFor' | 'onBackground'>,
  repo: RepoRef,
  locale: string,
): void {
  const kv = deps.store.kv
  if (!kv || locale === 'en' || !deps.automaticAgentFor) return
  const automaticAgentFor = deps.automaticAgentFor
  let tasks = translationTasks.get(kv)
  if (!tasks) {
    tasks = kvTasks({
      kv,
      schema: z.object({ locale: z.string() }),
      now: deps.now,
      ...(deps.onBackground && { onBackground: deps.onBackground }),
    })
    translationTasks.set(kv, tasks)
  }
  const started = tasks.start(`review-messages:translate:${locale}`, async () => {
    const agent = await automaticAgentFor(repo, 'agent:translate')
    if (!agent) throw new Error('no AI provider for translations')
    await resolveMessages({
      catalog: reviewMessageCatalog,
      locale,
      store: kvMessageStore(kv),
      translator: agentTranslator({ agent }),
      now: deps.now,
    })
    return { result: { locale }, keepSeconds: TRANSLATION_KEEP_SECONDS }
  })
  const guarded = started.catch(() => undefined)
  deps.onBackground?.(guarded)
}

/**
 * The review's fixed texts for notes the server posts on `repo`'s merge requests, in the language
 * a review would use (the `analyzers.review` language, else the description's), from stored
 * translations only: never an AI call on the event path. Missing translations are queued
 * (`queueReviewTranslation`); English until they exist.
 */
export async function serverReviewMessages(
  deps: Pick<ServerDeps, 'store' | 'config'> &
    Partial<Pick<ServerDeps, 'now' | 'automaticAgentFor' | 'onBackground'>>,
  repo: RepoRef,
  description: string,
): Promise<ReviewMessages> {
  const kv = deps.store.kv
  if (!kv) return englishReviewMessages
  const scoped = await scopedAnalyzerOptions(deps.config, deps.store, {
    analyzer: 'review',
    repo,
  }).catch(() => undefined)
  const language = typeof scoped?.language === 'string' ? scoped.language : undefined
  const locale = reviewLocale(language, description)
  const messages = await resolveMessages({
    catalog: reviewMessageCatalog,
    locale,
    store: kvMessageStore(kv),
  })
  if (locale !== 'en' && deps.now) queueReviewTranslation({ ...deps, now: deps.now }, repo, locale)
  return messages
}

const botOf = (deps: Pick<ServerDeps, 'config'>, repo: RepoRef) =>
  deps.config.jobs.botUsernames?.[repo.forge]

const offLevel = (gate: ReviewGate): 'repository' | 'personal' | 'merge-request' =>
  gate.optedOutAt || gate.level === 'merge-request'
    ? 'merge-request'
    : gate.level === 'personal'
      ? 'personal'
      : 'repository'

async function actionContext(
  deps: Pick<ServerDeps, 'store' | 'vault' | 'config' | 'now'>,
  repo: RepoRef,
  mergeRequest: number,
  messages: ReviewMessages,
): Promise<ReviewActionContext | undefined> {
  const publicUrl = publicUrlOfConfig(deps)
  const secret = publicUrl ? await signingSecretOf(deps) : undefined
  if (!publicUrl || !secret) return undefined
  return { publicUrl, secret, repo, mergeRequest, now: deps.now(), messages }
}

/**
 * Posts the single "automatic review is off" note on merge request `mr`, with the Start review
 * button when the panel address and a signing secret are known. The gate row is inserted first,
 * so only one caller (webhook or polling, any process) ever posts; a failed post removes it so the
 * next event retries. Returns whether this call posted the note.
 */
export async function ensureOffNote(
  deps: ServerDeps,
  repo: RepoRef,
  mr: Pick<MergeRequest, 'id' | 'description'>,
  mode: Extract<ReviewMode, { mode: 'off' }>,
): Promise<boolean> {
  const gates = deps.store.reviewGates
  const existing = await gates.get(repo, mr.id)
  if (existing) {
    const pending =
      existing.noteId === undefined &&
      existing.level !== 'no-offer' &&
      existing.optedOutAt === undefined &&
      existing.requestedAt === undefined &&
      existing.requests === 0 &&
      deps.now().getTime() - Date.parse(existing.createdAt) > PENDING_NOTE_MS
    if (!pending) return false
    await gates.remove(repo, mr.id)
  }
  const forge = deps.config.forges[repo.forge]?.create()
  if (!forge?.postMergeRequestNote) return false
  const at = deps.now().toISOString()
  const gate: ReviewGate = {
    repo,
    mergeRequest: mr.id,
    level: mode.level,
    requests: 0,
    createdAt: at,
    updatedAt: at,
  }
  if (!(await gates.create(gate))) return false
  try {
    const messages = await serverReviewMessages(deps, repo, mr.description)
    const context = await actionContext(deps, repo, mr.id, messages)
    const bot = botOf(deps, repo)
    const body = offNote(
      {
        level: mode.level,
        ...(mode.reason && { reason: mode.reason }),
        ...(bot && { bot }),
        ...(context && {
          actions: {
            kind: 'start',
            markdown: startReviewActions({
              ...context,
              personal: mode.level === 'personal',
              ...(bot && { bot }),
            }),
          },
        }),
      },
      messages,
    )
    const posted = await forge.postMergeRequestNote(repo.path, mr.id, body)
    await updateGate(deps, repo, mr.id, (current) => ({
      ...current,
      noteId: String(posted.noteId),
    }))
    if (forge.addNoteMark)
      await forge.addNoteMark(repo.path, mr.id, posted.noteId, 'seen').catch(() => undefined)
    return true
  } catch (error) {
    await gates.remove(repo, mr.id)
    throw error
  }
}

/** What `requestReview` did. */
export type RequestOutcome =
  | { status: 'queued'; jobs: string[]; mode: ReviewMode }
  | { status: 'already'; mode: ReviewMode }
  | { status: 'capped'; count: number; mode: ReviewMode }
  | { status: 'refused'; reason: string; mode: ReviewMode }

const isActiveReviewOf = (job: Job, mergeRequest: number) =>
  job.options.mergeRequest === mergeRequest && job.options.replies !== true

/** Writes `change(gate)` with a compare-and-set on `updatedAt`, re-reading once when it lost. */
async function updateGate(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  repo: RepoRef,
  mergeRequest: number,
  change: (gate: ReviewGate, at: string) => ReviewGate | undefined,
): Promise<ReviewGate | undefined> {
  for (let attempt = 0; attempt < 3; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- retries of one compare-and-set
    const current = await deps.store.reviewGates.get(repo, mergeRequest)
    if (!current) return undefined
    let at = deps.now().toISOString()
    if (at <= current.updatedAt) at = new Date(Date.parse(current.updatedAt) + 1).toISOString()
    const next = change(current, at)
    if (!next) return current
    // oxlint-disable-next-line no-await-in-loop -- retries of one compare-and-set
    if (await deps.store.reviewGates.update({ ...next, updatedAt: at }, current.updatedAt))
      return { ...next, updatedAt: at }
  }
  return undefined
}

/** The gate of merge request `iid`, created at `level` when it has none. */
async function gateFor(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  repo: RepoRef,
  iid: number,
  level: ReviewGateLevel,
): Promise<ReviewGate | undefined> {
  const existing = await deps.store.reviewGates.get(repo, iid)
  if (existing) return existing
  const at = deps.now().toISOString()
  await deps.store.reviewGates.create({
    repo,
    mergeRequest: iid,
    level,
    requests: 0,
    createdAt: at,
    updatedAt: at,
  })
  return deps.store.reviewGates.get(repo, iid)
}

/**
 * Queues one review of the current head of merge request `iid` because someone asked: by
 * mentioning the bot, a command, the Start review button or MCP. Where automatic review is off the
 * request is recorded on the merge request's gate (level `no-offer` in a repository that offers
 * nothing on its own), at most `REQUEST_CAP` times in 24 hours; an off note, where there is one,
 * then says the review started. A review of the merge request already queued or running is not
 * queued again.
 */
export async function requestReview(
  deps: ServerDeps,
  repo: RepoRef,
  iid: number,
  input: {
    via: ReviewRequestVia
    by: string
    head?: string
    /** Extra review options, e.g. from command arguments. */
    options?: Record<string, unknown>
    /** Who the audit log names; by default the forge account `by`. */
    actor?: AuditActor
  },
): Promise<RequestOutcome> {
  const forge = deps.config.forges[repo.forge]?.create()
  const mr = await forge?.getMergeRequest?.(repo.path, iid).catch(() => undefined)
  const mode = await reviewModeFor(deps, repo, { id: iid, authorId: mr?.authorId })
  if (mr && mr.state !== 'open')
    return { status: 'refused', mode, reason: `the merge request is ${mr.state}` }
  const analyzer = reviewAnalyzerOf(deps.config)
  const active = await deps.store.jobs.list({
    status: ['queued', 'running'],
    repo,
    analyzer,
    limit: 500,
  })
  if (active.some((job) => isActiveReviewOf(job, iid))) return { status: 'already', mode }

  const head = input.head ?? mr?.headSha
  let gate: ReviewGate | undefined
  if (mode.mode !== 'automatic') {
    const level: ReviewGateLevel = mode.offer ? mode.level : 'no-offer'
    const created = await gateFor(deps, repo, iid, level)
    if (!created) return { status: 'refused', mode, reason: 'the request could not be recorded' }
    let capped = 0
    gate = await updateGate(deps, repo, iid, (current, at) => {
      const fresh =
        current.requestsSince !== undefined &&
        Date.parse(at) - Date.parse(current.requestsSince) < REQUEST_WINDOW_MS
      const count = fresh ? current.requests : 0
      if (count >= REQUEST_CAP) {
        capped = count
        return undefined
      }
      return {
        ...current,
        requestedAt: at,
        requestedBy: input.by,
        requestedVia: input.via,
        ...(head ? { requestedHead: head } : {}),
        requests: count + 1,
        requestsSince: fresh && current.requestsSince ? current.requestsSince : at,
      }
    })
    if (capped) return { status: 'capped', count: capped, mode }
    if (!gate) return { status: 'refused', mode, reason: 'the request could not be recorded' }
  }

  const job = await deps.store.jobs.enqueue({
    analyzer,
    repo,
    ...(head ? { ref: head } : {}),
    options: { ...input.options, mergeRequest: iid, request: { via: input.via, by: input.by } },
    trigger: 'command',
    createdAt: gate?.requestedAt ?? deps.now().toISOString(),
    reason: `review requested by ${input.by} (${input.via})`,
  })
  noteReviewJob(deps, job)

  if (gate?.noteId && forge?.updateMergeRequestNote) {
    const messages = await serverReviewMessages(deps, repo, mr?.description ?? '')
    const context = await actionContext(deps, repo, iid, messages)
    if (context) {
      const mcpUrl = await mcpPromoUrl(deps, repo, mr).catch(() => undefined)
      const bot = botOf(deps, repo)
      const body = offNote(
        {
          level: offLevel(gate),
          ...(bot && { bot }),
          actions: {
            kind: 'review',
            markdown: startedActions({
              ...context,
              ...(input.via !== 'button' && { by: input.by }),
              ...(mcpUrl && { mcpUrl }),
            }),
          },
        },
        messages,
      )
      await forge
        .updateMergeRequestNote(repo.path, iid, Number(gate.noteId), body)
        .catch(() => undefined)
    }
  }
  await appendAudit(deps.store, {
    at: deps.now().toISOString(),
    actor:
      input.actor ??
      (input.via === 'button'
        ? { id: 'review-link', name: 'review-link', provider: 'link' }
        : { id: `${repo.forge}:${input.by}`, name: input.by, provider: repo.forge }),
    via: input.via === 'mcp' || input.via === 'button' ? 'api' : 'webhook',
    action: 'review.request',
    target: { type: 'merge_request', id: String(iid), repo: repoKey(repo) },
    outcome: 'ok',
    details: {
      via: input.via,
      by: input.by,
      jobs: [job.id],
      mode: mode.mode === 'off' ? `off (${levelText(mode.level)})` : mode.mode,
    },
  })
  return { status: 'queued', jobs: [job.id], mode }
}

/**
 * The summary notes of merge request `iid` with their No auto-review for this MR button swapped
 * for the Auto-review off chip and Turn back on (`off`) or back (`on`). Failures are ignored.
 */
async function syncSummaryButtons(
  deps: ServerDeps,
  repo: RepoRef,
  iid: number,
  state: 'on' | 'off',
  context: ReviewActionContext | undefined,
  chipHref?: string,
): Promise<void> {
  const forge = deps.config.forges[repo.forge]?.create()
  if (!context || !forge?.listDiscussions || !forge.updateMergeRequestNote) return
  const bot = botOf(deps, repo)
  const discussions = await forge.listDiscussions(repo.path, iid).catch(() => [])
  for (const note of discussions.flatMap((discussion) => discussion.notes)) {
    if (!isSummaryNote(note.body) || !isOurNote(note, bot) || typeof note.id !== 'number') continue
    const body = withAutoReviewState(note.body, state, context, chipHref)
    if (body)
      // oxlint-disable-next-line no-await-in-loop -- a merge request has one summary or two
      await forge.updateMergeRequestNote(repo.path, iid, note.id, body).catch(() => undefined)
  }
}

/** The step list of a canceled job, for the step panel of the note that says so. */
const stepsOf = (job: Job | undefined) => job?.progress?.steps ?? []

/** The commit job `job` reviews, when its ref is one. */
const headOf = (job: Job | undefined) =>
  job?.ref && /^[0-9a-f]{7,64}$/.test(job.ref) ? job.ref : undefined

/**
 * Turns automatic review off for merge request `iid` alone (No auto-review for this MR, and Cancel
 * review, which says so in its hint): records the opt-out, cancels its queued and running reviews,
 * swaps the No auto-review button of its summary for the Auto-review off chip with Turn back on,
 * and edits the off note (posting one when the merge request has none): the canceled note with the
 * step panel stopped where the review was when something was canceled, else the off note with
 * Start review, the chip and Turn back on. Start review still works.
 */
export async function cancelReview(
  deps: ServerDeps,
  repo: RepoRef,
  iid: number,
): Promise<{ canceled: string[]; already: boolean }> {
  const created = await gateFor(deps, repo, iid, 'merge-request')
  if (!created) throw new Error('the opt-out could not be recorded')
  const already = created.optedOutAt !== undefined
  const gate = already
    ? created
    : await updateGate(deps, repo, iid, (current, at) => ({ ...current, optedOutAt: at }))
  if (!gate) throw new Error('the opt-out could not be recorded')
  const analyzer = reviewAnalyzerOf(deps.config)
  const at = deps.now().toISOString()
  const active = await deps.store.jobs.list({
    status: ['queued', 'running'],
    repo,
    analyzer,
    limit: 500,
  })
  const canceled: string[] = []
  const running = active.filter((each) => isActiveReviewOf(each, iid))
  for (const job of running) {
    // oxlint-disable-next-line no-await-in-loop -- a merge request has a job or two
    await deps.store.jobs.cancel(job.id, at)
    canceled.push(job.id)
  }
  if (already && canceled.length === 0) return { canceled, already }

  const forge = deps.config.forges[repo.forge]?.create()
  const mr = await forge?.getMergeRequest?.(repo.path, iid).catch(() => undefined)
  const messages = await serverReviewMessages(deps, repo, mr?.description ?? '')
  const context = await actionContext(deps, repo, iid, messages)
  const bot = botOf(deps, repo)
  const stopped = running.find((job) => job.status === 'running') ?? running[0]
  const steps = stepsOf(stopped)
  const head = headOf(stopped)
  const body = offNote(
    {
      level: 'merge-request',
      ...(bot && { bot }),
      ...(context &&
        (canceled.length
          ? {
              actions: {
                kind: 'review' as const,
                markdown: canceledActions({
                  ...context,
                  steps,
                  ...(head && { head }),
                  ...(stopped && { run: stopped.id }),
                  ...(bot && { bot }),
                }),
              },
            }
          : {
              actions: {
                kind: 'start' as const,
                markdown: startReviewActions({ ...context, optedOut: true, ...(bot && { bot }) }),
              },
            })),
    },
    messages,
  )
  let noteId = gate.noteId
  if (gate.noteId && forge?.updateMergeRequestNote)
    await forge.updateMergeRequestNote(repo.path, iid, Number(gate.noteId), body).catch(() => {})
  else if (!gate.noteId && gate.level !== 'no-offer' && forge?.postMergeRequestNote) {
    const posted = await forge.postMergeRequestNote(repo.path, iid, body).catch(() => undefined)
    if (posted) {
      noteId = String(posted.noteId)
      await updateGate(deps, repo, iid, (current) =>
        current.noteId ? undefined : { ...current, noteId: String(posted.noteId) },
      )
    }
  }
  const chipHref = noteId && mr?.webUrl ? `${mr.webUrl}#note_${noteId}` : undefined
  if (!already) await syncSummaryButtons(deps, repo, iid, 'off', context, chipHref)
  await appendAudit(deps.store, {
    at,
    actor: { id: 'review-link', name: 'review-link', provider: 'link' },
    via: 'api',
    action: 'review.cancel',
    target: { type: 'merge_request', id: String(iid), repo: repoKey(repo) },
    outcome: 'ok',
    details: { canceled },
  })
  return { canceled, already }
}

/**
 * Turns automatic review back on for merge request `iid` (Turn back on): clears the opt-out, puts
 * the No auto-review button back into its summary and edits the off note to say new commits start
 * a review again, with Start review and No auto-review for this MR, or, when the repository or the author's preference still keeps
 * automatic review off, to the off note with Start review. `already` when it was not turned off.
 */
export async function resumeReview(
  deps: ServerDeps,
  repo: RepoRef,
  iid: number,
): Promise<{ already: boolean }> {
  const current = await deps.store.reviewGates.get(repo, iid)
  if (!current?.optedOutAt) return { already: true }
  const gate = await updateGate(deps, repo, iid, (each) => {
    if (!each.optedOutAt) return undefined
    const { optedOutAt: _off, ...rest } = each
    return rest
  })
  if (!gate) throw new Error('the change could not be recorded')
  const forge = deps.config.forges[repo.forge]?.create()
  const mr = await forge?.getMergeRequest?.(repo.path, iid).catch(() => undefined)
  const messages = await serverReviewMessages(deps, repo, mr?.description ?? '')
  const context = await actionContext(deps, repo, iid, messages)
  if (gate.noteId && forge?.updateMergeRequestNote) {
    const mode = await reviewModeFor(deps, repo, { id: iid, authorId: mr?.authorId })
    const bot = botOf(deps, repo)
    const body =
      mode.mode === 'off' && gate.level !== 'merge-request'
        ? offNote(
            {
              level: offLevel(gate),
              ...(mode.reason && { reason: mode.reason }),
              ...(bot && { bot }),
              ...(context && {
                actions: {
                  kind: 'start' as const,
                  markdown: startReviewActions({
                    ...context,
                    personal: gate.level === 'personal',
                    ...(bot && { bot }),
                  }),
                },
              }),
            },
            messages,
          )
        : offNote(
            {
              level: 'merge-request',
              actions: {
                kind: 'review',
                markdown: context
                  ? resumedActions({ ...context, ...(bot && { bot }) })
                  : messages.t('off.resumed'),
              },
            },
            messages,
          )
    await forge.updateMergeRequestNote(repo.path, iid, Number(gate.noteId), body).catch(() => {})
  }
  await syncSummaryButtons(deps, repo, iid, 'on', context)
  await appendAudit(deps.store, {
    at: deps.now().toISOString(),
    actor: { id: 'review-link', name: 'review-link', provider: 'link' },
    via: 'api',
    action: 'review.resume',
    target: { type: 'merge_request', id: String(iid), repo: repoKey(repo) },
    outcome: 'ok',
  })
  return { already: false }
}

/**
 * Whether the off note of `gate` follows job `job`: it was requested after the note was posted and
 * after any opt-out, so a review started with Start review once automatic review was turned off
 * still edits the note it started from.
 */
const followsJob = (
  gate: ReviewGate | undefined,
  job: Job,
): gate is ReviewGate & {
  noteId: string
  requestedAt: string
} =>
  Boolean(
    gate?.noteId &&
    gate.requestedAt &&
    gate.requestedAt <= job.createdAt &&
    (!gate.optedOutAt || gate.optedOutAt < gate.requestedAt),
  )

/**
 * Edits the started note of a requested review once job `job` ended: says when it finished,
 * failed or was stopped, shows that run's live status image and the step panel in its final
 * state, and keeps the buttons of the merge request's off state (Start review, and Turn back on or
 * the settings buttons). Only for review jobs requested after the merge request's off note was
 * posted and after any opt-out; a failure to edit is ignored.
 */
export async function noteReviewEnded(deps: ServerDeps, job: Job): Promise<void> {
  if (job.analyzer !== reviewAnalyzerOf(deps.config) || job.options.replies === true) return
  const iid = typeof job.options.mergeRequest === 'number' ? job.options.mergeRequest : undefined
  const request = job.options.request
  if (iid === undefined || typeof request !== 'object' || request === null) return
  const end: ReviewEnd | undefined =
    job.status === 'succeeded'
      ? 'done'
      : job.status === 'canceled'
        ? 'canceled'
        : job.status === 'failed' || job.status === 'blocked'
          ? 'failed'
          : undefined
  if (!end) return
  const gate = await deps.store.reviewGates.get(job.repo, iid)
  if (!followsJob(gate, job)) return
  const forge = deps.config.forges[job.repo.forge]?.create()
  if (!forge?.updateMergeRequestNote) return
  const mr = await forge.getMergeRequest?.(job.repo.path, iid).catch(() => undefined)
  const messages = await serverReviewMessages(deps, job.repo, mr?.description ?? '')
  const context = await actionContext(deps, job.repo, iid, messages)
  if (!context) return
  const bot = botOf(deps, job.repo)
  const head = headOf(job)
  const body = offNote(
    {
      level: offLevel(gate),
      ...(bot && { bot }),
      actions: {
        kind: 'review',
        markdown: finishedActions({
          ...context,
          end,
          steps: stepsOf(job),
          ...(head && { head }),
          run: job.id,
          ...(bot && { bot }),
          optedOut: offLevel(gate) === 'merge-request',
          personal: offLevel(gate) === 'personal',
        }),
      },
    },
    messages,
  )
  await forge
    .updateMergeRequestNote(job.repo.path, iid, Number(gate.noteId), body)
    .catch(() => undefined)
}

const shownSteps = new Map<string, string>()

/**
 * Edits the started note of a requested review as its job moves through its stages: the step
 * panel follows `progress.steps` and the minutes left, the live status image gets a new URL
 * version, the rest of the note stays as `requestReview` wrote it. Only when the steps, the whole
 * minutes left, the findings, the agents or the minute of the report changed (at most about once
 * a minute while a stage runs); failures are ignored.
 */
export async function noteReviewProgress(
  deps: ServerDeps,
  job: Job,
  progress: JobProgress,
): Promise<void> {
  if (job.analyzer !== reviewAnalyzerOf(deps.config) || job.options.replies === true) return
  const iid = typeof job.options.mergeRequest === 'number' ? job.options.mergeRequest : undefined
  const request = job.options.request
  if (iid === undefined || typeof request !== 'object' || request === null) return
  const steps = stepRow(progress.steps)
  const tick = Math.floor(Date.parse(progress.updatedAt) / 60_000) || 0
  const row = steps
    ? [
        steps,
        progress.minutesLeft !== undefined
          ? `~${Math.max(1, Math.round(progress.minutesLeft))}`
          : '',
        progress.findings ?? '',
        progress.agents ? `${progress.agents.running}/${progress.agents.total}` : '',
        `@${tick}`,
      ].join(' ')
    : ''
  if (!row || shownSteps.get(job.id) === row) return
  shownSteps.set(job.id, row)
  if (shownSteps.size > 200) shownSteps.delete(shownSteps.keys().next().value ?? '')
  const gate = await deps.store.reviewGates.get(job.repo, iid)
  if (!followsJob(gate, job)) return
  const forge = deps.config.forges[job.repo.forge]?.create()
  if (!forge?.updateMergeRequestNote) return
  const mr = await forge.getMergeRequest?.(job.repo.path, iid).catch(() => undefined)
  const messages = await serverReviewMessages(deps, job.repo, mr?.description ?? '')
  const context = await actionContext(deps, job.repo, iid, messages)
  if (!context) return
  const by = 'by' in request && typeof request.by === 'string' ? request.by : undefined
  const via = 'via' in request && typeof request.via === 'string' ? request.via : undefined
  const mcpUrl = await mcpPromoUrl(deps, job.repo, mr).catch(() => undefined)
  const body = offNote(
    {
      level: offLevel(gate),
      actions: {
        kind: 'review',
        markdown: startedActions({
          ...context,
          at: new Date(gate.requestedAt),
          ...(via !== 'button' && by && { by }),
          ...(mcpUrl && { mcpUrl }),
          steps: progress.steps,
          ...(progress.minutesLeft !== undefined && { minutesLeft: progress.minutesLeft }),
          ...(progress.findings !== undefined && { findings: progress.findings }),
          ...(progress.agents && { agents: progress.agents }),
          tick,
        }),
      },
    },
    messages,
  )
  await forge
    .updateMergeRequestNote(job.repo.path, iid, Number(gate.noteId), body)
    .catch(() => undefined)
}

/** Marks the gate of a closed or merged merge request; reopening clears it. */
export async function noteGateState(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  repo: RepoRef,
  iid: number,
  state: MergeRequest['state'],
): Promise<void> {
  const closed = state === 'closed' || state === 'merged'
  await updateGate(deps, repo, iid, (current, at) => {
    if (closed === (current.closedAt !== undefined)) return undefined
    if (closed) return { ...current, closedAt: at }
    const { closedAt: _closed, ...open } = current
    return open
  })
}

/** Drops gates of merge requests closed more than 30 days ago; the leader runs it daily. */
export async function pruneReviewGates(deps: Pick<ServerDeps, 'store' | 'now'>): Promise<number> {
  return deps.store.reviewGates.prune(new Date(deps.now().getTime() - CLOSED_KEEP_MS).toISOString())
}
