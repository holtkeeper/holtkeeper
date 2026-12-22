import { describe, expect, test } from 'bun:test'

import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Discussion, GitForge, MergeRequest } from '@holtkeeper/forge'
import { validateJiraCredentialOptions } from '@holtkeeper/issues-jira'
import { qaSettingsDefinition } from '@holtkeeper/qa'
import { commentBody, isOurNote } from '@holtkeeper/review'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import type { ServerDeps } from '../src/context.ts'
import { userForgeTokens } from '../src/user-forge-token.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe('MCP Jira hybrid toolset, Review thread interactions and MCP Apps', () => {
  test('serves ui:// MCP Apps, falls back to board-scoped bot for Jira reads, prompts for personal token on writes, and interacts with review bot threads', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Developer',
      email: 'alice@example.com',
      grants: [
        {
          scope: { all: true },
          actions: ['repos:read', 'analyses:read', 'analyses:run', 'releases:read'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-12-22T09:00:00.000Z',
    })
    await store.users.putUser({
      id: 'u-viewer',
      name: 'Read Only Viewer',
      email: 'viewer@example.com',
      grants: [
        {
          scope: { all: true },
          actions: ['repos:read', 'analyses:read'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-12-22T09:00:00.000Z',
    })

    const jiraCred = await credentials.create({
      name: 'Jira Bot',
      kind: 'jira',
      url: 'https://widgets.atlassian.net',
      scope: { all: true },
      secret: 'bot-jira-secret',
      options: { authKind: 'basic', email: 'bot@example.com' },
    })

    await store.jiraQa!.putBoard({
      credentialId: jiraCred.id,
      boardId: 10,
      name: 'Checkout Board',
      type: 'scrum',
      projectKey: 'ABC',
      enabled: true,
      activatedAt: '2026-12-22T09:00:00.000Z',
      testingStatuses: ['10003'],
      onNoChanges: 'skip',
      readQaComments: true,
      updatedAt: '2026-12-22T09:00:00.000Z',
    })

    const postedJiraComments: string[] = []
    const uploadedAttachments: string[] = []
    const updatedIssues: Record<string, unknown>[] = []
    const transitionedTo: string[] = []

    const jiraFetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      const authHeader = new Headers(init.headers).get('authorization') ?? ''
      const isAlicePersonal = authHeader === `Basic ${btoa('alice@example.com:alice-personal-tok')}`

      if (url.pathname === '/rest/api/3/myself') {
        if (isAlicePersonal) {
          return json({
            accountId: 'acc-alice',
            displayName: 'Alice Developer',
            emailAddress: 'alice@example.com',
          })
        }
        return json({
          accountId: 'acc-bot',
          displayName: 'Holtkeeper Jira Bot',
          emailAddress: 'bot@example.com',
        })
      }
      if (url.pathname === '/rest/api/3/user/search') {
        const q = (url.searchParams.get('query') ?? '').toLowerCase()
        if (q.includes('alice')) {
          return json([
            {
              accountId: 'acc-alice',
              displayName: 'Alice Developer',
              emailAddress: 'alice@example.com',
            },
          ])
        }
        if (q.includes('bob')) {
          return json([
            {
              accountId: 'acc-bob',
              displayName: 'Bob Reviewer',
              emailAddress: 'bob@example.com',
            },
          ])
        }
        return json([])
      }
      if (url.pathname === '/rest/api/3/search/jql') {
        return json({
          issues: [
            {
              key: 'ABC-12',
              fields: {
                summary: 'Fix cart tax rounding',
                project: { key: 'ABC', name: 'Checkout' },
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                issuetype: { name: 'Bug' },
                priority: { name: 'High' },
                assignee: { accountId: 'acc-alice', displayName: 'Alice Developer' },
                labels: ['checkout'],
              },
            },
            {
              key: 'SEC-99',
              fields: {
                summary: 'Confidential audit ticket',
                project: { key: 'SEC', name: 'Security' },
                status: { name: 'Open', statusCategory: { key: 'new' } },
              },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12' && init.method === 'GET') {
        return json({
          key: 'ABC-12',
          names: { customfield_10016: 'Story Points' },
          fields: {
            summary: 'Fix cart tax rounding',
            description: {
              type: 'doc',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Check 0.005 tax.' }] },
              ],
            },
            project: { key: 'ABC', name: 'Checkout' },
            status: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
            issuetype: { name: 'Bug' },
            priority: { name: 'High' },
            assignee: { accountId: 'acc-alice', displayName: 'Alice Developer' },
            labels: ['checkout'],
            customfield_10016: 3,
            attachment: [{ id: '501', filename: 'screen.png', mimeType: 'image/png', size: 4 }],
          },
        })
      }
      if (url.pathname === '/rest/api/3/issue/SEC-99' && init.method === 'GET') {
        return json({
          key: 'SEC-99',
          fields: {
            summary: 'Confidential audit ticket',
            project: { key: 'SEC', name: 'Security' },
            status: { id: '1', name: 'Open', statusCategory: { key: 'new' } },
          },
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/transitions' && init.method === 'GET') {
        return json({
          transitions: [
            {
              id: '31',
              name: 'Ready for QA',
              to: { name: 'Testing', statusCategory: { key: 'indeterminate' } },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/transitions' && init.method === 'POST') {
        const body: { transition: { id: string } } = JSON.parse(
          typeof init.body === 'string' ? init.body : '{}',
        )
        transitionedTo.push(body.transition.id)
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties' && init.method === 'GET') {
        return json({ keys: [] })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties/qa.env' && init.method === 'PUT') {
        return new Response(null, { status: 200 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/comment' && init.method === 'GET') {
        return json({
          comments: [
            {
              id: '101',
              author: { accountId: 'acc-qa', displayName: 'Dana QA' },
              created: '2026-12-22T09:15:00.000Z',
              body: {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Reproduced on staging.' }],
                  },
                ],
              },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/comment' && init.method === 'POST') {
        postedJiraComments.push(typeof init.body === 'string' ? init.body : '')
        return json({ id: '102' }, 201)
      }
      if (url.pathname === '/rest/api/3/field' && init.method === 'GET') {
        return json([{ id: 'customfield_10016', name: 'Story Points' }])
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12' && init.method === 'PUT') {
        const parsed: Record<string, unknown> = JSON.parse(
          typeof init.body === 'string' ? init.body : '{}',
        )
        updatedIssues.push(parsed)
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/attachments' && init.method === 'POST') {
        uploadedAttachments.push('uploaded')
        return json([{ id: '502', filename: 'repro.log', mimeType: 'text/plain', size: 12 }])
      }
      if (url.pathname === '/rest/api/3/attachment/501' && init.method === 'GET') {
        return json({ id: '501', filename: 'screen.png', mimeType: 'image/png', size: 4 })
      }
      if (url.pathname === '/rest/api/3/attachment/content/501' && init.method === 'GET') {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      return json({}, 404)
    }

    const mr: MergeRequest & { headSha: string } = {
      id: 7,
      title: 'Fix tax rounding',
      description: 'ABC-12',
      sourceBranch: 'fix/abc-12',
      targetBranch: 'main',
      state: 'open',
      draft: false,
      labels: [],
      author: 'alice',
      webUrl: 'https://git.example.com/acme/checkout/-/merge_requests/7',
      headSha: '111122223333',
    }

    const finding = {
      id: 'f-tax',
      path: 'src/tax.ts',
      line: 42,
      severity: 'major' as const,
      category: 'bug' as const,
      title: 'Negative discount overflows tax',
      body: 'Clamp discount before multiplying.',
      source: 'agent',
      posted: true,
    }

    const discussions: Discussion[] = [
      {
        id: 'disc-42',
        resolvable: true,
        resolved: false,
        position: { path: 'src/tax.ts', line: 42, side: 'new', headSha: mr.headSha },
        notes: [
          {
            id: 1,
            author: 'holtkeeper-bot',
            body: commentBody(finding),
            createdAt: '2026-12-22T09:00:00.000Z',
            system: false,
          },
          {
            id: 2,
            author: 'alice',
            body: 'Is negative discount possible after schema validation?',
            createdAt: '2026-12-22T09:05:00.000Z',
            system: false,
          },
          {
            id: 3,
            author: 'holtkeeper-bot',
            body: 'Yes: legacy promo coupons store negative offsets in cents.',
            createdAt: '2026-12-22T09:06:00.000Z',
            system: false,
          },
        ],
      },
    ]

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      getRepository: async (path) => ({
        id: path,
        name: path,
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      findMergeRequest: async (_repo, q) => (q.sourceBranch === mr.sourceBranch ? mr : undefined),
      getMergeRequest: async () => mr,
      updateMergeRequest: async () => mr,
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
      listDiscussions: async () => discussions,
      replyToDiscussion: async (_repo, _id, discId, body) => {
        const found = discussions.find((d) => d.id === discId)
        found?.notes.push({
          id: found.notes.length + 1,
          author: 'holtkeeper-bot',
          body,
          createdAt: '2026-12-22T09:20:00.000Z',
          system: false,
        })
      },
      resolveDiscussion: async (_repo, _id, discId, resolved) => {
        const found = discussions.find((d) => d.id === discId)
        if (found) found.resolved = resolved
      },
    }

    await store.analyses.add({
      repo: { forge: 'work', path: 'acme/checkout' },
      kind: 'review',
      ref: '!7',
      createdAt: '2026-12-22T09:00:00.000Z',
      data: {
        mergeRequest: {
          id: mr.id,
          title: mr.title,
          webUrl: mr.webUrl,
          sourceBranch: mr.sourceBranch,
          targetBranch: mr.targetBranch,
          author: mr.author,
        },
        head: mr.headSha,
        mode: 'full',
        verdict: 'needs-changes',
        summary: 'Found one tax boundary issue.',
        comments: [finding],
        threads: [],
        skipped: [],
        stats: {
          files: 1,
          changedLines: 10,
          dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
        },
        approved: false,
        checks: [],
      },
    })

    let currentPrincipalId = 'u-alice'
    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async (req) => {
        if (req.headers.get('authorization')?.startsWith('Bearer hk_mcp_')) return undefined
        const user = await store.users.getUser(currentPrincipalId)
        if (!user) return undefined
        return {
          id: user.id,
          name: user.name,
          ...(user.email ? { email: user.email } : {}),
          provider: 'test',
          grants: user.grants,
        }
      },
    }

    const config = parseConfig({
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
          include: ['acme/*'],
          create: () => forge,
        },
      },
      jobs: {
        botUsernames: { work: 'holtkeeper-bot' },
      },
    })

    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      jiraFetch,
      now: () => new Date('2026-12-22T09:30:00.000Z'),
    }

    const app = createApp(deps)

    const tokenRes = await app.request('http://localhost/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice Laptop', expiresInDays: 30 }),
    })
    expect(tokenRes.status).toBe(201)
    const tokenParsed = z.object({ secret: z.string() }).parse(await tokenRes.json())
    const aliceMcpSecret = tokenParsed.secret

    currentPrincipalId = 'u-viewer'
    const viewerTokenRes = await app.request('http://localhost/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Viewer Laptop', expiresInDays: 30 }),
    })
    const viewerParsed = z.object({ secret: z.string() }).parse(await viewerTokenRes.json())
    const viewerMcpSecret = viewerParsed.secret
    currentPrincipalId = 'u-alice'

    const rpc = async (
      method: string,
      params: Record<string, unknown> = {},
      secret = aliceMcpSecret,
    ) => {
      const res = await app.request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      expect(res.status).toBe(200)
      const parsed = z.object({ result: z.record(z.string(), z.unknown()) }).parse(await res.json())
      return parsed.result
    }

    const toolsList = (await rpc('tools/list')) as {
      tools: { name: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } }[]
    }
    const uiOf = (name: string) => {
      const found = toolsList.tools.find((t) => t.name === name)
      // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
      return found?._meta?.ui
    }
    const jiraIssuesMeta = uiOf('jira_issues')
    const jiraIssueMeta = uiOf('jira_issue')
    const jiraAccountMeta = uiOf('jira_account')
    const codeReviewMeta = uiOf('code_review')
    expect(jiraIssuesMeta?.resourceUri).toBe('ui://holtkeeper/jira.html')
    expect(jiraIssueMeta?.resourceUri).toBe('ui://holtkeeper/jira.html')
    expect(jiraAccountMeta?.visibility).toEqual(['app'])
    expect(codeReviewMeta?.resourceUri).toBe('ui://holtkeeper/code-review.html')

    const resourcesList = (await rpc('resources/list')) as {
      resources: { uri: string; mimeType: string }[]
    }
    expect(resourcesList.resources.map((r) => r.uri)).toContain('ui://holtkeeper/jira.html')
    expect(resourcesList.resources.map((r) => r.uri)).toContain('ui://holtkeeper/code-review.html')

    const readUi = (await rpc('resources/read', { uri: 'ui://holtkeeper/jira.html' })) as {
      contents: { mimeType: string; text: string }[]
    }
    expect(readUi.contents[0]?.mimeType).toBe('text/html;profile=mcp-app')
    expect(readUi.contents[0]?.text).toContain('ui/initialize')

    // 1. Shared bot fallback: resolves Alice by email and hides SEC-99 (outside active board ABC)
    const myIssues = (await rpc('tools/call', {
      name: 'jira_issues',
      arguments: { assignee: 'me' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: { view: string; authMode: string; issues: { key: string }[] }
    }
    expect(myIssues.structuredContent.authMode).toBe('shared')
    expect(myIssues.structuredContent.issues.map((i) => i.key)).toEqual(['ABC-12'])
    expect(myIssues.content[0]?.text).toContain('ABC-12')
    expect(myIssues.content[0]?.text).not.toContain('SEC-99')

    // 2. Reading issue + image attachment returns native MCP image block + comments
    const detailWithImage = (await rpc('tools/call', {
      name: 'jira_issue',
      arguments: { key: 'ABC-12', attachmentId: '501' },
    })) as {
      content: { type: string; text?: string; mimeType?: string; data?: string }[]
      structuredContent: { view: string; attachmentPreview?: { filename: string } }
    }
    expect(detailWithImage.content[0]?.text).toContain('Reproduced on staging.')
    expect(detailWithImage.content[1]?.type).toBe('image')
    expect(detailWithImage.content[1]?.mimeType).toBe('image/png')
    expect(detailWithImage.structuredContent.attachmentPreview?.filename).toBe('screen.png')

    // 3. Write without personal token returns Connect Personal Token view + Account link
    const blockedWrite = (await rpc('tools/call', {
      name: 'jira_issue',
      arguments: { key: 'ABC-12', status: 'Testing', comment: 'Fixed tax rounding' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: {
        view: string
        auth: { accountSettingsUrl: string; tokenHelpUrl: string }
        pendingCall: { tool: string }
      }
    }
    expect(blockedWrite.structuredContent.view).toBe('connect')
    expect(blockedWrite.structuredContent.auth.accountSettingsUrl).toBe(
      'https://holtkeeper.example.com/account/agents#jira',
    )
    expect(blockedWrite.content[0]?.text).toContain('Personal Jira token required')
    expect(postedJiraComments).toHaveLength(0)

    // 4. Connect personal Jira token through jira_account (as the MCP App does)
    const connected = (await rpc('tools/call', {
      name: 'jira_account',
      arguments: { action: 'connect', email: 'alice@example.com', token: 'alice-personal-tok' },
    })) as { structuredContent: { connected: boolean; account: { displayName: string } } }
    expect(connected.structuredContent.connected).toBe(true)
    expect(connected.structuredContent.account.displayName).toBe('Alice Developer')

    // 5. Combined write (assign colleague, set custom field + property, transition, comment, upload attachment)
    const updated = (await rpc('tools/call', {
      name: 'jira_issue',
      arguments: {
        key: 'ABC-12',
        assignee: 'Bob Reviewer',
        fields: { 'Story Points': 5 },
        properties: { 'qa.env': 'staging-eu' },
        status: 'Testing',
        comment: 'Clamped negative coupon offsets.',
        filename: 'repro.log',
        contentText: 'tax=0.00 ok\n',
      },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: { authMode: string; notice: string }
    }
    expect(updated.structuredContent.authMode).toBe('personal')
    expect(updated.structuredContent.notice).toContain('Moved to Testing')
    expect(updatedIssues[0]).toMatchObject({
      fields: {
        assignee: { accountId: 'acc-bob' },
        customfield_10016: 5,
      },
    })
    expect(transitionedTo).toEqual(['31'])
    expect(postedJiraComments).toHaveLength(1)
    expect(uploadedAttachments).toHaveLength(1)

    // With personal token, SEC-99 outside active boards is also readable per Alice's own Jira access
    const secIssue = (await rpc('tools/call', {
      name: 'jira_issue',
      arguments: { key: 'SEC-99' },
    })) as { structuredContent: { view: string; issue: { key: string } } }
    expect(secIssue.structuredContent.view).toBe('issue')
    expect(secIssue.structuredContent.issue.key).toBe('SEC-99')

    // 6. Code Review MCP: agent sees what the review bot answered, replies back (not treated as bot's own note!), and resolves
    const revRead = (await rpc('tools/call', {
      name: 'code_review',
      arguments: { repo: 'acme/checkout', branch: 'fix/abc-12' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: {
        threads: {
          discussionId: string
          messages: { author: string; role: string; body: string }[]
        }[]
      }
    }
    expect(revRead.content[0]?.text).toContain('thread `disc-42`')
    expect(revRead.content[0]?.text).toContain(
      '[Holtkeeper · review bot]** (2026-12-22T09:06:00.000Z): Yes: legacy promo coupons store negative offsets in cents.',
    )
    expect(revRead.structuredContent.threads[0]?.messages).toHaveLength(2)

    // Read-only viewer cannot resolve threads
    const viewerAttempt = (await rpc(
      'tools/call',
      {
        name: 'code_review',
        arguments: {
          repo: 'acme/checkout',
          mergeRequest: 7,
          discussionId: 'disc-42',
          resolve: true,
        },
      },
      viewerMcpSecret,
    )) as { isError?: boolean; content: { text: string }[] }
    expect(viewerAttempt.isError).toBe(true)
    expect(viewerAttempt.content[0]?.text).toContain('read-only access')

    // Alice replies to the review bot via MCP -> tagged as user reply (isOurNote === false) + queues replies job
    const revReplied = (await rpc('tools/call', {
      name: 'code_review',
      arguments: {
        repo: 'acme/checkout',
        mergeRequest: 7,
        discussionId: 'disc-42',
        reply: 'Clamped to Math.max(0, total - discount) in 11112222; please verify.',
      },
    })) as {
      content: { text: string }[]
      structuredContent: { replyJob?: { status: string } }
    }
    expect(revReplied.content[0]?.text).toContain(
      'Queued Holtkeeper review bot to answer your reply',
    )
    expect(revReplied.structuredContent.replyJob?.status).toBe('queued')
    const postedNote = discussions[0]!.notes.at(-1)!
    expect(isOurNote(postedNote, 'holtkeeper-bot')).toBe(false)

    // Alice resolves the thread
    const revResolved = (await rpc('tools/call', {
      name: 'code_review',
      arguments: {
        repo: 'acme/checkout',
        mergeRequest: 7,
        discussionId: 'disc-42',
        resolve: true,
      },
    })) as { structuredContent: { threads: { resolved: boolean }[] } }
    expect(revResolved.structuredContent.threads[0]?.resolved).toBe(true)
  })

  test('posts code_review replies and resolves directly under developer GitLab OAuth token and falls back on 401', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Developer',
      email: 'alice@example.com',
      grants: [
        {
          scope: { all: true },
          actions: ['repos:read', 'analyses:read', 'analyses:run', 'releases:read'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-12-22T09:00:00.000Z',
    })

    const mr: MergeRequest & { headSha: string } = {
      id: 9,
      title: 'Refine retry backoff',
      description: 'ABC-19',
      sourceBranch: 'feat/backoff',
      targetBranch: 'main',
      state: 'open',
      draft: false,
      labels: [],
      author: 'alice',
      webUrl: 'https://git.example.com/acme/checkout/-/merge_requests/9',
      headSha: 'aaaabbbbcccc',
    }

    const retryFinding = {
      id: 'f-retry',
      path: 'src/retry.ts',
      line: 10,
      severity: 'minor' as const,
      category: 'bug' as const,
      title: 'Cap exponential backoff',
      body: 'Add maxDelayMs.',
      source: 'agent',
      posted: true,
    }

    const discussions: Discussion[] = [
      {
        id: 'disc-9',
        resolvable: true,
        resolved: false,
        position: { path: 'src/retry.ts', line: 10, side: 'new', headSha: mr.headSha },
        notes: [
          {
            id: 1,
            author: 'holtkeeper-bot',
            body: commentBody(retryFinding),
            createdAt: '2026-12-22T09:00:00.000Z',
            system: false,
          },
        ],
      },
    ]

    const calls: { token: string; action: string; body?: string }[] = []
    let rejectPersonal = false

    const makeForge = (token: string, author: string): GitForge => ({
      kind: 'gitlab',
      async *listRepositories() {},
      getRepository: async (path) => ({
        id: path,
        name: path,
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      findMergeRequest: async (_repo, q) => (q.sourceBranch === mr.sourceBranch ? mr : undefined),
      getMergeRequest: async () => mr,
      updateMergeRequest: async () => mr,
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
      listDiscussions: async () => discussions,
      replyToDiscussion: async (_repo, _id, discId, body) => {
        if (rejectPersonal && token !== 'bot-tok') {
          const err = new Error('401 Unauthorized')
          Object.assign(err, { status: 401 })
          throw err
        }
        calls.push({ token, action: 'reply', body })
        const found = discussions.find((d) => d.id === discId)
        found?.notes.push({
          id: found.notes.length + 1,
          author,
          body,
          createdAt: '2026-12-22T09:20:00.000Z',
          system: false,
        })
      },
      resolveDiscussion: async (_repo, _id, discId, resolved) => {
        if (rejectPersonal && token !== 'bot-tok') {
          const err = new Error('401 Unauthorized')
          Object.assign(err, { status: 401 })
          throw err
        }
        calls.push({ token, action: 'resolve' })
        const found = discussions.find((d) => d.id === discId)
        if (found) found.resolved = resolved
      },
    })

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async (req) => {
        if (req.headers.get('authorization')?.startsWith('Bearer hk_mcp_')) return undefined
        const user = await store.users.getUser('u-alice')
        if (!user) return undefined
        return {
          id: user.id,
          name: user.name,
          ...(user.email ? { email: user.email } : {}),
          provider: 'test',
          grants: user.grants,
        }
      },
    }

    const config = parseConfig({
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
          include: ['acme/*'],
          create: () => makeForge('bot-tok', 'holtkeeper-bot'),
          withAccessToken: (token: string) => ({
            kind: 'gitlab',
            url: 'https://git.example.com',
            include: ['acme/*'],
            create: () => makeForge(token, 'alice'),
          }),
        },
      },
      jobs: {
        botUsernames: { work: 'holtkeeper-bot' },
      },
    })

    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      now: () => new Date('2026-12-22T09:30:00.000Z'),
    }

    await userForgeTokens(deps).keepFromOAuth('u-alice', {
      token: 'gl-oauth-alice',
      refreshToken: 'gl-refresh-1',
      expiresIn: 7200,
      access: 'write',
    })

    const app = createApp(deps)

    const statusRes = await app.request('http://localhost/api/me/gitlab')
    expect(statusRes.status).toBe(200)
    const statusBody = z
      .object({ connected: z.boolean(), source: z.string().optional() })
      .parse(await statusRes.json())
    expect(statusBody.connected).toBe(true)
    expect(statusBody.source).toBe('oauth')

    const tokenRes = await app.request('http://localhost/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice OAuth Test', expiresInDays: 30 }),
    })
    const { secret } = z.object({ secret: z.string() }).parse(await tokenRes.json())

    const callMcp = async (args: Record<string, unknown>) => {
      const res = await app.request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'code_review', arguments: args },
        }),
      })
      expect(res.status).toBe(200)
      return z.object({ result: z.record(z.string(), z.unknown()) }).parse(await res.json()).result
    }

    const replyRes = (await callMcp({
      repo: 'acme/checkout',
      mergeRequest: 9,
      discussionId: 'disc-9',
      reply: 'Added maxDelayMs=30000.',
    })) as {
      content: { text: string }[]
      structuredContent: { replyJob?: { status: string } }
    }
    expect(calls[0]).toEqual({
      token: 'gl-oauth-alice',
      action: 'reply',
      body: 'Added maxDelayMs=30000.',
    })
    expect(replyRes.content[0]?.text).toContain('posted reply directly as you')
    expect(replyRes.structuredContent.replyJob?.status).toBe('queued')
    const directNote = discussions[0]!.notes.at(-1)!
    expect(directNote.author).toBe('alice')
    expect(directNote.body).not.toContain('via Holtkeeper MCP')
    expect(directNote.body).not.toContain('holtkeeper:user-reply')
    expect(isOurNote(directNote, 'holtkeeper-bot')).toBe(false)

    await callMcp({
      repo: 'acme/checkout',
      mergeRequest: 9,
      discussionId: 'disc-9',
      resolve: true,
    })
    expect(calls[1]).toEqual({ token: 'gl-oauth-alice', action: 'resolve' })
    expect(discussions[0]?.resolved).toBe(true)

    rejectPersonal = true
    await callMcp({
      repo: 'acme/checkout',
      mergeRequest: 9,
      discussionId: 'disc-9',
      resolve: false,
    })
    expect(calls[2]).toEqual({ token: 'bot-tok', action: 'resolve' })
    expect(discussions[0]?.resolved).toBe(false)

    const after401 = await app.request('http://localhost/api/me/gitlab')
    const after401Body = z
      .object({ connected: z.boolean(), expired: z.boolean().optional() })
      .parse(await after401.json())
    expect(after401Body.connected).toBe(false)
    expect(after401Body.expired).toBe(true)
  })
})
