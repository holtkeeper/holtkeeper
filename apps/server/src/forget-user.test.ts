import { expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { memoryStore } from '@holtkeeper/store/memory'

import { mcpTokens } from './api-surface/tokens.ts'
import { forgetUser } from './forget-user.ts'

const principal = (id: string): Principal => ({ id, name: id, provider: 'test', grants: [] })

const bearer = (secret: string) =>
  new Request('http://localhost/mcp', { headers: { authorization: `Bearer ${secret}` } })

test('forgetUser drops tokens, preferences, and snoozes of one person only', async () => {
  const store = memoryStore()
  const kv = store.kv!
  const tokens = mcpTokens({ kv, now: () => new Date('2026-03-01T10:00:00Z') })
  const gone = await tokens.create(principal('u1'), { name: 'laptop', expiresInDays: 0 })
  await tokens.create(principal('u1'), { name: 'desk', expiresInDays: 30 })
  await tokens.create(principal('u2'), { name: 'other', expiresInDays: 0 })
  for (const id of ['u1', 'u2']) {
    await kv.set(`prefs:${id}`, { repoFilter: 'all' })
    await kv.set(`snooze:${id}`, [{ id: 'job-failures:x', until: '2026-04-01T00:00:00Z' }])
  }
  await forgetUser(store, 'u1')

  expect(await tokens.authenticate(bearer(gone.secret))).toBeUndefined()
  expect(await tokens.list(principal('u1'))).toEqual([])
  expect((await tokens.list(principal('u2'))).map((token) => token.name)).toEqual(['other'])
  expect(await kv.get('prefs:u1')).toBeUndefined()
  expect(await kv.get('snooze:u1')).toBeUndefined()
  expect(await kv.get('prefs:u2')).toBeDefined()
  expect(await kv.get('snooze:u2')).toBeDefined()
})
