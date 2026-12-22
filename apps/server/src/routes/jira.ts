import { type Action, type Principal, can } from '@holtkeeper/access'
import type {
  JiraBoardDetail,
  JiraBoardList,
  JiraDeliveryList,
  JiraOverview,
  JiraPreviewResult,
  JiraWebhookSecretResult,
  MyJiraConnectionView,
} from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import {
  type AppContext,
  type Env,
  ForbiddenException,
  type ServerDeps,
  authorize,
  principalOf,
  publicUrlOf,
  readBody,
} from '../context.ts'
import {
  JiraBoardNotFoundError,
  JiraNotConfiguredError,
  JiraWebhookAuthError,
  jiraQaServiceFor,
} from '../jira-qa/service.ts'
import {
  UserJiraInputError,
  UserJiraNotConfiguredError,
  userJiraServiceFor,
} from '../jira-qa/user-connection.ts'

const GLOBAL = { kind: 'global' } as const

const hasAction = (principal: Principal, action: Action): boolean =>
  principal.grants.some((grant) => grant.actions.includes('*') || grant.actions.includes(action))

const defaultsInputSchema = z.object({
  credentialId: z.string().trim().nullable().optional(),
  defaultLanguage: z.string().trim().max(40).nullable().optional(),
  keepEnglishTerms: z.boolean().optional(),
  repoScope: z.enum(['all-accessible', 'fleet']).optional(),
  settleSeconds: z.number().int().min(0).max(600).optional(),
})

const boardUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  testingStatuses: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  language: z.string().trim().max(40).nullable().optional(),
  keepEnglishTerms: z.boolean().nullable().optional(),
  onNoChanges: z.enum(['skip', 'short-note']).optional(),
  readQaComments: z.boolean().optional(),
  instructions: z.string().trim().max(1000).nullable().optional(),
})

const previewSchema = z.object({
  boardId: z.number().int().positive().optional(),
  issueKey: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_]+-\d+$/u, {
      message: 'must be a Jira issue key like ABC-123',
    }),
})

const userConnectSchema = z.object({
  email: z.string().trim().max(200).optional(),
  token: z.string().trim().min(1).max(2000),
})

const mapError = (error: unknown): never => {
  if (error instanceof JiraBoardNotFoundError)
    throw new HTTPException(404, { message: error.message })
  if (error instanceof JiraNotConfiguredError || error instanceof UserJiraNotConfiguredError)
    throw new HTTPException(409, { message: error.message })
  if (error instanceof UserJiraInputError) throw new HTTPException(400, { message: error.message })
  if (error instanceof JiraWebhookAuthError)
    throw new HTTPException(401, { message: error.message })
  throw error
}

function authorizeRead(c: AppContext) {
  const principal = principalOf(c)
  const allowed = can(principal, 'settings:read', GLOBAL) || hasAction(principal, 'releases:read')
  if (!allowed) throw new ForbiddenException('releases:read')
  return principal
}

/** HTTP routes for the Jira QA page (`/api/jira/*`) and incoming Jira webhooks (`/api/webhooks/jira/:secret`). */
export function jiraRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const service = jiraQaServiceFor(deps)
  const userJira = userJiraServiceFor(deps)

  app.get('/me/jira', async (c) => {
    const principal = principalOf(c)
    return c.json<MyJiraConnectionView>(
      await userJira.status(principal, publicUrlOf(deps, c)).catch(mapError),
    )
  })

  app.put('/me/jira', async (c) => {
    const principal = principalOf(c)
    const input = await readBody(c, userConnectSchema)
    const connected = await userJira.connect(principal, input, publicUrlOf(deps, c)).catch(mapError)
    c.set('audit', {
      action: 'user.jira_connect',
      target: { type: 'user', id: principal.id },
      ...(connected.account?.displayName
        ? { details: { jiraAccount: connected.account.displayName } }
        : {}),
    })
    return c.json<MyJiraConnectionView>(connected)
  })

  app.delete('/me/jira', async (c) => {
    const principal = principalOf(c)
    const disconnected = await userJira.disconnect(principal, publicUrlOf(deps, c)).catch(mapError)
    c.set('audit', {
      action: 'user.jira_disconnect',
      target: { type: 'user', id: principal.id },
    })
    return c.json<MyJiraConnectionView>(disconnected)
  })

  app.get('/jira/overview', async (c) => {
    const principal = authorizeRead(c)
    return c.json<JiraOverview>(
      await service.overview(principal, publicUrlOf(deps, c)).catch(mapError),
    )
  })

  app.put('/jira/defaults', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const input = await readBody(c, defaultsInputSchema)
    const updated = await service
      .updateDefaults(input, principal, publicUrlOf(deps, c))
      .catch(mapError)
    c.set('audit', {
      action: 'jira.defaults_update',
      target: { type: 'jira', id: 'defaults' },
      details: input,
    })
    return c.json<JiraOverview>(updated)
  })

  app.post('/jira/webhook/rotate', async (c) => {
    authorize(c, 'settings:write', GLOBAL)
    const result = await service.rotateWebhookSecret(publicUrlOf(deps, c)).catch(mapError)
    c.set('audit', {
      action: 'jira.webhook_rotate',
      target: { type: 'jira', id: 'webhook' },
    })
    return c.json<JiraWebhookSecretResult>(result, 201)
  })

  app.get('/jira/boards', async (c) => {
    const principal = authorizeRead(c)
    return c.json<JiraBoardList>(await service.listBoards(principal).catch(mapError))
  })

  app.post('/jira/boards/refresh', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const refreshed = await service.refreshBoards(principal).catch(mapError)
    c.set('audit', {
      action: 'jira.boards_refresh',
      target: { type: 'jira', id: 'boards' },
      details: { count: refreshed.boards.length },
    })
    return c.json<JiraBoardList>(refreshed)
  })

  app.get('/jira/boards/:id', async (c) => {
    const principal = authorizeRead(c)
    const boardId = Number(c.req.param('id'))
    if (!Number.isInteger(boardId) || boardId < 1) {
      throw new HTTPException(400, { message: 'board id must be a positive integer' })
    }
    return c.json<JiraBoardDetail>(await service.boardDetail(boardId, principal).catch(mapError))
  })

  app.patch('/jira/boards/:id', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const boardId = Number(c.req.param('id'))
    if (!Number.isInteger(boardId) || boardId < 1) {
      throw new HTTPException(400, { message: 'board id must be a positive integer' })
    }
    const input = await readBody(c, boardUpdateSchema)
    const updated = await service.updateBoard(boardId, input, principal).catch(mapError)
    c.set('audit', {
      action: 'jira.board_update',
      target: { type: 'jira-board', id: String(boardId) },
      details: input,
    })
    return c.json<JiraBoardDetail>(updated)
  })

  app.get('/jira/deliveries', async (c) => {
    authorizeRead(c)
    const boardIdRaw = c.req.query('boardId')
    const boardId = boardIdRaw ? Number(boardIdRaw) : undefined
    const statusRaw = c.req.query('status')
    const status =
      statusRaw === 'pending' ||
      statusRaw === 'processing' ||
      statusRaw === 'posted' ||
      statusRaw === 'skipped' ||
      statusRaw === 'failed'
        ? statusRaw
        : undefined
    const issueKey = c.req.query('issueKey')?.trim().toUpperCase() || undefined
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200)
    return c.json<JiraDeliveryList>(
      await service
        .listDeliveries({
          ...(boardId && Number.isInteger(boardId) ? { boardId } : {}),
          ...(status ? { status } : {}),
          ...(issueKey ? { issueKey } : {}),
          limit,
        })
        .catch(mapError),
    )
  })

  app.post('/jira/preview', async (c) => {
    const principal = authorizeRead(c)
    const canPreview =
      can(principal, 'settings:write', GLOBAL) || hasAction(principal, 'analyses:run')
    if (!canPreview) throw new ForbiddenException('analyses:run')
    const input = await readBody(c, previewSchema)
    return c.json<JiraPreviewResult>(
      await service
        .previewIssue({ ...input, post: false }, principal, publicUrlOf(deps, c))
        .catch(mapError),
    )
  })

  app.post('/jira/post', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const input = await readBody(c, previewSchema)
    return c.json<JiraPreviewResult>(
      await service
        .previewIssue({ ...input, post: true }, principal, publicUrlOf(deps, c))
        .catch(mapError),
    )
  })

  app.post('/webhooks/jira/:secret', async (c) => {
    const secret = c.req.param('secret')
    const body = await c.req.json().catch(() => undefined)
    const result = await service.handleWebhook(secret, body).catch(mapError)
    return c.json(result, result.enqueued > 0 ? 202 : 200)
  })

  return app
}
