import { describe, expect, test } from 'bun:test'

import { Browser, person, setup } from './fixtures.ts'

async function signedIn(options: Parameters<typeof setup>[0] = {}) {
  const world = setup(options)
  world.gitlab.memberships = [{ path: 'shapes/circle', level: 30 }]
  const browser = new Browser()
  await browser.signIn(world.auth)
  const user = (await browser.principal(world.auth))?.id ?? ''
  const start = (query = '') =>
    browser.send(world.auth, 'GET', `/gitlab/connect?returnTo=/repos/add${query}`)
  const finish = async (response: Response, extra = 'code=c') => {
    const state = new URL(response.headers.get('location') ?? '').searchParams.get('state')
    const back = await browser.send(world.auth, 'GET', `/gitlab/callback?${extra}&state=${state}`)
    return back.headers.get('location')
  }
  return { ...world, browser, user, start, finish }
}

describe('connecting a GitLab account', () => {
  test('hands the token to the server and keeps the session', async () => {
    const { auth, browser, gitlab, store, user, start, finish } = await signedIn()
    const response = await start()
    expect(new URL(response.headers.get('location') ?? '').searchParams.get('access')).toBe('read')
    expect(await finish(response)).toBe('/repos/add')
    expect(gitlab.kept).toEqual([
      { userId: user, connection: { token: 'token-2', access: 'read' } },
    ])
    expect(gitlab.revoked).toEqual([])
    expect((await browser.principal(auth))?.id).toBe(user)
    expect((await store.audit.list()).events.map((event) => event.action)).toContain('user.connect')
  })

  test('write access needs the application to have it', async () => {
    expect((await (await signedIn()).start('&access=write')).status).toBe(409)
    const { gitlab, start, finish } = await signedIn({ writeAccess: true })
    await finish(await start('&access=write'))
    expect(gitlab.kept[0]?.connection.access).toBe('write')
  })

  test('another GitLab account, a refusal and a lost session connect nothing', async () => {
    const { browser, gitlab, start, finish } = await signedIn()
    gitlab.identity = person({ id: '77', username: 'other' })
    expect(await finish(await start())).toBe('/repos/add?connect=other-account')
    expect(gitlab.released).toBe(gitlab.issued)
    expect(await finish(await start(), 'error=access_denied')).toBe('/repos/add?connect=denied')
    const response = await start()
    browser.jar.delete('hk_session')
    expect(await finish(response)).toBe('/repos/add?connect=expired')
    expect(gitlab.kept).toEqual([])
  })

  test('a token the server cannot keep is revoked', async () => {
    const { gitlab, start, finish } = await signedIn()
    gitlab.keepFail = true
    expect(await finish(await start())).toBe('/repos/add?connect=failed')
    expect(gitlab.revoked).toEqual(['token-2'])
  })

  test('needs a signed-in person', async () => {
    const { auth } = setup()
    expect((await new Browser().send(auth, 'GET', '/gitlab/connect')).status).toBe(401)
  })
})
