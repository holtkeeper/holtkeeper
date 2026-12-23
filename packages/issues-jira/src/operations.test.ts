import { describe, expect, test } from 'bun:test'

import { jiraClient } from './client.ts'

const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

const noisyJiraFetch = async (input: string) => {
  const url = new URL(input)
  if (url.pathname === '/rest/api/3/issue/BCT-5397') {
    return json({
      key: 'BCT-5397',
      names: {
        customfield_1: 'DEV Estimate (working hours)',
        customfield_2: 'Rank',
        customfield_3: 'Development',
        customfield_4: '[CHART] Date of First Response',
        customfield_5: 'Days since last comment',
        customfield_6: 'Description | Bug for other teams',
        customfield_7: 'Epic Link',
      },
      fields: {
        summary: 'Betting grid localisation',
        project: { key: 'BCT', name: 'Baccarat' },
        status: { id: '1', name: 'Backlog', statusCategory: { key: 'new' } },
        customfield_1: 48,
        customfield_2: '0|i1vv19:y',
        customfield_3: '{}',
        customfield_4: '2026-12-09T12:02:30.782+0000',
        customfield_5: 1123200,
        customfield_6:
          'Bug Description: Steps to reproduce: Expected Result: Actual Result: Attachments (logs, screenshots, video): Additional information (sessionId, tableId, deviceType, etc.):',
        customfield_7: 'BCT-5375',
      },
    })
  }
  if (url.pathname === '/rest/api/3/issue/BCT-5397/transitions') return json({ transitions: [] })
  if (url.pathname === '/rest/api/3/issue/BCT-5397/properties') {
    return json({
      keys: [
        { key: 'ari:cloud:ecosystem::extension/fa75/static/tempo-issue-panel' },
        { key: 'qa.blob' },
        { key: 'qa.env' },
      ],
    })
  }
  if (url.pathname.endsWith('/properties/qa.blob')) {
    return json({ value: '[{"id":"1","collapsed":false}]' })
  }
  if (url.pathname.endsWith('/properties/qa.env')) {
    return json({ value: 'staging' })
  }
  if (url.pathname === '/rest/api/3/issue/BCT-5397/comment') {
    return json({
      comments: [
        {
          id: 'c1',
          author: {
            accountId: 'u1',
            displayName: 'Elina',
            avatarUrls: { '48x48': 'https://avatar.example.com/elina.png' },
          },
          created: '2026-12-09T12:00:00.000Z',
          body: 'Looks good',
        },
      ],
    })
  }
  if (url.pathname === '/rest/api/3/issue/BCT-5397/remotelink') {
    return json([
      {
        id: 1001,
        relationship: 'Wiki Page',
        application: { type: 'com.atlassian.confluence' },
        object: {
          url: 'https://winfinity.atlassian.net/wiki/spaces/PD/pages/3447488522/Game+Lobby',
          title: 'Game Lobby UI Localization',
          summary: 'BRD specification',
        },
      },
    ])
  }
  return json({}, 404)
}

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

  test('filters noisy Jira custom fields/properties and reads remote links and comment avatars', async () => {
    const client = jiraClient({
      url: 'https://winfinity.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok' },
      fetch: noisyJiraFetch,
    })

    const issue = await client.richIssue('BCT-5397')
    expect(issue?.customFields).toEqual({
      'DEV Estimate (working hours)': 48,
      'Epic Link': 'BCT-5375',
    })
    expect(issue?.properties).toEqual({ 'qa.env': 'staging' })

    const comments = await client.issueComments('BCT-5397')
    expect(comments[0]?.authorAvatarUrl).toBe('https://avatar.example.com/elina.png')

    const links = await client.issueRemoteLinks('BCT-5397')
    expect(links).toEqual([
      {
        id: '1001',
        relationship: 'Wiki Page',
        applicationType: 'com.atlassian.confluence',
        url: 'https://winfinity.atlassian.net/wiki/spaces/PD/pages/3447488522/Game+Lobby',
        title: 'Game Lobby UI Localization',
        summary: 'BRD specification',
      },
    ])
  })

  test('supports assignable user search, schema-typed custom fields with coercion, and issue link direction', async () => {
    const linkPayloads: Record<string, unknown>[] = []
    const deletedLinks: string[] = []
    let updatedFields: Record<string, unknown> | undefined

    const fetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      if (url.pathname === '/rest/api/3/user/assignable/search') {
        const q = url.searchParams.get('query') ?? ''
        if (q === 'fallback') return json([], 200)
        return json([
          {
            accountId: 'acc-jonas',
            displayName: 'Jonas Otter',
            emailAddress: 'jonas@example.com',
            avatarUrls: { '48x48': 'https://avatar.example.com/jonas.png' },
          },
        ])
      }
      if (url.pathname === '/rest/api/3/user/search') {
        return json([{ accountId: 'acc-fb', displayName: 'Fallback User' }])
      }
      if (url.pathname === '/rest/api/3/field') {
        return json([
          { id: 'customfield_env', name: 'Environment Tier', schema: { type: 'option' } },
          { id: 'customfield_pts', name: 'Story Points', schema: { type: 'number' } },
        ])
      }
      if (url.pathname === '/rest/api/3/issue/BCT-5397' && init.method === 'GET') {
        if (url.searchParams.get('fields') === 'issuelinks') {
          return json({
            fields: {
              issuelinks: [
                {
                  id: '7701',
                  type: { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' },
                  outwardIssue: { key: 'BCT-5400' },
                },
              ],
            },
          })
        }
        return json({
          key: 'BCT-5397',
          names: {
            customfield_env: 'Environment Tier',
            customfield_pts: 'Story Points',
            customfield_qa: 'QA Owner',
            customfield_epic: 'Epic Link',
          },
          schema: {
            customfield_env: { type: 'option' },
            customfield_pts: { type: 'number' },
            customfield_qa: { type: 'user' },
            customfield_epic: { type: 'string', custom: 'com.pyxis.greenhopper.jira:gh-epic-link' },
          },
          editmeta: {
            fields: {
              priority: {
                allowedValues: [
                  { id: '1', name: 'High' },
                  { id: '2', name: 'Medium' },
                ],
              },
              customfield_env: {
                name: 'Environment Tier',
                schema: { type: 'option' },
                allowedValues: [
                  { id: '10', value: 'Staging' },
                  { id: '11', value: 'Prod' },
                ],
              },
              customfield_pts: { name: 'Story Points', schema: { type: 'number' } },
            },
          },
          fields: {
            summary: 'Betting grid',
            project: { key: 'BCT', name: 'Baccarat' },
            status: { id: '1', name: 'Backlog', statusCategory: { key: 'new' } },
            customfield_env: { value: 'Staging' },
            customfield_pts: 8,
            customfield_qa: {
              accountId: 'acc-dana',
              displayName: 'Dana QA',
              avatarUrls: { '48x48': 'https://avatar.example.com/dana.png' },
            },
            customfield_epic: 'BCT-5375',
            issuelinks: [
              {
                id: '7701',
                type: { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' },
                outwardIssue: {
                  key: 'BCT-5400',
                  fields: {
                    summary: 'Mobile layout',
                    status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                    issuetype: { name: 'Story' },
                    priority: { name: 'High' },
                  },
                },
              },
            ],
          },
        })
      }
      if (url.pathname === '/rest/api/3/issue/BCT-5397' && init.method === 'PUT') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}'
        updatedFields = (JSON.parse(rawBody) as { fields: Record<string, unknown> }).fields
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue/BCT-5397/transitions')
        return json({ transitions: [] })
      if (url.pathname === '/rest/api/3/issue/BCT-5397/properties') return json({ keys: [] })
      if (url.pathname === '/rest/api/3/issueLinkType') {
        return json({
          issueLinkTypes: [
            { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
            { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issueLink' && init.method === 'POST') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}'
        linkPayloads.push(JSON.parse(rawBody) as Record<string, unknown>)
        return new Response(null, { status: 201 })
      }
      if (url.pathname === '/rest/api/3/issueLink/7701' && init.method === 'DELETE') {
        deletedLinks.push('7701')
        return new Response(null, { status: 204 })
      }
      return json({}, 404)
    }

    const client = jiraClient({
      url: 'https://winfinity.atlassian.net',
      auth: { kind: 'basic', email: 'jonas@example.com', token: 'tok' },
      fetch,
    })

    const assignable = await client.searchAssignableUsers({ issueKey: 'BCT-5397', query: 'jonas' })
    expect(assignable[0]?.avatarUrl).toBe('https://avatar.example.com/jonas.png')
    const fb = await client.searchAssignableUsers({ issueKey: 'BCT-5397', query: 'fallback' })
    expect(fb[0]?.displayName).toBe('Fallback User')

    const rich = await client.richIssue('BCT-5397')
    expect(rich?.editablePriorities?.map((p) => p.value)).toEqual(['High', 'Medium'])
    expect(rich?.links[0]).toMatchObject({
      id: '7701',
      type: 'blocks',
      key: 'BCT-5400',
      category: 'doing',
      issueType: 'Story',
    })
    const envDef = rich?.customFieldDefs?.find((f) => f.id === 'customfield_env')
    expect(envDef).toMatchObject({
      kind: 'option',
      value: 'Staging',
      editable: true,
      options: [
        { id: '10', value: 'Staging' },
        { id: '11', value: 'Prod' },
      ],
    })
    const qaDef = rich?.customFieldDefs?.find((f) => f.id === 'customfield_qa')
    expect(qaDef?.kind).toBe('user')
    expect(qaDef?.value).toMatchObject({
      displayName: 'Dana QA',
      avatarUrl: 'https://avatar.example.com/dana.png',
    })
    expect(rich?.customFieldDefs?.find((f) => f.id === 'customfield_epic')?.kind).toBe('issue')

    await client.updateIssue('BCT-5397', {
      fields: { 'Environment Tier': 'Prod', 'Story Points': '13' },
    })
    expect(updatedFields).toEqual({
      customfield_env: { value: 'Prod' },
      customfield_pts: 13,
    })

    const types = await client.listIssueLinkTypes()
    expect(types.map((t) => t.name)).toEqual(['Blocks', 'Relates'])

    await client.linkIssues({
      key: 'BCT-5397',
      targetKey: 'BCT-5400',
      relationship: 'blocks',
    })
    await client.linkIssues({
      key: 'BCT-5397',
      targetKey: 'BCT-5400',
      relationship: 'is blocked by',
    })
    expect(linkPayloads).toEqual([
      {
        type: { name: 'Blocks' },
        inwardIssue: { key: 'BCT-5397' },
        outwardIssue: { key: 'BCT-5400' },
      },
      {
        type: { name: 'Blocks' },
        inwardIssue: { key: 'BCT-5400' },
        outwardIssue: { key: 'BCT-5397' },
      },
    ])

    const removed = await client.unlinkIssues('BCT-5397', { linkId: '7701' })
    expect(removed).toBe(1)
    expect(deletedLinks).toEqual(['7701'])
  })

  test('retries transient 502 responses on idempotent GET and search requests', async () => {
    let issueAttempts = 0
    let searchAttempts = 0
    const flakyFetch = async (input: string, init: RequestInit): Promise<Response> => {
      const url = new URL(input)
      if (url.pathname === '/rest/api/3/issue/DGT-1072') {
        issueAttempts += 1
        if (issueAttempts === 1) return new Response('Bad Gateway', { status: 502 })
        return json({
          key: 'DGT-1072',
          fields: {
            summary: 'First letter above spot',
            project: { key: 'DGT', name: 'Dragon Tiger' },
            status: { id: '1', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          },
        })
      }
      if (url.pathname === '/rest/api/3/search/jql' && init.method === 'GET') {
        searchAttempts += 1
        if (searchAttempts === 1) return new Response('Bad Gateway', { status: 502 })
        return json({
          issues: [
            {
              key: 'DGT-1072',
              fields: {
                summary: 'First letter above spot',
                project: { key: 'DGT' },
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
              },
            },
          ],
        })
      }
      if (url.pathname.endsWith('/transitions')) return json({ transitions: [] })
      if (url.pathname.endsWith('/properties')) return json({ keys: [] })
      return json({}, 404)
    }

    const client = jiraClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'dev@example.com', token: 'tok' },
      fetch: flakyFetch,
    })

    const issue = await client.richIssue('DGT-1072')
    expect(issue?.key).toBe('DGT-1072')
    expect(issueAttempts).toBe(2)

    const found = await client.searchIssues('project = "DGT"', { limit: 5 })
    expect(found).toHaveLength(1)
    expect(searchAttempts).toBe(2)
  })

  test('reads createmeta, lists projects, and creates issues with reporter retry fallback', async () => {
    const createPayloads: Record<string, unknown>[] = []
    const fetchFn = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      if (url.pathname === '/rest/api/3/project/search') {
        return json({ values: [{ key: 'DGT', name: 'Dragon Tiger' }] })
      }
      if (url.pathname === '/rest/api/3/issue/createmeta/DGT/issuetypes') {
        return json({ issueTypes: [{ id: '10004', name: 'Bug', subtask: false }] })
      }
      if (url.pathname === '/rest/api/3/issue/createmeta/DGT/issuetypes/10004') {
        return json({
          fields: [
            { fieldId: 'summary', name: 'Summary', required: true, schema: { type: 'string' } },
            {
              fieldId: 'customfield_10100',
              name: 'Game',
              required: true,
              schema: { type: 'option' },
              allowedValues: [{ id: '1', value: 'Dragon Tiger' }],
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue' && init.method === 'POST') {
        const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
          fields: Record<string, unknown>
        }
        createPayloads.push(body.fields)
        if ('reporter' in body.fields) {
          return json({ errors: { reporter: "Field 'reporter' cannot be set." } }, 400)
        }
        return json({ id: '9001', key: 'DGT-901' }, 201)
      }
      return json({}, 404)
    }

    const client = jiraClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: fetchFn,
    })

    expect(await client.listAccessibleProjects()).toEqual([{ key: 'DGT', name: 'Dragon Tiger' }])
    const meta = await client.getCreateMeta('DGT', 'Bug')
    expect(meta.issueTypes[0]?.fields.find((f) => f.id === 'customfield_10100')).toMatchObject({
      name: 'Game',
      required: true,
      kind: 'option',
    })

    const created = await client.createIssue({
      projectKey: 'DGT',
      type: 'Bug',
      summary: 'Button clipped',
      reporterId: 'acc-qa',
      components: ['UI'],
    })
    expect(created.key).toBe('DGT-901')
    expect(createPayloads).toHaveLength(2)
    expect(createPayloads[0]?.reporter).toEqual({ accountId: 'acc-qa' })
    expect(createPayloads[0]?.components).toEqual([{ name: 'UI' }])
    expect(createPayloads[1]?.reporter).toBeUndefined()
  })

  test('paginates searchIssuesPage and reads countIssues on cloud and datacenter', async () => {
    const cloudClient = jiraClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/search/approximate-count' && init?.method === 'POST') {
          return json({ count: 42 })
        }
        if (url.pathname === '/rest/api/3/search/jql') {
          const token = url.searchParams.get('nextPageToken')
          if (!token) {
            return json({
              issues: [
                { key: 'DGT-2', fields: { summary: 'Two', updated: '2026-12-22T10:00:00Z' } },
              ],
              nextPageToken: 'tok-2',
              isLast: false,
            })
          }
          return json({
            issues: [{ key: 'DGT-1', fields: { summary: 'One', updated: '2026-12-21T10:00:00Z' } }],
            isLast: true,
          })
        }
        return json({}, 404)
      },
    })

    expect(await cloudClient.countIssues()).toBe(42)
    const p1 = await cloudClient.searchIssuesPage('ORDER BY updated DESC', { limit: 1 })
    expect(p1.issues.map((i) => i.key)).toEqual(['DGT-2'])
    expect(p1.isLast).toBe(false)
    expect(p1.nextPageToken).toBe('tok-2')
    const p2 = await cloudClient.searchIssuesPage('ORDER BY updated DESC', {
      limit: 1,
      nextPageToken: p1.nextPageToken,
    })
    expect(p2.issues.map((i) => i.key)).toEqual(['DGT-1'])
    expect(p2.isLast).toBe(true)

    const dcClient = jiraClient({
      url: 'https://jira.example.com',
      flavor: 'datacenter',
      auth: { kind: 'bearer', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/2/search') {
          const maxResults = Number(url.searchParams.get('maxResults'))
          const startAt = Number(url.searchParams.get('startAt') ?? '0')
          if (maxResults === 1 && url.searchParams.get('fields') === 'key') {
            return json({
              startAt: 0,
              maxResults: 1,
              total: 2,
              issues: [{ key: 'DC-2', fields: {} }],
            })
          }
          if (startAt === 0) {
            return json({
              startAt: 0,
              maxResults: 1,
              total: 2,
              issues: [{ key: 'DC-2', fields: { summary: 'Two' } }],
            })
          }
          return json({
            startAt: 1,
            maxResults: 1,
            total: 2,
            issues: [{ key: 'DC-1', fields: { summary: 'One' } }],
          })
        }
        return json({}, 404)
      },
    })

    expect(await dcClient.countIssues()).toBe(2)
    const d1 = await dcClient.searchIssuesPage('ORDER BY updated DESC', { limit: 1 })
    expect(d1.issues.map((i) => i.key)).toEqual(['DC-2'])
    expect(d1.nextStartAt).toBe(1)
    expect(d1.isLast).toBe(false)
    const d2 = await dcClient.searchIssuesPage('ORDER BY updated DESC', {
      limit: 1,
      startAt: d1.nextStartAt,
    })
    expect(d2.issues.map((i) => i.key)).toEqual(['DC-1'])
    expect(d2.isLast).toBe(true)
  })

  test('bounds unbounded cloud JQL with accessible projects, retries on 400 unbounded error, and switches to POST for long JQL', async () => {
    const seen: { method: string; path: string; jql: string }[] = []
    const client = jiraClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname === '/rest/api/3/project/search') {
          return json({
            values: [
              { key: 'DGT', name: 'Dragon Tiger' },
              { key: 'BCT', name: 'Baccarat' },
            ],
            isLast: true,
          })
        }
        if (url.pathname === '/rest/api/3/search/approximate-count' && method === 'POST') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            jql?: string
          }
          seen.push({ method, path: url.pathname, jql: body.jql ?? '' })
          if (!body.jql?.includes('project in')) {
            return json({ errorMessages: ['Unbounded JQL queries are not allowed here.'] }, 400)
          }
          return json({ count: 7 })
        }
        if (url.pathname === '/rest/api/3/search/jql') {
          const jql =
            method === 'POST'
              ? ((JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { jql?: string })
                  .jql ?? '')
              : (url.searchParams.get('jql') ?? '')
          seen.push({ method, path: url.pathname, jql })
          if (!jql.includes('project in')) {
            return json({ errorMessages: ['Unbounded JQL queries are not allowed here.'] }, 400)
          }
          return json({
            issues: [{ key: 'DGT-1', fields: { summary: 'Bounded hit' } }],
            isLast: true,
          })
        }
        return json({}, 404)
      },
    })

    expect(await client.countIssues()).toBe(7)
    const bare = await client.searchIssuesPage('ORDER BY updated DESC', { limit: 10 })
    expect(bare.issues.map((i) => i.key)).toEqual(['DGT-1'])
    const reactive = await client.searchIssuesPage('statusCategory != Done ORDER BY updated DESC')
    expect(reactive.issues.map((i) => i.key)).toEqual(['DGT-1'])
    expect(
      seen.some((c) => c.jql.includes('project in ("DGT", "BCT") AND (statusCategory != Done)')),
    ).toBe(true)

    const longJql = `project in ("DGT", "BCT") AND (${Array.from({ length: 120 }, (_, i) => `labels = "lbl${i}"`).join(' OR ')})`
    await client.searchIssuesPage(longJql, { limit: 5 })
    expect(seen.at(-1)?.method).toBe('POST')

    const noProjClient = jiraClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        if (url.pathname === '/rest/api/3/project/search') return json({}, 403)
        if (url.pathname === '/rest/api/3/project') return json({}, 403)
        if (url.pathname === '/rest/api/3/search/jql') {
          expect(url.searchParams.get('jql')).toBe('updated >= -3650d ORDER BY updated DESC')
          return json({ issues: [], isLast: true })
        }
        return json({}, 404)
      },
    })
    expect((await noProjClient.searchIssuesPage('ORDER BY updated DESC')).issues).toEqual([])
  })

  test('searchIssuesForIndex extracts full issue fields, custom fields, and comments in one search request', async () => {
    const requested: string[] = []
    const client = jiraClient({
      url: 'https://example.atlassian.net',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input) => {
        const url = new URL(input)
        requested.push(url.pathname)
        if (url.pathname === '/rest/api/3/field') {
          return json([
            { id: 'customfield_10042', name: 'Story Points', schema: { type: 'number' } },
          ])
        }
        if (url.pathname === '/rest/api/3/search/jql') {
          expect(url.searchParams.get('fields')).toBe('*navigable,comment')
          return json({
            issues: [
              {
                key: 'BCT-42',
                fields: {
                  summary: 'Bulk search issue',
                  description: {
                    type: 'doc',
                    version: 1,
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: 'Full body text' }],
                      },
                    ],
                  },
                  project: { key: 'BCT', name: 'Baccarat' },
                  issuetype: { name: 'Task' },
                  status: { name: 'Done', statusCategory: { key: 'done' } },
                  customfield_10042: 5,
                  comment: {
                    comments: [
                      {
                        author: { displayName: 'Alice' },
                        body: {
                          type: 'doc',
                          version: 1,
                          content: [
                            {
                              type: 'paragraph',
                              content: [{ type: 'text', text: 'Verified in staging' }],
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            ],
            isLast: true,
          })
        }
        return json({}, 404)
      },
    })

    const page = await client.searchIssuesForIndex('project = "BCT" ORDER BY updated DESC', {
      limit: 100,
    })
    expect(requested.toSorted()).toEqual(['/rest/api/3/field', '/rest/api/3/search/jql'])
    expect(page.isLast).toBe(true)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.issue.key).toBe('BCT-42')
    expect(page.items[0]?.issue.description).toBe('Full body text')
    expect(page.items[0]?.issue.customFields).toEqual({ 'Story Points': 5 })
    expect(page.items[0]?.comments).toEqual([{ authorName: 'Alice', body: 'Verified in staging' }])
  })

  test('resolves quoted, partial, snake_case and duplicate custom fields with editmeta and Cloud ADF fallbacks', async () => {
    const putPayloads: Record<string, unknown>[] = []
    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname === '/rest/api/3/field') {
          return json([
            { id: 'broken_null_entry', name: null, schema: null },
            {
              id: 'customfield_90001',
              name: 'Widget Effort (hours)',
              schema: { type: 'number', items: null },
            },
            {
              id: 'customfield_10500',
              name: 'Widget Effort (hours)',
              schema: { type: 'number', items: null },
            },
            {
              id: 'customfield_10501',
              name: 'Widget Notes',
              schema: {
                type: 'string',
                custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea',
              },
            },
          ])
        }
        if (url.pathname === '/rest/api/3/issue/WDG-10' && method === 'GET') {
          return json({
            key: 'WDG-10',
            names: {
              customfield_10500: 'Widget Effort (hours)',
              customfield_10501: 'Widget Notes',
            },
            schema: {
              customfield_10500: { type: 'number' },
              customfield_10501: {
                type: 'string',
                custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea',
              },
            },
            editmeta: {
              fields: {
                customfield_10500: {
                  name: 'Widget Effort (hours)',
                  schema: { type: 'number' },
                },
                customfield_10501: {
                  name: 'Widget Notes',
                  schema: {
                    type: 'string',
                    custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea',
                  },
                },
              },
            },
            fields: {
              summary: 'Calibrate widget spring',
              project: { key: 'WDG', name: 'Widgets' },
              status: { id: '2', name: 'Active', statusCategory: { key: 'indeterminate' } },
            },
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-10' && method === 'PUT') {
          const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            fields: Record<string, unknown>
          }
          putPayloads.push(parsed.fields)
          if (typeof parsed.fields['customfield_10501'] === 'string') {
            return json(
              {
                errors: {
                  customfield_10501:
                    'Operation value must be an Atlassian Document (see the Atlassian Document Format)',
                },
              },
              400,
            )
          }
          return new Response(null, { status: 204 })
        }
        return json({}, 404)
      },
    })

    await client.updateIssue('WDG-10', {
      fields: {
        "'Widget Effort (hours)'": '4h',
        widget_notes: 'Spring calibrated',
      },
    })
    expect(putPayloads).toHaveLength(2)
    expect(putPayloads[0]?.['customfield_10500']).toBe(4)
    expect(putPayloads[1]?.['customfield_10500']).toBe(4)
    expect(putPayloads[1]?.['customfield_10501']).toMatchObject({
      type: 'doc',
      version: 1,
    })

    let scopedPutFields: Record<string, unknown> | undefined
    const scopedClient = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname === '/rest/api/3/field') {
          return json({ message: 'Unauthorized; scope does not match API' }, 403)
        }
        if (url.pathname === '/rest/api/3/issue/WDG-10' && method === 'GET') {
          return json({
            key: 'WDG-10',
            names: { customfield_10500: 'Widget Effort (hours)' },
            schema: { customfield_10500: { type: 'number' } },
            editmeta: {
              fields: {
                customfield_10500: { name: 'Widget Effort (hours)', schema: { type: 'number' } },
              },
            },
            fields: {
              summary: 'Calibrate widget spring',
              project: { key: 'WDG' },
            },
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-10' && method === 'PUT') {
          const parsed = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            fields: Record<string, unknown>
          }
          scopedPutFields = parsed.fields
          return new Response(null, { status: 204 })
        }
        return json({}, 404)
      },
    })

    await scopedClient.updateIssue('WDG-10', {
      fields: { 'Widget Effort': '90m' },
    })
    expect(scopedPutFields).toEqual({ customfield_10500: 1.5 })
  })

  test('routes transition screen fields, normalizes status dashes, and handles idempotent transitions', async () => {
    const transitionBodies: Record<string, unknown>[] = []
    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname === '/rest/api/3/field') return json({}, 403)
        if (url.pathname === '/rest/api/3/issue/WDG-11/transitions' && method === 'GET') {
          return json({
            transitions: [
              {
                id: '51',
                name: 'Submit for Verification',
                to: {
                  name: 'Stage - Ready for Verification',
                  statusCategory: { key: 'indeterminate' },
                },
                fields: {
                  customfield_10500: {
                    fieldId: 'customfield_10500',
                    name: 'Widget Effort (hours)',
                    required: true,
                    schema: { type: 'number' },
                  },
                  resolution: {
                    fieldId: 'resolution',
                    name: 'Resolution',
                    required: false,
                    schema: { type: 'resolution', system: 'resolution' },
                    allowedValues: [{ id: '1', name: 'Verified' }],
                  },
                },
              },
            ],
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-11' && method === 'GET') {
          return json({
            key: 'WDG-11',
            names: {
              customfield_10500: 'Widget Effort (hours)',
              customfield_10502: 'Post Stage Tag',
            },
            schema: {
              customfield_10500: { type: 'number' },
              customfield_10502: { type: 'string' },
            },
            fields: {
              summary: 'Widget check',
              status: { name: 'In Review' },
            },
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-11/transitions' && method === 'POST') {
          transitionBodies.push(
            JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
              string,
              unknown
            >,
          )
          return new Response(null, { status: 204 })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-12/transitions' && method === 'GET') {
          return json({
            transitions: [{ id: '61', name: 'Close', to: { name: 'Closed' } }],
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-12' && method === 'GET') {
          return json({
            key: 'WDG-12',
            fields: {
              status: { name: 'Stage - Ready for Verification' },
            },
          })
        }
        return json({}, 404)
      },
    })

    const moved = await client.transitionIssue('WDG-11', 'Stage – Ready for Verification', {
      fields: {
        "'Widget Effort (hours)'": 4,
        Resolution: 'verified',
        'Post Stage Tag': 'green',
      },
      deferScreenRejectedFields: true,
    })
    expect(moved).toEqual({
      transitionId: '51',
      toStatus: 'Stage - Ready for Verification',
      deferredFields: { 'Post Stage Tag': 'green' },
    })
    expect(transitionBodies[0]).toEqual({
      transition: { id: '51' },
      fields: {
        customfield_10500: 4,
        resolution: { name: 'Verified' },
      },
    })

    const idempotent = await client.transitionIssue('WDG-12', 'Stage – Ready for Verification')
    expect(idempotent).toEqual({
      transitionId: '',
      toStatus: 'Stage - Ready for Verification',
      alreadyInStatus: true,
    })
  })
})
