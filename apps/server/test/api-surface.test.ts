import { beforeEach, describe, expect, test } from 'bun:test'

import type {
  CreateMcpTokenResult,
  DependencyUpgrade,
  McpTokenList,
  McpUsageOverview,
  PublicApiDiff,
  PublicApiPackageDetail,
  PublicApiPackageList,
  PublicApiSearchResult,
  PublicApiSymbol,
  PackageUsageView,
  PublishedPackagesView,
  RepoUsageView,
  UpgradeImpactView,
  UsageSitesView,
} from '@holtkeeper/api'
import type { ApiPackage, ApiSurfaceData } from '@holtkeeper/api-surface'
import { memoryArtifactStore } from '@holtkeeper/artifacts'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { LibraryPackageSize, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import type { UsagesData } from '@holtkeeper/usages'
import { aesVault } from '@holtkeeper/vault'

import { cachedCatalog, createApiCatalog } from '../src/api-surface/catalog.ts'
import { createApp } from '../src/app.ts'
import { createFleetCache } from '../src/fleet-cache.ts'

const workForge = {
  getRepository: async (path: string) => {
    if (path.endsWith('/typo')) throw Object.assign(new Error('404 Not Found'), { status: 404 })
    return { path, defaultBranch: 'main' }
  },
  readFile: async () => undefined,
  listCommits: async () =>
    Array.from({ length: 12 }, (_, i) => ({
      parents: ['p'],
      title: `feat(scene): [GAME-${i}] add level ${i}`,
      message: `feat(scene): [GAME-${i}] add level ${i}`,
    })),
  listBranches: async () => [],
  getPushRules: async () => ({ branchName: '^(feat|fix)/' }),
}

const config = parseConfig({
  forges: {
    work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => workForge as never },
  },
  fleet: { work: { include: ['libs/ui', 'games/a'], exclude: [] } },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    games: [{ scope: { repos: ['work:games/a'] }, actions: ['analyses:read', 'analyses:run'] }],
  },
})
const asAdmin = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'admin' }
const asGames = { 'x-forwarded-user': 'bob', 'x-forwarded-groups': 'games' }

const ui = (version: string, names: string[]): ApiPackage => ({
  name: '@acme/ui',
  version,
  description: 'Buttons and links',
  private: false,
  dir: 'packages/ui',
  entries: [
    {
      subpath: '.',
      file: 'packages/ui/src/index.ts',
      symbols: names.map((name) => ({
        name,
        kind: 'function',
        signature: `function ${name}(): void`,
        doc: `Renders a ${name}.`,
        file: 'packages/ui/src/index.ts',
        line: 1,
      })),
    },
  ],
})

let store: Store
let app: ReturnType<typeof createApp>
let now = new Date('2026-10-30T12:00:00.000Z')

const add = (repo: string, data: ApiSurfaceData, createdAt: string, ref?: string) =>
  store.analyses.add({
    repo: { forge: 'work', path: repo },
    kind: 'api-surface',
    createdAt,
    data,
    ...(ref ? { ref } : {}),
  })

beforeEach(async () => {
  store = memoryStore()
  now = new Date('2026-10-30T12:00:00.000Z')
  const vault = aesVault('v'.repeat(32))
  app = createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({
      credentials: store.credentials,
      vault,
    }),
    settings: builtinSettings,
    analyses: [],
    now: () => now,
  })
  await add(
    'libs/ui',
    { packages: [ui('1.0.0', ['button', 'link'])] },
    '2026-10-01T00:00:00.000Z',
    'v1.0.0',
  )
  await add(
    'libs/ui',
    { packages: [ui('1.1.0', ['button', 'card'])] },
    '2026-10-10T00:00:00.000Z',
    'v1.1.0',
  )
  await add(
    'libs/ui',
    { packages: [ui('1.1.0', ['button', 'card', 'dialog'])] },
    '2026-10-20T00:00:00.000Z',
  )
  await add(
    'games/a',
    { packages: [{ ...ui('0.1.0', ['scene']), name: '@games/engine', dir: '.' }] },
    '2026-10-05T00:00:00.000Z',
  )
})

const get = async <T>(path: string, headers: Record<string, string> = asAdmin) => {
  const response = await app.request(path, { headers })
  expect(response.status).toBe(200)
  return (await response.json()) as T
}

const catalogReach = (level: 'off' | 'metadata' | 'snippets') =>
  store.settings.put({
    id: 'catalog-reach',
    key: 'access.catalogReach',
    scope: { all: true },
    value: level,
    secret: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
  })

describe('catalog routes', () => {
  test('lists the newest version of each package the caller may read', async () => {
    const list = await get<PublicApiPackageList>('/api/api-surface/packages')
    expect(list.packages.map((p) => [p.name, p.version, p.exports, p.versions, p.ref])).toEqual([
      ['@acme/ui', '1.1.0', 3, 3, undefined],
      ['@games/engine', '0.1.0', 1, 1, undefined],
    ])
    expect(list.indexedAt).toBeDefined()
    const games = await get<PublicApiPackageList>('/api/api-surface/packages', asGames)
    expect(games.packages.map((p) => p.name)).toEqual(['@acme/ui', '@games/engine'])
    await catalogReach('off')
    const own = await get<PublicApiPackageList>('/api/api-surface/packages', asGames)
    expect(own.packages.map((p) => p.name)).toEqual(['@games/engine'])
    const filtered = await get<PublicApiPackageList>('/api/api-surface/packages?q=acme')
    expect(filtered.packages.map((p) => p.name)).toEqual(['@acme/ui'])
  })

  test('resolves latest, head and exact versions', async () => {
    const latest = await get<PublicApiPackageDetail>('/api/api-surface/package?name=@acme/ui')
    expect(latest.ref).toBe('v1.1.0')
    expect(latest.versions.map((v) => [v.version, v.head])).toEqual([
      ['1.1.0', true],
      ['1.1.0', false],
      ['1.0.0', false],
    ])
    const head = await get<PublicApiPackageDetail>(
      '/api/api-surface/package?name=@acme/ui&version=head',
    )
    expect(head.package.entries[0]?.symbols.map((s) => s.name)).toEqual([
      'button',
      'card',
      'dialog',
    ])
    const old = await get<PublicApiPackageDetail>(
      '/api/api-surface/package?name=@acme/ui&version=v1.0.0',
    )
    expect(old.package.version).toBe('1.0.0')
    await catalogReach('off')
    expect(
      (await app.request('/api/api-surface/package?name=@acme/ui', { headers: asGames })).status,
    ).toBe(404)
    const markdown = await app.request('/api/api-surface/package.md?name=@acme/ui&version=1.0.0', {
      headers: asAdmin,
    })
    expect(markdown.headers.get('content-type')).toContain('text/markdown')
    expect(await markdown.text()).toContain('### link (function)')
  })

  test('diffs a version with the release before it and searches symbols', async () => {
    const diff = await get<PublicApiDiff>('/api/api-surface/diff?name=@acme/ui&to=1.1.0')
    expect([diff.from.version, diff.to.version]).toEqual(['1.0.0', '1.1.0'])
    expect(diff.diff).toMatchObject({ removed: 1, added: 1, required: 'major', bumped: 'minor' })
    expect(diff.diff.semverWarning).toContain('not a major bump')

    const search = await get<PublicApiSearchResult>('/api/api-surface/search?q=card')
    expect(search.hits.map((hit) => [hit.importPath, hit.symbol.name, hit.version])).toEqual([
      ['@acme/ui', 'card', '1.1.0'],
    ])
    const byDoc = await get<PublicApiSearchResult>('/api/api-surface/search?q=renders&limit=2')
    expect(byDoc.hits).toHaveLength(2)
    expect(byDoc.more).toBe(2)
  })
})

const status = async (path: string, headers: Record<string, string> = asAdmin) =>
  (await app.request(path, { headers })).status

describe('catalog facets and matches', () => {
  test('packages carry their match and facets counted before the repo and kind filters', async () => {
    const byName = await get<PublicApiPackageList>('/api/api-surface/packages?q=ui')
    expect(byName.packages.map((p) => [p.name, p.match])).toEqual([['@acme/ui', 'part']])
    const byDoc = await get<PublicApiPackageList>('/api/api-surface/packages?q=buttons')
    expect(byDoc.packages.map((p) => [p.name, p.match])).toEqual([
      ['@acme/ui', 'doc'],
      ['@games/engine', 'doc'],
    ])
    const narrowed = await get<PublicApiPackageList>(
      '/api/api-surface/packages?repo=work:games/a&kind=function',
    )
    expect(narrowed.packages.map((p) => p.name)).toEqual(['@games/engine'])
    expect(narrowed.packages[0]?.match).toBeUndefined()
    expect(narrowed.facets).toEqual({
      kinds: [{ value: 'function', count: 2 }],
      packages: [
        { value: '@acme/ui', count: 1 },
        { value: '@games/engine', count: 1 },
      ],
      repos: [
        { value: 'work:games/a', count: 1 },
        { value: 'work:libs/ui', count: 1 },
      ],
    })
    expect(
      (await get<PublicApiPackageList>('/api/api-surface/packages?kind=class')).packages,
    ).toEqual([])
    expect(await status('/api/api-surface/packages?kind=widget')).toBe(400)
  })

  test('search hits carry match, ref, deprecated and removed, with facets before the filters', async () => {
    await add(
      'libs/ui',
      {
        packages: [
          {
            ...ui('1.2.0', ['card']),
            entries: [
              {
                subpath: '.',
                symbols: [
                  {
                    name: 'card',
                    kind: 'function',
                    signature: 'function card(): void',
                    deprecated: 'use panel',
                    file: 'packages/ui/src/index.ts',
                    line: 1,
                  },
                ],
              },
              {
                subpath: './cards',
                symbols: [
                  {
                    name: 'cardList',
                    kind: 'variable',
                    signature: 'const cardList: string[]',
                    file: 'packages/ui/src/cards.ts',
                    line: 1,
                  },
                ],
              },
            ],
          },
        ],
      },
      '2026-10-28T00:00:00.000Z',
      'v1.2.0',
    )
    const result = await get<PublicApiSearchResult>('/api/api-surface/search?q=card')
    expect(
      result.hits.map((hit) => [hit.importPath, hit.symbol.name, hit.match, hit.deprecated]),
    ).toEqual([
      ['@acme/ui', 'card', 'exact', true],
      ['@acme/ui/cards', 'cardList', 'prefix', false],
    ])
    expect(result.hits[0]).toMatchObject({ ref: 'v1.2.0', removed: false, subpath: '.' })
    expect(result.facets.matches).toEqual([
      { value: 'exact', count: 1 },
      { value: 'prefix', count: 1 },
    ])
    expect(result.facets.subpaths).toEqual([
      { value: '.', count: 1 },
      { value: './cards', count: 1 },
    ])
    expect(result.facets.kinds).toEqual([
      { value: 'function', count: 1 },
      { value: 'variable', count: 1 },
    ])
    const prefixOnly = await get<PublicApiSearchResult>(
      '/api/api-surface/search?q=card&match=prefix&subpath=./cards',
    )
    expect(prefixOnly.hits.map((hit) => hit.symbol.name)).toEqual(['cardList'])
    expect(prefixOnly.facets.matches).toHaveLength(2)
    expect(await status('/api/api-surface/search?q=card&match=fuzzy')).toBe(400)

    const scene = await get<PublicApiSearchResult>('/api/api-surface/search?q=scene')
    expect(scene.hits.map((hit) => [hit.package, hit.removed, hit.ref])).toEqual([
      ['@games/engine', false, undefined],
    ])
    const inRepo = await get<PublicApiSearchResult>(
      '/api/api-surface/search?q=card&repo=work:games/a',
    )
    expect(inRepo.hits).toEqual([])
    expect(inRepo.facets.repos).toEqual([{ value: 'work:libs/ui', count: 2 }])
  })

  test('search marks symbols of packages their repository dropped', async () => {
    const other = { ...ui('1.0.0', ['tab']), name: '@acme/other', dir: 'packages/other' }
    await add('libs/ui', { packages: [other] }, '2026-10-25T00:00:00.000Z')
    await add('libs/ui', { packages: [other] }, '2026-10-26T00:00:00.000Z')
    const result = await get<PublicApiSearchResult>('/api/api-surface/search?q=dialog')
    expect(result.hits.map((hit) => [hit.package, hit.removed])).toEqual([['@acme/ui', true]])
  })

  test('narrow grants see neither packages nor hits of other repositories', async () => {
    await catalogReach('off')
    const list = await get<PublicApiPackageList>('/api/api-surface/packages', asGames)
    expect(list.packages.map((p) => p.name)).toEqual(['@games/engine'])
    expect(list.facets.repos).toEqual([{ value: 'work:games/a', count: 1 }])
    const search = await get<PublicApiSearchResult>('/api/api-surface/search?q=renders', asGames)
    expect(search.hits.map((hit) => hit.symbol.name)).toEqual(['scene'])
    expect(search.facets.packages).toEqual([{ value: '@games/engine', count: 1 }])
  })
})

const everything = () => true

describe('symbol route', () => {
  test('answers one symbol with the versions where it changed', async () => {
    const card = await get<PublicApiSymbol>('/api/api-surface/symbol?package=@acme/ui&name=card')
    expect(card).toMatchObject({
      package: '@acme/ui',
      version: '1.1.0',
      ref: 'v1.1.0',
      subpath: '.',
      importPath: '@acme/ui',
      alsoIn: [],
    })
    expect(card.symbol.signature).toBe('function card(): void')
    expect(card.history).toEqual({
      changes: [
        {
          version: '1.1.0',
          ref: 'v1.1.0',
          analyzedAt: '2026-10-10T00:00:00.000Z',
          change: 'added',
          after: 'function card(): void',
        },
      ],
      versions: 3,
      capped: false,
    })

    const link = await get<PublicApiSymbol>(
      '/api/api-surface/symbol?package=@acme/ui&name=link&version=1.0.0',
    )
    expect(link.history.changes.map((change) => [change.version, change.change])).toEqual([
      ['1.1.0', 'removed'],
      ['1.0.0', 'added'],
    ])
  })

  test('caps the history and rejects bad limits', async () => {
    const capped = await get<PublicApiSymbol>(
      '/api/api-surface/symbol?package=@acme/ui&name=button&limit=2',
    )
    expect(capped.history).toEqual({ changes: [], versions: 2, capped: true })
    for (const limit of ['0', '101', 'two', '1.5'])
      // oxlint-disable-next-line no-await-in-loop -- one request per case
      expect(
        await status(`/api/api-surface/symbol?package=@acme/ui&name=button&limit=${limit}`),
      ).toBe(400)
    expect(await status('/api/api-surface/symbol?package=@acme/ui')).toBe(400)
  })

  test('symbols and packages nobody may read are not found', async () => {
    expect(await status('/api/api-surface/symbol?package=@acme/ui&name=missing')).toBe(404)
    expect(await status('/api/api-surface/symbol?package=@acme/none&name=button')).toBe(404)
    expect(await status('/api/api-surface/symbol?package=@acme/ui&name=card', asGames)).toBe(200)
    await catalogReach('off')
    expect(await status('/api/api-surface/symbol?package=@acme/ui&name=card', asGames)).toBe(404)
    expect(await status('/api/api-surface/symbol?package=@games/engine&name=scene', asGames)).toBe(
      200,
    )
  })

  test('answers from the cache until the records the caller sees change', async () => {
    const catalog = createApiCatalog({ analyses: store.analyses, refreshMs: 0 })
    const cache = createFleetCache()
    let loads = 0
    const read = (canRead: (repo: { path: string }) => boolean) =>
      cachedCatalog(cache, catalog, canRead, 'api-surface/symbol?name=card', async () => {
        loads += 1
        return catalog.symbol(canRead, { package: '@acme/ui', name: 'card', limit: 20 })
      })
    const first = await read(everything)
    expect(await read(everything)).toBe(first)
    expect(loads).toBe(1)
    await read((repo) => repo.path === 'games/a')
    expect(loads).toBe(2)
    await add(
      'libs/ui',
      { packages: [ui('1.1.0', ['button', 'card', 'dialog', 'menu'])] },
      '2026-10-29T00:00:00.000Z',
    )
    expect((await read(everything))?.analysisId).toBe(first?.analysisId)
    expect(loads).toBe(3)
  })
})

const rpc = (body: unknown, headers: Record<string, string>) =>
  app.request('/mcp', {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'user-agent': 'claude-code/2.1.0 (test)',
    },
    body: JSON.stringify(body),
  })

const hubMap: Record<string, { hub: string; extra?: Record<string, unknown> }> = {
  find_packages: { hub: 'package_search' },
  package_location: { hub: 'package_inspect', extra: { mode: 'location' } },
  package_api: { hub: 'package_inspect', extra: { mode: 'api' } },
  package_changes: { hub: 'package_changes' },
  package_usage: { hub: 'package_inspect', extra: { mode: 'usage' } },
  package_docs: { hub: 'package_inspect', extra: { mode: 'docs' } },
  package_source: { hub: 'package_inspect', extra: { mode: 'source' } },
  evaluate_dependency: { hub: 'package_inspect', extra: { mode: 'evaluate' } },
  check_commit_message: { hub: 'commits' },
  release_rules: { hub: 'releases', extra: { action: 'rules' } },
  release_status: { hub: 'releases', extra: { action: 'status' } },
  release_changes: { hub: 'releases', extra: { action: 'changes' } },
  code_review: { hub: 'code_review' },
  report_secret_exposure: { hub: 'report_secret_exposure' },
}

const callTool = async (
  name: string,
  args: Record<string, unknown>,
  headers: Record<string, string>,
) => {
  const mapped = hubMap[name]
  const response = await rpc(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: mapped
        ? { name: mapped.hub, arguments: { ...mapped.extra, ...args } }
        : { name, arguments: args },
    },
    headers,
  )
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    result: { content: { text: string }[]; isError?: boolean }
  }
  return body.result
}

const kitPackage = (name: string, dir: string, exported: string[]) => ({
  ...ui('1.0.0', exported),
  name,
  dir,
})
const foundText = async (args: Record<string, unknown>) =>
  (await callTool('find_packages', args, asAdmin)).content[0]?.text ?? ''
const calcSymbol = (name: string, file: string) => ({
  name,
  kind: 'function' as const,
  signature: `function ${name}(): void`,
  file,
  line: 1,
})
describe('package search', () => {
  test('find_packages caps a search, puts the closest names first and the exports first for a kind', async () => {
    await add(
      'libs/kit',
      {
        packages: [
          kitPackage('@acme/widget-extra', 'packages/extra', ['gadget']),
          kitPackage('@acme/widget', 'packages/widget', ['widget']),
          kitPackage('@acme/widgetry', 'packages/widgetry', ['gizmo']),
        ],
      },
      '2026-10-06T00:00:00.000Z',
    )
    const capped = await foundText({ query: 'widget', limit: 1 })
    const packages = capped.slice(capped.indexOf('## Organization packages'))
    expect(packages).toStartWith('## Organization packages\n- **@acme/widget**@1.0.0')
    expect(packages).toContain('…and 2 more packages; narrow the query.')
    expect(packages).not.toContain('@acme/widgetry')
    const plain = await foundText({ query: 'widget' })
    expect(plain.indexOf('## Organization packages')).toBeLessThan(
      plain.indexOf('## Exports of organization packages'),
    )
    expect(plain).not.toContain('more packages')
    const kinds = await foundText({ query: 'widget', kind: 'function' })
    expect(kinds.indexOf('## Exports of organization packages')).toBeGreaterThanOrEqual(0)
    expect(kinds.indexOf('## Exports of organization packages')).toBeLessThan(
      kinds.indexOf('## Organization packages'),
    )
  })

  test('export search puts hand-written top-level names before members and generated code', async () => {
    await add(
      'libs/calc',
      {
        packages: [
          {
            ...ui('1.0.0', []),
            name: '@acme/calc',
            dir: '.',
            entries: [
              {
                subpath: '.',
                file: 'src/index.ts',
                symbols: [
                  calcSymbol('RecalcX', 'gen/recalc.pb.go'),
                  calcSymbol('RecalcGen', 'generated/recalc.ts'),
                  calcSymbol('RecalcPb', 'src/proto/recalc_pb.d.ts'),
                  calcSymbol('Recalc.Reset', 'src/recalc.ts'),
                  calcSymbol('RecalcLong', 'src/recalc.ts'),
                ],
              },
            ],
          },
        ],
      },
      '2026-10-07T00:00:00.000Z',
    )
    const { hits } = await createApiCatalog({ analyses: store.analyses }).search(() => true, 'reca')
    expect(hits.map((hit) => hit.symbol.name)).toEqual([
      'RecalcLong',
      'Recalc.Reset',
      'RecalcX',
      'RecalcPb',
      'RecalcGen',
    ])
  })
})

describe('removed packages', () => {
  const kit = { ...ui('2.0.0', ['button']), name: '@acme/kit' }
  const other = { ...ui('1.0.0', ['tab']), name: '@acme/other', dir: 'packages/other' }

  test('are marked once two non-empty default branch runs lack them, with their likely new name', async () => {
    await add('libs/ui', { packages: [kit] }, '2026-10-25T00:00:00.000Z')
    const once = await createApiCatalog({ analyses: store.analyses }).packages(() => true)
    expect(once.find((p) => p.name === '@acme/ui')?.removed).toBeUndefined()

    await add('libs/ui', { packages: [kit] }, '2026-10-26T00:00:00.000Z')
    const list = await get<PublicApiPackageList>('/api/api-surface/packages')
    const removed = list.packages.find((p) => p.name === '@acme/ui')
    expect(removed?.version).toBe('1.1.0')
    expect(removed?.removed).toEqual({ at: '2026-10-25T00:00:00.000Z', renamedTo: '@acme/kit' })
    expect(list.packages.find((p) => p.name === '@acme/kit')?.removed).toBeUndefined()

    const detail = await get<PublicApiPackageDetail>('/api/api-surface/package?name=@acme/ui')
    expect(detail.removed?.renamedTo).toBe('@acme/kit')

    const packages = await callTool('find_packages', {}, asAdmin)
    const text = packages.content[0]?.text ?? ''
    expect(text.indexOf('Removed from their repositories')).toBeLessThan(
      text.indexOf('**@acme/ui**'),
    )
    expect(text).toContain(
      '**Removed:** `libs/ui` dropped @acme/ui on 2026-10-25; do not use it in new code',
    )
    const api = await callTool('package_api', { package: '@acme/ui' }, asAdmin)
    expect(api.content[0]?.text).toStartWith('**Removed:**')
  })

  test('point at repositories that still have them and resolve there by default', async () => {
    await add('libs/ui', { packages: [] }, '2026-10-24T00:00:00.000Z')
    await add('libs/ui', { packages: [] }, '2026-10-24T01:00:00.000Z')
    const empty = await createApiCatalog({ analyses: store.analyses }).packages(() => true)
    expect(empty.find((p) => p.name === '@acme/ui')?.removed).toBeUndefined()

    await add('libs/ui', { packages: [other] }, '2026-10-25T00:00:00.000Z')
    await add('libs/ui', { packages: [other] }, '2026-10-26T00:00:00.000Z')
    await add('games/a', { packages: [ui('1.2.0', ['button'])] }, '2026-10-27T00:00:00.000Z')

    const list = await get<PublicApiPackageList>('/api/api-surface/packages')
    const removed = list.packages.find((p) => p.name === '@acme/ui' && p.repo.path === 'libs/ui')
    expect(removed?.removed?.movedTo).toEqual([{ forge: 'work', path: 'games/a' }])
    expect(
      list.packages.find((p) => p.name === '@acme/ui' && p.repo.path === 'games/a')?.removed,
    ).toBeUndefined()

    const detail = await get<PublicApiPackageDetail>('/api/api-surface/package?name=@acme/ui')
    expect(detail.repo.path).toBe('games/a')
    expect(detail.removed).toBeUndefined()
    const old = await get<PublicApiPackageDetail>(
      '/api/api-surface/package?name=@acme/ui&repo=work:libs/ui',
    )
    expect(old.removed?.movedTo).toEqual([{ forge: 'work', path: 'games/a' }])
  })

  test('removed in two repositories, they point at neither', async () => {
    await add('games/a', { packages: [ui('1.2.0', ['button'])] }, '2026-10-21T00:00:00.000Z')
    for (const repo of ['libs/ui', 'games/a'])
      for (const day of ['25', '26'])
        // oxlint-disable-next-line no-await-in-loop -- records must keep their order
        await add(repo, { packages: [other] }, `2026-10-${day}T00:00:00.000Z`)
    const list = await get<PublicApiPackageList>('/api/api-surface/packages')
    expect(
      list.packages.filter((p) => p.name === '@acme/ui').map((p) => p.removed?.movedTo),
    ).toEqual([undefined, undefined])
    expect(list.packages.filter((p) => p.name === '@acme/ui' && p.removed)).toHaveLength(2)
  })
})

const releaseToolsOf = async (headers: Record<string, string>) =>
  (
    (await (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers)).json()) as {
      result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }
    }
  ).result.tools.filter((tool) => tool.name === 'releases')

const toolNamesOf = async (headers: Record<string, string>) =>
  (
    (await (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers)).json()) as {
      result: { tools: { name: string }[] }
    }
  ).result.tools.map((tool) => tool.name)

describe('MCP endpoint', () => {
  test('a path that does not exist is refused within the caller own grants and nowhere else', async () => {
    const own = await callTool(
      'check_commit_message',
      { repo: 'games/typo', message: 'x' },
      asAdmin,
    )
    expect(own.isError).toBe(true)
    expect(own.content[0]?.text).toBe(
      'Holtkeeper knows no repository games/typo: check the path (as group/app or a git remote URL).',
    )
    const known = await callTool('check_commit_message', { repo: 'games/a', message: 'x' }, asAdmin)
    expect(known.content[0]?.text).not.toContain('knows no repository')
    const outside = await callTool(
      'check_commit_message',
      { repo: 'games/typo', message: 'x' },
      asGames,
    )
    expect(outside.isError).toBe(true)
    expect(outside.content[0]?.text).not.toContain('knows no repository')
    expect(outside.content[0]?.text).toContain('No readable repository games/typo')
  })

  test('rejects anonymous requests and answers tools for token holders', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})).status).toBe(401)

    const created = await app.request('/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { ...asGames, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'laptop', expiresInDays: 30 }),
    })
    expect(created.status).toBe(201)
    const { secret, token } = (await created.json()) as CreateMcpTokenResult
    expect(secret).toStartWith('hk_mcp_')
    expect(token).toMatchObject({ name: 'laptop', expiresAt: '2026-11-29T12:00:00.000Z' })
    const bearer = { authorization: `Bearer ${secret}` }

    const init = await rpc(
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 't', version: '1' },
        },
      },
      bearer,
    )
    expect(init.status).toBe(200)
    const list = (await (
      await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, bearer)
    ).json()) as {
      result: { tools: { name: string }[] }
    }
    expect(list.result.tools.map((t) => t.name)).toEqual([
      'package_search',
      'package_inspect',
      'package_changes',
      'commits',
      'code_review',
      'jira_read',
      'jira_write',
      'figma_inspect',
      'figma_export',
      'figma_find',
      'releases',
      'report_secret_exposure',
    ])

    const reached = await callTool('find_packages', {}, bearer)
    expect(reached.content[0]?.text).toContain('**@acme/ui**@1.1.0')
    await catalogReach('off')
    const packages = await callTool('find_packages', {}, bearer)
    expect(packages.content[0]?.text).toContain('**@games/engine**@0.1.0')
    expect(packages.content[0]?.text).not.toContain('@acme/ui')
    const hidden = await callTool('package_api', { package: '@acme/ui' }, bearer)
    expect(hidden.isError).toBe(true)
    const rules = await callTool('repo_rules', { repo: 'work:games/a' }, bearer)
    expect(rules.isError).toBe(true)
    expect(rules.content[0]?.text).toContain('rules are read by the review bot only')

    const tokens = await get<McpTokenList>('/api/api-surface/mcp/tokens', bearer)
    expect(tokens.tokens.map((t) => t.name)).toEqual(['laptop'])
    expect(
      (
        await app.request('/api/api-surface/mcp/tokens', {
          method: 'POST',
          headers: { ...bearer, 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'more' }),
        })
      ).status,
    ).toBe(401)

    const revoked = await app.request(`/api/api-surface/mcp/tokens/${token.id}`, {
      method: 'DELETE',
      headers: asGames,
    })
    expect(revoked.status).toBe(204)
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, bearer)).status).toBe(401)
  })

  test('never offers release_step; release read tools to every token', async () => {
    const created = await app.request('/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { ...asAdmin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'releaser' }),
    })
    const releaser = (await created.json()) as CreateMcpTokenResult
    const bearer = { authorization: `Bearer ${releaser.secret}` }
    expect((await releaseToolsOf(bearer)).map((tool) => tool.name)).toEqual(['releases'])
    const readTools = await releaseToolsOf(asAdmin)
    expect(readTools.map((tool) => tool.name)).toEqual(['releases'])
    expect(readTools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true)
    const chosen = (await (
      await app.request('/api/api-surface/mcp/tokens', {
        method: 'POST',
        headers: { ...asAdmin, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'reader' }),
      })
    ).json()) as CreateMcpTokenResult
    expect(
      (await releaseToolsOf({ authorization: `Bearer ${chosen.secret}` })).map((tool) => tool.name),
    ).toEqual(['releases'])
    const rules = await callTool(
      'release_rules',
      { repo: 'work:games/a' },
      { authorization: `Bearer ${chosen.secret}` },
    )
    expect(rules.content[0]?.text).toContain('# How `games/a` releases')
  })

  test('every token serves every tool, whatever tool choices it is sent with', async () => {
    const created = (await (
      await app.request('/api/api-surface/mcp/tokens', {
        method: 'POST',
        headers: { ...asGames, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'plain', toolsets: ['reviews'] }),
      })
    ).json()) as CreateMcpTokenResult
    expect(Object.keys(created.token)).not.toContain('toolsets')
    const tools = await toolNamesOf({ authorization: `Bearer ${created.secret}` })
    expect(tools).toEqual(await toolNamesOf(asGames))
    expect(tools).toContain('jira_read')
    expect(tools).toContain('jira_write')
    expect(tools).toContain('figma_inspect')
    expect(tools).toContain('figma_export')
    expect(tools).toContain('figma_find')
    expect(tools).toContain('package_search')
    expect(tools).toContain('package_inspect')
    expect(tools).toContain('package_changes')
    const put = await app.request(`/api/api-surface/mcp/tokens/${created.token.id}/toolsets`, {
      method: 'PUT',
      headers: { ...asGames, 'content-type': 'application/json' },
      body: JSON.stringify({ toolsets: [] }),
    })
    expect(put.status).toBe(404)
  })

  test('disables MCP tool scopes per token and updates them with PATCH', async () => {
    const created = (await (
      await app.request('/api/api-surface/mcp/tokens', {
        method: 'POST',
        headers: { ...asGames, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'narrow',
          disabledScopes: ['jira', 'confluence'],
        }),
      })
    ).json()) as CreateMcpTokenResult
    expect(created.token.disabledScopes).toEqual(['jira', 'confluence'])
    const bearer = { authorization: `Bearer ${created.secret}` }

    const initialTools = await toolNamesOf(bearer)
    expect(initialTools).not.toContain('jira_read')
    expect(initialTools).not.toContain('jira_write')
    expect(initialTools).not.toContain('confluence_read')
    expect(initialTools).toContain('package_search')
    expect(initialTools).toContain('figma_inspect')

    const denied = await callTool('jira_read', { key: 'DGT-1' }, bearer)
    expect(denied.isError).toBe(true)
    expect(denied.content[0]?.text).toContain('"jira" tool scope is turned off')

    const patchPkg = await app.request(`/api/api-surface/mcp/tokens/${created.token.id}`, {
      method: 'PATCH',
      headers: { ...asGames, 'content-type': 'application/json' },
      body: JSON.stringify({ disabledScopes: ['packages'] }),
    })
    expect(patchPkg.status).toBe(204)
    const pkgTools = await toolNamesOf(bearer)
    expect(pkgTools).not.toContain('package_search')
    expect(pkgTools).not.toContain('package_inspect')
    expect(pkgTools).not.toContain('package_changes')
    expect(pkgTools).toContain('jira_read')

    expect((await app.request('/api/api-surface/packages', { headers: bearer })).status).toBe(401)

    const patchClear = await app.request(`/api/api-surface/mcp/tokens/${created.token.id}`, {
      method: 'PATCH',
      headers: { ...asGames, 'content-type': 'application/json' },
      body: JSON.stringify({ disabledScopes: [] }),
    })
    expect(patchClear.status).toBe(204)
    expect(await toolNamesOf(bearer)).toContain('package_search')
  })

  test('tools render APIs, versions and diffs, and usage is counted', async () => {
    const api = await callTool('package_api', { package: '@acme/ui', version: '1.0.0' }, asAdmin)
    expect(api.content[0]?.text).toContain('# @acme/ui@1.0.0')
    expect(api.content[0]?.text).toContain('Other recorded versions: head, 1.1.0.')

    const symbol = await callTool('package_api', { package: '@acme/ui', symbol: 'card' }, asAdmin)
    expect(symbol.content[0]?.text).toContain("import { card } from '@acme/ui'")

    const versions = await callTool('package_changes', { package: '@acme/ui' }, asAdmin)
    expect(versions.content[0]?.text).toContain(
      '- 1.1.0 tag `v1.1.0`, 2026-10-10, 2 exports — since 1.0.0: 1 removed, 0 changed, 1 added',
    )

    const diff = await callTool(
      'package_changes',
      { package: '@acme/ui', from: '1.1.0', to: 'head' },
      asAdmin,
    )
    expect(diff.content[0]?.text).toContain('## added: `@acme/ui → dialog` (function)')

    const missing = await callTool('package_api', { package: 'ui' }, asAdmin)
    expect(missing).toMatchObject({ isError: true })
    expect(missing.content[0]?.text).toContain('Similar: @acme/ui')

    const usage = await get<McpUsageOverview>('/api/api-surface/mcp/usage?days=7')
    expect(usage.totals).toEqual({ calls: 5, errors: 1, people: 1 })
    expect(usage.days.at(-1)).toEqual({ date: '2026-10-30', calls: 5, errors: 1 })
    expect(usage.tools).toEqual([
      { tool: 'package_inspect', calls: 3, errors: 1 },
      { tool: 'package_changes', calls: 2, errors: 0 },
    ])
    expect(usage.packages[0]).toEqual({ name: '@acme/ui', calls: 4 })
    expect(usage.clients).toEqual([{ client: 'claude-code/2.1.0', calls: 5 }])
    expect(usage.recent[0]).toMatchObject({
      tool: 'package_inspect',
      ok: false,
      principal: 'header:jane',
    })
    expect(usage.endpoint).toBe('http://localhost/mcp')

    const own = await get<McpUsageOverview>('/api/api-surface/mcp/usage', asGames)
    expect(own.people).toEqual([])
    expect(own.recent).toEqual([])
  })

  test('package_location answers over MCP and counts the package, not the path below it', async () => {
    const found = await callTool(
      'package_location',
      { package: '@acme/ui@1.1.0', symbol: 'card' },
      asAdmin,
    )
    const text = found.content[0]?.text ?? ''
    expect(text).toContain('# @acme/ui 1.1.0 (organization, npm)')
    expect(text).toContain('Repository: `libs/ui`\n')
    expect(text).toContain('Ref: tag v1.1.0, commit unknown')
    expect(text).toContain('Symbol: card (function) at packages/ui/src/index.ts:1')
    const usage = await get<McpUsageOverview>('/api/api-surface/mcp/usage?days=7')
    expect(usage.packages[0]).toEqual({ name: '@acme/ui', calls: 1 })
  })

  // src bug: same fromToken lookup as above; token calls are not counted.
  test('usage per person and token stays with its owner unless the viewer may read users', async () => {
    const created = await app.request('/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { ...asGames, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'laptop' }),
    })
    const { secret, token } = (await created.json()) as CreateMcpTokenResult
    const bearer = { authorization: `Bearer ${secret}` }
    await callTool('find_packages', {}, bearer)
    expect(await callTool('package_api', { package: 'nope' }, bearer)).toMatchObject({
      isError: true,
    })
    await callTool('find_packages', {}, asGames)
    await callTool('find_packages', {}, asAdmin)

    const own = await get<McpUsageOverview>('/api/api-surface/mcp/usage?days=7', asGames)
    const bob = {
      id: 'header:bob',
      name: 'bob',
      calls: 3,
      errors: 1,
      lastAt: '2026-10-30T12:00:00.000Z',
      tools: [
        { tool: 'package_search', calls: 2 },
        { tool: 'package_inspect', calls: 1 },
      ],
      packages: [{ name: 'nope', calls: 1 }],
      clients: [{ client: 'claude-code/2.1.0', calls: 3 }],
      daily: [0, 0, 0, 0, 0, 0, 3],
      dailyErrors: [0, 0, 0, 0, 0, 0, 1],
      activeTokens: 1,
    }
    expect(own.people).toEqual([bob])
    expect(own.me).toEqual(bob)
    expect(own.tokens).toEqual([{ id: token.id, calls: 2 }])
    expect(own.recent.map((call) => call.principal)).toEqual([
      'header:bob',
      'header:bob',
      'header:bob',
    ])

    const all = await get<McpUsageOverview>('/api/api-surface/mcp/usage?days=7')
    expect(all.people.map((person) => [person.id, person.calls])).toEqual([
      ['header:bob', 3],
      ['header:jane', 1],
    ])
    expect(all.people[0]).toMatchObject({ activeTokens: 1 })
    expect(all.me).toMatchObject({ id: 'header:jane', calls: 1, errors: 0, activeTokens: 0 })
    expect(all.tokens).toEqual([])
  })
})

const gameUsage = (version: string): UsagesData => ({
  packages: [
    {
      name: '@acme/ui',
      versions: [version],
      ranges: [`^${version}`],
      workspaces: ['root'],
      count: 3,
      files: 2,
      exports: [
        {
          name: 'link',
          subpath: '.',
          count: 1,
          files: 1,
          kinds: { call: 1 },
          members: [],
          props: [],
          spread: 0,
          sites: [
            {
              file: 'src/menu.ts',
              line: 4,
              column: 3,
              kind: 'call',
              snippet: "link('/home')",
              snippetLine: 4,
            },
          ],
        },
        {
          name: 'button',
          subpath: '.',
          count: 2,
          files: 1,
          kinds: { jsx: 2 },
          members: [],
          props: [{ name: 'variant', count: 2 }],
          spread: 0,
          sites: [
            {
              file: 'src/hud.tsx',
              line: 9,
              column: 7,
              kind: 'jsx',
              props: ['variant'],
              snippet: '<Button variant="ghost" />',
              snippetLine: 9,
            },
          ],
          truncated: 1,
        },
      ],
    },
  ],
  files: 12,
  types: { status: 'used', projects: ['tsconfig.json'], sites: 0 },
})

const affectedOf = async (extra: Record<string, unknown>) => {
  const result = await callTool(
    'package_changes',
    { package: '@acme/ui', from: '1.0.0', to: '1.1.0', ...extra },
    asAdmin,
  )
  const text = result.content[0]?.text ?? ''
  return text.slice(text.indexOf('## Uses the upgrade affects'))
}
const bigNames = Array.from({ length: 600 }, (_, i) => `widgetPart${String(i).padStart(4, '0')}`)

const bigPackage = (version: string, exported: string[]) => ({
  ...ui(version, exported),
  name: '@acme/big',
  dir: '.',
})

const bigChanges = async (extra: Record<string, unknown>) =>
  (
    await callTool(
      'package_changes',
      { package: '@acme/big', from: '1.0.0', to: '2.0.0', ...extra },
      asAdmin,
    )
  ).content[0]?.text ?? ''
describe('usage routes and tools', () => {
  beforeEach(async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/a' },
      kind: 'usages',
      createdAt: '2026-10-21T00:00:00.000Z',
      data: gameUsage('1.0.0'),
    })
  })

  test('shows who uses a package, the sites and what one repository uses', async () => {
    const usage = await get<PackageUsageView>('/api/api-surface/usages/package?name=@acme/ui')
    expect(usage.versions).toEqual(['1.0.0'])
    expect(usage.repos.map((r) => [r.repo.path, r.count, r.exports.map((e) => e.name)])).toEqual([
      ['games/a', 3, ['link', 'button']],
    ])
    expect(usage.repos[0]?.exports[0]).not.toHaveProperty('sites')
    expect(usage.exports.find((e) => e.name === 'button')?.props).toEqual([
      { name: 'variant', count: 2 },
    ])

    const sites = await get<UsageSitesView>(
      '/api/api-surface/usages/sites?package=@acme/ui&prop=variant',
    )
    expect(sites.sites.map((s) => [s.origin.path, s.export, s.site.file])).toEqual([
      ['games/a', 'button', 'src/hud.tsx'],
    ])

    const repo = await get<RepoUsageView>('/api/api-surface/usages/repo?repo=work:games/a', asGames)
    expect(repo.packages).toEqual([
      {
        name: '@acme/ui',
        versions: ['1.0.0'],
        ranges: ['^1.0.0'],
        local: false,
        count: 3,
        files: 2,
        exports: 2,
      },
    ])
    const hidden = await app.request('/api/api-surface/usages/repo?repo=work:games/a', {
      headers: { 'x-forwarded-user': 'eve', 'x-forwarded-groups': 'nobody' },
    })
    expect(hidden.status).toBe(404)
  })

  test('package_changes shows the uses of the repository asked for, unless it publishes the package', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/b' },
      kind: 'usages',
      createdAt: '2026-10-21T00:00:00.000Z',
      data: gameUsage('1.0.0'),
    })
    const consumer = await affectedOf({ repo: 'work:games/a' })
    expect(consumer).toContain('### `games/a` (1.0.0) — 1 uses')
    expect(consumer).not.toContain('games/b')
    expect(consumer).toEndWith(
      "1 other repository is affected too; call with `from: '1.0.0'`, `to: '1.1.0'` and without `repo` for all of them.",
    )
    const publisher = await affectedOf({ repo: 'work:libs/ui' })
    expect(publisher).toContain('### `games/a` (1.0.0) — 1 uses')
    expect(publisher).toContain('### `games/b` (1.0.0) — 1 uses')
    expect(publisher).not.toContain('affected too')
    expect(await affectedOf({})).toBe(publisher)
  })

  test('package_changes shortens an oversized part on its own when several are asked for', async () => {
    await add(
      'libs/big',
      { packages: [bigPackage('1.0.0', ['widget'])] },
      '2026-10-02T00:00:00.000Z',
      'v1.0.0',
    )
    await add(
      'libs/big',
      { packages: [bigPackage('2.0.0', bigNames)] },
      '2026-10-03T00:00:00.000Z',
      'v2.0.0',
    )
    const all = await bigChanges({})
    const cut = all.indexOf("pass `include: ['api']` for all of it")
    expect(cut).toBeGreaterThan(0)
    expect(all.indexOf('## Uses the upgrade affects')).toBeGreaterThan(cut)
    expect(all).not.toContain('widgetPart0599')
    const head = all.slice(0, cut)
    expect((head.match(/^```/gm) ?? []).length % 2).toBe(0)
    const apiOnly = await bigChanges({ include: ['api'] })
    expect(apiOnly.length).toBeGreaterThan(24_000)
    expect(apiOnly).toContain('widgetPart0599')
    expect(apiOnly).not.toContain('pass `include:')
    expect(apiOnly).not.toContain('output cut')
  })

  test('counts the uses of the packages one repository defines', async () => {
    const published = await get<PublishedPackagesView>(
      '/api/api-surface/usages/published?repo=work:libs/ui',
    )
    expect(published.packages).toEqual([
      {
        name: '@acme/ui',
        version: '1.1.0',
        description: 'Buttons and links',
        private: false,
        dir: 'packages/ui',
        exports: 3,
        repos: 1,
        count: 3,
        files: 2,
      },
    ])
    const games = await get<PublishedPackagesView>(
      '/api/api-surface/usages/published?repo=work:games/a',
    )
    expect(games.packages.map((p) => [p.name, p.repos])).toEqual([['@games/engine', 0]])
    await catalogReach('off')
    const hidden = await get<PublishedPackagesView>(
      '/api/api-surface/usages/published?repo=work:libs/ui',
      asGames,
    )
    expect(hidden.packages).toEqual([])
  })

  test('joins an API diff with the uses it breaks', async () => {
    const impact = await get<UpgradeImpactView>(
      '/api/api-surface/usages/impact?package=@acme/ui&from=1.0.0&to=1.1.0',
    )
    expect([impact.from.version, impact.to.version]).toEqual(['1.0.0', '1.1.0'])
    expect(
      impact.impact.items.map((i) => [i.level, i.change.name, i.repos[0]?.origin.path]),
    ).toEqual([['breaking', 'link', 'games/a']])

    const text = await callTool(
      'package_changes',
      { package: '@acme/ui', from: '1.0.0', to: '1.1.0' },
      asAdmin,
    )
    const changes = text.content[0]?.text ?? ''
    expect(changes).toStartWith('@acme/ui 1.0.0 → 1.1.0 (organization package, `libs/ui`)')
    expect(changes).toContain('## removed: `@acme/ui → link`')
    expect(changes).not.toContain('## Changelog and migration notes')
    const affected = changes.slice(changes.indexOf('## Uses the upgrade affects'))
    expect(affected).toContain('## breaking: removed `@acme/ui` → link (1 uses)')
    expect(affected).toContain("link('/home')")
    const apiOnly = await callTool(
      'package_changes',
      { package: '@acme/ui', from: '1.0.0', to: '1.1.0', include: ['api'] },
      asAdmin,
    )
    expect(apiOnly.content[0]?.text).not.toContain('## Uses the upgrade affects')
    const fromConsumer = await callTool(
      'package_changes',
      { package: '@acme/ui', from: '1.0.0', to: '1.1.0', repo: 'work:games/a' },
      asAdmin,
    )
    expect(fromConsumer.isError).toBeUndefined()
    expect(fromConsumer.content[0]?.text).toBe(changes)

    const used = await callTool('package_usage', { package: '@acme/ui' }, asAdmin)
    expect(used.content[0]?.text).toContain('- `games/a` 1.0.0')
    expect(used.content[0]?.text).toContain('## Exports used\n- **button** from `@acme/ui`')
    expect(used.content[0]?.text?.match(/repositor(y|ies)/g)).toHaveLength(1)
    expect(used.content[0]?.text).not.toContain('`src/hud.tsx:9`')
    const found = await callTool(
      'package_usage',
      { package: '@acme/ui', export: 'button' },
      asAdmin,
    )
    expect(found.content[0]?.text).toContain('`src/hud.tsx:9` — jsx props `variant`')
    const code = await callTool('package_usage', { package: '@acme/ui', code: true }, asAdmin)
    expect(code.content[0]?.text).toContain('`src/hud.tsx:9`')
    const packages = await callTool('find_packages', { repo: 'work:games/a' }, asAdmin)
    expect(packages.content[0]?.text).toContain(
      '- **@acme/ui** 1.0.0 — 3 uses in 2 files, 2 exports',
    )
  })
})

describe('evaluate_dependency', () => {
  beforeEach(async () => {
    const moment = {
      name: 'moment',
      versions: ['2.29.1'],
      ranges: ['^2.29.0'],
      workspaces: ['root'],
      count: 4,
      files: 3,
      exports: [],
    }
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/a' },
      kind: 'usages',
      createdAt: '2026-10-20T00:00:00.000Z',
      data: { packages: [moment], files: 10, types: { status: 'used', projects: [], sites: 0 } },
    })
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/a' },
      kind: 'audit',
      createdAt: '2026-10-20T00:01:00.000Z',
      data: {
        scanner: 'osv-scanner',
        findings: [
          {
            id: 'GHSA-wc69-rhjr-hc9g',
            aliases: ['CVE-2022-31129'],
            summary: 'Inefficient parsing of RFC 2822 dates',
            severity: 'high',
            url: 'https://osv.dev/GHSA-wc69-rhjr-hc9g',
            package: { name: 'moment', version: '2.29.1', ecosystem: 'npm' },
            source: 'package-lock.json',
            fixedVersions: ['2.29.4'],
          },
        ],
        ignored: [],
        expired: [],
      },
    })
    const policy = { allow: ['MIT'], deny: ['GPL-*'], ignore: [] }
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/a' },
      kind: 'licenses',
      createdAt: '2026-10-20T00:00:00.000Z',
      data: {
        tool: { name: 'osv-scanner' },
        policy,
        packages: [
          {
            name: 'moment',
            version: '2.29.1',
            ecosystem: 'npm',
            sources: ['package-lock.json'],
            licenses: ['MIT'],
            verdict: 'allowed',
          },
        ],
      },
    })
    await store.analyses.add({
      repo: { forge: 'work', path: 'libs/ui' },
      kind: 'licenses',
      createdAt: '2026-10-20T00:00:00.000Z',
      data: { tool: { name: 'osv-scanner' }, policy: { ...policy, deny: ['MIT'] }, packages: [] },
    })
  })

  test('joins uses, advisories and licenses', async () => {
    const result = await callTool(
      'evaluate_dependency',
      { package: 'moment', version: '2.29.1', repo: 'work:libs/ui' },
      asAdmin,
    )
    const text = result.content[0]?.text ?? ''
    expect(text).toContain('  - `games/a`: 2.29.1; 4 uses in 3 files\n')
    expect(text).toContain(
      '- high `GHSA-wc69-rhjr-hc9g` Inefficient parsing of RFC 2822 dates — **affects 2.29.1**, seen at 2.29.1 in `games/a`; fixed in 2.29.4',
    )
    expect(text).toContain('- 2.29.1: MIT — allowed in `games/a`')
    expect(text).toContain('- Under the license policy of `libs/ui`: denied (MIT).')
    expect(text).not.toContain('## Package size')
    expect(text).not.toContain('Repository rules')
  })

  test('advisories need audits:read', async () => {
    const result = await callTool('evaluate_dependency', { package: 'moment' }, asGames)
    const text = result.content[0]?.text ?? ''
    expect(text).toContain('No advisory in the newest audits of 0 repositories')
    expect(text).toContain('`games/a`: 2.29.1')
  })

  test('audits repo.analyzers turns off are left out', async () => {
    await store.settings.put({
      id: 'off',
      key: 'repo.analyzers',
      scope: { repos: ['work:games/a'] },
      value: { off: ['audit'] },
      secret: false,
      updatedAt: '2026-10-01T00:00:00.000Z',
    })
    const result = await callTool('evaluate_dependency', { package: 'moment' }, asAdmin)
    expect(result.content[0]?.text ?? '').toContain(
      'No advisory in the newest audits of 0 repositories',
    )
  })

  test('the package size comes from the library index', async () => {
    const vault = aesVault('v'.repeat(32))
    app = createApp({
      config,
      auth,
      store,
      vault,
      credentials: createCredentialService({ credentials: store.credentials, vault }),
      settings: builtinSettings,
      analyses: [],
      artifacts: memoryArtifactStore(),
      now: () => now,
    })
    const version = (number: string, size: LibraryPackageSize) =>
      store.libraries?.putVersion({
        ecosystem: 'npm',
        name: 'moment',
        version: number,
        roles: number === '2.29.1' ? ['used'] : ['latest'],
        usedBy: number === '2.29.1' ? ['work:games/a'] : [],
        sources: {},
        updatedAt: '2026-10-20T00:00:00.000Z',
        size,
      })
    await version('2.30.1', {
      main: 20_000,
      gzip: 72_500,
      entrypoints: 1,
      unpacked: 4_350_000,
      files: 600,
      dependencies: 0,
    })
    await version('2.29.1', {
      gzip: 70_000,
      entrypoints: 2,
      unpacked: 4_200_000,
      files: 580,
      dependencies: 1,
    })
    const result = await callTool('evaluate_dependency', { package: 'moment' }, asAdmin)
    const text = result.content[0]?.text ?? ''
    expect(text).toContain('## Package size')
    expect(text).toContain(
      '- `2.30.1`: 20.0 kB gzip for the main entry, 72.5 kB gzip of JS and CSS in 1 entrypoint, 4.35 MB unpacked in 600 files, 0 dependencies',
    )
    expect(text).toContain(
      '- `2.29.1`: 70.0 kB gzip of JS and CSS in 2 entrypoints, 4.20 MB unpacked in 580 files, 1 dependency',
    )
  })
})

describe('API catalog index', () => {
  test('keeps the commit a record ran on, so links can be pinned to it', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'libs/ui' },
      kind: 'api-surface',
      createdAt: '2026-10-25T00:00:00.000Z',
      ref: 'v1.2.0',
      sha: 'abc123def4567890',
      data: { packages: [ui('1.2.0', ['button'])] },
    })
    const catalog = createApiCatalog({ analyses: store.analyses })
    const found = await catalog.resolve(() => true, '@acme/ui', { version: '1.2.0' })
    expect(found?.record.sha).toBe('abc123def4567890')
    const older = await catalog.resolve(() => true, '@acme/ui', { version: '1.1.0' })
    expect(older?.record).not.toHaveProperty('sha')
  })

  test('rescans read the data of new records only', async () => {
    const reads: string[] = []
    const analyses = {
      ...store.analyses,
      get: async (id: string) => {
        reads.push(id)
        return store.analyses.get(id)
      },
      list: async () => {
        throw new Error('the catalog must not list records with their data')
      },
    }
    const catalog = createApiCatalog({ analyses, now: () => now.getTime() })
    expect((await catalog.packages(() => true)).map((pkg) => pkg.name)).toEqual([
      '@acme/ui',
      '@games/engine',
    ])
    expect(reads).toHaveLength(4)

    const added = await add(
      'games/b',
      { packages: [ui('2.0.0', ['tab'])] },
      '2026-10-02T00:00:00.000Z',
    )
    reads.length = 0
    await catalog.rescan()
    expect(reads).toEqual([added.id])
  })
})

describe('commit conventions', () => {
  test('are derived from history and push rules and check messages', async () => {
    const listed = await callTool('check_commit_message', { repo: 'work:games/a' }, asGames)
    const text = listed.content[0]?.text ?? ''
    expect(text).toContain('# Commit conventions of games/a')
    expect(text.match(/# Commit conventions of/g)).toHaveLength(1)
    expect(text).toContain('Template: `<type>(<scope>): [<TICKET>] <subject>`')
    expect(text).toContain('`feat(scene): [GAME-0] add level 0`')

    const checked = await callTool(
      'check_commit_message',
      { repo: 'work:games/a', message: 'Add level', branch: 'levels' },
      asGames,
    )
    expect(checked.content[0]?.text).toContain('warning: The title must look like')
    expect(checked.content[0]?.text).toContain('Branch: not checked.')

    expect(
      (await callTool('check_commit_message', { repo: 'work:libs/ui' }, asGames)).isError,
    ).toBe(true)
  })
})

const geomModule = 'gitlab.example/shapes/geom'

const goPackage = (
  name: string,
  module: string,
  version: string | undefined,
  names: string[],
  internal = false,
): ApiPackage => ({
  name,
  ...(version ? { version } : {}),
  private: internal,
  dir: name === module ? '.' : name.slice(module.length + 1),
  ecosystem: 'Go',
  module,
  entries: [
    {
      subpath: '.',
      symbols: names.map((symbol) => ({
        name: symbol,
        kind: 'function',
        signature: `func ${symbol}(s Shape) float64`,
        doc: `${symbol} measures a shape.`,
        file: 'geom.go',
        line: 1,
      })),
    },
  ],
})

const geomUsage = (version: string): UsagesData => ({
  packages: [
    {
      name: geomModule,
      ecosystem: 'Go',
      versions: [version],
      ranges: [version],
      workspaces: ['example.com/games/a'],
      count: 2,
      files: 1,
      exports: [
        {
          name: 'Scale',
          subpath: '.',
          count: 2,
          files: 1,
          kinds: { call: 2 },
          members: [],
          props: [],
          spread: 0,
          sites: [
            {
              file: 'board/size.go',
              line: 7,
              column: 9,
              kind: 'call',
              snippet: 'geom.Scale(square)',
              snippetLine: 7,
            },
          ],
        },
      ],
    },
  ],
  files: 3,
  types: { status: 'skipped', reason: 'go: syntactic only' },
})

describe('Go packages', () => {
  const v2 = `${geomModule}/v2`
  beforeEach(async () => {
    const release = (createdAt: string, ref: string, packages: ApiPackage[]) =>
      add('libs/geom', { packages }, createdAt, ref)
    await release('2026-10-22T00:00:00.000Z', 'v1.2.0', [
      goPackage(geomModule, geomModule, 'v1.2.0', ['Area', 'Scale']),
    ])
    await release('2026-10-24T00:00:00.000Z', 'v1.3.0', [
      goPackage(geomModule, geomModule, 'v1.3.0', ['Area', 'Rotate']),
    ])
    await release('2026-10-26T00:00:00.000Z', 'v2.0.0', [
      goPackage(v2, v2, 'v2.0.0', ['Area', 'Rotate', 'Mirror']),
    ])
    await release('2026-10-27T00:00:00.000Z', 'tools/v0.1.0', [
      goPackage(v2, v2, undefined, ['Area', 'Rotate', 'Mirror']),
      goPackage(`${geomModule}/tools`, `${geomModule}/tools`, 'v0.1.0', ['Lint']),
    ])
    await add(
      'libs/geom',
      {
        packages: [
          goPackage(v2, v2, undefined, ['Area', 'Rotate', 'Mirror', 'Skew']),
          goPackage(`${v2}/internal/calc`, v2, undefined, ['Round'], true),
        ],
      },
      '2026-10-28T00:00:00.000Z',
    )
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/a' },
      kind: 'usages',
      createdAt: '2026-10-29T00:00:00.000Z',
      data: geomUsage('v1.2.0'),
    })
  })

  test('versions come from module tags only, every major of a module listed together', async () => {
    const catalog = createApiCatalog({ analyses: store.analyses })
    const found = await catalog.resolve(everything, v2, { version: 'head' })
    expect(found?.versions.map((v) => [v.version, v.package ?? '', v.ecosystem])).toEqual([
      ['head', '', 'Go'],
      ['v2.0.0', '', 'Go'],
      ['v1.3.0', geomModule, 'Go'],
      ['v1.2.0', geomModule, 'Go'],
    ])
    const diff = await catalog.diff(everything, v2, { from: 'v1.3.0', to: 'v2.0.0' })
    expect(diff?.diff.changes.map((change) => [change.change, change.name])).toEqual([
      ['added', 'Mirror'],
    ])
    const fromV1 = await catalog.resolve(everything, geomModule, { version: '1.3.0' })
    expect(fromV1?.version.version).toBe('v1.3.0')
    expect(fromV1?.versions.map((v) => v.version)).toEqual(['head', 'v2.0.0', 'v1.3.0', 'v1.2.0'])
    const upgrade = await catalog.diff(everything, geomModule, { from: '1.3.0', to: '2.0.0' })
    expect(upgrade?.diff.changes.map((change) => [change.change, change.name])).toEqual([
      ['added', 'Mirror'],
    ])
    const summary = (await catalog.packages(everything)).find((pkg) => pkg.name === v2)
    expect(summary).toMatchObject({ ecosystem: 'Go', module: v2, versions: 4 })
    const tools = await catalog.resolve(everything, `${geomModule}/tools`)
    expect(tools?.versions.map((v) => v.version)).toEqual(['v0.1.0'])
  })

  test('MCP tools read Go packages from the catalog with Go imports and fences', async () => {
    const api = await callTool('package_api', { package: v2, ecosystem: 'Go' }, asAdmin)
    expect(api.isError).toBeUndefined()
    expect(api.content[0]?.text).toContain(`import "${v2}"`)
    expect(api.content[0]?.text).toContain('```go')

    const symbol = await callTool('package_api', { package: v2, symbol: 'Mirror' }, asAdmin)
    expect(symbol.content[0]?.text).toContain(`import "${v2}"\n\n// geom.Mirror`)
    expect(symbol.content[0]?.text).toContain('```go\nfunc Mirror(s Shape) float64')

    const versions = await callTool('package_changes', { package: v2 }, asAdmin)
    expect(versions.content[0]?.text).toContain('- head (default branch),')
    expect(versions.content[0]?.text).toContain(`- v1.3.0 as ${geomModule} tag \`v1.3.0\``)

    const listed = await callTool('find_packages', { query: 'internal/calc' }, asAdmin)
    expect(listed.content[0]?.text).toContain(
      '1 internal Go package of other repositories left out: Go lets only their own module import them.',
    )
    const internal = await callTool('package_api', { package: `${v2}/internal/calc` }, asAdmin)
    expect(internal.content[0]?.text).toContain(
      `**Internal package:** Go lets only code inside module ${v2}`,
    )

    const search = await callTool('find_packages', { query: 'Skew' }, asAdmin)
    expect(search.content[0]?.text).toContain('```go\nfunc Skew')

    const missing = await callTool('package_api', { package: `${v2}/shapes` }, asAdmin)
    expect(missing.isError).toBe(true)
    expect(missing.content[0]?.text).toContain(`Module ${v2} has 2 indexed packages`)
  })

  test('upgrade impact joins a Go API diff with the uses of that package', async () => {
    const text = await callTool(
      'package_changes',
      { package: geomModule, from: 'v1.2.0', to: 'v1.3.0' },
      asAdmin,
    )
    expect(text.isError).toBeUndefined()
    expect(text.content[0]?.text).toContain(`## breaking: removed \`${geomModule}\` → Scale`)
    expect(text.content[0]?.text).toContain('```go')

    const impact = await get<UpgradeImpactView>(
      `/api/api-surface/usages/impact?package=${geomModule}&from=v1.2.0&to=v1.3.0`,
    )
    expect(impact.impact.ecosystem).toBe('Go')
    expect(impact.impact.items.map((item) => [item.level, item.change.name])).toEqual([
      ['breaking', 'Scale'],
    ])

    const usage = await get<PackageUsageView>(`/api/api-surface/usages/package?name=${geomModule}`)
    expect(usage).toMatchObject({ name: geomModule, ecosystem: 'Go', versions: ['v1.2.0'] })

    const published = await get<PublishedPackagesView>(
      '/api/api-surface/usages/published?repo=work:libs/geom',
    )
    expect(published.packages.find((pkg) => pkg.name === geomModule)).toMatchObject({
      ecosystem: 'Go',
      repos: 1,
      count: 2,
      files: 1,
    })
    expect(published.packages.find((pkg) => pkg.name === v2)).toMatchObject({ repos: 0 })
  })

  test('upgrade of an internal Go module without a root package diffs every package', async () => {
    const kit = 'gitlab.example/shapes/kit'
    const kitPackages = (version: string, names: string[]) => [
      goPackage(`${kit}/log`, kit, version, names),
      goPackage(`${kit}/http`, kit, version, ['Serve']),
    ]
    await add(
      'libs/kit',
      { packages: kitPackages('v1.0.0', ['Info', 'Debug']) },
      '2026-10-22T00:00:00.000Z',
      'v1.0.0',
    )
    await add(
      'libs/kit',
      { packages: kitPackages('v1.1.0', ['Info']) },
      '2026-10-24T00:00:00.000Z',
      'v1.1.0',
    )
    const usage = geomUsage('v1.0.0').packages[0]
    if (!usage) throw new Error('fixture')
    await store.analyses.add({
      repo: { forge: 'work', path: 'games/b' },
      kind: 'usages',
      createdAt: '2026-10-29T00:00:00.000Z',
      data: {
        packages: [
          {
            ...usage,
            name: kit,
            versions: ['v1.0.0'],
            ranges: ['v1.0.0'],
            exports: usage.exports.map((item) => ({ ...item, name: 'Debug', subpath: './log' })),
          },
        ],
        files: 1,
        types: { status: 'skipped', reason: 'go: syntactic only' },
      },
    })
    const upgrade = await get<DependencyUpgrade>(
      `/api/dependencies/upgrade?ecosystem=Go&name=${kit}&from=1.0.0&to=v1.1.0`,
    )
    expect(upgrade.api?.map((change) => [change.change, change.name])).toEqual([
      ['removed', 'Debug'],
    ])
    expect(upgrade.impact?.affected).toEqual(['work:games/b'])
  })

  test('dependency views, package_usage and evaluate_dependency count Go uses as Go', async () => {
    const upgrade = await get<DependencyUpgrade>(
      `/api/dependencies/upgrade?ecosystem=Go&name=${geomModule}&from=v1.2.0&to=v1.3.0`,
    )
    expect(upgrade.api?.map((change) => [change.change, change.name])).toEqual([
      ['removed', 'Scale'],
    ])
    expect(upgrade.impact?.affected).toEqual(['work:games/a'])
    expect(upgrade.notes).toEqual([
      'Go call sites in `work:games/a` (go: syntactic only) were read without types: methods called on values the package returns are not seen there.',
    ])

    const who = await callTool('package_usage', { package: geomModule }, asAdmin)
    expect(who.content[0]?.text).toContain(`# ${geomModule} (Go, internal package)`)
    expect(who.content[0]?.text).toContain('`games/a` v1.2.0')

    const evaluated = await callTool(
      'evaluate_dependency',
      { package: geomModule, ecosystem: 'Go' },
      asAdmin,
    )
    expect(evaluated.content[0]?.text).toContain('an internal Go package')
    expect(evaluated.content[0]?.text).toContain('2 uses in 1 files')
  })
})
