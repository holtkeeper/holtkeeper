import { expect, test } from 'bun:test'

import { noAuth } from '@holtkeeper/auth-none'
import type { HoltkeeperFileConfig } from '@holtkeeper/core'
import { memoryStore } from '@holtkeeper/store/memory'

import { UsageError } from '../src/serve.ts'
import { type UsersFlags, usersCommand } from '../src/users.ts'

const setup = (publicUrl?: string) => {
  const store = memoryStore()
  const config = {
    forges: {},
    server: { auth: noAuth(), store, vaultKey: 'v'.repeat(32), ...(publicUrl && { publicUrl }) },
  } as unknown as HoltkeeperFileConfig
  const run = async (args: string[], flags: UsersFlags = {}) => {
    const out: string[] = []
    await usersCommand(config, args, flags, (line) => out.push(line))
    return out
  }
  const refused = (args: string[], flags?: UsersFlags) =>
    run(args, flags).then(
      () => undefined,
      (error: unknown) => (error instanceof UsageError ? error.message : error),
    )
  return { store, run, refused, config }
}

test('adds an admin agent and issues a login link that expires in 15 minutes', async () => {
  const { store, run } = setup('https://keeper.example.com/')
  const [added = ''] = await run(['add', 'Claude'], { admin: true })
  expect(added.split('\t').slice(1)).toEqual(['Claude', '-', 'admin', 'enabled', 'agent'])
  const [user] = await store.users.listUsers()
  expect(user?.grants).toEqual([{ scope: { all: true }, actions: ['*'] }])

  const [link = ''] = await run(['login-link', 'Claude'], { json: true })
  const issued = JSON.parse(link) as { link: string; expiresAt: string }
  expect(issued.link).toMatch(/^https:\/\/keeper\.example\.com\/api\/auth\/link\/[\w-]{43}\/login$/)
  expect(new Date(issued.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000)
  expect((await store.audit.list()).events.map((entry) => entry.action).toSorted()).toEqual([
    'user.created',
    'user.link_issued',
  ])
})

test('agents without --admin read everything', async () => {
  const { store, run } = setup()
  await run(['add', 'Reader'])
  const [user] = await store.users.listUsers()
  expect(user?.grants[0]?.scope).toEqual({ all: true })
  expect(user?.grants[0]?.actions).toContain('repos:read')
  expect(user?.grants[0]?.actions).not.toContain('*')
})

test('login links refuse GitLab people; enroll and recover links are gone', async () => {
  const { store, run, refused } = setup('https://keeper.example.com')
  await run(['add', 'Ann'])
  const [ann] = await store.users.listUsers()
  await store.users.putIdentity({ provider: 'gitlab', subject: '5', userId: ann!.id })
  expect(await refused(['login-link', 'Ann'])).toContain('login links are for agent accounts')
  expect(await refused(['enroll-link', 'Ann'])).toBe(
    'users expects list, add, login-link or delete',
  )
  expect(await refused(['recover-link', 'Ann'])).toBe(
    'users expects list, add, login-link or delete',
  )
})

test('refuses what it cannot do', async () => {
  const { run, refused } = setup()
  await run(['add', 'Ann'])
  expect(await refused(['login-link', 'Ann'])).toBe('users login-link needs server.publicUrl')
  expect(await refused(['remove', 'Ann'])).toContain('users expects list, add')
  expect(await run(['list'])).toHaveLength(1)
})

test('list ends each line with the account kind', async () => {
  const { store, run } = setup()
  await run(['add', 'Bot'])
  await store.users.putUser({
    id: 'old',
    name: 'Old Timer',
    grants: [],
    disabled: false,
    sessionVersion: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    legacy: true,
  })
  await store.users.putUser({
    id: 'gl',
    name: 'Gail',
    grants: [],
    disabled: false,
    sessionVersion: 1,
    createdAt: '2026-01-02T00:00:00.000Z',
  })
  await store.users.putIdentity({ provider: 'gitlab', subject: '9', userId: 'gl' })
  const kinds = (await run(['list'])).map((line) => {
    const fields = line.split('\t')
    return `${fields[1]}: ${fields.at(-1)}`
  })
  expect(kinds.toSorted((a, b) => a.localeCompare(b))).toEqual([
    'Bot: agent',
    'Gail: gitlab',
    'Old Timer: legacy',
  ])
  const json = JSON.parse((await run(['list'], { json: true })).join('\n')) as { kind: string }[]
  expect(json.map((user) => user.kind).toSorted((a, b) => a.localeCompare(b))).toEqual([
    'agent',
    'gitlab',
    'legacy',
  ])
})

test('delete removes one account with its tokens and refuses ambiguous names', async () => {
  const { store, run, refused } = setup('https://keeper.example.com')
  await run(['add', 'Twin'])
  await run(['add', 'Twin'])
  await run(['add', 'Solo'])
  expect(await refused(['delete'])).toBe('users delete expects a user id, email or name')
  expect(await refused(['delete', 'Twin'])).toBe('no single user matches "Twin"')
  const solo = (await store.users.listUsers()).find((user) => user.name === 'Solo')!
  await run(['login-link', 'Solo'])
  await store.kv!.set(`prefs:${solo.id}`, { repoFilter: 'all' })
  await store.kv!.set(`mcp:tokens:${solo.id}`, [
    { id: 't1', name: 'laptop', prefix: 'hk_mcp_abcd', createdAt: 'now', hash: 'h1' },
  ])
  await store.kv!.set('mcp:token:h1', { id: 't1' })
  expect(await run(['delete', 'Solo'])).toEqual(['deleted Solo (agent)'])
  expect(await store.users.getUser(solo.id)).toBeUndefined()
  expect(await store.kv!.get(`prefs:${solo.id}`)).toBeUndefined()
  expect(await store.kv!.get(`mcp:tokens:${solo.id}`)).toBeUndefined()
  expect(await store.kv!.get('mcp:token:h1')).toBeUndefined()
  expect((await store.users.listUsers()).map((user) => user.name)).toEqual(['Twin', 'Twin'])
  const deleted = (await store.audit.list()).events.find((e) => e.action === 'user.deleted')
  expect(deleted).toMatchObject({
    actor: { id: 'cli' },
    target: { type: 'user', id: solo.id },
    details: { name: 'Solo', kind: 'agent' },
  })
  expect(await refused(['delete', 'Solo'])).toBe('no single user matches "Solo"')
})

test('delete refuses a super admin from config', async () => {
  const { store, run, refused, config } = setup()
  await run(['add', 'Root'])
  const [root] = await store.users.listUsers()
  config.server!.auth = {
    ...config.server!.auth,
    accountOf: async (id: string) => (id === root!.id ? { superAdmin: true } : undefined),
  }
  expect(await refused(['delete', 'Root'])).toBe('Root is a super admin from the config file')
  expect(await store.users.listUsers()).toHaveLength(1)
})
