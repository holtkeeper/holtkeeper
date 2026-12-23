import { describe, expect, test } from 'bun:test'

import { ToolError } from '@holtkeeper/agent-tools'
import { jiraClient } from '@holtkeeper/issues-jira'

import { JIRA_WRITE_TOOL, jiraToolset } from './jira.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe('jiraToolset screen-routing and field resolution fallbacks', () => {
  test('routes transition-only and post-transition fields when pre-transition edit screen rejects them', async () => {
    let currentStatus = 'In Review'
    const putPayloads: Record<string, unknown>[] = []
    const transitionPayloads: Record<string, unknown>[] = []

    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname === '/rest/api/3/field') {
          return json({ message: 'Unauthorized; scope does not match API' }, 403)
        }
        if (url.pathname === '/rest/api/3/user/search') {
          return json([
            {
              accountId: 'acc-bob',
              displayName: 'Bob Builder',
              emailAddress: 'bob@example.com',
            },
          ])
        }
        if (url.pathname === '/rest/api/3/issue/WDG-42' && method === 'GET') {
          const onPostStage = currentStatus === 'Stage - Ready for Verification'
          return json({
            key: 'WDG-42',
            names: {
              customfield_10500: 'Widget Effort (hours)',
              customfield_10502: 'Verification Batch',
            },
            schema: {
              customfield_10500: { type: 'number' },
              customfield_10502: { type: 'string' },
            },
            editmeta: {
              fields: onPostStage
                ? {
                    customfield_10502: {
                      name: 'Verification Batch',
                      schema: { type: 'string' },
                    },
                  }
                : {},
            },
            fields: {
              summary: 'Assemble widget housing',
              project: { key: 'WDG', name: 'Widgets' },
              status: { name: currentStatus, statusCategory: { key: 'indeterminate' } },
              customfield_10500: onPostStage ? 4 : null,
            },
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-42' && method === 'PUT') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            fields: Record<string, unknown>
          }
          putPayloads.push(body.fields)
          const errors: Record<string, string> = {}
          if ('customfield_10500' in body.fields) {
            errors['customfield_10500'] =
              "Field 'customfield_10500' cannot be set. It is not on the appropriate screen, or unknown."
          }
          if (
            currentStatus !== 'Stage - Ready for Verification' &&
            'customfield_10502' in body.fields
          ) {
            errors['customfield_10502'] =
              "Field 'customfield_10502' cannot be set. It is not on the appropriate screen, or unknown."
          }
          if (Object.keys(errors).length > 0) return json({ errors }, 400)
          return new Response(null, { status: 204 })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-42/transitions' && method === 'GET') {
          if (currentStatus === 'Stage - Ready for Verification') {
            return json({ transitions: [] })
          }
          return json({
            transitions: [
              {
                id: '51',
                name: 'Ready for Verification',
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
                },
              },
            ],
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-42/transitions' && method === 'POST') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
            string,
            unknown
          >
          transitionPayloads.push(body)
          currentStatus = 'Stage - Ready for Verification'
          return new Response(null, { status: 204 })
        }
        if (url.pathname.endsWith('/properties')) return json({ keys: [] })
        if (url.pathname.endsWith('/comment')) return json({ comments: [] })
        if (url.pathname.endsWith('/remotelink')) return json([])
        if (url.pathname === '/rest/api/3/issueLinkType') return json({ issueLinkTypes: [] })
        return json({}, 404)
      },
    })

    const toolset = jiraToolset({
      resolveCaller: async () => ({
        mode: 'personal',
        siteUrl: 'https://widgets.atlassian.net',
        flavor: 'cloud',
        tokenHelpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
        client,
        me: { id: 'acc-alice', displayName: 'Alice Maker' },
      }),
    })
    const writeTool = toolset.tools.find((t) => t.name === JIRA_WRITE_TOOL)!
    const readTool = toolset.tools.find((t) => t.name === 'jira_read')!

    const preview = await readTool.runMcp!(
      { key: 'WDG-42' },
      { dir: '.', signal: new AbortController().signal },
    )
    expect(preview.text).toContain(
      'Available transitions: Stage - Ready for Verification (requires: Widget Effort (hours) [customfield_10500])',
    )

    const res = await writeTool.runMcp!(
      {
        action: 'transition',
        key: 'WDG-42',
        status: 'Stage – Ready for Verification',
        assignee: 'Bob Builder',
        fields: {
          "'Widget Effort (hours)'": 4,
          'Verification Batch': 'batch-7',
        },
      },
      { dir: '.', signal: new AbortController().signal },
    )

    expect(res.text).toContain('Fields: Widget Effort (hours) [customfield_10500]: 4')
    expect(res.text).toContain('Empty editable fields: Verification Batch [customfield_10502]')
    expect(res.text).toContain(
      'Updated WDG-42 (assignee: Bob Builder) · Moved to Stage - Ready for Verification',
    )
    expect(putPayloads).toEqual([
      {
        assignee: { accountId: 'acc-bob' },
        customfield_10500: 4,
        customfield_10502: 'batch-7',
      },
      {
        assignee: { accountId: 'acc-bob' },
      },
      {
        customfield_10502: 'batch-7',
      },
    ])
    expect(transitionPayloads).toEqual([
      {
        transition: { id: '51' },
        fields: { customfield_10500: 4 },
      },
    ])
  })

  test('handles already-in-status transition with field update and rejects truly unknown fields before transitioning', async () => {
    let transitioned = false
    const updatedFields: Record<string, unknown>[] = []

    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const url = new URL(input)
        const method = init?.method ?? 'GET'
        if (url.pathname === '/rest/api/3/field') return json({}, 403)
        if (url.pathname === '/rest/api/3/issue/WDG-50' && method === 'GET') {
          return json({
            key: 'WDG-50',
            names: { customfield_10500: 'Widget Effort (hours)' },
            schema: { customfield_10500: { type: 'number' } },
            editmeta: {
              fields: {
                customfield_10500: { name: 'Widget Effort (hours)', schema: { type: 'number' } },
              },
            },
            fields: {
              summary: 'Already staged widget',
              project: { key: 'WDG' },
              status: { name: 'Stage - Ready for Verification' },
              customfield_10500: 1,
            },
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-50' && method === 'PUT') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            fields: Record<string, unknown>
          }
          if ('Nonexistent Bogus Field' in body.fields) {
            return json(
              {
                errors: {
                  'Nonexistent Bogus Field':
                    "Field 'Nonexistent Bogus Field' cannot be set. It is not on the appropriate screen, or unknown.",
                },
              },
              400,
            )
          }
          updatedFields.push(body.fields)
          return new Response(null, { status: 204 })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-50/transitions' && method === 'GET') {
          return json({
            transitions: [{ id: '81', name: 'Ship', to: { name: 'Shipped' } }],
          })
        }
        if (url.pathname === '/rest/api/3/issue/WDG-50/transitions' && method === 'POST') {
          transitioned = true
          return new Response(null, { status: 204 })
        }
        if (url.pathname.endsWith('/properties')) return json({ keys: [] })
        if (url.pathname.endsWith('/comment')) return json({ comments: [] })
        if (url.pathname.endsWith('/remotelink')) return json([])
        if (url.pathname === '/rest/api/3/issueLinkType') return json({ issueLinkTypes: [] })
        return json({}, 404)
      },
    })

    const toolset = jiraToolset({
      resolveCaller: async () => ({
        mode: 'personal',
        siteUrl: 'https://widgets.atlassian.net',
        flavor: 'cloud',
        tokenHelpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
        client,
        me: { id: 'acc-alice', displayName: 'Alice Maker' },
      }),
    })
    const writeTool = toolset.tools.find((t) => t.name === JIRA_WRITE_TOOL)!

    const ok = await writeTool.runMcp!(
      {
        action: 'transition',
        key: 'WDG-50',
        status: 'Stage – Ready for Verification',
        fields: { "'Widget Effort (hours)'": 4 },
      },
      { dir: '.', signal: new AbortController().signal },
    )
    expect(updatedFields).toEqual([{ customfield_10500: 4 }])
    expect(ok.text).toContain('Updated WDG-50 · Already in Stage - Ready for Verification')
    expect(transitioned).toBe(false)

    let caught: unknown
    try {
      await writeTool.runMcp!(
        {
          action: 'transition',
          key: 'WDG-50',
          status: 'Shipped',
          fields: { "'Nonexistent Bogus Field'": 9 },
        },
        { dir: '.', signal: new AbortController().signal },
      )
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ToolError)
    expect((caught as Error).message).toContain('Widget Effort (hours)')
    expect(transitioned).toBe(false)
  })

  test('creates with a status, reports fields lost after a move, and validates names before writing', async () => {
    let status = 'Open'
    const writes: string[] = []
    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const path = new URL(input).pathname.replace('/rest/api/3', '')
        const method = init?.method ?? 'GET'
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          fields?: Record<string, unknown>
        }
        const names = { customfield_1: 'Glue Batch', customfield_2: 'Paint Batch' }
        if (method === 'POST' && path === '/issue') {
          writes.push('create')
          return json({ id: '1', key: 'WDG-60' }, 201)
        }
        if (method === 'POST' && path === '/issue/WDG-60/transitions') {
          writes.push('move')
          status = 'Done'
          return new Response(null, { status: 204 })
        }
        if (method === 'PUT') {
          const bad = Object.keys(body.fields ?? {}).filter((id) => id !== 'customfield_1')
          if (bad.length) {
            return json(
              {
                errors: Object.fromEntries(
                  bad.map((id) => [id, 'cannot be set. It is not on the appropriate screen.']),
                ),
              },
              400,
            )
          }
          writes.push('edit')
          return new Response(null, { status: 204 })
        }
        if (path === '/issue/WDG-60/transitions') {
          return json({
            transitions:
              status === 'Done'
                ? []
                : [{ id: '9', name: 'Ship', to: { name: 'Done' }, fields: {} }],
          })
        }
        if (path === '/issue/WDG-60') {
          return json({
            key: 'WDG-60',
            names,
            editmeta: { fields: { customfield_1: { name: 'Glue Batch' } } },
            fields: {
              summary: 'Widget',
              project: { key: 'WDG' },
              status: { name: status },
              customfield_1: { opaque: true },
            },
          })
        }
        return json({}, 404)
      },
    })
    const toolset = jiraToolset({
      resolveCaller: async () => ({
        mode: 'personal',
        siteUrl: 'https://widgets.atlassian.net',
        flavor: 'cloud',
        tokenHelpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
        client,
        me: { id: 'acc-alice', displayName: 'Alice Maker' },
      }),
    })
    const writeTool = toolset.tools.find((t) => t.name === JIRA_WRITE_TOOL)!
    const run = (input: Record<string, unknown>) =>
      Promise.resolve(writeTool.runMcp!(input, { dir: '.', signal: new AbortController().signal }))

    const failure = await run({
      key: 'WDG-60',
      status: 'Done',
      fields: { 'Glue Batch': 'g', Bogus: 1 },
    }).catch((err: unknown) => err)
    expect(failure).toBeInstanceOf(ToolError)
    expect(writes).toEqual([])

    const partial = await run({
      key: 'WDG-60',
      status: 'Done',
      fields: { 'Glue Batch': 'g', 'Paint Batch': 'p' },
    })
    expect(writes).toEqual(['edit', 'move'])
    expect(partial.text).toContain('Moved to Done · NOT saved: Paint Batch')
    expect(partial.text).not.toContain('Empty editable fields')

    status = 'Open'
    writes.length = 0
    const created = await run({
      action: 'create',
      project: 'WDG',
      summary: 'Widget',
      status: 'Done',
    })
    expect(writes).toEqual(['create', 'move'])
    expect(created.text).toContain('Created issue WDG-60 · Moved to Done')
  })

  test('sends arguments of the transition screen with the move and stops on invalid values', async () => {
    let priorityError = 'cannot be set. It is not on the appropriate screen.'
    const moves: unknown[] = []
    const client = jiraClient({
      url: 'https://widgets.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok' },
      fetch: async (input, init) => {
        const path = new URL(input).pathname.replace('/rest/api/3', '')
        const method = init?.method ?? 'GET'
        if (method === 'PUT') {
          return json({ errors: { priority: priorityError, customfield_1: 'cannot be set.' } }, 400)
        }
        if (method === 'POST') {
          moves.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'))
          return new Response(null, { status: 204 })
        }
        if (path === '/issue/WDG-70/transitions') {
          const onScreen = {
            priority: { name: 'Priority', schema: { type: 'priority', system: 'priority' } },
            customfield_1: { name: 'Glue Batch', schema: { type: 'string' } },
          }
          return json({
            transitions: [{ id: '9', name: 'Ship', to: { name: 'Done' }, fields: onScreen }],
          })
        }
        if (path === '/issue/WDG-70') {
          return json({
            key: 'WDG-70',
            fields: { summary: 'Widget', project: { key: 'WDG' }, status: { name: 'Open' } },
          })
        }
        return json({}, 404)
      },
    })
    const toolset = jiraToolset({
      resolveCaller: async () => ({
        mode: 'personal',
        siteUrl: 'https://widgets.atlassian.net',
        flavor: 'cloud',
        tokenHelpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
        client,
        me: { id: 'acc-alice', displayName: 'Alice Maker' },
      }),
    })
    const writeTool = toolset.tools.find((t) => t.name === JIRA_WRITE_TOOL)!
    const input = {
      key: 'WDG-70',
      status: 'Done',
      priority: 'High',
      fields: { customfield_1: 'g' },
    }
    const context = { dir: '.', signal: new AbortController().signal }

    const res = await writeTool.runMcp!(input, context)
    expect(moves).toEqual([
      { transition: { id: '9' }, fields: { priority: { name: 'High' }, customfield_1: 'g' } },
    ])
    expect(res.text).toContain('Updated WDG-70 · Moved to Done')

    priorityError = 'The priority selected is invalid.'
    const failure = await Promise.resolve(writeTool.runMcp!(input, context)).catch(
      (err: unknown) => err,
    )
    expect(failure).toBeInstanceOf(ToolError)
    expect(moves).toHaveLength(1)
  })
})
