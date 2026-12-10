import { beforeEach, describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import type { ReleaseRepoView, ReleaseVersionDetailView } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Issue } from '@holtkeeper/issues'
import { fakeIssueTracker } from '@holtkeeper/issues/testing'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { FakeForge } from '@holtkeeper/release/testing'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { registryServer } from '../src/api-surface/mcp.ts'
import { createApp } from '../src/app.ts'
import type { ServerDeps } from '../src/context.ts'
import { agentReleaseAccess, releaseToolsAccess } from '../src/release-access.ts'
import { releasesToolset } from '../src/tools/releases.ts'

const releaser: Principal = {
  id: 'header:jane',
  name: 'Jane',
  provider: 'header',
  grants: [{ scope: { all: true }, actions: ['releases:read', 'releases:run'] }],
}
const reader: Principal = {
  id: 'header:bob',
  name: 'Bob',
  provider: 'header',
  grants: [{ scope: { all: true }, actions: ['releases:read'] }],
}

const shapes: Issue = {
  key: 'ABC-5',
  title: 'Round shapes',
  status: 'Done',
  category: 'done',
  type: 'Story',
  url: 'https://tracker.example.com/browse/ABC-5',
}

let fake: FakeForge
let store: Store
let deps: ServerDeps
let tracker: ReturnType<typeof fakeIssueTracker> | undefined

const goMod = (version: string) =>
  `module example.com/foo\n\ngo 1.24\n\nrequire example.com/bar ${version}\n`

beforeEach(async () => {
  fake = new FakeForge()
  fake.commitTo('main', 'feat: [ABC-1] first widget')
  fake.tag('v1.0.0')
  fake.commitTo('main', 'feat: [ABC-5] round shapes', 'fix: [ABC-6] square gadgets')
  fake.commitTo('development', 'feat: [ABC-2] gadgets')
  store = memoryStore()
  tracker = undefined
  const vault = aesVault('v'.repeat(32))
  deps = {
    config: parseConfig({
      forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => fake.forge } },
      teams: {
        games: { owns: ['work:g/app'] },
        toys: { owns: ['work:t/kite'] },
      },
    }),
    auth: headerAuth({ roles: {} }),
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: [...builtinSettings, releaseSettingsDefinition],
    analyses: [],
    now: () => new Date('2026-11-01T09:00:00.000Z'),
    releaseRefreshDelayMs: 0,
    issueTracker: async () => tracker,
    onBackground: () => {},
  }
  await store.settings.put({
    id: 'releases',
    key: 'releases',
    scope: { all: true },
    value: { enabled: true, flow: { mode: 'trunk' } },
    secret: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
  })
})

async function connect(principal: Principal) {
  const access = releaseToolsAccess(deps, {
    principal,
    canRead: (repo) => repo.teams.includes('games'),
  })
  const server = registryServer([releasesToolset(access)], {
    principal,
    usage: { record: () => {} },
    now: deps.now,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientSide)
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    return {
      text: (result.content as { text: string }[])[0]?.text ?? '',
      isError: result.isError === true,
    }
  }
  return { client, call }
}

const repo = 'work:g/app'

const apiPackage = (version: string, names: string[]) => ({
  name: '@widgets/dial',
  version,
  private: false,
  dir: '.',
  entries: [
    {
      subpath: '.',
      file: 'src/index.ts',
      symbols: names.map((name) => ({
        name,
        kind: 'function' as const,
        signature: `function ${name}(): void`,
        file: 'src/index.ts',
        line: 1,
      })),
    },
  ],
})

const addApiSurface = (names: string[], version: string, createdAt: string, ref?: string) =>
  store.analyses.add({
    repo: { forge: 'work', path: 'g/app' },
    kind: 'api-surface',
    createdAt,
    data: { packages: [apiPackage(version, names)] },
    ...(ref ? { ref } : {}),
  })

describe('releases toolset over MCP', () => {
  test('lists only the read tools', async () => {
    const plain = await connect(releaser)
    expect((await plain.client.listTools()).tools.map((tool) => tool.name)).toEqual([
      'release_rules',
      'release_status',
      'release_changes',
    ])
    expect(plain.client.getInstructions()).toContain('call release_rules and release_status')
  })

  test('release_rules explains the flow with the team rules for release notes', async () => {
    await store.rules.put({
      id: 'r-release',
      title: 'Release notes',
      body: 'Release notes name the shapes that changed.',
      scope: { teams: ['games'] },
      agents: ['release'],
      author: 'header:jane',
      createdAt: '2026-11-01T08:00:00.000Z',
      updatedAt: '2026-11-01T08:00:00.000Z',
    })
    const { call } = await connect(reader)
    const { text } = await call('release_rules', { repo })
    expect(text).toContain('# How `work:g/app` releases')
    expect(text).toContain('Changes land on `the default branch` directly')
    expect(text).toContain('`feat` is minor')
    expect(text).toContain('Release notes name the shapes that changed.')
    expect((await call('release_rules', { repo: 'work:t/kite' })).isError).toBe(true)
  })

  test('release_status shows the next version and its reason, never steps', async () => {
    const { call } = await connect(releaser)
    const { text } = await call('release_status', { repo })
    expect(text).toContain('- Latest: `v1.0.0`')
    expect(text).toContain('- Next: `1.1.0` (minor)')
    expect(text).not.toContain('(action ')
  })

  test('release_status lists the version on each environment', async () => {
    await store.settings.put({
      id: 'releases',
      key: 'releases',
      scope: { all: true },
      value: {
        enabled: true,
        flow: { mode: 'trunk' },
        deploy: { environments: [{ name: 'preprod', job: 'deploy:preprod' }, { name: 'prod' }] },
      },
      secret: false,
      updatedAt: '2026-10-02T00:00:00.000Z',
    })
    fake.addPipeline('v1.0.0', 'success', [{ name: 'deploy:preprod', status: 'success' }])
    const { call } = await connect(reader)
    const { text } = await call('release_status', { repo })
    expect(text).toContain('- Environments: preprod v1.0.0 (success), prod nothing yet (missing)')
  })

  test('release_changes lists tasks as plain keys without a tracker', async () => {
    const { call } = await connect(reader)
    const next = await call('release_changes', { repo })
    expect(next.text).toContain('v1.0.0 → main (next release)')
    expect(next.text).toContain('- ABC-5 round shapes (1 commits)')
    expect(next.text).toContain('- ABC-6 square gadgets (1 commits)')
    expect(next.text).not.toContain('ABC-1')

    const first = await call('release_changes', { repo, to: '1.0.0' })
    expect(first.text).toContain('start → v1.0.0')
    expect(first.text).toContain('- ABC-1 first widget')
  })

  test('release_changes adds the dependency changes when the forge compares commits', async () => {
    const { call } = await connect(reader)
    expect((await call('release_changes', { repo })).text).toContain(
      '## Dependencies\n\nNot read: the forge cannot compare commits.',
    )
    const head = fake.branches.get('main')!
    fake.forge.compareCommits = async () => [
      { oldPath: 'go.mod', newPath: 'go.mod', status: 'modified', diff: '' },
    ]
    fake.forge.readFile = async (_repo, file, ref) =>
      file === 'go.mod' ? goMod(ref === head || ref === 'main' ? 'v1.3.0' : 'v1.2.0') : undefined
    const { text } = await call('release_changes', { repo })
    expect(text).toContain('## Dependencies')
    expect(text).toContain('example.com/bar')
    expect(text).toContain('v1.2.0 → v1.3.0')
  })

  test('release_changes adds how the public API of own packages changed when records exist', async () => {
    const { call } = await connect(reader)
    expect((await call('release_changes', { repo })).text).not.toContain('## Public API')
    await addApiSurface(['spin', 'stop'], '1.0.0', '2026-10-01T00:00:00.000Z', 'v1.0.0')
    await addApiSurface(['spin', 'turn'], '1.1.0', '2026-10-20T00:00:00.000Z')
    const { text } = await call('release_changes', { repo })
    expect(text).toContain(
      '## Public API\n\n- @widgets/dial 1.0.0 → 1.1.0: 1 removed, 0 changed, 0 deprecated, 1 added (calls for major, bumped minor, breaking)',
    )
  })

  test('release_changes finds version tags older than the newest hundred tags', async () => {
    fake.tag('v1.0.1')
    fake.commitTo('main', 'feat: [ABC-7] tall towers')
    for (let index = 0; index < 130; index++) fake.tag(`nightly-${index}`)
    const { call } = await connect(reader)
    const next = await call('release_changes', { repo })
    expect(next.text).toContain('v1.0.1 → main (next release)')
    expect(next.text).toContain('- ABC-7 tall towers')
    const older = await call('release_changes', { repo, to: 'v1.0.1' })
    expect(older.text).toContain('v1.0.0 → v1.0.1')
    expect(older.text).toContain('- ABC-5 round shapes')
  })

  test('release_changes enriches tasks from the tracker and links only with a URL', async () => {
    tracker = fakeIssueTracker([shapes])
    const { call } = await connect(reader)
    const { text } = await call('release_changes', { repo })
    expect(text).toContain(
      '- [ABC-5](https://tracker.example.com/browse/ABC-5) Round shapes [Story, Done] (1 commits)',
    )
    expect(text).toContain('- ABC-6 square gadgets (1 commits)')
    expect(tracker.calls).toEqual([['ABC-6', 'ABC-5']])

    fake.commitTo('feature/kites', 'feat: XYZ-9 private kites')
    const branch = await call('release_changes', { repo, from: 'main', to: 'feature/kites' })
    expect(branch.text).toContain('- XYZ-9 private kites')
    expect(tracker.calls).toEqual([['ABC-6', 'ABC-5']])

    tracker = fakeIssueTracker([], { fail: new Error('401 Unauthorized') })
    expect((await call('release_changes', { repo })).text).toContain('- ABC-5 round shapes')
  })
})

describe('internal agents', () => {
  test('read releases of their repository and its group', async () => {
    const access = agentReleaseAccess(deps, { forge: 'work', path: 'g/app', teams: ['games'] })
    expect(access.repoOf('work:g/app')).toEqual({ forge: 'work', path: 'g/app' })
    expect(access.repoOf('work:t/kite')).toBeUndefined()
    expect(releasesToolset(access).tools.map((tool) => tool.name)).toEqual([
      'release_rules',
      'release_status',
      'release_changes',
    ])
    const asker: Principal = {
      id: 'header:kim',
      name: 'Kim',
      provider: 'header',
      grants: [{ scope: { repos: ['work:t/kite'] }, actions: ['releases:read'] }],
    }
    const narrowed = agentReleaseAccess(
      deps,
      { forge: 'work', path: 'g/app', teams: ['games'] },
      asker,
    )
    expect(narrowed.repoOf('work:g/app')).toBeUndefined()
  })
})

describe('tracker issues on release pages', () => {
  const auth = headerAuth({
    roles: { admin: [{ scope: { all: true }, actions: ['releases:read', 'releases:run'] }] },
  })
  const headers = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'admin' }
  const get = async <T>(path: string) => {
    const app = createApp({ ...deps, auth })
    return (await (await app.request(`/api${path}`, { headers })).json()) as T
  }

  test('adds issues to the repository view and version tasks when a tracker answers', async () => {
    tracker = fakeIssueTracker([shapes, { key: 'ABC-1', title: 'First widget' }])
    const view = await get<ReleaseRepoView>(`/releases/repo?repo=${repo}`)
    expect(view.issues).toEqual({ 'ABC-5': shapes })
    const version = await get<ReleaseVersionDetailView>(`/releases/version?repo=${repo}&tag=v1.0.0`)
    expect(version.tasks).toEqual([
      expect.objectContaining({ key: 'ABC-1', issue: { key: 'ABC-1', title: 'First widget' } }),
    ])
  })

  test('keeps plain keys without a tracker or when it fails', async () => {
    const plain = await get<ReleaseRepoView>(`/releases/repo?repo=${repo}`)
    expect(plain.issues).toBeUndefined()
    tracker = fakeIssueTracker([], { fail: new Error('timeout') })
    const failing = await get<ReleaseVersionDetailView>(`/releases/version?repo=${repo}&tag=v1.0.0`)
    expect(failing.tasks).toEqual([expect.objectContaining({ key: 'ABC-1' })])
    expect(failing.tasks[0]?.issue).toBeUndefined()
  })
})
