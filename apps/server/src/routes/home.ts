import { type Action, type Principal, type Scope, can } from '@holtkeeper/access'
import { broadestBudget, budgetKey, budgetStatuses } from '@holtkeeper/ai-usage'
import { analysisMetrics } from '@holtkeeper/analyzer'
import { auditAnalysis } from '@holtkeeper/analyzers'
import type { HomeSpend, HomeView, RepoFilter, SecuritySummary } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { analyzerOff, repoAnalyzersKey } from '@holtkeeper/settings'
import type { AnalysisHead, AnalysisStore, Job } from '@holtkeeper/store'
import { Hono } from 'hono'
import { z } from 'zod'

import { activityRepos } from '../activity.ts'
import { LINE_SCAN, latestHeadsWithMetrics } from '../analyses.ts'
import { type Env, type ServerDeps, parseRepo, principalOf, readQuery } from '../context.ts'
import { readFindings } from '../findings.ts'
import { type RepoAudits, attentionItems, vulnerabilitySummary } from '../home.ts'
import { securitySummary } from '../repo-health.ts'
import { reviewSetups } from '../review-setup.ts'
import { listReviews } from '../reviews.ts'
import { snoozedIds } from '../snoozes.ts'
import { listedRepos } from '../updates.ts'
import { canSee } from '../visibility.ts'
import { aiReadScopes, canReadAiScope } from './ai.ts'
import { RUN_ONLY_ANALYZERS, jobTarget } from './jobs.ts'

const DAY_MS = 86_400_000
const CACHE_MS = 30_000
const CACHE_ENTRIES = 200

const keyOf = (repo: RepoRef) => `${repo.forge}:${repo.path}`

const GLOBAL = { kind: 'global' } as const

const querySchema = z.object({
  filter: z.enum(['all', 'activity-6m', 'activity-3m', 'activity-1m']).default('all'),
})

/** The caller's spend this week against the budget covering the most, `undefined` without one. */
async function spendOf(deps: ServerDeps, principal: Principal): Promise<HomeSpend | undefined> {
  const scopes = aiReadScopes(principal)
  if (scopes !== 'all' && !scopes.length) return undefined
  const at = deps.now()
  const entries = (await deps.store.settings.list(budgetKey)).filter((entry) =>
    canReadAiScope(principal, entry.scope),
  )
  const budgets = await budgetStatuses(entries, deps.store.aiUsage, at, {
    includeDefault: canReadAiScope(principal, { all: true }),
  })
  const budget = broadestBudget(budgets)
  if (!budget) return undefined
  const buckets = await deps.store.aiUsage.aggregate({
    from: budget.week.from,
    to: budget.week.to,
    groupBy: ['taskKind'],
    filter: { scopes: [budget.scope] },
  })
  return {
    budgetId: budget.id,
    week: { from: budget.week.from, to: budget.week.to },
    spentUsd: budget.spentUsd,
    weeklyUsd: budget.weeklyUsd,
    reserveUsd: budget.reserveUsd,
    warnPercent: budget.warnPercent,
    forecastUsd: budget.forecastUsd,
    ...(budget.automaticStopsAt !== undefined && { automaticStopsAt: budget.automaticStopsAt }),
    action: budget.action,
    byFeature: buckets
      .filter((bucket) => bucket.costUsd > 0)
      .map((bucket) => ({
        feature: bucket.key.taskKind || 'other',
        costUsd: bucket.costUsd,
        runs: bucket.runs - bucket.denied,
      }))
      .toSorted((a, b) => b.costUsd - a.costUsd || a.feature.localeCompare(b.feature)),
  }
}

/**
 * The numbers of the `audit` record before `head` on the same line of history (same ref), from
 * its stored metrics or, for records stored without, computed from its data.
 */
async function previousAudit(
  analyses: Pick<AnalysisStore, 'heads' | 'get'>,
  head: AnalysisHead,
): Promise<SecuritySummary | undefined> {
  const earlier = await analyses.heads({
    repo: head.repo,
    kind: head.kind,
    before: head.createdAt,
    limit: LINE_SCAN,
  })
  const previous = earlier.find((candidate) => candidate.ref === head.ref)
  if (!previous || previous.metrics) return securitySummary(previous)
  const record = await analyses.get(previous.id)
  const metrics = record && analysisMetrics(auditAnalysis, record.data)
  return metrics ? securitySummary({ ...previous, metrics }) : undefined
}

/** Vulnerability summaries over the repositories `inScope` keeps; absent without `audits:read`. */
async function vulnerabilitiesOf(
  deps: ServerDeps,
  principal: Principal,
  listed: readonly RepoRef[],
  inScope: (key: string) => boolean,
): Promise<HomeView['vulnerabilities']> {
  const readable = listed.filter(
    (repo) => inScope(keyOf(repo)) && canSee(principal, 'audits:read', repo),
  )
  if (!readable.length && !can(principal, 'audits:read', GLOBAL)) return undefined
  const kinds = new Map(deps.analyses.map((kind) => [kind.kind, kind]))
  const [findings, heads, switches] = await Promise.all([
    readFindings(
      {
        config: deps.config,
        store: deps.store,
        kinds,
        today: deps.now().toISOString().slice(0, 10),
      },
      principal,
      { repos: readable.map(keyOf) },
    ),
    latestHeadsWithMetrics(deps.store.analyses, kinds, { kind: auditAnalysis.kind }),
    deps.store.settings.list(repoAnalyzersKey),
  ])
  const keys = new Set(readable.map(keyOf))
  const audits = await Promise.all(
    heads
      .filter(
        (head) =>
          keys.has(keyOf(head.repo)) && analyzerOff(switches, head.repo, 'audit') === undefined,
      )
      .flatMap((head) => {
        const latest = securitySummary(head)
        return latest ? [{ head, latest }] : []
      })
      .map(async ({ head, latest }): Promise<RepoAudits> => {
        const previous = await previousAudit(deps.store.analyses, head)
        return { repo: head.repo, latest, ...(previous && { previous }) }
      }),
  )
  return vulnerabilitySummary(findings.groups, audits, readable.length)
}

/** Review jobs now and reviews of the last 7 days; absent without `analyses:read` anywhere. */
async function reviewsOf(
  deps: ServerDeps,
  principal: Principal,
  inScope: (key: string) => boolean,
): Promise<HomeView['reviews']> {
  const reachable = principal.grants.some((grant) =>
    grant.actions.some((action) => action === '*' || action === 'analyses:read'),
  )
  if (!reachable) return undefined
  const sees = (repo: RepoRef) => inScope(keyOf(repo)) && canSee(principal, 'analyses:read', repo)
  const [running, queued, list] = await Promise.all([
    deps.store.jobs.list({ analyzer: 'review', status: 'running', limit: 200 }),
    deps.store.jobs.list({ analyzer: 'review', status: 'queued', limit: 500 }),
    listReviews({ analyses: deps.store.analyses, targetOf: (repo) => repo }, sees, {
      since: new Date(deps.now().getTime() - 7 * DAY_MS).toISOString(),
      limit: 1,
    }),
  ])
  const count = (jobs: readonly Job[]) => jobs.filter((job) => sees(job.repo)).length
  const window = list.window
  const findings7d = window?.findings ?? 0
  return {
    running: count(running),
    queued: count(queued),
    last7d: window?.reviews ?? 0,
    findings7d,
    ...(findings7d > 0 && {
      resolvedShare: Math.min(1, (window?.resolved ?? 0) / findings7d),
    }),
  }
}

/** Builds `GET /api/home` for one principal and filter, from stored data only. */
async function buildHome(
  deps: ServerDeps,
  principal: Principal,
  filter: RepoFilter,
): Promise<HomeView> {
  const { store, config } = deps
  const now = deps.now()
  const period = filter === 'all' ? undefined : filter.slice('activity-'.length)
  const active = await activityRepos(
    deps,
    principal,
    period === '1m' || period === '3m' || period === '6m' ? period : undefined,
  )
  const inScope = (key: string) => !active || active.has(key)
  const sees = (action: Action, repo: RepoRef) => canSee(principal, action, repo)
  const onScope = (scope: Scope, ...needed: Action[]) =>
    needed.every((action) => can(principal, action, { kind: 'scope', scope }))
  const labels = new Map(
    (deps.analyzers ?? []).map((analyzer) => [
      analyzer.kind,
      analyzer.analysis?.label ?? analyzer.kind,
    ]),
  )
  const since = new Date(now.getTime() - DAY_MS).toISOString()
  const jobRepos = can(principal, 'analyses:read', GLOBAL)
    ? undefined
    : (await store.jobs.targets())
        .filter((target) => canSee(principal, 'analyses:read', jobTarget(target)))
        .map((target) => target.repo)
  const scoped = jobRepos && { repos: jobRepos }
  const listed = await listedRepos(store.kv, config)
  const configurable = listed.filter((repo) => inScope(keyOf(repo)) && sees('settings:write', repo))

  const [failedJobs, blockedJobs, proposals, allowlists, setups, vulnerabilities, reviews, spend] =
    await Promise.all([
      store.jobs.list({ status: 'failed', ...scoped, limit: 200 }),
      store.jobs.list({ status: 'blocked', ...scoped, limit: 100 }),
      store.reviewRules.proposals({ status: ['open'], limit: 5000 }),
      store.settings.list('audit.allowlist'),
      reviewSetups(deps, configurable),
      vulnerabilitiesOf(deps, principal, listed, inScope),
      reviewsOf(deps, principal, inScope),
      spendOf(deps, principal),
    ])
  const jobInScope = (job: Job) =>
    (job.finishedAt ?? job.createdAt) >= since && inScope(keyOf(job.repo))

  const actions = attentionItems({
    now,
    analyzerLabel: (kind) => labels.get(kind) ?? kind,
    failedJobs: failedJobs.filter(jobInScope),
    blockedJobs: blockedJobs.filter(jobInScope),
    allowlists: allowlists.filter((entry) =>
      onScope(entry.scope, 'settings:read', 'settings:write'),
    ),
    suggestions: proposals.filter((proposal) => {
      const repo = parseRepo(proposal.repo)
      return repo !== undefined && inScope(proposal.repo) && sees('settings:write', repo)
    }),
    setupMissing: [...setups.entries()]
      .filter(([, setup]) => setup.state === 'incomplete')
      .map(([key]) => key),
    canRetry: (key, analyzer) => {
      const repo = parseRepo(key)
      return (
        repo !== undefined &&
        repo.forge in config.forges &&
        !RUN_ONLY_ANALYZERS.has(analyzer) &&
        can(principal, 'analyses:run', { kind: 'repo', repo })
      )
    },
  })
  return {
    generatedAt: now.toISOString(),
    ...(vulnerabilities && { vulnerabilities }),
    ...(reviews && { reviews }),
    actions,
    ...(spend && { spend }),
  }
}

/** `view` with the actions the caller snoozed (and has not run out) marked `snoozed`. */
async function markSnoozed(deps: ServerDeps, principal: Principal, view: HomeView) {
  const snoozed = await snoozedIds(deps.store.kv, principal.id, deps.now())
  if (!snoozed.size) return view
  return {
    ...view,
    actions: view.actions.map((item) => (snoozed.has(item.id) ? { ...item, snoozed: true } : item)),
  }
}

const caches = new WeakMap<ServerDeps, Map<string, { expires: number; view: HomeView }>>()

const cacheOf = (deps: ServerDeps) => {
  let cache = caches.get(deps)
  if (!cache) {
    cache = new Map()
    caches.set(deps, cache)
  }
  return cache
}

/** Drops every cached Home answer of a server, so the next read sees a change just made. */
export const invalidateHome = (deps: ServerDeps) => caches.get(deps)?.clear()

/**
 * `GET /api/home?filter=`: vulnerability summaries, reviews, Needs action and this week's AI spend
 * in one read from stored data, permission filtered and narrowed by the repository filter. Answers
 * are kept per principal, grants and filter for 30 seconds or until `invalidateHome`; snoozes are
 * read on every request, so a snooze shows at once.
 */
export function homeRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const cache = cacheOf(deps)

  app.get('/home', async (c) => {
    const principal = principalOf(c)
    const { filter } = readQuery(c, querySchema)
    const id = JSON.stringify([principal.id, principal.grants, filter])
    const at = deps.now().getTime()
    const hit = cache.get(id)
    if (hit && hit.expires > at)
      return c.json<HomeView>(await markSnoozed(deps, principal, hit.view))
    const view = await buildHome(deps, principal, filter)
    cache.delete(id)
    cache.set(id, { expires: at + CACHE_MS, view })
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
    return c.json<HomeView>(await markSnoozed(deps, principal, view))
  })

  return app
}
