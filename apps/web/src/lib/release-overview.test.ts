import { describe, expect, test } from 'bun:test'

import type { EnvironmentSummary, ReleaseCard } from '@holtkeeper/api'

import {
  byState,
  environmentColumns,
  environmentTag,
  environmentTicks,
  filterOverview,
  overviewCounts,
  overviewSortValue,
  overviewState,
  overviewStateText,
  overviewTag,
  targetPipeline,
  withEnvironments,
} from './release-overview.ts'

const env = (name: string, extra: Partial<EnvironmentSummary> = {}): EnvironmentSummary => ({
  name,
  status: 'success',
  ...extra,
})

const card = (path: string, extra: Partial<ReleaseCard> = {}): ReleaseCard => ({
  repo: { forge: 'gitlab', path },
  stage: 'released',
  mode: 'merge-request',
  source: 'develop',
  target: 'main',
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
  ...extra,
})

describe('overviewState', () => {
  test('an error comes before everything else', () => {
    const row = card('acme/widget-kit', {
      error: 'Token expired',
      stage: 'awaiting-version',
      environments: [env('staging', { status: 'failed' })],
    })
    expect(overviewState(row)).toBe('unread')
    expect(overviewTag(row)).toEqual({ label: 'Could not read the forge', tone: 'danger' })
  })

  test('a failed deploy names its environment', () => {
    const row = card('acme/ledger-api', {
      stage: 'awaiting-version',
      environments: [env('staging', { status: 'failed' }), env('production')],
    })
    expect(overviewState(row)).toBe('deploy-failed')
    expect(overviewStateText(row)).toBe('Deploy to staging failed')
  })

  test('merged changes wait for a version', () => {
    const waiting = card('acme/widget-kit', { stage: 'awaiting-version' })
    expect(overviewState(waiting)).toBe('awaiting-version')
    expect(overviewTag(waiting)).toEqual({ label: 'Waiting for a version', tone: 'warning' })
  })

  test('pending steps come before deploys, deploys before the stage', () => {
    expect(overviewState(card('a/b', { stage: 'proposed' }))).toBe('proposed')
    expect(overviewState(card('a/b', { stage: 'candidate' }))).toBe('candidate')
    const ready = card('a/b', { environments: [env('production', { status: 'ready' })] })
    expect(overviewState(ready)).toBe('deploy-ready')
    const running = card('a/b', { environments: [env('production', { status: 'running' })] })
    expect(overviewState(running)).toBe('deploying')
    expect(overviewStateText(running)).toBe('Deploying to production')
    expect(overviewState(card('a/b', { stage: 'idle' }))).toBe('idle')
    expect(overviewTag(card('a/b', { stage: 'idle' })).tone).toBe('default')
  })
})

describe('order', () => {
  test('by state, then by path', () => {
    const rows = [
      card('acme/zeta', { stage: 'released' }),
      card('acme/beta', { stage: 'proposed' }),
      card('acme/alpha', { stage: 'proposed' }),
      card('acme/gamma', { stage: 'awaiting-version' }),
      card('acme/delta', { stage: 'awaiting-version' }),
    ]
    expect(byState(rows).map((row) => row.repo.path)).toEqual([
      'acme/delta',
      'acme/gamma',
      'acme/alpha',
      'acme/beta',
      'acme/zeta',
    ])
  })

  test('sort values by column', () => {
    const row = card('acme/widget-kit', {
      latest: { tag: 'v4.2.1', version: '4.2.1', sha: 'abc', date: '2026-11-06T10:00:00Z' },
      next: '4.3.0',
      unreleased: 14,
      pipelines: {
        target: { id: 1, status: 'failed', sha: 'abc', webUrl: 'https://example.test/p/1' },
      },
    })
    expect(overviewSortValue(row, 'repo')).toBe('acme/widget-kit')
    expect(overviewSortValue(row, 'latest')).toEqual(new Date('2026-11-06T10:00:00Z'))
    expect(overviewSortValue(row, 'next')).toBe('4.3.0')
    expect(overviewSortValue(row, 'unreleased')).toBe(14)
    expect(overviewSortValue(row, 'ci')).toBe(0)
    expect(overviewSortValue(card('a/b'), 'ci')).toBeUndefined()
    expect(overviewSortValue(card('a/b', { error: 'x' }), 'stage')).toBe(0)
  })
})

test('filterOverview matches path and versions', () => {
  const rows = [
    card('acme/widget-kit', { next: '4.3.0' }),
    card('acme/ledger-api', {
      latest: { tag: 'v3.14.0', version: '3.14.0', sha: 'def' },
    }),
  ]
  expect(filterOverview(rows, ' WIDGET ').map((row) => row.repo.path)).toEqual(['acme/widget-kit'])
  expect(filterOverview(rows, '4.3').map((row) => row.repo.path)).toEqual(['acme/widget-kit'])
  expect(filterOverview(rows, 'v3.14').map((row) => row.repo.path)).toEqual(['acme/ledger-api'])
  expect(filterOverview(rows, '')).toHaveLength(2)
})

test('overviewCounts', () => {
  const rows = [
    card('a/1', { stage: 'awaiting-version', unreleased: 14 }),
    card('a/2', { stage: 'proposed', unreleased: 300, unreleasedCapped: true }),
    card('a/3', { environments: [env('prod', { status: 'running' })] }),
    card('a/4', { environments: [env('prod', { status: 'failed' })] }),
    card('a/5', { error: 'Token expired' }),
  ]
  expect(overviewCounts(rows)).toEqual({
    repos: 5,
    awaitingVersion: 1,
    proposed: 1,
    deploying: 1,
    deployFailed: 1,
    unread: 1,
    unreleased: 314,
    unreleasedCapped: true,
  })
})

describe('environments', () => {
  test('union of names in first-seen order, columns up to three', () => {
    const rows = [
      card('a/1', { environments: [env('staging'), env('production')] }),
      card('a/2', { environments: [env('review'), env('staging')] }),
    ]
    expect(environmentColumns(rows)).toEqual({
      names: ['staging', 'production', 'review'],
      ticks: false,
    })
    expect(environmentColumns([])).toEqual({ names: [], ticks: false })
  })

  test('more than three collapse to a tick strip', () => {
    const rows = [
      card('a/1', { environments: [env('dev'), env('staging')] }),
      card('a/2', { environments: [env('canary'), env('production')] }),
    ]
    expect(environmentColumns(rows).ticks).toBe(true)
  })

  test('keeps rows that deploy to a chosen environment', () => {
    const rows = [
      card('a/1', { environments: [env('staging'), env('production')] }),
      card('a/2', { environments: [env('review')] }),
      card('a/3'),
    ]
    expect(withEnvironments(rows, ['production', 'review']).map((row) => row.repo.path)).toEqual([
      'a/1',
      'a/2',
    ])
    expect(withEnvironments(rows, [])).toHaveLength(3)
  })

  test('a ready environment warns and a skipped one stays neutral', () => {
    expect(environmentTag('ready')).toEqual({ label: 'Ready', tone: 'warning' })
    expect(environmentTag('skipped')).toEqual({ label: 'Skipped', tone: 'default' })
  })

  test('ticks per name with the running version, neutral where missing', () => {
    const row = card('a/1', {
      environments: [
        env('staging', { status: 'success', version: '4.2.1' }),
        env('production', { status: 'missing' }),
      ],
    })
    expect(environmentTicks(row, ['staging', 'production', 'canary'])).toEqual([
      { tone: 'success', label: 'staging: Deployed · 4.2.1' },
      { tone: 'skipped', label: 'production: No job' },
      { tone: 'skipped', label: 'canary: not configured' },
    ])
  })
})

test('targetPipeline', () => {
  expect(targetPipeline(card('a/b'))).toEqual({ label: 'Not read', tone: 'none' })
  expect(
    targetPipeline(
      card('a/b', {
        pipelines: {
          target: { id: 1, status: 'success', sha: 'abc', webUrl: 'https://example.test' },
        },
      }),
    ),
  ).toEqual({ label: 'Passed', tone: 'success' })
})
