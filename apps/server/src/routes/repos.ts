import type { Action } from '@holtkeeper/access'
import type { RepoList, RepoReviewSetup, RepoSummary } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { analyzerOff } from '@holtkeeper/settings'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

import {
  type Env,
  type ServerDeps,
  authorize,
  parseRepo,
  principalOf,
  repoKey,
} from '../context.ts'
import { indexSources, readHealthSources, repoHealth, securitySummary } from '../repo-health.ts'
import { repoSummaryText } from '../repo-summary.ts'
import { rulesStatuses } from '../review-rules.ts'
import { checkBotMembership, reviewSetups } from '../review-setup.ts'
import { reviewTotalsByRepo } from '../reviews.ts'
import { listedRepos, repoUpdatesSummaries } from '../updates.ts'
import { canSee } from '../visibility.ts'

const DAY_MS = 86_400_000

/** Any of these on a repository lists it. */
const LISTING_ACTIONS: Action[] = ['repos:read', 'audits:read', 'analyses:read', 'releases:read']

/** What `repoSummaries` reads from the server; `analyses` lets health compute missing metrics. */
type FleetDeps = Pick<ServerDeps, 'store' | 'config' | 'analyzers' | 'now'> &
  Partial<Pick<ServerDeps, 'analyses'>>

/** Who reads the fleet: the permissions it holds per repository. */
export interface FleetReader {
  can(action: Action, target: RepoRef): boolean
}

/**
 * Every fleet repository (from the stored listings plus exact include paths) that `reader` holds
 * a listing permission on, sorted by `forge:path`, with the health cells, updates, newest audit
 * numbers, reviews and REVIEW.md status it may read and its review setup; whatever it may not read
 * is absent. Stored data only: the forge is never asked. A repository whose audit
 * `repo.analyzers` turns off has no `latestAudit`.
 */
export async function repoSummaries(deps: FleetDeps, reader: FleetReader): Promise<RepoSummary[]> {
  const { config, store } = deps
  const members = new Map<string, RepoRef>()
  for (const repo of await listedRepos(store.kv, config)) members.set(repoKey(repo), repo)
  const visible = [...members.values()]
    .filter((target) => LISTING_ACTIONS.some((action) => reader.can(action, target)))
    .toSorted((a, b) => repoKey(a).localeCompare(repoKey(b)))
  const reads = (action: Action) => visible.filter((target) => reader.can(action, target))
  const audited = new Set(reads('audits:read').map(repoKey))
  const analysed = reads('analyses:read')
  const labels = new Set((deps.analyzers ?? []).map((analyzer) => analyzer.kind))

  const sources = await readHealthSources(
    { store, analyses: deps.analyses ?? [], now: deps.now },
    labels.size ? { known: (kind: string) => labels.has(kind) } : {},
  )
  const indexed = indexSources(sources)
  const analysedKeys = new Set(analysed.map(repoKey))
  const [updates, setups, reviews, rules] = await Promise.all([
    store.kv
      ? repoUpdatesSummaries(store.kv, sources.settings, reads('settings:read'), sources.now)
      : undefined,
    reviewSetups(deps, visible, sources.settings),
    analysed.length
      ? reviewTotalsByRepo(
          store.analyses,
          (repo) => analysedKeys.has(repoKey(repo)),
          new Date(sources.now.getTime() - 30 * DAY_MS).toISOString(),
        )
      : undefined,
    analysed.length ? rulesStatuses(store, analysed) : undefined,
  ])

  return visible.map((target): RepoSummary => {
    const key = repoKey(target)
    const review = setups.get(key) ?? unknownSetup
    const health = repoHealth(indexed, target, (action) => reader.can(action, target), review)
    const audit =
      audited.has(key) && !analyzerOff(sources.settings, target, 'audit')
        ? securitySummary(indexed.heads.get(key)?.get('audit'))
        : undefined
    const updated = updates?.get(key)
    const reviewed = analysedKeys.has(key)
      ? (reviews?.get(key) ?? { last30d: 0, findings: 0, resolved: 0 })
      : undefined
    const status = rules?.get(key)
    const summary: Omit<RepoSummary, 'summary'> = {
      repo: { forge: target.forge, path: target.path },
      ...(reader.can('settings:write', target) && { configurable: true as const }),
      ...health,
      ...(updated && { updates: updated }),
      ...(audit && { latestAudit: audit }),
      review,
      ...(reviewed && { reviews: reviewed }),
      ...(status && { rules: status }),
    }
    return { ...summary, summary: repoSummaryText(summary) }
  })
}

const unknownSetup: RepoReviewSetup = {
  state: 'ready',
  automatic: true,
  bot: 'unknown',
  webhook: 'unknown',
  missing: [],
}

/**
 * `GET /api/repos`: every fleet repository the caller may read, with its health and review
 * setup, from stored data. `POST /api/repos/review-setup/check?repo=` asks the forge for the bot's
 * membership now (needs `settings:read` on the repository) and answers the fresh `RepoReviewSetup`.
 */
export function repoRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  app.get('/repos', async (c) => {
    const principal = principalOf(c)
    const repos = await repoSummaries(deps, {
      can: (action, target) => canSee(principal, action, target),
    })
    return c.json<RepoList>({ repos })
  })

  app.post('/repos/review-setup/check', async (c) => {
    const repo = parseRepo(c.req.query('repo'))
    if (!repo) throw new HTTPException(400, { message: 'repo is required' })
    authorize(c, 'settings:read', { kind: 'repo', repo })
    await checkBotMembership(deps, repo).catch((error: unknown) => {
      throw new HTTPException(502, {
        message: `checking the bot failed: ${error instanceof Error ? error.message : String(error)}`,
      })
    })
    const setup = (await reviewSetups(deps, [repo])).get(repoKey(repo))
    return c.json<RepoReviewSetup>(setup ?? unknownSetup)
  })

  return app
}
