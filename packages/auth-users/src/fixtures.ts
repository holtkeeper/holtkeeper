import type { Principal } from '@holtkeeper/access'
import type {
  AuthHost,
  AuthProvider,
  OAuthSignIn,
  SignInIdentity,
  SignInMembership,
} from '@holtkeeper/auth'
import { memoryStore } from '@holtkeeper/store/memory'

import { createUsersAuth } from './provider.ts'

export const origin = 'https://keeper.example.com'
const secret = 'x'.repeat(32)

export const person = (patch: Partial<SignInIdentity> = {}): SignInIdentity => ({
  provider: 'gitlab',
  id: '42',
  username: 'jdoe',
  name: 'Jane Doe',
  email: 'jane@example.com',
  avatarUrl: 'https://gitlab.example.com/a.png',
  active: true,
  bot: false,
  ...patch,
})

/** An `OAuthSignIn` that answers with whatever the test sets. */
function fakeSignIn() {
  const state = {
    identity: person(),
    memberships: [] as SignInMembership[],
    fail: false,
    lastFinish: undefined as Parameters<OAuthSignIn['finish']>[0] | undefined,
  }
  const signIn: OAuthSignIn = {
    id: 'gitlab',
    label: 'GitLab',
    url: 'https://gitlab.example.com',
    authorizeUrl: ({ state: s, codeChallenge, redirectUri }) =>
      `https://gitlab.example.com/oauth/authorize?state=${s}&code_challenge=${codeChallenge}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    async finish(input) {
      state.lastFinish = input
      if (state.fail) throw new Error('gitlab down')
      return { identity: state.identity, memberships: state.memberships }
    },
  }
  return { signIn, state }
}

/** Tracks every path under `shapes/` on the `work` forge. */
const host: AuthHost = {
  async trackedRepos(_signIn, paths) {
    return new Map(
      paths
        .filter((path) => path.startsWith('shapes/'))
        .map((path) => [path, [{ forge: 'work', path }]]),
    )
  },
  forgeMatches: async () => true,
}

export class Browser {
  jar = new Map<string, string>()

  cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  async send(
    auth: AuthProvider,
    method: string,
    path: string,
    payload?: unknown,
    principal?: Principal,
  ) {
    const headers: Record<string, string> = { cookie: this.cookie() }
    if (payload !== undefined) headers['content-type'] = 'application/json'
    const request = new Request(`${origin}/api/auth${path}`, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    const response = await auth.handle?.(
      request,
      path.split('?')[0] ?? path,
      principal ?? (await auth.authenticate(request)),
    )
    if (!response) throw new Error(`no route for ${method} ${path}`)
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';')
      const [name = '', ...value] = pair.split('=')
      if (cookie.includes('Max-Age=0')) this.jar.delete(name)
      else this.jar.set(name, value.join('='))
    }
    return response
  }

  async principal(auth: AuthProvider) {
    return auth.authenticate(new Request(origin, { headers: { cookie: this.cookie() } }))
  }

  /** Runs the whole GitLab round trip; returns the callback response. */
  async signIn(auth: AuthProvider, returnTo?: string) {
    const start = await this.send(
      auth,
      'GET',
      `/gitlab/login${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`,
    )
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state')
    return this.send(auth, 'GET', `/gitlab/callback?code=c&state=${state}`)
  }
}

export function setup(options: { superAdmins?: string[]; attach?: boolean } = {}) {
  const store = memoryStore()
  let clock = new Date('2026-10-29T12:00:00.000Z')
  const { signIn, state } = fakeSignIn()
  const auth = createUsersAuth({
    store: store.users,
    audit: store.audit,
    kv: store.kv,
    sessionSecret: secret,
    origin,
    signIn,
    superAdmins: options.superAdmins ?? ['root.admin'],
    now: () => clock,
  })
  if (options.attach !== false) auth.attach?.(host)
  return {
    store,
    auth,
    gitlab: state,
    advance: (minutes: number) => {
      clock = new Date(clock.getTime() + minutes * 60_000)
    },
  }
}

export async function body<T>(response: Response): Promise<T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (await response.json()) as T
}
