import { describe, expect, test } from 'bun:test'

import { Browser, body, person, setup } from './fixtures.ts'
import type { SignInProgress } from './views.ts'

const location = (response: Response) => response.headers.get('location') ?? ''

function gate() {
  const { promise, resolve } = Promise.withResolvers<void>()
  return { promise, open: () => resolve() }
}

const progressOf = async (browser: Browser, auth: Parameters<Browser['status']>[0]) =>
  body<SignInProgress>(await browser.status(auth))

describe('background sign-in', () => {
  test('the callback redirects to the progress page without waiting for memberships', async () => {
    const { auth, store, gitlab } = setup()
    gitlab.memberships = [
      { path: 'shapes/circle', level: 30 },
      { path: 'shapes/square', level: 10 },
      { path: 'other/untracked', level: 10 },
    ]
    gitlab.progress = [{ read: 120, total: 300 }]
    const waiting = gate()
    gitlab.gate = waiting.promise
    const browser = new Browser()

    const callback = await browser.callback(auth, '/repos?tab=open')
    expect(location(callback)).toBe('/signing-in?next=%2Frepos%3Ftab%3Dopen')
    expect(browser.jar.has('hk_signin')).toBe(true)
    expect(browser.jar.has('hk_session')).toBe(false)
    expect(await store.users.listUsers()).toEqual([])

    await Bun.sleep(0)
    expect(await progressOf(browser, auth)).toEqual({
      state: 'running',
      provider: 'GitLab',
      username: 'jdoe',
      step: 'reading',
      read: 120,
      total: 300,
    })
    expect(gitlab.released).toBe(0)

    waiting.open()
    await auth.context.background.idle()
    expect(gitlab.released).toBe(1)
    const done = await browser.status(auth)
    expect(await body<SignInProgress>(done)).toMatchObject({
      state: 'done',
      step: 'access',
      read: 120,
      tracked: 2,
      next: '/repos?tab=open',
    })
    expect(done.headers.get('cache-control')).toBe('no-store')
    expect(browser.jar.has('hk_signin')).toBe(false)
    const principal = await browser.principal(auth)
    expect(principal?.grants.map((grant) => grant.scope.repos)).toEqual([
      ['work:shapes/circle'],
      ['work:shapes/square'],
    ])
    const actions = (await store.audit.list()).events.map((event) => event.action)
    expect(actions).toEqual(expect.arrayContaining(['user.created', 'user.login']))
  })

  test('any process sharing the store answers the status', async () => {
    const { auth, gitlab, peer } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const browser = new Browser()
    await browser.callback(auth)
    await auth.context.background.idle()
    const other = peer()
    expect(await progressOf(browser, other)).toMatchObject({ state: 'done', next: '/' })
    expect(await browser.principal(other)).toBeDefined()
  })

  test('without a key-value store the process that ran it answers', async () => {
    const { auth, gitlab } = setup({ kv: false })
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    expect(await new Browser().signIn(auth, '/repos')).toBe('/repos')
  })

  test('only the browser that signed in sees its sign-in', async () => {
    const { auth, gitlab } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const waiting = gate()
    gitlab.gate = waiting.promise
    const jane = new Browser()
    await jane.callback(auth)

    const stranger = new Browser()
    expect((await stranger.status(auth)).status).toBe(401)
    stranger.jar.set('hk_signin', `${jane.jar.get('hk_signin')}x`)
    expect((await stranger.status(auth)).status).toBe(401)

    gitlab.identity = person({ id: '77', username: 'sam', email: 'sam@example.com' })
    const sam = new Browser()
    await sam.callback(auth)
    expect((await progressOf(sam, auth)).username).toBe('sam')
    expect((await progressOf(jane, auth)).username).toBe('jdoe')

    waiting.open()
    await auth.context.background.idle()
  })

  for (const kv of [true, false])
    test(`a finished run hands out its session once (${kv ? 'kv' : 'in process'})`, async () => {
      const { auth, gitlab } = setup({ kv })
      gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
      const browser = new Browser()
      await browser.callback(auth)
      await auth.context.background.idle()
      const captured = browser.jar.get('hk_signin') ?? ''

      const [first, second] = await Promise.all([browser.status(auth), browser.status(auth)])
      expect([first.status, second.status].toSorted((a, b) => a - b)).toEqual([200, 404])

      const replay = new Browser()
      replay.jar.set('hk_signin', captured)
      const again = await replay.status(auth)
      expect(again.status).toBe(404)
      expect(again.headers.getSetCookie().some((c) => c.startsWith('hk_session='))).toBe(false)
      expect(await replay.principal(auth)).toBeUndefined()
    })

  test('a person without tracked repositories waits, then is refused with nothing created', async () => {
    const { auth, store, gitlab } = setup()
    gitlab.memberships = [{ path: 'other/untracked', level: 50 }]
    const browser = new Browser()
    await browser.callback(auth)
    await auth.context.background.idle()
    expect(await progressOf(browser, auth)).toMatchObject({
      state: 'failed',
      failure: 'no-access',
      tracked: 0,
    })
    expect(browser.jar.has('hk_signin')).toBe(false)
    expect(browser.jar.has('hk_session')).toBe(false)
    expect(await store.users.listUsers()).toEqual([])
    expect(gitlab.released).toBe(1)
  })

  test('a failing listing fails the run and releases the token', async () => {
    const { auth, gitlab } = setup()
    gitlab.listFail = true
    const browser = new Browser()
    expect(await browser.signIn(auth)).toBe('/?signin=failed')
    expect(gitlab.released).toBe(1)
  })

  test('a listing past the deadline times out and releases the token', async () => {
    const { auth, gitlab } = setup({ timeoutSeconds: 0.02 })
    gitlab.gate = new Promise(() => {})
    const browser = new Browser()
    expect(await browser.signIn(auth)).toBe('/?signin=timeout')
    expect(gitlab.lastListing?.signal?.aborted).toBe(true)
    expect(gitlab.released).toBe(1)
  })

  test('a run whose heartbeat stopped is reported interrupted, one past its deadline timed out', async () => {
    const { auth, gitlab, advance } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    const waiting = gate()
    gitlab.gate = waiting.promise
    const first = new Browser()
    await first.callback(auth)
    const second = new Browser()
    await second.callback(auth)

    advance(1)
    expect(await progressOf(first, auth)).toMatchObject({
      state: 'failed',
      failure: 'interrupted',
    })
    expect(first.jar.has('hk_signin')).toBe(false)
    advance(3)
    expect(await progressOf(second, auth)).toMatchObject({ state: 'failed', failure: 'timeout' })

    waiting.open()
    await auth.context.background.idle()
    expect(gitlab.released).toBe(2)
  })

  test('blocked and disabled accounts release the token at once', async () => {
    const { auth, gitlab, store } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    await new Browser().signIn(auth)
    const id = (await store.users.findIdentity('gitlab', '42'))?.userId ?? ''
    await store.users.putUser({ ...(await store.users.getUser(id))!, disabled: true })
    expect(await new Browser().signIn(auth)).toBe('/?signin=disabled')
    gitlab.identity = person({ id: '8', bot: true })
    expect(await new Browser().signIn(auth)).toBe('/?signin=blocked')
    expect(gitlab.released).toBe(gitlab.issued)
  })
})

describe('returning sign-in', () => {
  test('fresh access enters at once and refreshes in the background', async () => {
    const { auth, gitlab, store } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    await new Browser().signIn(auth)
    const id = (await store.users.findIdentity('gitlab', '42'))?.userId ?? ''

    gitlab.memberships = [{ path: 'shapes/square', level: 30 }]
    const waiting = gate()
    gitlab.gate = waiting.promise
    const browser = new Browser()
    const callback = await browser.callback(auth, '/repos')
    expect(location(callback)).toBe('/repos')
    expect(browser.jar.has('hk_signin')).toBe(false)
    expect((await browser.principal(auth))?.id).toBe(id)
    expect((await store.users.listRepoAccess(id)).map((row) => row.path)).toEqual(['shapes/circle'])

    waiting.open()
    await auth.context.background.idle()
    expect((await store.users.listRepoAccess(id)).map((row) => row.path)).toEqual(['shapes/square'])
    expect(gitlab.released).toBe(gitlab.issued)
  })

  test('a failed refresh keeps the stored access', async () => {
    const { auth, gitlab, store } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    await new Browser().signIn(auth)
    const id = (await store.users.findIdentity('gitlab', '42'))?.userId ?? ''
    gitlab.listFail = true
    expect(await new Browser().signIn(auth)).toBe('/')
    expect((await store.users.listRepoAccess(id)).map((row) => row.path)).toEqual(['shapes/circle'])
    expect(gitlab.released).toBe(gitlab.issued)
  })

  test('stale access, or a sync asked for, goes through the progress page', async () => {
    const { auth, gitlab, advance } = setup()
    gitlab.memberships = [{ path: 'shapes/circle', level: 10 }]
    await new Browser().signIn(auth)
    expect(location(await new Browser().callback(auth, '/account/access', true))).toBe(
      '/signing-in?next=%2Faccount%2Faccess',
    )
    await auth.context.background.idle()
    advance(25 * 60)
    expect(location(await new Browser().callback(auth))).toBe('/signing-in?next=%2F')
    await auth.context.background.idle()
  })

  test('a super admin enters at once, without repositories', async () => {
    const { auth, gitlab } = setup()
    gitlab.identity = person({ id: '7', username: 'root.admin' })
    const waiting = gate()
    gitlab.gate = waiting.promise
    const browser = new Browser()
    expect(location(await browser.callback(auth))).toBe('/')
    expect((await browser.principal(auth))?.grants).toEqual([
      { scope: { all: true }, actions: ['*'] },
    ])
    waiting.open()
    await auth.context.background.idle()
  })
})
