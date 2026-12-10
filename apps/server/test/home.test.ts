import { beforeEach, describe, expect, test } from 'bun:test'

import { analysisMetrics } from '@holtkeeper/analyzer'
import { auditAnalysis } from '@holtkeeper/analyzers'
import type { FindingGroup, HomeView, SecuritySummary } from '@holtkeeper/api'
import { emptySeverities } from '@holtkeeper/api'
import { noAuth } from '@holtkeeper/auth-none'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { Job, ReviewProposal, SettingEntry, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import {
  type HomeSources,
  allowlistItems,
  attentionItems,
  failureItems,
  vulnerabilitySummary,
} from '../src/home.ts'
import { writeRulesIndex } from '../src/review-rules.ts'
import { addSnooze } from '../src/snoozes.ts'

const NOW = '2026-10-30T12:00:00.000Z'
const now = new Date(NOW)
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString()

const job = (patch: Partial<Job> & { path: string }): Job => {
  const { path, ...rest } = patch
  return {
    id: `job-${Math.random().toString(36).slice(2)}`,
    analyzer: 'widgets',
    repo: { forge: 'work', path },
    options: {},
    trigger: 'schedule',
    status: 'failed',
    attempts: 1,
    maxAttempts: 1,
    runAfter: hoursAgo(2),
    createdAt: hoursAgo(2),
    finishedAt: hoursAgo(1),
    attemptsHistory: [],
    ...rest,
  }
}

const summary = (
  path: string,
  severities: Partial<SecuritySummary['severities']>,
  patch: Partial<SecuritySummary> = {},
): SecuritySummary => {
  const counts = { ...emptySeverities(), ...severities }
  return {
    analysisId: `audit-${path}`,
    createdAt: hoursAgo(3),
    severities: counts,
    active: Object.values(counts).reduce((a, b) => a + b, 0),
    ignored: 0,
    expiredAllowlist: 0,
    ...patch,
  }
}

const reviewRecord = (
  path: string,
  iid: number,
  createdAt: string,
  patch: { author?: string; comments?: number; resolved?: number } = {},
) => ({
  repo: { forge: 'work', path },
  kind: 'review',
  ref: `!${iid}`,
  createdAt,
  data: {},
  metrics: {
    mergeRequest: iid,
    title: `Widget change ${iid}`,
    url: `https://gitlab.test/${path}/-/merge_requests/${iid}`,
    author: patch.author ?? 'someone',
    verdict: 'looks-good',
    mode: 'full',
    comments: patch.comments ?? 0,
    severities: { critical: 0, major: patch.comments ?? 0, minor: 0, info: 0 },
    suggestions: 0,
    rejected: 0,
    resolved: patch.resolved ?? 0,
    approved: false,
  },
})

const sources = (patch: Partial<HomeSources> = {}): HomeSources => ({
  now,
  analyzerLabel: (kind) => (kind === 'widgets' ? 'Widgets' : kind),
  failedJobs: [],
  blockedJobs: [],
  allowlists: [],
  suggestions: [],
  setupMissing: [],
  ...patch,
})

const suggestion = (id: string, repo: string, updatedAt: string): ReviewProposal => ({
  id,
  repo,
  key: id,
  status: 'open',
  origin: 'dismissal',
  text: 'Do not flag widget sizes',
  count: 1,
  evidence: [],
  createdAt: updatedAt,
  updatedAt,
})

const allowlist = (id: string, value: unknown, scope: SettingEntry['scope'] = { all: true }) => ({
  id,
  key: 'audit.allowlist',
  scope,
  value,
  secret: false,
  updatedAt: hoursAgo(100),
})

const findingGroup = (advisory: string, urgent: boolean, statuses: string[]): FindingGroup => ({
  advisory,
  aliases: [],
  package: 'some-lib',
  ecosystem: 'npm',
  severity: 'critical',
  fixedIn: ['2.0.0'],
  repos: statuses.map((status, index) => ({
    repo: index ? 'work:colors/red' : 'work:shapes/circle',
    versions: ['1.0.0'],
    sources: ['package-lock.json'],
    status: status as 'open' | 'allowlisted',
  })),
  status: 'open',
  firstSeenAt: '2026-10-29T00:00:00.000Z',
  urgency: {
    urgent,
    category: 'code-execution',
    reason: 'Runs code from untrusted widgets.\nMore words.',
    by: 'ai',
    at: '2026-10-29T10:00:00.000Z',
  },
})

describe('Needs attention rules', () => {
  test('failures group by analyzer and signature across repositories, old ones drop out', () => {
    const items = failureItems(
      sources({
        failedJobs: [
          job({ path: 'shapes/circle', errorSignature: 'sig-a', error: 'boom at 1\nstack' }),
          job({ path: 'colors/red', errorSignature: 'sig-a', error: 'boom at 2' }),
          job({ path: 'shapes/square', errorSignature: 'sig-b', error: 'other' }),
          job({ path: 'shapes/square', errorSignature: 'sig-a', finishedAt: hoursAgo(30) }),
        ],
      }),
    )
    expect(items.map((item) => [item.title, item.severity, item.count])).toEqual([
      ['Widgets failed 2 times in 2 repositories', 'high', 2],
      ['Widgets failed 1 time', 'medium', 1],
    ])
    expect(items[0]?.detail).toBe('boom at 1')
    expect(items[0]?.repos).toEqual([{ repo: 'work:shapes/circle' }, { repo: 'work:colors/red' }])
    expect(items[0]?.href).toBe('/ops/runs?status=failed&analyzer=widgets&signature=sig-a')
    expect(items[1]?.href).toContain('repo=work%3Ashapes%2Fsquare')
    expect(items.map((item) => item.id)).toEqual([
      'job-failures:widgets:sig-a',
      'job-failures:widgets:sig-b',
    ])
    expect(items[0]?.action).toEqual({
      type: 'open',
      label: 'View runs',
      href: '/ops/runs?status=failed&analyzer=widgets&signature=sig-a',
    })
  })

  test('Retry is offered only when every repository of the item may be run again', () => {
    const circle = job({ path: 'shapes/circle', errorSignature: 'sig-a' })
    const red = job({ path: 'colors/red', errorSignature: 'sig-a', finishedAt: hoursAgo(1.5) })
    const failedJobs = [circle, red]
    const everywhere = failureItems(sources({ failedJobs, canRetry: () => true }))
    expect(everywhere[0]?.action).toEqual({
      type: 'retry',
      label: 'Retry',
      analyzer: 'widgets',
    })
    const shapesOnly = failureItems(
      sources({ failedJobs, canRetry: (repo) => repo.startsWith('work:shapes/') }),
    )
    expect(shapesOnly[0]?.action.type).toBe('open')
    const group = failureItems(
      sources({
        failedJobs: [job({ path: '*', errorSignature: 'sig-c' })],
        canRetry: () => true,
      }),
    )
    expect(group[0]?.action.type).toBe('open')
  })

  test('a fleet analysis failure belongs to its forge', () => {
    const items = failureItems(
      sources({
        failedJobs: [job({ path: '*', errorSignature: 'sig-d' })],
      }),
    )
    expect(items[0]?.repos).toEqual([{ repo: 'work:*' }])
  })

  test('failures without a signature group per analyzer and repository', () => {
    const items = failureItems(
      sources({
        failedJobs: [
          job({ path: 'shapes/circle', error: 'boom' }),
          job({ path: 'shapes/circle', error: 'bang' }),
          job({ path: 'colors/red', error: 'boom' }),
        ],
      }),
    )
    expect(items.map((item) => [item.id, item.count])).toEqual([
      ['job-failures:widgets:work:shapes/circle', 2],
      ['job-failures:widgets:work:colors/red', 1],
    ])
  })

  test('a repository list of missing review setups is one item opening the Repositories filter', () => {
    const items = attentionItems(
      sources({ setupMissing: ['work:shapes/circle', 'work:colors/red', 'work:shapes/circle'] }),
    )
    expect(items).toEqual([
      {
        id: 'review-setup',
        kind: 'review-setup',
        severity: 'medium',
        title: 'Automatic review is not set up in 2 repositories',
        detail: 'Invite the bot and set up the webhook',
        repos: [{ repo: 'work:colors/red' }, { repo: 'work:shapes/circle' }],
        count: 2,
        at: NOW,
        href: '/repos?setup=missing',
        action: { type: 'open', label: 'Set up', href: '/repos?setup=missing' },
      },
    ])
  })

  test('allowlist entries that expired or expire within 7 days open the allowlist', () => {
    const items = allowlistItems(
      sources({
        allowlists: [
          allowlist(
            's1',
            [
              { id: 'GHSA-old', reason: 'No fix yet\nupstream', expires: '2026-10-29' },
              { id: 'GHSA-soon', package: 'some-lib', reason: 'Dev only', expires: '2026-11-03' },
              { id: 'GHSA-later', reason: 'Later', expires: '2026-12-31' },
              { id: 'GHSA-never', reason: 'Forever' },
            ],
            { repos: ['work:shapes/circle', 'work:colors/*'] },
          ),
          allowlist('s2', 'not a list'),
        ],
      }),
    )
    expect(items.map((item) => [item.id, item.kind, item.severity, item.title])).toEqual([
      [
        'allowlist:s1:GHSA-old',
        'allowlist-expiring',
        'medium',
        'Allowlist entry for GHSA-old expired',
      ],
      [
        'allowlist:s1:GHSA-soon:some-lib',
        'allowlist-expiring',
        'low',
        'Allowlist entry for GHSA-soon expires on 2026-11-03',
      ],
    ])
    expect(items[0]).toMatchObject({
      detail: 'No fix yet',
      repos: [{ repo: 'work:shapes/circle' }],
      at: '2026-10-23T00:00:00.000Z',
      href: '/security?view=allowlist',
    })
    expect(items[1]?.action).toEqual({
      type: 'renew',
      label: 'Renew',
      href: '/security?view=allowlist',
    })
  })

  test('open REVIEW.md suggestions are one item per repository', () => {
    const items = attentionItems(
      sources({
        suggestions: [
          suggestion('p2', 'work:shapes/circle', hoursAgo(2)),
          suggestion('p1', 'work:shapes/circle', hoursAgo(5)),
        ],
      }),
    )
    const href = '/repos/work/shapes/circle?tab=rules&section=suggestions'
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'review-suggestions:work:shapes/circle',
      title: '2 REVIEW.md suggestions wait for review',
      at: hoursAgo(2),
      href,
      action: { type: 'review', label: 'Review', href },
    })
  })

  test('items sort by severity, then newest first', () => {
    const items = attentionItems(
      sources({
        failedJobs: [job({ path: 'shapes/circle', errorSignature: 'a', finishedAt: hoursAgo(2) })],
        blockedJobs: [
          job({ path: 'shapes/circle', status: 'blocked', error: 'weekly budget reached' }),
        ],
        setupMissing: ['work:colors/teal'],
        suggestions: [suggestion('k1', 'work:colors/blue', hoursAgo(4))],
      }),
    )
    expect(items.map((item) => item.kind)).toEqual([
      'budget-blocked',
      'review-setup',
      'job-failures',
      'review-suggestions',
    ])
    expect(items[0]?.href).toBe('/ops/runs?status=blocked')
    expect(items[3]).toMatchObject({
      repos: [{ repo: 'work:colors/blue' }],
      title: '1 REVIEW.md suggestion waits for review',
      href: '/repos/work/colors/blue?tab=rules&section=suggestions',
    })
  })
})

describe('vulnerabilitySummary', () => {
  test('critical and urgent advisories lead; the rest count by severity with the high change', () => {
    const groups = [
      findingGroup('GHSA-1', true, ['open', 'open']),
      { ...findingGroup('GHSA-2', false, ['open']), severity: 'high' as const },
      { ...findingGroup('GHSA-3', false, ['allowlisted']), severity: 'medium' as const },
      { ...findingGroup('GHSA-4', true, ['open']), severity: 'medium' as const, fixedIn: [] },
    ]
    const audits = [
      {
        repo: { forge: 'work', path: 'shapes/circle' },
        latest: summary('shapes/circle', { critical: 1, high: 2 }),
        previous: summary('shapes/circle', { high: 1 }),
      },
      { repo: { forge: 'work', path: 'colors/red' }, latest: summary('colors/red', {}) },
    ]
    const result = vulnerabilitySummary(groups, audits, 3)
    expect(result.critical).toEqual({
      findings: 3,
      repos: 2,
      top: [
        {
          advisory: 'GHSA-1',
          package: 'some-lib',
          severity: 'critical',
          repos: 2,
          fixAvailable: true,
          href: '/security?severity=critical&finding=GHSA-1%3Asome-lib',
        },
        expect.objectContaining({
          advisory: 'GHSA-4',
          repos: 1,
          fixAvailable: false,
          href: '/security?urgent=only&finding=GHSA-4%3Asome-lib',
        }),
      ],
    })
    expect(result.other).toEqual({
      severities: { high: 1, medium: 0, low: 0 },
      findings: 1,
      repos: 1,
      deltaHigh: 1,
    })
    expect(result.scanned).toBe(2)
    expect(result.notScanned).toBe(1)
    expect(vulnerabilitySummary([], [], 0).other).not.toHaveProperty('deltaHigh')
  })
})

describe('GET /api/home', () => {
  const config = parseConfig({
    forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => ({}) as never } },
    fleet: { work: { include: ['shapes/*', 'shapes/circle', 'colors/*'], exclude: [] } },
  })
  const auth = headerAuth({
    roles: {
      shapes: [
        {
          scope: { repos: ['work:shapes/*', 'work:shapes/circle'] },
          actions: ['analyses:read', 'audits:read'],
        },
      ],
      runners: [
        {
          scope: { repos: ['work:shapes/*', 'work:shapes/circle'] },
          actions: ['analyses:read', 'audits:read', 'analyses:run'],
        },
      ],
    },
  })
  const asShapes = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'shapes' }
  const asRunner = { 'x-forwarded-user': 'joe', 'x-forwarded-groups': 'runners' }
  let store: Store
  let clock: Date

  const app = (provider = auth) => {
    const vault = aesVault('v'.repeat(32))
    return createApp({
      config,
      auth: provider,
      store,
      vault,
      credentials: createCredentialService({ credentials: store.credentials, vault }),
      settings: builtinSettings,
      analyses: [auditAnalysis],
      analyzers: [
        { kind: 'widgets', scope: 'repo', options: z.object({}), analysis: { label: 'Widgets' } },
        { kind: 'audit', scope: 'repo', options: z.object({}), analysis: { label: 'Audit' } },
      ],
      now: () => clock,
    })
  }

  const failJob = async (path: string, error = 'widget exploded') => {
    const queued = await store.jobs.enqueue({
      analyzer: 'widgets',
      repo: { forge: 'work', path },
      trigger: 'schedule',
      maxAttempts: 1,
      createdAt: hoursAgo(2),
    })
    await store.jobs.claim('w1', hoursAgo(2))
    return store.jobs.fail(queued.id, { at: hoursAgo(1), error })
  }

  const read = async (headers: Record<string, string>, server = app()) => {
    const response = await server.request('/api/home', { headers })
    expect(response.status).toBe(200)
    return (await response.json()) as HomeView
  }

  const usage = (taskKind: string, costUsd: number, at = hoursAgo(1)) =>
    store.aiUsage.append({
      at,
      repo: { forge: 'work', path: 'shapes/circle' },
      taskKind,
      actor: 'system',
      provider: 'anthropic',
      model: 'model-main',
      inputTokens: 10,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd,
      costSource: 'computed',
      durationMs: 10,
      turns: 1,
      outcome: 'ok',
    })

  beforeEach(() => {
    store = memoryStore()
    clock = now
  })

  test('shows only what the caller may read and no spend without ai:read', async () => {
    await failJob('shapes/circle')
    await failJob('colors/red')
    const home = await read(asShapes)
    expect(home.actions.map((item) => [item.kind, item.repos.map((r) => r.repo)])).toEqual([
      ['job-failures', ['work:shapes/circle']],
    ])
    expect(home.spend).toBeUndefined()
    expect(home.vulnerabilities).toMatchObject({ scanned: 0, notScanned: 1 })
    expect(home.reviews).toEqual({ running: 0, queued: 0, last7d: 0, findings7d: 0 })
  })

  test('the activity filter narrows to repositories the caller was active in', async () => {
    await failJob('shapes/circle')
    const all = await read({}, app(noAuth()))
    expect(all.actions.map((item) => item.kind)).toEqual(['job-failures'])
    const response = await app(noAuth()).request('/api/home?filter=activity-3m')
    expect(response.status).toBe(200)
    expect(((await response.json()) as HomeView).actions).toEqual([])
    expect((await app(noAuth()).request('/api/home?filter=yesterday')).status).toBe(400)
  })

  test('review jobs count running and queued ones the caller may read', async () => {
    await store.jobs.enqueue({
      analyzer: 'review',
      repo: { forge: 'work', path: 'shapes/circle' },
      options: { mergeRequest: 3 },
      trigger: 'webhook',
      createdAt: hoursAgo(1),
    })
    await store.jobs.enqueue({
      analyzer: 'review',
      repo: { forge: 'work', path: 'colors/red' },
      options: { mergeRequest: 4 },
      trigger: 'webhook',
      createdAt: hoursAgo(1),
    })
    expect((await read(asShapes)).reviews).toMatchObject({ running: 0, queued: 1 })
  })

  test('Retry needs analyses:run on the repository', async () => {
    await failJob('shapes/circle')
    const [narrow] = (await read(asShapes)).actions
    expect(narrow?.action.type).toBe('open')
    const [runner] = (await read(asRunner)).actions
    expect(runner?.action).toMatchObject({ type: 'retry', label: 'Retry', analyzer: 'widgets' })
  })

  test('allowlist entries need settings:read and settings:write on their scope', async () => {
    await store.settings.put(
      allowlist('s1', [{ id: 'GHSA-1', reason: 'No fix yet', expires: '2026-11-02' }], {
        all: true,
      }),
    )
    expect((await read(asShapes)).actions).toEqual([])
    const home = await read({}, app(noAuth()))
    expect(home.actions.find((item) => item.kind === 'allowlist-expiring')?.href).toBe(
      '/security?view=allowlist',
    )
  })

  test('an audit with a critical finding fills the critical summary', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'audit',
      createdAt: hoursAgo(2),
      data: {
        scanner: 'osv-scanner',
        findings: [
          {
            id: 'GHSA-1',
            aliases: [],
            summary: 'widget overflow',
            severity: 'critical',
            url: 'https://osv.dev/GHSA-1',
            package: { name: 'some-lib', version: '1.0.0', ecosystem: 'npm' },
            source: 'pnpm-lock.yaml',
            fixedVersions: ['1.0.1'],
          },
        ],
        ignored: [],
        expired: [],
      },
    })
    const home = await read(asShapes)
    expect(home.vulnerabilities?.critical).toMatchObject({
      findings: 1,
      repos: 1,
      top: [{ advisory: 'GHSA-1', package: 'some-lib', fixAvailable: true }],
    })
    expect(home.vulnerabilities).toMatchObject({ scanned: 1, notScanned: 0 })
  })

  test('an audit turned off leaves its vulnerabilities out', async () => {
    const finding = {
      id: 'GHSA-1',
      aliases: [],
      summary: 'widget overflow',
      severity: 'critical' as const,
      url: 'https://osv.dev/GHSA-1',
      package: { name: 'some-lib', version: '1.0.0', ecosystem: 'npm' },
      source: 'pnpm-lock.yaml',
      fixedVersions: ['1.0.1'],
    }
    const report = {
      scanner: 'osv-scanner',
      findings: [finding],
      ignored: [],
      expired: [],
    }
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'audit',
      createdAt: '2026-09-01T00:00:00.000Z',
      data: { ...report, findings: [] },
    })
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'audit',
      createdAt: '2026-10-01T00:00:00.000Z',
      data: report,
    })
    const before = (await read(asShapes)).vulnerabilities
    expect(before?.critical.findings).toBe(1)
    expect(before?.scanned).toBe(1)
    await store.settings.put({
      id: 'off',
      key: 'repo.analyzers',
      scope: { repos: ['shapes/circle'] },
      value: { off: ['audit'], reason: 'Values only' },
      secret: false,
      updatedAt: hoursAgo(1),
    })
    clock = new Date(now.getTime() + 60_000)
    expect((await read(asShapes)).vulnerabilities?.scanned).toBe(0)
  })

  test('spend measures this week against the default budget, by feature', async () => {
    await usage('review', 3)
    await usage('ask', 1)
    await usage('review', 2)
    const home = await read({}, app(noAuth()))
    expect(home.spend).toMatchObject({
      budgetId: 'default',
      spentUsd: 6,
      weeklyUsd: 150,
      reserveUsd: 25,
      action: 'block',
      byFeature: [
        { feature: 'review', costUsd: 5, runs: 2 },
        { feature: 'ask', costUsd: 1, runs: 1 },
      ],
    })
    expect(home.spend?.forecastUsd).toBeGreaterThan(6)
    expect(home.spend?.automaticStopsAt).toBeUndefined()
  })

  test('spend forecasts the rest of the week from past weeks and when automatic work stops', async () => {
    await usage('review', 6)
    await usage('review', 200, hoursAgo(165))
    const home = await read({}, app(noAuth()))
    expect(home.spend).toMatchObject({ spentUsd: 6, forecastUsd: 206 })
    const stopsAt = Date.parse(home.spend?.automaticStopsAt ?? '')
    expect(stopsAt).toBeGreaterThan(now.getTime())
    expect(stopsAt).toBeLessThan(Date.parse(home.spend!.week.to))
  })

  test('attention items the caller snoozed are marked, at once and until the snooze runs out', async () => {
    const server = app()
    await failJob('shapes/circle')
    await failJob('shapes/square', 'widget melted')
    const [item, other] = (await read(asShapes, server)).actions
    expect(item?.snoozed).toBeUndefined()
    const until = new Date(now.getTime() + 3_600_000).toISOString()
    await addSnooze(store.kv!, 'header:jane', { id: item!.id, until }, now)
    await addSnooze(store.kv!, 'someone-else', { id: other!.id, until }, now)
    expect((await read(asShapes, server)).actions.map((each) => each.snoozed)).toEqual([
      true,
      undefined,
    ])
    clock = new Date(now.getTime() + 2 * 3_600_000)
    expect((await read(asShapes, server)).actions.map((each) => each.snoozed)).toEqual([
      undefined,
      undefined,
    ])
  })

  test('tiles, activity and repositories only from what the caller may read', async () => {
    await store.analyses.add(reviewRecord('shapes/circle', 1, hoursAgo(2), { comments: 2 }))
    await store.analyses.add(reviewRecord('shapes/circle', 2, hoursAgo(30), { resolved: 1 }))
    await store.analyses.add(reviewRecord('colors/red', 3, hoursAgo(2), { comments: 5 }))
    await usage('review', 4)
    const home = await read(asShapes)
    expect(home.kpis.reviews).toMatchObject({ value: 2, previous: 0 })
    expect(home.kpis.reviews?.series).toHaveLength(7)
    expect(home.kpis.resolved?.value).toBe(0.5)
    expect(home.kpis.critical).toMatchObject({ value: 0, previous: 0 })
    expect(home.kpis.spend).toBeUndefined()
    expect(home.activity?.days).toHaveLength(14)
    expect(home.activity?.days.reduce((sum, day) => sum + day.findings, 0)).toBe(2)
    expect(home.mergeRequests).toBeUndefined()
    expect(home.repos).toEqual({
      rows: [
        {
          repo: 'work:shapes/circle',
          review: { mode: 'automatic' },
          weeks: [0, 0, 0, 2],
          findings: 2,
        },
      ],
      total: 1,
    })
    const stranger = await read({ 'x-forwarded-user': 'sam', 'x-forwarded-groups': 'nobody' })
    expect(stranger.kpis).toEqual({})
    expect(stranger.activity).toBeUndefined()
    expect(stranger.repos).toBeUndefined()
    const root = await read({}, app(noAuth()))
    expect(root.kpis.spend).toMatchObject({ value: 4, previous: 0 })
    expect(root.kpis.reviews?.value).toBe(3)
  })

  test('the critical tile follows the audits of the last week', async () => {
    const finding = {
      id: 'GHSA-1',
      aliases: [],
      summary: 'widget overflow',
      severity: 'critical' as const,
      url: 'https://osv.dev/GHSA-1',
      package: { name: 'some-lib', version: '1.0.0', ecosystem: 'npm' },
      source: 'pnpm-lock.yaml',
      fixedVersions: ['1.0.1'],
    }
    const audit = (createdAt: string, findings: (typeof finding)[]) => {
      const data = { scanner: 'osv-scanner', findings, ignored: [], expired: [] }
      return store.analyses.add({
        repo: { forge: 'work', path: 'shapes/circle' },
        kind: 'audit',
        createdAt,
        data,
        metrics: analysisMetrics(auditAnalysis, data)!,
      })
    }
    await audit(hoursAgo(24 * 10), [finding])
    await audit(hoursAgo(24 * 3), [])
    await audit(hoursAgo(2), [finding])
    const critical = (await read(asShapes)).kpis.critical
    expect(critical?.value).toBe(1)
    expect(critical?.previous).toBe(1)
    expect(critical?.series.map((point) => point.value)).toEqual([1, 1, 1, 0, 0, 0, 1])
  })

  test('your merge requests need a linked GitLab identity', async () => {
    await store.analyses.add(
      reviewRecord('shapes/circle', 4, hoursAgo(3), { author: 'Jane', comments: 1 }),
    )
    await store.analyses.add(reviewRecord('shapes/circle', 5, hoursAgo(3), { author: 'joe' }))
    const linked = { ...noAuth(), signIn: { provider: 'gitlab', url: 'https://gitlab.test' } }
    expect((await read({}, app(linked))).mergeRequests).toBeUndefined()
    await store.users.putIdentity({
      provider: 'gitlab',
      subject: '7',
      userId: 'root',
      username: 'jane',
    })
    clock = new Date(now.getTime() + 31_000)
    expect((await read({}, app(linked))).mergeRequests).toEqual({
      items: [
        {
          repo: 'work:shapes/circle',
          iid: 4,
          title: 'Widget change 4',
          url: 'https://gitlab.test/shapes/circle/-/merge_requests/4',
          status: 'findings',
          findings: 1,
          at: hoursAgo(3),
        },
      ],
      total: 1,
      reviewedSinceYesterday: 1,
    })
  })

  test('the MCP banner shows until the caller holds a token or hides it', async () => {
    const server = app(noAuth())
    expect((await read({}, server)).mcpBanner).toBe(true)
    const saved = await server.request('/api/me/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mcpBannerHidden: true }),
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ mcpBannerHidden: true })
    expect((await read({}, server)).mcpBanner).toBeUndefined()
  })

  test('repositories without review rules show up for those who may configure them', async () => {
    await writeRulesIndex(
      store.kv!,
      { forge: 'work', path: 'shapes/circle' },
      {
        checkedAt: hoursAgo(1),
        reviewMd: false,
        rules: 0,
        nested: [],
        context: [],
        docs: [],
        docsTotal: 0,
      },
    )
    const item = (await read({}, app(noAuth()))).actions.find(
      (each) => each.kind === 'rules-missing',
    )
    expect(item).toMatchObject({
      title: 'No review rules yet',
      href: '/repos/work/shapes/circle?tab=rules',
      repos: [{ repo: 'work:shapes/circle' }],
    })
    expect((await read(asShapes)).actions.map((each) => each.kind)).not.toContain('rules-missing')
    await store.reviewRules.putFile({
      repo: 'work:shapes/circle',
      text: '- Name widgets after their shape.',
      useVirtual: false,
      at: hoursAgo(1),
      by: 'u1',
    })
    expect((await read({}, app(noAuth()))).actions.map((each) => each.kind)).not.toContain(
      'rules-missing',
    )
  })

  test('answers stay cached per principal for half a minute', async () => {
    const server = app()
    expect((await read(asShapes, server)).actions).toEqual([])
    await failJob('shapes/circle')
    expect((await read(asShapes, server)).actions).toEqual([])
    clock = new Date(now.getTime() + 31_000)
    expect((await read(asShapes, server)).actions).toHaveLength(1)
  })
})
