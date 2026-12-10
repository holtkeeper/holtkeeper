import type { Principal } from '@holtkeeper/access'
import { periodKinds, periodSpans } from '@holtkeeper/ai-usage'
import type {
  LiveReviews,
  ReactionTotalsList,
  ReviewAnalytics,
  ReviewDetail,
  ReviewList,
  ReviewScopeHint,
} from '@holtkeeper/api'
import { reviewDataSchema } from '@holtkeeper/review'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { ACTIVITY_PERIODS, activityRepos } from '../activity.ts'
import {
  type AppContext,
  type Env,
  type ServerDeps,
  authorize,
  authorizeRecord,
  parseRepo,
  principalOf,
  readQuery,
} from '../context.ts'
import { reviewAnalytics } from '../review-analytics.ts'
import { liveReviews } from '../reviews-live.ts'
import { REVIEWS_LIMIT, listReviews, reviewDetail } from '../reviews.ts'
import { canSee } from '../visibility.ts'
import { aiAccessOf } from './ai.ts'

const DAY_MS = 86_400_000

const sameRepo = <T>(repo: T): T => repo

const scopeShape = {
  scope: z.enum(['mine', 'active', 'all']).default('all'),
  period: z.enum(ACTIVITY_PERIODS).default('6m'),
}

const querySchema = z.object({
  ...scopeShape,
  verdict: z.enum(['looks-good', 'needs-changes', 'skipped']).optional(),
  since: z.iso.datetime().optional(),
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).optional(),
})

const analyticsSchema = z.object({
  scope: scopeShape.scope,
  activity: scopeShape.period,
  period: z.enum(periodKinds).default('week'),
})

/** What a review scope narrows to; `hint` when `mine` has no identity to match. */
interface ReviewScopeFilter {
  repos?: Set<string>
  authors?: Set<string>
  hint?: ReviewScopeHint
}

/** The GitLab usernames of the principal's sign-in identities, lowercased. */
async function signInUsernames(
  deps: Pick<ServerDeps, 'store' | 'auth'>,
  principal: Principal,
): Promise<Set<string>> {
  const provider = deps.auth.signIn?.provider
  if (!provider) return new Set()
  const identities = await deps.store.users.listIdentities(principal.id)
  return new Set(
    identities
      .filter((identity) => identity.provider === provider && identity.username)
      .map((identity) => identity.username!.toLowerCase()),
  )
}

/**
 * What `scope` keeps for the caller: `mine` the merge requests whose author is one of its sign-in
 * usernames (none and `no-gitlab-identity` without one), `active` the repositories it was active in
 * during `period`, `all` everything.
 */
async function reviewScopeOf(
  deps: ServerDeps,
  c: AppContext,
  scope: 'mine' | 'active' | 'all',
  period: (typeof ACTIVITY_PERIODS)[number],
): Promise<ReviewScopeFilter> {
  const principal = principalOf(c)
  if (scope === 'all') return {}
  if (scope === 'active')
    return { repos: (await activityRepos(deps, principal, period)) ?? new Set() }
  const authors = await signInUsernames(deps, principal)
  return authors.size ? { authors } : { authors, hint: 'no-gitlab-identity' }
}

/**
 * Reviews: `GET /reviews` lists review runs newest first (`ReviewQuery`, default the last 30
 * days, at most 200 rows), `GET /reviews/live` the review jobs running, queued and just finished
 * (`LiveReviews`), `GET /reviews/analytics` what reviews cost and achieved over a period
 * (`ReviewAnalytics`), each narrowed by `scope`; `GET /reviews/:id` is one run with its findings,
 * 404 when the record is not a review or its repository is hidden from the caller.
 * `GET /reviews/reactions` sums 👍/👎 on review comments per finding category, of one `repo` or,
 * with a global `analyses:read`, of all. Everything needs `analyses:read` on the repositories it
 * shows; none of them asks the forge or a model.
 */
export function reviewRoutes(deps: ServerDeps) {
  const { store } = deps
  const app = new Hono<Env>()

  app.get('/reviews', async (c) => {
    const query = readQuery(c, querySchema)
    const repo = parseRepo(c.req.query('repo'))
    if (repo) authorize(c, 'analyses:read', { kind: 'repo', repo })
    const principal = principalOf(c)
    const scoped = await reviewScopeOf(deps, c, query.scope, query.period)
    const list = await listReviews(
      { analyses: store.analyses, targetOf: sameRepo },
      (target) => canSee(principal, 'analyses:read', target),
      {
        ...(repo ? { repo } : {}),
        ...(scoped.repos && { repos: scoped.repos }),
        ...(scoped.authors && { authors: scoped.authors }),
        ...(query.verdict ? { verdict: query.verdict } : {}),
        since: query.since ?? new Date(deps.now().getTime() - 30 * DAY_MS).toISOString(),
        ...(query.before ? { before: query.before } : {}),
        limit: Math.min(query.limit ?? REVIEWS_LIMIT.default, REVIEWS_LIMIT.max),
      },
    )
    return c.json<ReviewList>({ ...list, ...(scoped.hint && { hint: scoped.hint }) })
  })

  app.get('/reviews/live', async (c) => {
    const query = readQuery(c, z.object(scopeShape))
    const repo = parseRepo(c.req.query('repo'))
    if (repo) authorize(c, 'analyses:read', { kind: 'repo', repo })
    const principal = principalOf(c)
    const scoped = await reviewScopeOf(deps, c, query.scope, query.period)
    const live = await liveReviews(
      { jobs: store.jobs, analyses: store.analyses },
      {
        canRead: (target) => canSee(principal, 'analyses:read', target),
        ...(repo && { repo }),
        ...(scoped.repos && { repos: scoped.repos }),
        ...(scoped.authors && { authors: scoped.authors }),
      },
      deps.now(),
    )
    return c.json<LiveReviews>({ ...live, ...(scoped.hint && { hint: scoped.hint }) })
  })

  app.get('/reviews/analytics', async (c) => {
    const query = readQuery(c, analyticsSchema)
    const principal = principalOf(c)
    const reachable = principal.grants.some((grant) =>
      grant.actions.some((action) => action === '*' || action === 'analyses:read'),
    )
    if (!reachable) authorize(c, 'analyses:read', { kind: 'global' })
    const { current } = periodSpans(query.period, deps.now())
    const scoped = await reviewScopeOf(deps, c, query.scope, query.activity)
    const access = aiAccessOf(principal, scoped.repos)
    const analytics = await reviewAnalytics(
      {
        aiUsage: store.aiUsage,
        analyses: store.analyses,
        jobs: store.jobs,
        reviewSignals: store.reviewSignals,
        targetOf: sameRepo,
        canRead: (target) => canSee(principal, 'analyses:read', target),
      },
      {
        kind: query.period,
        from: current.from,
        to: current.to,
        ...(access && { access }),
        ...(scoped.repos && { repos: scoped.repos }),
        ...(scoped.authors && { authors: scoped.authors }),
      },
    )
    return c.json<ReviewAnalytics>({ ...analytics, ...(scoped.hint && { hint: scoped.hint }) })
  })

  app.get('/reviews/reactions', async (c) => {
    const repo = parseRepo(c.req.query('repo'))
    if (!repo) {
      authorize(c, 'analyses:read', { kind: 'global' })
      return c.json<ReactionTotalsList>({ totals: await store.reviewSignals.reactionTotals() })
    }
    authorize(c, 'analyses:read', { kind: 'repo', repo })
    const totals = await store.reviewSignals.reactionTotals({
      repos: [`${repo.forge}:${repo.path}`],
    })
    return c.json<ReactionTotalsList>({ totals })
  })

  app.get('/reviews/:id', async (c) => {
    const record = await store.analyses.get(c.req.param('id'))
    const target = record?.repo
    if (
      !record ||
      !target ||
      record.kind !== 'review' ||
      !canSee(principalOf(c), 'analyses:read', target)
    )
      throw new HTTPException(404, { message: 'review not found' })
    authorizeRecord(c, 'analyses:read', { kind: 'repo', repo: target })
    const data = reviewDataSchema.safeParse(record.data).data
    if (!data) throw new HTTPException(404, { message: 'review not found' })
    return c.json<ReviewDetail>(reviewDetail(record, data))
  })

  return app
}
