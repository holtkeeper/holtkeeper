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
    teams: {},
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
  return { store, run, refused }
}

test('adds an admin agent and issues a login link that expires in 15 minutes', async () => {
  const { store, run } = setup('https://keeper.example.com/')
  const [added = ''] = await run(['add', 'Claude'], { admin: true })
  expect(added.split('\t').slice(1)).toEqual(['Claude', '-', 'admin', 'enabled'])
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
  expect(await refused(['enroll-link', 'Ann'])).toBe('users expects list, add or login-link')
  expect(await refused(['recover-link', 'Ann'])).toBe('users expects list, add or login-link')
})

test('refuses what it cannot do', async () => {
  const { run, refused } = setup()
  await run(['add', 'Ann'])
  expect(await refused(['login-link', 'Ann'])).toBe('users login-link needs server.publicUrl')
  expect(await refused(['remove', 'Ann'])).toContain('users expects list, add')
  expect(await run(['list'])).toHaveLength(1)
})
