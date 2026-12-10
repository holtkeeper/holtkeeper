import { describe, expect, test } from 'bun:test'

import { Browser, body, person, setup } from './fixtures.ts'
import { safeReturnTo } from './signin.ts'
import type { AccountView } from './views.ts'

const location = (response: Response) => response.headers.get('location')

describe('GitLab sign-in', () => {
  test('login redirects to GitLab with state, S256 challenge and the callback URI', async () => {
    const { auth } = setup()
    const browser = new Browser()
    const response = await browser.send(auth, 'GET', '/gitlab/login?returnTo=/account/access')
    expect(response.status).toBe(302)
    const url = new URL(location(response) ?? '')
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://keeper.example.com/api/auth/gitlab/callback',
    )
    expect(url.searchParams.get('state')).toHaveLength(43)
    expect(url.searchParams.get('code_challenge')).toHaveLength(43)
    expect(browser.jar.has('hk_oauth')).toBe(true)
  })

  test('an eligible new person is created, signed in and sent back', async () => {
    const { auth, store, gitlab } = setup()
    gitlab.memberships = [
      { path: 'shapes/circle', level: 30 },
      { path: 'shapes/square', level: 10 },
      { path: 'other/untracked', level: 50 },
    ]
    const browser = new Browser()
    expect(await browser.signIn(auth, '/account/access')).toBe('/account/access')
    expect(browser.jar.has('hk_oauth')).toBe(false)
    expect(browser.jar.has('hk_signin')).toBe(false)
    expect(gitlab.lastFinish).toMatchObject({ codeVerifier: expect.any(String) })
    expect(gitlab.lastListing).toMatchObject({ levels: [30] })
    expect(gitlab.released).toBe(gitlab.issued)

    const principal = await browser.principal(auth)
    expect(principal?.name).toBe('Jane Doe')
    expect(principal?.grants.map((grant) => grant.scope.repos)).toEqual([
      ['work:shapes/circle'],
      ['work:shapes/square'],
    ])
    const user = await store.users.getUser(principal?.id ?? '')
    expect(user).toMatchObject({ email: 'jane@example.com', grants: [], createdBy: 'gitlab' })
    expect(await store.users.findIdentity('gitlab', '42')).toMatchObject({
      userId: user?.id,
      username: 'jdoe',
      avatarUrl: 'https://gitlab.example.com/a.png',
    })
    expect((await store.users.listRepoAccess(user?.id ?? '')).map((row) => row.source)).toEqual([
      'sign-in',
      'sign-in',
    ])
    const actions = (await store.audit.list()).events.map((event) => event.action)
    expect(actions).toEqual(expect.arrayContaining(['user.created', 'user.login']))
  })

  test('a person without tracked repositories is refused and nothing is created', async () => {
    const { auth, store, gitlab } = setup()
    gitlab.memberships = [{ path: 'other/untracked', level: 50 }]
    const browser = new Browser()
    expect(await browser.signIn(auth)).toBe('/?signin=no-access')
    expect(await store.users.listUsers()).toEqual([])
    expect(browser.jar.has('hk_session')).toBe(false)
    const refused = (await store.audit.list()).events.find(
      (e) => e.action === 'user.signin_refused',
    )
    expect(refused).toMatchObject({
      outcome: 'denied',
      details: { reason: 'no-access', username: 'jdoe' },
    })
  })

  test('without a host nothing is tracked', async () => {
    const { auth, gitlab } = setup({ attach: false })
    gitlab.memberships = [{ path: 'shapes/circle', level: 30 }]
    expect(await new Browser().signIn(auth)).toBe('/?signin=no-access')
  })

  test('a super admin signs in without repositories and holds everything', async () => {
    const { auth, gitlab, store } = setup({ superAdmins: ['Root.Admin'] })
    gitlab.identity = person({ id: '7', username: 'root.admin', email: 'root@example.com' })
    const browser = new Browser()
    expect(await browser.signIn(auth)).toBe('/')
    const principal = await browser.principal(auth)
    expect(principal?.grants).toEqual([{ scope: { all: true }, actions: ['*'] }])
    expect(await store.kv!.get('auth:super-admin:root.admin')).toBe('7')
    const me = await body<AccountView>(await browser.send(auth, 'GET', '/me'))
    expect(me).toMatchObject({ role: 'super-admin', gitlab: { id: '7', username: 'root.admin' } })
  })

  test('a reused super admin username with another id gets no power and is audited', async () => {
    const { auth, gitlab, store } = setup()
    await store.kv!.set('auth:super-admin:root.admin', '7')
    gitlab.identity = person({ id: '99', username: 'root.admin', email: 'other@example.com' })
    expect(await new Browser().signIn(auth)).toBe('/?signin=no-access')
    const actions = (await store.audit.list()).events.map((event) => event.action)
    expect(actions).toContain('user.super_admin_mismatch')

    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const browser = new Browser()
    await browser.signIn(auth)
    const principal = await browser.principal(auth)
    expect(principal?.grants.some((grant) => grant.scope.all)).toBe(false)
  })

  test('the first sign-in links an identity-less user with the same email', async () => {
    const { auth, gitlab, store } = setup()
    await store.users.putUser({
      id: 'old',
      name: 'Jane (old)',
      email: 'JANE@example.com',
      grants: [{ scope: { all: true }, actions: ['*'] }],
      disabled: false,
      sessionVersion: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    const browser = new Browser()
    expect(await browser.signIn(auth)).toBe('/')
    expect((await browser.principal(auth))?.id).toBe('old')
    expect((await store.users.findIdentity('gitlab', '42'))?.userId).toBe('old')
    const linked = (await store.audit.list()).events.find((e) => e.action === 'user.linked')
    expect(linked?.details).toMatchObject({ via: 'email' })

    gitlab.identity = person({ id: '43', username: 'impostor' })
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const other = new Browser()
    await other.signIn(auth)
    const principal = await other.principal(auth)
    expect(principal?.id).not.toBe('old')
  })

  test('disabled users are refused', async () => {
    const { auth, gitlab, store } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const browser = new Browser()
    await browser.signIn(auth)
    const id = (await browser.principal(auth))?.id ?? ''
    const user = await store.users.getUser(id)
    await store.users.putUser({ ...user!, disabled: true })
    expect(await new Browser().signIn(auth)).toBe('/?signin=disabled')
  })

  test('blocked and bot accounts are refused', async () => {
    const { auth, gitlab } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    gitlab.identity = person({ active: false })
    expect(await new Browser().signIn(auth)).toBe('/?signin=blocked')
    gitlab.identity = person({ bot: true })
    expect(await new Browser().signIn(auth)).toBe('/?signin=blocked')
  })

  test('a later sign-in refreshes the username, avatar and access rows', async () => {
    const { auth, gitlab, store } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const first = new Browser()
    await first.signIn(auth)
    const id = (await first.principal(auth))?.id ?? ''

    gitlab.identity = person({ username: 'jane.d', avatarUrl: 'https://gitlab.example.com/b.png' })
    gitlab.memberships = [{ path: 'shapes/square', level: 30 }]
    await new Browser().signIn(auth)
    expect(await store.users.findIdentity('gitlab', '42')).toMatchObject({
      username: 'jane.d',
      avatarUrl: 'https://gitlab.example.com/b.png',
    })
    expect((await store.users.listRepoAccess(id)).map((row) => `${row.path}:${row.level}`)).toEqual(
      ['shapes/square:30'],
    )
    expect((await first.principal(auth))?.id).toBe(id)
  })

  test('losing access clears the rows of the known user', async () => {
    const { auth, gitlab, store } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const browser = new Browser()
    await browser.signIn(auth)
    const id = (await browser.principal(auth))?.id ?? ''
    gitlab.memberships = []
    const again = new Browser()
    expect(await again.signIn(auth)).toBe('/')
    expect(await store.users.listRepoAccess(id)).toEqual([])
    expect(await again.principal(auth)).toBeUndefined()

    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    await new Browser().signIn(auth)
    gitlab.memberships = []
    expect(await new Browser().signIn(auth, '/', true)).toBe('/?signin=no-access')
    expect(await store.users.listRepoAccess(id)).toEqual([])
  })

  test('a callback without the flow cookie or with another state is expired', async () => {
    const { auth } = setup()
    const response = await new Browser().send(auth, 'GET', '/gitlab/callback?code=c&state=x')
    expect(location(response)).toBe('/?signin=expired')

    const browser = new Browser()
    await browser.send(auth, 'GET', '/gitlab/login')
    expect(location(await browser.send(auth, 'GET', '/gitlab/callback?code=c&state=wrong'))).toBe(
      '/?signin=expired',
    )
  })

  test('the flow cookie expires after ten minutes', async () => {
    const { auth, advance } = setup()
    const browser = new Browser()
    const start = await browser.send(auth, 'GET', '/gitlab/login')
    const state = new URL(location(start) ?? '').searchParams.get('state')
    advance(11)
    expect(
      location(await browser.send(auth, 'GET', `/gitlab/callback?code=c&state=${state}`)),
    ).toBe('/?signin=expired')
  })

  test('a cancelled consent is denied, provider errors fail', async () => {
    const { auth, gitlab } = setup()
    const browser = new Browser()
    expect(location(await browser.send(auth, 'GET', '/gitlab/callback?error=access_denied'))).toBe(
      '/?signin=denied',
    )
    expect(location(await browser.send(auth, 'GET', '/gitlab/callback?error=server_error'))).toBe(
      '/?signin=failed',
    )
    gitlab.fail = true
    expect(await new Browser().signIn(auth)).toBe('/?signin=failed')
  })
})

describe('safeReturnTo', () => {
  test('keeps same-origin paths only', () => {
    expect(safeReturnTo('/account/access?tab=1#x')).toBe('/account/access?tab=1#x')
    expect(safeReturnTo(null)).toBe('/')
    expect(safeReturnTo('')).toBe('/')
    expect(safeReturnTo('https://evil.example.com/')).toBe('/')
    expect(safeReturnTo('//evil.example.com/')).toBe('/')
    expect(safeReturnTo('/\\evil.example.com')).toBe('/')
    expect(safeReturnTo('relative')).toBe('/')
    expect(safeReturnTo('/.//evil.example.com')).toBe('/')
    expect(safeReturnTo('/%2e//evil.example.com')).toBe('/')
    expect(safeReturnTo('/a/..//evil.example.com')).toBe('/')
  })
})
