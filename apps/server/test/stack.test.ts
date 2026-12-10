import { beforeEach, expect, test } from 'bun:test'

import type { StackOverview } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import { compareWithConvention, conventionChange, type StackData } from '@holtkeeper/stack'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { builtinAnalyses } from '../src/analyses.ts'
import { createApp } from '../src/app.ts'

const config = parseConfig({
  forges: {
    work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => ({}) as never },
    paint: { kind: 'gitlab', url: 'https://paint.test', create: () => ({}) as never },
  },
  fleet: {
    work: { include: ['shapes/*'], exclude: [] },
    paint: { include: ['colors/*'], exclude: [] },
  },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    shapes: [{ scope: { repos: ['work:shapes/*'] }, actions: ['analyses:read'] }],
  },
})
const asAdmin = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'admin' }
const asShapes = { 'x-forwarded-user': 'bob', 'x-forwarded-groups': 'shapes' }

const at = '2026-11-10T00:00:00.000Z'
const weekAgo = '2026-11-03T00:00:00.000Z'

const nvmrc = { path: '.nvmrc', mode: 'exact' as const, content: '24\n', create: true }
const drift = (repo: string, actual: string | undefined) => {
  const comparison = compareWithConvention(nvmrc, actual)
  const change = conventionChange({ forge: 'work', path: repo }, nvmrc, comparison)
  return {
    repo,
    file: '.nvmrc',
    mode: 'exact' as const,
    status: comparison.status,
    problems: comparison.problems,
    ...(change ? { change } : {}),
  }
}

const node = (versions: Record<string, string>) => ({
  id: 'node',
  name: 'Node.js',
  kind: 'runtime' as const,
  latest: '26.1.0',
  latestLts: '24.11.0',
  cycles: [
    { cycle: '26', eol: '2029-04-30' },
    { cycle: '24', eol: '2028-04-30', lts: '2025-10-28' },
    { cycle: '18', eol: '2025-04-30', lts: true },
  ],
  usages: Object.entries(versions).map(([repo, version]) => ({
    repo,
    file: '.nvmrc',
    via: 'version-file' as const,
    declared: version,
    version,
  })),
})

const shapes = (
  versions: Record<string, string>,
  conventions: StackData['conventions'],
): StackData => ({
  forge: 'work',
  checkedAt: at,
  soonDays: 180,
  repos: [
    { path: 'shapes/circle', files: ['.nvmrc'] },
    { path: 'shapes/square', files: [] },
  ],
  components: [node(versions)],
  conventions,
  notes: [],
})

let store: Store
let app: ReturnType<typeof createApp>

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
  await store.analyses.add({
    repo: { forge: 'work', path: '*' },
    kind: 'stack',
    createdAt: weekAgo,
    data: shapes({ 'shapes/circle': '24' }, [drift('shapes/circle', '24\n')]),
  })
  await store.analyses.add({
    repo: { forge: 'work', path: '*' },
    kind: 'stack',
    createdAt: at,
    data: shapes({ 'shapes/circle': '18', 'shapes/square': '24.3' }, [
      drift('shapes/circle', '18\n'),
      drift('shapes/square', undefined),
    ]),
  })
  await store.analyses.add({
    repo: { forge: 'paint', path: '*' },
    kind: 'stack',
    createdAt: at,
    data: {
      ...shapes({ 'colors/red': '26' }, [drift('colors/red', '20\n')]),
      forge: 'paint',
      repos: [{ path: 'colors/red', files: ['.nvmrc'] }],
    },
  })
})

const get = async (headers: Record<string, string>) => {
  const response = await app.request('/api/stack', { headers })
  expect(response.status).toBe(200)
  return (await response.json()) as StackOverview
}

test('one entry per forge with uses judged at the record time and conventions with diffs', async () => {
  const { fleets } = await get(asAdmin)
  expect(fleets.map((fleet) => fleet.forge)).toEqual(['paint', 'work'])
  const fleet = fleets[1]
  expect(fleet?.repos).toEqual([{ path: 'shapes/circle' }, { path: 'shapes/square' }])
  expect(
    fleet?.tools[0]?.uses.map((use) => [use.repo, use.version, use.support, use.lag, use.cycle]),
  ).toEqual([
    ['shapes/circle', '18', 'eol', 'major', '18'],
    ['shapes/square', '24.3', 'lts', 'major', '24'],
  ])
  expect(fleet?.tools[0]).toMatchObject({ latest: '26.1.0', latestLts: '24.11.0' })
  expect(fleet?.tools[0]?.cycles).toEqual([
    { cycle: '26', eol: '2029-04-30' },
    { cycle: '24', eol: '2028-04-30', lts: '2025-10-28' },
    { cycle: '18', eol: '2025-04-30', lts: true },
  ])
  const [circle, square] = fleet?.conventions ?? []
  expect(circle).toMatchObject({ status: 'drifts', changeId: expect.stringMatching(/^stack:/) })
  expect(circle?.diff?.[0]).toMatchObject({ file: '.nvmrc', status: 'modified' })
  expect(square).toMatchObject({ status: 'missing', problems: ['file is missing'] })
  expect(fleet?.changes).toEqual({
    since: weekAgo,
    newEol: 1,
    resolvedEol: 0,
    newDrifts: 2,
    resolvedDrifts: 0,
  })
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

test('other repositories show through the catalog reach, without convention fixes', async () => {
  const { fleets } = await get(asShapes)
  expect(fleets.map((fleet) => fleet.forge)).toEqual(['paint', 'work'])
  expect(fleets[0]?.repos).toEqual([{ path: 'colors/red' }])
  expect(fleets[0]?.conventions).toEqual([
    {
      repo: 'colors/red',
      file: '.nvmrc',
      mode: 'exact',
      status: 'drifts',
      problems: expect.any(Array),
    },
  ])
  const own = fleets[1]?.conventions.find((result) => result.repo === 'shapes/circle')
  expect(own?.changeId).toMatch(/^stack:/)
})

test('with the catalog reach off, only repositories the caller may read', async () => {
  await catalogReach('off')
  const { fleets } = await get(asShapes)
  expect(fleets.map((fleet) => fleet.forge)).toEqual(['work'])
})
