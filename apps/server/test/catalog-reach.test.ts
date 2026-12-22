import { beforeEach, describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import type { RepoList, RepoOverview } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { type DepEdge, type DepNode, analyzeLayer } from '@holtkeeper/depgraph'
import { latestVersions } from '@holtkeeper/libraries'
import { builtinSettings } from '@holtkeeper/settings'
import type { StackData } from '@holtkeeper/stack'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { builtinAnalyses } from '../src/analyses.ts'
import { createApiCatalog } from '../src/api-surface/catalog.ts'
import { createUsageIndex } from '../src/api-surface/usages.ts'
import { createApp } from '../src/app.ts'
import { agentCatalogContext, storedStackTools } from '../src/tools/registry.ts'
import { stackToolset } from '../src/tools/stack.ts'
import { canReadShared, canSeeCatalog, canSeeSnippets, catalogReachOf } from '../src/visibility.ts'

const config = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => ({}) as never } },
  fleet: { work: { include: ['shapes/*', 'colors/*'], exclude: [] } },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    shapes: [
      {
        scope: { repos: ['work:shapes/*'] },
        actions: ['analyses:read', 'repos:read'],
      },
    ],
    outsider: [{ scope: { repos: ['work:shapes/*'] }, actions: ['ai:read'] }],
    viewer: [{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }],
    analyst: [{ scope: { repos: ['work:shapes/*'] }, actions: ['analyses:read', 'settings:read'] }],
    fleet: [{ scope: { all: true }, actions: ['settings:read'] }],
  },
})
const asShapes = { 'x-forwarded-user': 'bob', 'x-forwarded-groups': 'shapes' }
const asOutsider = { 'x-forwarded-user': 'eve', 'x-forwarded-groups': 'outsider' }
const asViewer = { 'x-forwarded-user': 'vic', 'x-forwarded-groups': 'viewer' }
const asAnalyst = { 'x-forwarded-user': 'ana', 'x-forwarded-groups': 'analyst' }
const asAdmin = { 'x-forwarded-user': 'ada', 'x-forwarded-groups': 'admin' }
const asFleet = { 'x-forwarded-user': 'fay', 'x-forwarded-groups': 'fleet' }

const at = '2026-11-10T00:00:00.000Z'

const principal = (grants: Principal['grants']): Principal => ({
  id: 'p',
  name: 'p',
  provider: 'test',
  grants,
})
const repo = (path: string) => ({ forge: 'work', path })

let store: Store
let app: ReturnType<typeof createApp>

const npm = (id: string, name: string, version?: string, kind: DepNode['kind'] = 'package') => ({
  id,
  name,
  ...(version ? { version } : {}),
  ecosystem: 'npm',
  kind,
})

const depgraph = (path: string, nodes: DepNode[], edges: DepEdge[]) =>
  store.analyses.add({
    repo: { forge: 'work', path },
    kind: 'depgraph',
    createdAt: at,
    data: {
      layers: [analyzeLayer({ id: 'packages', source: 'test', graph: { nodes, edges } })],
      errors: [],
    },
  })

const stack = (uses: Record<string, string>): StackData => ({
  forge: 'work',
  checkedAt: at,
  soonDays: 180,
  repos: Object.keys(uses).map((path) => ({ path, files: ['.nvmrc'] })),
  components: [
    {
      id: 'node',
      name: 'Node.js',
      kind: 'runtime',
      latest: '26.1.0',
      cycles: [
        { cycle: '26', eol: '2029-04-30' },
        { cycle: '18', eol: '2025-04-30', lts: true },
      ],
      usages: Object.entries(uses).map(([path, version]) => ({
        repo: path,
        file: '.nvmrc',
        via: 'version-file',
        declared: version,
        version,
      })),
    },
  ],
  conventions: Object.keys(uses).map((path) => ({
    repo: path,
    file: '.editorconfig',
    mode: 'exact',
    status: 'matches',
    problems: [],
  })),
  notes: [],
})

const catalogReach = (level: 'off' | 'metadata' | 'snippets') =>
  store.settings.put({
    id: 'catalog-reach',
    key: 'access.catalogReach',
    scope: { all: true },
    value: level,
    secret: false,
    updatedAt: at,
  })

beforeEach(async () => {
  store = memoryStore()
  const vault = aesVault('v'.repeat(32))
  app = createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: builtinAnalyses,
    now: () => new Date(at),
  })
  await depgraph(
    'shapes/circle',
    [npm('circle', 'circle', undefined, 'workspace'), npm('w@1.2.0', 'widget-kit', '1.2.0')],
    [{ from: 'circle', to: 'w@1.2.0', kind: 'prod' }],
  )
  await depgraph(
    'colors/red',
    [npm('red', 'red', undefined, 'workspace'), npm('w@3.0.0', 'widget-kit', '3.0.0')],
    [{ from: 'red', to: 'w@3.0.0', kind: 'prod' }],
  )
  await latestVersions(store.kv as NonNullable<Store['kv']>).record([
    { ecosystem: 'npm', name: 'widget-kit', latest: '3.0.0', checkedAt: at },
  ])
  await store.analyses.add({
    repo: { forge: 'work', path: '*' },
    kind: 'stack',
    createdAt: at,
    data: stack({ 'shapes/circle': '18', 'colors/red': '26' }),
  })
})

const packageHubMap: Record<string, { name: string; mode?: string }> = {
  find_packages: { name: 'package_search' },
  package_location: { name: 'package_inspect', mode: 'location' },
  package_api: { name: 'package_inspect', mode: 'api' },
  package_changes: { name: 'package_changes' },
  package_usage: { name: 'package_inspect', mode: 'usage' },
  package_docs: { name: 'package_inspect', mode: 'docs' },
  package_source: { name: 'package_inspect', mode: 'source' },
  evaluate_dependency: { name: 'package_inspect', mode: 'evaluate' },
}

const callTool = async (
  name: string,
  args: Record<string, unknown>,
  headers: Record<string, string>,
) => {
  const mapped = packageHubMap[name]
  const response = await app.request('/mcp', {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: mapped
        ? {
            name: mapped.name,
            arguments: mapped.mode ? { mode: mapped.mode, ...args } : args,
          }
        : { name, arguments: args },
    }),
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    result: { content: { text: string }[]; isError?: boolean }
  }
  return { text: body.result.content[0]?.text ?? '', isError: body.result.isError }
}

describe('grant matrix', () => {
  const shapes = repo('shapes/circle')
  const colors = repo('colors/red')
  const reader = principal([{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }])
  const analyst = principal([{ scope: { repos: ['work:shapes/*'] }, actions: ['analyses:read'] }])
  const nobody = principal([{ scope: { repos: ['work:shapes/*'] }, actions: ['ai:read'] }])

  test('catalog reach under each policy', () => {
    const cases: [Principal, typeof shapes, 'off' | 'metadata' | 'snippets', boolean][] = [
      [analyst, shapes, 'off', true],
      [analyst, colors, 'off', false],
      [analyst, colors, 'metadata', true],
      [reader, colors, 'metadata', true],
      [reader, shapes, 'off', false],
      [nobody, colors, 'snippets', false],
    ]
    for (const [who, target, policy, expected] of cases)
      expect(canSeeCatalog(who, target, policy)).toBe(expected)
  })

  test('snippets of repositories outside the grants need the snippets level', () => {
    expect(canSeeSnippets(analyst, colors, 'metadata')).toBe(false)
    expect(canSeeSnippets(analyst, colors, 'snippets')).toBe(true)
    expect(canSeeSnippets(analyst, shapes, 'off')).toBe(true)
    expect(canSeeSnippets(nobody, colors, 'snippets')).toBe(false)
  })

  test('shared catalog reach and the policy default', () => {
    expect(canReadShared(reader, { repos: ['work:colors/*'] }, 'metadata')).toBe(true)
    expect(canReadShared(reader, { repos: ['work:colors/*'] }, 'off')).toBe(false)
    expect(catalogReachOf([])).toBe('snippets')
    expect(
      catalogReachOf([
        {
          id: 'x',
          key: 'access.catalogReach',
          scope: { all: true },
          value: 'off',
          secret: false,
          updatedAt: at,
        },
      ]),
    ).toBe('off')
  })
})

const shapesOnly = (other: { forge: string; path: string }) => other.path.startsWith('shapes/')

describe('MCP catalog tools', () => {
  test('package_usage lists repositories and versions', async () => {
    const result = await callTool(
      'package_usage',
      { package: 'widget-kit', ecosystem: 'npm' },
      asShapes,
    )
    expect(result.text).toContain(
      '# widget-kit (npm): a direct dependency of 2 repositories, latest 3.0.0',
    )
    expect(result.text).toContain('- `colors/red` 3.0.0\n- `shapes/circle` 1.2.0 (2 majors behind)')
    const tool = await callTool('package_usage', { package: 'node' }, asShapes)
    expect(tool.text).not.toContain('Node.js')
    const go = await callTool('package_usage', { package: 'widget-kit', ecosystem: 'Go' }, asShapes)
    expect(go.text).not.toContain('# widget-kit (npm)')
  })

  test('package_usage lists the repositories once and names those whose code was not read', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'usages',
      createdAt: at,
      data: {
        packages: [
          {
            name: 'widget-kit',
            versions: ['1.2.0'],
            ranges: ['^1.2.0'],
            workspaces: ['root'],
            count: 2,
            files: 1,
            exports: [
              {
                name: 'Widget',
                subpath: '.',
                count: 2,
                files: 1,
                kinds: { jsx: 2 },
                members: [],
                props: [],
                spread: 0,
                sites: [],
              },
            ],
          },
        ],
        files: 3,
        types: { status: 'used', projects: ['tsconfig.json'], sites: 0 },
      },
    })
    const { text } = await callTool('package_usage', { package: 'widget-kit' }, asAdmin)
    expect(text).toContain('# widget-kit (npm): a direct dependency of 2 repositories')
    expect(text).toContain(
      '## Exports used\n- **Widget** from `widget-kit` — 2 uses in 1 repos (jsx 2)',
    )
    expect(text).not.toContain('## Repositories')
    expect(text.match(/repositor(y|ies)/g)).toHaveLength(1)
    expect(text).toEndWith(
      'No code use of it was read in `colors/red`: they depend on it without importing it, or their usage record is missing.',
    )
  })

  test('package_usage with repo and code false is the summary of that repository', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'usages',
      createdAt: at,
      data: {
        packages: [
          {
            name: 'widget-kit',
            versions: ['1.2.0'],
            ranges: ['^1.2.0'],
            workspaces: ['root'],
            count: 2,
            files: 1,
            exports: [
              {
                name: 'Widget',
                subpath: '.',
                count: 2,
                files: 1,
                kinds: { jsx: 2 },
                members: [],
                props: [],
                spread: 0,
                sites: [
                  {
                    file: 'src/a.tsx',
                    line: 3,
                    column: 5,
                    kind: 'jsx',
                    snippet: '<Widget />',
                    snippetLine: 3,
                  },
                ],
              },
            ],
          },
        ],
        files: 3,
        types: { status: 'used', projects: ['tsconfig.json'], sites: 0 },
      },
    })
    const summary = await callTool(
      'package_usage',
      { package: 'widget-kit', repo: 'work:shapes/circle', code: false },
      asAdmin,
    )
    expect(summary.text).toContain('`shapes/circle`')
    expect(summary.text).toContain('## Exports used\n- **Widget** from `widget-kit`')
    expect(summary.text).not.toContain('```')
    expect(summary.text).not.toContain('colors/red')
    const unknown = await callTool(
      'package_usage',
      { package: 'widget-kit', repo: 'work:shapes/square', code: false },
      asAdmin,
    )
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain('No usage record of shapes/square')
  })

  test('package_usage lists code imports without a resolved version once, apart from the rest', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/square' },
      kind: 'usages',
      createdAt: at,
      data: {
        packages: [
          {
            name: 'widget-kit',
            versions: [],
            ranges: ['^1.2.0'],
            workspaces: ['root'],
            count: 3,
            files: 2,
            exports: [
              {
                name: 'Widget',
                subpath: '.',
                count: 3,
                files: 2,
                kinds: { jsx: 3 },
                members: [],
                props: [],
                spread: 0,
                sites: [],
              },
            ],
          },
        ],
        files: 4,
        types: { status: 'used', projects: ['tsconfig.json'], sites: 0 },
      },
    })
    const { text } = await callTool('package_usage', { package: 'widget-kit' }, asAdmin)
    expect(text).toContain('# widget-kit (npm): a direct dependency of 2 repositories')
    expect(text).not.toContain('- `shapes/square` 1.2.0')
    expect(text).toContain(
      'Also imported, without a resolved registry version (an own workspace, a replaced module or no lockfile entry):\n- `shapes/square` — ^1.2.0, 3 uses in 2 files',
    )
    expect(text.match(/shapes\/square/g)).toHaveLength(1)
  })

  test('package_usage stays within the caller when the policy is off', async () => {
    await catalogReach('off')
    const result = await callTool('package_usage', { package: 'widget-kit' }, asShapes)
    expect(result.text).toContain('a direct dependency of 1 repository')
    expect(result.text).not.toContain('colors/red')
  })

  test('stack_usage narrows to a release line and names end of life; MCP leaves it out', async () => {
    const usage = stackToolset(
      storedStackTools(store.analyses, {
        canRead: shapesOnly,
        canDetail: shapesOnly,
      }),
    ).tools.find((tool) => tool.name === 'stack_usage')!
    const ctx = { dir: '.', signal: new AbortController().signal }
    const result = await usage.run({ tool: 'node', version: '18' }, ctx)
    expect(result).toContain('- `shapes/circle` 18 in `.nvmrc` (version-file), end of life')
    expect(result).not.toContain('colors/red')
    expect(await usage.run({ tool: 'deno' }, ctx)).toContain('Known tools: node')
    const viaMcp = await callTool('stack_usage', { tool: 'node' }, asShapes)
    expect(viaMcp.text).toContain('stack_usage is not a tool of this server')
  })

  test('repo_stack shows runtimes, conventions and key dependencies; MCP leaves it out', async () => {
    const repoStack = stackToolset(
      storedStackTools(store.analyses, {
        canRead: () => true,
        canDetail: () => true,
      }),
    ).tools.find((tool) => tool.name === 'repo_stack')!
    const ctx = { dir: '.', signal: new AbortController().signal }
    const text = await repoStack.run({ repo: 'work:colors/red' }, ctx)
    expect(text).toContain('# `colors/red`')
    expect(text).toContain('- Node.js 26 (latest 26.1.0)')
    expect(text).toContain('- `.editorconfig`: matches')
    expect(text).toContain('- widget-kit 3.0.0 (npm)')
    const hidden = stackToolset(
      storedStackTools(store.analyses, {
        canRead: shapesOnly,
        canDetail: shapesOnly,
      }),
    ).tools.find((tool) => tool.name === 'repo_stack')!
    expect(hidden.run({ repo: 'work:colors/red' }, ctx)).rejects.toThrow('No stack record')
    const viaMcp = await callTool('repo_stack', { repo: 'work:colors/red' }, asShapes)
    expect(viaMcp.text).toContain('repo_stack is not a tool of this server')
  })

  test('callers without any read grant reach nothing', async () => {
    const result = await callTool('package_usage', { package: 'widget-kit' }, asOutsider)
    expect(result.text).not.toContain('# widget-kit (npm)')
    expect(result.text).not.toMatch(/colors\/|shapes\//)
  })
})

const auditRecord = (path: string) =>
  store.analyses.add({
    repo: { forge: 'work', path },
    kind: 'audit',
    createdAt: at,
    data: {},
    metrics: {
      findings: 1,
      severities: { critical: 0, high: 1, medium: 0, low: 0, unknown: 0 },
      ignored: 0,
      expired: 0,
    },
  })

const getJson = async (path: string, headers: Record<string, string>) => {
  const response = await app.request(path, { headers })
  const body: unknown = await response.json()
  return { status: response.status, body }
}

describe('repository fields', () => {
  beforeEach(async () => {
    await Promise.all([
      store.kv?.set('poll-fleet:work', {
        repos: [
          { forge: 'work', path: 'shapes/circle' },
          { forge: 'work', path: 'colors/red' },
        ],
        listedAt: at,
        attempts: [],
      }),
      auditRecord('shapes/circle'),
      auditRecord('colors/red'),
    ])
  })

  test('the repository list leaves out what a narrow grant may not read', async () => {
    const reader = (await getJson('/api/repos', asShapes)).body as RepoList
    expect(reader.repos.map((summary) => summary.repo.path)).toEqual(['shapes/circle'])
    const [circle] = reader.repos
    expect(Object.keys(circle?.cells ?? {}).toSorted()).toEqual(['licenses', 'review'])
    expect(circle).not.toHaveProperty('latestAudit')
    expect(circle).not.toHaveProperty('updates')
    expect(circle).not.toHaveProperty('configurable')

    const viewer = (await getJson('/api/repos', asViewer)).body as RepoList
    expect(viewer.repos.map((summary) => summary.repo.path)).toEqual(['shapes/circle'])
    expect(Object.keys(viewer.repos[0]?.cells ?? {})).toEqual(['review'])
    expect(viewer.repos[0]?.health).toBe('not-analysed')
    expect(viewer.repos[0]).not.toHaveProperty('lastAnalysedAt')
  })

  test('the repository overview leaves out what a narrow grant may not read', async () => {
    const own = await getJson('/api/repos/overview?repo=work:shapes/circle', asShapes)
    expect(own.status).toBe(200)
    const overview = own.body as RepoOverview
    expect(overview.cells.security).toBeUndefined()
    expect(overview.cards.map((card) => card.key)).not.toContain('security')
    expect(overview).not.toHaveProperty('audit')
    expect(overview.rulesSummary).toEqual({
      page: 'computed',
      reviewMd: false,
      includes: 0,
      openProposals: 0,
      defaultsOff: 0,
    })
    expect(overview.analyses.map((record) => record.kind)).not.toContain('audit')

    const full = (await getJson('/api/repos/overview?repo=work:shapes/circle', asAdmin))
      .body as RepoOverview
    expect(full.analyses.map((record) => record.kind)).toContain('audit')

    expect((await getJson('/api/repos/overview?repo=work:colors/red', asShapes)).status).toBe(403)
    expect((await getJson('/api/repos/overview?repo=work:shapes/circle', asViewer)).status).toBe(
      403,
    )
  })
})

describe('fleet listing', () => {
  test('needs global settings:read; only settings:write sees the paths the excludes keep out', async () => {
    await store.kv?.set('poll-fleet:work', {
      repos: [{ forge: 'work', path: 'shapes/circle' }],
      matched: [
        { forge: 'work', path: 'shapes/circle' },
        { forge: 'work', path: 'shapes/kept-out' },
      ],
      listedAt: at,
      attempts: [],
    })
    expect((await getJson('/api/repos/updates/fleet/work', asAnalyst)).status).toBe(403)
    const reader = await getJson('/api/repos/updates/fleet/work', asFleet)
    expect(reader.status).toBe(200)
    expect(reader.body).toMatchObject({
      forge: 'work',
      patterns: ['shapes/*', 'colors/*'],
      repos: [{ forge: 'work', path: 'shapes/circle' }],
    })
    expect(reader.body).not.toHaveProperty('matched')
    expect(JSON.stringify(reader.body)).not.toContain('shapes/kept-out')
    const refused = await app.request('/api/repos/updates/fleet/work/list', {
      method: 'POST',
      headers: asFleet,
    })
    expect(refused.status).toBe(403)

    const admin = await getJson('/api/repos/updates/fleet/work', asAdmin)
    expect(JSON.stringify(admin.body)).toContain('shapes/kept-out')
    expect((await getJson('/api/repos/updates/fleet/elsewhere', asAdmin)).status).toBe(404)
  })
})

const agentBase = () => ({
  catalog: createApiCatalog({ analyses: store.analyses }),
  usages: createUsageIndex({ analyses: store.analyses }),
  store,
  config,
  repo: repo('shapes/circle'),
  now: () => new Date(at),
})

describe('internal agents', () => {
  const base = agentBase
  const colors = { forge: 'work', path: 'colors/red' }

  test('reach every repository under the policy, only their own when it is off', () => {
    const open = agentCatalogContext({ ...base(), policy: 'metadata' })
    expect(open.canRead(colors)).toBe(true)
    expect(open.canReadSnippets?.(colors)).toBe(false)
    const closed = agentCatalogContext({ ...base(), policy: 'off' })
    expect(closed.canRead(colors)).toBe(false)
    expect(closed.canRead({ forge: 'work', path: 'shapes/square' })).toBe(false)
    expect(closed.canRead({ forge: 'work', path: 'shapes/circle' })).toBe(true)
  })

  test('an asker’s reach under the policy decides', () => {
    const asker = principal([{ scope: { repos: ['work:shapes/*'] }, actions: ['ai:read'] }])
    const asked = agentCatalogContext({ ...base(), policy: 'snippets', requester: asker })
    expect(asked.canRead(colors)).toBe(false)
    expect(asked.canRead({ forge: 'work', path: 'shapes/circle' })).toBe(false)
    const reader = principal([{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }])
    expect(
      agentCatalogContext({ ...base(), policy: 'snippets', requester: reader }).canRead(colors),
    ).toBe(true)
  })
})
