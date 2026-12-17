import type { Principal } from '@holtkeeper/access'
import type {
  AuthHost,
  AuthProvider,
  ForgeConnection,
  MembershipListing,
  OAuthSignIn,
  SignInIdentity,
  SignInMembership,
} from '@holtkeeper/auth'
import { memoryStore } from '@holtkeeper/store/memory'

import type { Context } from './context.ts'
import { createUsersAuth } from './provider.ts'
import type { SignInProgress } from './views.ts'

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
function fakeSignIn(writeAccess: boolean) {
  const state = {
    identity: person(),
    memberships: [] as SignInMembership[],
    fail: false,
    /** The membership listing throws. */
    listFail: false,
    /** The membership listing waits until this resolves (or its signal aborts). */
    gate: undefined as Promise<void> | undefined,
    /** Progress the listing reports before it answers. */
    progress: [] as { read: number; total?: number }[],
    lastFinish: undefined as Parameters<OAuthSignIn['finish']>[0] | undefined,
    lastListing: undefined as MembershipListing | undefined,
    issued: 0,
    released: 0,
    revoked: [] as string[],
    kept: [] as { userId: string; connection: ForgeConnection }[],
    /** Keeping a connection throws. */
    keepFail: false,
  }
  const signIn: OAuthSignIn = {
    id: 'gitlab',
    label: 'GitLab',
    url: 'https://gitlab.example.com',
    writeAccess,
    revoke: async (token) => {
      state.revoked.push(token)
    },
    authorizeUrl: ({ state: s, codeChallenge, redirectUri, access }) =>
      `https://gitlab.example.com/oauth/authorize?state=${s}&code_challenge=${codeChallenge}&redirect_uri=${encodeURIComponent(redirectUri)}${access ? `&access=${access}` : ''}`,
    async finish(input) {
      state.lastFinish = input
      if (state.fail) throw new Error('gitlab down')
      state.issued++
      const identity = state.identity
      return {
        identity,
        async memberships(listing = {}) {
          state.lastListing = listing
          for (const progress of state.progress) listing.onProgress?.(progress)
          if (state.gate) {
            const gate = state.gate
            await new Promise<void>((resolve, reject) => {
              listing.signal?.addEventListener('abort', () => reject(listing.signal?.reason))
              void gate.then(resolve)
            })
          }
          if (state.listFail) throw new Error('gitlab listing down')
          return state.memberships
        },
        async release() {
          state.released++
        },
        handOver: () => `token-${state.issued}`,
      }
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

  /** Runs the GitLab round trip up to the callback; returns the callback response. */
  async callback(auth: AuthProvider, returnTo?: string, sync = false) {
    const query = new URLSearchParams({
      ...(returnTo && { returnTo }),
      ...(sync && { sync: '1' }),
    }).toString()
    const start = await this.send(auth, 'GET', `/gitlab/login${query ? `?${query}` : ''}`)
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state')
    return this.send(auth, 'GET', `/gitlab/callback?code=c&state=${state}`)
  }

  /** The progress page's status poll. */
  async status(auth: AuthProvider) {
    return this.send(auth, 'GET', '/signin/status')
  }

  /**
   * The whole sign-in as the browser lives it: the callback, the background work it started and,
   * when it sends the browser to the progress page, the final status poll. Resolves with where
   * the browser ends up: the page to open, or `/?signin=<reason>`.
   */
  async signIn(auth: AuthProvider & { context: Context }, returnTo?: string, sync = false) {
    const callback = await this.callback(auth, returnTo, sync)
    const location = callback.headers.get('location') ?? ''
    await auth.context.background.idle()
    if (!location.startsWith('/signing-in')) return location
    const progress = await body<SignInProgress>(await this.status(auth))
    return progress.state === 'done' ? (progress.next ?? '/') : `/?signin=${progress.failure}`
  }
}

export function setup(
  options: {
    superAdmins?: string[]
    attach?: boolean
    timeoutSeconds?: number
    kv?: boolean
    writeAccess?: boolean
  } = {},
) {
  const store = memoryStore()
  let clock = new Date('2026-10-29T12:00:00.000Z')
  const { signIn, state } = fakeSignIn(options.writeAccess ?? false)
  const connectingHost: AuthHost = {
    ...host,
    async keepConnection(userId, connection) {
      if (state.keepFail) throw new Error('no store')
      state.kept.push({ userId, connection })
    },
  }
  const build = () =>
    createUsersAuth({
      store: store.users,
      audit: store.audit,
      ...(options.kv !== false && { kv: store.kv }),
      sessionSecret: secret,
      origin,
      signIn,
      superAdmins: options.superAdmins ?? ['root.admin'],
      ...(options.timeoutSeconds !== undefined && { signInTimeoutSeconds: options.timeoutSeconds }),
      now: () => clock,
    })
  const auth = build()
  if (options.attach !== false) auth.attach?.(connectingHost)
  return {
    store,
    auth,
    gitlab: state,
    /** Another process serving the same store, as a second web pod would. */
    peer: () => {
      const other = build()
      other.attach?.(connectingHost)
      return other
    },
    advance: (minutes: number) => {
      clock = new Date(clock.getTime() + minutes * 60_000)
    },
  }
}

export async function body<T>(response: Response): Promise<T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (await response.json()) as T
}
