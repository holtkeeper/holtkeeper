import { beforeEach, describe, expect, test } from 'bun:test'

import type {
  AccountView,
  MeResponse,
  PeopleSummary,
  SignInProgress,
  UserList,
} from '@holtkeeper/api'
import type { OAuthSignIn, SignInMembership } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { adminGrants, createUser, issueUserLink, usersAuth } from '@holtkeeper/auth-users'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store, User } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'

const origin = 'https://keeper.test'

const config = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://gitlab.test/', create: () => ({}) as never } },
  fleet: { work: { include: ['widgets/*'], exclude: [] } },
})

let store: Store
let clock: Date
let gitlab: { username: string; id: string; memberships: SignInMembership[] }
beforeEach(() => {
  store = memoryStore()
  clock = new Date('2026-11-02T09:00:00.000Z')
  gitlab = { username: 'wdev', id: '42', memberships: [{ path: 'widgets/round', level: 30 }] }
})

const signIn: OAuthSignIn = {
  id: 'gitlab',
  label: 'GitLab',
  url: 'https://gitlab.test',
  authorizeUrl: ({ state }) => `https://gitlab.test/oauth/authorize?state=${state}`,
  finish: async () => ({
    identity: {
      provider: 'gitlab',
      id: gitlab.id,
      username: gitlab.username,
      name: 'Widget Dev',
      active: true,
      bot: false,
    },
    memberships: async () => gitlab.memberships,
    release: async () => {},
  }),
}

const setup = (
  auth = usersAuth({
    store: store.users,
    audit: store.audit,
    kv: store.kv,
    sessionSecret: 's'.repeat(32),
    origin,
    signIn,
    superAdmins: ['root.admin'],
    now: () => clock,
  }),
) => {
  const vault = aesVault('v'.repeat(32))
  return createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [],
    now: () => clock,
  })
}

async function json<T>(response: Response): Promise<T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (await response.json()) as T
}

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ')

/** Polls the progress page's status until the background sign-in ends. */
async function waitForSignIn(app: ReturnType<typeof setup>, cookie: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling, as the progress page does
    const response = await app.request(`${origin}/api/auth/signin/status`, { headers: { cookie } })
    // oxlint-disable-next-line no-await-in-loop -- see above
    const next = cookieOf(response)
    // oxlint-disable-next-line no-await-in-loop -- see above
    const progress = await json<SignInProgress>(response)
    if (progress.state !== 'running') return { progress, cookie: next }
    // oxlint-disable-next-line no-await-in-loop -- see above
    await Bun.sleep(1)
  }
  throw new Error('the sign-in never ended')
}

async function gitlabCallback(app: ReturnType<typeof setup>, returnTo = '/repos') {
  const start = await app.request(
    `${origin}/api/auth/gitlab/login?returnTo=${encodeURIComponent(returnTo)}`,
  )
  expect(start.status).toBe(302)
  const state = new URL(start.headers.get('location') ?? '').searchParams.get('state')
  return app.request(`${origin}/api/auth/gitlab/callback?code=c&state=${state}`, {
    headers: { cookie: cookieOf(start) },
  })
}

async function gitlabSession(app: ReturnType<typeof setup>): Promise<string> {
  const callback = await gitlabCallback(app)
  const location = callback.headers.get('location')
  if (location === '/repos') return cookieOf(callback)
  expect(location).toBe('/signing-in?next=%2Frepos')
  const { progress, cookie } = await waitForSignIn(app, cookieOf(callback))
  expect(progress).toMatchObject({ state: 'done', next: '/repos' })
  return cookie
}

async function linkSession(app: ReturnType<typeof setup>, user: User): Promise<string> {
  const { link } = await issueUserLink(
    { store: store.users, actor: 'cli' },
    { user, origin, ttlMs: 60_000 },
  )
  const response = await app.request(link)
  expect(response.status).toBe(302)
  return cookieOf(response)
}

const send = (
  app: ReturnType<typeof setup>,
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) =>
  app.request(`${origin}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

describe('auth routes', () => {
  test('GitLab sign-in through the exact callback path; repository access from the fleet', async () => {
    const app = setup()
    const cookie = await gitlabSession(app)
    const me = await json<MeResponse>(await send(app, cookie, 'GET', '/api/me'))
    expect(me.principal?.grants.map((grant) => grant.scope.repos)).toEqual([['work:widgets/round']])
    expect(me.signIn).toEqual({
      provider: 'gitlab',
      username: 'wdev',
      webUrl: 'https://gitlab.test/wdev',
    })
    expect(me.superAdmin).toBeUndefined()
    expect(me.auth.methods).toEqual([
      { kind: 'oauth', id: 'gitlab', label: 'GitLab', url: '/api/auth/gitlab/login' },
    ])
    const account = await json<AccountView>(await send(app, cookie, 'GET', '/api/auth/me'))
    expect(account.repos.map((repo) => repo.role)).toEqual(['manage'])
  })

  test('repositories outside the fleet do not count', async () => {
    gitlab.memberships = [{ path: 'gizmos/square', level: 50 }]
    const app = setup()
    const callback = await gitlabCallback(app, '/')
    expect(callback.headers.get('location')).toBe('/signing-in?next=%2F')
    const { progress } = await waitForSignIn(app, cookieOf(callback))
    expect(progress).toMatchObject({ state: 'failed', failure: 'no-access', tracked: 0 })
    expect((await store.audit.list()).events.map((event) => event.request?.route)).not.toContain(
      '/api/auth/signin/status',
    )
  })

  test('super admins: /api/me says so; they promote people and the change is audited', async () => {
    const app = setup()
    const member = await gitlabSession(app)
    gitlab = { username: 'root.admin', id: '1', memberships: [] }
    const root = await gitlabSession(app)
    const me = await json<MeResponse>(await send(app, root, 'GET', '/api/me'))
    expect(me.superAdmin).toBe(true)

    const { users } = await json<UserList>(await send(app, root, 'GET', '/api/auth/admin/users'))
    const target = users.find((user) => user.gitlab?.username === 'wdev')!
    const promoted = await send(app, root, 'PATCH', `/api/auth/admin/users/${target.id}`, {
      admin: true,
    })
    expect(promoted.status).toBe(200)
    expect((await json<MeResponse>(await send(app, member, 'GET', '/api/me'))).principal).toBeNull()

    const { events } = await store.audit.list({ targetId: target.id })
    expect(events.find((event) => event.action === 'user.update')).toMatchObject({
      request: { route: '/api/auth/admin/users/:id', params: { id: target.id } },
      changes: [{ field: 'grants', before: [], after: adminGrants }],
    })
    const summary = await json<PeopleSummary>(
      await send(app, root, 'GET', '/api/auth/admin/summary'),
    )
    expect(summary).toMatchObject({ total: 2, superAdmins: 1, admins: 1 })
  })

  test('agent login links, logout and last seen', async () => {
    const app = setup()
    const agent = await createUser(
      { store: store.users, actor: 'cli' },
      { name: 'Claude', grants: adminGrants },
    )
    const cookie = await linkSession(app, agent)
    await send(app, cookie, 'GET', '/api/me')
    clock = new Date('2026-11-02T09:00:30.000Z')
    await send(app, cookie, 'GET', '/api/me')
    expect((await store.users.getUser(agent.id))?.lastSeenAt).toBe('2026-11-02T09:00:00.000Z')
    clock = new Date('2026-11-02T09:01:30.000Z')
    await send(app, cookie, 'GET', '/api/me')
    expect((await store.users.getUser(agent.id))?.lastSeenAt).toBe('2026-11-02T09:01:30.000Z')

    const logout = await send(app, cookie, 'POST', '/api/auth/logout')
    expect(logout.status).toBe(204)
    expect(logout.headers.getSetCookie()[0]).toContain('Max-Age=0')
  })

  test('deleting an account ends its session and token, drops its data and is audited', async () => {
    const app = setup()
    gitlab = { username: 'root.admin', id: '1', memberships: [] }
    const root = await gitlabSession(app)
    const agent = await createUser(
      { store: store.users, actor: 'cli' },
      { name: 'Claude', grants: adminGrants },
    )
    const cookie = await linkSession(app, agent)
    const created = await send(app, cookie, 'POST', '/api/api-surface/mcp/tokens', {
      name: 'laptop',
    })
    expect(created.status).toBe(201)
    const { secret } = await json<{ secret: string }>(created)
    await send(app, cookie, 'PUT', '/api/me/preferences', { repoFilter: 'all' })
    expect(await store.kv!.get(`prefs:${agent.id}`)).toBeDefined()

    const deleted = await send(app, root, 'DELETE', `/api/auth/admin/users/${agent.id}`)
    expect(deleted.status).toBe(200)
    expect((await json<MeResponse>(await send(app, cookie, 'GET', '/api/me'))).principal).toBeNull()
    const viaToken = await app.request(`${origin}/api/api-surface/mcp/tokens`, {
      headers: { authorization: `Bearer ${secret}` },
    })
    expect(viaToken.status).toBe(401)
    expect(await store.kv!.get(`prefs:${agent.id}`)).toBeUndefined()
    expect(await store.kv!.get(`mcp:tokens:${agent.id}`)).toBeUndefined()

    const actions = (await store.audit.list({ targetId: agent.id })).events.map((e) => e.action)
    expect(actions).toEqual(expect.arrayContaining(['user.deleted', 'user.delete']))
    const legacy = await send(app, root, 'DELETE', '/api/auth/admin/legacy-users')
    expect(await json(legacy)).toEqual({ deleted: [], skipped: [] })
    expect((await store.audit.list({ action: 'legacy-user.delete' })).events).toHaveLength(1)
  })

  test('the old /auth mount is gone; unknown /api/auth paths are 404', async () => {
    const app = setup()
    expect((await app.request(`${origin}/auth/users/me`)).status).toBe(404)
    expect((await app.request(`${origin}/api/auth/nope`)).status).toBe(404)
  })

  test('access status and sync need users:read and users:write', async () => {
    const app = setup()
    const member = await gitlabSession(app)
    expect((await send(app, member, 'GET', '/api/access/status')).status).toBe(403)
    expect((await send(app, member, 'POST', '/api/access/sync')).status).toBe(403)
    const agent = await createUser(
      { store: store.users, actor: 'cli' },
      { name: 'Claude', grants: adminGrants },
    )
    const admin = await linkSession(app, agent)
    const status = await json<{ forgeMatched: boolean; signIn: unknown }>(
      await send(app, admin, 'GET', '/api/access/status'),
    )
    expect(status).toMatchObject({
      forgeMatched: true,
      signIn: { provider: 'gitlab', url: 'https://gitlab.test' },
    })
  })

  test('noAuth has no auth routes and stays root', async () => {
    const app = setup(noAuth())
    const me = await json<MeResponse>(await app.request(`${origin}/api/me`))
    expect(me.principal?.id).toBe('root')
    expect((await app.request(`${origin}/api/auth/gitlab/login`)).status).toBe(404)
  })
})
