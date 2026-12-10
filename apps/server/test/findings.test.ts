import { beforeEach, expect, test } from 'bun:test'

import { recordMetrics } from '@holtkeeper/analyzer'
import type { FindingsResponse } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { AnalysisStore, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import type { AuditReport, Finding } from '@holtkeeper/vuln'

import { builtinAnalyses } from '../src/analyses.ts'
import { createApp } from '../src/app.ts'
import { readFindings } from '../src/findings.ts'
import { saveAlertsState } from '../src/security-alert-state.ts'

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({}) as never } },
  teams: {
    web: { owns: ['work:acme/web-*'] },
    pay: { owns: ['work:acme/pay-*'] },
  },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    webAuditor: [{ scope: { teams: ['web'] }, actions: ['audits:read'] }],
    reader: [{ scope: { all: true }, actions: ['analyses:read', 'repos:read'] }],
  },
})
const as = (role: string) => ({ 'x-forwarded-user': role, 'x-forwarded-groups': role })

const kinds = new Map(builtinAnalyses.map((kind) => [kind.kind, kind]))
const audit = kinds.get('audit')

const finding = (id: string, pkg: string, version: string, extra: Partial<Finding> = {}) => ({
  id,
  aliases: [`CVE-2026-${id.slice(-1)}000`],
  summary: `Widget overflow in ${pkg}`,
  severity: 'high' as const,
  url: `https://osv.test/${id}`,
  package: { name: pkg, version, ecosystem: 'npm' },
  source: 'package-lock.json',
  fixedVersions: ['9.9.9'],
  ...extra,
})

const report = (findings: Finding[], ignored: AuditReport['ignored'] = []): AuditReport => ({
  scanner: 'osv-scanner',
  findings,
  ignored,
  expired: [],
})

let store: Store
let app: ReturnType<typeof createApp>

const ingest = async (path: string, createdAt: string, data: AuditReport) => {
  const repo = { forge: 'work', path }
  const metrics = await recordMetrics(store.analyses, audit, { repo, createdAt, data })
  await store.analyses.add({
    repo,
    kind: 'audit',
    createdAt,
    data,
    ...(metrics ? { metrics } : {}),
  })
}

const findings = async (role: string, query = '') => {
  const response = await app.request(`/api/audits/findings${query}`, { headers: as(role) })
  expect(response.status).toBe(200)
  return (await response.json()) as FindingsResponse
}

beforeEach(async () => {
  store = memoryStore()
  const vault = aesVault('v'.repeat(32))
  app = createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: builtinAnalyses,
    now: () => new Date('2026-11-10T12:00:00.000Z'),
  })
  await ingest(
    'acme/web-shop',
    '2026-11-01T00:00:00.000Z',
    report([finding('GHSA-1', 'some-lib', '1.0.0')]),
  )
  await ingest(
    'acme/web-shop',
    '2026-11-05T00:00:00.000Z',
    report([
      finding('GHSA-1', 'some-lib', '1.0.1'),
      finding('GHSA-2', 'other-lib', '2.0.0', { severity: 'critical' }),
    ]),
  )
  await ingest(
    'acme/web-admin',
    '2026-11-06T00:00:00.000Z',
    report([finding('GHSA-1', 'some-lib', '1.0.0', { source: 'apps/a/package-lock.json' })]),
  )
  await ingest(
    'acme/pay-core',
    '2026-11-06T00:00:00.000Z',
    report([finding('GHSA-3', 'foo-util', '3.0.0', { severity: 'low' })]),
  )
})

test('groups findings by advisory and package across the newest audits', async () => {
  const body = await findings('admin')
  expect(body.groups.map((group) => `${group.advisory} ${group.package}`)).toEqual([
    'GHSA-2 other-lib',
    'GHSA-1 some-lib',
    'GHSA-3 foo-util',
  ])
  expect(body.severities).toEqual({ critical: 1, high: 1, medium: 0, low: 1, unknown: 0 })
  const some = body.groups[1]
  expect(some).toMatchObject({
    aliases: ['CVE-2026-1000'],
    summary: 'Widget overflow in some-lib',
    ecosystem: 'npm',
    severity: 'high',
    fixedIn: ['9.9.9'],
    status: 'open',
  })
  expect(some?.repos).toEqual([
    {
      repo: 'work:acme/web-admin',
      teams: ['web'],
      versions: ['1.0.0'],
      sources: ['apps/a/package-lock.json'],
      status: 'open',
    },
    {
      repo: 'work:acme/web-shop',
      teams: ['web'],
      versions: ['1.0.1'],
      sources: ['package-lock.json'],
      status: 'open',
    },
  ])
})

const verdict = (urgent: boolean, reason: string) => ({
  urgent,
  category: urgent ? ('code-execution' as const) : ('other' as const),
  reason,
  by: 'ai' as const,
  at: '2026-11-07T00:00:00.000Z',
})

test('urgency verdicts ride on the groups, malware is urgent by rule, urgent groups come first', async () => {
  const alert = { firstSeenAt: '2026-11-07T00:00:00.000Z', lastSeenAt: '2026-11-07T00:00:00.000Z' }
  await saveAlertsState(store.kv, {
    alerts: {
      'GHSA-1|npm|some-lib': {
        ...alert,
        advisory: 'GHSA-1',
        ecosystem: 'npm',
        package: 'some-lib',
        verdict: verdict(true, 'Runs code from untrusted widgets.'),
        triageAttempts: 0,
        status: 'posted',
        postAttempts: 0,
        posts: [{ channel: 'C0123ABCD', ts: '1.2', url: 'https://widgets.slack.com/p1' }],
        repos: [],
      },
      'GHSA-2|npm|other-lib': {
        ...alert,
        advisory: 'GHSA-2',
        ecosystem: 'npm',
        package: 'other-lib',
        verdict: verdict(false, 'Only a build tool.'),
        triageAttempts: 0,
        status: 'quiet',
        postAttempts: 0,
        posts: [],
        repos: [],
      },
    },
  })
  await ingest(
    'acme/pay-core',
    '2026-11-08T00:00:00.000Z',
    report([
      finding('GHSA-3', 'foo-util', '3.0.0', { severity: 'low' }),
      finding('MAL-2026-1', 'bad-widget', '0.0.1', { severity: 'unknown', aliases: [] }),
    ]),
  )
  const body = await findings('admin')
  expect(body.groups.map((group) => [group.advisory, group.urgency?.urgent])).toEqual([
    ['GHSA-1', true],
    ['MAL-2026-1', true],
    ['GHSA-2', false],
    ['GHSA-3', undefined],
  ])
  expect(body.urgent).toBe(2)
  expect(body.groups[0]?.urgency).toEqual({
    ...verdict(true, 'Runs code from untrusted widgets.'),
    slackUrl: 'https://widgets.slack.com/p1',
  })
  expect(body.groups[1]?.urgency).toMatchObject({ category: 'malware', by: 'rule' })
})

test('repositories whose audit is turned off leave the findings', async () => {
  await store.settings.put({
    id: 'off-pay',
    key: 'repo.analyzers',
    scope: { repos: ['acme/pay-core'] },
    value: { off: ['audit'], reason: 'Values only' },
    secret: false,
    updatedAt: '2026-11-09T00:00:00.000Z',
  })
  const body = await findings('admin')
  expect(body.groups.map((group) => group.advisory)).toEqual(['GHSA-2', 'GHSA-1'])
  expect(body.severities.low).toBe(0)
})

test('first seen carries over between audits of a repository', async () => {
  const body = await findings('admin')
  const byAdvisory = new Map(body.groups.map((group) => [group.advisory, group.firstSeenAt]))
  expect(byAdvisory.get('GHSA-1')).toBe('2026-11-01T00:00:00.000Z')
  expect(byAdvisory.get('GHSA-2')).toBe('2026-11-05T00:00:00.000Z')
})

test('allowlisted findings stay allowlisted until their entry expires', async () => {
  await ingest(
    'acme/web-shop',
    '2026-11-07T00:00:00.000Z',
    report(
      [],
      [
        {
          finding: finding('GHSA-1', 'some-lib', '1.0.1'),
          entry: { id: 'GHSA-1', reason: 'not reachable', expires: '2026-12-01' },
        },
        {
          finding: finding('GHSA-2', 'other-lib', '2.0.0', { severity: 'critical' }),
          entry: { id: 'GHSA-2', reason: 'dev only', expires: '2026-11-08' },
        },
      ],
    ),
  )
  const body = await findings('admin', '?repo=work:acme/web-shop')
  expect(body.groups.map((group) => [group.advisory, group.status])).toEqual([
    ['GHSA-2', 'open'],
    ['GHSA-1', 'allowlisted'],
  ])
  expect(body.groups[1]?.firstSeenAt).toBe('2026-11-01T00:00:00.000Z')
})

test('a narrow grant sees only the repositories it may read audits of', async () => {
  const body = await findings('webAuditor')
  expect(body.groups.map((group) => group.advisory)).toEqual(['GHSA-2', 'GHSA-1'])
  expect(body.groups.flatMap((group) => group.repos.map((repo) => repo.repo))).not.toContain(
    'work:acme/pay-core',
  )
  expect(body.severities.low).toBe(0)
  expect((await findings('webAuditor', '?repo=work:acme/pay-core')).groups).toEqual([])
  expect((await findings('reader')).groups).toEqual([])
})

test('the table reads stored metrics only, never record data', async () => {
  const analyses: AnalysisStore = {
    ...store.analyses,
    get: () => Promise.reject(new Error('data read')),
    list: () => Promise.reject(new Error('data read')),
    latest: () => Promise.reject(new Error('data read')),
  }
  const principal = {
    id: 'admin',
    name: 'Admin',
    provider: 'test',
    grants: [{ scope: { all: true }, actions: ['*' as const] }],
  }
  const body = await readFindings(
    {
      config,
      store: { analyses, settings: store.settings },
      kinds,
      today: '2026-11-10',
    },
    principal,
  )
  expect(body.groups).toHaveLength(3)
})
