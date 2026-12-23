import { type Action, type Principal, can } from '@holtkeeper/access'
import type {
  SlackKnowledgeIndexView,
  SlackOpsActivityView,
  SlackOpsChannelView,
  SlackOpsInspectedRepo,
  SlackOpsOverview,
  SlackOpsPlaybookTemplate,
  SlackOpsSimulateResult,
} from '@holtkeeper/api'
import type { SlackOpsMemoryRecord, SlackOpsWatcherRecord } from '@holtkeeper/store'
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
  DEFAULT_PLAYBOOK_TEMPLATE,
  SlackOpsNotFoundError,
  slackOpsServiceFor,
} from '../slack-ops/service.ts'

const GLOBAL = { kind: 'global' } as const

const hasAction = (principal: Principal, action: Action): boolean =>
  principal.grants.some((grant) => grant.actions.includes('*') || grant.actions.includes(action))

const scopeSchema = z.object({
  all: z.boolean().optional(),
  repos: z.array(z.string().trim().min(1).max(300)).max(200).optional(),
})

const channelUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['playbook', 'assistant']).optional(),
  scope: scopeSchema.optional(),
  boardIds: z.array(z.number().int()).max(100).optional(),
  triggerMode: z.enum(['smart', 'mention']).optional(),
  allowChannelMembers: z.boolean().optional(),
  playbook: z.string().max(12_000).optional(),
  notableJobPatterns: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
  language: z.string().trim().max(40).nullable().optional(),
})

const simulateSchema = z.object({
  channelId: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(4000),
})

const memoryCreateSchema = z.object({
  channelId: z.string().trim().min(1).max(80).optional(),
  repo: z.string().trim().min(1).max(300).optional(),
  kind: z.enum(['alias', 'convention', 'note']),
  key: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(500),
})

const playbookTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  playbook: z.string().trim().min(1).max(12_000),
})

const mapError = (error: unknown): never => {
  if (error instanceof SlackOpsNotFoundError)
    throw new HTTPException(404, { message: error.message })
  throw error
}

function authorizeRead(c: AppContext) {
  const principal = principalOf(c)
  const allowed = can(principal, 'settings:read', GLOBAL) || hasAction(principal, 'releases:read')
  if (!allowed) throw new ForbiddenException('releases:read')
  return principal
}

export function slackOpsRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const service = slackOpsServiceFor(deps)

  const ensureChannelRead = async (principal: Principal, channelId: string) => {
    const allowed = await service.canAccessChannel(principal, channelId).catch(mapError)
    if (!allowed) throw new ForbiddenException('settings:read')
  }

  app.get('/slack/ops/overview', async (c) => {
    const principal = authorizeRead(c)
    return c.json<SlackOpsOverview>(
      await service.overview(publicUrlOf(deps, c), principal).catch(mapError),
    )
  })

  app.get('/slack/ops/template', (c) => {
    authorizeRead(c)
    return c.json<{ playbook: string }>({ playbook: DEFAULT_PLAYBOOK_TEMPLATE })
  })

  app.get('/slack/ops/templates', async (c) => {
    authorizeRead(c)
    return c.json<{ templates: SlackOpsPlaybookTemplate[] }>({
      templates: await service.listTemplates().catch(mapError),
    })
  })

  app.post('/slack/ops/templates', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const input = await readBody(c, playbookTemplateSchema)
    const created = await service.createTemplate(input, principal.name).catch(mapError)
    c.set('audit', {
      action: 'slack_ops.template_add',
      target: { type: 'slack_ops_template', id: created.id },
      details: { name: created.name },
    })
    return c.json<SlackOpsPlaybookTemplate>(created, 201)
  })

  app.patch('/slack/ops/templates/:id', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const id = c.req.param('id')
    if (id.startsWith('builtin:')) {
      throw new HTTPException(400, { message: 'Built-in templates cannot be modified' })
    }
    const input = await readBody(c, playbookTemplateSchema)
    const updated = await service.updateTemplate(id, input, principal.name).catch(mapError)
    c.set('audit', {
      action: 'slack_ops.template_update',
      target: { type: 'slack_ops_template', id },
      details: { name: updated.name },
    })
    return c.json<SlackOpsPlaybookTemplate>(updated)
  })

  app.delete('/slack/ops/templates/:id', async (c) => {
    authorize(c, 'settings:write', GLOBAL)
    const id = c.req.param('id')
    if (id.startsWith('builtin:')) {
      throw new HTTPException(400, { message: 'Built-in templates cannot be deleted' })
    }
    const removed = await service.deleteTemplate(id).catch(mapError)
    if (!removed) throw new HTTPException(404, { message: `Unknown playbook template ${id}` })
    c.set('audit', {
      action: 'slack_ops.template_delete',
      target: { type: 'slack_ops_template', id },
    })
    return c.json<{ ok: true }>({ ok: true })
  })

  app.get('/slack/ops/channels', async (c) => {
    const principal = authorizeRead(c)
    return c.json<{ channels: SlackOpsChannelView[] }>({
      channels: await service.listChannels(principal).catch(mapError),
    })
  })

  app.post('/slack/ops/channels/refresh', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const channels = await service.refreshChannels(principal.id).catch(mapError)
    c.set('audit', {
      action: 'slack_ops.channels_refresh',
      target: { type: 'slack_ops', id: 'channels' },
      details: { count: channels.length },
    })
    return c.json<{ channels: SlackOpsChannelView[] }>({ channels })
  })

  app.get('/slack/ops/channels/:id', async (c) => {
    const principal = authorizeRead(c)
    const id = c.req.param('id')
    await ensureChannelRead(principal, id)
    return c.json<SlackOpsChannelView>(await service.getChannel(id).catch(mapError))
  })

  app.patch('/slack/ops/channels/:id', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const id = c.req.param('id')
    const input = await readBody(c, channelUpdateSchema)
    const updated = await service.updateChannel(id, input, principal.id).catch(mapError)
    c.set('audit', {
      action: 'slack_ops.channel_update',
      target: { type: 'slack_ops_channel', id },
      details: input,
    })
    return c.json<SlackOpsChannelView>(updated)
  })

  app.get('/slack/ops/channels/:id/inspect', async (c) => {
    const principal = authorizeRead(c)
    const id = c.req.param('id')
    await ensureChannelRead(principal, id)
    const repos = await service.inspectChannel(id).catch(mapError)
    return c.json<{ repos: SlackOpsInspectedRepo[] }>({ repos })
  })

  app.post('/slack/ops/simulate', async (c) => {
    const principal = authorizeRead(c)
    const canSimulate =
      can(principal, 'settings:write', GLOBAL) || hasAction(principal, 'analyses:run')
    if (!canSimulate) throw new ForbiddenException('analyses:run')
    const input = await readBody(c, simulateSchema)
    await ensureChannelRead(principal, input.channelId)
    return c.json<SlackOpsSimulateResult>(
      await service.simulate(input.channelId, input.text).catch(mapError),
    )
  })

  app.post('/slack/ops/simulate/stream', async (c) => {
    const principal = authorizeRead(c)
    const canSimulate =
      can(principal, 'settings:write', GLOBAL) || hasAction(principal, 'analyses:run')
    if (!canSimulate) throw new ForbiddenException('analyses:run')
    const input = await readBody(c, simulateSchema)
    await ensureChannelRead(principal, input.channelId)
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string, data: unknown) => {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
        }
        try {
          const result = await service.simulate(input.channelId, input.text, (ev) => {
            send('progress', ev)
          })
          send('result', result)
        } catch (error) {
          send('error', { error: error instanceof Error ? error.message : String(error) })
        } finally {
          controller.close()
        }
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  app.get('/slack/ops/memories', async (c) => {
    authorize(c, 'settings:read', GLOBAL)
    const channelId = c.req.query('channelId')?.trim() || undefined
    const repo = c.req.query('repo')?.trim() || undefined
    const memories = await service
      .listMemories({
        ...(channelId ? { channelId } : {}),
        ...(repo ? { repo } : {}),
      })
      .catch(mapError)
    return c.json<{ memories: SlackOpsMemoryRecord[] }>({ memories })
  })

  app.post('/slack/ops/memories', async (c) => {
    const principal = authorize(c, 'settings:write', GLOBAL)
    const input = await readBody(c, memoryCreateSchema)
    const created = await service.addMemory(input, principal.name).catch(mapError)
    c.set('audit', {
      action: 'slack_ops.memory_add',
      target: { type: 'slack_ops_memory', id: created.id },
      details: { kind: created.kind, key: created.key },
    })
    return c.json<SlackOpsMemoryRecord>(created, 201)
  })

  app.delete('/slack/ops/memories/:id', async (c) => {
    authorize(c, 'settings:write', GLOBAL)
    const id = c.req.param('id')
    const removed = await service.deleteMemory(id).catch(mapError)
    if (!removed) throw new HTTPException(404, { message: `Unknown memory ${id}` })
    c.set('audit', {
      action: 'slack_ops.memory_delete',
      target: { type: 'slack_ops_memory', id },
    })
    return c.json<{ ok: true }>({ ok: true })
  })

  app.get('/slack/ops/activity', async (c) => {
    authorize(c, 'settings:read', GLOBAL)
    const channelId = c.req.query('channelId')?.trim() || undefined
    return c.json<SlackOpsActivityView>(await service.activity(channelId).catch(mapError))
  })

  app.post('/slack/ops/watchers/:id/cancel', async (c) => {
    authorize(c, 'settings:write', GLOBAL)
    const id = c.req.param('id')
    const watcher = await service.cancelWatcher(id).catch(mapError)
    c.set('audit', {
      action: 'slack_ops.watcher_cancel',
      target: { type: 'slack_ops_watcher', id },
    })
    return c.json<SlackOpsWatcherRecord>(watcher)
  })

  app.post('/slack/ops/knowledge/sync', async (c) => {
    authorize(c, 'settings:write', GLOBAL)
    const status = await service.syncKnowledge().catch(mapError)
    c.set('audit', {
      action: 'slack_ops.knowledge_sync',
      target: { type: 'slack_ops', id: 'knowledge' },
      details: {
        jiraIssues: status.jiraIssues,
        confluencePages: status.confluencePages,
        confluenceAuthMode: status.confluenceAuthMode,
      },
    })
    return c.json<SlackKnowledgeIndexView>(status)
  })

  return app
}
