import { describe, expect, test } from 'bun:test'

import { applyRepoFilter, defaultRepoFilter, parseRepoFilter, periodOf } from './repo-filter.ts'

const keyOf = (item: { repo?: string }) => item.repo

describe('parseRepoFilter', () => {
  test('knows all and the three activity periods', () => {
    expect(parseRepoFilter('all')).toBe('all')
    expect(parseRepoFilter('activity-1m')).toBe('activity-1m')
    expect(parseRepoFilter('activity-6m')).toBe('activity-6m')
    expect(parseRepoFilter('activity-2m')).toBeUndefined()
    expect(parseRepoFilter('mine')).toBeUndefined()
    expect(parseRepoFilter(undefined)).toBeUndefined()
  })

  test('periodOf reads the period of an activity filter', () => {
    expect(periodOf('activity-3m')).toBe('3m')
    expect(periodOf('all')).toBeUndefined()
  })
})

test('defaultRepoFilter picks 3 months only for linked people with activity', () => {
  expect(defaultRepoFilter({ linked: true, repos: [{}] })).toBe('activity-3m')
  expect(defaultRepoFilter({ linked: true, repos: [] })).toBe('all')
  expect(defaultRepoFilter({ linked: false, repos: [] })).toBe('all')
  expect(defaultRepoFilter(undefined)).toBe('all')
})

describe('applyRepoFilter', () => {
  const items = [
    { name: 'a', repo: 'work:acme/a' },
    { name: 'b', repo: 'work:acme/b' },
    { name: 'b2', repo: 'work:acme/b' },
    { name: 'c', repo: 'work:acme/c' },
    { name: 'none' },
  ]

  test('all keeps every item in order', () => {
    expect(applyRepoFilter(items, keyOf, 'all', []).map((item) => item.name)).toEqual([
      'a',
      'b',
      'b2',
      'c',
      'none',
    ])
  })

  test('activity keeps active repositories ordered by rank, stable within one repository', () => {
    const activity = [{ repo: 'work:acme/c' }, { repo: 'work:acme/b' }]
    expect(applyRepoFilter(items, keyOf, 'activity-3m', activity).map((item) => item.name)).toEqual(
      ['c', 'b', 'b2'],
    )
  })

  test('no activity leaves nothing', () => {
    expect(applyRepoFilter(items, keyOf, 'activity-1m', [])).toEqual([])
  })
})
