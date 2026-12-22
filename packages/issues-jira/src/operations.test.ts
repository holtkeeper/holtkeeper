import { describe, expect, test } from 'bun:test'

import { jiraClient } from './client.ts'

const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

describe('jiraClient rich operations', () => {
  test('searches users and issues, reads rich issue details, updates, transitions and manages attachments', async () => {
    const calls: { method: string; url: URL; headers: Headers; body?: unknown }[] = []
    const fetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      calls.push({
        method: init.method ?? 'GET',
        url,
        headers: new Headers(init.headers),
        body: init.body,
      })
      if (url.pathname === '/rest/api/3/user/search') {
        return json([
          {
            accountId: 'acc-alice',
            displayName: 'Alice Developer',
            emailAddress: 'alice@example.com',
          },
        ])
      }
      if (url.pathname === '/rest/api/3/search/jql') {
        return json({
          issues: [
            {
              key: 'ABC-12',
              fields: {
                summary: 'Fix checkout discount rounding',
                project: { key: 'ABC', name: 'Checkout' },
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                issuetype: { name: 'Bug' },
                priority: { name: 'High' },
                assignee: { accountId: 'acc-alice', displayName: 'Alice Developer' },
                labels: ['checkout', 'billing'],
                updated: '2026-12-22T10:00:00.000Z',
              },
            },
            {
              key: 'SEC-99',
              fields: {
                summary: 'Private issue outside allowed projects',
                project: { key: 'SEC', name: 'Security' },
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
            summary: 'Fix checkout discount rounding',
            description: {
              type: 'doc',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Repro steps.' }] }],
            },
            project: { key: 'ABC', name: 'Checkout' },
            status: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
            issuetype: { name: 'Bug' },
            priority: { name: 'High' },
            assignee: { accountId: 'acc-alice', displayName: 'Alice Developer' },
            labels: ['checkout'],
            components: [{ name: 'cart' }],
            fixVersions: [{ name: '2026.12' }],
            customfield_10016: 5,
            attachment: [
              {
                id: '501',
                filename: 'cart-error.png',
                mimeType: 'image/png',
                size: 4,
              },
            ],
          },
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/transitions' && init.method === 'GET') {
        return json({
          transitions: [
            {
              id: '31',
              name: 'Send to QA',
              to: { name: 'Testing', statusCategory: { key: 'indeterminate' } },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/transitions' && init.method === 'POST') {
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties' && init.method === 'GET') {
        return json({ keys: [{ key: 'qa.env' }] })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties/qa.env' && init.method === 'GET') {
        return json({ key: 'qa.env', value: { cluster: 'staging-2' } })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties/qa.env' && init.method === 'PUT') {
        return new Response(null, { status: 200 })
      }
      if (url.pathname === '/rest/api/3/field' && init.method === 'GET') {
        return json([{ id: 'customfield_10016', name: 'Story Points' }])
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12' && init.method === 'PUT') {
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue' && init.method === 'POST') {
        return json({ id: '999', key: 'ABC-13' }, 201)
      }
      if (url.pathname === '/rest/api/3/attachment/501' && init.method === 'GET') {
        return json({ id: '501', filename: 'cart-error.png', mimeType: 'image/png', size: 4 })
      }
      if (url.pathname === '/rest/api/3/attachment/content/501' && init.method === 'GET') {
        return new Response(null, {
          status: 303,
          headers: { location: 'https://media.example.com/signed/501' },
        })
      }
      if (url.hostname === 'media.example.com' && url.pathname === '/signed/501') {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/attachments' && init.method === 'POST') {
        return json([{ id: '502', filename: 'trace.txt', mimeType: 'text/plain', size: 5 }])
      }
      return json({}, 404)
    }

    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'secret-tok' },
      projects: ['ABC'],
      fetch,
    })

    const users = await client.searchUsers('alice')
    expect(users[0]).toEqual({
      id: 'acc-alice',
      displayName: 'Alice Developer',
      email: 'alice@example.com',
    })

    const found = await client.searchIssues('assignee = currentUser()')
    expect(found.map((i) => i.key)).toEqual(['ABC-12'])

    const rich = await client.richIssue('ABC-12')
    expect(rich?.description).toBe('Repro steps.')
    expect(rich?.customFields).toEqual({ 'Story Points': 5 })
    expect(rich?.properties).toEqual({ 'qa.env': { cluster: 'staging-2' } })
    expect(rich?.availableTransitions[0]?.toStatus).toBe('Testing')
    expect(rich?.attachments[0]?.filename).toBe('cart-error.png')

    await client.updateIssue('ABC-12', {
      summary: 'Fix checkout discount rounding at 0.005',
      fields: { 'Story Points': 8 },
      properties: { 'qa.env': { cluster: 'staging-3' } },
    })
    const putCall = calls.find(
      (c) => c.url.pathname === '/rest/api/3/issue/ABC-12' && c.method === 'PUT',
    )
    const putBody: { fields: Record<string, unknown> } = JSON.parse(
      typeof putCall?.body === 'string' ? putCall.body : '{}',
    )
    expect(putBody.fields['customfield_10016']).toBe(8)

    const moved = await client.transitionIssue('ABC-12', 'Testing')
    expect(moved).toEqual({ transitionId: '31', toStatus: 'Testing' })

    const created = await client.createIssue({
      projectKey: 'ABC',
      type: 'Task',
      summary: 'Add rounding regression tests',
      description: 'Cover 3-decimal boundary cases.',
      assigneeId: 'acc-alice',
    })
    expect(created).toEqual({
      key: 'ABC-13',
      id: '999',
      url: 'https://widgets.atlassian.net/browse/ABC-13',
    })

    const dl = await client.downloadAttachment('501')
    expect(dl.filename).toBe('cart-error.png')
    expect([...dl.bytes]).toEqual([137, 80, 78, 71])
    const cdnCall = calls.find((c) => c.url.hostname === 'media.example.com')
    expect(cdnCall?.headers.get('authorization')).toBeNull()

    const uploaded = await client.uploadAttachment('ABC-12', {
      filename: 'trace.txt',
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode('hello'),
    })
    expect(uploaded.id).toBe('502')
  })
})
