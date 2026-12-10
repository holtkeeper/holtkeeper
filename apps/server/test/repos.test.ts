import { beforeEach, describe, expect, test } from 'bun:test'

import { auditAnalysis } from '@holtkeeper/analyzers'
import type { RepoList } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { licensesAnalysis } from '@holtkeeper/licenses'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'

const NOW = new Date('2026-10-30T12:00:00.000Z')
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()

const config = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => ({}) as never } },
  fleet: { work: { include: ['shapes/*', 'colors/*', 'colors/red'], exclude: [] } },
})

const auth = headerAuth({
  roles: {
    admin: [
      {
        scope: { all: true },
        actions: [
          'repos:read',
          'audits:read',
          'analyses:read',
          'releases:read',
          'settings:read',
          'settings:write',
        ],
      },
    ],
    viewer: [{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }],
    auditor: [{ scope: { repos: ['work:shapes/*'] }, actions: ['audits:read'] }],
    analyst: [{ scope: { repos: ['work:shapes/*'] }, actions: ['analyses:read'] }],
    circle: [
      { scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] },
      { scope: { repos: ['work:shapes/circle'] }, actions: ['settings:read', 'analyses:read'] },
    ],
  },
})

const as = (role: string) => ({ 'x-forwarded-user': role, 'x-forwarded-groups': role })

let store: Store

const app = () => {
  const vault = aesVault('v'.repeat(32))
  return createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [auditAnalysis, licensesAnalysis],
    now: () => NOW,
  })
}

const list = async (role: string) => {
  const response = await app().request('/api/repos', { headers: as(role) })
  expect(response.status).toBe(200)
  return ((await response.json()) as RepoList).repos
}

const licenses = (path: string, status: 'healthy' | 'failing') =>
  store.analyses.add({
    repo: { forge: 'work', path },
    kind: 'licenses',
    createdAt: hoursAgo(2),
    data: {},
    metrics: {
      packages: 3,
      violations: status === 'failing' ? 1 : 0,
      verdicts: { allowed: 3, denied: status === 'failing' ? 1 : 0, unknown: 0, unlisted: 0 },
    },
  })

const audit = (path: string, high: number) =>
  store.analyses.add({
    repo: { forge: 'work', path },
    kind: 'audit',
    createdAt: hoursAgo(3),
    data: {},
    metrics: {
      findings: high,
      severities: { critical: 0, high, medium: 0, low: 0, unknown: 0 },
      ignored: 0,
      expired: 0,
    },
  })

beforeEach(async () => {
  store = memoryStore()
  await store.kv?.set('poll-fleet:work', {
    repos: [
      { forge: 'work', path: 'shapes/circle' },
      { forge: 'work', path: 'shapes/square' },
    ],
    listedAt: hoursAgo(1),
    attempts: [],
  })
})

describe('GET /api/repos', () => {
  test('lists every fleet repository from stored listings and exact paths, not only audited ones', async () => {
    await licenses('shapes/circle', 'healthy')
    const repos = await list('admin')
    expect(repos.map((r) => [`${r.repo.forge}:${r.repo.path}`, r.health])).toEqual([
      ['work:colors/red', 'not-analysed'],
      ['work:shapes/circle', 'healthy'],
      ['work:shapes/square', 'not-analysed'],
    ])
    const circle = repos[1]
    expect(circle?.configurable).toBe(true)
    expect(circle?.cells.licenses).toEqual({ value: 'OK', sub: '3 packages', tone: 'ok' })
    expect(Object.keys(circle?.cells ?? {})).toEqual(['security', 'jobs', 'licenses', 'release'])
    expect(circle?.freshness).toEqual({ current: 1, total: 1 })
    expect(circle?.lastAnalysedAt).toBe(hoursAgo(2))
    expect(circle?.updates).toEqual({ via: 'off' })
  })

  test('marks repositories with no tests by design', async () => {
    await store.settings.put({
      id: 'tests',
      key: 'repo.tests',
      scope: { repos: ['work:shapes/*'] },
      value: { expected: false, reason: 'Config only' },
      secret: false,
      updatedAt: hoursAgo(3),
    })
    const repos = await list('admin')
    expect(repos.map((r) => [r.repo.path, r.noTests])).toEqual([
      ['colors/red', undefined],
      ['shapes/circle', { reason: 'Config only' }],
      ['shapes/square', { reason: 'Config only' }],
    ])
  })

  test('omits cells, freshness and updates the caller may not read', async () => {
    await licenses('shapes/circle', 'failing')
    await audit('shapes/circle', 2)

    const viewer = await list('viewer')
    expect(viewer.map((r) => r.repo.path)).toEqual(['shapes/circle', 'shapes/square'])
    expect(viewer[0]).toEqual({
      repo: { forge: 'work', path: 'shapes/circle' },
      health: 'not-analysed',
      cells: {},
    })

    const auditor = await list('auditor')
    expect(Object.keys(auditor[0]?.cells ?? {})).toEqual(['security'])
    expect(auditor[0]?.cells.security).toEqual({ value: '2 high', sub: '', tone: 'bad' })
    expect(auditor[0]?.freshness).toBeUndefined()

    const analyst = await list('analyst')
    expect(analyst[0]?.cells.security).toBeUndefined()
    expect(analyst[0]?.cells.release).toBeUndefined()
    expect(analyst[0]?.cells.licenses).toEqual({
      value: '1 denied',
      sub: '1 violation',
      tone: 'bad',
    })
    expect(analyst[0]?.health).toBe('failing')
    expect(analyst[0]?.updates).toBeUndefined()
  })

  test('a narrow grant sees its own repository fully and updates only where it may read settings', async () => {
    await licenses('shapes/circle', 'healthy')
    await licenses('shapes/square', 'healthy')
    await store.kv?.set('webhook-seen:work:shapes/circle', hoursAgo(2))
    const repos = await list('circle')
    expect(repos.map((r) => [r.repo.path, r.updates?.via, r.cells.licenses?.value])).toEqual([
      ['shapes/circle', 'webhook', 'OK'],
      ['shapes/square', undefined, undefined],
    ])
    expect(repos.some((r) => r.repo.path === 'colors/red')).toBe(false)
    expect(repos.every((r) => r.configurable === undefined)).toBe(true)
  })

  test('names the newest audit to callers who may read audits', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'audit',
      createdAt: hoursAgo(5),
      data: {
        scanner: 'osv-scanner',
        findings: [],
        ignored: [],
        expired: [],
      },
    })
    expect((await list('auditor'))[0]?.latestAudit?.createdAt).toBe(hoursAgo(5))
    expect((await list('analyst'))[0]?.latestAudit).toBeUndefined()
    await store.settings.put({
      id: 'off',
      key: 'repo.analyzers',
      scope: { repos: ['shapes/circle'] },
      value: { off: ['audit'] },
      secret: false,
      updatedAt: hoursAgo(1),
    })
    const [circle] = await list('auditor')
    expect(circle?.latestAudit).toBeUndefined()
    expect(circle?.cells.security).toEqual({
      value: 'Off',
      sub: 'turned off for this repository',
      tone: 'none',
    })
  })

  test('callers without any grant on a repository do not see it', async () => {
    expect(await list('nobody')).toEqual([])
  })
})
