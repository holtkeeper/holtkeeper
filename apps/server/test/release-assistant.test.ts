import { beforeEach, describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import type {
  ReleaseDetectView,
  ReleaseOverview,
  ReleaseRepoView,
  ReleaseTimelineView,
  ReleaseVersionDetailView,
} from '@holtkeeper/api'
import { headerAuth } from '@holtkeeper/auth-header'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { createIdentities } from '@holtkeeper/identities'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { FakeForge } from '@holtkeeper/release/testing'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'
import { createEventDispatcher } from '../src/events.ts'

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['releases:read', 'releases:run', 'settings:write'] }],
    viewer: [{ scope: { all: true }, actions: ['releases:read'] }],
    configurer: [{ scope: { all: true }, actions: ['releases:read', 'settings:write'] }],
    games: [{ scope: { teams: ['games'] }, actions: ['releases:read'] }],
    toys: [{ scope: { repos: ['work:t/*'] }, actions: ['releases:read', 'releases:run'] }],
    reposOnly: [{ scope: { all: true }, actions: ['repos:read'] }],
  },
})
const asAdmin = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'admin' }
const asViewer = { 'x-forwarded-user': 'bob', 'x-forwarded-groups': 'viewer' }
const as = (role: string) => ({ 'x-forwarded-user': `user-${role}`, 'x-forwarded-groups': role })

let fake: FakeForge
let store: Store
let deps: Parameters<typeof createApp>[0]
let app: ReturnType<typeof createApp>
let background: Promise<unknown>[]

beforeEach(async () => {
  fake = new FakeForge()
  fake.commitTo('main', 'feat: [ABC-1] first widget')
  fake.tag('v1.0.0')
  fake.commitTo('development', 'feat: [ABC-2] gadgets', 'fix: [ABC-3] crash')
  background = []
  store = memoryStore()
  const vault = aesVault('v'.repeat(32))
  const config = parseConfig({
    forges: {
      work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => fake.forge },
    },
    teams: { games: { owns: ['work:g/app'] } },
  })
  deps = {
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({
      credentials: store.credentials,
      vault,
    }),
    settings: [...builtinSettings, releaseSettingsDefinition],
    analyses: [],
    now: () => new Date('2026-11-01T09:00:00.000Z'),
    releaseRefreshDelayMs: 0,
    onBackground: (work) => {
      background.push(work)
    },
  }
  await store.settings.put({
    id: 'releases',
    key: 'releases',
    scope: { all: true },
    value: { enabled: true },
    secret: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
  })
  app = createApp(deps)
})

const call = (method: string, path: string, body?: unknown, headers = asAdmin) =>
  app.request(`/api${path}`, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const repo = 'work:g/app'

const viewOf = async (headers = asAdmin) =>
  (await (
    await call('GET', `/releases/repo?repo=${repo}`, undefined, headers)
  ).json()) as ReleaseRepoView

const overviewOf = async (query = '', headers = asAdmin) =>
  (await (
    await call('GET', `/releases/overview${query}`, undefined, headers)
  ).json()) as ReleaseOverview

const getJson = async <T>(path: string) => (await (await call('GET', path)).json()) as T

describe('release assistant routes', () => {
  test('shows the overview and the plans of a repository', async () => {
    const overview = await overviewOf()
    expect(overview.cards).toEqual([
      expect.objectContaining({ stage: 'candidate', next: '1.1.0', ahead: 2 }),
    ])

    const view = await viewOf()
    expect(view.proposal).toMatchObject({ step: 'propose', suggested: { version: '1.1.0' } })
    expect(view.version).toBeUndefined()
    expect(view.can).toEqual({ configure: true })
    expect(view).not.toHaveProperty('detection')

    expect((await viewOf(asViewer)).can.configure).toBe(false)
    for (const path of ['propose', 'version', 'accept', 'deploy'])
      expect((await call('POST', `/releases/${path}`, { repo })).status).toBe(404)
  })

  test('serves the overview from a snapshot and rereads it after forge events', async () => {
    expect((await overviewOf()).cards[0]).toMatchObject({ ahead: 2 })

    fake.commitTo('development', 'feat: [ABC-4] settings')
    const reads = fake.listedCommits
    expect((await overviewOf()).cards[0]).toMatchObject({ ahead: 2 })
    expect(fake.listedCommits).toBe(reads)

    await createEventDispatcher(deps)(
      {
        kind: 'push',
        repo: { forge: 'work', path: 'g/app' },
        branch: 'development',
        sha: fake.branches.get('development')!,
        actor: 'dev',
      },
      { actor: 'webhook:gitlab', via: 'webhook' },
    )
    await Promise.all(background)
    expect((await overviewOf()).cards[0]).toMatchObject({ ahead: 3 })

    expect((await overviewOf('?refresh=1')).refreshing).toBe(true)
    await Promise.all(background)
    expect((await overviewOf()).refreshing).toBe(false)
  })

  test('lists only repositories with releases on', async () => {
    await store.settings.put({
      id: 'releases',
      key: 'releases',
      scope: { all: true },
      value: {},
      secret: false,
      updatedAt: '2026-10-03T00:00:00.000Z',
    })
    const reads = fake.listedCommits
    expect((await overviewOf()).cards).toEqual([])
    expect(fake.listedCommits).toBe(reads)

    await store.settings.put({
      id: 'releases',
      key: 'releases',
      scope: { all: true },
      value: { enabled: true, flow: { mode: 'external' } },
      secret: false,
      updatedAt: '2026-10-04T00:00:00.000Z',
    })
    await overviewOf('?refresh=1')
    await Promise.all(background)
    expect((await overviewOf()).cards.map((card) => card.mode)).toEqual(['external'])
    expect(
      (await overviewOf('', { 'x-forwarded-user': 'eve', 'x-forwarded-groups': '' })).cards,
    ).toEqual([])
  })

  test('keeps working with a stored setting of an older shape', async () => {
    await store.settings.put({
      id: 'releases',
      key: 'releases',
      scope: { all: true },
      value: {
        enabled: true,
        acceptance: { required: true, signals: ['label'] },
        summary: { mode: 'agent', audience: 'qa' },
        gates: { pipeline: 'success', freeze: [] },
        timezone: 'Europe/Berlin',
      },
      secret: false,
      updatedAt: '2026-10-03T00:00:00.000Z',
    })
    const view = await viewOf()
    expect(view.settings).not.toHaveProperty('acceptance')
    expect(view.settings).not.toHaveProperty('gates')
    expect(view.row.stage).toBe('candidate')
  })

  test('pages the version timeline and details one version', async () => {
    fake.commitTo('main', 'fix: [ABC-5] keep the counter')
    fake.tag('v1.0.1')
    const first = await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}&limit=1`)
    expect(first).toMatchObject({
      enabled: true,
      total: 2,
      nextOffset: 1,
      next: expect.objectContaining({ stage: 'candidate' }),
      versions: [
        expect.objectContaining({ tag: 'v1.0.1', previous: 'v1.0.0', tickets: ['ABC-5'] }),
      ],
    })
    const reads = fake.listedCommits
    const second = await getJson<ReleaseTimelineView>(
      `/releases/timeline?repo=${repo}&offset=1&limit=1`,
    )
    expect(second.next).toBeUndefined()
    expect(second.versions.map((entry) => [entry.tag, entry.commitCount])).toEqual([['v1.0.0', 2]])
    await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}&limit=1`)
    expect(fake.listedCommits).toBe(reads + 1)

    const detail = await getJson<ReleaseVersionDetailView>(
      `/releases/version?repo=${repo}&tag=v1.0.1`,
    )
    expect(detail).toMatchObject({ tag: 'v1.0.1', bump: 'patch' })
    expect(detail.changelog).toContain('### Fixes')
    expect(detail.tasks.map((task) => task.key)).toEqual(['ABC-5'])
    expect((await call('GET', `/releases/version?repo=${repo}&tag=nope`)).status).toBe(404)
    expect((await call('GET', `/releases/timeline?repo=${repo}&limit=99`)).status).toBe(400)
    expect(
      (
        await call('GET', `/releases/timeline?repo=${repo}`, undefined, {
          'x-forwarded-user': 'eve',
          'x-forwarded-groups': '',
        })
      ).status,
    ).toBe(403)
  })

  test('the timeline pages past the newest hundred tags', async () => {
    fake.commitTo('main', 'fix: [ABC-5] keep the counter')
    fake.tag('v1.0.1')
    for (let index = 0; index < 130; index++) fake.tag(`nightly-${index}`)
    const limits: (number | undefined)[] = []
    const listTags = fake.forge.listTags!.bind(fake.forge)
    fake.forge.listTags = async (path, query) => {
      limits.push(query?.limit)
      return listTags(path, query)
    }
    const first = await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}&limit=1`)
    expect(first.total).toBe(2)
    expect(first.versions).toEqual([
      expect.objectContaining({ tag: 'v1.0.1', previous: 'v1.0.0', tickets: ['ABC-5'] }),
    ])
    expect(limits).toContain(200)
    const reads = limits.length
    const detail = await getJson<ReleaseVersionDetailView>(
      `/releases/version?repo=${repo}&tag=v1.0.0`,
    )
    expect(detail).toMatchObject({ tag: 'v1.0.0', commitCount: 2 })
    expect(detail.previous).toBeUndefined()
    expect(limits).toHaveLength(reads)
  })

  test('maintenance tags dated after a version do not end the tag paging early', async () => {
    fake.commitTo('main', 'feat: add the dial')
    fake.tag('v1.1.0')
    for (let index = 0; index < 130; index++) fake.tag(`nightly-${index}`)
    fake.commitTo('main', 'feat: add the knob')
    fake.tag('v2.0.0')
    fake.commitTo('main', 'fix: dial backport')
    fake.tag('v1.0.5')
    fake.commitTo('main', 'fix: knob backport')
    fake.tag('v1.0.6')
    const limits: (number | undefined)[] = []
    const listTags = fake.forge.listTags!.bind(fake.forge)
    fake.forge.listTags = async (path, query) => {
      limits.push(query?.limit)
      return listTags(path, query)
    }
    const first = await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}&limit=1`)
    expect(first.versions).toEqual([expect.objectContaining({ tag: 'v2.0.0', previous: 'v1.1.0' })])
    expect(limits.slice(0, 2)).toEqual([100, 200])
  })

  test('a tag event drops the cached tag list', async () => {
    await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}`)
    fake.commitTo('main', 'fix: later')
    fake.tag('v1.0.1')
    expect((await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}`)).total).toBe(1)
    await createEventDispatcher(deps)(
      {
        kind: 'tag',
        repo: { forge: 'work', path: 'g/app' },
        tag: 'v1.0.1',
        sha: fake.branches.get('main')!,
      },
      { actor: 'webhook:gitlab', via: 'webhook' },
    )
    await Promise.all(background)
    expect((await getJson<ReleaseTimelineView>(`/releases/timeline?repo=${repo}`)).total).toBe(2)
  })

  test('rows carry the pending plan: reasons, tasks and left-out changes', async () => {
    fake.commitTo('development', 'chore: tidy the gadgets')
    await store.settings.put({
      id: 'releases',
      key: 'releases',
      scope: { all: true },
      value: {
        enabled: true,
        changelog: { excludeTypes: ['chore'] },
        deploy: { environments: [{ name: 'preprod', job: 'deploy:preprod' }] },
      },
      secret: false,
      updatedAt: '2026-10-02T00:00:00.000Z',
    })
    fake.addPipeline('v1.0.0', 'success', [{ name: 'deploy:preprod', status: 'success' }])
    const [card] = (await overviewOf('?refresh=1')).cards
    await Promise.all(background)
    const fresh = (await overviewOf()).cards[0] ?? card
    expect(fresh).toMatchObject({
      stage: 'candidate',
      next: '1.1.0',
      tasks: 2,
      leftOut: 1,
      environments: [{ name: 'preprod', tag: 'v1.0.0', version: '1.0.0', status: 'success' }],
    })
    expect(fresh?.reasons.length).toBeGreaterThan(0)
    expect(fresh).not.toHaveProperty('detection')
  })

  test('detects the flow on demand, only for callers who may read the repository', async () => {
    const detect = (headers: typeof asAdmin, target = repo) =>
      call('GET', `/releases/detect?repo=${target}`, undefined, headers)
    const response = await detect(asAdmin)
    expect(response.status).toBe(200)
    expect((await response.json()) as ReleaseDetectView).toMatchObject({
      repo: { forge: 'work', path: 'g/app' },
      detection: { mode: 'trunk' },
      configured: false,
    })
    expect((await detect(as('games'))).status).toBe(200)
    expect((await detect(as('toys'))).status).toBe(403)
    expect((await detect(as('reposOnly'))).status).toBe(403)
    expect((await detect(asAdmin, 'nowhere:g/app')).status).toBe(404)
    expect((await call('GET', '/releases/detect')).status).toBe(400)

    await store.settings.put({
      id: 'releases-games',
      key: 'releases',
      scope: { teams: ['games'] },
      value: { enabled: true },
      secret: false,
      updatedAt: '2026-10-02T00:00:00.000Z',
    })
    expect(((await (await detect(asAdmin)).json()) as ReleaseDetectView).configured).toBe(true)
  })
})

const linkJane = async () => {
  const accounts = store.externalAccounts
  if (!accounts) throw new Error('the memory store keeps external accounts')
  const identities = createIdentities({ accounts, now: () => new Date() })
  const jane: Principal = {
    id: 'jane',
    name: 'jane',
    provider: 'header',
    grants: [{ scope: { all: true }, actions: ['releases:read', 'releases:run'] }],
  }
  const linked = await identities.link(jane, { provider: 'gitlab:work', externalId: '5' })
  const { code } = await identities.issueChallenge(jane, linked.id)
  await identities.completeChallenge({ provider: 'gitlab:work', externalId: '5', code })
}

const say = (body: string) =>
  createEventDispatcher(deps)(
    {
      kind: 'note',
      repo: { forge: 'work', path: 'g/app' },
      mergeRequest: 3,
      mergeRequestState: 'open',
      author: 'jane',
      authorId: '5',
      body,
      inThread: false,
    },
    { actor: 'webhook:gitlab', via: 'webhook' },
  )

const lastNote = () => [...fake.notes.values()].at(-1)?.body ?? ''

describe('release chat command', () => {
  test('shows the state read only', async () => {
    await linkJane()
    expect(await say('/holtkeeper release')).toEqual({ enqueued: [] })
    expect(lastNote()).toContain('#### 🔵 Release · g/app')
    expect(lastNote()).toContain('✅ Changes → 🔵 Candidate → ⚪ Version → ⚪ Deploy')
    expect(lastNote()).toContain('<sub>Changes wait for a release candidate</sub>')
    expect(lastNote()).toContain('- **Next:** `1.1.0` (minor)')
    expect(lastNote()).not.toContain('release propose')
  })

  test('refuses the old step commands', async () => {
    await linkJane()
    await say('/holtkeeper release deploy preprod --yes')
    expect(fake.jobs.size).toBe(0)
    expect(fake.requests).toHaveLength(0)
  })
})
