import { describe, expect, test } from 'bun:test'

import { type RegistryToolset, ToolError, defineTool } from '@holtkeeper/agent-tools'
import { parseConfig } from '@holtkeeper/core'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { memoryStore } from '@holtkeeper/store/memory'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'

import { createApiCatalog } from '../src/api-surface/catalog.ts'
import { registryServer } from '../src/api-surface/mcp.ts'
import { repoArgChoices, repoArgResolver, repoLabel } from '../src/api-surface/repo-arg.ts'
import type { McpCall } from '../src/api-surface/usage.ts'
import { createUsageIndex } from '../src/api-surface/usages.ts'
import { type QaToolsAccess, qaToolset } from '../src/tools/qa.ts'
import { mcpToolsets, taskToolsets } from '../src/tools/registry.ts'

const now = () => new Date('2026-11-01T10:00:00.000Z')
const principal = { id: 'header:sam', name: 'Sam', provider: 'header', grants: [] }

const fakeForge = (url: string) => ({ kind: 'fake', url, create: () => ({}) as never })

const forgeConfig = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({}) as never } },
  fleet: { work: { include: ['toys/*'], exclude: [] } },
})

const widgets = {
  name: 'widgets',
  instructions: 'Widgets are listed by list_widgets.',
  tools: [
    defineTool({
      name: 'list_widgets',
      description: 'Lists widgets',
      input: z.object({ shape: z.string().describe('Shape of the widgets') }),
      run: ({ shape }) => {
        if (shape === 'none') throw new ToolError('No widget has that shape.')
        if (shape === 'boom') throw new Error('disk full')
        return shape === 'huge' ? 'w\n'.repeat(50_000) : `${shape} widget`
      },
      subject: ({ shape }) => shape,
    }),
    defineTool({
      name: 'add_widget',
      description: 'Adds a widget',
      input: z.object({ name: z.string() }),
      readOnly: false,
      run: ({ name }) => `added ${name}`,
    }),
  ],
}

async function connect(calls: McpCall[], toolsets: readonly RegistryToolset[] = [widgets]) {
  const server = registryServer(toolsets, {
    principal,
    client: 'widget-cli/1.0',
    usage: { record: (call) => void calls.push(call) },
    now,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientSide)
  return client
}

const textOf = (result: Awaited<ReturnType<Client['callTool']>>) =>
  (result.content as { text: string }[])[0]?.text ?? ''

describe('registryServer', () => {
  test('lists toolset tools with their schemas, annotations and instructions', async () => {
    const client = await connect([])
    expect(client.getInstructions()).toBe('Widgets are listed by list_widgets.')
    const { tools } = await client.listTools()
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ['list_widgets', true],
      ['add_widget', false],
    ])
    expect(tools[0]?.inputSchema.properties).toEqual({
      shape: { type: 'string', description: 'Shape of the widgets' },
    })
  })

  test('runs tools, reports errors and records every call', async () => {
    const calls: McpCall[] = []
    const client = await connect(calls)
    expect(
      textOf(await client.callTool({ name: 'list_widgets', arguments: { shape: 'round' } })),
    ).toBe('round widget')
    const missing = await client.callTool({ name: 'list_widgets', arguments: { shape: 'none' } })
    expect(missing.isError).toBe(true)
    expect(textOf(missing)).toBe('No widget has that shape.')
    const failed = await client.callTool({ name: 'list_widgets', arguments: { shape: 'boom' } })
    expect(textOf(failed)).toBe('Failed: disk full')
    const huge = textOf(
      await client.callTool({ name: 'list_widgets', arguments: { shape: 'huge' } }),
    )
    expect(huge.length).toBeLessThan(80_200)
    expect(huge).toContain('output cut at about 20000 tokens')
    await client.callTool({ name: 'add_widget', arguments: { name: 'cog' } })

    expect(calls.map((call) => [call.tool, call.subject, call.ok, call.client])).toEqual([
      ['list_widgets', 'round', true, 'widget-cli/1.0'],
      ['list_widgets', 'none', false, 'widget-cli/1.0'],
      ['list_widgets', 'boom', false, 'widget-cli/1.0'],
      ['list_widgets', 'huge', true, 'widget-cli/1.0'],
      ['add_widget', undefined, true, 'widget-cli/1.0'],
    ])
    expect(calls[0]).toMatchObject({ principal: 'header:sam', at: now().toISOString() })
  })
})

describe('registryServer caps', () => {
  test('a result over the cap says how to narrow it in the words of the tool', async () => {
    const dumps = {
      name: 'dumps',
      tools: [
        defineTool({
          name: 'dump_widgets',
          description: 'Dumps widgets',
          input: z.object({}),
          narrow: 'pass `shape`',
          run: () => 'w\n'.repeat(50_000),
        }),
        defineTool({
          name: 'dump_gadgets',
          description: 'Dumps gadgets',
          input: z.object({}),
          run: () => 'g\n'.repeat(50_000),
        }),
      ],
    }
    const client = await connect([], [dumps])
    const dumped = textOf(await client.callTool({ name: 'dump_widgets', arguments: {} }))
    expect(dumped).toEndWith('output cut at about 20000 tokens; narrow the request: pass `shape`.')
    const gadgets = textOf(await client.callTool({ name: 'dump_gadgets', arguments: {} }))
    expect(gadgets).toEndWith('output cut at about 20000 tokens; narrow the request.')
  })
})

const failure = async (run: () => Promise<string> | string) => {
  try {
    await run()
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

describe('mcpToolsets', () => {
  const store = memoryStore()
  const base = {
    catalog: createApiCatalog({ analyses: store.analyses }),
    usages: createUsageIndex({ analyses: store.analyses }),
    store,
    canRead: () => true,
    canReadAnalyses: () => true,
    canReadAudits: () => true,
  }

  test('serves packages, and commits only with a commits part', () => {
    expect(mcpToolsets(base).map((toolset) => toolset.name)).toEqual(['packages'])
    const withCommits = mcpToolsets({ ...base, commits: { conventions: async () => undefined } })
    expect(withCommits.map((toolset) => toolset.name)).toEqual(['packages', 'commits'])
    expect(withCommits.flatMap((toolset) => toolset.tools.map((tool) => tool.name))).toEqual([
      'package_search',
      'package_inspect',
      'package_changes',
      'commits',
    ])
  })

  test('a repository repoExists does not know is refused before the tool runs; secret reports never are', async () => {
    const asked: string[] = []
    const reported: unknown[] = []
    const toolsets = mcpToolsets({
      ...base,
      commits: {
        conventions: async (repo) => {
          asked.push(repo)
          return undefined
        },
      },
      secretReports: {
        mode: 'named',
        submit: async (input) => {
          reported.push(input)
          return { status: 'rejected', reason: 'noted' }
        },
      },
      resolveRepo: (value) => (value.includes(':') ? value : `work:${value}`),
      repoExists: async (repo) => (repo === 'work:toys/typo' ? undefined : repo),
    })
    const toolOf = (name: string) => {
      const found = toolsets.flatMap((toolset) => toolset.tools).find((tool) => tool.name === name)
      if (!found) throw new Error(`no tool ${name}`)
      return found
    }
    const ctx = { dir: '.', signal: new AbortController().signal }
    expect(
      await failure(() =>
        toolOf('commits').run(
          { action: 'check', repo: 'toys/typo', message: 'feat: add kite' },
          ctx,
        ),
      ),
    ).toBe(
      'Holtkeeper knows no repository toys/typo: check the path (as group/app or a git remote URL).',
    )
    expect(asked).toEqual([])
    expect(
      await failure(() =>
        toolOf('commits').run(
          { action: 'check', repo: 'toys/kite', message: 'feat: add kite' },
          ctx,
        ),
      ),
    ).toContain('No readable repository toys/kite')
    expect(asked).toEqual(['work:toys/kite'])
    expect(await toolOf('package_search').run({}, ctx)).toBe('No package is indexed yet.')
    expect(
      await failure(() =>
        toolOf('report_secret_exposure').run(
          {
            kind: 'api-key',
            identifier: 'WIDGET_API_KEY',
            masked: 'wk_l…(40)',
            channel: 'chat',
            repo: 'toys/typo',
          },
          ctx,
        ),
      ),
    ).toContain('nothing was stored: noted')
    expect(reported).toEqual([expect.objectContaining({ repo: 'work:toys/typo' })])
  })

  test('answers name a repository by its path, by its forge address only when the path is ambiguous', async () => {
    const twoForges = parseConfig({
      forges: { work: fakeForge('https://forge.test'), open: fakeForge('https://code.example') },
      fleet: { open: { include: ['kits/*'], exclude: [] } },
    })
    const toolsets = mcpToolsets({
      ...base,
      commits: { conventions: async () => undefined },
      releases: {
        repoOf: (value) => {
          const [forge = '', path = ''] = value.split(':')
          return { forge, path }
        },
        settings: async () => releaseSettingsDefinition.default,
        status: async () => ({}) as never,
        changes: async () => ({}) as never,
      },
      resolveRepo: repoArgResolver(() => twoForges),
      repoLabel: repoLabel(() => twoForges),
    })
    const toolOf = (name: string) =>
      toolsets.flatMap((toolset) => toolset.tools).find((tool) => tool.name === name)!
    const ctx = { dir: '.', signal: new AbortController().signal }
    const rules = (repo: string) => toolOf('releases').run({ action: 'rules', repo }, ctx)
    expect(await rules('kits/kite')).toContain('# How `kits/kite` releases')
    expect(await rules('forge.test/toys/kite')).toContain('# How `forge.test/toys/kite` releases')
    expect(await rules('work:toys/kite')).toContain('# How `forge.test/toys/kite` releases')
    expect(
      await failure(() =>
        toolOf('commits').run(
          { action: 'check', repo: 'forge.test/toys/kite', message: 'feat: add kite' },
          ctx,
        ),
      ),
    ).toContain('No readable repository toys/kite;')
    expect(toolOf('commits').input.shape['repo']?.description).toBe(
      'The repository, by its path such as acme/app (a git remote or web URL works too)',
    )
  })

  test('a path two forges cover is refused, naming each repository by its forge address', async () => {
    const shared = parseConfig({
      forges: {
        work: fakeForge('https://forge.test'),
        open: fakeForge('https://code.example/sub'),
      },
      fleet: {
        work: { include: ['dup/*'], exclude: [] },
        open: { include: ['dup/*'], exclude: [] },
      },
    })
    const seen: string[] = []
    const ran: string[] = []
    const [commits] = mcpToolsets({
      ...base,
      commits: {
        conventions: async (repo) => {
          ran.push(repo)
          return undefined
        },
      },
      resolveRepo: repoArgResolver(() => shared),
      repoChoices: repoArgChoices(() => shared),
      repoLabel: repoLabel(() => shared),
      repoExists: async (repo) => {
        seen.push(repo)
        return repo
      },
    }).filter((toolset) => toolset.name === 'commits')
    const ctx = { dir: '.', signal: new AbortController().signal }
    const check = (repo: string) =>
      failure(() => commits?.tools[0]?.run({ repo, message: 'feat: add kite' }, ctx) ?? '')
    expect(await check('dup/kite')).toBe(
      'dup/kite is on several forges; pass forge.test/dup/kite or code.example/sub/dup/kite.',
    )
    expect(seen).toEqual([])
    expect(await check('code.example/sub/dup/kite')).toContain('No readable repository dup/kite;')
    expect(await check('work:dup/kite')).toContain('No readable repository dup/kite;')
    expect(ran).toEqual(['open:dup/kite', 'work:dup/kite'])
  })

  test('repo arguments: forge prefix in any case, web suffixes, unknown forges and the forge spelling', async () => {
    const seen: string[] = []
    const toolsets = mcpToolsets({
      ...base,
      commits: {
        conventions: async (repo) => {
          seen.push(repo)
          return undefined
        },
      },
      resolveRepo: repoArgResolver(() => forgeConfig),
      repoExists: async (repo) =>
        repo.startsWith('work:') ? `work:${repo.slice('work:'.length).toLowerCase()}` : undefined,
    })
    const check = toolsets
      .flatMap((toolset) => toolset.tools)
      .find((tool) => tool.name === 'commits')!
    const ctx = { dir: '.', signal: new AbortController().signal }
    const run = (repo: string) => failure(() => check.run({ repo, message: 'feat: add kite' }, ctx))
    await run('WORK:toys/kite')
    await run(`${forgeConfig.forges.work!.url}/toys/kite/-/merge_requests/1`)
    await run('work:Toys/Kite')
    expect(seen).toEqual(['work:toys/kite', 'work:toys/kite', 'work:toys/kite'])
    expect(await run('gitlab:toys/kite')).toContain(
      'Holtkeeper knows no repository gitlab:toys/kite',
    )
    expect(seen).toHaveLength(3)
  })

  test('ask is offered only with an ask access', () => {
    const ask = { ask: async () => 'answer' }
    expect(mcpToolsets({ ...base, ask }).map((toolset) => toolset.name)).toEqual([
      'packages',
      'ask',
    ])
    expect(mcpToolsets(base).map((toolset) => toolset.name)).toEqual(['packages'])
  })

  test('offers no write tools besides review requests, read-only release tools, and no fleet or ops state', () => {
    const toolsets = mcpToolsets({
      ...base,
      releases: {
        repoOf: () => undefined,
        settings: async () => ({}),
        status: async () => ({}),
        changes: async () => ({}),
        steps: { preview: async () => ({}), run: async () => ({}) },
      },
      reviews: { status: async () => ({}), review: async () => ({}) },
      stack: { views: async () => [], ownerOf: () => [] },
      ops: {},
      tasks: {},
    } as never)
    expect(toolsets.map((toolset) => toolset.name)).toEqual(['packages', 'reviews', 'releases'])
    const tools = toolsets.flatMap((toolset) => toolset.tools)
    expect(tools.filter((tool) => tool.readOnly === false).map((tool) => tool.name)).toEqual([
      'code_review',
    ])
    expect(
      toolsets.find((toolset) => toolset.name === 'releases')?.tools.map((tool) => tool.name),
    ).toEqual(['releases'])
    const names = tools.map((tool) => tool.name)
    expect(names).not.toContain('repo_stack')
    expect(names).toContain('code_review')
    for (const name of [
      'repo_rules',
      'search_knowledge',
      'propose_learning',
      'get_rule',
      'stack_usage',
      'release_step',
      'start_task',
      'jobs',
    ])
      expect(names).not.toContain(name)
  })

  test('internal tasks mount packages everywhere but one-shots, a checkout-free set for ask', () => {
    expect(taskToolsets('review')).toEqual(['code', 'packages', 'git', 'stack'])
    expect(taskToolsets('rule-miner')).toEqual([])
    expect(taskToolsets('release-notes')).toEqual([])
    expect(taskToolsets('upgrade-plan')).toEqual([])
    expect(taskToolsets('upgrade-check')).toEqual(['code', 'packages', 'git'])
    expect(taskToolsets('library-digest')).toEqual([])
    expect(taskToolsets('ask')).toEqual(['packages', 'stack'])
    expect(taskToolsets('slack-ops')).toEqual(['packages', 'stack'])
    expect(taskToolsets('vision-jira')).toEqual([])
    expect(taskToolsets('vision-figma')).toEqual([])
    expect(taskToolsets('vision-confluence')).toEqual([])
    expect(taskToolsets('review-rules-draft')).toEqual([])
    expect(taskToolsets('triage')).toEqual(['code', 'docs', 'packages'])
    expect(taskToolsets('agent')).not.toContain('stack')
  })
})

const shapes = { forge: 'work', path: 'shapes/app' }

const qaAccess: QaToolsAccess = {
  tasks: async () => ({
    tasks: [
      {
        key: 'ABC-1',
        title: 'Round the widget corners',
        repos: [shapes],
        lastAt: '2026-10-30T10:00:00.000Z',
        counts: { merged: 1, open: 0, direct: 1 },
        authors: ['Sam'],
        summary: 'stale',
      },
      {
        key: 'ABC-2',
        title: 'Draft saving',
        repos: [shapes],
        lastAt: '2026-10-29T10:00:00.000Z',
        counts: { merged: 0, open: 1, direct: 0 },
        authors: ['Kim'],
      },
    ],
    days: 30,
    untracked: 3,
    repos: { listed: 2, read: 1, pending: 1, failed: [] },
  }),
  task: async (key) => {
    if (key !== 'ABC-1') throw new ToolError(`No change names ${key}.`)
    return {
      key,
      title: 'Round the widget corners',
      url: 'https://tracker.example/ABC-1',
      repos: [shapes],
      pending: 0,
      can: { summarize: false },
      changes: [
        {
          repo: shapes,
          kind: 'commit',
          id: 'abc12345',
          branch: 'main',
          title: 'ABC-1 fix corner radius',
          at: '2026-10-30T10:00:00.000Z',
          authors: ['Sam'],
          keys: ['ABC-1'],
          commits: ['abc12345'],
          head: 'abc12345',
          detail: {
            files: [{ path: 'src/Widget.tsx', status: 'modified', additions: 3, deletions: 1 }],
          },
        },
      ],
      summary: {
        sections: {
          overview: 'Widgets get round corners.',
          changes: ['Corners are round.'],
          verdict: 'should',
          verdictReason: 'Visible change.',
          testCases: [
            {
              title: 'Corners',
              priority: 'medium',
              steps: ['Open a widget'],
              expected: 'Corners are round',
            },
          ],
          testing: [{ kind: 'visual', ideas: ['Compare screenshots.'] }],
          autotests: [{ level: 'e2e', idea: 'Check the panel.' }],
          risks: ['Shared styles.'],
          questions: [],
        },
        at: '2026-10-30T11:00:00.000Z',
        by: { id: 'header:kim', name: 'Kim' },
        repos: ['work:shapes/app'],
        changes: 1,
        stale: { added: ['work:shapes/app@def67890'], removed: [], updated: [] },
      },
    }
  },
}

const qaTool = (name: string) => qaToolset(qaAccess).tools.find((each) => each.name === name)!
const run = (name: string, input: Record<string, unknown>) =>
  qaTool(name).run(qaTool(name).input.parse(input), {
    dir: '.',
    signal: new AbortController().signal,
  })

describe('qa toolset', () => {
  test('is offered with a QA access', () => {
    const base = {
      catalog: createApiCatalog({ analyses: memoryStore().analyses }),
      usages: createUsageIndex({ analyses: memoryStore().analyses }),
      store: memoryStore(),
      canRead: () => true,
      canReadAnalyses: () => true,
      canReadAudits: () => true,
      qa: qaAccess,
    }
    expect(mcpToolsets(base).map((toolset) => toolset.name)).toEqual(['packages', 'jira'])
    expect(qaToolset(qaAccess).tools.every((each) => each.readOnly !== false)).toBe(true)
  })

  test('qa_tasks lists tasks with counts, notes state, pending reads and untracked changes', async () => {
    const text = await run('qa_tasks', { query: 'widget' })
    expect(text).toContain('## QA tasks of the last 30 days (1)')
    expect(text).toContain('1 of 2 repositories are still being read')
    expect(text).toContain(
      '- **ABC-1** Round the widget corners — shapes/app · 1 merged, 1 direct · last 2026-10-30T10:00:00.000Z · test notes outdated',
    )
    expect(text).not.toContain('ABC-2')
    expect(text).toContain('3 changes name no task')
  })

  test('qa_task shows changes per repository and the stored notes', async () => {
    const text = await run('qa_task', { key: 'ABC-1' })
    expect(text).toContain('### shapes/app')
    expect(text).toContain('**abc12345** ABC-1 fix corner radius (direct commit, no review)')
    expect(text).toContain('`src/Widget.tsx` +3/−1')
    expect(text).toContain('**Outdated:** 1 new, 0 updated, 0 gone')
    expect(text).toContain('e2e: Check the panel.')
    expect(Promise.resolve(run('qa_task', { key: 'ABC-9' }))).rejects.toThrow(
      'No change names ABC-9.',
    )
  })
})
