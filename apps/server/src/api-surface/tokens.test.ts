import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { memoryStore } from '@holtkeeper/store/memory'

import { mcpTokens } from './tokens.ts'

const principal: Principal = { id: 'u1', name: 'Uma', provider: 'test', grants: [] }

describe('mcpTokens', () => {
  test('a token stored with old tool choices still authenticates and lists without them', async () => {
    const kv = memoryStore().kv!
    const tokens = mcpTokens({ kv, now: () => new Date('2026-01-07T10:00:00Z') })
    const { secret } = await tokens.create(principal, { name: 'laptop', expiresInDays: 0 })
    const owned = (await kv.get('mcp:tokens:u1')) as { hash: string }[]
    const hash = owned[0]?.hash ?? ''
    const stored = (await kv.get(`mcp:token:${hash}`)) as Record<string, unknown>
    await kv.set(`mcp:token:${hash}`, { ...stored, toolsets: { qa: true } })
    const found = await tokens.authenticate(
      new Request('http://localhost/mcp', { headers: { authorization: `Bearer ${secret}` } }),
    )
    expect(found?.secretReports).toBe('named')
    expect(found?.disabledScopes).toEqual([])
    expect(Object.keys((await tokens.list(principal))[0] ?? {})).not.toContain('toolsets')
  })

  test('stores, updates and authenticates disabledScopes', async () => {
    const kv = memoryStore().kv!
    const tokens = mcpTokens({ kv, now: () => new Date('2026-01-07T10:00:00Z') })
    const { token, secret } = await tokens.create(principal, {
      name: 'scoped',
      expiresInDays: 30,
      disabledScopes: ['jira', 'confluence', 'jira'],
    })
    expect(token.disabledScopes).toEqual(['jira', 'confluence'])
    const req = () =>
      new Request('http://localhost/mcp', { headers: { authorization: `Bearer ${secret}` } })
    expect((await tokens.authenticate(req()))?.disabledScopes).toEqual(['jira', 'confluence'])

    expect(await tokens.updateToken(principal, token.id, { disabledScopes: ['packages'] })).toBe(
      true,
    )
    expect((await tokens.authenticate(req()))?.disabledScopes).toEqual(['packages'])
    expect((await tokens.list(principal))[0]?.disabledScopes).toEqual(['packages'])

    expect(await tokens.updateToken(principal, token.id, { disabledScopes: [] })).toBe(true)
    expect((await tokens.authenticate(req()))?.disabledScopes).toEqual([])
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
