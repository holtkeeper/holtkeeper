import { beforeEach, describe, expect, test } from 'bun:test'

import type { Scope } from '@holtkeeper/access'
import type { AgentToolList, AiBudgetOverview } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { NewAiUsageRecord, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({}) as never } },
  fleet: { work: { include: ['acme/*-web', 'acme/*-api'], exclude: [] } },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    'web-ai': [{ scope: { repos: ['work:acme/*-web'] }, actions: ['ai:read'] }],
    'web-owner': [
      { scope: { repos: ['work:acme/*-web'] }, actions: ['ai:read', 'settings:write'] },
    ],
    'web-docs': [{ scope: { repos: ['work:acme/*-web'] }, actions: ['repos:read'] }],
  },
})
const as = (role: string) => ({ 'x-forwarded-user': role, 'x-forwarded-groups': role })

let store: Store
let at: string

const appOf = () => {
  const vault = aesVault('v'.repeat(32))
  return createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [],
    now: () => new Date(at),
  })
}

const get = (path: string, role: string) => appOf().request(`/api${path}`, { headers: as(role) })

const run = (
  path: string,
  costUsd: number,
  overrides: Partial<NewAiUsageRecord> = {},
): NewAiUsageRecord => ({
  at: '2026-11-10T09:00:00.000Z',
  repo: { forge: 'work', path },
  taskKind: 'review',
  actor: 'system',
  provider: 'anthropic',
  model: 'model-main',
  inputTokens: 100,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd,
  costSource: 'reported',
  durationMs: 1000,
  turns: 1,
  outcome: 'ok',
  ...overrides,
})

const budget = (id: string, scope: Scope, value: object) =>
  store.settings.put({
    id,
    key: 'llm.budget',
    scope,
    value,
    secret: false,
    updatedAt: '2026-11-02T08:00:00.000Z',
    updatedBy: 'user:mira',
  })

beforeEach(async () => {
  store = memoryStore()
  at = '2026-11-12T12:00:00.000Z'
  await store.aiUsage.append(run('acme/checkout-web', 30))
  await store.aiUsage.append(run('acme/checkout-web', 10, { taskKind: 'ask' }))
  await store.aiUsage.append(run('acme/ledger-api', 50, { taskKind: 'release-notes' }))
  await store.aiUsage.append(run('acme/ledger-api', 5, { taskKind: '' }))
})

describe('GET /api/ai/budget', () => {
  test('reports the week, the broadest budget, spend per feature and scoped caps', async () => {
    await budget('org', { all: true }, { weeklyUsd: 100, reserveUsd: 20, warnPercent: 90 })
    await budget('web-cap', { repos: ['work:acme/*-web'] }, { weeklyUsd: 50, action: 'warn' })
    const response = await get('/ai/budget', 'admin')
    expect(response.status).toBe(200)
    const overview = (await response.json()) as AiBudgetOverview
    expect(overview.week.key).toBe('2026-11-09')
    expect(overview.spentUsd).toBe(95)
    expect(overview.runs).toBe(4)
    expect(overview.budget).toMatchObject({ id: 'org', weeklyUsd: 100, warnPercent: 90 })
    expect(overview.budgetChanged).toEqual({ at: '2026-11-02T08:00:00.000Z', by: 'user:mira' })
    expect(overview.byFeature).toEqual([
      { feature: 'release-notes', costUsd: 50, runs: 1 },
      { feature: 'review', costUsd: 30, runs: 1 },
      { feature: 'ask', costUsd: 10, runs: 1 },
      { feature: 'other', costUsd: 5, runs: 1 },
    ])
    expect(overview.scopes).toEqual([
      {
        settingId: 'web-cap',
        scope: { repos: ['work:acme/*-web'] },
        weeklyUsd: 50,
        reserveUsd: 25,
        action: 'warn',
        warnPercent: 80,
        spentUsd: 40,
        percent: 80,
      },
    ])
  })

  test('a narrow ai:read sees only its own spend and caps, never the global budget', async () => {
    await budget('org', { all: true }, { weeklyUsd: 100 })
    await budget('web-cap', { repos: ['work:acme/*-web'] }, { weeklyUsd: 50 })
    await budget('pay-cap', { repos: ['work:acme/*-api'] }, { weeklyUsd: 70 })
    const overview = (await (await get('/ai/budget', 'web-ai')).json()) as AiBudgetOverview
    expect(overview.spentUsd).toBe(40)
    expect(overview.byFeature.map((entry) => entry.feature)).toEqual(['review', 'ask'])
    expect(overview.budget?.id).toBe('web-cap')
    expect(overview.budgetChanged).toBeUndefined()
    expect(overview.scopes.map((cap) => cap.settingId)).toEqual(['web-cap'])
  })

  test('without ai:read it is forbidden', async () => {
    expect((await get('/ai/budget', 'web-docs')).status).toBe(403)
  })
})

describe('GET /api/ai/tools', () => {
  test('lists the registry with who gets each tool', async () => {
    const response = await get('/ai/tools', 'web-ai')
    expect(response.status).toBe(200)
    const { tools } = (await response.json()) as AgentToolList
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    expect(byName.get('code.search')).toMatchObject({
      toolset: 'code',
      readOnly: true,
      usedBy: ['review'],
    })
    expect(byName.get('code_review')?.usedBy).toEqual(['mcp'])
    expect(byName.get('figma_inspect')?.usedBy).toEqual(['mcp'])
    expect(byName.get('figma_export')?.usedBy).toEqual(['mcp'])
    expect(byName.get('figma_find')?.usedBy).toEqual(['mcp'])
    expect(byName.get('package_search')?.usedBy).toEqual(['mcp'])
    expect(byName.get('package_inspect')?.usedBy).toEqual(['mcp'])
    expect(byName.get('package_changes')?.usedBy).toEqual(['review', 'ask', 'mcp'])
    expect(byName.get('find_packages')?.usedBy).toEqual(['review', 'ask'])
    expect(byName.has('start_task')).toBeFalse()
    expect(byName.has('release_step')).toBeFalse()
    expect(byName.has('repo_rules')).toBeFalse()
    expect(byName.get('commits')?.usedBy).toEqual(['mcp'])
    expect(tools.every((tool) => tool.description.length > 0)).toBeTrue()
    expect(tools.map((tool) => `${tool.toolset}/${tool.name}`)).toEqual(
      tools.map((tool) => `${tool.toolset}/${tool.name}`).toSorted(),
    )
  })

  test('without ai:read it is forbidden', async () => {
    expect((await get('/ai/tools', 'web-docs')).status).toBe(403)
  })
})
