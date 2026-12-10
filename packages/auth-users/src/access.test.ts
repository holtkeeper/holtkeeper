import { describe, expect, test } from 'bun:test'

import { Browser, setup } from './fixtures.ts'

async function signedInMember() {
  const ctx = setup()
  ctx.gitlab.memberships = [{ path: 'shapes/circle', level: 30 }]
  const browser = new Browser()
  await browser.signIn(ctx.auth)
  const id = (await browser.principal(ctx.auth))?.id ?? ''
  return { ...ctx, browser, id }
}

const row = (userId: string, path: string, level: number) => ({
  userId,
  forge: 'work',
  path,
  level,
  source: 'sweep' as const,
  syncedAt: '2026-10-29T12:00:00.000Z',
})

describe('derived access', () => {
  test('an access change keeps the session; the principal follows after the cache expires', async () => {
    const { auth, store, browser, id, advance } = await signedInMember()
    await store.users.replaceRepoAccess(id, [
      row(id, 'shapes/circle', 30),
      row(id, 'shapes/square', 10),
    ])
    expect((await browser.principal(auth))?.grants).toHaveLength(1)
    advance(1)
    expect((await browser.principal(auth))?.grants).toHaveLength(2)
    expect((await store.users.getUser(id))?.sessionVersion).toBe(1)
  })

  test('zero access signs the person out without touching the session version', async () => {
    const { auth, store, browser, id, advance } = await signedInMember()
    await store.users.replaceRepoAccess(id, [])
    advance(1)
    expect(await browser.principal(auth)).toBeUndefined()
    await store.users.replaceRepoAccess(id, [row(id, 'shapes/circle', 10)])
    advance(1)
    expect((await browser.principal(auth))?.id).toBe(id)
  })

  test('principalFor follows the stored user and drops disabled ones', async () => {
    const { auth, store, id, advance } = await signedInMember()
    expect((await auth.principalFor?.(id))?.grants[0]?.scope.repos).toEqual(['work:shapes/circle'])
    expect(await auth.principalFor?.('nobody')).toBeUndefined()
    const user = await store.users.getUser(id)
    await store.users.putUser({ ...user!, disabled: true })
    advance(1)
    expect(await auth.principalFor?.(id)).toBeUndefined()
  })

  test('an agent with manual grants stays signed in without repositories', async () => {
    const { auth, store } = setup()
    await store.users.putUser({
      id: 'bot',
      name: 'Agent',
      grants: [{ scope: { all: true }, actions: ['repos:read'] }],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-10-29T12:00:00.000Z',
    })
    expect((await auth.principalFor?.('bot'))?.grants).toEqual([
      { scope: { all: true }, actions: ['repos:read'] },
    ])
  })

  test('removing a name from the config removes super admin power', async () => {
    const first = setup({ superAdmins: ['root.admin'] })
    first.gitlab.identity = { ...first.gitlab.identity, username: 'root.admin' }
    const browser = new Browser()
    await browser.signIn(first.auth)
    const id = (await browser.principal(first.auth))?.id ?? ''
    expect(await first.auth.principalFor?.(id)).toBeDefined()
    const { createUsersAuth } = await import('./provider.ts')
    const again = createUsersAuth({
      store: first.store.users,
      kv: first.store.kv,
      sessionSecret: 'x'.repeat(32),
      origin: 'https://keeper.example.com',
      signIn: first.auth.context.signIn,
      superAdmins: [],
    })
    expect(await again.principalFor?.(id)).toBeUndefined()
  })
})
