import { beforeEach, describe, expect, test } from 'bun:test'

import type { UserPreferences } from '@holtkeeper/api'
import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({}) as never } },
  fleet: { work: { include: ['games/*', 'tools/*', 'puzzles/*'], exclude: [] } },
})

let store: Store
beforeEach(() => {
  store = memoryStore()
})

const asWidget: AuthProvider = {
  name: 'header',
  authenticate: async () => ({
    id: 'widget-dev',
    name: 'Widget Dev',
    provider: 'header',
    grants: [
      { scope: { repos: ['work:games/*'] }, actions: ['repos:read'] },
      {
        scope: { repos: ['work:games/*', 'work:tools/*', 'work:gone/*'] },
        actions: ['analyses:read'],
      },
    ],
  }),
  info: () => ({ provider: 'header', methods: [] }),
}

const setup = (auth: AuthProvider = asWidget, kv = true) => {
  const vault = aesVault('v'.repeat(32))
  const { kv: _, ...withoutKv } = store
  return createApp({
    config,
    auth,
    store: kv ? store : withoutKv,
    vault,
    credentials: createCredentialService({
      credentials: store.credentials,
      vault,
    }),
    settings: builtinSettings,
    analyses: [],
    now: () => new Date('2026-10-30T12:00:00.000Z'),
  })
}

const put = (app: ReturnType<typeof setup>, body: unknown) =>
  app.request('/api/me/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const read = async (response: Response) => (await response.json()) as UserPreferences

describe('preferences', () => {
  test('GET answers no filter until the principal picks one', async () => {
    expect(await read(await setup().request('/api/me/preferences'))).toEqual({})
  })

  test('PUT stores the repository filter per principal; null clears it', async () => {
    const app = setup()
    const saved = await put(app, { repoFilter: 'activity-3m' })
    expect(saved.status).toBe(200)
    expect(await read(saved)).toEqual({ repoFilter: 'activity-3m' })
    expect(await read(await app.request('/api/me/preferences'))).toEqual({
      repoFilter: 'activity-3m',
    })
    expect(await store.kv?.get('prefs:widget-dev')).toEqual({ repoFilter: 'activity-3m' })
    expect((await store.audit?.list({ action: 'user.preferences' }))?.events).toHaveLength(1)
    expect(await read(await put(app, { repoFilter: null }))).toEqual({})
  })

  test('stored values of an older shape read as no preference', async () => {
    await store.kv?.set('prefs:widget-dev', { homeTeams: ['games'] })
    expect(await read(await setup().request('/api/me/preferences'))).toEqual({})
  })

  test('rejects invalid input, anonymous callers and stores without kv', async () => {
    expect((await put(setup(), { repoFilter: 'activity-2m' })).status).toBe(400)
    expect((await put(setup(), { repoFilter: 3 })).status).toBe(400)
    const anonymous: AuthProvider = {
      name: 'header',
      authenticate: async () => undefined,
      info: () => ({ provider: 'header', methods: [] }),
    }
    expect((await setup(anonymous).request('/api/me/preferences')).status).toBe(401)
    expect((await put(setup(asWidget, false), { repoFilter: 'all' })).status).toBe(503)
    expect(await read(await setup(asWidget, false).request('/api/me/preferences'))).toEqual({})
  })
})
