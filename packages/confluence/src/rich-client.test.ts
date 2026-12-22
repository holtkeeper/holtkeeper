import { describe, expect, test } from 'bun:test'

import { createConfluenceRichClient } from './rich-client.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe('Confluence rich client read access checks', () => {
  test('uses permission/check when available and fails closed for missing accountId', async () => {
    const client = createConfluenceRichClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        if (url.pathname.endsWith('/content/101/permission/check') && init?.method === 'POST') {
          const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
            subject?: { identifier?: string }
          }
          return json({ hasPermission: body.subject?.identifier === 'acc-allowed' })
        }
        return json({}, 404)
      },
    })

    expect(await client.checkUserReadAccess('101', undefined)).toEqual({
      allowed: false,
      isRestricted: true,
    })
    expect(await client.checkUserReadAccess('101', 'acc-allowed')).toEqual({
      allowed: true,
      isRestricted: false,
    })
    expect(await client.checkUserReadAccess('101', 'acc-denied')).toEqual({
      allowed: false,
      isRestricted: true,
    })
  })

  test('falls back to space, page and ancestor restrictions when permission/check returns 403', async () => {
    const client = createConfluenceRichClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        if (url.pathname.endsWith('/permission/check')) return json({}, 403)
        if (url.pathname.endsWith('/content/200')) {
          return json({
            id: '200',
            title: 'Public Org Page',
            space: { key: 'ENG', name: 'Engineering' },
            ancestors: [{ id: '10', title: 'Root' }],
            restrictions: {
              read: { restrictions: { user: { results: [] }, group: { results: [] } } },
            },
          })
        }
        if (url.pathname.endsWith('/content/10/restriction/byOperation/read')) {
          return json({ restrictions: { user: { results: [] }, group: { results: [] } } })
        }
        if (url.pathname.endsWith('/content/300')) {
          return json({
            id: '300',
            title: 'Restricted Page',
            space: { key: 'SEC', name: 'Security' },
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
        if (url.pathname.endsWith('/content/400')) {
          return json({
            id: '400',
            title: 'Personal Draft',
            space: { key: '~bob', name: 'Bob' },
          })
        }
        if (url.pathname.endsWith('/content/500')) {
          return json({
            id: '500',
            title: 'Child of Restricted',
            space: { key: 'ENG', name: 'Engineering' },
            ancestors: [{ id: '50', title: 'Locked Parent' }],
          })
        }
        if (url.pathname.endsWith('/content/50/restriction/byOperation/read')) {
          return json({
            restrictions: {
              user: { results: [{ accountId: 'acc-alice' }] },
              group: { results: [] },
            },
          })
        }
        return json({}, 404)
      },
    })

    expect(await client.checkUserReadAccess('200', 'acc-bob')).toEqual({
      allowed: true,
      isRestricted: false,
    })
    expect(await client.checkUserReadAccess('300', 'acc-alice')).toEqual({
      allowed: true,
      isRestricted: true,
    })
    expect(await client.checkUserReadAccess('300', 'acc-bob')).toEqual({
      allowed: false,
      isRestricted: true,
    })
    expect(await client.checkUserReadAccess('400', 'acc-bob')).toEqual({
      allowed: false,
      isRestricted: true,
    })
    expect(await client.checkUserReadAccess('500', 'acc-bob')).toEqual({
      allowed: false,
      isRestricted: true,
    })
  })

  test('paginates searchPagesPage with start, totalSize and isLast', async () => {
    const client = createConfluenceRichClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        const start = Number(url.searchParams.get('start') ?? '0')
        if (url.pathname.endsWith('/rest/api/search')) {
          if (start === 0) {
            return json({
              start: 0,
              limit: 1,
              size: 1,
              totalSize: 2,
              results: [
                {
                  content: {
                    id: 'p1',
                    title: 'Page 1',
                    space: { key: 'ENG', name: 'Engineering' },
                    version: { number: 1 },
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
                  id: 'p2',
                  title: 'Page 2',
                  space: { key: 'SEC', name: 'Security' },
                  version: { number: 2 },
                },
              },
            ],
          })
        }
        return json({}, 404)
      },
    })

    const first = await client.searchPagesPage({ limit: 1 })
    expect(first.pages.map((p) => p.id)).toEqual(['p1'])
    expect(first.totalSize).toBe(2)
    expect(first.nextStart).toBe(1)
    expect(first.isLast).toBe(false)

    const second = await client.searchPagesPage({ limit: 1, start: first.nextStart })
    expect(second.pages.map((p) => p.id)).toEqual(['p2'])
    expect(second.totalSize).toBe(2)
    expect(second.isLast).toBe(true)
  })

  test('searchRichPagesPage returns full pages from search in one call without /content/{id}', async () => {
    const requested: string[] = []
    const client = createConfluenceRichClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        requested.push(url.pathname)
        if (url.pathname.endsWith('/rest/api/search')) {
          return json({
            start: 0,
            limit: 50,
            totalSize: 1,
            results: [
              {
                content: {
                  id: '900',
                  title: 'Bulk Page',
                  space: { key: 'IT', name: 'Internal Tools' },
                  version: { number: 3, message: null, by: { accountId: 'u1', email: null } },
                  body: { storage: { value: '<h2>Overview</h2><p>Fast bulk indexing</p>' } },
                  ancestors: [{ id: '1', title: 'Root' }],
                  metadata: { labels: { results: [{ name: 'ops' }] } },
                },
              },
            ],
          })
        }
        return json({}, 410)
      },
    })

    const res = await client.searchRichPagesPage({ limit: 50 })
    expect(requested).toEqual(['/wiki/rest/api/search'])
    expect(res.totalSize).toBe(1)
    expect(res.isLast).toBe(true)
    expect(res.pages[0]).toMatchObject({
      id: '900',
      title: 'Bulk Page',
      spaceKey: 'IT',
      version: 3,
      labels: ['ops'],
    })
    expect(res.pages[0]?.bodyMarkdown).toContain('Fast bulk indexing')
  })

  test('searchRichPagesPage follows _links.next cursor pagination and stops when next is absent', async () => {
    const calls: string[] = []
    const client = createConfluenceRichClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        calls.push(url.search)
        const cursor = url.searchParams.get('cursor')
        if (!cursor) {
          return json({
            start: 0,
            limit: 1,
            totalSize: 500,
            _links: { next: '/rest/api/search?next=true&cursor=cur-2&limit=1&start=1' },
            results: [
              {
                content: {
                  id: 'c1',
                  title: 'Cursor Page 1',
                  space: { key: 'IT', name: 'Internal Tools' },
                  version: { number: 1 },
                  body: { storage: { value: '<p>One</p>' } },
                },
              },
            ],
          })
        }
        expect(url.searchParams.get('next')).toBe('true')
        expect(cursor).toBe('cur-2')
        return json({
          start: 1,
          limit: 1,
          totalSize: 500,
          results: [
            {
              content: {
                id: 'c2',
                title: 'Cursor Page 2',
                space: { key: 'IT', name: 'Internal Tools' },
                version: { number: 1 },
                body: { storage: { value: '<p>Two</p>' } },
              },
            },
          ],
        })
      },
    })

    const first = await client.searchRichPagesPage({ limit: 1 })
    expect(first.pages.map((p) => p.id)).toEqual(['c1'])
    expect(first.nextCursor).toBe('cur-2')
    expect(first.isLast).toBe(false)

    const second = await client.searchRichPagesPage({
      limit: 1,
      start: first.nextStart,
      cursor: first.nextCursor,
    })
    expect(second.pages.map((p) => p.id)).toEqual(['c2'])
    expect(second.nextCursor).toBeUndefined()
    expect(second.isLast).toBe(true)
    expect(calls).toHaveLength(2)
  })

  test('falls back to /rest/api/search and /api/v2 when deprecated v1 endpoints return 410', async () => {
    const client = createConfluenceRichClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname.startsWith('/wiki/rest/api/content')) {
          return json({ message: 'This deprecated endpoint has been removed.' }, 410)
        }
        if (url.pathname.startsWith('/wiki/rest/api/space')) {
          return json({ message: 'This deprecated endpoint has been removed.' }, 410)
        }
        if (url.pathname === '/wiki/api/v2/spaces' && method === 'GET') {
          return json({
            results: [
              {
                id: '88',
                key: 'IT',
                name: 'Internal Tools',
                type: 'global',
                _links: { webui: '/spaces/IT' },
              },
            ],
          })
        }
        if (url.pathname === '/wiki/rest/api/search' && method === 'GET') {
          const cql = url.searchParams.get('cql') ?? ''
          if (cql.includes('2000')) {
            return json({
              results: [
                {
                  content: {
                    id: '2000',
                    title: 'New Page',
                    space: { key: 'IT', name: 'Internal Tools' },
                    version: { number: 1, message: null },
                    body: { storage: { value: '<p>Created</p>' } },
                  },
                },
              ],
            })
          }
          return json({
            results: [
              {
                content: {
                  id: '1554',
                  title: 'Runbook',
                  space: { key: 'IT', name: 'Internal Tools' },
                  version: { number: 2, message: null },
                  body: { storage: { value: '<p>Hello v2</p>' } },
                },
              },
            ],
          })
        }
        if (url.pathname === '/wiki/api/v2/pages' && method === 'POST') {
          return json({
            id: '2000',
            title: 'New Page',
            spaceId: '88',
            status: 'current',
            version: { number: 1, createdAt: '2026-12-22T12:00:00.000Z', message: null },
            body: { storage: { value: '<p>Created</p>' } },
            _links: { webui: '/spaces/IT/pages/2000' },
          })
        }
        if (url.pathname === '/wiki/api/v2/pages/2000' && method === 'PUT') {
          return json({
            id: '2000',
            title: 'Updated Page',
            spaceId: '88',
            status: 'current',
            version: { number: 2, createdAt: '2026-12-22T12:01:00.000Z', message: null },
            body: { storage: { value: '<p>Updated</p>' } },
            _links: { webui: '/spaces/IT/pages/2000' },
          })
        }
        return json({}, 404)
      },
    })

    const spaces = await client.listSpaces({ limit: 5 })
    expect(spaces[0]).toMatchObject({ id: '88', key: 'IT', name: 'Internal Tools' })

    const page = await client.getPage('1554')
    expect(page).toMatchObject({ id: '1554', title: 'Runbook', spaceKey: 'IT', version: 2 })
    expect(page.bodyMarkdown).toContain('Hello v2')

    const created = await client.createPage({
      spaceKey: 'IT',
      title: 'New Page',
      content: 'Created',
      format: 'markdown',
    })
    expect(created).toMatchObject({ id: '2000', spaceKey: 'IT', version: 1 })

    const updated = await client.updatePage({
      pageId: '2000',
      title: 'Updated Page',
      content: 'Updated',
      format: 'markdown',
      expectedVersion: 1,
    })
    expect(updated).toMatchObject({ id: '2000', title: 'Updated Page', version: 2 })
  })
})
