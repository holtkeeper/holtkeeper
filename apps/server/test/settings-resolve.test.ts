import { beforeEach, describe, expect, test } from 'bun:test'

import { builtinAnalyzers } from '@holtkeeper/analyzers'
import type { ResolvedSettings, SettingList } from '@holtkeeper/api'
import type { AuthProvider } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { commitConventionsSetting } from '@holtkeeper/commit-conventions'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { limitsCredentialsSetting } from '@holtkeeper/limits'
import { mergeRequestPoliciesSetting } from '@holtkeeper/mr-policies'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { type SettingDefinition, builtinSettings, defineSetting } from '@holtkeeper/settings'
import type { SettingEntry, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { trackersSetting } from '@holtkeeper/tracker'
import { pollingSetting } from '@holtkeeper/updates'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import { freshnessSetting, freshnessSweepSetting } from '../src/freshness.ts'
import { analyzerSettings, executionSettings } from '../src/jobs.ts'
import { librariesSetting } from '../src/libraries.ts'

const registered: SettingDefinition[] = [
  ...builtinSettings,
  mergeRequestPoliciesSetting,
  limitsCredentialsSetting,
  pollingSetting,
  trackersSetting,
  releaseSettingsDefinition,
  commitConventionsSetting,
  librariesSetting,
  freshnessSetting,
  freshnessSweepSetting,
  ...analyzerSettings(builtinAnalyzers),
  ...executionSettings(),
]

const widgetSetting = defineSetting({
  key: 'acme.widget',
  label: 'Widget',
  description: 'Options of the widget',
  section: 'Test',
  schema: z.object({ size: z.number(), color: z.string().optional() }),
  default: { size: 3 },
})

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({}) as never } },
  fleet: { work: { include: ['shapes/*', 'tools/*'], exclude: [] } },
})

let store: Store
beforeEach(() => {
  store = memoryStore()
})

const setup = (auth: AuthProvider = noAuth(), serverConfig = config) => {
  const vault = aesVault('v'.repeat(32))
  return createApp({
    config: serverConfig,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: [...registered, widgetSetting],
    analyses: [],
    now: () => new Date('2026-10-30T12:00:00.000Z'),
  })
}

const put = (id: string, key: string, scope: SettingEntry['scope'], value: unknown) =>
  store.settings.put({
    id,
    key,
    scope,
    value,
    secret: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
  })

const resolve = async (app: ReturnType<typeof setup>, repo = 'work:shapes/circle', headers = {}) =>
  app.request(`/api/settings/resolve?repo=${repo}`, { headers })

describe('setting defaults', () => {
  test.each(registered.map((definition) => [definition.key, definition] as const))(
    '%s has a default its schema accepts',
    (_, definition) => {
      expect('default' in definition).toBe(true)
      if (definition.default !== null)
        expect(definition.schema.safeParse(definition.default).success).toBe(true)
    },
  )

  test('analyzer defaults come from the options schema', () => {
    const audit = registered.find((definition) => definition.key === 'analyzers.audit')
    expect(audit?.default).toEqual({ traits: {} })
  })

  test('definitions list their default', async () => {
    const list = (await (await setup().request('/api/settings')).json()) as SettingList
    expect(list.definitions.find((d) => d.key === 'acme.widget')?.default).toEqual({ size: 3 })
    expect(list.definitions.find((d) => d.key === 'llm.provider')?.default).toBeNull()
    expect(list.definitions.every((d) => 'default' in d)).toBe(true)
  })
})

describe('GET /api/settings/resolve', () => {
  test('gives one row per defined key with its winner, source and what it replaces', async () => {
    await put('all', 'acme.widget', { all: true }, { size: 1, color: 'red' })
    await put('folder', 'acme.widget', { repos: ['work:shapes/**'] }, { size: 2 })
    await put('repo', 'acme.widget', { repos: ['shapes/circle'] }, { size: 5 })
    await put('orphan', 'acme.unknown', { all: true }, 1)
    await put('retired', 'llm.model', { all: true }, 'old')
    const body = (await (await resolve(setup())).json()) as ResolvedSettings

    expect(body.repo).toEqual({ forge: 'work', path: 'shapes/circle' })
    const keys = body.rows.map((row) => row.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const hidden of ['acme.unknown', 'llm.model', 'llm.models'])
      expect(keys).not.toContain(hidden)
    expect(keys.filter((key) => key.startsWith('analyzers.audit'))).toEqual(['analyzers.audit'])

    const widget = body.rows.find((row) => row.key === 'acme.widget')
    expect(widget).toMatchObject({
      label: 'Widget',
      section: 'Test',
      value: { size: 5 },
      source: { layer: 'repo', entry: { id: 'repo' } },
      replaces: { layer: 'repo', value: { size: 2 }, entry: { id: 'folder' } },
      entry: { id: 'repo' },
      overrides: 2,
    })

    const delay = body.rows.find((row) => row.key === 'learnings.approvalDelayDays')
    expect(delay).toEqual({
      key: 'learnings.approvalDelayDays',
      label: expect.any(String),
      section: expect.any(String),
      value: 3,
      source: { layer: 'default' },
      overrides: 0,
    })
  })

  test('every row names a winner and a source', async () => {
    await put('all', 'acme.widget', { all: true }, { size: 1 })
    const body = (await (await resolve(setup())).json()) as ResolvedSettings
    for (const row of body.rows) {
      expect(['default', 'org', 'repo']).toContain(row.source.layer)
      expect('value' in row).toBe(true)
      expect(row.source.layer === 'default').toBe(row.entry === undefined)
    }
    expect(body.rows.find((row) => row.key === 'acme.widget')).toMatchObject({
      source: { layer: 'org' },
      replaces: { layer: 'default', value: { size: 3 } },
    })
  })

  test('keeps analyzer options whole instead of merging them per field', async () => {
    await put('all', 'analyzers.audit', { all: true }, { traits: { ssr: true, tier: 1 } })
    await put('repo', 'analyzers.audit', { repos: ['shapes/circle'] }, { traits: { ssr: false } })
    const body = (await (await resolve(setup())).json()) as ResolvedSettings
    const audit = body.rows.find((row) => row.key === 'analyzers.audit')
    expect(audit?.value).toEqual({ traits: { ssr: false } })
    expect(audit?.replaces).toMatchObject({
      layer: 'org',
      value: { traits: { ssr: true, tier: 1 } },
    })
    expect(audit?.overrides).toBe(1)
  })

  test('flags stored keys a setting no longer reads and says where moved ones went', async () => {
    await put(
      'audit',
      'analyzers.audit',
      { repos: ['shapes/circle'] },
      { fix: true, extra: 1, allowlist: [] },
    )
    await put('widget', 'acme.widget', { all: true }, { size: 1 })
    const app = setup()

    const list = (await (await app.request('/api/settings')).json()) as SettingList
    const byId = new Map(list.settings.map((entry) => [entry.id, entry]))
    expect(byId.get('audit')?.unknownKeys).toEqual([
      { key: 'fix' },
      { key: 'extra' },
      { key: 'allowlist', movedTo: 'audit.allowlist' },
    ])
    expect(byId.get('widget')).not.toHaveProperty('unknownKeys')

    const body = (await (await resolve(app)).json()) as ResolvedSettings
    expect(body.rows.find((row) => row.key === 'analyzers.audit')?.entry?.unknownKeys).toEqual([
      { key: 'fix' },
      { key: 'extra' },
      { key: 'allowlist', movedTo: 'audit.allowlist' },
    ])
  })

  test('global settings count only entries for everything', async () => {
    await put('narrow', 'llm.provider', { repos: ['work:shapes/**'] }, 'Narrow')
    const body = (await (await resolve(setup())).json()) as ResolvedSettings
    expect(body.rows.find((row) => row.key === 'llm.provider')).toMatchObject({
      value: null,
      source: { layer: 'default' },
      overrides: 0,
    })
  })

  test('needs settings:read on the repository', async () => {
    const app = setup(
      headerAuth({
        roles: {
          shapes: [{ scope: { repos: ['work:shapes/**'] }, actions: ['settings:read'] }],
          circle: [{ scope: { repos: ['work:shapes/circle'] }, actions: ['settings:read'] }],
        },
      }),
    )
    const member = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'shapes' }
    expect((await resolve(app, 'work:shapes/circle', member)).status).toBe(200)
    expect((await resolve(app, 'work:tools/hammer', member)).status).toBe(403)

    const narrow = { 'x-forwarded-user': 'joe', 'x-forwarded-groups': 'circle' }
    expect((await resolve(app, 'work:shapes/circle', narrow)).status).toBe(200)
    expect((await resolve(app, 'work:shapes/square', narrow)).status).toBe(403)
  })
})
