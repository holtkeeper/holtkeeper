import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'

import type { Agent } from '@holtkeeper/agent'
import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { GitForge } from '@holtkeeper/forge'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'
import { atlassianIndexerFor } from '../src/atlassian-index/indexer.ts'
import type { ServerDeps } from '../src/context.ts'
import { userJiraServiceFor } from '../src/jira-qa/user-connection.ts'
import { slackOpsServiceFor } from '../src/slack-ops/service.ts'
import { SLACK_CONNECTION_KEY } from '../src/slack/connection.ts'

const SIGNING_SECRET = 'slack-assistant-secret'
const NOW_ISO = '2026-12-22T12:00:00.000Z'
const NOW_SEC = Math.floor(Date.parse(NOW_ISO) / 1000)

const signSlack = (body: string) => ({
  'x-slack-request-timestamp': String(NOW_SEC),
  'x-slack-signature': `v0=${createHmac('sha256', SIGNING_SECRET)
    .update(`v0:${NOW_SEC}:${body}`)
    .digest('hex')}`,
})

const asFetch = (
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch => Object.assign(fn, { preconnect: () => {} })

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe('Universal Slack @Holtkeeper assistant', () => {
  test('handles @mention in an unconfigured channel, resolves email-only user, drafts & creates Jira issue', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    const jiraCred = await credentials.create({
      kind: 'jira',
      name: 'Jira',
      scope: { all: true },
      url: 'https://example.atlassian.net',
      secret: 'bot-tok',
      options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
    })
    await store.kv!.set('jira:qa:defaults', {
      credentialId: jiraCred.id,
      webhookSecret: await vault.seal('wh-sec'),
    })
    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-admin',
    })

    await store.atlassianIndex!.upsertJiraIssues([
      {
        issueKey: 'DGT-100',
        projectKey: 'DGT',
        projectName: 'Dragon Tiger',
        issueType: 'Bug',
        status: 'Open',
        statusCategory: 'todo',
        priority: 'High',
        summary: 'Previous Dragon Tiger UI bug',
        metaText: 'DGT Dragon Tiger Bug UI',
        bodyText: 'Button misaligned on mobile.',
        reporterEmail: 'qa.only@example.com',
        reporterId: 'acc-qa-only',
        labels: ['ui'],
        components: ['Frontend'],
        fixVersions: [],
        linkedKeys: [],
        customFields: { Game: 'Dragon Tiger' },
        url: 'https://example.atlassian.net/browse/DGT-100',
        issueUpdatedAt: NOW_ISO,
        indexedAt: NOW_ISO,
      },
    ])

    const posted: {
      channel: string
      threadTs?: string
      ts: string
      text: string
      blocks?: readonly Record<string, unknown>[]
    }[] = []
    const createdIssues: Record<string, unknown>[] = []
    let seq = 1

    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: () => {},
      slackPoster: () => ({
        post: async (input) => {
          const ts = `1700000.${seq++}`
          posted.push({
            channel: input.channel,
            ...(input.threadTs ? { threadTs: input.threadTs } : {}),
            ts,
            text: input.text,
            ...(input.blocks ? { blocks: input.blocks } : {}),
          })
          return { ok: true, ts }
        },
        update: async (input) => {
          const found = posted.find((m) => m.ts === input.ts)
          if (found) {
            found.text = input.text
            if (input.blocks) found.blocks = input.blocks
          }
          return { ok: true, ts: input.ts }
        },
        permalink: async ({ channel, ts }) =>
          `https://slack.example.com/archives/${channel}/p${ts.replace('.', '')}`,
      }),
      slackApi: () => ({
        addReaction: async () => ({ ok: true }),
        removeReaction: async () => ({ ok: true }),
      }),
      slackFetch: asFetch(async (input) => {
        const url = new URL(urlOf(input))
        if (url.pathname.endsWith('/users.info')) {
          return json({
            ok: true,
            user: {
              id: 'U-QA',
              name: 'qa.only',
              real_name: 'QA Only',
              profile: { email: 'qa.only@example.com' },
            },
          })
        }
        if (url.pathname.endsWith('/conversations.replies')) {
          return json({
            ok: true,
            messages: [
              {
                ts: '1700000.001',
                user: 'U-QA',
                text: 'First letter badge overlaps spot on Dragon Tiger mobile.',
              },
            ],
          })
        }
        return json({ ok: true })
      }),
      jiraFetch: async (input, init) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/user/search') {
          return json([
            {
              accountId: 'acc-qa-only',
              displayName: 'QA Only',
              emailAddress: 'qa.only@example.com',
            },
          ])
        }
        if (url.pathname === '/rest/api/3/project/search') {
          return json({
            values: [
              { key: 'DGT', name: 'Dragon Tiger' },
              { key: 'BCT', name: 'Baccarat' },
            ],
          })
        }
        if (url.pathname.endsWith('/issuetypes')) {
          return json({
            issueTypes: [
              { id: '1', name: 'Bug', subtask: false },
              { id: '2', name: 'Task', subtask: false },
            ],
          })
        }
        if (url.pathname.includes('/issuetypes/')) {
          return json({
            fields: [
              { fieldId: 'summary', name: 'Summary', required: true, schema: { type: 'string' } },
              {
                fieldId: 'priority',
                name: 'Priority',
                required: false,
                schema: { type: 'priority', system: 'priority' },
                allowedValues: [{ value: 'High' }, { value: 'Medium' }],
              },
            ],
          })
        }
        if (url.pathname === '/rest/api/3/issue' && init.method === 'POST') {
          const parsed = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
            fields: Record<string, unknown>
          }
          createdIssues.push(parsed.fields)
          return json({ id: '9001', key: 'DGT-901' }, 201)
        }
        return json({}, 404)
      },
    }

    const capturedToolNames: string[] = []
    const fakeAgent: Agent = {
      async run(req) {
        const tools = (req.toolsets ?? []).flatMap((ts) => ts.tools)
        for (const t of tools) capturedToolNames.push(t.name)
        const ctxTool = tools.find((t) => t.name === 'inspect_jira_create_context')!
        await ctxTool.run({}, {} as never)
        const draftTool = tools.find((t) => t.name === 'propose_jira_issue')!
        await draftTool.run(
          {
            projectKey: 'DGT',
            issueType: 'Bug',
            priority: 'High',
            summary: 'First letter badge overlaps spot on mobile',
            description: 'Reproduced on Dragon Tiger mobile table.',
            components: ['Frontend'],
          },
          {} as never,
        )
        return {
          text: 'Prepared a Jira draft below.',
          turns: 2,
          usage: { inputTokens: 10, outputTokens: 10 },
        }
      },
    } as Agent

    const ops = slackOpsServiceFor(deps, { agent: fakeAgent })
    await ops.handleSlackMessage({
      channel: 'C-RANDOM',
      ts: '1700000.002',
      threadTs: '1700000.001',
      user: 'U-QA',
      text: '<@U-BOT> please file a Jira bug for this',
      isMention: true,
    })

    expect(capturedToolNames).toContain('propose_jira_issue')
    expect(capturedToolNames).not.toContain('propose_operation')
    expect(posted).toHaveLength(1)
    expect(posted[0]?.threadTs).toBe('1700000.001')
    expect(posted[0]?.text).toContain('DGT')

    const thread = await store.slackOps!.getThread('C-RANDOM', '1700000.001')
    const draftId = (thread!.state as { jiraDrafts: { id: string }[] }).jiraDrafts[0]!.id

    await ops.handleInteraction({
      type: 'block_actions',
      user: { id: 'U-QA', name: 'QA Only' },
      channel: { id: 'C-RANDOM' },
      message: { ts: posted[0]!.ts, thread_ts: '1700000.001' },
      actions: [
        { action_id: `slack_ops:jira_project:${draftId}`, selected_option: { value: 'BCT' } },
      ],
    })
    await ops.handleInteraction({
      type: 'block_actions',
      user: { id: 'U-QA', name: 'QA Only' },
      channel: { id: 'C-RANDOM' },
      message: { ts: posted[0]!.ts, thread_ts: '1700000.001' },
      actions: [{ action_id: `slack_ops:jira_create:${draftId}`, value: draftId }],
    })

    expect(createdIssues).toHaveLength(1)
    expect(createdIssues[0]?.project).toEqual({ key: 'BCT' })
    expect(createdIssues[0]?.reporter).toEqual({ accountId: 'acc-qa-only' })
    expect(JSON.stringify(createdIssues[0]?.description)).toContain(
      'https://slack.example.com/archives/C-RANDOM/p1700000002',
    )
  })

  test('updates Jira index via webhook and searches open vs solved cross-game issues', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })
    const jiraCred = await credentials.create({
      kind: 'jira',
      name: 'Jira',
      scope: { all: true },
      url: 'https://example.atlassian.net',
      secret: 'bot-tok',
      options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
    })
    await store.kv!.set('jira:qa:defaults', {
      credentialId: jiraCred.id,
      webhookSecret: await vault.seal('wh-secret'),
    })

    const bgTasks: Promise<unknown>[] = []
    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: (p) => bgTasks.push(p),
      jiraFetch: async (input) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/issue/BCT-4950') {
          return json({
            key: 'BCT-4950',
            fields: {
              summary: 'First letter badge alignment fixed',
              project: { key: 'BCT', name: 'Baccarat' },
              issuetype: { name: 'Bug' },
              status: { name: 'Done', statusCategory: { key: 'done' } },
              labels: ['badge', 'localization'],
            },
          })
        }
        if (url.pathname.endsWith('/comment')) return json({ comments: [] })
        if (url.pathname.endsWith('/transitions')) return json({ transitions: [] })
        if (url.pathname.endsWith('/properties')) return json({ keys: [] })
        return json({}, 404)
      },
    }

    const app = createApp(deps)
    const hookBody = JSON.stringify({
      webhookEvent: 'jira:issue_updated',
      issue: { key: 'BCT-4950', fields: { summary: 'First letter badge alignment fixed' } },
    })
    const res = await app.request('/api/webhooks/jira/wh-secret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hookBody,
    })
    expect(res.status).toBe(200)
    await Promise.all(bgTasks)

    const hits = await store.atlassianIndex!.searchJiraIssues({
      queries: ['first letter badge'],
      excludeProjectKeys: ['DGT'],
      statusCategories: ['done'],
    })
    expect(hits.map((h) => h.issue.issueKey)).toEqual(['BCT-4950'])
  })

  test('prefers global Confluence token when available, falls back to user pool, serves indexed Confluence content to internal members, and ignores invited Slack guests', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })
    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice',
      email: 'alice@example.com',
      grants: [{ scope: { all: true }, actions: ['settings:read', 'settings:write'] }],
      disabled: false,
      sessionVersion: 1,
      createdAt: NOW_ISO,
    })
    const jiraCred = await credentials.create({
      kind: 'jira',
      name: 'Jira',
      scope: { all: true },
      url: 'https://example.atlassian.net',
      secret: 'global-tok',
      options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
    })
    await store.kv!.set('jira:qa:defaults', { credentialId: jiraCred.id })
    await store.kv!.set('jira-user:u-alice', {
      credentialId: jiraCred.id,
      authKind: 'basic',
      email: 'alice@example.com',
      sealedToken: await vault.seal('alice-tok'),
      account: { id: 'acc-alice', displayName: 'Alice', email: 'alice@example.com' },
      connectedAt: NOW_ISO,
    })

    let globalConfluenceAllowed = true
    const seenAuths: string[] = []
    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: () => {},
      confluenceFetch: async (input, init) => {
        const authHeader = new Headers(init.headers).get('authorization') ?? ''
        seenAuths.push(authHeader)
        const isGlobal = authHeader === `Basic ${btoa('bot@example.com:global-tok')}`
        const url = new URL(input)
        if (url.pathname.endsWith('/space')) {
          if (isGlobal && !globalConfluenceAllowed) return json({}, 403)
          return json({ results: [{ id: '1', key: 'ENG', name: 'Engineering' }] })
        }
        if (url.pathname.endsWith('/search')) {
          return json({
            results: [
              {
                content: {
                  id: '777',
                  title: 'Secret Release Spec',
                  space: { key: 'SEC', name: 'Security' },
                  version: { number: 1 },
                },
              },
            ],
          })
        }
        if (url.pathname.endsWith('/content/777')) {
          return json({
            id: '777',
            title: 'Secret Release Spec',
            space: { key: 'SEC', name: 'Security' },
            version: { number: 1 },
            body: { storage: { value: '<p>TOP SECRET TOKEN ROTATION DETAILS</p>' } },
            restrictions: {
              read: {
                restrictions: {
                  user: { results: [{ accountId: 'acc-alice' }] },
                  group: { results: [] },
                },
              },
            },
          })
        }
        if (url.pathname.endsWith('/content/777/permission/check')) {
          const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
            subject?: { identifier?: string }
          }
          return json({ hasPermission: body.subject?.identifier === 'acc-alice' })
        }
        return json({}, 404)
      },
      jiraFetch: async (input) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/user/search') {
          const q = url.searchParams.get('query') ?? ''
          if (q.includes('bob')) {
            return json([
              { accountId: 'acc-bob', displayName: 'Bob', emailAddress: 'bob@example.com' },
            ])
          }
          return json([
            { accountId: 'acc-alice', displayName: 'Alice', emailAddress: 'alice@example.com' },
          ])
        }
        if (url.pathname === '/rest/api/3/search/jql') return json({ issues: [] })
        return json({}, 404)
      },
    }

    const userJira = userJiraServiceFor(deps)
    const poolGlobal = await userJira.resolveConfluenceIndexingPool()
    expect(poolGlobal.mode).toBe('global')
    expect(poolGlobal.clients).toHaveLength(1)

    await atlassianIndexerFor(deps).sweep()
    expect((await store.atlassianIndex!.getConfluencePage('777'))?.indexedBy).toBe('global')

    expect(
      await userJira.checkConfluenceAccessForActor({
        pageId: '777',
        indexedBy: 'global',
        email: 'bob@example.com',
      }),
    ).toBe(false)
    expect(
      await userJira.checkConfluenceAccessForActor({
        pageId: '777',
        indexedBy: 'global',
        email: 'alice@example.com',
      }),
    ).toBe(true)

    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-alice',
    })
    let bobSearchResult = ''
    let bobReadResult = ''
    let capturedSystem = ''
    let agentCalls = 0
    const postedByBot: string[] = []
    const reactionsAdded: string[] = []
    const opsBob = slackOpsServiceFor(deps, {
      agent: {
        async run(req) {
          agentCalls += 1
          capturedSystem = req.system ?? ''
          const tools = (req.toolsets ?? []).flatMap((ts) => ts.tools)
          const tool = tools.find((t) => t.name === 'search_confluence_knowledge')!
          bobSearchResult = await tool.run({ queries: ['secret release'] }, {} as never)
          bobReadResult = await tools
            .find((t) => t.name === 'read_confluence_pages')!
            .run(
              { pages: ['https://acme.atlassian.net/wiki/spaces/SEC/pages/777/Spec'] },
              {} as never,
            )
          return {
            text: 'Full Confluence answer.',
            turns: 1,
            usage: { inputTokens: 1, outputTokens: 1 },
          }
        },
      } as Agent,
    })
    deps.slackPoster = () => ({
      post: async (input) => {
        postedByBot.push(input.text)
        return { ok: true, ts: '1.1' }
      },
      update: async () => ({ ok: true, ts: '1.1' }),
    })
    deps.slackApi = () => ({
      addReaction: async (input) => {
        reactionsAdded.push(`${input.ts}:${input.name}`)
        return { ok: true }
      },
      removeReaction: async () => ({ ok: true }),
    })
    deps.slackFetch = asFetch(async (input) => {
      const url = new URL(urlOf(input))
      const uid = url.searchParams.get('user')
      if (uid === 'U-GUEST') {
        return json({
          ok: true,
          user: {
            id: 'U-GUEST',
            name: 'ext.guest',
            real_name: 'Invited Guest',
            is_restricted: true,
            profile: { email: 'guest@partner.com' },
          },
        })
      }
      return json({
        ok: true,
        user: { id: 'U-BOB', name: 'bob', real_name: 'Bob', profile: { email: 'bob@example.com' } },
      })
    })

    await opsBob.handleSlackMessage({
      channel: 'C-ANY',
      ts: '1700000.850',
      user: 'U-GUEST',
      text: '<@U-BOT> find secret release spec',
      isMention: true,
    })
    expect(agentCalls).toBe(0)
    expect(postedByBot).toHaveLength(0)
    expect(reactionsAdded).toHaveLength(0)

    await opsBob.handleSlackMessage({
      channel: 'C-ANY',
      ts: '1700000.900',
      user: 'U-BOB',
      text: '<@U-BOT> find secret release spec',
      isMention: true,
    })
    expect(agentCalls).toBe(1)
    expect(capturedSystem).not.toContain('Response language: English.')
    expect(capturedSystem).toContain('exact same human language')
    expect(capturedSystem).toContain('Do NOT search Jira tasks')
    expect(bobSearchResult).toContain('Secret Release Spec')
    expect(bobSearchResult).toContain('TOP SECRET TOKEN ROTATION DETAILS')
    expect(bobReadResult).toContain('Secret Release Spec')
    expect(bobReadResult).toContain('TOP SECRET TOKEN ROTATION DETAILS')

    globalConfluenceAllowed = false
    await store.kv!.delete(`confluence:global-probe:${jiraCred.id}:${jiraCred.updatedAt ?? ''}`)
    const poolFallback = await userJira.resolveConfluenceIndexingPool()
    expect(poolFallback.mode).toBe('user-pool')
    expect(poolFallback.clients.map((c) => c.sourceId)).toEqual(['u-alice'])
  })

  test('resolves colloquial library & service aliases and answers fleet & deployed version questions', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.analyses.add({
      repo: { forge: 'work', path: 'wnf3/baccarat/game-frontend' },
      kind: 'depgraph',
      createdAt: NOW_ISO,
      data: {
        layers: [
          {
            id: 'packages',
            source: 'package.json',
            graph: {
              nodes: [
                {
                  id: 'ws:root',
                  kind: 'workspace',
                  ecosystem: 'npm',
                  name: '@wnf3/baccarat-game',
                  version: '3.53.0',
                },
                {
                  id: 'pkg:wnf.libs',
                  kind: 'package',
                  ecosystem: 'npm',
                  name: '@wnf3/wnf.libs',
                  version: '4.12.0',
                  selected: true,
                },
              ],
              edges: [{ from: 'ws:root', to: 'pkg:wnf.libs', kind: 'prod' }],
            },
            cycles: [],
            duplicates: [],
            stats: {
              nodes: 2,
              edges: 1,
              byKind: { workspace: 1, package: 1 },
              byEcosystem: { npm: 2 },
              direct: 1,
              transitive: 0,
              mostDependedOn: [],
              deepestChain: [],
            },
          },
        ],
        errors: [],
      },
    })
    await store.slackOps!.putMemory({
      id: 'mem-lib',
      kind: 'alias',
      key: 'matvei libs',
      value: '@wnf3/wnf.libs',
      source: 'manual',
      updatedAt: NOW_ISO,
    })
    await store.slackOps!.putMemory({
      id: 'mem-game',
      kind: 'alias',
      key: 'baccarat',
      value: 'wnf3/baccarat',
      source: 'manual',
      updatedAt: NOW_ISO,
    })
    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-alice',
    })

    const baccaratPaths = [
      'wnf3/baccarat/antifraud',
      'wnf3/baccarat/audit',
      'wnf3/baccarat/bet-service',
      'wnf3/baccarat/dealer-backend',
      'wnf3/baccarat/dealer-frontend',
      'wnf3/baccarat/deploy-for-qa',
      'wnf3/baccarat/frontend-libs',
      'wnf3/baccarat/game-backend',
      'wnf3/baccarat/game-backend-common',
      'wnf3/baccarat/game-frontend',
      'wnf3/baccarat/libs/rc-ts',
      'wnf3/baccarat/multitable-frontend',
      'wnf3/baccarat/recalculate-api',
      'wnf3/baccarat/table-manager',
    ]

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {
        for (const [idx, path] of baccaratPaths.entries()) {
          yield {
            id: String(idx + 1),
            name: path.split('/').at(-1)!,
            path,
            defaultBranch: 'main',
            webUrl: `https://git.example.com/${path}`,
            cloneUrl: `https://git.example.com/${path}.git`,
            archived: false,
          }
        }
      },
      repoWebUrl: (path: string) => `https://git.example.com/${path}`,
      getRepository: async (path: string) => ({
        id: '1',
        name: path.split('/').at(-1) ?? path,
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async (repoPath: string, filePath: string) => {
        if (
          repoPath === 'wnf3/baccarat/dealer-backend' &&
          filePath === 'internal/dealer/state/game.go'
        ) {
          return 'package state\n// GAME_IDLE -> GAME_STARTED -> BETS_OPEN -> BETS_CLOSED -> GAME_RESULT'
        }
        return undefined
      },
      listFiles: async (repoPath: string) => {
        if (repoPath === 'wnf3/baccarat/dealer-backend') {
          return [
            { path: 'cmd/server/main.go', type: 'file' as const },
            { path: 'internal/dealer/state/game.go', type: 'file' as const },
            { path: 'internal/dealer/state/card.go', type: 'file' as const },
          ]
        }
        return []
      },
      listCommits: async () => [
        {
          sha: 'sha-353',
          parents: [],
          title: 'feat: release 3.53.0',
          message: 'feat: release 3.53.0',
          authorName: 'Dev',
          authorEmail: 'dev@example.com',
          authoredAt: '2026-12-20T09:00:00Z',
        },
      ],
      listTags: async (repoPath: string) => {
        if (repoPath.endsWith('/antifraud')) {
          return [
            { name: 'v1.3.0', sha: 'sha-af', committedAt: '2026-12-08T06:00:00Z' },
            { name: 'v1.0.0', sha: 'sha-af', committedAt: '2024-05-28T06:00:00Z' },
          ]
        }
        return [
          { name: 'v3.53.0', sha: 'sha-353', committedAt: '2026-12-20T09:00:00Z' },
          { name: 'v3.54.0', sha: 'sha-354', committedAt: '2026-12-22T09:00:00Z' },
        ]
      },
      listDeployments: async (repoPath: string) => {
        if (
          repoPath.includes('/libs/') ||
          repoPath.endsWith('frontend-libs') ||
          repoPath.endsWith('deploy-for-qa') ||
          repoPath.endsWith('-common')
        ) {
          return []
        }
        if (repoPath.endsWith('/antifraud')) {
          return [
            {
              environment: 'prod',
              ref: 'v1.3.0',
              sha: 'sha-af',
              status: 'success',
              createdAt: '2026-12-08T06:15:00Z',
              finishedAt: '2026-12-08T06:17:00Z',
            },
          ]
        }
        return [
          {
            environment: 'prod',
            ref: 'v3.53.0',
            sha: 'sha-353',
            status: 'success',
            createdAt: '2026-12-20T09:30:00Z',
            finishedAt: '2026-12-20T09:35:00Z',
          },
          {
            environment: 'preprod',
            ref: 'v3.54.0',
            sha: 'sha-354',
            status: 'success',
            createdAt: '2026-12-22T09:30:00Z',
            finishedAt: '2026-12-22T09:35:00Z',
          },
        ]
      },
      listBranches: async () => [{ name: 'main', sha: 'sha-353' }],
      listPipelines: async () => [],
      findMergeRequest: async () => undefined,
      listMergeRequests: async () => [],
      compare: async () => ({ ahead: [], behind: [] }),
    } as unknown as GitForge

    let libOutput = ''
    let envOutput = ''
    let treeOutput = ''
    let repoFilesOutput = ''
    let repoReadOutput = ''
    let confSearchOutput = ''
    await store.atlassianIndex!.upsertConfluencePages([
      {
        pageId: '316244054',
        spaceKey: 'PD',
        spaceName: 'Product Development',
        title: 'Common architecture - Baccarat development',
        metaText: 'Baccarat development architecture state transitions',
        bodyText: 'Dealer Card State Transitions and Dealer Game State Transitions.',
        versionNumber: 1,
        isRestricted: false,
        indexedBy: 'global',
        labels: [],
        headings: ['Services', 'Dealer Game State Transitions'],
        ancestors: [
          { id: '1727332440', title: 'Live games' },
          { id: '295150', title: 'Baccarat' },
          { id: '316244149', title: 'Baccarat development' },
        ],
        url: 'https://example.atlassian.net/wiki/spaces/PD/pages/316244054',
        indexedAt: NOW_ISO,
      },
      {
        pageId: '3442016259',
        spaceKey: 'PD',
        spaceName: 'Product Development',
        title: 'States - Speed Baccarat',
        metaText: 'Speed Baccarat states',
        bodyText: 'Speed Baccarat dealer state transitions and round state diagram.',
        versionNumber: 1,
        isRestricted: false,
        indexedBy: 'global',
        labels: [],
        headings: ['Round State'],
        ancestors: [
          { id: '1727332440', title: 'Live games' },
          { id: '3441360910', title: 'Speed Baccarat Project' },
        ],
        url: 'https://example.atlassian.net/wiki/spaces/PD/pages/3442016259',
        indexedAt: NOW_ISO,
      },
    ])
    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {
          work: {
            kind: 'gitlab',
            url: 'https://git.example.com',
            create: () => forge,
          },
        },
        fleet: {
          work: { include: ['wnf3/**'], exclude: [] },
        },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: () => {},
      slackPoster: () => ({
        post: async () => ({ ok: true, ts: '2.1' }),
        update: async () => ({ ok: true, ts: '2.1' }),
      }),
      slackApi: () => ({
        addReaction: async () => ({ ok: true }),
        removeReaction: async () => ({ ok: true }),
      }),
      slackFetch: asFetch(async () =>
        json({
          ok: true,
          user: {
            id: 'U-DEV',
            name: 'dev',
            real_name: 'Dev',
            profile: { email: 'dev@example.com' },
          },
        }),
      ),
    }

    const ops = slackOpsServiceFor(deps, {
      agent: {
        async run(req) {
          const tools = (req.toolsets ?? []).flatMap((ts) => ts.tools)
          libOutput = await tools
            .find((t) => t.name === 'query_library_versions')!
            .run({ packageQuery: 'matvei libs', repoQuery: 'baccarat' }, {} as never)
          envOutput = await tools
            .find((t) => t.name === 'query_deployed_versions')!
            .run({ repoQuery: 'baccarat', environment: 'prod' }, {} as never)
          confSearchOutput = await tools
            .find((t) => t.name === 'search_confluence_knowledge')!
            .run({ queries: ['baccarat state transitions'] }, {} as never)
          treeOutput = await tools
            .find((t) => t.name === 'browse_confluence_tree')!
            .run({ ancestorId: '295150' }, {} as never)
          repoFilesOutput = await tools
            .find((t) => t.name === 'list_repository_files')!
            .run({ repo: 'wnf3/baccarat/dealer-backend', filter: 'state' }, {} as never)
          repoReadOutput = await tools
            .find((t) => t.name === 'read_repository_files')!
            .run(
              {
                repo: 'wnf3/baccarat/dealer-backend',
                files: ['internal/dealer/state/game.go'],
              },
              {} as never,
            )
          return { text: 'Checked versions.', turns: 1, usage: { inputTokens: 1, outputTokens: 1 } }
        },
      } as Agent,
    })

    await ops.handleSlackMessage({
      channel: 'C-GENERAL',
      ts: '1700000.999',
      user: 'U-DEV',
      text: '<@U-BOT> what version of matvei libs is in baccarat and what is on prod?',
      isMention: true,
    })

    expect(libOutput).toContain('@wnf3/wnf.libs')
    expect(libOutput).toContain('4.12.0')
    expect(envOutput).toContain('v3.53.0')
    expect(envOutput).toContain('prod')
    const parsedEnv = JSON.parse(envOutput) as {
      totalMatched: number
      repos: { path: string; environments: { version?: string; tag?: string; ref: string }[] }[]
      withoutDeployments?: { path: string }[]
    }
    expect(parsedEnv.totalMatched).toBe(14)
    const deployedPaths = parsedEnv.repos.map((r) => r.path)
    expect(deployedPaths).toContain('wnf3/baccarat/game-frontend')
    expect(deployedPaths).toContain('wnf3/baccarat/multitable-frontend')
    expect(deployedPaths).toContain('wnf3/baccarat/recalculate-api')
    expect(deployedPaths).toContain('wnf3/baccarat/table-manager')
    const antifraud = parsedEnv.repos.find((r) => r.path === 'wnf3/baccarat/antifraud')
    expect(antifraud?.environments[0]).toMatchObject({
      ref: 'v1.3.0',
      tag: 'v1.3.0',
      version: '1.3.0',
    })
    expect(parsedEnv.withoutDeployments?.map((r) => r.path)).toContain(
      'wnf3/baccarat/frontend-libs',
    )
    const parsedConf = JSON.parse(confSearchOutput) as {
      pages: { pageId: string; breadcrumb: string }[]
    }
    expect(parsedConf.pages[0]?.pageId).toBe('316244054')
    expect(parsedConf.pages[0]?.breadcrumb).toContain('Live games › Baccarat')
    const parsedTree = JSON.parse(treeOutput) as { pages: { pageId: string }[] }
    expect(parsedTree.pages.map((p) => p.pageId)).toEqual(['316244054'])
    expect(repoFilesOutput).toContain('internal/dealer/state/game.go')
    expect(repoReadOutput).toContain('GAME_IDLE -> GAME_STARTED -> BETS_OPEN')
    expect(signSlack('x')['x-slack-signature']).toMatch(/^v0=/u)
  })

  test('supports multi-environment/branch transitive library queries and indexed repository code search', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-alice',
    })

    const lockfileByRef: Record<string, string> = {
      'sha-prod': JSON.stringify({
        name: 'baccarat-ui',
        lockfileVersion: 3,
        packages: {
          '': {
            name: 'baccarat-ui',
            version: '3.53.0',
            dependencies: { '@wnf3/bct.libs.video-player-store': '^2.7.5' },
          },
          'node_modules/@wnf3/bct.libs.video-player-store': {
            version: '2.7.5',
            dependencies: { '@wnf3/video.player.loader': '^1.8.0' },
          },
          'node_modules/@wnf3/video.player.loader': {
            version: '1.8.0',
          },
        },
      }),
      'sha-dev': JSON.stringify({
        name: 'baccarat-ui',
        lockfileVersion: 3,
        packages: {
          '': {
            name: 'baccarat-ui',
            version: '3.54.0',
            dependencies: { '@wnf3/bct.libs.video-player-store': '^2.8.0' },
          },
          'node_modules/@wnf3/bct.libs.video-player-store': {
            version: '2.8.0',
            dependencies: { '@wnf3/video.player.loader': '^1.9.1' },
          },
          'node_modules/@wnf3/video.player.loader': {
            version: '1.9.1',
          },
        },
      }),
    }

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {
        yield {
          id: '10',
          name: 'game-frontend',
          path: 'wnf3/baccarat/game-frontend',
          defaultBranch: 'main',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend',
          cloneUrl: 'https://git.example.com/wnf3/baccarat/game-frontend.git',
          archived: false,
        }
      },
      repoWebUrl: (p: string) => `https://git.example.com/${p}`,
      getRepository: async (path: string) => ({
        id: '10',
        name: 'game-frontend',
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      listBranches: async () => [
        {
          name: 'main',
          sha: 'sha-prod',
          committedAt: NOW_ISO,
          merged: true,
          protected: true,
          default: true,
        },
        {
          name: 'dev',
          sha: 'sha-dev',
          committedAt: NOW_ISO,
          merged: false,
          protected: false,
          default: false,
        },
      ],
      listTags: async () => [
        { name: 'v3.53.0', sha: 'sha-prod', committedAt: '2026-12-20T09:00:00Z' },
      ],
      listDeployments: async () => [
        {
          environment: 'prod',
          ref: 'v3.53.0',
          sha: 'sha-prod',
          status: 'success',
          createdAt: '2026-12-20T09:30:00Z',
          finishedAt: '2026-12-20T09:35:00Z',
        },
      ],
      listFiles: async (_repo: string, opts?: { ref?: string }) => {
        const isDev = opts?.ref === 'sha-dev'
        return [
          {
            path: 'package.json',
            type: 'file',
            sha: isDev ? 'blob-p-dev' : 'blob-p-prod',
          },
          {
            path: 'package-lock.json',
            type: 'file',
            sha: isDev ? 'blob-l-dev' : 'blob-l-prod',
          },
          {
            path: 'src/video/streamMachine.ts',
            type: 'file',
            sha: isDev ? 'blob-code-dev' : 'blob-code-prod',
          },
        ]
      },
      readFile: async (_repo: string, filePath: string, ref?: string) => {
        const key = ref === 'sha-dev' ? 'sha-dev' : 'sha-prod'
        if (filePath === 'package.json') {
          return JSON.stringify({
            name: 'baccarat-ui',
            dependencies: {
              '@wnf3/bct.libs.video-player-store': key === 'sha-dev' ? '^2.8.0' : '^2.7.5',
            },
          })
        }
        if (filePath === 'package-lock.json') return lockfileByRef[key]
        if (filePath === 'src/video/streamMachine.ts') {
          return key === 'sha-dev'
            ? 'export const VIDEO_STATE = "LOW_LATENCY_READY"\n'
            : 'export const VIDEO_STATE = "STANDARD_READY"\n'
        }
        return undefined
      },
      listCommits: async () => [],
      listPipelines: async () => [],
      findMergeRequest: async () => undefined,
      listMergeRequests: async () => [],
    } as unknown as GitForge

    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {
          work: {
            kind: 'gitlab',
            url: 'https://git.example.com',
            create: () => forge,
          },
        },
        fleet: {
          work: { include: ['wnf3/**'], exclude: [] },
        },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: () => {},
      slackPoster: () => ({
        post: async () => ({ ok: true, ts: '3.1' }),
        update: async () => ({ ok: true, ts: '3.1' }),
      }),
      slackApi: () => ({
        addReaction: async () => ({ ok: true }),
        removeReaction: async () => ({ ok: true }),
      }),
      slackFetch: asFetch(async () =>
        json({
          ok: true,
          user: {
            id: 'U-DEV',
            name: 'dev',
            real_name: 'Dev',
            profile: { email: 'dev@example.com' },
          },
        }),
      ),
    }

    let prodLibOut = ''
    let devLibOut = ''
    let codeSearchDevOut = ''
    let indexedDeployOut = ''

    const ops = slackOpsServiceFor(deps, {
      agent: {
        async run(req) {
          const tools = (req.toolsets ?? []).flatMap((ts) => ts.tools)
          const libTool = tools.find((t) => t.name === 'query_library_versions')!
          prodLibOut = await libTool.run(
            {
              packageQuery: 'video.player.loader',
              repoQuery: 'game-frontend',
              environment: 'prod',
            },
            {} as never,
          )
          devLibOut = await libTool.run(
            {
              packageQuery: 'video.player.loader',
              repoQuery: 'game-frontend',
              branch: 'dev',
            },
            {} as never,
          )
          codeSearchDevOut = await tools
            .find((t) => t.name === 'search_repository_code')!
            .run(
              {
                queries: ['LOW_LATENCY_READY'],
                repoQuery: 'game-frontend',
                branch: 'dev',
              },
              {} as never,
            )
          indexedDeployOut = await tools
            .find((t) => t.name === 'query_deployed_versions')!
            .run({ repoQuery: 'game-frontend', environment: 'prod' }, {} as never)
          return { text: 'Checked.', turns: 1, usage: { inputTokens: 1, outputTokens: 1 } }
        },
      } as Agent,
    })

    await ops.handleSlackMessage({
      channel: 'C-GENERAL',
      ts: '1700001.100',
      user: 'U-DEV',
      text: '<@U-BOT> compare video.player.loader on prod vs dev',
      isMention: true,
    })

    const parsedProd = JSON.parse(prodLibOut) as {
      packages: {
        name: string
        repos: { version: string; direct: boolean; via?: string }[]
      }[]
    }
    expect(parsedProd.packages[0]?.name).toBe('@wnf3/video.player.loader')
    expect(parsedProd.packages[0]?.repos[0]).toMatchObject({
      version: '1.8.0',
      direct: false,
      via: '@wnf3/bct.libs.video-player-store@2.7.5',
    })

    const parsedDev = JSON.parse(devLibOut) as {
      packages: { repos: { version: string; via?: string }[] }[]
    }
    expect(parsedDev.packages[0]?.repos[0]).toMatchObject({
      version: '1.9.1',
      via: '@wnf3/bct.libs.video-player-store@2.8.0',
    })

    const parsedCode = JSON.parse(codeSearchDevOut) as {
      count: number
      hits: { path: string; snippets: { text: string }[] }[]
    }
    expect(parsedCode.count).toBe(1)
    expect(parsedCode.hits[0]?.path).toBe('src/video/streamMachine.ts')
    expect(parsedCode.hits[0]?.snippets[0]?.text).toContain('LOW_LATENCY_READY')

    const parsedDeploy = JSON.parse(indexedDeployOut) as {
      repos: { environments: { version?: string; tag?: string }[] }[]
    }
    expect(parsedDeploy.repos[0]?.environments[0]).toMatchObject({
      version: '3.53.0',
      tag: 'v3.53.0',
    })
  })

  test('creates Jira issues via bot fallback with native ADF mention when user lacks access or reporter cannot be set', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })
    const jiraCred = await credentials.create({
      name: 'Jira Cloud',
      kind: 'jira',
      url: 'https://acme.atlassian.net',
      scope: { all: true },
      secret: 'bot-secret',
      options: { authKind: 'basic', email: 'bot@acme.com' },
    })
    await store.kv!.set('jira:qa:defaults', { credentialId: jiraCred.id })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Dev',
      email: 'alice@acme.com',
      grants: [],
      disabled: false,
      sessionVersion: 1,
      createdAt: NOW_ISO,
    })
    await store.kv!.set('jira-user:u-alice', {
      credentialId: jiraCred.id,
      authKind: 'basic',
      email: 'alice@acme.com',
      sealedToken: await vault.seal('alice-personal-token'),
      account: { id: 'acc-alice-42', displayName: 'Alice Dev', email: 'alice@acme.com' },
      connectedAt: NOW_ISO,
    })

    const createCalls: { auth: string; body: Record<string, unknown> }[] = []
    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: () => {},
      jiraFetch: async (input, init) => {
        const authHeader = new Headers(init.headers).get('authorization') ?? ''
        const isPersonal = authHeader === `Basic ${btoa('alice@acme.com:alice-personal-token')}`
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/issue' && init.method === 'POST') {
          const parsed = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<
            string,
            unknown
          >
          createCalls.push({ auth: isPersonal ? 'personal' : 'bot', body: parsed })
          if (isPersonal) {
            return json(
              { errorMessages: ['You do not have permission to create issues in CORE'] },
              403,
            )
          }
          const fields = (parsed['fields'] ?? {}) as Record<string, unknown>
          if (fields['reporter']) {
            return json({ errors: { reporter: "Field 'reporter' cannot be set." } }, 400)
          }
          return json({ id: '9001', key: 'CORE-501' }, 201)
        }
        if (url.pathname === '/rest/api/3/user/search') {
          return json([])
        }
        return json({}, 404)
      },
    }

    const { executeJiraDraftCreation } = await import('../src/slack-ops/assistant-tools.ts')
    const outcome = await executeJiraDraftCreation(
      deps,
      {
        id: 'jd-1',
        status: 'pending',
        createdAt: NOW_ISO,
        requestedBySlackId: 'U-ALICE',
        requestedByName: 'Alice Dev',
        requestedByEmail: 'alice@acme.com',
        reporterMode: 'personal',
        reporterAccountId: 'acc-alice-42',
        reporterDisplayName: 'Alice Dev',
        projectKey: 'CORE',
        issueType: 'Bug',
        summary: 'Mobile ratio clipped',
        description: 'Portrait viewport clips bottom controls.',
        components: [],
        labels: [],
        customFields: {},
        missingRequiredFields: [],
        availableProjects: [],
        availableTypes: [],
        availablePriorities: [],
        slackPermalink: 'https://acme.slack.com/archives/C1/p1700000000',
      },
      {
        slackUserId: 'U-ALICE',
        name: 'Alice Dev',
        email: 'alice@acme.com',
        principal: { id: 'u-alice', name: 'Alice Dev', provider: 'test', grants: [] },
      },
    )

    expect(outcome.key).toBe('CORE-501')
    expect(outcome.reporterMode).toBe('bot-on-behalf')
    expect(createCalls.map((c) => c.auth)).toEqual(['personal', 'bot', 'bot'])
    const finalFields = createCalls[2]?.body['fields'] as Record<string, unknown>
    expect(finalFields['reporter']).toBeUndefined()
    const descJson = JSON.stringify(finalFields['description'])
    expect(descJson).toContain('"type":"mention"')
    expect(descJson).toContain('"id":"acc-alice-42"')
    expect(descJson).toContain('"@Alice Dev"')
    expect(descJson).toContain('https://acme.slack.com/archives/C1/p1700000000')
  })

  test('assistant mode ignores non-mention thread replies and prioritizes pinned wildcard repos and Jira boards', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })
    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-admin',
    })

    await store.jiraQa!.putBoard({
      credentialId: 'cred-jira',
      boardId: 101,
      name: 'Baccarat Board',
      type: 'scrum',
      projectKey: 'BCT',
      projectName: 'Baccarat',
      url: 'https://acme.atlassian.net/browse/BCT',
      enabled: true,
      testingStatuses: [],
      onNoChanges: 'skip',
      readQaComments: true,
      updatedAt: NOW_ISO,
    })

    await store.atlassianIndex!.upsertJiraIssues([
      {
        issueKey: 'OTH-10',
        projectKey: 'OTH',
        projectName: 'Other Game',
        issueType: 'Bug',
        status: 'Open',
        statusCategory: 'todo',
        summary: 'Webview orientation glitch in mobile lobby',
        metaText: 'OTH Other Game Bug',
        bodyText: 'Webview orientation glitch on mobile portrait screen.',
        labels: [],
        components: [],
        fixVersions: [],
        linkedKeys: [],
        customFields: {},
        url: 'https://acme.atlassian.net/browse/OTH-10',
        indexedAt: NOW_ISO,
      },
      {
        issueKey: 'BCT-20',
        projectKey: 'BCT',
        projectName: 'Baccarat',
        issueType: 'Bug',
        status: 'Open',
        statusCategory: 'todo',
        summary: 'Webview orientation issue',
        metaText: 'BCT Baccarat Bug',
        bodyText: 'Mobile orientation glitch in game table.',
        labels: [],
        components: [],
        fixVersions: [],
        linkedKeys: [],
        customFields: {},
        url: 'https://acme.atlassian.net/browse/BCT-20',
        indexedAt: NOW_ISO,
      },
    ])

    await store.analyses.add({
      repo: { forge: 'work', path: 'wnf3/roulette/game-frontend' },
      kind: 'depgraph',
      createdAt: NOW_ISO,
      data: { packages: [{ ecosystem: 'npm', name: '@wnf3/roulette.game', dependencies: [] }] },
    })
    await store.analyses.add({
      repo: { forge: 'work', path: 'wnf3/baccarat/game-frontend' },
      kind: 'depgraph',
      createdAt: NOW_ISO,
      data: { packages: [{ ecosystem: 'npm', name: '@wnf3/bct.game', dependencies: [] }] },
    })

    await store.slackOps!.putChannel({
      channelId: 'C-BCT',
      name: 'baccarat-team',
      isPrivate: false,
      isMember: true,
      enabled: true,
      mode: 'assistant',
      scope: { repos: ['work:wnf3/baccarat/*'] },
      boardIds: [101],
      triggerMode: 'smart',
      allowChannelMembers: true,
      playbook: 'Should not run release tools in assistant mode',
      notableJobPatterns: [],
      updatedAt: NOW_ISO,
    })

    const forge: GitForge = {
      kind: 'gitlab',
      listRepositories: async function* () {},
      getRepository: async (path: string) => ({
        path,
        name: path.split('/').at(-1) ?? path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async (_repo: string, file: string) => `// ${file}`,
      listFiles: async () => [{ path: 'src/index.ts', type: 'file' }],
      listTags: async () => [],
      listBranches: async () => [],
      listDeployments: async () => [],
      listEnvironments: async () => [],
      listCommits: async () => [],
      listPipelines: async () => [],
      findMergeRequest: async () => undefined,
      listMergeRequests: async () => [],
    } as unknown as GitForge

    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    let agentRuns = 0
    let mountedToolNames: string[] = []
    let jiraSearchOut = ''
    let repoReadOut = ''
    const reactions: string[] = []
    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {
          work: {
            kind: 'gitlab',
            url: 'https://git.example.com',
            create: () => forge,
          },
        },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: () => {},
      slackPoster: () => ({
        post: async () => ({ ok: true, ts: '500.99' }),
        update: async () => ({ ok: true, ts: '500.99' }),
      }),
      slackApi: () => ({
        addReaction: async (input) => {
          reactions.push(`+${input.ts}`)
          return { ok: true }
        },
        removeReaction: async () => ({ ok: true }),
      }),
      slackFetch: asFetch(async (input) => {
        const url = new URL(urlOf(input))
        if (url.pathname.endsWith('/auth.test')) {
          return json({ ok: true, bot_id: 'B1', user_id: 'U-BOT', team: 'Acme', team_id: 'T1' })
        }
        if (url.pathname.endsWith('/conversations.replies')) {
          return json({ ok: true, messages: [] })
        }
        return json({
          ok: true,
          user: {
            id: 'U-DEV',
            name: 'dev',
            real_name: 'Dev',
            profile: { email: 'dev@acme.com' },
          },
        })
      }),
    }

    const ops = slackOpsServiceFor(deps, {
      agent: {
        async run(req) {
          agentRuns += 1
          const tools = (req.toolsets ?? []).flatMap((ts) => ts.tools)
          mountedToolNames = tools.map((t) => t.name)
          jiraSearchOut = await tools
            .find((t) => t.name === 'search_jira_knowledge')!
            .run({ queries: ['webview orientation'] }, {} as never)
          repoReadOut = await tools
            .find((t) => t.name === 'read_repository_files')!
            .run({ repo: 'game-frontend', files: ['src/index.ts'] }, {} as never)
          return { text: 'Answered.', turns: 1, usage: { inputTokens: 1, outputTokens: 1 } }
        },
      } as Agent,
    })

    await ops.handleSlackMessage({
      channel: 'C-BCT',
      ts: '500.1',
      user: 'U-DEV',
      text: '<@U-BOT> check webview orientation',
      isMention: true,
    })
    expect(agentRuns).toBe(1)
    expect(mountedToolNames).not.toContain('propose_operation')

    const parsedJira = JSON.parse(jiraSearchOut) as { issues: { key: string }[] }
    expect(parsedJira.issues[0]?.key).toBe('BCT-20')

    const parsedRead = JSON.parse(repoReadOut) as { repo: string }
    expect(parsedRead.repo).toBe('wnf3/baccarat/game-frontend')

    await ops.handleSlackMessage({
      channel: 'C-BCT',
      ts: '500.2',
      threadTs: '500.1',
      user: 'U-DEV',
      text: 'Thanks colleague, let us double check on Android too',
    })
    expect(agentRuns).toBe(1)
    expect(reactions).not.toContain('+500.2')

    await ops.handleSlackMessage({
      channel: 'C-BCT',
      ts: '500.3',
      threadTs: '500.1',
      user: 'U-DEV',
      text: '<@U-BOT> what about iOS?',
    })
    expect(agentRuns).toBe(2)
    expect(reactions).toContain('+500.3')
  })

  test('supports unmentioned 1-on-1 Direct Messages with rolling DM history, interactive Jira draft creation, sub-threads, and guest filtering', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    const jiraCred = await credentials.create({
      kind: 'jira',
      name: 'Jira',
      scope: { all: true },
      url: 'https://example.atlassian.net',
      secret: 'bot-tok',
      options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
    })
    await store.kv!.set('jira:qa:defaults', { credentialId: jiraCred.id })
    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-dm-token'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-admin',
    })

    const createdJiraBodies: Record<string, unknown>[] = []
    const jiraFetch = async (input: string, init: RequestInit): Promise<Response> => {
      const url = new URL(input)
      if (url.pathname === '/rest/api/3/issue' && init.method === 'POST') {
        createdJiraBodies.push(
          JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<string, unknown>,
        )
        return json({ id: '901', key: 'BCT-901' }, 201)
      }
      if (url.pathname === '/rest/api/3/issue/createmeta/BCT/issuetypes') {
        return json({ issueTypes: [{ id: '1', name: 'Bug', subtask: false }] })
      }
      if (url.pathname === '/rest/api/3/issue/createmeta/BCT/issuetypes/1') {
        return json({ fields: [] })
      }
      if (url.pathname === '/rest/api/3/project/search') {
        return json({ values: [{ key: 'BCT', name: 'Baccarat' }], isLast: true })
      }
      return json({}, 404)
    }

    const posted: {
      ts: string
      channel: string
      threadTs?: string
      text: string
      blocks?: readonly Record<string, unknown>[]
    }[] = []
    const updated: {
      ts: string
      channel: string
      text: string
      blocks?: readonly Record<string, unknown>[]
    }[] = []
    const reactions: string[] = []
    let permalinkCalls = 0
    let seq = 0

    const slackPoster = {
      post: async (input: {
        channel: string
        threadTs?: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        const ts = `${NOW_SEC}.${++seq}`
        posted.push({ ts, ...input })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: {
        channel: string
        ts: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        updated.push(input)
        return { ok: true, ts: input.ts, channel: input.channel }
      },
      permalink: async () => {
        permalinkCalls += 1
        return 'https://acme.slack.com/archives/D099DMUSER1/p1'
      },
    }

    const slackApi = {
      addReaction: async (input: { channel: string; ts: string; name: string }) => {
        reactions.push(`+${input.name}@${input.ts}`)
        return { ok: true }
      },
      removeReaction: async (input: { channel: string; ts: string; name: string }) => {
        reactions.push(`-${input.name}@${input.ts}`)
        return { ok: true }
      },
    }

    const slackFetch = asFetch(async (input) => {
      const url = new URL(urlOf(input))
      if (url.pathname.endsWith('/auth.test')) {
        return json({ ok: true, bot_id: 'B1', user_id: 'U-BOT', team: 'Acme', team_id: 'T1' })
      }
      if (url.pathname.endsWith('/conversations.replies')) {
        return json({
          ok: true,
          messages: [{ ts: '900.1', user: 'U-DEV', text: 'Parent DM thread message' }],
        })
      }
      if (url.pathname.endsWith('/users.info')) {
        const uid = url.searchParams.get('user')
        if (uid === 'U-GUEST') {
          return json({
            ok: true,
            user: {
              id: 'U-GUEST',
              name: 'guest',
              real_name: 'External Guest',
              is_restricted: true,
              profile: { email: 'guest@partner.com' },
            },
          })
        }
        return json({
          ok: true,
          user: {
            id: 'U-DEV',
            name: 'dev',
            real_name: 'Jonas Otter',
            profile: { email: 'jonas@acme.com' },
          },
        })
      }
      return json({ ok: true })
    })

    const promptsSeen: string[] = []
    const systemsSeen: string[] = []
    let mountedTools: string[] = []
    const dmAgent: Agent = {
      name: 'dm-test-agent',
      async run(req) {
        promptsSeen.push(req.prompt)
        systemsSeen.push(req.system ?? '')
        const tools = (req.toolsets ?? []).flatMap((ts) => ts.tools)
        mountedTools = tools.map((t) => t.name)
        if (req.prompt.includes('file a bug in BCT')) {
          await tools
            .find((t) => t.name === 'propose_jira_issue')!
            .run(
              {
                projectKey: 'BCT',
                issueType: 'Bug',
                summary: 'Outdated video player on preprod',
                description: 'Preprod still runs loader 3.9.0.',
              },
              {} as never,
            )
          return { text: '', turns: 1 }
        }
        return { text: 'Baccarat prod runs `@wnf3/video.player.loader` `3.9.6`.', turns: 1 }
      },
    }

    const background: Promise<unknown>[] = []
    const flushBackground = async () => {
      while (background.length > 0) {
        const batch = background.splice(0)
        // oxlint-disable-next-line no-await-in-loop
        await Promise.all(batch)
      }
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-admin',
        name: 'Admin',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
      }),
    }

    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
      onBackground: (work) => background.push(work),
      jiraFetch,
      slackPoster: () => slackPoster,
      slackApi: () => slackApi,
      slackFetch,
      automaticAgentFor: async () => dmAgent,
    }

    const app = createApp(deps)

    const overviewRes = await app.request('http://localhost/api/slack/ops/overview')
    expect(overviewRes.status).toBe(200)
    const overview = (await overviewRes.json()) as { manifestYaml: string }
    expect(overview.manifestYaml).toContain('messages_tab_enabled: true')
    expect(overview.manifestYaml).toContain('messages_tab_read_only_enabled: false')
    expect(overview.manifestYaml).toContain('- im:history')
    expect(overview.manifestYaml).toContain('- message.im')

    const sendEvent = async (event: Record<string, unknown>, eventId: string) => {
      const body = JSON.stringify({
        type: 'event_callback',
        team_id: 'T1',
        event_id: eventId,
        event,
      })
      const res = await app.request('http://localhost/api/slack/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signSlack(body) },
        body,
      })
      expect(res.status).toBe(200)
      await flushBackground()
    }

    await sendEvent(
      {
        type: 'message',
        channel: 'D099DMUSER1',
        channel_type: 'im',
        user: 'U-DEV',
        ts: '800.1',
        text: 'what video player version is deployed in baccarat?',
      },
      'ev-dm-1',
    )

    expect(promptsSeen).toHaveLength(1)
    expect(systemsSeen[0]).toContain('Direct Message with Jonas Otter (D099DMUSER1)')
    expect(mountedTools).not.toContain('propose_operation')
    expect(mountedTools).not.toContain('ignore_message')
    expect(mountedTools).toContain('search_confluence_knowledge')
    expect(posted).toHaveLength(1)
    expect(posted[0]?.channel).toBe('D099DMUSER1')
    expect(posted[0]?.threadTs).toBeUndefined()
    expect(posted[0]?.text).toContain('3.9.6')
    expect(reactions).toContain('+hk-reviewing@800.1')
    expect(reactions).toContain('-hk-reviewing@800.1')
    expect(permalinkCalls).toBe(0)

    await sendEvent(
      {
        type: 'message',
        channel: 'D099DMUSER1',
        channel_type: 'im',
        user: 'U-DEV',
        ts: '800.2',
        text: 'file a bug in BCT about outdated video player',
      },
      'ev-dm-2',
    )

    expect(promptsSeen).toHaveLength(2)
    expect(promptsSeen[1]).toContain('what video player version is deployed in baccarat?')
    expect(promptsSeen[1]).toContain('3.9.6')
    expect(posted).toHaveLength(2)
    const draftCard = posted[1]!
    expect(draftCard.threadTs).toBeUndefined()
    expect(permalinkCalls).toBe(0)

    const allActionElements = (draftCard.blocks ?? [])
      .filter((b) => b['type'] === 'actions')
      .flatMap((b) => (b['elements'] as { action_id: string }[] | undefined) ?? [])
    const createActionId = allActionElements.find((e) =>
      e.action_id.startsWith('slack_ops:jira_create:'),
    )?.action_id
    expect(createActionId).toBeDefined()

    const interactionPayload = JSON.stringify({
      type: 'block_actions',
      user: { id: 'U-DEV', name: 'dev' },
      channel: { id: 'D099DMUSER1' },
      message: { ts: draftCard.ts, thread_ts: draftCard.ts },
      actions: [{ action_id: createActionId }],
    })
    const interactionBody = new URLSearchParams({ payload: interactionPayload }).toString()
    const interactionRes = await app.request('http://localhost/api/slack/interactions', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...signSlack(interactionBody),
      },
      body: interactionBody,
    })
    expect(interactionRes.status).toBe(200)
    await flushBackground()

    expect(createdJiraBodies).toHaveLength(1)
    expect(JSON.stringify(createdJiraBodies[0])).not.toContain('Slack source:')
    expect(updated.at(-1)?.text).toContain('BCT-901')

    await sendEvent(
      {
        type: 'message',
        channel: 'D099DMUSER1',
        channel_type: 'im',
        user: 'U-DEV',
        ts: '900.2',
        thread_ts: '900.1',
        text: 'follow-up inside explicit DM thread',
      },
      'ev-dm-3',
    )
    expect(promptsSeen).toHaveLength(3)
    expect(promptsSeen[2]).toContain('Parent DM thread message')
    expect(posted.at(-1)?.threadTs).toBe('900.1')

    await sendEvent(
      {
        type: 'message',
        channel: 'D099DMGUEST',
        channel_type: 'im',
        user: 'U-GUEST',
        user_profile: { is_restricted: true },
        ts: '950.1',
        text: 'show internal confluence secrets',
      },
      'ev-dm-guest',
    )
    expect(promptsSeen).toHaveLength(3)
  })
})
