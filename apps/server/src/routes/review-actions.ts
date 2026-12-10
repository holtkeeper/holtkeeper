import { commentFinding, englishReviewMessages, markerOf, replaceActions } from '@holtkeeper/review'
import { actionPage, buttonBadge, countButtonBadge, verifyAction } from '@holtkeeper/review-ui'
import { Hono } from 'hono'

import { type Env, type ServerDeps, publicUrlOf } from '../context.ts'
import { actionSecret, dismissedBlock, verifyBadgeToken } from '../review-actions.ts'
import { addProposal } from '../review-proposals.ts'
import { repoRefOf } from '../review-rules.ts'

const TITLE = /— \*\*(.+?)\*\*/
const ACTOR = 'review-link'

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
 * suggestion, once per finding). Tokens are signed with the server's action secret.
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
    c.header('cache-control', 'no-store')
    c.header('x-robots-tag', 'noindex')
    return c.html(
      actionPage({
        token,
        postUrl: '/act',
        returnUrl,
        label: messages.t('finding.dismiss'),
        successText: '✓ Dismissed',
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
