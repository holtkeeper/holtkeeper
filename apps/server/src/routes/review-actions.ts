import {
  type ReviewMessageKey,
  type ReviewMessages,
  commentFinding,
  englishReviewMessages,
  humanTimeTexts,
  isOurNote,
  markerOf,
  replaceActions,
  reviewDataSchema,
} from '@holtkeeper/review'
import {
  type ReviewState,
  type TimeBand,
  actionPage,
  buttonBadge,
  countButtonBadge,
  releaseBadge,
  statusBadge,
  timeBadge,
  verifyAction,
} from '@holtkeeper/review-ui'
import type { Job } from '@holtkeeper/store'
import { Hono } from 'hono'

import { revokeApproval } from '../auto-approve.ts'
import { type Env, type ServerDeps, publicUrlOf } from '../context.ts'
import {
  BUTTONS,
  actionSecret,
  dismissedBlock,
  verifyBadgeToken,
  verifyReviewBadgeToken,
} from '../review-actions.ts'
import {
  cancelReview,
  requestReview,
  serverReviewMessages,
  storedReviewMessages,
} from '../review-gate.ts'
import { reviewAnalyzerOf } from '../review-mode.ts'
import { addProposal } from '../review-proposals.ts'
import { repoRefOf } from '../review-rules.ts'

const TITLE = /— \*\*(.+?)\*\*/
const RELEASE_FILE = /^(\d{1,4})-(\d{1,4})-(\d{1,4})\.svg$/
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const TAG = /^[\w.\-/@+]{1,64}$/
const ACTOR = 'review-link'

const isButton = (name: string): name is keyof typeof BUTTONS => Object.hasOwn(BUTTONS, name)

const RUNNING_STATES: Record<string, ReviewState> = {
  prepare: 'preparing',
  review: 'reviewing',
  cross: 'reviewing',
  verify: 'verifying',
  post: 'posting',
}

const STATE_KEYS = {
  queued: 'status.queued',
  preparing: 'status.preparing',
  reviewing: 'status.reviewing',
  verifying: 'status.verifying',
  posting: 'status.posting',
  done: 'status.done',
  failed: 'status.failed',
  canceled: 'status.canceled',
} as const satisfies Record<ReviewState, ReviewMessageKey>

const runningState = (job: Job): ReviewState =>
  RUNNING_STATES[job.progress?.steps.find((step) => step.status === 'running')?.id ?? ''] ??
  'reviewing'

const stateOf = (job: Job | undefined): ReviewState =>
  !job
    ? 'queued'
    : job.status === 'running'
      ? runningState(job)
      : job.status === 'succeeded'
        ? 'done'
        : job.status === 'canceled'
          ? 'canceled'
          : job.status === 'queued'
            ? 'queued'
            : 'failed'

const TIME_FILE = /^(\d{1,4})-(quick|medium|long|split)\.svg$/

const isBand = (value: string): value is TimeBand =>
  value === 'quick' || value === 'medium' || value === 'long' || value === 'split'

/**
 * A day for English badges and translated ones; five minutes while `key` still waits for its
 * translation, so the badge switches language soon after it is stored.
 */
const staticCache = (messages: ReviewMessages, key: ReviewMessageKey) =>
  messages.locale === 'en' || messages.t(key) !== englishReviewMessages.t(key)
    ? 'public, max-age=86400'
    : 'public, max-age=300'

const svg = (body: string, cache: string) =>
  new Response(body, {
    headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': cache },
  })

/**
 * Public routes the bot's merge request comments link to, outside `/api` and without sign-in:
 * `GET /badge/dismiss.svg` (static button), `GET /badge/suggestions/<token>.svg` (open REVIEW.md
 * suggestions of the one repository the signed token names, never cached), `GET /act/<token>`
 * (a page that posts the token; GET never acts) and `POST /act` (runs a signed action: `dismiss`
 * resolves the finding's thread, replaces its buttons with the dismissed note and adds a REVIEW.md
 * suggestion, once per finding; `review` requests a review of the merge request (`requestReview`,
 * capped per merge request); `cancel` turns automatic review off for the merge request and cancels
 * its running review (`cancelReview`); `unapprove` takes back Holtkeeper's auto-approval
 * (`revokeApproval`)). `GET /badge/button/<name>.svg` draws the static review
 * buttons, `GET /badge/time/<minutes>-<band>.svg` the time badge of the human review summary,
 * `GET /badge/release/<version>/<mrs>-<tasks>-<reviewed>.svg` the release overview summary,
 * `GET /badge/tag/<tag>.svg` the Create tag button,
 * `GET /badge/review/<token>.svg` the live status of the merge request's newest review with its
 * agents and findings (never cached). Static badges take `?lang=<locale>` and use the stored
 * translations of the review texts; the action page speaks the review language. Tokens are signed
 * with the server's action secret.
 */
export function reviewActionRoutes(deps: ServerDeps) {
  const { store, config, now } = deps
  const app = new Hono<Env>()
  const secretOf = actionSecret(deps)
  const messagesOf = (lang: string | undefined): Promise<ReviewMessages> =>
    storedReviewMessages(deps, lang)

  app.get('/badge/dismiss.svg', async (c) => {
    const messages = await messagesOf(c.req.query('lang'))
    return svg(
      buttonBadge({ label: messages.t('finding.dismiss'), icon: 'dismiss' }),
      staticCache(messages, 'finding.dismiss'),
    )
  })

  app.get('/badge/button/:file', async (c) => {
    const name = c.req.param('file').replace(/\.svg$/, '')
    if (!isButton(name)) return c.text('not found', 404)
    const messages = await messagesOf(c.req.query('lang'))
    const { label, icon, tone } = BUTTONS[name]
    return svg(buttonBadge({ label: messages.t(label), icon, tone }), staticCache(messages, label))
  })

  app.get('/badge/release/:version/:file', async (c) => {
    const version = c.req.param('version')
    const match = RELEASE_FILE.exec(c.req.param('file'))
    if (!match || !VERSION.test(version)) return c.text('not found', 404)
    const mergeRequests = Number(match[1])
    const tasks = Number(match[2])
    const reviewed = Number(match[3])
    const messages = await messagesOf(c.req.query('lang'))
    const ok = mergeRequests > 0 && reviewed === mergeRequests
    return svg(
      releaseBadge({
        label: messages.t('release.badge.label'),
        version,
        counts: messages.t('release.badge.counts', { mergeRequests, tasks }),
        status: ok
          ? messages.t('release.badge.allReviewed')
          : messages.t('release.badge.someReviewed', { reviewed, total: mergeRequests }),
        ok,
      }),
      staticCache(messages, 'release.badge.label'),
    )
  })

  app.get('/badge/tag/:file', async (c) => {
    const tag = c.req.param('file').replace(/\.svg$/, '')
    if (!TAG.test(tag)) return c.text('not found', 404)
    const messages = await messagesOf(c.req.query('lang'))
    return svg(
      buttonBadge({ label: messages.t('release.createTag', { tag }), icon: 'tag', tone: 'accent' }),
      staticCache(messages, 'release.createTag'),
    )
  })

  app.get('/badge/time/:file', async (c) => {
    const match = TIME_FILE.exec(c.req.param('file'))
    const band = match?.[2]
    if (!match || !band || !isBand(band)) return c.text('not found', 404)
    const minutes = Number(match[1])
    const messages = await messagesOf(c.req.query('lang'))
    const texts = humanTimeTexts({ minutes, band }, messages)
    return svg(
      timeBadge({ minutes, band, headline: texts.headline, bandLabel: texts.band }),
      staticCache(messages, 'human.time'),
    )
  })

  app.get('/badge/review/:file', async (c) => {
    const secret = await secretOf()
    const token = c.req.param('file').replace(/\.svg$/, '')
    const target = secret ? verifyReviewBadgeToken(secret, token) : undefined
    const repo = target && repoRefOf(target.repo)
    if (!target || !repo) return c.text('not found', 404)
    const jobs = await store.jobs.list({ repo, analyzer: reviewAnalyzerOf(config), limit: 100 })
    const job = jobs.find(
      (each) => each.options.mergeRequest === target.mergeRequest && each.options.replies !== true,
    )
    const started = job?.startedAt ? Date.parse(job.startedAt) : undefined
    const ended = job?.finishedAt ? Date.parse(job.finishedAt) : now().getTime()
    const record = job?.analysisId ? await store.analyses.get(job.analysisId) : undefined
    const data = reviewDataSchema.safeParse(record?.data)
    const running = job?.status === 'running'
    const findings = running
      ? (job.progress?.findings ?? 0)
      : data.success
        ? data.data.comments.filter((each) => each.posted).length
        : 0
    const agents = running ? job.progress?.agents : undefined
    const state = stateOf(job)
    const messages = await messagesOf(c.req.query('lang'))
    const { t } = messages
    const total = agents?.total ?? 0
    const labels =
      messages.locale === 'en'
        ? undefined
        : {
            state: t(STATE_KEYS[state]),
            agents: running
              ? t('status.agentsOf', { running: agents?.running ?? 0, total })
              : t('status.agents', { count: total }),
            findings:
              findings > 0 ? t('status.findings', { count: findings }) : t('status.noFindings'),
          }
    return svg(
      statusBadge({
        state,
        agentsRunning: agents?.running ?? 0,
        agentsTotal: total,
        elapsedMs: started === undefined ? 0 : Math.max(0, ended - started),
        findings,
        ...(labels && { labels }),
      }),
      'no-cache, no-store, must-revalidate',
    )
  })

  app.get('/badge/suggestions/:file', async (c) => {
    const secret = await secretOf()
    const token = c.req.param('file').replace(/\.svg$/, '')
    const repo = secret ? verifyBadgeToken(secret, token) : undefined
    if (!repo) return c.text('not found', 404)
    const open = await store.reviewRules.proposals({ repo, status: ['open'], limit: 1000 })
    const messages = await messagesOf(c.req.query('lang'))
    return svg(
      countButtonBadge({
        label: messages.t('finding.viewSuggestions'),
        count: open.length,
        countLabel: messages.t('finding.waiting', { count: open.length }),
      }),
      'no-cache, no-store, must-revalidate',
    )
  })

  /** The note a used action link returns to: the finding's comment, else the off note. */
  const returnNote = async (
    action: string,
    repo: { forge: string; path: string },
    mergeRequest: number,
    finding: string | undefined,
  ): Promise<number | undefined> => {
    if (action === 'dismiss') {
      const forge = config.forges[repo.forge]?.create()
      if (!finding || !forge?.listDiscussions) return undefined
      const discussions = await forge.listDiscussions(repo.path, mergeRequest).catch(() => [])
      const first = discussions
        .map((discussion) => discussion.notes[0])
        .find((each) => each !== undefined && markerOf(each.body) === finding)
      return typeof first?.id === 'number' ? first.id : undefined
    }
    const gate = await store.reviewGates.get(repo, mergeRequest)
    return gate?.noteId ? Number(gate.noteId) : undefined
  }

  app.get('/act/:token', async (c) => {
    const secret = await secretOf()
    const token = c.req.param('token')
    const verified = secret ? verifyAction(secret, token, now().getTime()) : undefined
    if (!verified?.ok) return c.text('This link is invalid or has expired.', 400)
    const { payload } = verified
    const forge = config.forges[payload.forge]?.create()
    const mergeRequest = await forge
      ?.getMergeRequest?.(payload.repo, payload.mr)
      .catch(() => undefined)
    const returnUrl = mergeRequest?.webUrl ?? publicUrlOf(deps, c)
    const repo = { forge: payload.forge, path: payload.repo }
    const note =
      payload.note ?? (await returnNote(payload.action, repo, payload.mr, payload.finding))
    const messages = await serverReviewMessages(deps, repo, mergeRequest?.description ?? '')
    c.header('cache-control', 'no-store')
    c.header('x-robots-tag', 'noindex')
    const texts =
      payload.action === 'review'
        ? {
            label: messages.t('button.startReview'),
            successText: messages.t('action.reviewStarted'),
          }
        : payload.action === 'cancel'
          ? {
              label: messages.t('button.noAutoReview'),
              successText: messages.t('action.autoReviewOff'),
            }
          : payload.action === 'unapprove'
            ? {
                label: messages.t('button.revokeApproval'),
                successText: messages.t('action.approvalRevoked'),
              }
            : { label: messages.t('finding.dismiss'), successText: messages.t('action.dismissed') }
    return c.html(
      actionPage({
        token,
        postUrl: '/act',
        returnUrl,
        ...(note !== undefined && Number.isInteger(note) && { note }),
        ...texts,
        failedText: messages.t('action.failed'),
        backLabel: messages.t('action.back'),
        lang: messages.locale,
      }),
    )
  })

  app.post('/act', async (c) => {
    const secret = await secretOf()
    const form = await c.req.parseBody().catch(() => undefined)
    const token = typeof form?.['token'] === 'string' ? form['token'] : ''
    const verified = secret ? verifyAction(secret, token, now().getTime()) : undefined
    if (!verified?.ok) return c.json({ error: 'invalid or expired link' }, 400)
    const { payload } = verified
    if (payload.action === 'review' || payload.action === 'cancel') {
      const target = repoRefOf(`${payload.forge}:${payload.repo}`)
      if (!target || !(target.forge in config.forges))
        return c.json({ error: 'unknown repository' }, 404)
      if (payload.action === 'cancel') {
        const done = await cancelReview(deps, target, payload.mr)
        return c.json({ status: done.already ? 'already off' : 'canceled', jobs: done.canceled })
      }
      const outcome = await requestReview(deps, target, payload.mr, { via: 'button', by: 'link' })
      if (outcome.status === 'capped')
        return c.json({ error: 'too many requested reviews today' }, 429)
      if (outcome.status === 'refused') return c.json({ error: outcome.reason }, 409)
      return c.json({
        status: outcome.status,
        ...(outcome.status === 'queued' && { jobs: outcome.jobs }),
      })
    }
    if (payload.action === 'unapprove') {
      const target = repoRefOf(`${payload.forge}:${payload.repo}`)
      if (!target || !(target.forge in config.forges))
        return c.json({ error: 'unknown repository' }, 404)
      const revoked = await revokeApproval(deps, target, payload.mr, 'link', {
        approvedBy: payload.issuedAt,
      })
      return c.json({ status: revoked ? 'revoked' : 'not approved' })
    }
    if (payload.action !== 'dismiss' || !payload.finding)
      return c.json({ error: 'unsupported action' }, 400)
    const repo = repoRefOf(`${payload.forge}:${payload.repo}`)
    const forge = repo && config.forges[repo.forge]?.create()
    if (!repo || !forge?.listDiscussions) return c.json({ error: 'unknown repository' }, 404)
    const discussions = await forge.listDiscussions(repo.path, payload.mr)
    const thread = discussions.find(
      (discussion) => markerOf(discussion.notes[0]?.body ?? '') === payload.finding,
    )
    const note = thread?.notes[0]
    if (!thread || !note) return c.json({ error: 'finding not found' }, 404)
    const key = `review-dismiss:${payload.forge}:${payload.repo}!${payload.mr}#${payload.finding}`
    const first = await store.reviewSignals.claim(key, now().toISOString())
    if (!first) return c.json({ status: 'already dismissed' })
    try {
      if (!thread.resolved) await forge.resolveDiscussion?.(repo.path, payload.mr, thread.id, true)
      const mergeRequest = await forge
        .getMergeRequest?.(repo.path, payload.mr)
        .catch(() => undefined)
      const publicUrl = config.server?.publicUrl?.replace(/\/+$/, '')
      if (publicUrl && secret && typeof note.id === 'number') {
        const messages = await serverReviewMessages(deps, repo, mergeRequest?.description ?? '')
        await forge.updateMergeRequestNote?.(
          repo.path,
          payload.mr,
          note.id,
          replaceActions(note.body, dismissedBlock({ publicUrl, secret, repo, messages })),
        )
      }
      const title = TITLE.exec(note.body)?.[1]?.trim()
      const found = commentFinding(note.body)
      const bot = config.jobs.botUsernames?.[repo.forge]
      const replies = thread.notes
        .slice(1)
        .filter((each) => !each.system && !isOurNote(each, bot))
        .map((each) => each.body.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
      const excerpt = replies.join(' / ').slice(0, 500)
      const at = now().toISOString()
      if (title)
        await addProposal(deps, repo, {
          origin: 'dismissal',
          text: `Do not flag${found ? ` in ${found.category} findings` : ''}: ${title}`,
          ...(found && { category: found.category }),
          evidence: {
            mergeRequest: payload.mr,
            ...(mergeRequest?.webUrl && { noteUrl: `${mergeRequest.webUrl}#note_${note.id}` }),
            findingTitle: title,
            ...(found && { category: found.category }),
            ...(thread.position && { path: thread.position.path }),
            ...(excerpt && { excerpt }),
            at,
          },
        })
      await store.audit?.append({
        at,
        actor: { id: ACTOR, name: ACTOR, provider: 'link' },
        via: 'api',
        action: 'review.finding.dismiss',
        target: {
          type: 'merge-request',
          id: String(payload.mr),
          repo: `${repo.forge}:${repo.path}`,
        },
        outcome: 'ok',
        details: { finding: payload.finding },
      })
    } catch (error) {
      await store.reviewSignals.release(key)
      throw error
    }
    return c.json({ status: 'dismissed' })
  })

  return app
}
