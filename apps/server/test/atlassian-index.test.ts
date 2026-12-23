import { describe, expect, test } from 'bun:test'

import type { AtlassianKnowledgeStatusView } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { GitForge } from '@holtkeeper/forge'
import { createLimiter, createManualClock } from '@holtkeeper/limits'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'
import { atlassianIndexerFor } from '../src/atlassian-index/indexer.ts'
import type { ServerDeps } from '../src/context.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
  },
})

const asAdmin = { 'x-forwarded-user': 'admin', 'x-forwarded-groups': 'admin' }

const confluenceFetch = async (input: string) => {
  const url = new URL(input)
  if (url.pathname.endsWith('/rest/api/space')) {
    return json({ results: [{ id: '1', key: 'ENG', name: 'Engineering' }] })
  }
  if (url.pathname.endsWith('/rest/api/search')) {
    const start = Number(url.searchParams.get('start') ?? '0')
    const cql = url.searchParams.get('cql') ?? ''
    if (cql.includes('lastModified >=')) {
      return json({
        start: 0,
        limit: 1,
        size: 1,
        totalSize: 1,
        results: [
          {
            content: {
              id: '102',
              title: 'Release runbook',
              space: { key: 'ENG', name: 'Engineering' },
              version: { number: 1 },
              history: { lastUpdated: { when: '2026-12-22T10:00:00.000Z' } },
            },
          },
        ],
      })
    }
    if (start === 0) {
      return json({
        start: 0,
        limit: 1,
        size: 1,
        totalSize: 2,
        results: [
          {
            content: {
              id: '102',
              title: 'Release runbook',
              space: { key: 'ENG', name: 'Engineering' },
              version: { number: 1 },
              history: { lastUpdated: { when: '2026-12-22T10:00:00.000Z' } },
            },
          },
        ],
      })
    }
    return json({
      start: 1,
      limit: 1,
      size: 1,
      totalSize: 2,
      results: [
        {
          content: {
            id: '101',
            title: 'Private incident notes',
            space: { key: 'SEC', name: 'Security' },
            version: { number: 1 },
            history: { lastUpdated: { when: '2026-12-19T10:00:00.000Z' } },
          },
        },
      ],
    })
  }
  if (url.pathname.endsWith('/content/102')) {
    return json({
      id: '102',
      title: 'Release runbook',
      space: { key: 'ENG', name: 'Engineering' },
      version: { number: 1 },
      body: { storage: { value: '<p>Deploy steps</p>', representation: 'storage' } },
      ancestors: [],
      metadata: { labels: { results: [] } },
      history: { lastUpdated: { when: '2026-12-22T10:00:00.000Z' } },
    })
  }
  if (url.pathname.endsWith('/content/101')) {
    return json({
      id: '101',
      title: 'Private incident notes',
      space: { key: 'SEC', name: 'Security' },
      version: { number: 1 },
      body: { storage: { value: '<p>Audit notes</p>', representation: 'storage' } },
      ancestors: [],
      metadata: { labels: { results: [] } },
      restrictions: {
        read: {
          restrictions: { user: { results: [{ accountId: 'acc-1' }] }, group: { results: [] } },
        },
      },
      history: { lastUpdated: { when: '2026-12-19T10:00:00.000Z' } },
    })
  }
  return json({}, 404)
}

async function setupFixture() {
  const store = memoryStore()
  const vault = aesVault('k'.repeat(32))
  const clock = createManualClock(Date.parse('2026-12-22T12:00:00.000Z'))
  const credentials = createCredentialService({
    credentials: store.credentials,
    audit: store.audit,
    vault,
    now: () => new Date(clock.now()),
  })
  const limiter = createLimiter({ clock })
  const jiraCred = await credentials.create({
    kind: 'jira',
    name: 'team-jira',
    scope: { all: true },
    url: 'https://example.atlassian.net',
    secret: 'jira-secret',
    options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
  })
  await store.kv!.set('jira:qa:defaults', { credentialId: jiraCred.id })

  const jiraIssues = new Map([
    [
      'DGT-2',
      {
        key: 'DGT-2',
        fields: {
          summary: 'Newest Dragon issue',
          updated: '2026-12-22T11:00:00.000Z',
          project: { key: 'DGT', name: 'Dragon Tiger' },
          issuetype: { name: 'Bug' },
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    [
      'BCT-1',
      {
        key: 'BCT-1',
        fields: {
          summary: 'Older Baccarat issue',
          updated: '2026-12-20T09:00:00.000Z',
          project: { key: 'BCT', name: 'Baccarat' },
          issuetype: { name: 'Task' },
          status: { name: 'Done', statusCategory: { key: 'done' } },
        },
      },
    ],
  ])

  const jiraFetch = async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname === '/rest/api/3/project/search') {
      return json({
        values: [
          { key: 'DGT', name: 'Dragon Tiger' },
          { key: 'BCT', name: 'Baccarat' },
        ],
        isLast: true,
      })
    }
    if (url.pathname === '/rest/api/3/search/approximate-count' && init?.method === 'POST') {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as { jql?: string }
      if (!body.jql?.includes('project in')) {
        return json(
          {
            errorMessages: [
              'Unbounded JQL queries are not allowed here. Please add a search restriction to your query.',
            ],
          },
          400,
        )
      }
      return json({ count: 2 })
    }
    if (url.pathname === '/rest/api/3/search/jql') {
      const jql = url.searchParams.get('jql') ?? ''
      if (!jql.includes('project in')) {
        return json(
          {
            errorMessages: [
              'Unbounded JQL queries are not allowed here. Please add a search restriction to your query.',
            ],
          },
          400,
        )
      }
      const token = url.searchParams.get('nextPageToken')
      if (jql.includes('updated >=')) {
        return json({ issues: [jiraIssues.get('DGT-2')], isLast: true })
      }
      if (!token) {
        return json({
          issues: [jiraIssues.get('DGT-2')],
          nextPageToken: 'page-2',
          isLast: false,
        })
      }
      return json({
        issues: [jiraIssues.get('BCT-1')],
        isLast: true,
      })
    }
    const issueMatch = url.pathname.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/u)
    if (issueMatch) {
      const item = jiraIssues.get(issueMatch[1]!)
      if (!item) return json({}, 404)
      return json(item)
    }
    if (url.pathname.endsWith('/transitions')) return json({ transitions: [] })
    if (url.pathname.endsWith('/properties')) return json({ keys: [] })
    if (url.pathname.endsWith('/comment')) return json({ comments: [] })
    return json({}, 404)
  }

  const config = parseConfig({
    forges: {
      work: {
        kind: 'gitlab',
        url: 'https://forge.example.test',
        create: () => ({ kind: 'gitlab' }) as unknown as GitForge,
      },
    },
  })

  const deps: ServerDeps = {
    config,
    auth,
    store,
    vault,
    credentials,
    limiter,
    settings: builtinSettings,
    analyses: [],
    now: () => new Date(clock.now()),
    jiraFetch,
    confluenceFetch,
  }
  const app = createApp(deps)
  return { deps, app, limiter, clock, jiraCred }
}

describe('Atlassian historical backfill, rate limiting, and knowledge stats', () => {
  test('backfills across sweeps, exposes detailed breakdown via /api/jira/knowledge, and rebuilds', async () => {
    const { deps, app } = await setupFixture()
    const indexer = atlassianIndexerFor(deps)

    const sweep1 = await indexer.sweep({ maxJira: 1, maxConfluence: 1 })
    expect(sweep1.jiraIssues).toBe(1)
    expect(sweep1.jiraTotalEstimated).toBe(2)
    expect(sweep1.jiraBackfillComplete).toBe(false)
    expect(sweep1.confluencePages).toBe(1)
    expect(sweep1.confluenceTotalEstimated).toBe(2)
    expect(sweep1.confluenceBackfillComplete).toBe(false)

    const sweep2 = await indexer.sweep({ maxJira: 2, maxConfluence: 1 })
    expect(sweep2.jiraIssues).toBe(2)
    expect(sweep2.jiraBackfillComplete).toBe(true)
    expect(sweep2.confluencePages).toBe(2)
    expect(sweep2.confluenceBackfillComplete).toBe(true)

    const res = await app.request('/api/jira/knowledge', { headers: asAdmin })
    expect(res.status).toBe(200)
    const body = (await res.json()) as AtlassianKnowledgeStatusView
    expect(body.jira.indexedIssues).toBe(2)
    expect(body.jira.backfillComplete).toBe(true)
    expect(body.jira.projects.map((p) => `${p.projectKey}:${p.total}:${p.doneCount}`)).toEqual([
      'BCT:1:1',
      'DGT:1:0',
    ])
    expect(body.confluence.indexedPages).toBe(2)
    expect(
      body.confluence.spaces.map((s) => `${s.spaceKey}:${s.total}:${s.restrictedCount}`),
    ).toEqual(['ENG:1:0', 'SEC:1:1'])
    expect(body.rateLimits).toHaveLength(1)
    expect(body.rateLimits[0]?.policy).toMatchObject({
      maxConcurrent: 4,
      requestsPerMinute: 120,
      burst: 30,
    })
    expect(body.rateLimits[0]?.requestsLastHour).toBeGreaterThan(0)

    const rebuildRes = await app.request('/api/jira/knowledge/sync?wait=1', {
      method: 'POST',
      headers: { ...asAdmin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rebuild: true }),
    })
    expect(rebuildRes.status).toBe(200)
    const rebuilt = (await rebuildRes.json()) as AtlassianKnowledgeStatusView
    expect(rebuilt.jira.indexedIssues).toBe(2)
    expect(rebuilt.jira.backfillComplete).toBe(true)
    expect(rebuilt.confluence.backfillComplete).toBe(true)
  })

  test('pauses background sweep during rate-limiter cool-down without recording lastError', async () => {
    const { deps, limiter, jiraCred } = await setupFixture()
    const indexer = atlassianIndexerFor(deps)
    await limiter.throttle(jiraCred.id, { delayMs: 30_000 })

    const view = await indexer.sweep({ maxJira: 5, maxConfluence: 5 })
    expect(view.jiraIssues).toBe(0)
    expect(view.confluencePages).toBe(0)
    expect(view.throttledUntil).toBeDefined()
    expect(view.lastError).toBeUndefined()
  })

  test('bulk-indexes Jira and Confluence pages without per-issue calls and tolerates Confluence 410', async () => {
    const store = memoryStore()
    const vault = aesVault('k'.repeat(32))
    const clock = createManualClock(Date.parse('2026-12-22T12:00:00.000Z'))
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      now: () => new Date(clock.now()),
    })
    const limiter = createLimiter({ clock })
    const jiraCred = await credentials.create({
      kind: 'jira',
      name: 'team-jira',
      scope: { all: true },
      url: 'https://example.atlassian.net',
      secret: 'jira-secret',
      options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
    })
    await store.kv!.set('jira:qa:defaults', { credentialId: jiraCred.id })
    await store.kv!.set('atlassian:index:conf-sources', ['global'])
    await store.kv!.set('atlassian:index:conf-state:global', {
      backfillStart: 240,
      backfillComplete: false,
      totalEstimated: 2,
    })

    const jiraPaths: string[] = []
    const confPaths: string[] = []
    const jiraFetch = async (input: string) => {
      const url = new URL(input)
      jiraPaths.push(url.pathname)
      if (url.pathname === '/rest/api/3/project/search') {
        return json({ values: [{ key: 'BCT', name: 'Baccarat' }], isLast: true })
      }
      if (url.pathname === '/rest/api/3/search/approximate-count') return json({ count: 2 })
      if (url.pathname === '/rest/api/3/field') return json([])
      if (url.pathname === '/rest/api/3/search/jql') {
        return json({
          issues: [
            {
              key: 'BCT-10',
              fields: {
                summary: 'First bulk\u0000 issue',
                description: 'Line\u0000 with lone \uD83D surrogate',
                updated: '2026-12-22T10:00:00.000Z',
                project: { key: 'BCT', name: 'Baccarat' },
                status: { name: 'Open', statusCategory: { key: 'new' } },
              },
            },
            {
              key: 'BCT-11',
              fields: {
                summary: 'Second bulk issue',
                updated: '2026-12-22T09:00:00.000Z',
                project: { key: 'BCT', name: 'Baccarat' },
                status: { name: 'Done', statusCategory: { key: 'done' } },
              },
            },
          ],
          isLast: true,
        })
      }
      return json({}, 404)
    }
    const bulkConfluenceFetch = async (input: string) => {
      const url = new URL(input)
      confPaths.push(url.pathname)
      if (url.pathname.endsWith('/rest/api/space')) return json({}, 410)
      if (url.pathname.endsWith('/api/v2/spaces')) {
        return json({ results: [{ id: '1', key: 'IT', name: 'Internal Tools' }] })
      }
      if (url.pathname.includes('/rest/api/content/')) return json({}, 410)
      if (url.pathname.endsWith('/rest/api/search')) {
        const cursor = url.searchParams.get('cursor')
        if (!cursor) {
          expect(url.searchParams.get('start')).toBeNull()
          return json({
            start: 0,
            limit: 50,
            totalSize: 2,
            _links: { next: '/rest/api/search?next=true&cursor=conf-cur-2&start=1&limit=50' },
            results: [
              {
                content: {
                  id: '501',
                  title: 'Deploy\u0000 guide',
                  space: { key: 'IT', name: 'Internal Tools' },
                  version: { number: 1, message: null },
                  body: { storage: { value: '<p>Step\u0000 1 \uD83D</p>' } },
                  history: { lastUpdated: { when: '2026-12-22T11:00:00.000Z' } },
                },
              },
            ],
          })
        }
        expect(url.searchParams.get('next')).toBe('true')
        expect(cursor).toBe('conf-cur-2')
        return json({
          start: 1,
          limit: 50,
          totalSize: 2,
          results: [
            {
              content: {
                id: '502',
                title: 'Incident guide',
                space: { key: 'IT', name: 'Internal Tools' },
                version: { number: 2, message: null },
                body: { storage: { value: '<p>Step 2</p>' } },
                history: { lastUpdated: { when: '2026-12-22T10:00:00.000Z' } },
              },
            },
          ],
        })
      }
      return json({}, 404)
    }

    const config = parseConfig({
      forges: {
        work: {
          kind: 'gitlab',
          url: 'https://forge.example.test',
          create: () => ({ kind: 'gitlab' }) as unknown as GitForge,
        },
      },
    })
    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      limiter,
      settings: builtinSettings,
      analyses: [],
      now: () => new Date(clock.now()),
      jiraFetch,
      confluenceFetch: bulkConfluenceFetch,
    }

    const view = await atlassianIndexerFor(deps).sweep({ maxJira: 100, maxConfluence: 50 })
    expect(view.jiraIssues).toBe(2)
    expect(view.jiraBackfillComplete).toBe(true)
    expect(view.confluencePages).toBe(2)
    expect(view.confluenceBackfillComplete).toBe(true)
    expect(jiraPaths.some((p) => p.includes('/rest/api/3/issue/'))).toBe(false)
    expect(confPaths.some((p) => p.includes('/rest/api/content/'))).toBe(false)
    const jiraIssue = await store.atlassianIndex!.getJiraIssue('BCT-10')
    expect(jiraIssue?.summary).not.toContain('\u0000')
    expect(jiraIssue?.bodyText).not.toContain('\u0000')
    expect(jiraIssue?.bodyText.isWellFormed()).toBe(true)
    const confPage = await store.atlassianIndex!.getConfluencePage('501')
    expect(confPage?.title).not.toContain('\u0000')
    expect(confPage?.bodyText).not.toContain('\u0000')
    expect(confPage?.bodyText.isWellFormed()).toBe(true)
    expect(await store.atlassianIndex!.listDocsWithoutChunks('jira', 10)).toEqual([])
    expect(await store.atlassianIndex!.listDocsWithoutChunks('confluence', 10)).toEqual([])

    await store.atlassianIndex!.upsertConfluencePages([
      {
        pageId: '900',
        spaceKey: 'ENG',
        title: 'Legacy runbook',
        metaText: 'ENG',
        bodyText: 'Intro\n\n## Dealer module links\n\nprod https://dealer.example.com',
        versionNumber: 1,
        isRestricted: false,
        indexedBy: 'global',
        labels: [],
        headings: [],
        ancestors: [],
        url: 'https://acme.atlassian.net/wiki/pages/900',
        indexedAt: new Date(clock.now()).toISOString(),
      },
    ])
    const indexer = atlassianIndexerFor(deps)
    expect(await store.atlassianIndex!.listDocsWithoutChunks('confluence', 10)).toEqual(['900'])
    await indexer.sweep({ maxJira: 1, maxConfluence: 1 })
    expect(await store.atlassianIndex!.listDocsWithoutChunks('confluence', 10)).toEqual([])
    const hit = await store.atlassianIndex!.searchConfluencePages({ queries: ['dealer module'] })
    expect(hit.find((h) => h.page.pageId === '900')?.passages?.[0]).toMatchObject({
      heading: 'Dealer module links',
    })
    await indexer.sweep({ maxJira: 1, maxConfluence: 1 })
    expect(indexer.hasChunkBacklog()).toBe(false)

    const fsmPng = new Uint8Array(4096)
    let visionCalls = 0
    deps.agentFor = async () => ({
      name: 'vision-fake',
      run: async () => {
        visionCalls += 1
        return {
          text: [
            'State machine of Baccarat round.',
            '```mermaid',
            'stateDiagram-v2',
            '  BettingOpen --> BettingClosed: noMoreBets',
            '  BettingClosed --> PayoutSettled: cardsDealt',
            '```',
            '- BettingOpen -> BettingClosed: noMoreBets',
            '- BettingClosed -> PayoutSettled: cardsDealt',
          ].join('\n'),
          turns: 1,
        }
      },
    })
    const prevConfluenceFetch = deps.confluenceFetch!
    deps.confluenceFetch = async (input, init) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/pages/950/attachments')) {
        return json({
          results: [
            {
              id: 'att-950',
              title: 'round-fsm.png',
              mediaType: 'image/png',
              fileSize: fsmPng.byteLength,
              downloadLink: '/download/attachments/950/round-fsm.png',
            },
          ],
        })
      }
      if (url.pathname.endsWith('/attachments/att-950')) {
        return json({
          id: 'att-950',
          title: 'round-fsm.png',
          mediaType: 'image/png',
          fileSize: fsmPng.byteLength,
          downloadLink: '/download/attachments/950/round-fsm.png',
        })
      }
      if (url.pathname.includes('/download/attachments/950/round-fsm.png')) {
        return new Response(fsmPng, { headers: { 'Content-Type': 'image/png' } })
      }
      return prevConfluenceFetch(input, init)
    }

    await store.atlassianIndex!.upsertConfluencePages([
      {
        pageId: '950',
        spaceKey: 'ENG',
        title: 'Baccarat Round Architecture',
        metaText: 'ENG Baccarat',
        bodyText: '## Lifecycle\n\n![round-fsm.png](attachment:round-fsm.png)',
        versionNumber: 1,
        isRestricted: false,
        indexedBy: 'global',
        labels: [],
        headings: ['Lifecycle'],
        ancestors: [],
        url: 'https://acme.atlassian.net/wiki/pages/950',
        indexedAt: new Date(clock.now()).toISOString(),
      },
    ])

    await indexer.sweep({ maxJira: 1, maxConfluence: 1 })
    expect(visionCalls).toBe(1)
    const fsmHits = await store.atlassianIndex!.searchConfluencePages({
      queries: ['BettingClosed PayoutSettled noMoreBets'],
    })
    expect(fsmHits[0]?.page.pageId).toBe('950')
    expect(fsmHits[0]?.passages?.[0]?.text).toContain('stateDiagram-v2')
    expect(fsmHits[0]?.passages?.[0]?.text).toContain('PayoutSettled')
  })

  test('skips unchanged +0000/+0200 Jira timestamps, reuses unchanged chunk embeddings, and advances image cursor past 404 attachment pages', async () => {
    const store = memoryStore()
    const vault = aesVault('k'.repeat(32))
    const clock = createManualClock(Date.parse('2026-12-23T11:36:00.000Z'))
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      now: () => new Date(clock.now()),
    })
    const limiter = createLimiter({ clock })
    const jiraCred = await credentials.create({
      kind: 'jira',
      name: 'team-jira',
      scope: { all: true },
      url: 'https://example.atlassian.net',
      secret: 'jira-secret',
      options: { authKind: 'basic', email: 'bot@example.com', flavor: 'cloud' },
    })
    await credentials.create({
      kind: 'ai-sdk',
      name: 'waibee',
      scope: { all: true },
      url: 'https://embed.example.test',
      secret: 'embed-secret',
      options: { package: '@holtkeeper/waibee-ai-provider', baseUrl: 'https://embed.example.test' },
    })
    await store.kv!.set('jira:qa:defaults', { credentialId: jiraCred.id })

    const sectionOne = `## Architecture Overview\n\n${'Stable architecture paragraph with details. '.repeat(35)}`
    let sectionTwo = `## Rollout Notes\n\nInitial preprod verification notes for SKY-933.`
    let jiraUpdated = '2026-12-23T11:35:06.864+0000'

    const embeddedBatches: string[][] = []
    const embedFetch: typeof fetch = (async (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        input: string[]
      }
      embeddedBatches.push(body.input)
      return json({
        data: body.input.map((text, index) => ({
          index,
          embedding: Array.from({ length: 16 }, (_, d) => (d === index % 16 ? text.length : 0.1)),
        })),
        usage: { prompt_tokens: body.input.length * 10, total_tokens: body.input.length * 10 },
      })
    }) as typeof fetch

    const jiraFetch = async (input: string) => {
      const url = new URL(input)
      if (url.pathname === '/rest/api/3/project/search') {
        return json({ values: [{ key: 'SKY', name: 'Sky Jumper' }], isLast: true })
      }
      if (url.pathname === '/rest/api/3/search/approximate-count') return json({ count: 1 })
      if (url.pathname === '/rest/api/3/field') return json([])
      if (url.pathname === '/rest/api/3/search/jql') {
        return json({
          issues: [
            {
              key: 'SKY-933',
              fields: {
                summary: 'Sky Jumper preprod pipeline behavior',
                description: `${sectionOne}\n\n${sectionTwo}`,
                updated: jiraUpdated,
                project: { key: 'SKY', name: 'Sky Jumper' },
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
              },
            },
          ],
          isLast: true,
        })
      }
      if (url.pathname === '/rest/api/3/issue/SKY-933') {
        return json({
          key: 'SKY-933',
          fields: {
            summary: 'Sky Jumper preprod pipeline behavior',
            description: `${sectionOne}\n\n${sectionTwo}`,
            updated: jiraUpdated,
            project: { key: 'SKY', name: 'Sky Jumper' },
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          },
        })
      }
      if (url.pathname.endsWith('/comment')) return json({ comments: [] })
      return json({}, 404)
    }

    const validPng = new Uint8Array(4096)
    let attachment404Calls = 0
    const brokenThenValidConfluenceFetch = async (input: string) => {
      const url = new URL(input)
      if (url.pathname.includes('/rest/api/content/')) return json({}, 410)
      if (url.pathname.endsWith('/rest/api/space')) {
        return json({
          results: [
            { id: '1', key: 'T2PS', name: 'Support' },
            { id: '2', key: 'OP', name: 'Operations' },
          ],
        })
      }
      if (url.pathname.endsWith('/rest/api/search')) {
        return json({
          start: 0,
          limit: 50,
          totalSize: 2,
          results: [
            {
              content: {
                id: '1776189484',
                title: 'How to open lobby in iframe',
                space: { key: 'T2PS', name: 'Support' },
                version: { number: 1, message: null },
                body: {
                  storage: {
                    value:
                      '<p>Open lobby <ri:attachment ri:filename="demo.png" /></p><ac:image><ri:attachment ri:filename="demo.png" /></ac:image>',
                  },
                },
                history: { lastUpdated: { when: '2026-12-23T10:00:00.000Z' } },
              },
            },
            {
              content: {
                id: '1800000001',
                title: 'Live table diagram',
                space: { key: 'OP', name: 'Operations' },
                version: { number: 1, message: null },
                body: {
                  storage: {
                    value: `<p>${'Context section before image. '.repeat(60)}</p><h2>Diagram</h2><ac:image><ri:attachment ri:filename="table-flow.png" /></ac:image>`,
                  },
                },
                history: { lastUpdated: { when: '2026-12-23T10:05:00.000Z' } },
              },
            },
          ],
        })
      }
      if (url.pathname.endsWith('/pages/1776189484/attachments')) {
        attachment404Calls += 1
        return json({ message: 'Not Found' }, 404)
      }
      if (url.pathname.endsWith('/pages/1800000001/attachments')) {
        return json({
          results: [
            {
              id: 'att-op-1',
              title: 'table-flow.png',
              mediaType: 'image/png',
              fileSize: validPng.byteLength,
              downloadLink: '/download/attachments/1800000001/table-flow.png',
            },
          ],
        })
      }
      if (url.pathname.endsWith('/attachments/att-op-1')) {
        return json({
          id: 'att-op-1',
          title: 'table-flow.png',
          mediaType: 'image/png',
          fileSize: validPng.byteLength,
          downloadLink: '/download/attachments/1800000001/table-flow.png',
        })
      }
      if (url.pathname.includes('/download/attachments/1800000001/table-flow.png')) {
        return new Response(validPng, { headers: { 'Content-Type': 'image/png' } })
      }
      return json({}, 404)
    }

    const config = parseConfig({
      forges: {
        work: {
          kind: 'gitlab',
          url: 'https://forge.example.test',
          create: () => ({ kind: 'gitlab' }) as unknown as GitForge,
        },
      },
    })

    let visionCalls = 0
    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      limiter,
      settings: builtinSettings,
      analyses: [],
      now: () => new Date(clock.now()),
      jiraFetch,
      confluenceFetch: brokenThenValidConfluenceFetch,
      embedFetch,
      agentFor: async () => ({
        name: 'vision-test',
        run: async () => {
          visionCalls += 1
          return { text: 'Table state diagram: Idle -> Dealing -> Settled', turns: 1 }
        },
      }),
    }

    const indexer = atlassianIndexerFor(deps)
    await indexer.sweep({ maxJira: 20, maxConfluence: 20 })

    expect(visionCalls).toBe(1)
    expect(attachment404Calls).toBe(1)
    const storedSky = await store.atlassianIndex!.getJiraIssue('SKY-933')
    expect(storedSky?.issueUpdatedAt).toBe('2026-12-23T11:35:06.864Z')
    const batchesAfterFirstSweep = embeddedBatches.length
    expect(batchesAfterFirstSweep).toBeGreaterThan(0)

    jiraUpdated = '2026-12-23T13:35:06.864+0200'
    await clock.advance(20_000)
    await indexer.sweep({ maxJira: 20, maxConfluence: 20 })
    expect(embeddedBatches.length).toBe(batchesAfterFirstSweep)
    expect(attachment404Calls).toBe(1)
    expect(indexer.hasChunkBacklog()).toBe(false)

    jiraUpdated = '2026-12-23T11:40:00.000+0000'
    await indexer.indexJiraIssueByKey('SKY-933')
    expect(embeddedBatches.length).toBe(batchesAfterFirstSweep)

    sectionTwo = '## Rollout Notes\n\nUpdated post-deploy Cloudflare cache verification details.'
    jiraUpdated = '2026-12-23T11:45:00.000+0000'
    await clock.advance(100_000)
    await indexer.sweep({ maxJira: 20, maxConfluence: 20 })
    expect(embeddedBatches.length).toBe(batchesAfterFirstSweep + 1)
    expect(embeddedBatches.at(-1)).toHaveLength(1)
    expect(embeddedBatches.at(-1)?.[0]).toContain('Updated post-deploy Cloudflare cache')
  })
})
