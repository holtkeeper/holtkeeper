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
})
