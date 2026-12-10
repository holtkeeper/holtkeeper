import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { gitlabSignIn } from '@holtkeeper/auth-gitlab'
import type { User } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import { deleteAccount } from './admin.ts'
import { Browser, body, origin, person, setup } from './fixtures.ts'
import {
  accountKind,
  adminGrants,
  createUser,
  deleteUser,
  findUser,
  issueUserLink,
  viewerGrants,
} from './manage.ts'
import { createUsersAuth } from './provider.ts'
import type {
  DeleteResult,
  LinkResponse,
  PeopleSummary,
  UserAccessView,
  UserList,
  UserView,
} from './views.ts'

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

const legacyUser = (id: string, patch: Partial<User> = {}): User => ({
  id,
  name: `Old ${id}`,
  grants: [],
  disabled: false,
  sessionVersion: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  legacy: true,
  ...patch,
})

describe('deleting accounts', () => {
  test('admins delete an agent: sessions end, the host forgets it, the audit names it', async () => {
    const { auth, root, member, store, signInAs } = await people()
    const forgotten: string[] = []
    auth.attach?.({
      trackedRepos: async () => new Map(),
      forgeMatches: async () => true,
      forgetUser: async (id) => void forgotten.push(id),
    })
    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: true })
    const admin = await signInAs({ id: '2', username: 'member', email: 'member@example.com' })
    const created = await body<LinkResponse>(
      await admin.browser.send(auth, 'POST', '/admin/users', { name: 'Bot', preset: 'viewer' }),
    )
    const agent = new Browser()
    await agent.send(auth, 'GET', `/link/${tokenOf(created.link)}/login`)
    expect(await agent.principal(auth)).toBeDefined()

    const response = await admin.browser.send(auth, 'DELETE', `/admin/users/${created.user.id}`)
    expect(response.status).toBe(200)
    expect(await body<DeleteResult>(response)).toEqual({
      deleted: [{ id: created.user.id, name: 'Bot', kind: 'agent' }],
      skipped: [],
    })
    expect(await store.users.getUser(created.user.id)).toBeUndefined()
    expect(await agent.principal(auth)).toBeUndefined()
    expect(forgotten).toEqual([created.user.id])
    const event = (await store.audit.list({ action: 'user.deleted' })).events[0]
    expect(event).toMatchObject({
      actor: { id: admin.principal.id },
      target: { type: 'user', id: created.user.id },
      details: { name: 'Bot', kind: 'agent' },
    })
    expect(
      (await admin.browser.send(auth, 'DELETE', `/admin/users/${created.user.id}`)).status,
    ).toBe(404)
  })

  test('refuses members, oneself, super admins, and admins unless a super admin asks', async () => {
    const { auth, root, member, other, store, signInAs } = await people()
    expect(
      (await member.browser.send(auth, 'DELETE', `/admin/users/${other.principal.id}`)).status,
    ).toBe(403)
    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: true })
    const admin = await signInAs({ id: '2', username: 'member', email: 'member@example.com' })
    const refused = async (browser: Browser, id: string) => {
      const response = await browser.send(auth, 'DELETE', `/admin/users/${id}`)
      return [response.status, (await body<{ error: string }>(response)).error]
    }
    expect(await refused(admin.browser, admin.principal.id)).toEqual([
      403,
      'you may not delete your own account',
    ])
    expect(await refused(admin.browser, root.principal.id)).toEqual([
      403,
      'super admins come from the config file',
    ])
    expect(await refused(root.browser, root.principal.id)).toEqual([
      403,
      'you may not delete your own account',
    ])
    await root.browser.send(auth, 'PATCH', `/admin/users/${other.principal.id}`, { admin: true })
    expect(await refused(admin.browser, other.principal.id)).toEqual([
      403,
      'only super admins may delete admins',
    ])
    expect(
      (await root.browser.send(auth, 'DELETE', `/admin/users/${other.principal.id}`)).status,
    ).toBe(200)
    expect(await store.users.getUser(other.principal.id)).toBeUndefined()
    expect(await store.users.findIdentity('gitlab', '3')).toBeUndefined()
    expect(await store.users.listRepoAccess(other.principal.id)).toEqual([])
  })

  test('the last enabled admin stays', async () => {
    const { auth, root, member, store } = await people()
    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: true })
    const rootUser = (await store.users.getUser(root.principal.id))!
    await store.users.putUser({ ...rootUser, disabled: true })
    expect(deleteAccount(auth.context, root.principal, member.principal.id)).rejects.toThrow(
      'the last admin cannot be deleted',
    )
    expect(await store.users.getUser(member.principal.id)).toBeDefined()
  })

  test('legacy accounts read as such, cannot get links or roles, and go in bulk', async () => {
    const { auth, root, member, store, signInAs } = await people()
    await store.users.putUser(legacyUser('l1'))
    await store.users.putUser(legacyUser('l2', { grants: adminGrants }))
    await store.users.putUser(legacyUser('l3', { disabled: true }))
    await createUser({ store: store.users, actor: 'cli' }, { name: 'Agent', grants: viewerGrants })

    const { users } = await body<UserList>(await root.browser.send(auth, 'GET', '/admin/users'))
    expect(users.filter((user) => user.role === 'legacy').map((user) => user.id)).toEqual([
      'l1',
      'l2',
      'l3',
    ])
    const summary = await body<PeopleSummary>(
      await root.browser.send(auth, 'GET', '/admin/summary'),
    )
    expect(summary).toMatchObject({ legacy: 3, agents: 1 })
    expect((await root.browser.send(auth, 'POST', '/admin/users/l1/login-link', {})).status).toBe(
      409,
    )
    expect(
      (await root.browser.send(auth, 'PATCH', '/admin/users/l1', { admin: true })).status,
    ).toBe(400)
    expect(
      (await root.browser.send(auth, 'PATCH', '/admin/users/l1', { name: 'Older' })).status,
    ).toBe(200)

    await root.browser.send(auth, 'PATCH', `/admin/users/${member.principal.id}`, { admin: true })
    const admin = await signInAs({ id: '2', username: 'member', email: 'member@example.com' })
    const first = await body<DeleteResult>(
      await admin.browser.send(auth, 'DELETE', '/admin/legacy-users'),
    )
    expect(first.deleted.map((each) => [each.id, each.kind])).toEqual([
      ['l1', 'legacy'],
      ['l3', 'legacy'],
    ])
    expect(first.skipped).toEqual([
      { id: 'l2', name: 'Old l2', reason: 'only super admins may delete admins' },
    ])
    const second = await body<DeleteResult>(
      await root.browser.send(auth, 'DELETE', '/admin/legacy-users'),
    )
    expect(second).toEqual({ deleted: [{ id: 'l2', name: 'Old l2', kind: 'legacy' }], skipped: [] })
    const left = (await store.users.listUsers()).map((user) => user.name)
    expect(left).toContain('Agent')
    expect(left).toHaveLength(4)
    expect((await store.audit.list({ action: 'user.deleted' })).events).toHaveLength(3)
    expect((await member.browser.send(auth, 'DELETE', '/admin/legacy-users')).status).toBe(401)
  })

  test('a legacy account that signs in with GitLab is a person again', async () => {
    const { store, signInAs } = await people()
    await store.users.putUser(legacyUser('l1', { email: 'back@example.com' }))
    await signInAs({ id: '9', username: 'back', email: 'back@example.com' })
    const user = (await store.users.getUser('l1'))!
    expect(await accountKind(store.users, user)).toBe('gitlab')
    expect(user.legacy).toBeUndefined()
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

  test('deleteUser removes an account with its links and records the kind', async () => {
    const { store } = setup()
    const forgotten: string[] = []
    const manage = { store: store.users, audit: store.audit, actor: 'cli' }
    const agent = await createUser(manage, { name: 'Ann', grants: viewerGrants })
    const { link } = await issueUserLink(manage, { user: agent, origin, ttlMs: 60_000 })
    const kind = await deleteUser(
      { ...manage, forget: async (id) => void forgotten.push(id) },
      agent,
    )
    expect(kind).toBe('agent')
    expect(forgotten).toEqual([agent.id])
    expect(await store.users.getUser(agent.id)).toBeUndefined()
    expect(link).toContain('/link/')
    const event = (await store.audit.list({ action: 'user.deleted' })).events[0]
    expect(event).toMatchObject({ details: { name: 'Ann', kind: 'agent' }, actor: { id: 'cli' } })
  })

  test('login links refuse legacy accounts', async () => {
    const { store } = setup()
    const manage = { store: store.users, actor: 'cli' }
    const user: User = {
      id: 'old',
      name: 'Old',
      grants: [],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      legacy: true,
    }
    await store.users.putUser(user)
    expect(issueUserLink(manage, { user, origin, ttlMs: 60_000 })).rejects.toThrow('legacy account')
  })
})
