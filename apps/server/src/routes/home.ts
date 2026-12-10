import { type Action, type Principal, type Scope, can } from '@holtkeeper/access'
import { broadestBudget, budgetKey, budgetStatuses } from '@holtkeeper/ai-usage'
import { analysisMetrics } from '@holtkeeper/analyzer'
import { auditAnalysis } from '@holtkeeper/analyzers'
import type {
  HomeKpi,
  HomeKpis,
  HomeRepoRow,
  HomeSpend,
  HomeView,
  RepoFilter,
  SecuritySummary,
} from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import {
  analyzerOff,
  mergeRequestReview,
  repoAnalyzersKey,
  resolveMergeRequestReview,
} from '@holtkeeper/settings'
import type { AnalysisHead, AnalysisStore, Job, JobQuery } from '@holtkeeper/store'
import { Hono } from 'hono'
import { z } from 'zod'

import { activityRepos } from '../activity.ts'
import { LINE_SCAN, latestHeadsWithMetrics } from '../analyses.ts'
import { mcpTokens } from '../api-surface/tokens.ts'
import { type Env, type ServerDeps, parseRepo, principalOf, readQuery } from '../context.ts'
import { readFindings } from '../findings.ts'
import {
  type CriticalPoint,
  criticalByDay,
  criticalKpi,
  myMergeRequests,
  releasesWaiting,
  repoWeeks,
  reviewActivity,
  reviewKpis,
  scanReviewRuns,
  spendKpi,
  utcDays,
  windowStart,
} from '../home-dashboard.ts'
import { type RepoAudits, attentionItems, vulnerabilitySummary } from '../home.ts'
import { preferencesKey, storedPreferences } from '../preferences.ts'
import { releaseServiceFor } from '../releases.ts'
import { securitySummary } from '../repo-health.ts'
import { reposWithoutRules } from '../review-rules.ts'
import { reviewSetups } from '../review-setup.ts'
import { snoozedIds } from '../snoozes.ts'
import { listedRepos } from '../updates.ts'
import { canSee } from '../visibility.ts'
import { aiReadScopes, canReadAiScope } from './ai.ts'
import { RUN_ONLY_ANALYZERS, jobTarget } from './jobs.ts'
import { signInUsernames } from './reviews.ts'

const DAY_MS = 86_400_000
const CACHE_MS = 30_000
const CACHE_ENTRIES = 200

const keyOf = (repo: RepoRef) => `${repo.forge}:${repo.path}`

const GLOBAL = { kind: 'global' } as const

const REPO_ROWS = 6

const LISTING_ACTIONS: readonly Action[] = [
  'repos:read',
  'audits:read',
  'analyses:read',
  'releases:read',
]

/** Whether any grant of the principal carries `action`. */
const reaches = (principal: Principal, action: Action) =>
  principal.grants.some((grant) =>
    grant.actions.some((granted) => granted === '*' || granted === action),
  )

const querySchema = z.object({
  filter: z.enum(['all', 'activity-6m', 'activity-3m', 'activity-1m']).default('all'),
})

/**
 * The caller's spend this week against the budget covering the most and its daily cost over the
 * last 14 days; `undefined` without a budget.
 */
async function spendOf(
  deps: ServerDeps,
  principal: Principal,
): Promise<{ spend: HomeSpend; kpi: HomeKpi } | undefined> {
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
  const [buckets, days] = await Promise.all([
    deps.store.aiUsage.aggregate({
      from: budget.week.from,
      to: budget.week.to,
      groupBy: ['taskKind'],
      filter: { scopes: [budget.scope] },
    }),
    deps.store.aiUsage.aggregate({
      from: windowStart(at, 14),
      to: at.toISOString(),
      groupBy: ['day'],
      filter: { scopes: [budget.scope] },
    }),
  ])
  const costByDay = new Map(days.map((bucket) => [bucket.key.day ?? '', bucket.costUsd]))
  const spend: HomeSpend = {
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
  return { spend, kpi: spendKpi(costByDay, at) }
}

/**
 * The `audit` records before `head` on the same line of history (same ref), newest first, and the
 * numbers of the one right before it, from its stored metrics or, for records stored without,
 * computed from its data.
 */
async function auditLine(
  analyses: Pick<AnalysisStore, 'heads' | 'get'>,
  head: AnalysisHead,
): Promise<{ line: AnalysisHead[]; previous?: SecuritySummary }> {
  const line = (
    await analyses.heads({
      repo: head.repo,
      kind: head.kind,
      before: head.createdAt,
      limit: LINE_SCAN,
    })
  ).filter((candidate) => candidate.ref === head.ref)
  const [first] = line
  if (!first || first.metrics) {
    const previous = securitySummary(first)
    return { line, ...(previous && { previous }) }
  }
  const record = await analyses.get(first.id)
  const metrics = record && analysisMetrics(auditAnalysis, record.data)
  const previous = metrics ? securitySummary({ ...first, metrics }) : undefined
  return { line, ...(previous && { previous }) }
}

/** The audits Home reads: summaries over the readable repositories and their newest audit heads. */
interface AuditView {
  summary: NonNullable<HomeView['vulnerabilities']>
  /** Newest main-line audit head per readable repository whose audit is on. */
  heads: AnalysisHead[]
  /** Earlier audits on the line of each head with numbers, newest first, by `forge:path`. */
  lines: Map<string, AnalysisHead[]>
}

/** Vulnerability summaries over the repositories `inScope` keeps; absent without `audits:read`. */
async function vulnerabilitiesOf(
  deps: ServerDeps,
  principal: Principal,
  listed: readonly RepoRef[],
  inScope: (key: string) => boolean,
): Promise<AuditView | undefined> {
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
  const current = heads.filter(
    (head) => keys.has(keyOf(head.repo)) && analyzerOff(switches, head.repo, 'audit') === undefined,
  )
  const lines = new Map<string, AnalysisHead[]>()
  const audits = await Promise.all(
    current
      .flatMap((head) => {
        const latest = securitySummary(head)
        return latest ? [{ head, latest }] : []
      })
      .map(async ({ head, latest }): Promise<RepoAudits> => {
        const { line, previous } = await auditLine(deps.store.analyses, head)
        lines.set(keyOf(head.repo), line)
        return { repo: head.repo, latest, ...(previous && { previous }) }
      }),
  )
  return {
    summary: vulnerabilitySummary(findings.groups, audits, readable.length),
    heads: current,
    lines,
  }
}

/** The critical findings of an audit head as a point of the critical series; none without metrics. */
function criticalPoint(head: AnalysisHead): CriticalPoint[] {
  const summary = securitySummary(head)
  return summary ? [{ at: head.createdAt, critical: summary.severities.critical }] : []
}

/**
 * The critical tile: open critical findings now and, from each repository's audits on the line of
 * its newest one, the critical findings current at the end of each of the last 8 days.
 */
function criticalOf(audits: AuditView, now: Date): HomeKpi {
  const days = utcDays(now, 8)
  const start = windowStart(now, 8)
  const repos = audits.heads.map((head) => {
    const line = audits.lines.get(keyOf(head.repo)) ?? []
    const inWindow = line.filter((candidate) => candidate.createdAt >= start)
    const before = line.find((candidate) => candidate.createdAt < start)
    return [head, ...inWindow, ...(before ? [before] : [])].flatMap(criticalPoint)
  })
  return criticalKpi(audits.summary.critical.findings, days, criticalByDay(days, repos))
}

/** What Home shows about reviews; absent without `analyses:read` anywhere. */
interface ReviewView {
  reviews: NonNullable<HomeView['reviews']>
  kpis: Pick<HomeKpis, 'reviews' | 'resolved'>
  activity: NonNullable<HomeView['activity']>
  mergeRequests?: NonNullable<HomeView['mergeRequests']>
  weeks: ReturnType<typeof repoWeeks>
}

/**
 * Review jobs now and review records of the last 28 days on repositories the caller may read in
 * the filter: the Reviews numbers (rolling 7 days), the review tiles, 14 days of activity, the
 * caller's own merge requests and 4 weeks per repository.
 */
async function reviewsOf(
  deps: ServerDeps,
  principal: Principal,
  input: {
    inScope: (key: string) => boolean
    scoped: Pick<JobQuery, 'repos'> | undefined
    /** Repositories (`forge:path`) the audit log count covers; all when absent. */
    auditRepos: readonly string[] | undefined
  },
): Promise<ReviewView | undefined> {
  if (!reaches(principal, 'analyses:read')) return undefined
  const now = deps.now()
  const sees = (repo: RepoRef) =>
    input.inScope(keyOf(repo)) && canSee(principal, 'analyses:read', repo)
  const since14 = windowStart(now, 14)
  const [running, queued, succeeded, scan, dismissed, authors] = await Promise.all([
    deps.store.jobs.list({ analyzer: 'review', status: 'running', limit: 200 }),
    deps.store.jobs.list({ analyzer: 'review', status: 'queued', limit: 500 }),
    deps.store.jobs.list({
      analyzer: 'review',
      status: 'succeeded',
      ...input.scoped,
      limit: 500,
    }),
    scanReviewRuns(deps.store.analyses, sees, windowStart(now, 28)),
    deps.store.audit.count({
      action: 'review.finding.dismiss',
      from: since14,
      ...(input.auditRepos && { repos: input.auditRepos }),
    }),
    signInUsernames(deps, principal),
  ])
  const pending = [...running, ...queued].filter((job) => sees(job.repo))
  const rolling = new Date(now.getTime() - 7 * DAY_MS).toISOString()
  const week = scan.runs.filter((run) => run.createdAt >= rolling)
  const findings7d = week.reduce((sum, run) => sum + run.findings, 0)
  const resolved7d = week.reduce((sum, run) => sum + run.resolved, 0)
  return {
    reviews: {
      running: running.filter((job) => sees(job.repo)).length,
      queued: queued.filter((job) => sees(job.repo)).length,
      last7d: week.length,
      findings7d,
      ...(findings7d > 0 && { resolvedShare: Math.min(1, resolved7d / findings7d) }),
    },
    kpis: reviewKpis(scan.runs, now),
    activity: reviewActivity({
      runs: scan.runs,
      now,
      succeeded: succeeded.filter((job) => sees(job.repo)),
      dismissed,
      partial: scan.partial,
    }),
    ...(authors.size && {
      mergeRequests: myMergeRequests({
        runs: scan.runs.filter((run) => run.createdAt >= since14),
        pending,
        authors,
        now,
      }),
    }),
    weeks: repoWeeks(scan.runs, now),
  }
}

/**
 * Up to `REPO_ROWS` repositories of the filter the caller lists, busiest first (merge requests
 * reviewed over 4 weeks), with the review mode, critical findings and weekly reviews it may read.
 */
async function repoRowsOf(
  deps: ServerDeps,
  principal: Principal,
  input: {
    listed: readonly RepoRef[]
    inScope: (key: string) => boolean
    audits: AuditView | undefined
    weeks: ReviewView['weeks'] | undefined
  },
): Promise<HomeView['repos']> {
  const candidates = input.listed.filter(
    (repo) =>
      input.inScope(keyOf(repo)) &&
      LISTING_ACTIONS.some((action) => canSee(principal, action, repo)),
  )
  if (!candidates.length) return undefined
  const reviewed = (repo: RepoRef) =>
    canSee(principal, 'analyses:read', repo)
      ? (input.weeks?.get(keyOf(repo))?.weeks.reduce((sum, count) => sum + count, 0) ?? 0)
      : 0
  const top = candidates
    .map((repo) => ({ repo, key: keyOf(repo), busy: reviewed(repo) }))
    .toSorted((a, b) => b.busy - a.busy || a.key.localeCompare(b.key))
    .slice(0, REPO_ROWS)
  const entries = await deps.store.settings.list(mergeRequestReview.key)
  const audits = new Map((input.audits?.heads ?? []).map((head) => [keyOf(head.repo), head]))
  const rows = top.map(({ repo, key }): HomeRepoRow => {
    const review = resolveMergeRequestReview(entries, repo)
    const audit = canSee(principal, 'audits:read', repo)
      ? securitySummary(audits.get(key))
      : undefined
    const weekly = canSee(principal, 'analyses:read', repo)
      ? (input.weeks?.get(key) ?? { weeks: [0, 0, 0, 0], findings: 0 })
      : undefined
    return {
      repo: key,
      review:
        review.mode === 'requested'
          ? { mode: 'requested', offer: review.offer }
          : { mode: 'automatic' },
      ...(audit && { critical: audit.severities.critical }),
      ...(weekly && { weeks: weekly.weeks, findings: weekly.findings }),
    }
  })
  return { rows, total: candidates.length }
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
  const auditRepos =
    !active && can(principal, 'analyses:read', GLOBAL)
      ? undefined
      : listed.filter((repo) => inScope(keyOf(repo)) && sees('analyses:read', repo)).map(keyOf)

  const [
    failedJobs,
    blockedJobs,
    proposals,
    allowlists,
    setups,
    rulesMissing,
    audits,
    reviews,
    spend,
    cards,
  ] = await Promise.all([
    store.jobs.list({ status: 'failed', ...scoped, limit: 200 }),
    store.jobs.list({ status: 'blocked', ...scoped, limit: 100 }),
    store.reviewRules.proposals({ status: ['open'], limit: 5000 }),
    store.settings.list('audit.allowlist'),
    reviewSetups(deps, configurable),
    reposWithoutRules(store, configurable),
    vulnerabilitiesOf(deps, principal, listed, inScope),
    reviewsOf(deps, principal, { inScope, scoped, auditRepos }),
    spendOf(deps, principal),
    reaches(principal, 'releases:read')
      ? releaseServiceFor(deps).snapshot(principal)
      : Promise.resolve(undefined),
  ])
  const critical = audits && criticalOf(audits, now)
  const repos = await repoRowsOf(deps, principal, {
    listed,
    inScope,
    audits,
    weeks: reviews?.weeks,
  })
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
    rulesMissing,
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
  const kpis: HomeKpis = {
    ...reviews?.kpis,
    ...(critical && { critical }),
    ...(spend && { spend: spend.kpi }),
  }
  return {
    generatedAt: now.toISOString(),
    ...(audits && { vulnerabilities: audits.summary }),
    ...(reviews && { reviews: reviews.reviews }),
    actions,
    ...(spend && { spend: spend.spend }),
    kpis,
    ...(reviews && { activity: reviews.activity }),
    ...(reviews?.mergeRequests && { mergeRequests: reviews.mergeRequests }),
    ...(cards && {
      releases: releasesWaiting(cards.filter((card) => inScope(keyOf(card.repo)))),
    }),
    ...(repos && { repos }),
  }
}

/**
 * `view` for the caller: the actions it snoozed (and has not run out) marked `snoozed`, and
 * `mcpBanner` when the store keeps tokens, the caller holds no unexpired MCP token and has not
 * hidden the banner.
 */
async function personalize(deps: ServerDeps, principal: Principal, view: HomeView) {
  const { kv } = deps.store
  const [snoozed, banner] = await Promise.all([
    snoozedIds(kv, principal.id, deps.now()),
    (async () => {
      if (!kv) return false
      if (storedPreferences(await kv.get(preferencesKey(principal.id))).mcpBannerHidden)
        return false
      return (await mcpTokens({ kv, now: deps.now }).active(principal.id)) === 0
    })(),
  ])
  return {
    ...view,
    actions: snoozed.size
      ? view.actions.map((item) => (snoozed.has(item.id) ? { ...item, snoozed: true } : item))
      : view.actions,
    ...(banner && { mcpBanner: true as const }),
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
 * `GET /api/home?filter=`: vulnerability summaries, reviews, Needs action, this week's AI spend,
 * the headline tiles, review activity, the caller's merge requests, releases waiting and the
 * busiest repositories in one read from stored data, permission filtered and narrowed by the
 * repository filter. Answers are kept per principal, grants and filter for 30 seconds or until
 * `invalidateHome`; snoozes and the MCP banner are read on every request, so they change at once.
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
      return c.json<HomeView>(await personalize(deps, principal, hit.view))
    const view = await buildHome(deps, principal, filter)
    cache.delete(id)
    cache.set(id, { expires: at + CACHE_MS, view })
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
    return c.json<HomeView>(await personalize(deps, principal, view))
  })

  return app
}
