import {
  commentFinding,
  englishReviewMessages,
  markerOf,
  replaceActions,
  reviewDataSchema,
} from '@holtkeeper/review'
import {
  type ReviewState,
  actionPage,
  buttonBadge,
  countButtonBadge,
  statusBadge,
  verifyAction,
} from '@holtkeeper/review-ui'
import type { Job } from '@holtkeeper/store'
import { Hono } from 'hono'

import { type Env, type ServerDeps, publicUrlOf } from '../context.ts'
import {
  BUTTONS,
  actionSecret,
  dismissedBlock,
  verifyBadgeToken,
  verifyReviewBadgeToken,
} from '../review-actions.ts'
import { cancelReview, requestReview } from '../review-gate.ts'
import { reviewAnalyzerOf } from '../review-mode.ts'
import { addProposal } from '../review-proposals.ts'
import { repoRefOf } from '../review-rules.ts'

const TITLE = /— \*\*(.+?)\*\*/
const ACTOR = 'review-link'

const isButton = (name: string): name is keyof typeof BUTTONS => Object.hasOwn(BUTTONS, name)

const stateOf = (job: Job | undefined): ReviewState =>
  !job
    ? 'queued'
    : job.status === 'running'
      ? 'reviewing'
      : job.status === 'succeeded'
        ? 'done'
        : job.status === 'canceled'
          ? 'canceled'
          : job.status === 'queued'
            ? 'queued'
            : 'failed'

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
 * its running review (`cancelReview`)). `GET /badge/button/<name>.svg` draws the static review
 * buttons, `GET /badge/review/<token>.svg` the live status of the merge request's newest review
 * (never cached). Tokens are signed with the server's action secret.
 */
export function reviewActionRoutes(deps: ServerDeps) {
  const { store, config, now } = deps
  const app = new Hono<Env>()
  const secretOf = actionSecret(deps)
  const messages = englishReviewMessages

  app.get('/badge/dismiss.svg', () =>
    svg(
      buttonBadge({ label: messages.t('finding.dismiss'), icon: 'dismiss' }),
      'public, max-age=86400',
    ),
  )

  app.get('/badge/button/:file', (c) => {
    const name = c.req.param('file').replace(/\.svg$/, '')
    if (!isButton(name)) return c.text('not found', 404)
    const { label, icon, tone } = BUTTONS[name]
    return svg(buttonBadge({ label: messages.t(label), icon, tone }), 'public, max-age=86400')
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
    const findings = data.success ? data.data.comments.filter((each) => each.posted).length : 0
    return svg(
      statusBadge({
        state: stateOf(job),
        agentsRunning: 0,
        agentsTotal: 0,
        elapsedMs: started === undefined ? 0 : Math.max(0, ended - started),
        findings,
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
        label: messages.t('finding.viewSuggestions'),
        count: open.length,
        countLabel: `${open.length} waiting`,
      }),
      'no-cache, no-store, must-revalidate',
    )
  })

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
    const gate =
      payload.action === 'dismiss'
        ? undefined
        : await store.reviewGates.get({ forge: payload.forge, path: payload.repo }, payload.mr)
    const note = payload.note ?? (gate?.noteId ? Number(gate.noteId) : undefined)
    c.header('cache-control', 'no-store')
    c.header('x-robots-tag', 'noindex')
    const texts =
      payload.action === 'review'
        ? { label: messages.t('button.startReview'), successText: '✓ Review started' }
        : payload.action === 'cancel'
          ? {
              label: messages.t('button.noAutoReview'),
              successText: '✓ Automatic review off for this MR',
            }
          : { label: messages.t('finding.dismiss'), successText: '✓ Dismissed' }
    return c.html(
      actionPage({
        token,
        postUrl: '/act',
        returnUrl,
        ...(note !== undefined && Number.isInteger(note) && { note }),
        ...texts,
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
      const publicUrl = config.server?.publicUrl?.replace(/\/+$/, '')
      if (publicUrl && secret && typeof note.id === 'number')
        await forge.updateMergeRequestNote?.(
          repo.path,
          payload.mr,
          note.id,
          replaceActions(note.body, dismissedBlock({ publicUrl, secret, repo })),
        )
      const title = TITLE.exec(note.body)?.[1]?.trim()
      const found = commentFinding(note.body)
      const mergeRequest = await forge
        .getMergeRequest?.(repo.path, payload.mr)
        .catch(() => undefined)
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
