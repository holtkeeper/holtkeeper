import { describe, expect, test } from 'bun:test'

import { jiraClient, jiraClientFromCredential, suggestTestingStatuses } from './client.ts'
import { JiraApiError } from './tracker.ts'

type Handler = (url: URL, init: RequestInit) => Response

const fakeFetch = (handler: Handler) => {
  const requests: { url: URL; init: RequestInit }[] = []
  const fetch = async (input: string, init: RequestInit) => {
    const url = new URL(input)
    requests.push({ url, init })
    return handler(url, init)
  }
  return { fetch, requests }
}

const json = (body: unknown, status = 200) => Response.json(body, { status })

describe('jiraClient', () => {
  test('reads current bot user, boards, board columns with status catalog and suggests QA statuses', async () => {
    const { fetch, requests } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/3/myself') {
        return json({
          accountId: 'acc-1',
          displayName: 'Holtkeeper QA Bot',
          emailAddress: 'qa-bot@example.com',
          avatarUrls: { '48x48': 'https://widgets.atlassian.net/avatar.png' },
        })
      }
      if (url.pathname === '/rest/agile/1.0/board') {
        return json({
          values: [
            {
              id: 12,
              name: 'Checkout Sprint',
              type: 'scrum',
              location: { projectKey: 'ABC', projectName: 'Checkout' },
            },
            {
              id: 19,
              name: 'Other Team',
              type: 'kanban',
              location: { projectKey: 'OTH', projectName: 'Other' },
            },
          ],
          isLast: true,
        })
      }
      if (url.pathname === '/rest/agile/1.0/board/12/configuration') {
        return json({
          id: 12,
          name: 'Checkout Sprint',
          location: { projectKey: 'ABC' },
          columnConfig: {
            columns: [
              { name: 'To Do', statuses: [{ id: '1' }] },
              { name: 'In Progress', statuses: [{ id: '2' }] },
              { name: 'Ready for QA', statuses: [{ id: '3' }, { id: '4' }] },
              { name: 'Done', statuses: [{ id: '5' }] },
            ],
          },
        })
      }
      if (url.pathname === '/rest/api/3/status') {
        return json([
          { id: '1', name: 'Open', statusCategory: { key: 'new' } },
          { id: '2', name: 'Coding', statusCategory: { key: 'indeterminate' } },
          { id: '3', name: 'In QA', statusCategory: { key: 'indeterminate' } },
          { id: '4', name: 'Testing', statusCategory: { key: 'indeterminate' } },
          { id: '5', name: 'Closed', statusCategory: { key: 'done' } },
        ])
      }
      return json({}, 404)
    })

    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'qa-bot@example.com', token: 'tok' },
      projects: ['ABC'],
      fetch,
    })

    const user = await client.currentUser()
    expect(user).toEqual({
      id: 'acc-1',
      displayName: 'Holtkeeper QA Bot',
      email: 'qa-bot@example.com',
      avatarUrl: 'https://widgets.atlassian.net/avatar.png',
    })

    const boards = await client.listBoards()
    expect(boards).toEqual([
      {
        id: 12,
        name: 'Checkout Sprint',
        type: 'scrum',
        projectKey: 'ABC',
        projectName: 'Checkout',
        url: 'https://widgets.atlassian.net/jira/software/c/projects/ABC/boards/12',
      },
    ])

    const config = await client.boardConfiguration(12)
    expect(config.columns[2]).toEqual({
      name: 'Ready for QA',
      statuses: [
        { id: '3', name: 'In QA', category: 'doing' },
        { id: '4', name: 'Testing', category: 'doing' },
      ],
    })
    expect(suggestTestingStatuses(config.columns)).toEqual(['3', '4'])
    expect(requests.length).toBe(4)
  })

  test('reads board issues, changelog transitions, recent comments and posts ADF comments on Cloud', async () => {
    const { fetch, requests } = fakeFetch((url, init) => {
      if (url.pathname === '/rest/agile/1.0/board/12/issue') {
        return json({
          issues: [
            {
              key: 'ABC-42',
              fields: {
                summary: 'Fix cart tax rounding',
                created: '2026-12-20T10:00:00.000Z',
                updated: '2026-12-22T10:05:00.000Z',
                issuetype: { name: 'Bug' },
                status: { id: '3', name: 'In QA', statusCategory: { key: 'indeterminate' } },
              },
            },
          ],
          total: 1,
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-42/changelog') {
        return json({
          values: [
            {
              id: '200',
              created: '2026-12-22T10:05:00.000Z',
              author: { displayName: 'Alex Dev' },
              items: [
                {
                  field: 'status',
                  fieldId: 'status',
                  from: '2',
                  fromString: 'In Progress',
                  to: '3',
                  toString: 'In QA',
                },
              ],
            },
            {
              id: '150',
              created: '2026-12-21T09:00:00.000Z',
              items: [{ field: 'summary', fromString: 'Old', toString: 'New' }],
            },
          ],
          isLast: true,
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-42/comment' && init.method === 'GET') {
        return json({
          comments: [
            {
              id: '902',
              author: { accountId: 'qa-1', displayName: 'Dana QA' },
              created: '2026-12-22T09:30:00.000Z',
              body: {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Tax still rounds up at 0.005.' }],
                  },
                ],
              },
            },
            {
              id: '901',
              author: { accountId: 'qa-1', displayName: 'Dana QA' },
              created: '2026-12-21T08:00:00.000Z',
              body: {
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Older note' }] }],
              },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-42/comment' && init.method === 'POST') {
        return json({ id: '903' }, 201)
      }
      return json({}, 404)
    })

    const client = jiraClientFromCredential(
      {
        kind: 'jira',
        url: 'https://widgets.atlassian.net',
        options: { authKind: 'basic', email: 'bot@example.com' },
      },
      'secret',
      { fetch },
    )

    const issues = await client.listBoardIssues(12, {
      statusIds: ['3'],
      updatedSince: '2026-12-22T10:00:00.000Z',
    })
    expect(issues).toHaveLength(1)
    expect(issues[0]?.key).toBe('ABC-42')
    expect(requests[0]?.url.searchParams.get('jql')).toContain('status in (3)')

    const transitions = await client.issueTransitions('ABC-42')
    expect(transitions).toEqual([
      {
        id: '200',
        at: '2026-12-22T10:05:00.000Z',
        author: 'Alex Dev',
        fromId: '2',
        fromName: 'In Progress',
        toId: '3',
        toName: 'In QA',
      },
    ])

    const comments = await client.issueComments('ABC-42', {
      since: '2026-12-22T00:00:00.000Z',
    })
    expect(comments).toEqual([
      {
        id: '902',
        authorId: 'qa-1',
        authorName: 'Dana QA',
        createdAt: '2026-12-22T09:30:00.000Z',
        body: 'Tax still rounds up at 0.005.',
      },
    ])

    const posted = await client.postComment('ABC-42', {
      blocks: [{ kind: 'paragraph', content: [{ kind: 'text', text: 'Ready for testing' }] }],
    })
    expect(posted).toEqual({
      id: '903',
      url: 'https://widgets.atlassian.net/browse/ABC-42?focusedCommentId=903#comment-903',
    })
    const rawCloudBody = requests.at(-1)?.init.body
    const postPayload: { body: { type: string } } = JSON.parse(
      typeof rawCloudBody === 'string' ? rawCloudBody : '{}',
    )
    expect(postPayload.body.type).toBe('doc')
  })

  test('posts wiki markup and reads expanded changelog on Data Center', async () => {
    const { fetch, requests } = fakeFetch((url, init) => {
      if (url.pathname === '/jira/rest/api/2/issue/ABC-7' && init.method === 'GET') {
        return json({
          changelog: {
            histories: [
              {
                id: 55,
                created: '2026-12-22T11:00:00.000Z',
                items: [
                  { field: 'status', from: '1', fromString: 'Open', to: '4', toString: 'QA' },
                ],
              },
            ],
          },
        })
      }
      if (url.pathname === '/jira/rest/api/2/issue/ABC-7/comment' && init.method === 'POST') {
        return json({ id: 777 }, 201)
      }
      return json({}, 404)
    })

    const client = jiraClient({
      url: 'https://jira.example.com/jira',
      auth: { kind: 'bearer', token: 'pat' },
      fetch,
    })

    const transitions = await client.issueTransitions('ABC-7')
    expect(transitions[0]?.toName).toBe('QA')

    await client.postComment('ABC-7', {
      blocks: [
        {
          kind: 'paragraph',
          content: [{ kind: 'lozenge', text: 'QA', tone: 'info' }],
        },
      ],
    })
    const rawDcBody = requests.at(-1)?.init.body
    const postPayload: { body: string } = JSON.parse(
      typeof rawDcBody === 'string' ? rawDcBody : '{}',
    )
    expect(postPayload.body).toBe('{status:colour=Blue|title=QA}')
  })

  test('uploads bot avatar via 3-step Data Center flow forwarding session cookies and rejects Cloud', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])
    const { fetch, requests } = fakeFetch((url, init) => {
      if (url.pathname === '/rest/api/2/myself') {
        return json({
          name: 'qa-bot',
          displayName: 'QA Bot',
          avatarUrls: { '48x48': 'https://jira.example.com/secure/useravatar?ownerId=qa-bot' },
        })
      }
      if (url.pathname === '/rest/api/2/user/avatar/temporary' && init.method === 'POST') {
        return new Response(
          JSON.stringify({
            cropperWidth: 120,
            cropperOffsetX: 10,
            cropperOffsetY: 5,
            needsCropping: true,
            url: 'https://jira.example.com/secure/temporaryavatar?cropped=true',
          }),
          {
            status: 201,
            headers: {
              'Content-Type': 'application/json',
              'Set-Cookie': 'JSESSIONID=session-abc; Path=/; HttpOnly',
            },
          },
        )
      }
      if (url.pathname === '/rest/api/2/user/avatar' && init.method === 'POST') {
        return json({ id: '10420' }, 201)
      }
      if (url.pathname === '/rest/api/2/user/avatar' && init.method === 'PUT') {
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/secure/useravatar') {
        return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      return json({}, 404)
    })

    const dc = jiraClient({
      url: 'https://jira.example.com',
      auth: { kind: 'bearer', token: 'pat-secret' },
      fetch,
    })

    await dc.setCurrentUserAvatar?.({
      bytes: png,
      filename: 'avatar.png',
      contentType: 'image/png',
    })
    const tempReq = requests[1]!
    expect(tempReq.url.pathname).toBe('/rest/api/2/user/avatar/temporary')
    expect(tempReq.url.searchParams.get('username')).toBe('qa-bot')
    expect(new Headers(tempReq.init.headers).get('x-atlassian-token')).toBe('no-check')
    expect(new Headers(tempReq.init.headers).get('authorization')).toBe('Bearer pat-secret')

    const cropReq = requests[2]!
    expect(cropReq.url.pathname).toBe('/rest/api/2/user/avatar')
    expect(cropReq.init.method).toBe('POST')
    expect(new Headers(cropReq.init.headers).get('cookie')).toBe('JSESSIONID=session-abc')

    const assignReq = requests[3]!
    expect(assignReq.url.pathname).toBe('/rest/api/2/user/avatar')
    expect(assignReq.init.method).toBe('PUT')
    expect(new Headers(assignReq.init.headers).get('cookie')).toBe('JSESSIONID=session-abc')
    expect(assignReq.init.body).toBe(JSON.stringify({ id: '10420' }))

    const fetchedSame = await dc.fetchCurrentUserAvatar?.()
    expect(fetchedSame?.contentType).toBe('image/png')
    expect(new Headers(requests[4]!.init.headers).get('authorization')).toBe('Bearer pat-secret')

    const { fetch: extFetch, requests: extReqs } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/3/myself') {
        return json({
          accountId: 'acc-1',
          displayName: 'Cloud Bot',
          avatarUrls: { '48x48': 'https://cdn.other.example/avatar.png' },
        })
      }
      return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } })
    })
    const cloud = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'cloud-tok' },
      fetch: extFetch,
    })
    let cloudError: unknown
    try {
      await cloud.setCurrentUserAvatar?.({
        bytes: png,
        filename: 'a.png',
        contentType: 'image/png',
      })
    } catch (error) {
      cloudError = error
    }
    expect(cloudError).toBeInstanceOf(JiraApiError)
    expect(cloudError instanceof JiraApiError ? cloudError.status : 0).toBe(409)
    await cloud.fetchCurrentUserAvatar?.()
    expect(new Headers(extReqs[1]!.init.headers).get('authorization')).toBeNull()
  })

  test('routes Atlassian Cloud service account tokens through api.atlassian.com gateway and preserves site URLs', async () => {
    const seen: string[] = []
    const { fetch } = fakeFetch((url) => {
      seen.push(url.href)
      if (url.href === 'https://winfinity.atlassian.net/_edge/tenant_info') {
        return json({ cloudId: 'cloud-123' })
      }
      if (url.href === 'https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/myself') {
        return json({ code: 401, message: 'Unauthorized; scope does not match' }, 401)
      }
      if (
        url.href ===
        'https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/issue/ABH-952?fields=summary,status,issuetype,description'
      ) {
        return json({
          key: 'ABH-952',
          fields: {
            summary: 'Test ticket',
            status: { name: 'Testing', statusCategory: { key: 'indeterminate' } },
            issuetype: { name: 'Task' },
          },
        })
      }
      if (url.href.startsWith('https://api.atlassian.com/ex/jira/cloud-123/rest/agile/1.0/board')) {
        return json({ code: 401, message: 'Unauthorized; scope does not match' }, 401)
      }
      if (
        url.href.startsWith('https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/project/search')
      ) {
        return json({
          values: [
            { id: '10233', key: 'ABH', name: 'Andar Bahar' },
            { id: '10234', key: 'ARC', name: 'Archived Project', archived: true },
          ],
          isLast: true,
        })
      }
      if (
        url.href === 'https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/project/ABH/statuses'
      ) {
        return json([
          {
            name: 'Task',
            statuses: [
              { id: '100', name: 'To Do', statusCategory: { key: 'new' } },
              { id: '200', name: 'Ready for QA', statusCategory: { key: 'indeterminate' } },
              { id: '300', name: 'Done', statusCategory: { key: 'done' } },
            ],
          },
          {
            name: 'Bug',
            statuses: [
              { id: '200', name: 'Ready for QA', statusCategory: { key: 'indeterminate' } },
            ],
          },
        ])
      }
      if (
        url.href.startsWith('https://api.atlassian.com/ex/jira/cloud-123/rest/api/3/search/jql')
      ) {
        return json({
          issues: [
            {
              key: 'ABH-952',
              fields: {
                summary: 'Test ticket',
                updated: '2026-12-22T10:05:00.000Z',
                issuetype: { name: 'Task' },
                status: {
                  id: '200',
                  name: 'Ready for QA',
                  statusCategory: { key: 'indeterminate' },
                },
              },
            },
          ],
          isLast: true,
        })
      }
      return json({}, 404)
    })

    const client = jiraClient({
      url: 'https://winfinity.atlassian.net',
      auth: { kind: 'basic', email: 'bot-svc@serviceaccount.atlassian.com', token: 'ATSTT3-fake' },
      fetch,
    })

    const me = await client.currentUser()
    expect(me).toEqual({
      id: 'bot-svc@serviceaccount.atlassian.com',
      displayName: 'bot-svc',
      email: 'bot-svc@serviceaccount.atlassian.com',
    })

    const issue = await client.issue?.('ABH-952')
    expect(issue?.key).toBe('ABH-952')
    expect(issue?.url).toBe('https://winfinity.atlassian.net/browse/ABH-952')

    const boards = await client.listBoards()
    expect(boards).toEqual([
      {
        id: -10233,
        name: 'Andar Bahar (ABH)',
        type: 'simple',
        projectKey: 'ABH',
        projectName: 'Andar Bahar',
        url: 'https://winfinity.atlassian.net/jira/software/projects/ABH/boards',
      },
    ])

    const cfg = await client.boardConfiguration(-10233, { projectKey: 'ABH' })
    expect(cfg.columns).toEqual([
      { name: 'To Do', statuses: [{ id: '100', name: 'To Do', category: 'todo' }] },
      { name: 'In Progress', statuses: [{ id: '200', name: 'Ready for QA', category: 'doing' }] },
      { name: 'Done', statuses: [{ id: '300', name: 'Done', category: 'done' }] },
    ])
    expect(suggestTestingStatuses(cfg.columns)).toEqual(['200'])

    const boardIssues = await client.listBoardIssues(-10233, {
      projectKey: 'ABH',
      statusIds: ['200'],
      updatedSince: '2026-12-22T09:00:00.000Z',
    })
    expect(boardIssues).toHaveLength(1)
    expect(boardIssues[0]?.key).toBe('ABH-952')
    expect(seen).toContain('https://winfinity.atlassian.net/_edge/tenant_info')
    expect(seen.every((href) => !href.startsWith('https://winfinity.atlassian.net/rest/'))).toBe(
      true,
    )
  })

  test('still throws on unauthenticated Cloud myself 401 without scope mismatch', async () => {
    const { fetch } = fakeFetch((url) => {
      if (url.href === 'https://winfinity.atlassian.net/_edge/tenant_info') {
        return json({ cloudId: 'cloud-123' })
      }
      return json('Client must be authenticated to access this resource.', 401)
    })

    const client = jiraClient({
      url: 'https://winfinity.atlassian.net',
      auth: { kind: 'basic', email: 'bot-svc@serviceaccount.atlassian.com', token: 'ATSTT3-bad' },
      fetch,
    })

    let err: unknown
    try {
      await client.currentUser()
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(JiraApiError)
    expect((err as JiraApiError).status).toBe(401)
  })
})
