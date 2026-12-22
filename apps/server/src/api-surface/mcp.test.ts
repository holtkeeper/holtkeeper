import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { ToolError, defineTool } from '@holtkeeper/agent-tools'
import { z } from 'zod'

import { type AskAccess, askToolset } from '../tools/ask.ts'
import { type McpCaller, serveToolsets } from './mcp.ts'

const principal: Principal = { id: 'u1', name: 'Uma', provider: 'test', grants: [] }

function setup(access: AskAccess) {
  const recorded: { tool: string; ok: boolean }[] = []
  const caller: McpCaller = {
    principal,
    usage: { record: (call) => void recorded.push({ tool: call.tool, ok: call.ok }) },
    now: () => new Date('2026-01-07T10:00:00Z'),
  }
  const toolsets = [
    askToolset(access),
    {
      name: 'echo',
      tools: [
        defineTool({
          name: 'echo',
          description: 'Repeats its input.',
          input: z.object({ text: z.string() }),
          run: async ({ text }) => text,
        }),
      ],
    },
  ]
  const call = (name: string, args: Record<string, unknown>, accept: string) =>
    serveToolsets(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name, arguments: args, _meta: { progressToken: 'p1' } },
        }),
      }),
      toolsets,
      caller,
    )
  return { call, recorded }
}

const events = (body: string) =>
  body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>)

const both = 'application/json, text/event-stream'

const textOf = (res: unknown) =>
  (res as { result: { content: { text: string }[] } }).result.content[0]?.text ?? ''

describe('serveToolsets', () => {
  test('streams ask calls with progress before the answer', async () => {
    const { call, recorded } = setup({
      ask: async ({ question }, ctx) => {
        ctx.progress?.('read package_api')
        return `Answer to: ${question}`
      },
    })
    const response = await call('ask', { question: 'Where do widget sizes live?' }, both)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const messages = events(await response.text())
    expect(messages[0]).toMatchObject({
      method: 'notifications/progress',
      params: { progressToken: 'p1', progress: 1, message: 'read package_api' },
    })
    expect(messages.at(-1)).toMatchObject({
      id: 7,
      result: { content: [{ type: 'text', text: 'Answer to: Where do widget sizes live?' }] },
    })
    expect(recorded).toEqual([{ tool: 'ask', ok: true }])
  })

  test('answers other tools, and clients without event streams, as JSON', async () => {
    const { call } = setup({ ask: async () => 'An answer [rule:r1].' })
    const echo = await call('echo', { text: 'hello' }, both)
    expect(echo.headers.get('content-type')).toContain('application/json')
    expect(await echo.json()).toMatchObject({ result: { content: [{ text: 'hello' }] } })
  })

  test('passes a refusal to the caller as it is', async () => {
    const { call, recorded } = setup({
      ask: async () => {
        throw new ToolError('You asked 30 questions today, the daily limit.')
      },
    })
    const response = await call('ask', { question: 'One more question?' }, both)
    expect(events(await response.text()).at(-1)).toMatchObject({
      result: {
        isError: true,
        content: [{ text: 'You asked 30 questions today, the daily limit.' }],
      },
    })
    expect(recorded).toEqual([{ tool: 'ask', ok: false }])
  })

  test('a client that goes away aborts the tool it was waiting for', async () => {
    const recorded: { tool: string; ok: boolean }[] = []
    const running = Promise.withResolvers<void>()
    const aborted = Promise.withResolvers<boolean>()
    const slow = {
      name: 'slow',
      tools: [
        defineTool({
          name: 'ask',
          description: 'Waits until it is aborted.',
          input: z.object({}),
          run: (_input, ctx) =>
            new Promise<string>((resolve) => {
              ctx.signal.addEventListener('abort', () => {
                aborted.resolve(true)
                resolve('stopped')
              })
              running.resolve()
            }),
        }),
      ],
    }
    const client = new AbortController()
    const response = await serveToolsets(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: both },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'ask', arguments: {} },
        }),
        signal: client.signal,
      }),
      [slow],
      {
        principal,
        usage: { record: (call) => void recorded.push({ tool: call.tool, ok: call.ok }) },
        now: () => new Date('2026-01-07T10:00:00Z'),
      },
    )
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    await running.promise
    client.abort()
    expect(await Promise.race([aborted.promise, Bun.sleep(500).then(() => false)])).toBe(true)
  })

  test('a request already aborted starts no tool', async () => {
    let started = false
    const recorded: string[] = []
    const controller = new AbortController()
    controller.abort()
    const response = await serveToolsets(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: both },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'ask', arguments: { question: 'Where do widget sizes live?' } },
        }),
        signal: controller.signal,
      }),
      [
        askToolset({
          ask: async () => {
            started = true
            return 'never'
          },
        }),
      ],
      {
        principal,
        usage: { record: (call) => void recorded.push(call.tool) },
        now: () => new Date('2026-01-07T10:00:00Z'),
      },
    )
    expect(response.status).toBe(499)
    expect(started).toBe(false)
    expect(recorded).toEqual([])
  })

  test('accepts tool arguments a client sent as a JSON string', async () => {
    const { call } = setup({ ask: async () => 'unused' })
    const send = (args: unknown) =>
      serveToolsets(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: both },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'echo', arguments: args },
          }),
        }),
        [
          {
            name: 'echo',
            tools: [
              defineTool({
                name: 'echo',
                description: 'Repeats its input.',
                input: z.object({ text: z.string().default('empty') }),
                run: async ({ text }) => text,
              }),
            ],
          },
        ],
        {
          principal,
          usage: { record: () => {} },
          now: () => new Date('2026-01-07T10:00:00Z'),
        },
      )
    expect(await (await send('{"text":"from string"}')).json()).toMatchObject({
      id: 3,
      result: { content: [{ text: 'from string' }] },
    })
    expect(await (await send('')).json()).toMatchObject({
      result: { content: [{ text: 'empty' }] },
    })
    expect(await (await call('echo', { text: 'object' }, both)).json()).toMatchObject({
      result: { content: [{ text: 'object' }] },
    })
    const broken = await (await send('not json')).json()
    expect(broken).toMatchObject({ id: 3, error: {} })
  })

  test('a call of a retired or unknown tool says what to call and to reload the tool list', async () => {
    const { call } = setup({ ask: async () => 'unused' })
    const retired = await (await call('get_package_api', { package: 'some-lib' }, both)).json()
    expect(retired).toMatchObject({ id: 7, result: { isError: true } })
    const text = (retired as { result: { content: { text: string }[] } }).result.content[0]?.text
    expect(text).toContain(
      'get_package_api is not a tool of this server any more. Call package_inspect with `mode: "api"`',
    )
    expect(text).toContain('reconnect the Holtkeeper MCP server')
    expect(textOf(await (await call('jira_issue', { key: 'ABC-1' }, both)).json())).toContain(
      'Call jira_read with `action: "get"` instead.',
    )
    expect(textOf(await (await call('qa_tasks', {}, both)).json())).toContain(
      'Call jira_read with `action: "recent_activity"` instead.',
    )
    expect(textOf(await (await call('reviews', {}, both)).json())).toContain(
      'Call code_review instead.',
    )
    expect(textOf(await (await call('security', {}, both)).json())).toContain(
      'Call report_secret_exposure instead.',
    )
    expect(textOf(await (await call('figma', {}, both)).json())).toContain(
      'Call `figma_inspect`, `figma_export`, or `figma_find` instead.',
    )
    expect(textOf(await (await call('jira_account', {}, both)).json())).toContain(
      'Account › Connect agents',
    )
    const unknown = await (await call('fooUtil', {}, both)).json()
    expect(JSON.stringify(unknown)).toContain('Its tools are: ask, echo.')
  })

  test('rejects unknown arguments with did-you-mean suggestions before invoking the tool', async () => {
    let called = false
    const recorded: { tool: string; ok: boolean }[] = []
    const toolsets = [
      {
        name: 'jira',
        tools: [
          defineTool({
            name: 'jira_read',
            description: 'Read Jira',
            input: z.object({
              action: z.enum(['search', 'get']).optional(),
              key: z.string().optional(),
            }),
            run: async () => {
              called = true
              return 'ok'
            },
          }),
        ],
      },
      {
        name: 'figma',
        tools: [
          defineTool({
            name: 'figma_inspect',
            description: 'Inspect Figma',
            input: z.object({
              fileKey: z.string().optional(),
              nodeId: z.string().optional(),
            }),
            run: async () => 'ok',
          }),
        ],
      },
    ]
    const send = (name: string, args: Record<string, unknown>) =>
      serveToolsets(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: both },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 12,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        }),
        toolsets,
        {
          principal,
          usage: { record: (entry) => void recorded.push({ tool: entry.tool, ok: entry.ok }) },
          now: () => new Date('2026-01-07T10:00:00Z'),
        },
      )

    const jiraBad = await (await send('jira_read', { issueKey: 'DGT-1072' })).json()
    expect(called).toBe(false)
    expect(jiraBad).toMatchObject({ id: 12, result: { isError: true } })
    expect(textOf(jiraBad)).toContain('Unknown parameter "issueKey" for jira_read')
    expect(textOf(jiraBad)).toContain('did you mean "key"?')
    expect(recorded).toEqual([{ tool: 'jira_read', ok: false }])

    const figmaBad = await (await send('figma_inspect', { node_id: '1:2' })).json()
    expect(textOf(figmaBad)).toContain('Unknown parameter "node_id" for figma_inspect')
    expect(textOf(figmaBad)).toContain('did you mean "nodeId"?')

    const valid = await (await send('jira_read', { key: 'DGT-1072' })).json()
    expect(called).toBe(true)
    expect(textOf(valid)).toBe('ok')
  })
})
