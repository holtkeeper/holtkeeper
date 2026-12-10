import { beforeEach, describe, expect, test } from 'bun:test'

import { auditAnalysis } from '@holtkeeper/analyzers'
import type { RepoReviewSetup } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import type { AnalysisHead, SettingEntry, Store } from '@holtkeeper/store'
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

const circle: RepoRef = { forge: 'work', path: 'shapes/circle' }
const square: RepoRef = { forge: 'work', path: 'shapes/square' }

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

const setup = (patch: Partial<RepoReviewSetup>): RepoReviewSetup => ({
  state: 'ready',
  automatic: true,
  bot: 'member',
  webhook: 'ok',
  missing: [],
  ...patch,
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
      setting(
        'repo.analyzers',
        { repos: ['work:shapes/*'] },
        { off: ['audit'], reason: 'Values only' },
      ),
    ]
    expect(cellOf('security', { heads, settings })).toEqual({
      value: 'Off',
      sub: 'Values only',
      tone: 'none',
    })
    expect(classify({ heads, settings }).health).not.toBe('failing')
    expect(
      cellOf('licenses', {
        settings: [setting('repo.analyzers', { repos: ['work:shapes/*'] }, { off: ['licenses'] })],
      }),
    ).toEqual({ value: 'Off', sub: 'turned off for this repository', tone: 'none' })
  })

  test('licenses read their kinds metrics', () => {
    expect(licenses({ allowed: 10 })).toEqual({ value: 'OK', sub: '10 packages', tone: 'ok' })
    expect(licenses({ unknown: 1 })).toEqual({ value: '1 to review', sub: '', tone: 'warn' })
    expect(licenses({ denied: 2 }, { violations: 2 })).toMatchObject({
      value: '2 denied',
      tone: 'bad',
    })
  })

  test('review follows the setup, naming what is missing', () => {
    const review = (patch: Partial<RepoReviewSetup>) =>
      repoHealth(indexSources(sources()), circle, all, setup(patch)).cells.review
    expect(review({})).toEqual({ value: 'Reviewing', sub: 'automatic', tone: 'ok' })
    expect(review({ state: 'off', automatic: false, offer: false })).toMatchObject({
      value: 'Review off',
      sub: 'only when asked',
      tone: 'none',
    })
    expect(review({ state: 'incomplete', missing: ['bot', 'webhook'] })).toEqual({
      value: 'Not set up',
      sub: 'bot not a member · no webhook',
      tone: 'warn',
    })
    expect(repoHealth(indexSources(sources()), circle, all).cells.review).toEqual({
      value: '—',
      sub: 'not checked',
      tone: 'none',
    })
    const incomplete = repoHealth(
      indexSources(sources({ heads: [audit()] })),
      circle,
      all,
      setup({ state: 'incomplete', missing: ['webhook'] }),
    )
    expect(incomplete.health).toBe('warnings')
    expect(repoHealth(indexSources(sources()), circle, all, setup({})).health).toBe('not-analysed')
  })
})

describe('repoHealth', () => {
  test('leaves out cells and the last analysis the access denies', () => {
    const patch = {
      heads: [
        audit({ high: 1 }),
        head('licenses', {
          packages: 5,
          verdicts: { allowed: 5, denied: 0, unknown: 0, unlisted: 0 },
          violations: 0,
        }),
      ],
    }
    const audits = classify(patch, circle, (action) => action === 'audits:read')
    expect(Object.keys(audits.cells)).toEqual(['security', 'review'])
    expect(audits.health).toBe('failing')
    expect(audits.lastAnalysedAt).toBeUndefined()

    const analyses = classify(patch, circle, (action) => action === 'analyses:read')
    expect(Object.keys(analyses.cells)).toEqual(['licenses', 'review'])
    expect(analyses.health).toBe('healthy')
    expect(analyses.lastAnalysedAt).toBe(hoursAgo(1))

    expect(classify(patch, circle, () => false)).toEqual({
      health: 'not-analysed',
      cells: { review: { value: '—', sub: 'not checked', tone: 'none' } },
    })
  })

  test('a repository without records is not analysed', () => {
    expect(classify({}, square).health).toBe('not-analysed')
  })

  test('healthOf takes the worst tone', () => {
    const ok = { value: 'OK', sub: '', tone: 'ok' as const }
    expect(healthOf({ security: ok, licenses: { ...ok, tone: 'warn' } })).toBe('warnings')
    expect(healthOf({ security: ok, licenses: { ...ok, tone: 'info' } })).toBe('healthy')
    expect(healthOf({ security: { ...ok, tone: 'none' } })).toBe('not-analysed')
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
      {},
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
    const read = await readHealthSources({ store, analyses: [auditAnalysis], now: () => NOW }, {})
    const health = repoHealth(indexSources(read), circle, all)
    expect(health.cells.security).toMatchObject({ value: 'None', tone: 'ok' })
    expect(health.health).toBe('healthy')
  })
})
