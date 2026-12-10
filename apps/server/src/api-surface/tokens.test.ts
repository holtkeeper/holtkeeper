import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { memoryStore } from '@holtkeeper/store/memory'

import { mcpTokens } from './tokens.ts'

const principal: Principal = { id: 'u1', name: 'Uma', provider: 'test', grants: [] }

const served = async (choices: Record<string, boolean>) => {
  const kv = memoryStore().kv
  if (!kv) throw new Error('no kv')
  const tokens = mcpTokens({ kv, now: () => new Date('2026-01-07T10:00:00Z') })
  const { secret } = await tokens.create(principal, { name: 'laptop', expiresInDays: 0 })
  const owned = (await kv.get('mcp:tokens:u1')) as { hash: string }[]
  const hash = owned[0]?.hash ?? ''
  const stored = (await kv.get(`mcp:token:${hash}`)) as Record<string, unknown>
  await kv.set(`mcp:token:${hash}`, { ...stored, toolsets: choices })
  await kv.set('mcp:tokens:u1', [{ ...owned[0], toolsets: choices }])
  const found = await tokens.authenticate(
    new Request('http://localhost/mcp', { headers: { authorization: `Bearer ${secret}` } }),
  )
  const [listed] = await tokens.list(principal)
  expect(listed?.toolsets).toEqual(found?.toolsets ?? [])
  return found?.toolsets ?? []
}

describe('mcpTokens toolsets', () => {
  test('a toolset turned off under its old name keeps the merged one off', async () => {
    expect(await served({})).toContain('packages')
    expect(await served({ catalog: false })).not.toContain('packages')
    expect(await served({ libraries: false })).not.toContain('packages')
    expect(await served({ catalog: true, libraries: true })).toContain('packages')
  })

  test('a choice for the merged toolset itself wins', async () => {
    expect(await served({ packages: true, catalog: false })).toContain('packages')
    expect(await served({ packages: false })).not.toContain('packages')
  })
})

describe('mcpTokens of users accounts', () => {
  test('follow the owner current principal; losing access or being disabled revokes', async () => {
    const store = memoryStore()
    const kv = store.kv!
    await store.users.putUser({
      id: 'u1',
      name: 'Uma',
      grants: [],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    let current: Principal | undefined = {
      id: 'u1',
      name: 'Uma',
      provider: 'users',
      grants: [{ scope: { repos: ['work:shapes/a'] }, actions: ['repos:read', 'settings:write'] }],
    }
    const tokens = mcpTokens({
      kv,
      users: store.users,
      principalFor: async () => current,
      now: () => new Date('2026-01-07T10:00:00Z'),
    })
    const owner: Principal = { ...current, grants: [] }
    const { secret } = await tokens.create(owner, { name: 'laptop', expiresInDays: 0 })
    const request = () =>
      new Request('http://localhost/mcp', { headers: { authorization: `Bearer ${secret}` } })

    expect((await tokens.authenticate(request()))?.principal.grants).toEqual([
      { scope: { repos: ['work:shapes/a'] }, actions: ['repos:read'] },
    ])
    current = undefined
    expect(await tokens.authenticate(request())).toBeUndefined()
    current = { ...owner, grants: [{ scope: { all: true }, actions: ['repos:read'] }] }
    expect(await tokens.authenticate(request())).toBeDefined()
    const user = await store.users.getUser('u1')
    await store.users.putUser({ ...user!, disabled: true })
    expect(await tokens.authenticate(request())).toBeUndefined()
  })
})
