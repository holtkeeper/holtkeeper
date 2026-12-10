import { describe, expect, test } from 'bun:test'

import type { RepositoryActivity } from '@holtkeeper/forge'
import type { RepoActivityDay } from '@holtkeeper/store'

import { aggregateActivity, periodStart, rankActivity } from './activity.ts'

const round = { forge: 'work', path: 'acme/round' }

const event = (
  at: string,
  kind: RepositoryActivity['kind'],
  username = 'kim',
  id = '7',
  count = 1,
): RepositoryActivity => ({ id: `${at}-${kind}-${id}`, at, kind, count, actor: { id, username } })

const day = (
  path: string,
  date: string,
  counts: Partial<Pick<RepoActivityDay, 'commits' | 'mergeRequests' | 'reviews' | 'comments'>>,
): RepoActivityDay => ({
  forge: 'work',
  path,
  userId: '7',
  username: 'kim',
  day: date,
  commits: 0,
  mergeRequests: 0,
  reviews: 0,
  comments: 0,
  lastAt: `${date}T12:00:00.000Z`,
  ...counts,
})

describe('aggregateActivity', () => {
  test('one row per person and UTC day, counted by kind', () => {
    const rows = aggregateActivity(round, [
      event('2026-11-01T23:59:00.000Z', 'push', 'kim', '7', 3),
      event('2026-11-02T00:01:00.000Z', 'push'),
      event('2026-11-01T10:00:00.000Z', 'mergeRequest'),
      event('2026-11-01T11:00:00.000Z', 'review'),
      event('2026-11-01T12:00:00.000Z', 'comment'),
    ])
    expect(rows.toSorted((a, b) => a.day.localeCompare(b.day))).toEqual([
      {
        ...round,
        userId: '7',
        username: 'kim',
        day: '2026-11-01',
        commits: 3,
        mergeRequests: 1,
        reviews: 1,
        comments: 1,
        lastAt: '2026-11-01T23:59:00.000Z',
      },
      {
        ...round,
        userId: '7',
        username: 'kim',
        day: '2026-11-02',
        commits: 1,
        mergeRequests: 0,
        reviews: 0,
        comments: 0,
        lastAt: '2026-11-02T00:01:00.000Z',
      },
    ])
  })

  test('skips the configured bot and GitLab bot users; keeps the newest username', () => {
    const rows = aggregateActivity(
      round,
      [
        event('2026-11-01T10:00:00.000Z', 'push', 'keeper', '1'),
        event('2026-11-01T10:00:00.000Z', 'push', 'project_42_bot_abc', '2'),
        event('2026-11-01T10:00:00.000Z', 'push', 'kim.old'),
        event('2026-11-03T10:00:00.000Z', 'push', 'kim.new'),
      ],
      ['Keeper'],
    )
    expect(rows.map((row) => [row.userId, row.day, row.username])).toEqual([
      ['7', '2026-11-01', 'kim.new'],
      ['7', '2026-11-03', 'kim.new'],
    ])
  })
})

describe('rankActivity', () => {
  const now = new Date('2026-11-30T15:00:00.000Z')

  test('weights kinds, caps commits and comments and halves every 30 days', () => {
    const [today, old] = rankActivity(
      [
        day('acme/round', '2026-11-30', {
          commits: 50,
          comments: 40,
          mergeRequests: 1,
          reviews: 1,
        }),
        day('acme/square', '2026-10-31', { mergeRequests: 10 }),
      ],
      now,
      '3m',
    )
    expect(today).toMatchObject({ repo: 'work:acme/round', score: 25, commits: 50, comments: 40 })
    expect(old).toMatchObject({ repo: 'work:acme/square', score: 15 })
  })

  test('ties go to the most recent activity, then the repository key', () => {
    const ranked = rankActivity(
      [
        day('acme/b', '2026-11-30', { commits: 1 }),
        day('acme/a', '2026-11-30', { commits: 1 }),
        { ...day('acme/c', '2026-11-30', { commits: 1 }), lastAt: '2026-11-30T14:00:00.000Z' },
      ],
      now,
      '1m',
    )
    expect(ranked.map((entry) => entry.repo)).toEqual(['work:acme/c', 'work:acme/a', 'work:acme/b'])
  })

  test('leaves out days before the period and days without weight', () => {
    const ranked = rankActivity(
      [
        day('acme/old', '2026-10-31', { commits: 5 }),
        day('acme/empty', '2026-11-29', {}),
        day('acme/new', '2026-11-01', { reviews: 1 }),
      ],
      now,
      '1m',
    )
    expect(ranked.map((entry) => entry.repo)).toEqual(['work:acme/new'])
  })
})

test('periodStart counts the current day into the period', () => {
  const now = new Date('2026-11-30T15:00:00.000Z')
  expect(periodStart(now, '1m')).toBe('2026-11-01')
  expect(periodStart(now, '3m')).toBe('2026-09-01')
  expect(periodStart(now, '6m')).toBe('2026-06-02')
})
