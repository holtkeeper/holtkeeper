import { can } from '@holtkeeper/access'
import type { ApprovalsBannerBody, ApprovalsView } from '@holtkeeper/api'
import {
  APPROVALS_MD,
  APPROVAL_TEMPLATES,
  DEFAULT_BLOCKED_PATHS,
  RELEASE_CONDITIONS,
  blockingRulesProblems,
  renderApprovalsMd,
  rulesProblemText,
} from '@holtkeeper/approvals'
import type { RepoRef } from '@holtkeeper/forge'
import {
  type ApprovalDecision,
  ApprovalsFileVersionConflictError,
  type VirtualApprovalsFile,
} from '@holtkeeper/store'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import {
  bannerHidden,
  effectiveApprovals,
  forgetRepoApprovals,
  isConfigured,
  setBannerHidden,
} from '../approvals.ts'
import { syncApprovalBanners } from '../auto-approve.ts'
import {
  type AppContext,
  type Env,
  type ServerDeps,
  authorize,
  parseRepo,
  principalOf,
  readBody,
  repoKey,
} from '../context.ts'
import { sweepReleaseApprovals } from '../release-approvals.ts'

const DRY_RUN_DAYS = 30
const repoField = z.string().min(3).max(500)
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

const configSchema = z.object({
  release: z.object({
    enabled: z.boolean(),
    conditions: z.array(z.enum(RELEASE_CONDITIONS)).max(RELEASE_CONDITIONS.length),
    hours: z
      .object({
        days: z.enum(['weekdays', 'all']),
        from: clock,
        to: clock,
        timeZone: z
          .string()
          .min(1)
          .max(64)
          .refine((zone) => {
            try {
              return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }))
            } catch {
              return false
            }
          }, 'unknown time zone'),
      })
      .optional(),
  }),
  rules: z.object({
    enabled: z.boolean(),
    approveAll: z.boolean().optional(),
    text: z.string().max(50_000),
  }),
  blocked: z.array(z.string().trim().min(1).max(300)).max(200),
})

const updateSchema = z.object({
  repo: repoField,
  config: configSchema,
  expectedVersion: z.number().int().min(0).optional(),
})
const bannerSchema = z.object({ repo: repoField, hidden: z.boolean() })

const repoOf = (value: string): RepoRef => {
  const repo = parseRepo(value)
  if (!repo) throw new HTTPException(400, { message: 'repo must look like <forge>:<path>' })
  return repo
}

const manager = (c: AppContext, value: string) => {
  const repo = repoOf(value)
  authorize(c, 'repos:read', { kind: 'repo', repo })
  authorize(c, 'settings:write', { kind: 'repo', repo })
  return repo
}

/** The newest decision per merge request, newest first. */
function newestPerMergeRequest(decisions: readonly ApprovalDecision[]): ApprovalDecision[] {
  const seen = new Set<number>()
  return decisions.filter((decision) => {
    if (seen.has(decision.mergeRequest)) return false
    seen.add(decision.mergeRequest)
    return true
  })
}

/**
 * The Auto-approve tab (`/api/approvals*`): reading needs `repos:read` on the repository, every
 * change `settings:write` (maintainers through the synced manage grant, and super admins) and is
 * audit-logged. `PUT /approvals` writes the virtual APPROVALS.md, refusing rules that would be
 * ignored while the rules switch is on; a real file at the repository root still wins. `PUT /approvals/banner` hides or shows the setup banner.
 */
export function approvalRoutes(deps: ServerDeps) {
  const { store, now } = deps
  const app = new Hono<Env>()

  app.get('/approvals', async (c) => {
    const repo = repoOf(c.req.query('repo') ?? '')
    authorize(c, 'repos:read', { kind: 'repo', repo })
    const since = new Date(now().getTime() - DRY_RUN_DAYS * 86_400_000).toISOString()
    const [approvals, hidden, decisions] = await Promise.all([
      effectiveApprovals(deps, repo),
      bannerHidden(deps, repo),
      store.approvals.decisions({ repo: repoKey(repo), since, limit: 1000 }),
    ])
    const newest = newestPerMergeRequest(decisions)
    return c.json<ApprovalsView>({
      repo: repoKey(repo),
      canManage: can(principalOf(c), 'settings:write', { kind: 'repo', repo }),
      source: approvals.source,
      text: approvals.text,
      config: approvals.config,
      ...(approvals.source === 'repo' && {
        realFile: { path: APPROVALS_MD, text: approvals.text },
      }),
      ...(approvals.virtual && { virtual: approvals.virtual }),
      templates: APPROVAL_TEMPLATES,
      defaultBlocked: DEFAULT_BLOCKED_PATHS,
      bannerHidden: hidden,
      dryRun: {
        days: DRY_RUN_DAYS,
        total: newest.length,
        approvable: newest.filter(
          (decision) => decision.outcome === 'approved' || decision.outcome === 'would-approve',
        ).length,
        decisions: newest,
      },
    })
  })

  app.put('/approvals', async (c) => {
    const body = await readBody(c, updateSchema)
    const repo = manager(c, body.repo)
    const problems = blockingRulesProblems(body.config.rules)
    if (problems.length)
      throw new HTTPException(400, { message: problems.map(rulesProblemText).join(' ') })
    const before = await store.approvals.getFile(repoKey(repo))
    let file: VirtualApprovalsFile
    try {
      file = await store.approvals.putFile(
        {
          repo: repoKey(repo),
          text: renderApprovalsMd(body.config),
          at: now().toISOString(),
          by: principalOf(c).id,
        },
        body.expectedVersion,
      )
    } catch (error) {
      if (error instanceof ApprovalsFileVersionConflictError)
        throw new HTTPException(409, {
          message: `APPROVALS.md changed meanwhile (now version ${error.stored}); reload and try again`,
        })
      throw error
    }
    await forgetRepoApprovals(deps, repo)
    if (isConfigured({ source: 'virtual', text: file.text, config: body.config }))
      deps.onBackground?.(syncApprovalBanners(deps, repo, 'set-up').then(() => undefined))
    if (body.config.release.enabled)
      deps.onBackground?.(sweepReleaseApprovals(deps, [repo]).then(() => undefined))
    c.set('audit', {
      action: 'approvals.update',
      target: { type: 'approvals', id: repoKey(repo), repo: repoKey(repo) },
      details: {
        version: file.version,
        release: body.config.release.enabled,
        conditions: body.config.release.conditions,
        ...(body.config.release.hours && { hours: body.config.release.hours }),
        rules: body.config.rules.enabled,
        approveAll: Boolean(body.config.rules.approveAll),
        blocked: body.config.blocked,
        ...(before && { previousVersion: before.version }),
      },
    })
    return c.json<VirtualApprovalsFile>(file)
  })

  app.put('/approvals/banner', async (c) => {
    const body: ApprovalsBannerBody = await readBody(c, bannerSchema)
    const repo = manager(c, body.repo)
    await setBannerHidden(deps, repo, body.hidden)
    if (body.hidden)
      deps.onBackground?.(syncApprovalBanners(deps, repo, 'hidden').then(() => undefined))
    c.set('audit', {
      action: 'approvals.banner',
      target: { type: 'approvals', id: repoKey(repo), repo: repoKey(repo) },
      details: { hidden: body.hidden },
    })
    return c.json({ hidden: body.hidden })
  })

  return app
}
