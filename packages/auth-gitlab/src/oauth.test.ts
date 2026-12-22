import { describe, expect, test } from 'bun:test'

import { GitLabSignInError } from './errors.ts'
import { gitlabSignIn } from './oauth.ts'

interface Call {
  url: string
  method: string
  body: string
  auth: string | null
}

function fakeGitLab(routes: (url: URL, call: Call) => Response | undefined) {
  const calls: Call[] = []
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const headers = new Headers(init?.headers)
    const call = {
      url: url.pathname + url.search,
      method: init?.method ?? 'GET',
      body: init?.body instanceof URLSearchParams ? init.body.toString() : '',
      auth: headers.get('authorization'),
    }
    calls.push(call)
    return routes(url, call) ?? new Response('missing', { status: 404 })
  }) as typeof fetch
  return { calls, fetcher }
}

const user = {
  id: 42,
  username: 'jdoe',
  name: 'Jane Doe',
  email: 'jane@example.com',
  confirmed_at: '2026-01-01T00:00:00Z',
  state: 'active',
  bot: false,
  avatar_url: 'https://forge.example.com/a.png',
  web_url: 'https://forge.example.com/jdoe',
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', ...headers },
  })

function standardRoutes(overrides: { user?: object; token?: Response } = {}) {
  return (url: URL) => {
    if (url.pathname === '/oauth/token') return overrides.token ?? json({ access_token: 'tok' })
    if (url.pathname === '/oauth/revoke') return new Response('{}')
    if (url.pathname === '/api/v4/user') return json({ ...user, ...overrides.user })
    if (url.pathname === '/api/v4/projects') {
      const level = url.searchParams.get('min_access_level')
      const page = url.searchParams.get('page')
      if (level === '10' && page === '1')
        return json(
          [{ path_with_namespace: 'shapes/circle' }, { path_with_namespace: 'shapes/square' }],
          {
            'x-next-page': '2',
          },
        )
      if (level === '10' && page === '2') return json([{ path_with_namespace: 'shapes/line' }])
      if (level === '30') return json([{ path_with_namespace: 'shapes/square' }])
    }
    return undefined
  }
}

const finishInput = {
  code: 'c',
  codeVerifier: 'v',
  redirectUri: 'https://hk.example.com/api/auth/gitlab/callback',
}

describe('gitlabSignIn', () => {
  test('authorize URL carries scopes, S256 challenge, redirect URI and state', () => {
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com/',
      clientId: 'id',
      clientSecret: 's',
    })
    const url = new URL(
      signIn.authorizeUrl({
        state: 'st',
        codeChallenge: 'ch',
        redirectUri: finishInput.redirectUri,
      }),
    )
    expect(url.origin + url.pathname).toBe('https://forge.example.com/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'id',
      redirect_uri: finishInput.redirectUri,
      response_type: 'code',
      scope: 'read_user read_api',
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    })
    expect(signIn.label).toBe('GitLab (forge.example.com)')
    expect(
      gitlabSignIn({ url: 'https://gitlab.com', clientId: 'i', clientSecret: 's' }).label,
    ).toBe('GitLab')
  })

  test('write access asks for the api scope', () => {
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      writeAccess: true,
    })
    const scope = (access: 'read' | 'write') =>
      new URL(
        signIn.authorizeUrl({
          state: 'st',
          codeChallenge: 'ch',
          redirectUri: finishInput.redirectUri,
          access,
        }),
      ).searchParams.get('scope')
    expect(signIn.writeAccess).toBe(true)
    expect(scope('read')).toBe('read_user read_api')
    expect(scope('write')).toBe('read_user api')
  })

  test('a token handed over outlives release and is revoked by whoever took it', async () => {
    const { calls, fetcher } = fakeGitLab(standardRoutes())
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
    })
    const result = await signIn.finish(finishInput)
    expect(result.handOver?.()).toBe('tok')
    expect(result.handOver?.()).toBeUndefined()
    await result.release()
    const revoked = () => calls.filter((c) => c.url === '/oauth/revoke').length
    expect(revoked()).toBe(0)
    await signIn.revoke?.('tok')
    expect(revoked()).toBe(1)
  })

  test('handOverTokens keeps refresh token and refresh exchanges it for a new bundle', async () => {
    const { calls, fetcher } = fakeGitLab((url) => {
      if (url.pathname === '/oauth/token') {
        return json({ access_token: 'tok-new', refresh_token: 'ref-new', expires_in: 7200 })
      }
      if (url.pathname === '/api/v4/user') return json(user)
      return undefined
    })
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      writeAccess: true,
      fetch: fetcher,
    })
    const result = await signIn.finish(finishInput)
    const bundle = result.handOverTokens?.()
    expect(bundle).toEqual({ token: 'tok-new', refreshToken: 'ref-new', expiresIn: 7200 })
    expect(result.handOverTokens?.()).toBeUndefined()
    await result.release()

    const refreshed = await signIn.refresh?.('ref-new')
    expect(refreshed).toEqual({ token: 'tok-new', refreshToken: 'ref-new', expiresIn: 7200 })
    const refreshCall = calls.at(-1)
    expect(refreshCall?.url).toBe('/oauth/token')
    expect(refreshCall?.body).toContain('grant_type=refresh_token')
    expect(refreshCall?.body).toContain('refresh_token=ref-new')
  })

  test('finish reads only the user; memberships come later in two passes, then release revokes', async () => {
    const { calls, fetcher } = fakeGitLab(standardRoutes())
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
    })
    const result = await signIn.finish(finishInput)
    expect(calls.map((c) => c.url)).toEqual(['/oauth/token', '/api/v4/user'])
    const progress: { read: number; total?: number }[] = []
    const found = await result.memberships({
      levels: [30],
      onProgress: (p) => progress.push(p),
    })
    await result.release()
    await result.release()
    expect(result.identity).toEqual({
      provider: 'gitlab',
      id: '42',
      username: 'jdoe',
      name: 'Jane Doe',
      email: 'jane@example.com',
      avatarUrl: 'https://forge.example.com/a.png',
      webUrl: 'https://forge.example.com/jdoe',
      active: true,
      bot: false,
    })
    expect(found.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'shapes/circle', level: 10 },
      { path: 'shapes/line', level: 10 },
      { path: 'shapes/square', level: 30 },
    ])
    const token = new URLSearchParams(calls[0]!.body)
    expect(calls[0]!.method).toBe('POST')
    expect(Object.fromEntries(token)).toEqual({
      client_id: 'id',
      client_secret: 's',
      code: 'c',
      grant_type: 'authorization_code',
      redirect_uri: finishInput.redirectUri,
      code_verifier: 'v',
    })
    expect(
      calls.filter((c) => c.url.startsWith('/api/')).every((c) => c.auth === 'Bearer tok'),
    ).toBe(true)
    expect(calls.at(-1)?.url).toBe('/oauth/revoke')
    expect(calls.filter((c) => c.url === '/oauth/revoke')).toHaveLength(1)
    expect(new URLSearchParams(calls.at(-1)!.body).get('token')).toBe('tok')
    expect(progress.map((p) => p.read).at(-1)).toBe(3)
    expect(progress.map((p) => p.read)).toEqual(
      progress.map((p) => p.read).toSorted((a, b) => a - b),
    )
    const late = await result.memberships().catch((error: unknown) => error)
    expect(String(late)).toContain('already released')
  })

  test('progress carries the guest listing total and an aborted listing rejects', async () => {
    const { fetcher } = fakeGitLab((url) => {
      if (url.pathname === '/oauth/token') return json({ access_token: 'tok' })
      if (url.pathname === '/api/v4/user') return json(user)
      if (url.pathname === '/api/v4/projects') {
        const page = Number(url.searchParams.get('page'))
        return json([{ path_with_namespace: `shapes/p${page}` }], {
          'x-total': '3',
          'x-total-pages': '3',
        })
      }
      return new Response('{}')
    })
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
    })
    const result = await signIn.finish(finishInput)
    const progress: { read: number; total?: number }[] = []
    await result.memberships({ onProgress: (p) => progress.push(p) })
    expect(progress.at(-1)).toEqual({ read: 3, total: 3 })

    const stopping = new AbortController()
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.pathname !== '/api/v4/projects') return fetcher(input, init)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    }) as typeof fetch
    const aborted = await gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: slow,
    }).finish(finishInput)
    const listing = aborted.memberships({ signal: stopping.signal })
    stopping.abort(new Error('too slow'))
    expect(String(await listing.catch((error: unknown) => error))).toContain('too slow')
    await aborted.release()
  })

  test('inactive and bot users are flagged and skip the membership listing', async () => {
    const { calls, fetcher } = fakeGitLab(standardRoutes({ user: { state: 'blocked', bot: true } }))
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
    })
    const result = await signIn.finish(finishInput)
    expect(result.identity).toMatchObject({ active: false, bot: true })
    expect(await result.memberships()).toEqual([])
    expect(calls.some((c) => c.url.startsWith('/api/v4/projects'))).toBe(false)
  })

  test('an unconfirmed email is left out', async () => {
    const { fetcher } = fakeGitLab(standardRoutes({ user: { confirmed_at: null } }))
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
    })
    expect((await signIn.finish(finishInput)).identity.email).toBeUndefined()
  })

  test('stops at the page cap with a warning', async () => {
    const warnings: string[] = []
    const { calls, fetcher } = fakeGitLab((url) => {
      if (url.pathname === '/oauth/token') return json({ access_token: 'tok' })
      if (url.pathname === '/api/v4/user') return json(user)
      if (url.pathname === '/api/v4/projects') {
        const page = Number(url.searchParams.get('page'))
        return json([{ path_with_namespace: `shapes/p${page}` }], {
          'x-next-page': String(page + 1),
        })
      }
      return new Response('{}')
    })
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
      maxPages: 3,
      warn: (message) => warnings.push(message),
    })
    const result = await signIn.finish(finishInput)
    expect(await result.memberships()).toHaveLength(3)
    expect(calls.filter((c) => c.url.startsWith('/api/v4/projects'))).toHaveLength(3)
    expect(warnings).toHaveLength(1)
  })

  test('client id and secret may be env() references', async () => {
    process.env.HK_TEST_GITLAB_ID = 'app-id'
    process.env.HK_TEST_GITLAB_SECRET = 'app-secret'
    const { calls, fetcher } = fakeGitLab(standardRoutes())
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: { env: 'HK_TEST_GITLAB_ID' },
      clientSecret: { env: 'HK_TEST_GITLAB_SECRET' },
      fetch: fetcher,
    })
    const url = new URL(signIn.authorizeUrl({ state: 's', codeChallenge: 'c', redirectUri: 'r' }))
    expect(url.searchParams.get('client_id')).toBe('app-id')
    await (await signIn.finish(finishInput)).release()
    expect(calls[0]?.body).toContain('client_id=app-id')
    expect(calls[0]?.body).toContain('client_secret=app-secret')
    expect(() =>
      gitlabSignIn({
        url: 'https://x.example',
        clientId: { env: 'HK_TEST_UNSET' },
        clientSecret: 's',
      }),
    ).toThrow('HK_TEST_UNSET')
  })

  test('loads counted pages and levels side by side, capped with a warning', async () => {
    const warnings: string[] = []
    let open = 0
    let peak = 0
    const { calls, fetcher } = fakeGitLab((url) => {
      if (url.pathname === '/oauth/token') return json({ access_token: 'tok' })
      if (url.pathname === '/api/v4/user') return json(user)
      return undefined
    })
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.pathname !== '/api/v4/projects') return fetcher(input, init)
      calls.push({ url: url.pathname + url.search, method: 'GET', body: '', auth: null })
      open++
      peak = Math.max(peak, open)
      await Bun.sleep(5)
      open--
      const level = url.searchParams.get('min_access_level')
      const page = url.searchParams.get('page')
      return json([{ path_with_namespace: `shapes/l${level}p${page}` }], { 'x-total-pages': '12' })
    }) as typeof fetch
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: slow,
      maxPages: 10,
      warn: (message) => warnings.push(message),
    })
    const found = await (await signIn.finish(finishInput)).memberships({ levels: [30] })
    expect(calls.filter((c) => c.url.startsWith('/api/v4/projects'))).toHaveLength(20)
    expect(found).toHaveLength(20)
    expect(found).toContainEqual({ path: 'shapes/l30p10', level: 30 })
    expect(peak).toBeGreaterThan(2)
    expect(warnings).toHaveLength(2)
  })

  test('revoke failures are ignored', async () => {
    const { fetcher } = fakeGitLab((url, call) => {
      if (call.url === '/oauth/revoke') throw new Error('network down')
      return standardRoutes()(url)
    })
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: fetcher,
    })
    const result = await signIn.finish(finishInput)
    expect(result.identity.id).toBe('42')
    expect(await result.release()).toBeUndefined()
  })

  test('non-2xx answers throw a typed error', async () => {
    const tokenFails = fakeGitLab(standardRoutes({ token: new Response('no', { status: 401 }) }))
    const signIn = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: tokenFails.fetcher,
    })
    const error = await signIn.finish(finishInput).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GitLabSignInError)
    expect((error as GitLabSignInError).status).toBe(401)

    const userFails = fakeGitLab((url) =>
      url.pathname === '/api/v4/user'
        ? new Response('down', { status: 502 })
        : standardRoutes()(url),
    )
    const again = gitlabSignIn({
      url: 'https://forge.example.com',
      clientId: 'id',
      clientSecret: 's',
      fetch: userFails.fetcher,
    })
    expect(
      await again.finish(finishInput).catch((e: unknown) => (e as GitLabSignInError).status),
    ).toBe(502)
    expect(userFails.calls.at(-1)?.url).toBe('/oauth/revoke')
  })
})
