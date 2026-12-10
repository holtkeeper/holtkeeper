import { expect, test } from 'bun:test'

import type { InboxCount, InboxFeed, InboxItem } from '@holtkeeper/api'

import {
  approveLabel,
  canApprove,
  canReject,
  filterInbox,
  inboxKpis,
  shortItemId,
  kindCounts,
  openCount,
  parseInboxSearch,
  renewalDate,
  runBulk,
  snoozeUntil,
  waitLabel,
} from './inbox.ts'

const base = {
  scope: 'acme/widget-kit',
  repos: [{ repo: 'work:acme/widget-kit' }],
  href: '/inbox',
  snoozed: false,
}

const entry = (id: string) => ({ id, reason: 'Not reachable.', expires: '2026-12-30' })

const proposal = (id: string, createdAt: string, snoozed = false): InboxItem => ({
  ...base,
  id: `allowlist:${id}`,
  kind: 'allowlist',
  title: `Prefer some-lib ${id}`,
  createdAt,
  proposedBy: 'u:mira',
  settingId: id,
  settingScope: { all: true },
  entry: entry(id),
  expires: '2026-12-30',
  expired: false,
  snoozed,
})

const waiting: InboxItem = {
  ...proposal('g-4', '2026-11-02T09:00:00.000Z'),
  title: 'Prefer some-lib for widget-kit 1.3.0',
}

const allowlist: InboxItem = {
  ...base,
  id: 'allowlist:a-1:ABC-123',
  kind: 'allowlist',
  title: 'ABC-123 expires',
  scope: 'acme/web/**',
  createdAt: '2026-11-04T00:00:00.000Z',
  dueAt: '2026-11-14T00:00:00.000Z',
  settingId: 'a-1',
  settingScope: { repos: ['acme/web/**'] },
  entry: { id: 'ABC-123', reason: 'Not reachable.', expires: '2026-11-14' },
  expires: '2026-11-14',
  expired: false,
}

const learning: InboxItem = {
  ...base,
  id: 'allowlist:l-1',
  kind: 'allowlist',
  title: 'Name widgets after their shape',
  scope: 'acme/shape-lib',
  repos: [{ repo: 'work:acme/shape-lib' }],
  createdAt: '2026-11-01T10:00:00.000Z',
  settingId: 'l-1',
  settingScope: { all: true },
  entry: entry('l-1'),
  expires: '2026-12-30',
  expired: false,
}

const feed: InboxFeed = {
  items: [
    proposal('g-1', '2026-10-15T10:00:00.000Z'),
    proposal('g-2', '2026-11-03T10:00:00.000Z', true),
    waiting,
    allowlist,
    learning,
    proposal('g-3', '2026-11-05T10:00:00.000Z'),
  ],
  people: { 'u:mira': { name: 'Mira K.', avatarUrl: '' } },
}

const now = new Date('2026-11-12T10:00:00.000Z')

test('the open rows of a feed match the count the server sends for it', () => {
  const server: InboxCount = { total: 5 }
  expect(openCount(feed)).toEqual(server)
  expect(filterInbox(feed, { tab: 'open', kind: 'all' })).toHaveLength(server.total)
  expect(kindCounts(feed, 'open').all).toBe(server.total)
})

const ids = (items: readonly InboxItem[]) => items.map((item) => item.id)

test('lists rows in order per tab, kind and query', () => {
  expect(ids(filterInbox(feed, { tab: 'open', kind: 'all' }))).toEqual([
    'allowlist:g-1',
    'allowlist:g-4',
    'allowlist:a-1:ABC-123',
    'allowlist:l-1',
    'allowlist:g-3',
  ])
  expect(ids(filterInbox(feed, { tab: 'snoozed', kind: 'all' }))).toEqual(['allowlist:g-2'])
  expect(ids(filterInbox(feed, { tab: 'open', kind: 'budget' }))).toEqual([])
  expect(ids(filterInbox(feed, { tab: 'open', kind: 'all', query: 'shape-lib' }))).toEqual([
    'allowlist:l-1',
  ])
  expect(ids(filterInbox(feed, { tab: 'open', kind: 'all', query: 'mira g-3' }))).toEqual([
    'allowlist:g-3',
  ])
})

test('counts each kind segment in the chosen tab', () => {
  expect(kindCounts(feed, 'open')).toEqual({
    all: 5,
    allowlist: 5,
    budget: 0,
  })
  expect(kindCounts(feed, 'snoozed')).toMatchObject({ all: 1, allowlist: 1 })
})

test('summarises open items for the strip', () => {
  expect(inboxKpis(feed, now)).toEqual({
    total: 5,
    expired: 0,
    expiring: 1,
    oldestDays: 28,
    snoozed: 1,
  })
  expect(inboxKpis({ items: [], people: {} }, now)).toEqual({
    total: 0,
    expired: 0,
    expiring: 0,
    snoozed: 0,
  })
  const lapsed = { ...allowlist, id: 'allowlist:a-1:ABC-124', dueAt: '2026-11-10T00:00:00.000Z' }
  const later = { ...allowlist, id: 'allowlist:a-1:ABC-125', dueAt: '2026-12-01T00:00:00.000Z' }
  expect(inboxKpis({ items: [allowlist, lapsed, later], people: {} }, now)).toMatchObject({
    expired: 1,
    expiring: 1,
  })
})

test('names and offers decisions per kind', () => {
  expect(approveLabel(allowlist)).toBe('Renew')
  expect(approveLabel(budget)).toBe('Accept')
  expect(canApprove(waiting)).toBe(true)
  expect(canApprove(budget)).toBe(false)
  expect(canReject(allowlist)).toBe(false)
  expect(canReject(budget)).toBe(false)
})

test('reads the search of /inbox', () => {
  expect(parseInboxSearch({ item: 'allowlist:g-1', kind: 'budget', tab: 'snoozed' })).toEqual({
    item: 'allowlist:g-1',
    kind: 'budget',
    tab: 'snoozed',
  })
  expect(parseInboxSearch({ item: '', kind: 'widget', tab: 'open' })).toEqual({})
})

test('formats waits, renewals and snoozes', () => {
  expect(waitLabel('2026-11-12T09:55:00.000Z', now)).toBe('5m')
  expect(waitLabel('2026-11-12T01:00:00.000Z', now)).toBe('9h')
  expect(waitLabel('2026-10-15T10:00:00.000Z', now)).toBe('28d')
  expect(renewalDate('2026-11-14', '2026-11-12')).toBe('2026-12-14')
  expect(renewalDate('2026-10-01', '2026-11-12', 7)).toBe('2026-11-19')
  expect(snoozeUntil(now)).toBe('2026-11-13T10:00:00.000Z')
})

test('bulk decisions run one by one and collect errors per row', async () => {
  const seen: string[] = []
  const batch = feed.items.slice(0, 4)
  const result = await runBulk(batch, async (item) => {
    seen.push(item.id)
    if (item.id === 'allowlist:g-4') throw new Error('acme/widget-kit moved to def45678 since')
  })
  expect(seen).toEqual(ids(batch))
  expect(result.done).toEqual(['allowlist:g-1', 'allowlist:g-2', 'allowlist:a-1:ABC-123'])
  expect(result.failed).toEqual([
    {
      id: 'allowlist:g-4',
      title: 'Prefer some-lib for widget-kit 1.3.0',
      error: 'acme/widget-kit moved to def45678 since',
    },
  ])
})

test('shows uuids of items short and other ids whole', () => {
  expect(shortItemId('note:3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e')).toBe('3f2a9c1e')
  expect(shortItemId('allowlist:a-1:ABC-123')).toBe('a-1:ABC-123')
})

const budget: InboxItem = {
  ...base,
  id: 'budget:2026-11-09',
  kind: 'budget',
  title: 'AI spend is close to the weekly limit',
  scope: 'Organization',
  repos: [],
  createdAt: '2026-11-11T08:00:00.000Z',
  dueAt: '2026-11-13T00:00:00.000Z',
  week: '2026-11-09',
  spentUsd: 120,
  weeklyUsd: 150,
  warnPercent: 80,
}

test('a budget warning resets rather than lapses, so it never counts as expiring', () => {
  const past = { ...budget, id: 'budget:2026-11-02', dueAt: '2026-11-09T00:00:00.000Z' }
  expect(inboxKpis({ items: [budget, past], people: {} }, now)).toMatchObject({
    expired: 0,
    expiring: 0,
  })
})

const sortedIds = (sort: 'newest' | 'due') =>
  ids(filterInbox({ ...feed, items: [...feed.items, budget] }, { tab: 'open', kind: 'all', sort }))

test('sorts rows', () => {
  expect(sortedIds('newest')).toEqual([
    'budget:2026-11-09',
    'allowlist:g-3',
    'allowlist:a-1:ABC-123',
    'allowlist:g-4',
    'allowlist:l-1',
    'allowlist:g-1',
  ])
  expect(sortedIds('due')).toEqual([
    'allowlist:a-1:ABC-123',
    'allowlist:g-1',
    'allowlist:g-4',
    'allowlist:l-1',
    'allowlist:g-3',
    'budget:2026-11-09',
  ])
  expect(parseInboxSearch({ sort: 'due' })).toEqual({ sort: 'due' })
  expect(parseInboxSearch({ sort: 'oldest' })).toEqual({})
})
