import { describe, expect, test } from 'bun:test'

import type { ReleaseCard } from '@holtkeeper/api'

import {
  type HomeReviewRun,
  criticalByDay,
  criticalKpi,
  median,
  myMergeRequests,
  releasesWaiting,
  repoWeeks,
  reviewActivity,
  reviewKpis,
  spendKpi,
  utcDays,
} from './home-dashboard.ts'

const now = new Date('2026-11-20T15:00:00.000Z')
const at = (day: string, hour = 10) => `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`

const run = (patch: Partial<HomeReviewRun> & { createdAt: string }): HomeReviewRun => ({
  repo: 'work:shapes/circle',
  iid: 1,
  title: 'Round the widget corners',
  mode: 'full',
  findings: 0,
  resolved: 0,
  ...patch,
})

describe('utcDays', () => {
  test('counts back from today, oldest first', () => {
    expect(utcDays(now, 3)).toEqual(['2026-11-18', '2026-11-19', '2026-11-20'])
  })
})

describe('reviewKpis', () => {
  test('counts distinct merge requests per day and week, leaving replies and skips out', () => {
    const runs = [
      run({ createdAt: at('2026-11-20'), iid: 1 }),
      run({ createdAt: at('2026-11-20', 12), iid: 1, mode: 'incremental' }),
      run({ createdAt: at('2026-11-19'), iid: 2 }),
      run({ createdAt: at('2026-11-19'), iid: 3, mode: 'reply' }),
      run({ createdAt: at('2026-11-18'), iid: 4, mode: 'skipped' }),
      run({ createdAt: at('2026-11-10'), iid: 5 }),
    ]
    const { reviews, resolved } = reviewKpis(runs, now)
    expect(reviews.value).toBe(2)
    expect(reviews.previous).toBe(1)
    expect(reviews.series.map((point) => point.day)).toEqual(utcDays(now, 7))
    expect(reviews.series.at(-1)?.value).toBe(1)
    expect(reviews.series.at(-2)?.value).toBe(1)
    expect(resolved).toBeUndefined()
  })

  test('the resolved share covers the last 7 days and each point the 7 days before it', () => {
    const runs = [
      run({ createdAt: at('2026-11-20'), findings: 4, resolved: 1 }),
      run({ createdAt: at('2026-11-15'), findings: 4, resolved: 3, iid: 2 }),
      run({ createdAt: at('2026-11-10'), findings: 2, resolved: 0, iid: 3 }),
    ]
    const { resolved } = reviewKpis(runs, now)
    expect(resolved?.value).toBe(0.5)
    expect(resolved?.previous).toBe(0)
    expect(resolved?.series.at(-1)?.value).toBe(0.5)
    expect(resolved?.series[0]?.value).toBe(0)
  })
})

describe('reviewActivity', () => {
  test('14 days of reviews and findings, the median minutes and the dismissed share', () => {
    const activity = reviewActivity({
      runs: [
        run({ createdAt: at('2026-11-20'), findings: 3 }),
        run({ createdAt: at('2026-11-07'), findings: 1, iid: 2 }),
        run({ createdAt: at('2026-11-01'), findings: 9, iid: 3 }),
      ],
      now,
      succeeded: [
        { createdAt: at('2026-11-20', 9), finishedAt: at('2026-11-20', 10) },
        { createdAt: at('2026-11-19', 9), finishedAt: '2026-11-19T09:06:00.000Z' },
        { createdAt: at('2026-11-02', 9), finishedAt: at('2026-11-02', 11) },
      ],
      dismissed: 1,
    })
    expect(activity.days).toHaveLength(14)
    expect(activity.days[0]).toEqual({ day: '2026-11-07', reviewed: 1, findings: 1 })
    expect(activity.days.at(-1)).toEqual({ day: '2026-11-20', reviewed: 1, findings: 3 })
    expect(activity.medianMinutes).toBe(33)
    expect(activity.dismissedShare).toBe(0.25)
    expect(activity).not.toHaveProperty('partial')
  })

  test('no findings, no dismissed share; no jobs, no median', () => {
    const activity = reviewActivity({ runs: [], now, succeeded: [], dismissed: 2, partial: true })
    expect(activity).not.toHaveProperty('dismissedShare')
    expect(activity).not.toHaveProperty('medianMinutes')
    expect(activity.partial).toBe(true)
  })
})

test('median of odd and even counts', () => {
  expect(median([])).toBeUndefined()
  expect(median([5, 1, 3])).toBe(3)
  expect(median([4, 1, 3, 2])).toBe(2.5)
})

test('repoWeeks counts merge requests per week, oldest week first', () => {
  const weeks = repoWeeks(
    [
      run({ createdAt: at('2026-11-20'), findings: 2 }),
      run({ createdAt: at('2026-11-19'), iid: 2 }),
      run({ createdAt: at('2026-10-24'), iid: 3, findings: 1 }),
      run({ createdAt: at('2026-10-01'), iid: 4 }),
      run({ createdAt: at('2026-11-20'), repo: 'work:colors/red' }),
    ],
    now,
  )
  expect(weeks.get('work:shapes/circle')).toEqual({ weeks: [1, 0, 0, 2], findings: 3 })
  expect(weeks.get('work:colors/red')?.weeks).toEqual([0, 0, 0, 1])
})

describe('myMergeRequests', () => {
  test('matches authors, takes the newest review and marks pending jobs reviewing', () => {
    const mine = myMergeRequests({
      runs: [
        run({ createdAt: at('2026-11-20'), iid: 1, author: 'Jane', mode: 'reply' }),
        run({ createdAt: at('2026-11-19', 16), iid: 1, author: 'Jane', findings: 2 }),
        run({ createdAt: at('2026-11-18'), iid: 2, author: 'jane' }),
        run({ createdAt: at('2026-11-18'), iid: 3, author: 'joe', findings: 1 }),
        run({ createdAt: at('2026-11-17'), iid: 4, author: 'jane' }),
      ],
      pending: [
        {
          repo: { forge: 'work', path: 'shapes/circle' },
          options: { mergeRequest: 4 },
          createdAt: at('2026-11-20', 14),
        },
        {
          repo: { forge: 'work', path: 'colors/red' },
          options: { mergeRequest: 9 },
          createdAt: at('2026-11-20', 13),
          progress: {
            steps: [],
            subject: { title: 'Paint the widget', author: 'JANE' },
            updatedAt: at('2026-11-20', 13),
          },
        },
        {
          repo: { forge: 'work', path: 'colors/red' },
          options: { mergeRequest: 10 },
          createdAt: at('2026-11-20', 13),
        },
      ],
      authors: new Set(['jane']),
      now,
    })
    expect(mine.items.map((item) => [item.repo, item.iid, item.status, item.findings])).toEqual([
      ['work:shapes/circle', 4, 'reviewing', 0],
      ['work:colors/red', 9, 'reviewing', 0],
      ['work:shapes/circle', 1, 'findings', 2],
      ['work:shapes/circle', 2, 'clean', 0],
    ])
    expect(mine.items[1]?.title).toBe('Paint the widget')
    expect(mine.total).toBe(4)
    expect(mine.reviewedSinceYesterday).toBe(1)
  })
})

const card = (path: string, patch: Partial<ReleaseCard>): ReleaseCard => ({
  repo: { forge: 'work', path },
  stage: 'idle',
  mode: 'merge-request',
  ahead: 0,
  aheadCapped: false,
  unreleased: 0,
  unreleasedCapped: false,
  tickets: [],
  pipelines: {},
  reasons: [],
  leftOut: 0,
  tasks: 0,
  environments: [],
  ...patch,
})

test('releasesWaiting keeps proposed releases and versions waiting, proposed first', () => {
  const result = releasesWaiting([
    card('shapes/circle', {
      stage: 'awaiting-version',
      next: '1.3.0',
      bump: 'minor',
      unreleased: 4,
      waitingSince: at('2026-11-10'),
    }),
    card('shapes/square', {
      stage: 'proposed',
      next: '2.0.0',
      bump: 'major',
      ahead: 12,
      request: { id: 7, title: 'Release 2.0.0', webUrl: 'https://gitlab.test/mr/7', draft: false },
    }),
    card('colors/red', { stage: 'awaiting-version', unreleased: 2 }),
    card('colors/blue', { stage: 'released' }),
  ])
  expect(result.total).toBe(2)
  expect(result.items).toEqual([
    {
      repo: 'work:shapes/square',
      stage: 'proposed',
      next: '2.0.0',
      bump: 'major',
      changes: 12,
      capped: false,
      request: { iid: 7, title: 'Release 2.0.0', url: 'https://gitlab.test/mr/7' },
      href: '/releases?repo=work%3Ashapes%2Fsquare',
    },
    {
      repo: 'work:shapes/circle',
      stage: 'awaiting-version',
      next: '1.3.0',
      bump: 'minor',
      changes: 4,
      capped: false,
      href: '/releases?repo=work%3Ashapes%2Fcircle',
    },
  ])
})

describe('critical series', () => {
  test('sums the audit current at the end of each day per repository', () => {
    const days = utcDays(now, 4)
    const byDay = criticalByDay(days, [
      [
        { at: at('2026-11-15'), critical: 2 },
        { at: at('2026-11-19'), critical: 1 },
      ],
      [{ at: at('2026-11-18', 23), critical: 3 }],
    ])
    expect(byDay).toEqual([2, 5, 4, 4])
    expect(criticalKpi(6, days, byDay)).toEqual({
      value: 6,
      previous: 4,
      series: [
        { day: '2026-11-18', value: 5 },
        { day: '2026-11-19', value: 4 },
        { day: '2026-11-20', value: 4 },
      ],
    })
  })
})

test('spendKpi sums this week and the week before', () => {
  const kpi = spendKpi(
    new Map([
      ['2026-11-20', 3],
      ['2026-11-14', 2],
      ['2026-11-13', 5],
    ]),
    now,
  )
  expect(kpi.value).toBe(5)
  expect(kpi.previous).toBe(5)
  expect(kpi.series.map((point) => point.value)).toEqual([2, 0, 0, 0, 0, 0, 3])
})
