import type { ApiError, ForbiddenError, MeResponse } from '@holtkeeper/api'
import { CredentialInputError, CredentialNotFoundError } from '@holtkeeper/credentials'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

import { authHostFor } from './access-sync.ts'
import { auditMiddleware } from './audit.ts'
import { type Env, ForbiddenException, type ServerDeps } from './context.ts'
import { createEventDispatcher } from './events.ts'
import { signInAccountOf } from './forge-actors.ts'
import { releaseVersion } from './health.ts'
import { repoHooks } from './repo-hooks.ts'
import { accessRoutes } from './routes/access.ts'
import { activityRoutes } from './routes/activity.ts'
import { aiCatalogRoutes } from './routes/ai-catalog.ts'
import { aiRoutes } from './routes/ai.ts'
import { analysisRoutes } from './routes/analyses.ts'
import { createApiSurface } from './routes/api-surface.ts'
import { approvalRoutes } from './routes/approvals.ts'
import { artifactRoutes } from './routes/artifacts.ts'
import { attachmentDownloadRoutes } from './routes/attachments.ts'
import { auditLogRoutes } from './routes/audit.ts'
import { auditRoutes } from './routes/audits.ts'
import { avatarRoutes, withAvatar } from './routes/avatars.ts'
import { backfillRoutes } from './routes/backfill.ts'
import { branchRoutes } from './routes/branches.ts'
import { configRoutes } from './routes/config.ts'
import { credentialRoutes } from './routes/credentials.ts'
import { databaseRoutes } from './routes/database.ts'
import { egressRoutes } from './routes/egress.ts'
import { figmaExportRoutes, figmaRoutes } from './routes/figma.ts'
import { homeRoutes, invalidateHome } from './routes/home.ts'
import { jiraRoutes } from './routes/jira.ts'
import { jobRoutes } from './routes/jobs.ts'
import { libraryIndexRoutes } from './routes/library-index.ts'
import { licensesRoutes } from './routes/licenses.ts'
import { limitRoutes } from './routes/limits.ts'
import { messageRoutes } from './routes/messages.ts'
import { onboardingRoutes } from './routes/onboarding.ts'
import { preferenceRoutes } from './routes/preferences.ts'
import { qaRoutes } from './routes/qa.ts'
import { releaseRoutes } from './routes/releases.ts'
import { repoAvatarRoutes } from './routes/repo-avatars.ts'
import { repoPageRoutes } from './routes/repo-page.ts'
import { repoReviewRoutes } from './routes/repo-review.ts'
import { repoRoutes } from './routes/repos.ts'
import { reviewActionRoutes } from './routes/review-actions.ts'
import { reviewRuleRoutes } from './routes/review-rules.ts'
import { reviewRoutes } from './routes/reviews.ts'
import { secretReportRoutes } from './routes/secret-reports.ts'
import { settingRoutes } from './routes/settings.ts'
import { slackEventRoutes } from './routes/slack-events.ts'
import { slackOpsRoutes } from './routes/slack-ops.ts'
import { slackSettingsRoutes } from './routes/slack-settings.ts'
import { snoozeRoutes } from './routes/snoozes.ts'
import { stackRoutes } from './routes/stack.ts'
import { storageRoutes } from './routes/storage.ts'
import { trackerRoutes } from './routes/trackers.ts'
import { updateRoutes } from './routes/updates.ts'
import { userGitLabRoutes } from './routes/user-gitlab.ts'
import { webhookRoutes } from './routes/webhooks.ts'
import { supplyToolsAccess } from './tools/repos.ts'
import { serverPoller } from './updates.ts'
import { catalogReachPolicy } from './visibility.ts'

/**
 * The HTTP application: `/api/*` for the UI and clients (`/api/auth/*` served by the active auth
 * provider), `/mcp` for agents, `/badge/*` and `/act/*` for the buttons in the bot's merge request
 * comments. Static UI files are added by `serveWeb`.
 */
export function createApp(deps: ServerDeps) {
  const app = new Hono<Env>()
  const supply = deps.supply ?? supplyToolsAccess(deps)
  const apiSurface = createApiSurface(deps)
  deps.auth.attach?.(authHostFor(deps))

  app.onError((error, c) => {
    if (error instanceof ForbiddenException) return c.json<ForbiddenError>(error.body(), 403)
    if (error instanceof HTTPException)
      return c.json<ApiError>({ error: error.message }, error.status)
    if (error instanceof CredentialInputError)
      return c.json<ApiError>({ error: error.message }, 400)
    if (error instanceof CredentialNotFoundError)
      return c.json<ApiError>({ error: error.message }, 404)
    console.error(error)
    return c.json<ApiError>({ error: 'internal error' }, 500)
  })

  app.use('*', async (c, next) => {
    const signedIn = await deps.auth.authenticate(c.req.raw)
    c.set('principal', signedIn ?? (await apiSurface.tokenPrincipal(c.req.raw, c.req.path)))
    await next()
  })
  app.route('/api', snoozeRoutes(deps))
  app.use('*', auditMiddleware(deps))
  app.use('/api/*', async (c, next) => {
    await next()
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.res.status >= 400) return
    if (
      c.req.path === '/api/slack/events' ||
      c.req.path === '/api/slack/interactions' ||
      c.req.path.startsWith('/api/webhooks/jira/')
    )
      return
    invalidateHome(deps)
  })

  app.all('/api/auth/*', async (c) => {
    const response = await deps.auth.handle?.(
      c.req.raw,
      c.req.path.slice('/api/auth'.length) || '/',
      c.get('principal'),
    )
    return response ?? c.json<ApiError>({ error: 'not found' }, 404)
  })

  app.all('/mcp', apiSurface.mcp)
  app.route('/', reviewActionRoutes(deps))
  app.route('/', figmaExportRoutes(deps))
  app.route('/', attachmentDownloadRoutes(deps))

  const api = new Hono<Env>()
  const version = releaseVersion(deps.version)
  api.get('/me', async (c) => {
    const publicUrl = deps.config.server?.publicUrl?.replace(/\/+$/, '')
    const principal = c.get('principal')
    const account =
      principal?.provider === 'users' ? await signInAccountOf(deps, principal.id) : undefined
    return c.json<MeResponse>({
      principal: await withAvatar(deps, principal),
      auth: deps.auth.info(),
      ...account,
      catalogReach: await catalogReachPolicy(deps.store.settings),
      ...(version && { version }),
      ...(publicUrl && { publicUrl }),
    })
  })
  api.route('/', avatarRoutes(deps))
  api.route('/', preferenceRoutes(deps))
  api.route('/', userGitLabRoutes(deps))
  api.route('/', figmaRoutes(deps))
  api.route('/', activityRoutes(deps))
  api.route('/', auditLogRoutes(deps))
  api.route('/', homeRoutes(deps))
  api.route('/', accessRoutes(deps))
  api.route('/', auditRoutes(deps, supply))
  api.route('/', repoRoutes(deps))
  api.route('/', onboardingRoutes(deps))
  api.route('/', analysisRoutes(deps))
  api.route('/', apiSurface.routes)
  api.route('/', libraryIndexRoutes(deps))
  api.route('/', stackRoutes(deps))
  api.route('/', licensesRoutes(supply))
  api.route('/', credentialRoutes(deps))
  api.route('/', limitRoutes(deps))
  api.route('/', messageRoutes(deps))
  api.route('/', settingRoutes(deps))
  api.route('/', jobRoutes(deps))
  api.route('/', repoAvatarRoutes(deps))
  api.route('/', releaseRoutes(deps))
  api.route('/', qaRoutes(deps))
  api.route('/', jiraRoutes(deps))
  api.route('/', reviewRoutes(deps))
  api.route('/', branchRoutes(deps))
  api.route('/', repoPageRoutes(deps))
  api.route('/', backfillRoutes(deps))
  api.route('/', reviewRuleRoutes(deps))
  api.route('/', approvalRoutes(deps))
  api.route('/', repoReviewRoutes(deps))
  api.route('/', secretReportRoutes(apiSurface.secretReports))
  const dispatch = createEventDispatcher(deps)
  const hooks = deps.store.kv ? repoHooks(deps.store.kv, deps.vault) : undefined
  const poller = serverPoller(deps, dispatch)
  api.route('/', webhookRoutes(deps, { dispatch, ...(hooks && { repoHooks: hooks }) }))
  api.route(
    '/',
    updateRoutes(deps, { ...(poller && { poller }), ...(hooks && { repoHooks: hooks }) }),
  )
  api.route('/', slackSettingsRoutes(deps))
  api.route('/', slackOpsRoutes(deps))
  api.route('/', slackEventRoutes(deps))
  api.route('/', configRoutes(deps))
  api.route('/', egressRoutes(deps))
  api.route('/', aiRoutes(deps))
  api.route('/', aiCatalogRoutes(deps))
  api.route('/', artifactRoutes(deps))
  api.route('/', storageRoutes(deps))
  api.route('/', databaseRoutes(deps))
  api.route('/', trackerRoutes(deps))
  api.all('*', (c) => c.json<ApiError>({ error: 'not found' }, 404))
  app.route('/api', api)

  return app
}
