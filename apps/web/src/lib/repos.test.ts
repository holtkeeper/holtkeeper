import { describe, expect, test } from 'bun:test'

import type { RepoReviewSetup, RepoSummary } from '@holtkeeper/api'

import {
  fleetKeyCommand,
  parseReposSearch,
  repoGroups,
  rulesText,
  stepKey,
  updatesText,
  vulnWidget,
} from './repos.ts'

const review = (state: RepoReviewSetup['state']): RepoReviewSetup => ({
  state,
  automatic: state !== 'off',
  bot: 'member',
  webhook: 'ok',
  missing: state === 'incomplete' ? ['bot'] : [],
})

const repo = (path: string, extra: Partial<RepoSummary> = {}): RepoSummary => ({
  repo: { forge: 'work', path },
  health: 'healthy',
  cells: {},
  review: review('ready'),
  summary: '',
  ...extra,
})

describe('search parameters', () => {
  test('keeps a trimmed text and setup=missing, drops the rest', () => {
    expect(parseReposSearch({ q: ' shapes ', setup: 'missing', sort: 'x' })).toEqual({
      q: 'shapes',
      setup: 'missing',
    })
    expect(parseReposSearch({ q: '', setup: 'other' })).toEqual({})
  })
})

describe('groups', () => {
  const repos = [
    repo('shapes/circle'),
    repo('shapes/square', { health: 'failing' }),
    repo('toys/shelf', { review: review('incomplete') }),
    repo('games/a', { review: review('off') }),
    repo('games/b', { review: { ...review('off'), offer: false } }),
  ]

  test('incomplete and off go to the bottom group, worst first in both', () => {
    const groups = repoGroups(repos, {})
    expect(groups.main.map((r) => r.repo.path)).toEqual([
      'shapes/square',
      'games/b',
      'shapes/circle',
    ])
    expect(groups.setup.map((r) => r.repo.path)).toEqual(['games/a', 'toys/shelf'])
  })

  test('text narrows both groups and setup=missing empties the main one', () => {
    expect(repoGroups(repos, { q: 'GAMES' }).main.map((r) => r.repo.path)).toEqual(['games/b'])
    expect(repoGroups(repos, { setup: 'missing' }).main).toEqual([])
  })

  test('a caller order replaces worst first', () => {
    const groups = repoGroups(repos, {}, (list) => list.toReversed())
    expect(groups.main.map((r) => r.repo.path)).toEqual([
      'games/b',
      'shapes/square',
      'shapes/circle',
    ])
  })
})

test('card widgets', () => {
  expect(vulnWidget(undefined)).toBeUndefined()
  const widget = vulnWidget({
    analysisId: 'a1',
    createdAt: '2026-11-01T00:00:00.000Z',
    severities: { critical: 1, high: 2, medium: 3, low: 0, unknown: 0 },
    active: 6,
    ignored: 0,
    expiredAllowlist: 0,
  })
  expect(widget?.critical).toBe(1)
  expect(widget?.segments.map((s) => s.value)).toEqual([1, 2, 3, 0])
  expect(rulesText({ page: 'computed', reviewMd: true, proposals: 2 })).toBe(
    'REVIEW.md in repository · 2 waiting',
  )
  expect(rulesText({ page: 'stored', reviewMd: false, proposals: 0 })).toBe('Page saved')
  expect(rulesText({ page: 'computed', reviewMd: false, proposals: 0 })).toBe('None')
  expect(rulesText(undefined)).toBeUndefined()
})

test('texts for updates', () => {
  expect(updatesText(undefined)).toEqual({ text: '—', tone: 'none' })
  expect(updatesText({ via: 'polling', intervalMs: 300_000 }).text).toBe('Polling · 5m')
  expect(updatesText({ via: 'polling', lastError: 'boom' })).toEqual({
    text: 'Poll failed',
    tone: 'danger',
  })
  expect(updatesText({ via: 'webhook' })).toEqual({ text: 'Webhook', tone: 'success' })
})

test('J and K step through rows and stop at the ends', () => {
  const keys = ['a', 'b', 'c']
  expect(stepKey(keys, undefined, 'next')).toBe('a')
  expect(stepKey(keys, undefined, 'previous')).toBe('c')
  expect(stepKey(keys, 'b', 'next')).toBe('c')
  expect(stepKey(keys, 'c', 'next')).toBe('c')
  expect(stepKey(keys, 'a', 'previous')).toBe('a')
  expect(stepKey(keys, 'gone', 'next')).toBe('a')
  expect(stepKey([], 'a', 'next')).toBeUndefined()
})

test('J, K and Enter drive the table except while typing or in a dialog', () => {
  expect(fleetKeyCommand({ key: 'j' })).toBe('next')
  expect(fleetKeyCommand({ key: 'K' })).toBe('previous')
  expect(fleetKeyCommand({ key: 'Enter' })).toBe('open')
  expect(fleetKeyCommand({ key: 'Escape' })).toBeUndefined()
  expect(fleetKeyCommand({ key: 'j', editable: true })).toBeUndefined()
  expect(fleetKeyCommand({ key: 'Enter', inDialog: true })).toBeUndefined()
  expect(fleetKeyCommand({ key: 'k', metaKey: true })).toBeUndefined()
})
