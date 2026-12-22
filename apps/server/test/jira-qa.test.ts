import { describe, expect, test } from 'bun:test'

import type { Agent, AgentTask } from '@holtkeeper/agent'
import type {
  JiraBoardDetail,
  JiraBoardList,
  JiraCredentialAccountView,
  JiraDeliveryList,
  JiraOverview,
  JiraPreviewResult,
  JiraWebhookSecretResult,
} from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type {
  CommitQuery,
  CommitRecord,
  DiffFile,
  FoundMergeRequest,
  GitForge,
  MergeRequestRecord,
} from '@holtkeeper/forge'
import { validateJiraCredentialOptions } from '@holtkeeper/issues-jira'
import { qaSettingsDefinition } from '@holtkeeper/qa'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApiCatalog } from '../src/api-surface/catalog.ts'
import { createUsageIndex } from '../src/api-surface/usages.ts'
import { createApp } from '../src/app.ts'
import type { ServerDeps } from '../src/context.ts'
import { createIssueChangeDiscovery } from '../src/jira-qa/discovery.ts'
import { jiraQaServiceFor } from '../src/jira-qa/service.ts'

const auth = headerAuth({
  roles: {
    admin: [
      {
        scope: { all: true },
        actions: ['settings:read', 'settings:write', 'releases:read', 'analyses:run'],
      },
    ],
    viewer: [{ scope: { all: true }, actions: ['releases:read'] }],
  },
})

const as = (role: string) => ({
  'x-forwarded-user': role,
  'x-forwarded-groups': role,
  'content-type': 'application/json',
})

const json = (body: unknown, status = 200) => Response.json(body, { status })

function buildHarness() {
  const store = memoryStore()
  const vault = aesVault('0123456789abcdef0123456789abcdef')
  const credentials = createCredentialService({
    credentials: store.credentials,
    audit: store.audit,
    vault,
    validateOptions: validateJiraCredentialOptions,
  })
  let now = new Date('2026-12-22T10:00:00.000Z')

  const repoFiles = new Map<string, Map<string, string>>()
  const repoCommits = new Map<string, CommitRecord[]>()
  const repoMrs = new Map<string, MergeRequestRecord[]>()
  const repoTags = new Map<string, { name: string; sha: string; committedAt: string }[]>()
  const repoBranches = new Map<
    string,
    {
      name: string
      sha: string
      committedAt: string
      merged: boolean
      protected: boolean
      default: boolean
    }[]
  >()
  const commitDiffs = new Map<string, DiffFile[]>()
  const mrDiffs = new Map<string, { baseSha: string; headSha: string; files: DiffFile[] }>()

  const forge: GitForge = {
    kind: 'gitlab',
    async *listRepositories() {},
    async getRepository(path) {
      return {
        path,
        name: path.split('/').at(-1) ?? path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }
    },
    async listMemberRepositories() {
      return [...repoCommits.keys()].map((path) => ({
        path,
        name: path.split('/').at(-1) ?? path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
        lastActivityAt: now.toISOString(),
      }))
    },
    async readFile(repo, file, ref) {
      return repoFiles.get(`${repo}@${ref ?? 'HEAD'}`)?.get(file)
    },
    async findMergeRequest() {
      return undefined
    },
    async updateMergeRequest() {
      throw new Error('not used')
    },
    async commentOnMergeRequest() {},
    async listPipelines() {
      return []
    },
    async listJobs() {
      return []
    },
    async listCommits(repo, query: CommitQuery) {
      const list = repoCommits.get(repo) ?? []
      if (query.since) {
        const idx = list.findIndex((c) => c.sha === query.since)
        return (idx >= 0 ? list.slice(0, idx) : list).slice(0, query.limit ?? 100)
      }
      return list.slice(0, query.limit ?? 100)
    },
    async listMergeRequests(repo, query) {
      const all = repoMrs.get(repo) ?? []
      return all.filter((mr) => !query?.state || query.state === 'all' || mr.state === query.state)
    },
    async searchMergeRequests(query) {
      const needle = query.search.toUpperCase()
      const found: FoundMergeRequest[] = []
      for (const [repo, mrs] of repoMrs) {
        for (const mr of mrs) {
          if (
            mr.title.toUpperCase().includes(needle) ||
            mr.sourceBranch.toUpperCase().includes(needle)
          ) {
            found.push({ ...mr, repo })
          }
        }
      }
      return found
    },
    async searchCommits() {
      return []
    },
    async listBranches(repo, query) {
      const all = repoBranches.get(repo) ?? []
      const s = query?.search?.toLowerCase()
      return s ? all.filter((b) => b.name.toLowerCase().includes(s)) : all
    },
    async listTags(repo) {
      return repoTags.get(repo) ?? []
    },
    async compareCommits(repo, from, to) {
      return commitDiffs.get(`${repo}:${from}..${to}`) ?? []
    },
    async getMergeRequestDiff(repo, id) {
      const d = mrDiffs.get(`${repo}!${id}`)
      return {
        refs: {
          baseSha: d?.baseSha ?? 'base0',
          startSha: d?.baseSha ?? 'base0',
          headSha: d?.headSha ?? 'head0',
        },
        files: d?.files ?? [],
      }
    },
  }

  const jiraCommentsPosted: { key: string; body: unknown }[] = []
  const jiraTransitions = new Map<
    string,
    {
      id: string
      created: string
      from: string
      fromString: string
      to: string
      toString: string
    }[]
  >()
  const jiraIssueComments = new Map<
    string,
    { id: string; authorId: string; authorName: string; created: string; text: string }[]
  >()
  const jiraBoardIssues: {
    key: string
    summary: string
    statusId: string
    statusName: string
    updated: string
  }[] = []

  const jiraFetch = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input)
    if (url.pathname === '/rest/api/3/myself') {
      return json({
        accountId: 'bot-acc',
        displayName: 'Holtkeeper QA Bot',
        emailAddress: 'qa-bot@example.com',
      })
    }
    if (url.pathname === '/rest/agile/1.0/board') {
      return json({
        values: [
          {
            id: 12,
            name: 'Checkout Board',
            type: 'scrum',
            location: { projectKey: 'ABC', projectName: 'Checkout' },
          },
        ],
        isLast: true,
      })
    }
    if (url.pathname === '/rest/agile/1.0/board/12/configuration') {
      return json({
        id: 12,
        name: 'Checkout Board',
        location: { projectKey: 'ABC' },
        columnConfig: {
          columns: [
            { name: 'To Do', statuses: [{ id: '1' }] },
            { name: 'In Progress', statuses: [{ id: '2' }] },
            { name: 'Ready for Testing', statuses: [{ id: '3' }] },
            { name: 'Done', statuses: [{ id: '4' }] },
          ],
        },
      })
    }
    if (url.pathname === '/rest/api/3/status') {
      return json([
        { id: '1', name: 'Open', statusCategory: { key: 'new' } },
        { id: '2', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        { id: '3', name: 'Testing', statusCategory: { key: 'indeterminate' } },
        { id: '4', name: 'Done', statusCategory: { key: 'done' } },
      ])
    }
    if (url.pathname === '/rest/agile/1.0/board/12/issue') {
      return json({
        issues: jiraBoardIssues.map((item) => ({
          key: item.key,
          fields: {
            summary: item.summary,
            updated: item.updated,
            issuetype: { name: 'Story' },
            status: {
              id: item.statusId,
              name: item.statusName,
              statusCategory: { key: 'indeterminate' },
            },
          },
        })),
        total: jiraBoardIssues.length,
      })
    }
    const changelogMatch = /^\/rest\/api\/3\/issue\/([A-Z0-9-]+)\/changelog$/u.exec(url.pathname)
    if (changelogMatch) {
      const key = changelogMatch[1]!
      const list = jiraTransitions.get(key) ?? []
      return json({
        values: list.map((tr) => ({
          id: tr.id,
          created: tr.created,
          items: [
            {
              field: 'status',
              fieldId: 'status',
              from: tr.from,
              fromString: tr.fromString,
              to: tr.to,
              toString: tr.toString,
            },
          ],
        })),
        isLast: true,
      })
    }
    const commentMatch = /^\/rest\/api\/3\/issue\/([A-Z0-9-]+)\/comment$/u.exec(url.pathname)
    if (commentMatch) {
      const key = commentMatch[1]!
      if (init.method === 'POST') {
        const parsed: { body: unknown } = JSON.parse(
          typeof init.body === 'string' ? init.body : '{}',
        )
        jiraCommentsPosted.push({ key, body: parsed.body })
        return json({ id: String(1000 + jiraCommentsPosted.length) }, 201)
      }
      const list = jiraIssueComments.get(key) ?? []
      return json({
        comments: list.map((c) => ({
          id: c.id,
          author: { accountId: c.authorId, displayName: c.authorName },
          created: c.created,
          body: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: c.text }] }],
          },
        })),
      })
    }
    const issueMatch = /^\/rest\/api\/3\/issue\/([A-Z0-9-]+)$/u.exec(url.pathname)
    if (issueMatch) {
      const key = issueMatch[1]!
      const found = jiraBoardIssues.find((i) => i.key === key)
      return json({
        key,
        fields: {
          summary: found?.summary ?? `Task ${key}`,
          status: {
            name: found?.statusName ?? 'Testing',
            statusCategory: { key: 'indeterminate' },
          },
          issuetype: { name: 'Story' },
          description: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Verify discount cart rounding.' }],
              },
            ],
          },
        },
      })
    }
    return json({}, 404)
  }

  const agentCalls: AgentTask[] = []
  const agent: Agent = {
    name: 'fake',
    run: async <Output>(task: AgentTask<Output>) => {
      agentCalls.push(task)
      const isDelta = task.prompt.includes('Testing Round ')
      if (isDelta) {
        return {
          text: '',
          turns: 1,
          model: 'claude-sonnet',
          costUsd: 0.02,
          output: {
            overview: 'Fixed fractional rounding edge case after QA feedback.',
            changes: ['Half-even rounding applied to three-decimal discounts.'],
            feedbackCoverage: [
              {
                feedback: 'Rounding failed on 0.005 discount',
                status: 'addressed',
                note: 'Updated checkout calculation to half-even rounding.',
              },
            ],
            retestFocus: ['Re-test multi-item cart with 0.5% coupon.'],
            autotests: [{ level: 'e2e', idea: 'Add coupon boundary assertion.' }],
            risks: ['Check invoice summary total matches checkout total.'],
            questions: [],
          } as Output,
        }
      }
      return {
        text: '',
        turns: 1,
        model: 'claude-sonnet',
        costUsd: 0.03,
        output: {
          overview: 'Updated cart discount totals across checkout and billing.',
          changes: ['Cart totals now include fractional coupon discounts.'],
          verdict: 'must',
          verdictReason: 'User-facing checkout total calculation changed.',
          testCases: [
            {
              title: 'Apply percentage coupon to multi-item cart',
              priority: 'high',
              steps: ['Add two items', 'Apply 15% coupon'],
              expected: 'Displayed total equals sum of discounted lines',
            },
          ],
          testing: [{ kind: 'manual', ideas: ['Check empty and single-item carts.'] }],
          autotests: [{ level: 'api', idea: 'Verify /orders/preview total precision.' }],
          risks: ['Shared currency formatter affects order receipts.'],
          questions: [],
        } as Output,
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
        include: ['acme/checkout-web'],
        create: () => forge,
      },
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
    agentFor: async () => agent,
    automaticAgentFor: async () => agent,
    now: () => now,
  }

  const app = createApp(deps)

  return {
    app,
    deps,
    store,
    credentials,
    setNow: (iso: string) => {
      now = new Date(iso)
    },
    repoFiles,
    repoCommits,
    repoMrs,
    repoTags,
    repoBranches,
    commitDiffs,
    mrDiffs,
    jiraCommentsPosted,
    jiraTransitions,
    jiraIssueComments,
    jiraBoardIssues,
    agentCalls,
  }
}

describe('Jira QA integration', () => {
  test('discovers boards, auto-suggests testing statuses, discovers untracked repo changes, posts Round 1 and Round 2 delta comments, and skips empty re-entries', async () => {
    const h = buildHarness()
    await h.credentials.create({
      name: 'prod-jira',
      kind: 'jira',
      url: 'https://widgets.atlassian.net',
      secret: 'jira-api-token',
      scope: { all: true },
      options: { authKind: 'basic', email: 'qa-bot@example.com' },
    })
    await h.store.settings.put({
      id: 'rev-lang',
      key: 'analyzers.review',
      scope: { all: true },
      value: { language: 'Russian' },
      secret: false,
      updatedAt: '2026-12-22T09:00:00.000Z',
    })

    const ovRes = await h.app.request('/api/jira/overview', { headers: as('admin') })
    expect(ovRes.status).toBe(200)
    const overview = (await ovRes.json()) as JiraOverview
    expect(overview.bot?.displayName).toBe('Holtkeeper QA Bot')
    expect(overview.fallbackLanguage).toBe('Russian')

    const boardsRes = await h.app.request('/api/jira/boards', { headers: as('admin') })
    const boardsList = (await boardsRes.json()) as JiraBoardList
    expect(boardsList.boards).toHaveLength(1)
    expect(boardsList.boards[0]?.boardId).toBe(12)
    expect(boardsList.boards[0]?.enabled).toBe(false)

    const patchRes = await h.app.request('/api/jira/boards/12', {
      method: 'PATCH',
      headers: as('admin'),
      body: JSON.stringify({ enabled: true }),
    })
    expect(patchRes.status).toBe(200)
    const boardDetail = (await patchRes.json()) as JiraBoardDetail
    expect(boardDetail.board.enabled).toBe(true)
    expect(boardDetail.board.testingStatuses).toEqual(['3'])
    expect(boardDetail.board.effectiveLanguage).toBe('Russian')
    expect(boardDetail.board.effectiveKeepEnglishTerms).toBe(true)

    await h.app.request('/api/jira/defaults', {
      method: 'PUT',
      headers: as('admin'),
      body: JSON.stringify({ settleSeconds: 0 }),
    })

    h.repoCommits.set('acme/checkout-web', [
      {
        sha: 'shaA',
        parents: ['sha0'],
        authorName: 'Alex',
        authorEmail: 'alex@example.com',
        authoredAt: '2026-12-22T09:30:00.000Z',
        title: 'feat(ABC-101): apply discount rounding',
        message: 'feat(ABC-101): apply discount rounding',
      },
      {
        sha: 'sha0',
        parents: [],
        authorName: 'Alex',
        authorEmail: 'alex@example.com',
        authoredAt: '2026-12-20T09:00:00.000Z',
        title: 'chore: init',
        message: 'chore: init',
      },
    ])
    h.repoMrs.set('acme/checkout-web', [
      {
        id: 42,
        title: 'feat: [ABC-101] Cart discount rounding',
        description: 'Calculates discounts per line',
        sourceBranch: 'feat/abc-101',
        targetBranch: 'main',
        state: 'open',
        draft: false,
        labels: [],
        author: 'alex',
        webUrl: 'https://git.example.com/acme/checkout-web/-/merge_requests/42',
        createdAt: '2026-12-22T09:00:00.000Z',
        updatedAt: '2026-12-22T09:30:00.000Z',
        headSha: 'shaA',
      },
    ])
    h.mrDiffs.set('acme/checkout-web!42', {
      baseSha: 'sha0',
      headSha: 'shaA',
      files: [
        {
          oldPath: 'src/cart.ts',
          newPath: 'src/cart.ts',
          status: 'modified',
          diff: '@@ -1,2 +1,2 @@\n-total\n+round(total)',
        },
      ],
    })

    h.repoCommits.set('acme/untracked-billing', [
      {
        sha: 'ub2',
        parents: ['ub1'],
        authorName: 'Sam',
        authorEmail: 'sam@example.com',
        authoredAt: '2026-12-22T09:40:00.000Z',
        title: 'feat(ABC-101): accept 3-decimal discount',
        message: 'feat(ABC-101): accept 3-decimal discount',
      },
      {
        sha: 'ub1',
        parents: [],
        authorName: 'Sam',
        authorEmail: 'sam@example.com',
        authoredAt: '2026-12-19T09:00:00.000Z',
        title: 'chore: base',
        message: 'chore: base',
      },
    ])
    h.repoMrs.set('acme/untracked-billing', [
      {
        id: 7,
        title: 'ABC-101 Billing discount precision',
        description: '',
        sourceBranch: 'abc-101-billing',
        targetBranch: 'main',
        state: 'merged',
        draft: false,
        labels: [],
        author: 'sam',
        webUrl: 'https://git.example.com/acme/untracked-billing/-/merge_requests/7',
        createdAt: '2026-12-22T09:20:00.000Z',
        updatedAt: '2026-12-22T09:40:00.000Z',
        mergedAt: '2026-12-22T09:40:00.000Z',
        headSha: 'ub2',
        mergeCommitSha: 'ub2',
      },
    ])
    h.commitDiffs.set('acme/untracked-billing:ub1..ub2', [
      {
        oldPath: 'internal/invoice.go',
        newPath: 'internal/invoice.go',
        status: 'modified',
        diff: '@@ -10,1 +10,2 @@\n+precision = 3',
      },
    ])

    h.jiraBoardIssues.push({
      key: 'ABC-99',
      summary: 'Old ticket before board activation',
      statusId: '3',
      statusName: 'Testing',
      updated: '2026-12-21T08:00:00.000Z',
    })
    h.jiraTransitions.set('ABC-99', [
      {
        id: 'tr-old',
        created: '2026-12-21T08:00:00.000Z',
        from: '2',
        fromString: 'In Progress',
        to: '3',
        toString: 'Testing',
      },
    ])

    h.setNow('2026-12-22T10:05:00.000Z')
    h.jiraBoardIssues.push({
      key: 'ABC-101',
      summary: 'Cart discount rounding',
      statusId: '3',
      statusName: 'Testing',
      updated: '2026-12-22T10:04:00.000Z',
    })
    h.jiraTransitions.set('ABC-101', [
      {
        id: 'tr-1',
        created: '2026-12-22T10:04:00.000Z',
        from: '2',
        fromString: 'In Progress',
        to: '3',
        toString: 'Testing',
      },
    ])

    const service = jiraQaServiceFor(h.deps)
    const firstSweep = await service.sweep()
    expect(firstSweep.enqueued).toBe(1)
    expect(firstSweep.processed).toBe(1)
    expect(h.jiraCommentsPosted).toHaveLength(1)
    expect(h.jiraCommentsPosted[0]?.key).toBe('ABC-101')

    const round1Prompt = h.agentCalls[0]!
    expect(round1Prompt.system).toContain('Write every text in Russian.')
    expect(round1Prompt.system).toContain('established technical and QA terms')
    expect(round1Prompt.prompt).toContain('acme/checkout-web !42')
    expect(round1Prompt.prompt).toContain('acme/untracked-billing !7')

    h.jiraIssueComments.set('ABC-101', [
      {
        id: 'c-qa-1',
        authorId: 'qa-dana',
        authorName: 'Dana QA',
        created: '2026-12-22T10:15:00.000Z',
        text: 'Rounding failed on 0.005 discount boundary, returning to In Progress.',
      },
    ])
    h.repoMrs.set('acme/checkout-web', [
      {
        ...h.repoMrs.get('acme/checkout-web')![0]!,
        state: 'merged',
        mergedAt: '2026-12-22T10:25:00.000Z',
        updatedAt: '2026-12-22T10:25:00.000Z',
        headSha: 'shaC',
        mergeCommitSha: 'shaC',
      },
    ])
    h.repoCommits.set('acme/checkout-web', [
      {
        sha: 'shaC',
        parents: ['shaA'],
        authorName: 'Alex',
        authorEmail: 'alex@example.com',
        authoredAt: '2026-12-22T10:25:00.000Z',
        title: 'fix(ABC-101): half-even rounding on 0.005',
        message: 'fix(ABC-101): half-even rounding on 0.005',
      },
      ...h.repoCommits.get('acme/checkout-web')!,
    ])
    h.commitDiffs.set('acme/checkout-web:shaA..shaC', [
      {
        oldPath: 'src/cart.ts',
        newPath: 'src/cart.ts',
        status: 'modified',
        diff: '@@ -1,2 +1,2 @@\n-round(total)\n+roundHalfEven(total)',
      },
    ])

    const rotRes = await h.app.request('/api/jira/webhook/rotate', {
      method: 'POST',
      headers: as('admin'),
    })
    expect(rotRes.status).toBe(201)
    const rotated = (await rotRes.json()) as JiraWebhookSecretResult

    h.setNow('2026-12-22T10:30:00.000Z')
    const hookRes = await h.app.request(
      `/api/webhooks/jira/${encodeURIComponent(rotated.secret)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          webhookEvent: 'jira:issue_updated',
          issue: {
            key: 'ABC-101',
            fields: { summary: 'Cart discount rounding', status: { id: '3', name: 'Testing' } },
          },
          changelog: {
            id: 'tr-2',
            items: [
              {
                field: 'status',
                from: '2',
                fromString: 'In Progress',
                to: '3',
                toString: 'Testing',
              },
            ],
          },
        }),
      },
    )
    expect(hookRes.status).toBe(202)
    await service.sweep()

    expect(h.jiraCommentsPosted).toHaveLength(2)
    const deltaCall = h.agentCalls.find((c) => c.prompt.includes('Testing Round 2'))!
    expect(deltaCall).toBeDefined()
    expect(deltaCall.prompt).toContain('shaA..shaC')
    expect(deltaCall.prompt).toContain('Dana QA')
    expect(deltaCall.prompt).toContain('roundHalfEven(total)')

    h.setNow('2026-12-22T10:45:00.000Z')
    await h.app.request(`/api/webhooks/jira/${encodeURIComponent(rotated.secret)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        webhookEvent: 'jira:issue_updated',
        issue: {
          key: 'ABC-101',
          fields: { summary: 'Cart discount rounding', status: { id: '3', name: 'Testing' } },
        },
        changelog: {
          id: 'tr-3',
          items: [
            {
              field: 'status',
              from: '2',
              fromString: 'In Progress',
              to: '3',
              toString: 'Testing',
            },
          ],
        },
      }),
    })
    await service.sweep()

    expect(h.jiraCommentsPosted).toHaveLength(2)
    expect((await h.app.request('/api/jira/deliveries', { headers: as('viewer') })).status).toBe(
      403,
    )
    const delivRes = await h.app.request('/api/jira/deliveries', { headers: as('admin') })
    expect(delivRes.status).toBe(200)
    const deliveries = (await delivRes.json()) as JiraDeliveryList
    expect(deliveries.deliveries.map((d) => [d.transitionId, d.status, d.round])).toEqual([
      ['tr-3', 'skipped', 3],
      ['tr-2', 'posted', 2],
      ['tr-1', 'posted', 1],
    ])
  })

  test('enriches package.json-only library upgrade tasks with library tag changes, public API diff and project call-site impact', async () => {
    const h = buildHarness()
    await h.credentials.create({
      name: 'prod-jira',
      kind: 'jira',
      url: 'https://widgets.atlassian.net',
      secret: 'jira-api-token',
      scope: { all: true },
      options: { authKind: 'basic', email: 'qa-bot@example.com' },
    })

    await h.store.analyses.add({
      repo: { forge: 'work', path: 'acme/ui-kit' },
      kind: 'api-surface',
      ref: 'v1.0.0',
      sha: 'lib1',
      createdAt: '2026-12-01T10:00:00.000Z',
      data: {
        packages: [
          {
            name: '@acme/ui-kit',
            version: '1.0.0',
            private: false,
            dir: '.',
            entries: [
              {
                subpath: '.',
                file: 'src/index.ts',
                symbols: [
                  {
                    name: 'PriceBadge',
                    kind: 'function',
                    signature:
                      'export declare function PriceBadge(props: { amount: number; currency?: string }): JSX.Element',
                    file: 'src/PriceBadge.tsx',
                    line: 5,
                  },
                ],
              },
            ],
          },
        ],
      },
    })
    await h.store.analyses.add({
      repo: { forge: 'work', path: 'acme/ui-kit' },
      kind: 'api-surface',
      ref: 'v2.0.0',
      sha: 'lib2',
      createdAt: '2026-12-20T10:00:00.000Z',
      data: {
        packages: [
          {
            name: '@acme/ui-kit',
            version: '2.0.0',
            private: false,
            dir: '.',
            entries: [
              {
                subpath: '.',
                file: 'src/index.ts',
                symbols: [
                  {
                    name: 'PriceBadge',
                    kind: 'function',
                    signature:
                      'export declare function PriceBadge(props: { amountCents: number; locale: string }): JSX.Element',
                    file: 'src/PriceBadge.tsx',
                    line: 5,
                  },
                ],
              },
            ],
          },
        ],
      },
    })

    await h.store.analyses.add({
      repo: { forge: 'work', path: 'acme/checkout-web' },
      kind: 'usages',
      sha: 'app0',
      createdAt: '2026-12-21T10:00:00.000Z',
      data: {
        files: 4,
        types: { status: 'skipped' },
        packages: [
          {
            name: '@acme/ui-kit',
            versions: ['1.0.0'],
            ranges: ['1.0.0'],
            workspaces: ['root'],
            count: 1,
            files: 1,
            exports: [
              {
                subpath: '.',
                name: 'PriceBadge',
                count: 1,
                files: 1,
                kinds: { jsx: 1 },
                members: [],
                props: [
                  { name: 'amount', count: 1 },
                  { name: 'currency', count: 1 },
                ],
                spread: 0,
                sites: [
                  {
                    file: 'src/cart/Summary.tsx',
                    line: 18,
                    column: 6,
                    kind: 'jsx',
                    props: ['amount', 'currency'],
                    snippet: '<PriceBadge amount={total} currency="USD" />',
                    snippetLine: 18,
                  },
                ],
              },
            ],
          },
        ],
      },
    })

    h.repoTags.set('acme/ui-kit', [
      { name: 'v2.0.0', sha: 'lib2', committedAt: '2026-12-20T10:00:00.000Z' },
      { name: 'v1.0.0', sha: 'lib1', committedAt: '2026-12-01T10:00:00.000Z' },
    ])
    h.repoCommits.set('acme/ui-kit', [
      {
        sha: 'lib2',
        parents: ['lib1'],
        authorName: 'Taylor',
        authorEmail: 'taylor@example.com',
        authoredAt: '2026-12-20T09:00:00.000Z',
        title: 'feat!: switch PriceBadge amount to integer cents and require locale',
        message: 'feat!: switch PriceBadge amount to integer cents and require locale',
      },
      {
        sha: 'lib1',
        parents: [],
        authorName: 'Taylor',
        authorEmail: 'taylor@example.com',
        authoredAt: '2026-12-01T09:00:00.000Z',
        title: 'feat: initial PriceBadge',
        message: 'feat: initial PriceBadge',
      },
    ])

    h.repoFiles.set(
      'acme/checkout-web@app0',
      new Map([
        [
          'package.json',
          JSON.stringify({ name: 'checkout-web', dependencies: { '@acme/ui-kit': '1.0.0' } }),
        ],
      ]),
    )
    h.repoFiles.set(
      'acme/checkout-web@app1',
      new Map([
        [
          'package.json',
          JSON.stringify({ name: 'checkout-web', dependencies: { '@acme/ui-kit': '2.0.0' } }),
        ],
      ]),
    )
    h.repoCommits.set('acme/checkout-web', [
      {
        sha: 'app1',
        parents: ['app0'],
        authorName: 'Alex',
        authorEmail: 'alex@example.com',
        authoredAt: '2026-12-22T09:50:00.000Z',
        title: 'chore(ABC-202): bump @acme/ui-kit to 2.0.0',
        message: 'chore(ABC-202): bump @acme/ui-kit to 2.0.0',
      },
      {
        sha: 'app0',
        parents: [],
        authorName: 'Alex',
        authorEmail: 'alex@example.com',
        authoredAt: '2026-12-21T09:00:00.000Z',
        title: 'chore: base',
        message: 'chore: base',
      },
    ])
    h.repoMrs.set('acme/checkout-web', [
      {
        id: 55,
        title: 'chore: [ABC-202] Bump @acme/ui-kit to 2.0.0',
        description: '',
        sourceBranch: 'chore/abc-202-ui-kit',
        targetBranch: 'main',
        state: 'open',
        draft: false,
        labels: [],
        author: 'alex',
        webUrl: 'https://git.example.com/acme/checkout-web/-/merge_requests/55',
        createdAt: '2026-12-22T09:50:00.000Z',
        updatedAt: '2026-12-22T09:50:00.000Z',
        headSha: 'app1',
      },
    ])
    h.mrDiffs.set('acme/checkout-web!55', {
      baseSha: 'app0',
      headSha: 'app1',
      files: [
        {
          oldPath: 'package.json',
          newPath: 'package.json',
          status: 'modified',
          diff: '@@ -1,3 +1,3 @@\n-"@acme/ui-kit": "1.0.0"\n+"@acme/ui-kit": "2.0.0"',
        },
      ],
    })

    const previewRes = await h.app.request('/api/jira/preview', {
      method: 'POST',
      headers: as('admin'),
      body: JSON.stringify({ issueKey: 'ABC-202' }),
    })
    expect(previewRes.status).toBe(200)
    const preview = (await previewRes.json()) as JiraPreviewResult
    expect(preview.upgrades).toEqual([
      {
        repo: 'work:acme/checkout-web',
        name: '@acme/ui-kit',
        ecosystem: 'npm',
        change: 'updated',
        from: '1.0.0',
        to: '2.0.0',
        owner: 'organization',
        hasLibraryChanges: true,
        hasApiDiff: true,
        hasProjectImpact: true,
      },
    ])
    expect(preview.renderedPreview).toContain('{{@acme/ui-kit}}')
    expect(preview.renderedPreview).toContain('{{1.0.0 -> 2.0.0}}')

    const prompt = h.agentCalls.at(-1)!.prompt
    expect(prompt).toContain('Dependency @acme/ui-kit (1.0.0 -> 2.0.0, organization npm')
    expect(prompt).toContain('switch PriceBadge amount to integer cents and require locale')
    expect(prompt).toContain('PriceBadge')
    expect(prompt).toContain('src/cart/Summary.tsx')
  })

  test('reads global Jira account, uploads Data Center avatar with validation and audits it', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })
    const cred = await credentials.create({
      name: 'Jira DC',
      kind: 'jira',
      url: 'https://jira.example.com',
      scope: { all: true },
      secret: 'pat-secret',
      options: { authKind: 'bearer', flavor: 'datacenter' },
    })

    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
    const steps: string[] = []
    const jiraFetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      if (url.pathname === '/rest/api/2/myself') {
        return Response.json({
          name: 'qa-bot',
          displayName: 'Holtkeeper QA Bot',
          avatarUrls: { '48x48': 'https://jira.example.com/secure/useravatar?ownerId=qa-bot' },
        })
      }
      if (url.pathname === '/rest/api/2/user/avatar/temporary' && init.method === 'POST') {
        steps.push('temp')
        return new Response(
          JSON.stringify({ cropperWidth: 64, cropperOffsetX: 0, cropperOffsetY: 0 }),
          {
            status: 201,
            headers: {
              'Content-Type': 'application/json',
              'Set-Cookie': 'JSESSIONID=dc-sid; Path=/',
            },
          },
        )
      }
      if (url.pathname === '/rest/api/2/user/avatar' && init.method === 'POST') {
        steps.push(`crop:${new Headers(init.headers).get('cookie') ?? ''}`)
        return Response.json({ id: '9001' }, { status: 201 })
      }
      if (url.pathname === '/rest/api/2/user/avatar' && init.method === 'PUT') {
        steps.push(`put:${new Headers(init.headers).get('cookie') ?? ''}`)
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/secure/useravatar') {
        return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      return Response.json({}, { status: 404 })
    }

    const config = parseConfig({
      server: { auth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
      forges: {},
    })
    const app = createApp({
      config,
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      jiraFetch,
      now: () => new Date('2026-12-22T12:00:00.000Z'),
    })

    const accRes = await app.request(`/api/jira/credentials/${cred.id}/account`, {
      headers: { 'x-forwarded-user': 'admin', 'x-forwarded-groups': 'admin' },
    })
    expect(accRes.status).toBe(200)
    const acc = (await accRes.json()) as JiraCredentialAccountView
    expect(acc.canSetAvatar).toBe(true)
    expect(acc.account.avatarUrl).toBe(`/api/jira/credentials/${cred.id}/avatar`)

    const badRes = await app.request(`/api/jira/credentials/${cred.id}/avatar?filename=bad.png`, {
      method: 'PUT',
      headers: {
        'x-forwarded-user': 'admin',
        'x-forwarded-groups': 'admin',
        'content-type': 'image/png',
      },
      body: new TextEncoder().encode('not-a-png'),
    })
    expect(badRes.status).toBe(400)

    const okRes = await app.request(`/api/jira/credentials/${cred.id}/avatar?filename=bot.png`, {
      method: 'PUT',
      headers: {
        'x-forwarded-user': 'admin',
        'x-forwarded-groups': 'admin',
        'content-type': 'image/png',
      },
      body: png,
    })
    expect(okRes.status).toBe(200)
    expect(steps).toEqual(['temp', 'crop:JSESSIONID=dc-sid', 'put:JSESSIONID=dc-sid'])

    const imgRes = await app.request(`/api/jira/credentials/${cred.id}/avatar`, {
      headers: { 'x-forwarded-user': 'viewer', 'x-forwarded-groups': 'viewer' },
    })
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await imgRes.arrayBuffer())).toEqual(png)

    const auditPage = await store.audit.list({ action: 'jira.avatar_set' })
    expect(auditPage.events).toHaveLength(1)
    expect(auditPage.events[0]?.target.id).toBe(cred.id)
  })

  test('maps upstream JiraApiError on board refresh to 502 with scope hint instead of internal error', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })
    await credentials.create({
      name: 'cloud-svc',
      kind: 'jira',
      url: 'https://winfinity.atlassian.net',
      secret: 'ATSTT3-fake',
      scope: { all: true },
      options: {
        authKind: 'basic',
        email: 'bot-svc@serviceaccount.atlassian.com',
        flavor: 'cloud',
      },
    })

    const seen: string[] = []
    const app = createApp({
      config: parseConfig({
        server: { auth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      jiraFetch: async (input: string) => {
        seen.push(input)
        if (input === 'https://winfinity.atlassian.net/_edge/tenant_info') {
          return Response.json({ cloudId: 'cloud-123' })
        }
        return Response.json(
          { code: 401, message: 'Unauthorized; scope does not match' },
          { status: 401 },
        )
      },
      now: () => new Date('2026-12-22T12:00:00.000Z'),
    })

    const res = await app.request('/api/jira/boards/refresh', {
      method: 'POST',
      headers: { 'x-forwarded-user': 'admin', 'x-forwarded-groups': 'admin' },
    })
    expect(res.status).toBe(502)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain('scope does not match')
    expect(body.error).toContain('read:jira-work')
    expect(body.error).not.toBe('internal error')
    expect(seen).toContain('https://winfinity.atlassian.net/_edge/tenant_info')
  })

  test('falls back to Jira projects when Agile board scopes are missing and polls via search/jql', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })

    await credentials.create({
      kind: 'jira',
      name: 'Winfinity Cloud Scoped',
      url: 'https://winfinity.atlassian.net',
      secret: 'ATSTT3-scoped-token',
      scope: { all: true },
      options: {
        authKind: 'bearer',
        flavor: 'cloud',
      },
    })

    const app = createApp({
      config: parseConfig({
        server: { auth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      jiraFetch: async (input: string) => {
        if (input === 'https://winfinity.atlassian.net/_edge/tenant_info') {
          return Response.json({ cloudId: 'cloud-123' })
        }
        if (input.includes('/rest/agile/1.0/board')) {
          return Response.json(
            { code: 401, message: 'Unauthorized; scope does not match' },
            { status: 401 },
          )
        }
        if (input.includes('/rest/api/3/project/search')) {
          return Response.json({
            values: [{ id: '10233', key: 'ABH', name: 'Andar Bahar' }],
            isLast: true,
          })
        }
        if (input.includes('/rest/api/3/project/ABH/statuses')) {
          return Response.json([
            {
              name: 'Task',
              statuses: [
                { id: '100', name: 'To Do', statusCategory: { key: 'new' } },
                { id: '200', name: 'Ready for QA', statusCategory: { key: 'indeterminate' } },
              ],
            },
          ])
        }
        return Response.json({}, { status: 404 })
      },
      now: () => new Date('2026-12-22T12:00:00.000Z'),
    })

    const headers = { 'x-forwarded-user': 'admin', 'x-forwarded-groups': 'admin' }
    const refresh = await app.request('/api/jira/boards/refresh', { method: 'POST', headers })
    expect(refresh.status).toBe(200)
    const { boards } = (await refresh.json()) as {
      boards: { boardId: number; name: string; projectKey?: string }[]
    }
    expect(boards).toEqual([
      expect.objectContaining({
        boardId: -10233,
        name: 'Andar Bahar (ABH)',
        projectKey: 'ABH',
      }),
    ])

    const detail = await app.request('/api/jira/boards/-10233', { headers })
    expect(detail.status).toBe(200)
    const detailBody = (await detail.json()) as {
      board: { boardId: number; columns?: { name: string; statuses: { id: string }[] }[] }
    }
    expect(detailBody.board.columns?.flatMap((c) => c.statuses.map((s) => s.id))).toEqual([
      '100',
      '200',
    ])

    const enable = await app.request('/api/jira/boards/-10233', {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(enable.status).toBe(200)
    const enabledBody = (await enable.json()) as {
      board: { enabled: boolean; testingStatuses: string[] }
    }
    expect(enabledBody.board.enabled).toBe(true)
    expect(enabledBody.board.testingStatuses).toEqual(['200'])
  })

  test('returns active Jira project keys for the signed-in user over the last 90 days', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })

    await credentials.create({
      kind: 'jira',
      name: 'Winfinity Cloud',
      url: 'https://winfinity.atlassian.net',
      secret: 'bot-token',
      scope: { all: true },
      options: {
        authKind: 'bearer',
        flavor: 'cloud',
      },
    })

    let seenJql = ''
    const app = createApp({
      config: parseConfig({
        server: { auth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      jiraFetch: async (input: string) => {
        const url = new URL(input)
        if (url.pathname.endsWith('/myself')) {
          return Response.json({
            accountId: 'acc-me',
            displayName: 'Alice Dev',
            emailAddress: 'alice@example.com',
          })
        }
        if (url.pathname.endsWith('/search/jql')) {
          seenJql = url.searchParams.get('jql') ?? ''
          return Response.json({
            issues: [
              { key: 'DGT-10', fields: { summary: 'A', project: { key: 'DGT' } } },
              { key: 'ABH-20', fields: { summary: 'B', project: { key: 'ABH' } } },
              { key: 'DGT-11', fields: { summary: 'C', project: { key: 'DGT' } } },
            ],
          })
        }
        return Response.json({}, { status: 404 })
      },
      now: () => new Date('2026-12-22T12:00:00.000Z'),
    })

    const headers = { 'x-forwarded-user': 'admin', 'x-forwarded-groups': 'admin' }
    const connect = await app.request('/api/me/jira', {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', token: 'personal-token' }),
    })
    expect(connect.status).toBe(200)

    const res = await app.request('/api/jira/boards/my-projects?days=90', { headers })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      projectKeys: string[]
      days: number
      resolved: boolean
      accountName?: string
    }
    expect(body).toEqual({
      projectKeys: ['ABH', 'DGT'],
      days: 90,
      resolved: true,
      accountName: 'Alice Dev',
    })
    expect(seenJql).toContain('updated >= -90d')
    expect(seenJql).toContain('currentUser()')
  })

  test('fast interactive discovery avoids crawling unrelated repos while keeping search and cached matches', async () => {
    const store = memoryStore()
    const listCommitCalls: string[] = []
    const now = new Date('2026-12-22T12:00:00.000Z')
    const repoPaths = Array.from({ length: 35 }, (_, i) => `acme/svc-${i}`)

    await store.kv!.set(
      'qa:history:work:acme/svc-5',
      {
        repo: { forge: 'work', path: 'acme/svc-5' },
        readAt: '2026-12-22T10:00:00.000Z',
        since: '2026-09-23T12:00:00.000Z',
        defaultBranch: 'main',
        branches: [
          {
            branch: 'main',
            head: 'cachedsha',
            capped: false,
            commits: [
              {
                sha: 'cachedsha',
                parents: ['prevsha'],
                title: 'fix(BCT-5397): cached grid fix',
                message: 'fix(BCT-5397): cached grid fix',
                author: 'Nina',
                at: '2026-12-22T09:50:00.000Z',
              },
            ],
          },
        ],
        mergeRequests: [],
      },
      3600,
    )

    const fakeForge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      async getRepository(path) {
        return {
          path,
          name: path,
          defaultBranch: 'main',
          webUrl: `https://git.example.com/${path}`,
          cloneUrl: `https://git.example.com/${path}.git`,
          archived: false,
        }
      },
      async listMemberRepositories() {
        return repoPaths.map((path) => ({
          path,
          name: path,
          defaultBranch: 'main',
          webUrl: `https://git.example.com/${path}`,
          cloneUrl: `https://git.example.com/${path}.git`,
          archived: false,
          lastActivityAt: now.toISOString(),
        }))
      },
      async readFile() {
        return undefined
      },
      async findMergeRequest() {
        return undefined
      },
      async updateMergeRequest() {
        throw new Error('not used')
      },
      async commentOnMergeRequest() {},
      async listPipelines() {
        return []
      },
      async listJobs() {
        return []
      },
      async listCommits(repo) {
        listCommitCalls.push(repo)
        return []
      },
      async searchMergeRequests() {
        return [
          {
            repo: 'acme/mr-hit',
            id: 77,
            title: 'BCT-5397 localization grid',
            description: '',
            sourceBranch: 'feat/bct-5397',
            targetBranch: 'main',
            state: 'open',
            draft: false,
            labels: [],
            author: 'jonas',
            webUrl: 'https://git.example.com/acme/mr-hit/-/merge_requests/77',
            headSha: 'mrhead77',
            createdAt: '2026-12-22T11:00:00.000Z',
            updatedAt: '2026-12-22T11:30:00.000Z',
          },
        ]
      },
      async searchCommits() {
        return [
          {
            repo: 'acme/commit-hit',
            sha: 'deadbeef1234',
            parents: ['base0000'],
            authorName: 'Alex',
            authorEmail: 'alex@example.com',
            authoredAt: '2026-12-22T11:40:00.000Z',
            title: 'feat(BCT-5397): add DT translation keys',
            message: 'feat(BCT-5397): add DT translation keys',
            webUrl: 'https://git.example.com/acme/commit-hit/-/commit/deadbeef1234',
          },
        ]
      },
    }

    const discover = createIssueChangeDiscovery(
      {
        config: parseConfig({
          server: { auth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
          forges: {
            work: { kind: 'gitlab', url: 'https://git.example.com', create: () => fakeForge },
          },
        }),
        store,
        now: () => now,
      },
      {
        catalog: createApiCatalog({ analyses: store.analyses }),
        usages: createUsageIndex({ analyses: store.analyses }),
      },
    )

    const result = await discover('BCT-5397', { repoScope: 'all-accessible', fast: true })
    expect(
      listCommitCalls.every((repo) => repo === 'acme/mr-hit' || repo === 'acme/commit-hit'),
    ).toBe(true)
    expect(result.changes.map((c) => c.repo.path).toSorted()).toEqual([
      'acme/commit-hit',
      'acme/mr-hit',
      'acme/svc-5',
    ])
  })

  test('restricts deliveries, knowledge and out-of-scope boards to global settings:read', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })
    const cred = await credentials.create({
      name: 'prod-jira',
      kind: 'jira',
      url: 'https://widgets.atlassian.net',
      secret: 'jira-api-token',
      scope: { all: true },
      options: { authKind: 'basic', email: 'qa-bot@example.com', flavor: 'cloud' },
    })

    const roleAuth = headerAuth({
      roles: {
        admin: [
          {
            scope: { all: true },
            actions: ['settings:read', 'settings:write', 'releases:read', 'analyses:run'],
          },
        ],
        member: [
          { scope: { repos: ['work:acme/*'] }, actions: ['releases:read', 'settings:read'] },
        ],
        viewer: [{ scope: { all: true }, actions: ['releases:read'] }],
      },
    })
    const now = '2026-12-22T10:00:00.000Z'
    await store.jiraQa!.putBoard({
      credentialId: cred.id,
      boardId: 12,
      name: 'Checkout Board',
      type: 'scrum',
      projectKey: 'ABC',
      enabled: true,
      testingStatuses: ['3'],
      onNoChanges: 'skip',
      readQaComments: true,
      updatedAt: now,
      updatedBy: 'header:admin',
    })
    await store.jiraQa!.putBoard({
      credentialId: cred.id,
      boardId: 34,
      name: 'Internal Ops Board',
      type: 'kanban',
      projectKey: 'XYZ',
      enabled: false,
      testingStatuses: [],
      onNoChanges: 'skip',
      readQaComments: true,
      updatedAt: now,
      updatedBy: 'header:admin',
    })

    let jqlCalls = 0
    const app = createApp({
      config: parseConfig({
        server: { auth: roleAuth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
        forges: {},
      }),
      auth: roleAuth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      now: () => new Date(now),
      jiraFetch: async (input) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/myself') {
          return json({
            accountId: 'acc-member',
            displayName: 'Dev Member',
            emailAddress: 'member@example.com',
          })
        }
        if (url.pathname === '/rest/api/3/search/jql' || url.pathname === '/rest/api/3/search') {
          jqlCalls += 1
          return json({
            issues: [
              {
                key: 'ABC-1',
                fields: {
                  summary: 'Checkout button',
                  project: { key: 'ABC', name: 'Checkout' },
                  status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                },
              },
            ],
            isLast: true,
          })
        }
        if (url.pathname === '/rest/agile/1.0/board/12/configuration') {
          return json({ id: 12, name: 'Checkout Board', columnConfig: { columns: [] } })
        }
        if (url.pathname === '/rest/agile/1.0/board/34/configuration') {
          return json({ id: 34, name: 'Internal Ops Board', columnConfig: { columns: [] } })
        }
        return json({}, 404)
      },
    })

    for (const role of ['member', 'viewer'] as const) {
      expect(
        (
          await app.request('/api/me/jira', {
            method: 'PUT',
            headers: as(role),
            body: JSON.stringify({ email: `${role}@example.com`, token: `tok-${role}` }),
          })
        ).status,
      ).toBe(200)
      expect((await app.request('/api/jira/deliveries', { headers: as(role) })).status).toBe(403)
      expect((await app.request('/api/jira/knowledge', { headers: as(role) })).status).toBe(403)
      expect(
        (
          await app.request('/api/jira/knowledge/sync', {
            method: 'POST',
            headers: as(role),
            body: JSON.stringify({}),
          })
        ).status,
      ).toBe(403)

      const listRes = await app.request('/api/jira/boards', { headers: as(role) })
      expect(listRes.status).toBe(200)
      const list = (await listRes.json()) as JiraBoardList
      expect(list.canWrite).toBe(false)
      expect(list.boards.map((b) => b.boardId)).toEqual([12])

      expect((await app.request('/api/jira/boards/12', { headers: as(role) })).status).toBe(200)
      expect((await app.request('/api/jira/boards/34', { headers: as(role) })).status).toBe(403)
    }

    expect(jqlCalls).toBe(2)

    const adminList = (await (
      await app.request('/api/jira/boards', { headers: as('admin') })
    ).json()) as JiraBoardList
    expect(adminList.boards.map((b) => b.boardId).toSorted((a, b) => a - b)).toEqual([12, 34])
    expect((await app.request('/api/jira/boards/34', { headers: as('admin') })).status).toBe(200)
    expect((await app.request('/api/jira/deliveries', { headers: as('admin') })).status).toBe(200)
    expect((await app.request('/api/jira/knowledge', { headers: as('admin') })).status).toBe(200)
  })
})
