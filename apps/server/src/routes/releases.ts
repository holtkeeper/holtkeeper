import type {
  ReleaseCompareCheck,
  ReleaseCompareCheckInput,
  ReleaseCompareCheckStart,
  ReleaseCompareRefs,
  ReleaseCompareSummaryInput,
  ReleaseCompareSummaryState,
  ReleaseCompareView,
  ReleaseDetectView,
  ReleaseError,
  ReleaseOverview,
  ReleaseRepoView,
  ReleaseTimelineView,
  ReleaseVersionDetailView,
  DeployState,
} from '@holtkeeper/api'
import { UPGRADE_CHECK_KIND } from '@holtkeeper/upgrade-check'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { aiLanguageOf } from '../ai-language.ts'
import {
  type AppContext,
  type Env,
  type ServerDeps,
  authorize,
  parseRepo,
  principalOf,
  readBody,
  repoTarget,
} from '../context.ts'
import { releaseServiceFor } from '../releases.ts'
import { startUpgradeCheck, upgradeCheckStatus } from '../upgrade-check.ts'

const refArg = z.string().trim().min(1).max(255).optional()
const compareSummarySchema = z.object({
  repo: z.string().min(1),
  from: refArg,
  to: refArg,
  code: z.boolean().optional(),
})
const compareCheckSchema = z.object({
  repo: z.string().min(1),
  from: refArg,
  to: refArg,
  force: z.boolean().optional(),
})
const pageSchema = z.object({
  offset: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
})
const requireRepo = (value: string | undefined) => {
  const repo = parseRepo(value)
  if (!repo) throw new HTTPException(400, { message: 'repo is required' })
  return repo
}

/** The `from` and `to` query parameters of a comparison; 400 when one is malformed. */
function rangeQuery(c: AppContext) {
  const range = z.object({ from: refArg, to: refArg }).safeParse({
    from: c.req.query('from') || undefined,
    to: c.req.query('to') || undefined,
  })
  if (!range.success) throw new HTTPException(400, { message: 'from or to is invalid' })
  return {
    ...(range.data.from ? { from: range.data.from } : {}),
    ...(range.data.to ? { to: range.data.to } : {}),
  }
}

/** Answers release reads that failed with 409 and the reason. */
function readError(c: AppContext, error: unknown) {
  if (error instanceof HTTPException) throw error
  if (error instanceof Error) return c.json<ReleaseError>({ error: error.message }, 409)
  throw error
}

/**
 * Releases, read only: the overview, each repository's version timeline and what waits for the next
 * version, the flow suggested for a repository (read on demand) and comparisons of any two refs.
 * Reads need `releases:read` on the repository. Describing a comparison with the AI agent and
 * queueing its breaking-change check (`upgrade-check`) need `releases:run`; neither writes to the
 * forge.
 */
export function releaseRoutes(deps: ServerDeps) {
  const { config } = deps
  const app = new Hono<Env>()

  const releases = releaseServiceFor(deps)

  app.get('/releases/overview', async (c) => {
    const principal = principalOf(c)
    const team = c.req.query('team')
    if (team && !config.teams[team])
      throw new HTTPException(400, { message: `unknown team ${team}` })
    return c.json<ReleaseOverview>(
      await releases.overview(principal, {
        ...(team ? { team } : {}),
        refresh: c.req.query('refresh') === '1',
      }),
    )
  })

  app.get('/releases/timeline', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    const page = pageSchema.safeParse({
      offset: c.req.query('offset'),
      limit: c.req.query('limit'),
    })
    if (!page.success) throw new HTTPException(400, { message: 'offset or limit is invalid' })
    try {
      return c.json<ReleaseTimelineView>(
        await releases.timeline(repo, {
          ...(page.data.offset !== undefined ? { offset: page.data.offset } : {}),
          ...(page.data.limit !== undefined ? { limit: page.data.limit } : {}),
        }),
      )
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/version', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    const tag = c.req.query('tag')
    if (!tag) throw new HTTPException(400, { message: 'tag is required' })
    let detail: ReleaseVersionDetailView | undefined
    try {
      detail = await releases.versionOf(repo, tag)
    } catch (error) {
      return readError(c, error)
    }
    if (!detail)
      throw new HTTPException(404, { message: `${tag} is not a version of ${repo.path}` })
    return c.json<ReleaseVersionDetailView>(detail)
  })

  app.get('/releases/refs', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    try {
      return c.json<ReleaseCompareRefs>(await releases.refs(repo))
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/compare', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    const principal = authorize(c, 'releases:read', {
      kind: 'repo',
      repo: repoTarget(config, repo),
    })
    const range = z.object({ from: refArg, to: refArg }).safeParse({
      from: c.req.query('from') || undefined,
      to: c.req.query('to') || undefined,
    })
    if (!range.success) throw new HTTPException(400, { message: 'from or to is invalid' })
    try {
      return c.json<ReleaseCompareView>(
        await releases.compare(principal, repo, {
          ...(range.data.from ? { from: range.data.from } : {}),
          ...(range.data.to ? { to: range.data.to } : {}),
        }),
      )
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/compare/summary', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    const range = rangeQuery(c)
    const code = c.req.query('code')
    if (code !== undefined && code !== 'true' && code !== 'false')
      throw new HTTPException(400, { message: 'code is true or false' })
    try {
      return c.json<ReleaseCompareSummaryState>(
        await releases.compareSummaryState(repo, {
          ...range,
          ...(code !== undefined ? { code: code === 'true' } : {}),
        }),
      )
    } catch (error) {
      return readError(c, error)
    }
  })

  app.post('/releases/compare/summary', async (c) => {
    const input: ReleaseCompareSummaryInput = await readBody(c, compareSummarySchema)
    const repo = requireRepo(input.repo)
    authorize(c, 'releases:run', { kind: 'repo', repo: repoTarget(config, repo) })
    try {
      return c.json<ReleaseCompareSummaryState>(
        await releases.startCompareSummary(repo, {
          ...(input.from ? { from: input.from } : {}),
          ...(input.to ? { to: input.to } : {}),
          ...(input.code ? { code: true } : {}),
        }),
      )
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/compare/check', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    const range = rangeQuery(c)
    try {
      const { from, to } = await releases.compareRange(repo, range)
      return c.json<ReleaseCompareCheck>(
        await upgradeCheckStatus(
          deps.store,
          repo,
          from.sha,
          to.sha,
          await aiLanguageOf(deps, repo),
        ),
      )
    } catch (error) {
      return readError(c, error)
    }
  })

  app.post('/releases/compare/check', async (c) => {
    const input: ReleaseCompareCheckInput = await readBody(c, compareCheckSchema)
    const repo = requireRepo(input.repo)
    const principal = authorize(c, 'releases:run', {
      kind: 'repo',
      repo: repoTarget(config, repo),
    })
    if (deps.analyzers && !deps.analyzers.some((analyzer) => analyzer.kind === UPGRADE_CHECK_KIND))
      return c.json<ReleaseError>({ error: 'the breaking-change check is not available' }, 409)
    try {
      if (!(await deps.agentFor?.(repo)))
        throw new Error('no AI agent is configured for this repository')
      const { from, to } = await releases.compareRange(repo, {
        ...(input.from ? { from: input.from } : {}),
        ...(input.to ? { to: input.to } : {}),
      })
      return c.json<ReleaseCompareCheckStart>(
        await startUpgradeCheck(deps, {
          repo,
          from,
          to,
          actor: principal.id,
          ...(input.force ? { force: true } : {}),
        }),
      )
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/repo', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    const principal = authorize(c, 'releases:read', {
      kind: 'repo',
      repo: repoTarget(config, repo),
    })
    try {
      return c.json<ReleaseRepoView>(await releases.view(principal, repo))
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/detect', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    if (!config.forges[repo.forge])
      throw new HTTPException(404, { message: `forge ${repo.forge} is not configured` })
    try {
      return c.json<ReleaseDetectView>(await releases.detect(repo))
    } catch (error) {
      return readError(c, error)
    }
  })

  app.get('/releases/deploy', async (c) => {
    const repo = requireRepo(c.req.query('repo'))
    authorize(c, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) })
    const tag = c.req.query('tag')
    if (!tag) throw new HTTPException(400, { message: 'tag is required' })
    try {
      return c.json<DeployState>(await releases.deployOf(repo, tag))
    } catch (error) {
      return readError(c, error)
    }
  })

  return app
}
