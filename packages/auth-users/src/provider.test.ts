import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { gitlabSignIn } from '@holtkeeper/auth-gitlab'
import { memoryStore } from '@holtkeeper/store/memory'

import { Browser, body, origin, person, setup } from './fixtures.ts'
import { adminGrants, createUser, findUser, issueUserLink, viewerGrants } from './manage.ts'
import { createUsersAuth } from './provider.ts'
import type { LinkResponse, PeopleSummary, UserAccessView, UserList, UserView } from './views.ts'

const tokenOf = (link: string) => link.split('/link/')[1]?.replace(/\/login$/, '') ?? ''

async function people() {
  const ctx = setup({ superAdmins: ['root.admin'] })
  const signInAs = async (
    identity: Parameters<typeof person>[0],
    memberships = [{ path: 'shapes/circle', level: 30 }],
  ) => {
    ctx.gitlab.identity = person(identity)
    ctx.gitlab.memberships = memberships
    const browser = new Browser()
    await browser.signIn(ctx.auth)
    const principal = await browser.principal(ctx.auth)
    if (!principal) throw new Error('not signed in')
    return { browser, principal }
  }
  const root = await signInAs({ id: '1', username: 'root.admin', email: 'root@example.com' }, [])
  const member = await signInAs({ id: '2', username: 'member', email: 'member@example.com' })
  const other = await signInAs({ id: '3', username: 'other', email: 'other@example.com' })
  return { ...ctx, root, member, other, signInAs }
}

describe('usersAuth', () => {
  test('info offers GitLab and the logout URL', () => {
    const { auth } = setup()
    expect(auth.info()).toEqual({
      provider: 'users',
      methods: [{ kind: 'oauth', id: 'gitlab', label: 'GitLab', url: '/api/auth/gitlab/login' }],
      logoutUrl: '/api/auth/logout',
    })
  })

  test('config errors are thrown at load', () => {
    const base = {
      store: memoryStore().users,
      sessionSecret: 'x'.repeat(32),
      origin,
      signIn: gitlabSignIn({ url: 'https://gitlab.com', clientId: 'i', clientSecret: 's' }),
    }
    expect(() => createUsersAuth({ ...base, origin: '' })).toThrow('origin')
    expect(() => createUsersAuth({ ...base, superAdmins: ['ok', 'not valid'] })).toThrow(
      'not valid',
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect(() => createUsersAuth({ ...base, manageRole: 'boss' as 'owner' })).toThrow('manageRole')
  })

  test('start names the GitLab and the super admin count', async () => {
    const { auth } = setup({ superAdmins: ['a', 'b'] })
    expect(await auth.start?.()).toEqual([
      'sign-in: GitLab https://gitlab.example.com, 2 super admins',
    ])
    auth.attach?.({ trackedRepos: async () => new Map(), forgeMatches: async () => false })
    expect((await auth.start?.())?.[1]).toContain('no panel forge serves')
  })

  test('logout clears the session; sessions expire', async () => {
    const { auth, gitlab, advance } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const browser = new Browser()
    await browser.signIn(auth)
    expect(await browser.principal(auth)).toBeDefined()
    expect((await browser.send(auth, 'POST', '/logout')).status).toBe(204)
    expect(await browser.principal(auth)).toBeUndefined()

    await browser.signIn(auth)
    advance(12 * 60 + 1)
    expect(await browser.principal(auth)).toBeUndefined()
  })

  test('cross-origin writes are rejected; unknown paths fall through; wrong methods 405', async () => {
    const { auth } = setup()
    const request = new Request(`${origin}/api/auth/logout`, {
      method: 'POST',
      headers: { origin: 'https://evil.example.com' },
    })
    expect((await auth.handle?.(request, '/logout', undefined))?.status).toBe(403)
    expect(
      await auth.handle?.(new Request(`${origin}/api/auth/nope`), '/nope', undefined),
    ).toBeUndefined()
    expect((await new Browser().send(auth, 'DELETE', '/logout')).status).toBe(405)
  })

  test('own account: needs a session, shows access, renames', async () => {
    const { auth, gitlab } = setup()
    expect((await new Browser().send(auth, 'GET', '/me')).status).toBe(401)
    gitlab.memberships = [
      { path: 'shapes/circle', level: 30 },
      { path: 'shapes/square', level: 10 },
    ]
    const browser = new Browser()
    await browser.signIn(auth)
    const me = await body<UserView & UserAccessView>(await browser.send(auth, 'GET', '/me'))
    expect(me).toMatchObject({
      role: 'member',
      gitlab: { id: '42', username: 'jdoe', webUrl: 'https://gitlab.example.com/jdoe' },
      access: { manage: 1, read: 1 },
      manageLevel: 30,
    })
    expect(me.repos.map((repo) => `${repo.path}:${repo.role}`)).toEqual([
      'shapes/circle:manage',
      'shapes/square:read',
    ])
    const renamed = await body<UserView>(
      await browser.send(auth, 'PATCH', '/me', { name: 'Jane D.' }),
    )
    expect(renamed.name).toBe('Jane D.')
  })
})

describe('admin api', () => {
  test('needs a signed-in caller and users:read', async () => {
    const { auth, member } = await people()
    expect((await new Browser().send(auth, 'GET', '/admin/users')).status).toBe(401)
    expect((await member.browser.send(auth, 'GET', '/admin/users')).status).toBe(403)
  })

  test('lists people with roles and access counts; the summary counts them', async () => {
    const { auth, root, store } = await people()
    await createUser({ store: store.users, actor: 'cli' }, { name: 'Agent', grants: viewerGrants })
    const { users } = await body<UserList>(await root.browser.send(auth, 'GET', '/admin/users'))
    expect(users.map((user) => [user.name, user.role, user.access.manage])).toEqual([
      ['Jane Doe', 'super-admin', 0],
      ['Jane Doe', 'member', 1],
      ['Jane Doe', 'member', 1],
      ['Agent', 'agent', 0],
    ])
    await store.kv!.set('access:sync:status', {
      at: '2026-10-29T11:00:00.000Z',
      repos: 3,
      users: 2,
      added: 1,
      removed: 0,
      failed: [],
      forgeMatched: true,
    })
    const summary = await body<PeopleSummary>(
      await root.browser.send(auth, 'GET', '/admin/summary'),
    )
    expect(summary).toMatchObject({
      total: 4,
      superAdmins: 1,
      admins: 0,
      members: 2,
      agents: 1,
      noAccess: 0,
    })
    expect(summary.lastSync?.repos).toBe(3)

    const member = users[1]!
    const access = await body<UserAccessView>(
      await root.browser.send(auth, 'GET', `/admin/users/${member.id}/access`),
    )
    expect(access.repos).toMatchObject([
      { forge: 'work', path: 'shapes/circle', role: 'manage', source: 'sign-in' },
    ])
  })

  test('only super admins promote and demote admins; sessions end', async () => {
    const { auth, root, member, other, store } = await people()
    const forbidden = await member.browser.send(
      auth,
      'PATCH',
      `/admin/users/${other.principal.id}`,
      { admin: true },
    )
    expect(forbidden.status).toBe(403)

    const promoted = await body<UserView>(
      await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, {
        admin: true,
      }),
    )
    expect(promoted.role).toBe('admin')
    expect(await member.browser.principal(auth)).toBeUndefined()
    expect((await store.users.getUser(member.principal.id))?.sessionVersion).toBe(2)

    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: false })
    expect((await store.users.getUser(member.principal.id))?.grants).toEqual([])
    expect((await store.users.getUser(member.principal.id))?.sessionVersion).toBe(3)
  })

  test('admins disable members but not admins, super admins or themselves', async () => {
    const { auth, root, member, other, store, signInAs } = await people()
    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: true })
    const admin = await signInAs({ id: '2', username: 'member', email: 'member@example.com' })

    const disabled = await admin.browser.send(auth, 'PATCH', `/admin/users/${other.principal.id}`, {
      disabled: true,
    })
    expect(disabled.status).toBe(200)
    expect(await other.browser.principal(auth)).toBeUndefined()
    expect(
      (
        await admin.browser.send(auth, 'PATCH', `/admin/users/${root.principal.id}`, {
          disabled: true,
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await root.browser.send(auth, 'PATCH', `/admin/users/${root.principal.id}`, {
          disabled: true,
        })
      ).status,
    ).toBe(403)
    expect(
      (await admin.browser.send(auth, 'PATCH', `/admin/users/${admin.principal.id}`, { name: 'x' }))
        .status,
    ).toBe(403)

    await root.browser.send(auth, 'PATCH', `/admin/users/${other.principal.id}`, {
      disabled: false,
      admin: true,
    })
    expect(
      (
        await admin.browser.send(auth, 'PATCH', `/admin/users/${other.principal.id}`, {
          disabled: true,
        })
      ).status,
    ).toBe(403)
    expect((await store.users.getUser(other.principal.id))?.disabled).toBe(false)
  })

  test('agents: admins create viewers, admin agents need a super admin; login links only for agents', async () => {
    const { auth, root, member, signInAs, advance } = await people()
    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: true })
    const admin = await signInAs({ id: '2', username: 'member', email: 'member@example.com' })

    expect(
      (await admin.browser.send(auth, 'POST', '/admin/users', { name: 'Bot', preset: 'admin' }))
        .status,
    ).toBe(403)
    const created = await body<LinkResponse>(
      await admin.browser.send(auth, 'POST', '/admin/users', { name: 'Bot', preset: 'viewer' }),
    )
    expect(created.user).toMatchObject({ role: 'agent', grants: viewerGrants })
    expect(created.link).toStartWith(`${origin}/api/auth/link/`)

    const agentBrowser = new Browser()
    const login = await agentBrowser.send(auth, 'GET', `/link/${tokenOf(created.link)}/login`)
    expect(login.headers.get('location')).toBe('/')
    expect((await agentBrowser.principal(auth))?.id).toBe(created.user.id)
    const reused = await new Browser().send(auth, 'GET', `/link/${tokenOf(created.link)}/login`)
    expect(reused.headers.get('location')).toBe('/?signin=link-used')

    const fresh = await body<LinkResponse>(
      await admin.browser.send(auth, 'POST', `/admin/users/${created.user.id}/login-link`, {
        ttl: '1h',
      }),
    )
    const racing = await Promise.all(
      [new Browser(), new Browser()].map((b) =>
        b.send(auth, 'GET', `/link/${tokenOf(fresh.link)}/login`),
      ),
    )
    expect(racing.map((r) => r.headers.get('location'))).toEqual(
      expect.arrayContaining(['/', '/?signin=link-used']),
    )
    const later = await body<LinkResponse>(
      await admin.browser.send(auth, 'POST', `/admin/users/${created.user.id}/login-link`, {
        ttl: '1h',
      }),
    )
    advance(61)
    const expired = await new Browser().send(auth, 'GET', `/link/${tokenOf(later.link)}/login`)
    expect(expired.headers.get('location')).toBe('/?signin=link-expired')

    expect(
      (await admin.browser.send(auth, 'POST', `/admin/users/${root.principal.id}/login-link`, {}))
        .status,
    ).toBe(409)
    expect(
      (
        await admin.browser.send(auth, 'PATCH', `/admin/users/${created.user.id}`, {
          preset: 'admin',
        })
      ).status,
    ).toBe(403)
    const upgraded = await body<UserView>(
      await root.browser.send(auth, 'PATCH', `/admin/users/${created.user.id}`, {
        preset: 'admin',
      }),
    )
    expect(upgraded.grants).toEqual(adminGrants)
    expect(await agentBrowser.principal(auth)).toBeUndefined()
    expect(
      (
        await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, {
          preset: 'viewer',
        })
      ).status,
    ).toBe(400)
  })
})

describe('operator api', () => {
  test('createUser makes agents, findUser resolves them, links refuse GitLab people', async () => {
    const { auth, store, gitlab } = setup()
    const manage = { store: store.users, audit: store.audit, actor: 'cli' }
    const agent = await createUser(manage, { name: 'Claude', grants: adminGrants })
    expect((await findUser(store.users, 'Claude'))?.id).toBe(agent.id)
    const { link } = await issueUserLink(manage, {
      user: agent,
      origin: `${origin}/`,
      ttlMs: 60_000,
    })
    expect(link).toStartWith(`${origin}/api/auth/link/`)
    const browser = new Browser()
    await browser.send(auth, 'GET', `/link/${tokenOf(link)}/login`)
    expect((await browser.principal(auth))?.grants).toEqual(adminGrants)
    expect((await store.audit.list()).events.map((event) => event.action)).toEqual(
      expect.arrayContaining(['user.created', 'user.link_issued', 'user.login']),
    )

    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const human = new Browser()
    await human.signIn(auth)
    const principal = (await human.principal(auth)) as Principal
    const user = (await store.users.getUser(principal.id))!
    expect(issueUserLink(manage, { user, origin, ttlMs: 60_000 })).rejects.toThrow('agent accounts')
  })

  test('a link issued before the account got a GitLab identity no longer signs in', async () => {
    const { auth, store } = setup()
    const manage = { store: store.users, actor: 'cli' }
    const agent = await createUser(manage, { name: 'Ann', grants: viewerGrants })
    const { link } = await issueUserLink(manage, { user: agent, origin, ttlMs: 60_000 })
    await store.users.putIdentity({ provider: 'gitlab', subject: '7', userId: agent.id })
    const browser = new Browser()
    const response = await browser.send(auth, 'GET', `/link/${tokenOf(link)}/login`)
    expect(response.headers.get('location')).toBe('/?signin=link-expired')
    expect(await browser.principal(auth)).toBeUndefined()
  })
})
