import { describe, expect, test } from 'bun:test'

import type { HomeAttentionItem, RepoSummary } from '@holtkeeper/api'

import {
  attentionRows,
  deltaHighText,
  groupAttention,
  otherVulnSegments,
  repoHealth,
  spendSegments,
} from './home.ts'

const attention = (id: string, extra: Partial<HomeAttentionItem> = {}): HomeAttentionItem => ({
  id,
  kind: 'job-failures',
  severity: 'high',
  title: 'Widgets failed',
  repos: [{ repo: 'work:shapes/circle' }],
  count: 1,
  at: '2026-10-30T11:00:00.000Z',
  href: '/ops/runs',
  action: { type: 'open', label: 'View runs', href: '/ops/runs' },
  ...extra,
})

const summary = (
  path: string,
  health: RepoSummary['health'],
  cells: RepoSummary['cells'] = {},
): RepoSummary => ({
  repo: { forge: 'work', path },
  health,
  cells,
  review: { state: 'ready', automatic: true, bot: 'member', webhook: 'ok', missing: [] },
  summary: '',
})

const cell = (tone: 'ok' | 'warn' | 'bad' | 'info' | 'none') => ({ value: tone, sub: '', tone })

test('snoozed attention rows move after the rest, order kept otherwise', () => {
  const rows = attentionRows([
    attention('a', { snoozed: true }),
    attention('b'),
    attention('c', { snoozed: true }),
    attention('d'),
  ])
  expect(rows.map((row) => row.id)).toEqual(['b', 'd', 'a', 'c'])
})

describe('repoHealth', () => {
  test('ranks by health, then by the score of the cells, then by path', () => {
    const ranked = repoHealth([
      summary('shapes/square', 'healthy', { security: cell('ok') }),
      summary('shapes/circle', 'warnings', { security: cell('warn') }),
      summary('shapes/oval', 'failing', { security: cell('bad') }),
      summary('shapes/star', 'not-analysed'),
      summary('shapes/cube', 'failing', { security: cell('bad'), licenses: cell('warn') }),
      summary('shapes/cone', 'warnings', { security: cell('warn') }),
    ])
    expect(ranked.map((entry) => entry.summary.repo.path)).toEqual([
      'shapes/cube',
      'shapes/oval',
      'shapes/circle',
      'shapes/cone',
      'shapes/star',
      'shapes/square',
    ])
    expect(ranked[0]).toMatchObject({ key: 'work:shapes/cube', score: 11 })
  })

  test('a failing repository outranks a warning one with more warnings', () => {
    const ranked = repoHealth([
      summary('a', 'warnings', {
        security: cell('warn'),
        review: cell('warn'),
        licenses: cell('warn'),
      }),
      summary('b', 'failing', { security: cell('bad') }),
    ])
    expect(ranked.map((entry) => entry.key)).toEqual(['work:b', 'work:a'])
  })
})

describe('vulnerability cards', () => {
  test('the other bar runs high to low and the delta reads in words', () => {
    expect(otherVulnSegments({ high: 2, medium: 1, low: 0 }).map((s) => s.value)).toEqual([2, 1, 0])
    expect(deltaHighText(undefined)).toBeUndefined()
    expect(deltaHighText(0)).toBe('No change in high findings since the audits before')
    expect(deltaHighText(2)).toBe('+2 high since the audits before')
    expect(deltaHighText(-1)).toBe('−1 high since the audits before')
  })
})

describe('spendSegments', () => {
  test('sums task kinds per feature, the largest darkest first, then the rest as Other', () => {
    const segments = spendSegments(
      {
        byFeature: [
          { feature: 'release-notes', costUsd: 4, runs: 2 },
          { feature: 'review', costUsd: 3, runs: 2 },
          { feature: 'qa-notes', costUsd: 2, runs: 1 },
          { feature: 'chat', costUsd: 1, runs: 4 },
          { feature: 'other', costUsd: 0.25, runs: 1 },
          { feature: 'guide', costUsd: 0.5, runs: 3 },
        ],
      },
      2,
    )
    expect(segments.map(({ label, costUsd, runs }) => ({ label, costUsd, runs }))).toEqual([
      { label: 'Releases and QA', costUsd: 6, runs: 3 },
      { label: 'Reviews', costUsd: 3, runs: 2 },
      { label: 'Other', costUsd: 1.75, runs: 8 },
    ])
    expect(segments.map((segment) => segment.color)).toEqual([
      'color-mix(in oklab, var(--fg) 88%, var(--raise))',
      'color-mix(in oklab, var(--fg) 64%, var(--raise))',
      'color-mix(in oklab, var(--fg) 14%, var(--raise))',
    ])
  })
})

describe('groupAttention', () => {
  const items = [
    attention('a', { severity: 'medium', repos: [{ repo: 'work:shapes/square' }] }),
    attention('b', { severity: 'critical', kind: 'review-setup' }),
    attention('c', { severity: 'low', kind: 'review-suggestions', repos: [] }),
    attention('d', { severity: 'critical', snoozed: true }),
  ]

  test('severity groups run worst first and leave snoozed rows out', () => {
    expect(
      groupAttention(items, 'severity').map((group) => [
        group.label,
        group.items.map((item) => item.id),
      ]),
    ).toEqual([
      ['Critical', ['b']],
      ['Medium', ['a']],
      ['Low', ['c']],
    ])
  })

  test('snoozed rows come back on request, after the rest of their group', () => {
    expect(groupAttention(items, 'severity', true)[0]!.items.map((item) => item.id)).toEqual([
      'b',
      'd',
    ])
  })

  test('kind groups keep row order and repository groups put rows about no repository last', () => {
    expect(groupAttention(items, 'kind').map((group) => group.label)).toEqual([
      'Job failure',
      'Review setup',
      'Review suggestions',
    ])
    expect(groupAttention(items, 'repo').map((group) => group.label)).toEqual([
      'shapes/circle',
      'shapes/square',
      'No repository',
    ])
  })
})
