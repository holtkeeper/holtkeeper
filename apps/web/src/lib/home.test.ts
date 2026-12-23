import { describe, expect, test } from 'bun:test'

import type { HomeAttentionItem, RepoSummary } from '@holtkeeper/api'

import {
  attentionRows,
  deltaHighText,
  firstName,
  greeting,
  groupAttention,
  homeSummary,
  kpiDelta,
  mergeRequestTag,
  minutesText,
  releaseChanges,
  repoHealth,
  reviewModeTag,
  sparkPoints,
  spendSegments,
  weekdayInitial,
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
  test('the change in high findings reads in words', () => {
    expect(deltaHighText(undefined)).toBeUndefined()
    expect(deltaHighText(0)).toBe('No change in high findings since the audits before')
    expect(deltaHighText(2)).toBe('+2 high since the audits before')
    expect(deltaHighText(-1)).toBe('−1 high since the audits before')
  })
})

describe('spendSegments', () => {
  test('sums task kinds per feature, the largest first in their tones, then the rest as Other', () => {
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
    expect(segments.map((segment) => segment.tone)).toEqual(['code', 'info', 'default'])
  })

  test('renders all named features without folding into Other by default', () => {
    const segments = spendSegments({
      byFeature: [
        { feature: 'review', costUsd: 40, runs: 10 },
        { feature: 'slack-ops', costUsd: 5, runs: 4 },
        { feature: 'security-triage', costUsd: 2, runs: 2 },
        { feature: 'release-notes', costUsd: 1, runs: 1 },
        { feature: 'vision-confluence', costUsd: 0.5, runs: 8 },
        { feature: 'atlassian-embedding', costUsd: 0.1, runs: 20 },
      ],
    })
    expect(segments.map((segment) => segment.label)).toEqual([
      'Reviews',
      'Slack ops',
      'Vulnerability triage',
      'Releases and QA',
      'Vision and diagrams',
      'Knowledge index',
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

describe('greeting', () => {
  test('follows the local time of day', () => {
    expect(greeting(new Date(2026, 11, 10, 8))).toBe('Good morning')
    expect(greeting(new Date(2026, 11, 10, 12))).toBe('Good afternoon')
    expect(greeting(new Date(2026, 11, 10, 19))).toBe('Good evening')
    expect(greeting(new Date(2026, 11, 10, 2))).toBe('Good evening')
  })

  test('greets by the first word of the name', () => {
    expect(firstName('Ada Lovelace')).toBe('Ada')
    expect(firstName('  ')).toBeUndefined()
    expect(firstName(undefined)).toBeUndefined()
  })

  test('the summary counts actions and reviewed merge requests', () => {
    expect(homeSummary(0)).toBe('Nothing needs you today')
    expect(homeSummary(1, 0)).toBe('1 thing needs you today')
    expect(homeSummary(5, 2)).toBe(
      '5 things need you today · 2 of your merge requests were reviewed since yesterday',
    )
    expect(homeSummary(2, 1)).toContain('1 of your merge requests was reviewed')
  })
})

describe('kpiDelta', () => {
  test('percent of last week, green when up is better', () => {
    expect(kpiDelta({ value: 38, previous: 34 }, 'percent', 'up')).toEqual({
      text: '+12%',
      tone: 'success',
    })
    expect(kpiDelta({ value: 30, previous: 40 }, 'percent', 'up')).toEqual({
      text: '−25%',
      tone: 'danger',
    })
    expect(kpiDelta({ value: 3, previous: 0 }, 'percent', 'up')?.text).toBe('+3')
    expect(kpiDelta({ value: 3 }, 'percent', 'up')).toBeUndefined()
  })

  test('points of a share and plain counts, red when up is worse', () => {
    expect(kpiDelta({ value: 0.71, previous: 0.65 }, 'points', 'up')?.text).toBe('+6 pts')
    expect(kpiDelta({ value: 4, previous: 3 }, 'count', 'down')).toEqual({
      text: '+1',
      tone: 'danger',
    })
    expect(kpiDelta({ value: 2, previous: 2 }, 'count', 'down')).toEqual({
      text: 'No change',
      tone: 'default',
    })
  })
})

test('series and day helpers', () => {
  expect(sparkPoints([{ day: '2026-12-10', value: 3 }])).toEqual([
    { at: '2026-12-10T12:00:00.000Z', value: 3 },
  ])
  expect(weekdayInitial('2026-12-10')).toBe('T')
  expect(weekdayInitial('2026-12-07')).toBe('M')
  expect(minutesText(0.4)).toBe('under a minute')
  expect(minutesText(6.2)).toBe('6 min')
  expect(minutesText(80)).toBe('1 h 20 min')
  expect(minutesText(120)).toBe('2 h')
})

test('tags of review modes, merge requests and releases', () => {
  expect(reviewModeTag({ mode: 'automatic' }).label).toBe('Automatic')
  expect(reviewModeTag({ mode: 'requested', offer: true }).label).toBe('When asked, with offer')
  expect(reviewModeTag({ mode: 'requested', offer: false }).label).toBe('When asked')
  expect(mergeRequestTag({ status: 'findings', findings: 2 })).toEqual({
    label: '2 findings',
    tone: 'warning',
  })
  expect(mergeRequestTag({ status: 'clean', findings: 0 }).label).toBe('Clean')
  expect(mergeRequestTag({ status: 'reviewing', findings: 0 }).tone).toBe('info')
  expect(releaseChanges({ changes: 14, capped: false })).toBe('14 changes')
  expect(releaseChanges({ changes: 200, capped: true })).toBe('200+ changes')
  expect(releaseChanges({ changes: 0, capped: false })).toBe('Release MR open')
})
