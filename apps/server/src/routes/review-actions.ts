import {
  commentFinding,
  countByGroup,
  dismissedFindingBody,
  englishReviewMessages,
  findingTitle,
  imageFindingsOf,
  isOurNote,
  markerOf,
  replaceActions,
  type ReviewData,
  reviewDataSchema,
  ruleOfComment,
} from '@holtkeeper/review'
import {
  type ReviewState,
  type TimeBand,
  actionPage,
  buttonBadge,
  countButtonBadge,
  countersBadge,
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
import { cancelReview, requestReview, serverReviewMessages } from '../review-gate.ts'
import { reviewAnalyzerOf } from '../review-mode.ts'
import { addProposal } from '../review-proposals.ts'
import { repoRefOf } from '../review-rules.ts'

const COUNTS_FILE = /^(\d{1,4})-(\d{1,4})(?:-(\d{1,4}))?\.svg$/
const RULE_LINE = /^Rule: (.+)$/m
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

const STATIC_CACHE = 'public, max-age=86400'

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
 * agents and findings (never cached). Every badge and button is drawn in English whatever the
 * review language; a `?lang=` left on images posted by older versions is ignored. The action page
 * speaks the review language. Tokens are signed with the server's action secret.
 */
/** Must fix and Should fix findings a finished review posted, image findings of a first review included. */
const findingCount = (data: ReviewData) => {
  const counts = countByGroup([
    ...data.comments.filter((each) => each.posted),
    ...(data.previousHead ? [] : imageFindingsOf(data.assets)),
  ])
  return counts.mustFix + counts.shouldFix
}

export function reviewActionRoutes(deps: ServerDeps) {
  const { store, config, now } = deps
  const app = new Hono<Env>()
  const secretOf = actionSecret(deps)
  const { t } = englishReviewMessages

  app.get('/badge/dismiss.svg', () =>
    svg(buttonBadge({ label: t('finding.dismiss'), icon: 'dismiss' }), STATIC_CACHE),
  )

  app.get('/badge/button/:file', (c) => {
    const name = c.req.param('file').replace(/\.svg$/, '')
    if (!isButton(name)) return c.text('not found', 404)
    const { label, icon, tone } = BUTTONS[name]
    return svg(buttonBadge({ label: t(label), icon, tone }), STATIC_CACHE)
  })

  app.get('/badge/release/:version/:file', (c) => {
    const version = c.req.param('version')
    const match = RELEASE_FILE.exec(c.req.param('file'))
    if (!match || !VERSION.test(version)) return c.text('not found', 404)
    const mergeRequests = Number(match[1])
    const tasks = Number(match[2])
    const reviewed = Number(match[3])
    const ok = mergeRequests > 0 && reviewed === mergeRequests
    return svg(
      releaseBadge({
        label: t('release.badge.label'),
        version,
        counts: t('release.badge.counts', { mergeRequests, tasks }),
        status: ok
          ? t('release.badge.allReviewed')
          : t('release.badge.someReviewed', { reviewed, total: mergeRequests }),
        ok,
      }),
      STATIC_CACHE,
    )
  })

  app.get('/badge/tag/:file', (c) => {
    const tag = c.req.param('file').replace(/\.svg$/, '')
    if (!TAG.test(tag)) return c.text('not found', 404)
    return svg(
      buttonBadge({ label: t('release.createTag', { tag }), icon: 'tag', tone: 'accent' }),
      STATIC_CACHE,
    )
  })

  app.get('/badge/counts/:file', (c) => {
    const match = COUNTS_FILE.exec(c.req.param('file'))
    if (!match) return c.text('not found', 404)
    const images = match[3] === undefined ? 0 : Number(match[3])
    return svg(
      countersBadge({
        counters: [
          { label: t('label.mustFix'), count: Number(match[1]), tone: 'red' },
          { label: t('label.shouldFix'), count: Number(match[2]), tone: 'amber' },
          ...(images
            ? [{ label: t('label.imagesChecked'), count: images, tone: 'green' as const }]
            : []),
        ],
      }),
      STATIC_CACHE,
    )
  })

  app.get('/badge/time/:file', (c) => {
    const match = TIME_FILE.exec(c.req.param('file'))
    const band = match?.[2]
    if (!match || !band || !isBand(band)) return c.text('not found', 404)
    return svg(timeBadge({ minutes: Number(match[1]), band }), STATIC_CACHE)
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
        ? findingCount(data.data)
        : 0
    const agents = running
      ? job.progress?.agents
      : data.success && data.data.agents
        ? { running: 0, total: data.data.agents }
        : undefined
    const images = !running && data.success ? (data.data.assetsChecked ?? 0) : 0
    return svg(
      statusBadge({
        state: stateOf(job),
        agentsRunning: agents?.running ?? 0,
        agentsTotal: agents?.total ?? 0,
        elapsedMs: started === undefined ? 0 : Math.max(0, ended - started),
        findings,
        ...(images && { images }),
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
    return svg(
      countButtonBadge({
        label: t('finding.viewSuggestions'),
        count: open.length,
        countLabel: t('finding.waiting', { count: open.length }),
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
        const rule = RULE_LINE.exec(note.body)?.[1]?.trim()
        const block = dismissedBlock({ publicUrl, secret, repo, messages, ...(rule && { rule }) })
        await forge.updateMergeRequestNote?.(
          repo.path,
          payload.mr,
          note.id,
          commentFinding(note.body)
            ? dismissedFindingBody(note.body, block)
            : replaceActions(note.body, block),
        )
      }
      const title = findingTitle(note.body)
      const found = commentFinding(note.body)
      const bot = config.jobs.botUsernames?.[repo.forge]
      const replies = thread.notes
        .slice(1)
        .filter((each) => !each.system && !isOurNote(each, bot))
        .map((each) => each.body.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
      const excerpt = replies.join(' / ').slice(0, 500)
      const at = now().toISOString()
      const rule = ruleOfComment(note.body)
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
            ...(rule && { rule }),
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
