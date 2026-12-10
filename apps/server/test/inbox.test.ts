import { beforeEach, describe, expect, test } from 'bun:test'

import type { Scope } from '@holtkeeper/access'
import type { InboxCount, InboxFeed, InboxItem } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { type ReleaseBoardRow, releaseSettingsDefinition } from '@holtkeeper/release'
import { builtinSettings } from '@holtkeeper/settings'
import type { Learning, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'

let forgeCalls = 0
const config = parseConfig({
  forges: {
    work: {
      kind: 'fake',
      url: 'https://forge.test',
      create: () => {
        forgeCalls++
        throw new Error('the forge is not reachable in this test')
      },
    },
  },
  fleet: { work: { include: ['acme/web-*', 'acme/pay-*'], exclude: [] } },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    lead: [{ scope: { repos: ['work:acme/web-*', 'work:acme/pay-*'] }, actions: ['*'] }],
    writer: [
      { scope: { repos: ['work:acme/web-*'] }, actions: ['knowledge:read', 'knowledge:write'] },
    ],
    scribbler: [{ scope: { repos: ['work:acme/web-*'] }, actions: ['knowledge:write'] }],
    releaser: [
      { scope: { repos: ['work:acme/web-*'] }, actions: ['releases:read', 'releases:run'] },
    ],
    watcher: [{ scope: { repos: ['work:acme/web-*'] }, actions: ['releases:read'] }],
    configurer: [
      { scope: { repos: ['work:acme/web-*'] }, actions: ['settings:read', 'settings:write'] },
    ],
    tweaker: [{ scope: { repos: ['work:acme/web-*'] }, actions: ['settings:write'] }],
    reader: [{ scope: { all: true }, actions: ['repos:read', 'knowledge:read'] }],
  },
})
const as = (role: string) => ({ 'x-forwarded-user': role, 'x-forwarded-groups': role })

let store: Store
let clock: number
let app: ReturnType<typeof createApp>

const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  app.request(`/api${path}`, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const feedOf = async (role: string) => {
  const response = await call('GET', '/inbox', as(role))
  expect(response.status).toBe(200)
  return (await response.json()) as InboxFeed
}

const ids = (items: InboxItem[]) => items.map((item) => item.id).toSorted()

const open = (items: InboxItem[]) => items.filter((item) => !item.snoozed).length

const learning = (id: string, scope: Scope, overrides: Partial<Learning> = {}): Learning => ({
  id,
  text: `Name widgets after their shape (${id}).`,
  key: `name widgets ${id}`,
  reason: 'Seen in three reviews.',
  scope,
  origin: 'agent',
  status: 'pending',
  sources: [{ author: 'header:lead', at: '2026-10-31T10:00:00.000Z' }],
  createdAt: '2026-10-31T10:00:00.000Z',
  updatedAt: '2026-10-31T10:00:00.000Z',
  activeAt: '2026-11-08T10:00:00.000Z',
  lastReinforcedAt: '2026-10-31T10:00:00.000Z',
  uses: 0,
  actedOn: 0,
  votesUp: 0,
  votesDown: 0,
  ...overrides,
})

const row = (path: string): ReleaseBoardRow => ({
  repo: { forge: 'work', path },
  stage: 'awaiting-version',
  mode: 'merge-request',
  next: '1.2.0',
  ahead: 2,
  aheadCapped: false,
  unreleased: 2,
  unreleasedCapped: false,
  tickets: ['ABC-1'],
  pipelines: {},
  reasons: [],
  leftOut: 0,
  tasks: 0,
  environments: [],
  waitingSince: '2026-11-01T07:00:00.000Z',
})

async function seed() {
  for (const [id, scope] of [
    ['l-web', { repos: ['work:acme/web-shop'] }],
    ['l-pay', { repos: ['work:acme/pay-api'] }],
    ['l-all', { all: true }],
  ] satisfies [string, Scope][])
    await store.learnings.put(learning(id, scope))
  await store.kv!.set('release:board:index', {
    repos: [
      { forge: 'work', path: 'acme/web-shop' },
      { forge: 'work', path: 'acme/pay-api' },
    ],
    readAt: '2026-11-03T11:00:00.000Z',
  })
  for (const path of ['acme/web-shop', 'acme/pay-api'])
    await store.kv!.set(`release:board:row:work:${path}`, {
      readAt: '2026-11-03T11:00:00.000Z',
      head: `head-${path}`,
      row: row(path),
    })
  await store.settings.put({
    id: 'releases-all',
    key: 'releases',
    scope: { all: true },
    value: { enabled: true },
    secret: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
  })
  for (const [id, scope] of [
    ['a-web', { repos: ['work:acme/web-*'] }],
    ['a-pay', { repos: ['work:acme/pay-*'] }],
  ] satisfies [string, Scope][])
    await store.settings.put({
      id,
      key: 'audit.allowlist',
      scope,
      value: [
        { id: 'GHSA-soon', reason: 'Not reachable from widgets.', expires: '2026-11-06' },
        { id: 'GHSA-past', package: 'some-lib', reason: 'Waiting for 2.0.', expires: '2026-11-01' },
        { id: 'GHSA-later', reason: 'Far away.', expires: '2027-01-30' },
        { id: 'GHSA-never', reason: 'Never expires.' },
      ],
      secret: false,
      updatedAt: '2026-10-01T00:00:00.000Z',
    })
}

beforeEach(async () => {
  forgeCalls = 0
  clock = Date.parse('2026-11-03T12:00:00.000Z')
  store = memoryStore()
  const vault = aesVault('v'.repeat(32))
  app = createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: [...builtinSettings, releaseSettingsDefinition],
    analyses: [],
    now: () => new Date(clock),
  })
  await seed()
  await store.users.putUser({
    id: 'header:lead',
    name: 'Mira K.',
    grants: [],
    disabled: false,
    sessionVersion: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
  })
})

describe('GET /api/inbox', () => {
  test('a narrow grant sees only the kinds it may decide, only where it may decide them', async () => {
    const writer = await feedOf('writer')
    expect(ids(writer.items)).toEqual(['learning:l-web'])
    expect(writer.items.find((item) => item.kind === 'learning')).toMatchObject({
      learningId: 'l-web',
      origin: 'agent',
      activeAt: '2026-11-08T10:00:00.000Z',
      dueAt: '2026-11-08T10:00:00.000Z',
      scope: 'acme/web-shop',
      detail: 'Seen in three reviews.',
      proposedBy: 'header:lead',
      href: '/knowledge/learnings?learning=l-web',
      repos: [{ repo: 'work:acme/web-shop' }],
      snoozed: false,
    })

    const releaser = await feedOf('releaser')
    expect(releaser.items).toEqual([])
    const watcher = await feedOf('watcher')
    expect(watcher.items).toEqual([])

    const configurer = await feedOf('configurer')
    expect(ids(configurer.items)).toEqual([
      'allowlist:a-web:GHSA-past:some-lib',
      'allowlist:a-web:GHSA-soon',
    ])
    expect(configurer.items.find((item) => item.id === 'allowlist:a-web:GHSA-soon')).toMatchObject({
      kind: 'allowlist',
      settingId: 'a-web',
      settingScope: { repos: ['work:acme/web-*'] },
      expires: '2026-11-06',
      expired: false,
      dueAt: '2026-11-06T23:59:59.999Z',
      href: '/supply/security',
    })
    expect(
      configurer.items.find((item) => item.id === 'allowlist:a-web:GHSA-past:some-lib'),
    ).toMatchObject({ expired: true })

    const reader = await feedOf('reader')
    expect(reader.items).toEqual([])
    expect(forgeCalls).toBe(0)
  })

  test('a write grant without the matching read sees no learnings or allowlist entries', async () => {
    for (const role of ['scribbler', 'tweaker']) {
      const feed = await feedOf(role)
      expect(feed.items).toEqual([])
    }
  })

  test('every item the caller may decide, oldest first', async () => {
    const feed = await feedOf('admin')
    expect(new Set(feed.items.map((item) => item.kind))).toEqual(new Set(['learning', 'allowlist']))
    expect(feed.items).toHaveLength(7)
    const times = feed.items.map((item) => item.createdAt)
    expect(times).toEqual(times.toSorted())
    expect(Object.keys(feed.people)).toEqual(['header:lead'])
    expect(feed.people['header:lead']?.name).toBe('Mira K.')
  })

  test('a learning names exact repositories by path and patterns as written', async () => {
    await store.learnings.put(learning('l-docs', { repos: ['work:docs/*'] }))
    await store.learnings.put(learning('l-both', { repos: ['work:docs/guide', 'work:acme/pay-*'] }))
    const items = (await feedOf('admin')).items
    expect(items.find((item) => item.id === 'learning:l-docs')).toMatchObject({
      scope: 'work:docs/*',
      repos: [],
    })
    expect(items.find((item) => item.id === 'learning:l-both')).toMatchObject({
      scope: 'docs/guide, work:acme/pay-*',
      repos: [{ repo: 'work:docs/guide' }],
    })
  })

  test('active learnings leave the Inbox', async () => {
    await store.learnings.put(
      learning('l-web', { repos: ['work:acme/web-shop'] }, { status: 'active' }),
    )
    await store.learnings.put(
      learning('l-pay', { repos: ['work:acme/pay-api'] }, { activeAt: '2026-11-02T00:00:00.000Z' }),
    )
    const feed = await feedOf('admin')
    expect(ids(feed.items)).not.toContain('learning:l-web')
    expect(ids(feed.items)).not.toContain('learning:l-pay')
    expect(ids(feed.items)).toContain('learning:l-all')
  })

  test('the 30 second cache keeps raw sources only: callers never see each other’s items', async () => {
    const first = await feedOf('writer')
    const second = await feedOf('configurer')
    const again = await feedOf('writer')
    expect(ids(first.items)).toEqual(['learning:l-web'])
    expect(ids(second.items)).toEqual([
      'allowlist:a-web:GHSA-past:some-lib',
      'allowlist:a-web:GHSA-soon',
    ])
    expect(again).toEqual(first)

    await store.learnings.put(learning('l-new', { repos: ['work:acme/web-*'] }))
    clock += 20_000
    expect(ids((await feedOf('writer')).items)).not.toContain('learning:l-new')
    clock += 11_000
    expect(ids((await feedOf('writer')).items)).toContain('learning:l-new')
  })

  test('a decision made through the API is seen at once', async () => {
    await feedOf('admin')
    expect((await call('POST', '/learnings/l-web/reject', as('admin'))).status).toBe(200)
    expect(ids((await feedOf('admin')).items)).not.toContain('learning:l-web')
  })

  test('snoozed items stay in the list, marked', async () => {
    expect(
      (
        await call('POST', '/me/snoozes', as('writer'), {
          id: 'learning:l-web',
          until: '2026-11-04T12:00:00.000Z',
        })
      ).status,
    ).toBe(200)
    expect((await feedOf('writer')).items[0]).toMatchObject({ id: 'learning:l-web', snoozed: true })
    clock = Date.parse('2026-11-04T12:00:01.000Z')
    expect((await feedOf('writer')).items[0]?.snoozed).toBe(false)
  })
})

describe('GET /api/inbox/count', () => {
  test('counts items without snoozed ones from stored data, with an ETag', async () => {
    const response = await call('GET', '/inbox/count', as('lead'))
    expect(response.status).toBe(200)
    expect((await response.json()) as InboxCount).toEqual({ total: 6 })
    const etag = response.headers.get('etag')
    expect(etag).toBe('"inbox-6"')

    const unchanged = await call('GET', '/inbox/count', { ...as('lead'), 'if-none-match': etag! })
    expect(unchanged.status).toBe(304)
    expect(unchanged.headers.get('etag')).toBe(etag)

    await call('POST', '/me/snoozes', as('lead'), {
      id: 'learning:l-pay',
      until: '2026-11-10T00:00:00.000Z',
    })
    const after = await call('GET', '/inbox/count', { ...as('lead'), 'if-none-match': etag! })
    expect(after.status).toBe(200)
    expect((await after.json()) as InboxCount).toEqual({ total: 5 })
    expect(forgeCalls).toBe(0)
  })

  test('total equals the rows of the feed that are not snoozed, for the same caller', async () => {
    for (const id of ['learning:l-web', 'learning:l-pay'])
      await call('POST', '/me/snoozes', as('lead'), { id, until: '2026-11-10T00:00:00.000Z' })
    for (const role of ['lead', 'admin', 'writer', 'configurer', 'watcher']) {
      const feed = await feedOf(role)
      const count = (await (await call('GET', '/inbox/count', as(role))).json()) as InboxCount
      expect(count).toEqual({ total: open(feed.items) })
    }
  })

  test('needs a signed-in caller', async () => {
    expect((await call('GET', '/inbox/count', {})).status).toBe(401)
  })
})

describe('release rows', () => {
  test('waiting releases never become Inbox items', async () => {
    const feed = await feedOf('releaser')
    const count = (await (await call('GET', '/inbox/count', as('releaser'))).json()) as InboxCount
    expect(feed.items).toEqual([])
    expect(count.total).toBe(0)
  })
})
