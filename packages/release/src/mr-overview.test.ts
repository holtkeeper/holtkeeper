import { describe, expect, test } from 'bun:test'

import type { CommitRecord, DiffFile, MergeRequestRecord } from '@holtkeeper/forge'

import {
  changeGroupOf,
  newTagUrl,
  outsideCodeOf,
  releaseMergeRequests,
  suggestVersion,
  tagStyleOf,
} from './mr-overview.ts'

describe('changeGroupOf', () => {
  test('reads the conventional type, then the branch prefix', () => {
    expect(changeGroupOf({ title: 'feat(cart): share widgets' })).toEqual({
      group: 'features',
      breaking: false,
    })
    expect(changeGroupOf({ title: 'ABC-12 fix: round totals' }).group).toBe('fixes')
    expect(changeGroupOf({ title: 'perf: faster shapes' }).group).toBe('fixes')
    expect(changeGroupOf({ title: 'Widget sharing', sourceBranch: 'feature/ABC-1' }).group).toBe(
      'features',
    )
    expect(changeGroupOf({ title: 'chore: bump some-lib' }).group).toBe('internal')
    expect(changeGroupOf({ title: 'feat!: drop old shapes' }).breaking).toBe(true)
    expect(
      changeGroupOf({ title: 'refactor: shapes', description: 'BREAKING CHANGE: no more circles' })
        .breaking,
    ).toBe(true)
  })
})

describe('suggestVersion', () => {
  const feature = { group: 'features' as const, breaking: false }
  const fix = { group: 'fixes' as const, breaking: false }
  test('breaking → major, feature → minor, else patch', () => {
    expect(suggestVersion('2.13.2', [feature, fix, fix])).toMatchObject({
      version: '2.14.0',
      bump: 'minor',
      features: 1,
      fixes: 2,
    })
    expect(suggestVersion('2.13.2', [fix]).version).toBe('2.13.3')
    expect(suggestVersion('2.13.2', [{ ...fix, breaking: true }]).version).toBe('3.0.0')
    expect(suggestVersion('0.4.1', [{ ...fix, breaking: true }]).version).toBe('0.5.0')
    expect(suggestVersion(undefined, [fix]).version).toBe('0.1.0')
  })
})

test('tagStyleOf follows the most common prefix and its newest version', () => {
  expect(
    tagStyleOf([{ name: 'v2.9.0' }, { name: 'v2.13.2' }, { name: 'nightly' }, { name: '1.0.0' }]),
  ).toEqual({ prefix: 'v', latest: { tag: 'v2.13.2', version: '2.13.2' } })
  expect(tagStyleOf([{ name: 'release-1.2.0', committedAt: '2026-11-01T00:00:00Z' }])).toEqual({
    prefix: 'release-',
    latest: { tag: 'release-1.2.0', version: '1.2.0', at: '2026-11-01T00:00:00Z' },
  })
  expect(tagStyleOf([])).toEqual({ prefix: 'v' })
})

test('newTagUrl encodes the ref and the tag name', () => {
  expect(newTagUrl('https://forge.example/shop/storefront/', 'main', 'v2.14.0')).toBe(
    'https://forge.example/shop/storefront/-/tags/new?ref=main&tag_name=v2.14.0',
  )
  expect(newTagUrl('https://forge.example/a', 'release/x', 'v1.0.0+b')).toBe(
    'https://forge.example/a/-/tags/new?ref=release%2Fx&tag_name=v1.0.0%2Bb',
  )
})

const commit = (sha: string, title: string, message = title): CommitRecord => ({
  sha,
  parents: [],
  authorName: 'Dev',
  authorEmail: 'dev@example.com',
  authoredAt: '2026-12-01T10:00:00Z',
  title,
  message,
})

const record = (id: number, overrides: Partial<MergeRequestRecord> = {}): MergeRequestRecord => ({
  id,
  title: `feat: widget ${id}`,
  description: '',
  sourceBranch: `feature/ABC-${id}`,
  targetBranch: 'develop',
  state: 'merged',
  draft: false,
  labels: [],
  author: 'dev',
  webUrl: `https://forge.example/shop/storefront/-/merge_requests/${id}`,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  ...overrides,
})

test('releaseMergeRequests keeps merge requests whose commits the target lacks', async () => {
  const queries: unknown[] = []
  const result = await releaseMergeRequests(
    {
      listCommits: async (_repo, query) => {
        queries.push(query)
        return [
          commit('m2', 'Merge branch x', 'Merge branch x\n\nSee merge request shop/storefront!12'),
          commit('s1', 'fix: round totals'),
        ]
      },
      listMergeRequests: async () => [
        record(11, {
          squashCommitSha: 's1',
          title: 'fix: round totals',
          mergedAt: '2026-12-01T09:00:00Z',
        }),
        record(12, { mergedAt: '2026-12-02T09:00:00Z' }),
        record(13, { mergeCommitSha: 'elsewhere' }),
      ],
    },
    { forge: 'work', path: 'shop/storefront' },
    { source: 'develop', target: 'main' },
  )
  expect(queries).toEqual([{ ref: 'develop', since: 'main', limit: 301 }])
  expect(result.commits).toBe(2)
  expect(result.mergeRequests.map((mr) => [mr.id, mr.group, mr.tickets])).toEqual([
    [11, 'fixes', ['ABC-11']],
    [12, 'features', ['ABC-12']],
  ])
})

const file = (path: string, diff: string, status: DiffFile['status'] = 'modified'): DiffFile => ({
  oldPath: path,
  newPath: path,
  status,
  diff,
})

test('outsideCodeOf reads dependencies, env examples and migrations', () => {
  const facts = outsideCodeOf([
    file(
      'package.json',
      [
        '@@ -1,8 +1,8 @@',
        '-  "version": "1.0.0",',
        '+  "version": "1.1.0",',
        '-    "build": "tsc",',
        '+    "build": "tsc -b",',
        '-    "some-lib": "^3.1.4",',
        '+    "some-lib": "^3.2.0",',
        '-    "in-view-lib": "^1.0.0",',
        '+    "@acme/shapes": "workspace:*",',
      ].join('\n'),
    ),
    file('go.mod', '-\tgithub.com/acme/widgets v1.2.0\n+\tgithub.com/acme/widgets v1.3.0'),
    file('.env.example', '+WIDGET_LINK_TTL=30d\n-OLD=1\n+OLD=2'),
    file('db/migrations/0042_widget_links.sql', '+CREATE TABLE x ();', 'added'),
    file('src/migrations.ts', '+x', 'added'),
  ])
  expect(facts.dependencies).toEqual([
    { name: '@acme/shapes', change: 'added', to: 'workspace:*', file: 'package.json' },
    { name: 'in-view-lib', change: 'removed', from: '^1.0.0', file: 'package.json' },
    { name: 'some-lib', change: 'updated', from: '^3.1.4', to: '^3.2.0', file: 'package.json' },
    {
      name: 'github.com/acme/widgets',
      change: 'updated',
      from: 'v1.2.0',
      to: 'v1.3.0',
      file: 'go.mod',
    },
  ])
  expect(facts.envVars).toEqual([{ name: 'WIDGET_LINK_TTL', value: '30d', file: '.env.example' }])
  expect(facts.migrations).toEqual(['db/migrations/0042_widget_links.sql'])
  expect(facts.migrationTables).toEqual([
    { path: 'db/migrations/0042_widget_links.sql', tables: ['x'] },
  ])
})
