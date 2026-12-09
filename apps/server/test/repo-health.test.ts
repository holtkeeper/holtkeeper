import { beforeEach, describe, expect, test } from 'bun:test'

import type { RepoTarget } from '@holtkeeper/access'
import { auditAnalysis } from '@holtkeeper/analyzers'
import type { ReleaseCard } from '@holtkeeper/api'
import type { AnalysisHead, Job, SettingEntry, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import {
  type HealthAccess,
  type HealthSources,
  healthOf,
  indexSources,
  readHealthSources,
  repoHealth,
} from '../src/repo-health.ts'

const NOW = new Date('2026-10-30T12:00:00.000Z')
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()

const circle: RepoTarget = { forge: 'work', path: 'shapes/circle', teams: ['shapes'] }
const square: RepoTarget = { forge: 'work', path: 'shapes/square', teams: ['shapes'] }

const head = (kind: string, metrics?: object, patch: Partial<AnalysisHead> = {}): AnalysisHead => ({
  id: `${kind}-${Math.random().toString(36).slice(2)}`,
  repo: { forge: 'work', path: 'shapes/circle' },
  kind,
  createdAt: hoursAgo(1),
  ...(metrics && { metrics }),
  ...patch,
})

const severities = (patch: Record<string, number> = {}) => ({
  critical: 0,
  high: 0,
  medium: 0,
  low: 0,
  unknown: 0,
  ...patch,
})

const audit = (patch: Record<string, number> = {}, extra: object = {}) =>
  head('audit', {
    findings: 0,
    severities: severities(patch),
    ignored: 0,
    expired: 0,
    ...extra,
  })

const job = (status: Job['status'], patch: Partial<Job> = {}): Job => ({
  id: `job-${Math.random().toString(36).slice(2)}`,
  analyzer: 'widgets',
  repo: { forge: 'work', path: 'shapes/circle' },
  options: {},
  trigger: 'schedule',
  status,
  attempts: 1,
  maxAttempts: 1,
  runAfter: hoursAgo(2),
  createdAt: hoursAgo(2),
  finishedAt: hoursAgo(1),
  attemptsHistory: [],
  ...patch,
})

const card = (patch: Partial<ReleaseCard>): ReleaseCard => ({
  repo: { forge: 'work', path: 'shapes/circle' },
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

const setting = (key: string, scope: SettingEntry['scope'], value: unknown): SettingEntry => ({
  id: `${key}-${JSON.stringify(scope)}`,
  key,
  scope,
  value,
  secret: false,
  updatedAt: hoursAgo(10),
})

const sources = (patch: Partial<HealthSources> = {}): HealthSources => ({
  now: NOW,
  settings: [],
  heads: [],
  jobs: [],
  releases: [],
  ...patch,
})

const all = () => true

const classify = (patch: Partial<HealthSources>, repo = circle, access: HealthAccess = all) =>
  repoHealth(indexSources(sources(patch)), repo, access)

const cellOf = (key: string, patch: Partial<HealthSources>) => {
  const cells = classify(patch).cells as Record<string, unknown>
  return cells[key]
}

const licenses = (verdicts: Record<string, number>, extra: object = {}) =>
  cellOf('licenses', {
    heads: [
      head('licenses', {
        packages: 10,
        verdicts: {
          allowed: 0,
          unknown: 0,
          unlisted: 0,
          denied: 0,
          ignored: 0,
          internal: 0,
          ...verdicts,
        },
        violations: 0,
        missingProjectLicense: false,
        ...extra,
      }),
    ],
  })

describe('repoHealth cells', () => {
  test('security counts the worst severity of the audit metrics', () => {
    expect(
      cellOf('security', { heads: [audit({ critical: 1, high: 2 }, { ignored: 1 })] }),
    ).toEqual({ value: '1 critical', sub: '2 high · 1 allowlisted', tone: 'bad' })
    expect(cellOf('security', { heads: [audit({ high: 2 })] })).toMatchObject({
      value: '2 high',
      tone: 'bad',
    })
    expect(cellOf('security', { heads: [audit({ low: 1 }, { expired: 2 })] })).toEqual({
      value: 'Allowlist expired',
      sub: '2 entries',
      tone: 'warn',
    })
    expect(cellOf('security', { heads: [audit({ medium: 1, low: 2 })] })).toEqual({
      value: '1 medium',
      sub: '2 lower',
      tone: 'warn',
    })
    expect(cellOf('security', { heads: [audit()] })).toEqual({
      value: 'None',
      sub: '0 findings',
      tone: 'ok',
    })
    expect(cellOf('security', {})).toEqual({ value: '—', sub: 'no record', tone: 'none' })
  })

  test('a cell whose analyzer is turned off is a neutral Off with the reason', () => {
    const heads = [audit()]
    const settings = [
      setting('repo.analyzers', { teams: ['shapes'] }, { off: ['audit'], reason: 'Values only' }),
    ]
    expect(cellOf('security', { heads, settings })).toEqual({
      value: 'Off',
      sub: 'Values only',
      tone: 'none',
    })
    expect(classify({ heads, settings }).health).not.toBe('failing')
    expect(
      cellOf('licenses', {
        settings: [setting('repo.analyzers', { teams: ['shapes'] }, { off: ['licenses'] })],
      }),
    ).toEqual({ value: 'Off', sub: 'turned off for this repository', tone: 'none' })
  })

  test('jobs count analyzers whose latest run of the last day failed', () => {
    expect(
      cellOf('jobs', {
        jobs: [
          job('failed', { analyzer: 'graph' }),
          job('succeeded'),
          job('failed'),
          job('failed', { analyzer: 'old', finishedAt: hoursAgo(30) }),
          job('failed', { group: 'shapes', repo: { forge: 'work', path: 'shapes' } }),
        ],
      }),
    ).toEqual({ value: '1 failed', sub: 'last 24 hours', tone: 'bad' })
    expect(cellOf('jobs', { jobs: [job('blocked')] })).toEqual({
      value: '1 blocked',
      sub: 'AI budget',
      tone: 'warn',
    })
    expect(cellOf('jobs', { jobs: [job('running'), job('succeeded')] })).toMatchObject({
      value: 'Running',
      tone: 'info',
    })
    expect(cellOf('jobs', { jobs: [job('succeeded')] })).toEqual({
      value: 'OK',
      sub: '',
      tone: 'ok',
    })
    expect(cellOf('jobs', {})).toEqual({ value: 'No jobs', sub: '', tone: 'none' })
  })

  test('licenses read their kinds metrics', () => {
    expect(licenses({ allowed: 10 })).toEqual({ value: 'OK', sub: '10 packages', tone: 'ok' })
    expect(licenses({ unknown: 1 })).toEqual({ value: '1 to review', sub: '', tone: 'warn' })
    expect(licenses({ denied: 2 }, { violations: 2 })).toMatchObject({
      value: '2 denied',
      tone: 'bad',
    })
  })

  test('release follows the stored card', () => {
    const release = (patch: Partial<ReleaseCard>) => cellOf('release', { releases: [card(patch)] })
    expect(release({ stage: 'proposed' })).toEqual({
      value: 'Candidate',
      sub: 'open',
      tone: 'info',
    })
    expect(release({ stage: 'proposed', next: 'v2.8.0' })).toMatchObject({ sub: 'v2.8.0' })
    expect(release({ stage: 'awaiting-version', next: '2.8.0' })).toEqual({
      value: 'Waiting',
      sub: 'version 2.8.0',
      tone: 'warn',
    })
    expect(release({ stage: 'candidate', unreleased: 14 })).toEqual({
      value: 'Unreleased',
      sub: '14 unreleased commits',
      tone: 'info',
    })
    expect(
      release({
        stage: 'candidate',
        unreleased: 4,
        next: 'v5.3.0',
        latest: { tag: 'v5.2.0', version: '5.2.0', sha: 'abc' },
      }),
    ).toEqual({ value: 'Unreleased', sub: 'v5.2.0 → v5.3.0', tone: 'info' })
    expect(release({ unreleased: 14 })).toEqual({
      value: 'Waiting',
      sub: '14 commits unreleased',
      tone: 'warn',
    })
    expect(
      release({
        deploy: {
          tag: 'v1.2.0',
          environments: [{ name: 'prod', status: 'failed', attempts: [] }],
        },
      }),
    ).toEqual({ value: 'Deploy failed', sub: 'v1.2.0 · prod', tone: 'bad' })
    expect(release({ latest: { tag: 'v0.9.3', version: '0.9.3', sha: 'abc' } })).toEqual({
      value: 'Released',
      sub: 'v0.9.3',
      tone: 'ok',
    })
    expect(
      release({ latest: { tag: 'v0.9.3', version: '0.9.3', sha: 'abc', date: hoursAgo(8 * 24) } }),
    ).toMatchObject({ sub: 'v0.9.3 · 1w' })
    expect(cellOf('release', {})).toEqual({ value: 'Off', sub: 'not set up', tone: 'none' })
  })
})

describe('repoHealth', () => {
  test('leaves out cells, freshness and the last analysis the access denies', () => {
    const patch = {
      heads: [
        audit({ high: 1 }),
        head('licenses', {
          packages: 5,
          verdicts: { allowed: 5, denied: 0, unknown: 0, unlisted: 0 },
          violations: 0,
        }),
      ],
      releases: [card({ stage: 'proposed' })],
    }
    const audits = classify(patch, circle, (action) => action === 'audits:read')
    expect(Object.keys(audits.cells)).toEqual(['security'])
    expect(audits.health).toBe('failing')
    expect(audits.freshness).toBeUndefined()
    expect(audits.lastAnalysedAt).toBeUndefined()

    const analyses = classify(patch, circle, (action) => action === 'analyses:read')
    expect(Object.keys(analyses.cells)).toEqual(['jobs', 'licenses'])
    expect(analyses.health).toBe('healthy')
    expect(analyses.freshness).toEqual({ current: 2, total: 2 })
    expect(analyses.lastAnalysedAt).toBe(hoursAgo(1))

    expect(classify(patch, circle, () => false)).toEqual({ health: 'not-analysed', cells: {} })
  })

  test('a repository without records is not analysed; old records are not current', () => {
    expect(classify({}, square).health).toBe('not-analysed')
    const old = classify({ heads: [head('stack', undefined, { createdAt: hoursAgo(15 * 24) })] })
    expect(old.freshness).toEqual({ current: 0, total: 1 })
  })

  test('records of analyzers turned off are left out of freshness', () => {
    const heads = [
      head('audit', undefined, { createdAt: hoursAgo(30 * 24) }),
      head('stack', undefined),
    ]
    const settings = [setting('repo.analyzers', { teams: ['shapes'] }, { off: ['audit'] })]
    expect(classify({ heads, settings }).freshness).toEqual({ current: 1, total: 1 })
    expect(classify({ heads }).freshness).toEqual({ current: 1, total: 2 })
  })

  test('healthOf takes the worst tone', () => {
    const ok = { value: 'OK', sub: '', tone: 'ok' as const }
    expect(healthOf({ jobs: ok, licenses: { ...ok, tone: 'warn' } })).toBe('warnings')
    expect(healthOf({ jobs: ok, licenses: { ...ok, tone: 'info' } })).toBe('healthy')
    expect(healthOf({ jobs: { ...ok, tone: 'none' } })).toBe('not-analysed')
  })
})

describe('readHealthSources', () => {
  let store: Store
  beforeEach(() => {
    store = memoryStore()
  })

  test('reads settings once and computes metrics of records stored without them', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'audit',
      createdAt: hoursAgo(1),
      data: {
        scanner: 'osv-scanner',
        findings: [
          {
            id: 'GHSA-1',
            aliases: [],
            summary: 'widget overflow',
            severity: 'high',
            url: 'https://osv.dev/GHSA-1',
            package: { name: 'some-lib', version: '1.0.0', ecosystem: 'npm' },
            source: 'pnpm-lock.yaml',
            fixedVersions: [],
          },
        ],
        ignored: [],
        expired: [],
      },
    })
    let lists = 0
    const counted: Store = {
      ...store,
      settings: {
        ...store.settings,
        list: async (key) => {
          lists += 1
          return store.settings.list(key)
        },
      },
    }
    const read = await readHealthSources(
      { store: counted, analyses: [auditAnalysis], now: () => NOW },
      { jobRepos: [] },
    )
    const indexed = indexSources(read)
    expect(repoHealth(indexed, circle, all).cells.security).toMatchObject({ value: '1 high' })
    expect(repoHealth(indexed, square, all).cells.security).toMatchObject({ tone: 'none' })
    expect(lists).toBe(1)
  })

  test('a newer run on another branch does not become the repository health', async () => {
    const audited = (critical: number, createdAt: string, ref?: string) =>
      store.analyses.add({
        repo: { forge: 'work', path: 'shapes/circle' },
        kind: 'audit',
        createdAt,
        ...(ref ? { ref } : {}),
        data: {},
        metrics: {
          findings: critical,
          severities: severities({ critical }),
          ignored: 0,
          expired: 0,
        },
      })
    await audited(0, hoursAgo(5))
    await audited(3, hoursAgo(1), 'feature/wip')
    const read = await readHealthSources(
      { store, analyses: [auditAnalysis], now: () => NOW },
      { jobRepos: [] },
    )
    const health = repoHealth(indexSources(read), circle, all)
    expect(health.cells.security).toMatchObject({ value: 'None', tone: 'ok' })
    expect(health.health).toBe('healthy')
  })
})
