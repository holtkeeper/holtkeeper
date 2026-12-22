import { type Principal, isManageRole, manageLevels } from '@holtkeeper/access'
import { type AuthHost, type AuthProvider, json } from '@holtkeeper/auth'
import { resolveSecret } from '@holtkeeper/forge'
import { z } from 'zod'

import { createAccess } from './access.ts'
import {
  createAgent,
  createAgentSchema,
  deleteAccount,
  deleteLegacyAccounts,
  listUsers,
  loginLink,
  loginLinkSchema,
  summarizeUsers,
  updateSchema,
  updateUser,
  userAccess,
} from './admin.ts'
import { finishConnect, startConnect } from './connect.ts'
import { type Context, auditLogger } from './context.ts'
import { signedCookie } from './cookies.ts'
import { HttpError, readBody } from './errors.ts'
import { consumeLink, openLink } from './links.ts'
import { accountView, renameSelf, renameSelfSchema, selfUser } from './me.ts'
import type { UsersAuthOptions } from './options.ts'
import { touchLastSeen } from './people.ts'
import { type Route, createRouter } from './router.ts'
import { background, runStore } from './runs.ts'
import { sessionUser, startSession } from './sessions.ts'
import { finishSignIn, signInStatus, startSignIn } from './signin.ts'
import type { UserList } from './views.ts'

const USERNAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

const withCookies = (response: Response, cookies: string[]) => {
  for (const cookie of cookies) response.headers.append('set-cookie', cookie)
  return response
}

const noContent = (...cookies: string[]) =>
  withCookies(new Response(null, { status: 204 }), cookies)

const redirect = (location: string, ...cookies: string[]) =>
  withCookies(new Response(null, { status: 302, headers: { location } }), cookies)

const signedIn = (principal: Principal | undefined) => {
  if (!principal) throw new HttpError(401, 'not signed in')
  return principal
}

function checkOptions(options: UsersAuthOptions) {
  if (!options.origin) throw new Error('usersAuth: origin (the public URL) is required')
  const invalid = (options.superAdmins ?? []).filter((name) => !USERNAME.test(name))
  if (invalid.length)
    throw new Error(`usersAuth: invalid super admin usernames: ${invalid.join(', ')}`)
  if (options.manageRole !== undefined && !isManageRole(options.manageRole))
    throw new Error(
      `usersAuth: unknown manageRole ${JSON.stringify(options.manageRole)}; use reporter, developer, maintainer or owner`,
    )
}

function buildContext(options: UsersAuthOptions): {
  ctx: Context
  attach: (host: AuthHost) => void
} {
  const url = new URL(options.origin)
  const now = options.now ?? (() => new Date())
  const secret = resolveSecret(options.sessionSecret)
  const secure = options.secureCookies ?? url.protocol === 'https:'
  const cookie = { secret, secure, now }
  const manageLevel = manageLevels[options.manageRole ?? 'developer']
  let host: AuthHost | undefined
  const ctx: Context = {
    store: options.store,
    ...(options.kv && { kv: options.kv }),
    origin: url.origin,
    now,
    sessions: signedCookie({
      ...cookie,
      name: 'hk_session',
      purpose: 'session',
      ttlSeconds: (options.sessionTtlHours ?? 12) * 3600,
      schema: z.object({ uid: z.string(), v: z.number() }),
    }),
    oauthFlows: signedCookie({
      ...cookie,
      name: 'hk_oauth',
      purpose: 'oauth',
      ttlSeconds: 600,
      schema: z.object({
        s: z.string(),
        v: z.string(),
        r: z.string(),
        f: z.boolean().optional(),
        c: z
          .object({
            uid: z.string(),
            a: z.enum(['read', 'write']),
            p: z.enum(['onboarding', 'acting']).optional(),
          })
          .optional(),
      }),
    }),
    pendingSignIns: signedCookie({
      ...cookie,
      name: 'hk_signin',
      purpose: 'signin',
      ttlSeconds: 15 * 60,
      schema: z.object({ id: z.string(), r: z.string() }),
    }),
    runs: runStore(options.kv),
    background: background(),
    freshMs: (options.membershipsFreshHours ?? 24) * 3_600_000,
    timeoutMs: (options.signInTimeoutSeconds ?? 180) * 1000,
    signIn: options.signIn,
    manageLevel,
    access: createAccess({
      store: options.store,
      ...(options.kv && { kv: options.kv }),
      provider: options.signIn.id,
      superAdmins: options.superAdmins ?? [],
      manageLevel,
      cacheMs: options.accessCacheMs ?? 30_000,
      now,
    }),
    host: () => host,
    ...auditLogger(options.audit, options.store, now),
  }
  return { ctx, attach: (next) => void (host = next) }
}

function routes(ctx: Context): Route<Principal | undefined>[] {
  const provider = ctx.signIn.id
  return [
    {
      method: 'GET',
      pattern: `/${provider}/login`,
      async handler(request) {
        const { location, cookie } = await startSignIn(ctx, new URL(request.url))
        return redirect(location, cookie)
      },
    },
    {
      method: 'GET',
      pattern: `/${provider}/connect`,
      async handler(request, _params, principal) {
        const user = await selfUser(ctx, principal)
        const { location, cookie } = await startConnect(ctx, user, new URL(request.url))
        return redirect(location, cookie)
      },
    },
    {
      method: 'GET',
      pattern: `/${provider}/callback`,
      async handler(request) {
        const connected = await finishConnect(ctx, request, new URL(request.url))
        if (connected) return redirect(connected, ctx.oauthFlows.clear())
        const result = await finishSignIn(ctx, request, new URL(request.url))
        if ('failure' in result)
          return redirect(`/?signin=${result.failure}`, ctx.oauthFlows.clear())
        if ('pending' in result)
          return redirect(
            `/signing-in?next=${encodeURIComponent(result.returnTo)}`,
            result.pending,
            ctx.oauthFlows.clear(),
          )
        return redirect(
          result.returnTo,
          await startSession(ctx, result.user),
          ctx.oauthFlows.clear(),
        )
      },
    },
    {
      method: 'GET',
      pattern: '/signin/status',
      async handler(request) {
        const { progress, cookies } = await signInStatus(ctx, request)
        return withCookies(json(progress, { headers: { 'cache-control': 'no-store' } }), cookies)
      },
    },
    {
      method: 'GET',
      pattern: '/link/:token/login',
      async handler(_request, { token = '' }) {
        const now = ctx.now()
        const opened = await openLink(ctx.store, token, now)
        if ('problem' in opened)
          return redirect(`/?signin=${opened.problem === 'used' ? 'link-used' : 'link-expired'}`)
        if (!(await consumeLink(ctx.store, opened.link, now))) return redirect('/?signin=link-used')
        await ctx.log(opened.user.id, 'user.login', opened.user.id, { method: 'link' })
        return redirect('/', await startSession(ctx, opened.user))
      },
    },
    {
      method: 'POST',
      pattern: '/logout',
      handler: async () => noContent(ctx.sessions.clear()),
    },
    {
      method: 'GET',
      pattern: '/me',
      handler: async (_request, _params, principal) =>
        json(await accountView(ctx, await selfUser(ctx, principal))),
    },
    {
      method: 'PATCH',
      pattern: '/me',
      async handler(request, _params, principal) {
        const user = await selfUser(ctx, principal)
        return json(await renameSelf(ctx, user, await readBody(request, renameSelfSchema)))
      },
    },
    {
      method: 'GET',
      pattern: '/admin/users',
      handler: async (_request, _params, principal) =>
        json({ users: await listUsers(ctx, signedIn(principal)) } satisfies UserList),
    },
    {
      method: 'POST',
      pattern: '/admin/users',
      async handler(request, _params, principal) {
        const caller = signedIn(principal)
        return json(await createAgent(ctx, caller, await readBody(request, createAgentSchema)), {
          status: 201,
        })
      },
    },
    {
      method: 'GET',
      pattern: '/admin/users/:id/access',
      handler: async (_request, { id = '' }, principal) =>
        json(await userAccess(ctx, signedIn(principal), id)),
    },
    {
      method: 'PATCH',
      pattern: '/admin/users/:id',
      async handler(request, { id = '' }, principal) {
        const caller = signedIn(principal)
        return json(await updateUser(ctx, caller, id, await readBody(request, updateSchema)))
      },
    },
    {
      method: 'DELETE',
      pattern: '/admin/users/:id',
      handler: async (_request, { id = '' }, principal) =>
        json(await deleteAccount(ctx, signedIn(principal), id)),
    },
    {
      method: 'DELETE',
      pattern: '/admin/legacy-users',
      handler: async (_request, _params, principal) =>
        json(await deleteLegacyAccounts(ctx, signedIn(principal))),
    },
    {
      method: 'POST',
      pattern: '/admin/users/:id/login-link',
      async handler(request, { id = '' }, principal) {
        const caller = signedIn(principal)
        const text = await request.text()
        const input = text
          ? await readBody(
              new Request(request.url, { method: 'POST', body: text }),
              loginLinkSchema,
            )
          : loginLinkSchema.parse({})
        return json(await loginLink(ctx, caller, id, input), { status: 201 })
      },
    },
    {
      method: 'GET',
      pattern: '/admin/summary',
      handler: async (_request, _params, principal) =>
        json(await summarizeUsers(ctx, signedIn(principal))),
    },
  ]
}

/** `usersAuth` with its context exposed, for tests. */
export function createUsersAuth(options: UsersAuthOptions): AuthProvider & { context: Context } {
  checkOptions(options)
  const { ctx, attach } = buildContext(options)
  const router = createRouter(routes(ctx))

  return {
    name: 'users',
    signIn: {
      provider: ctx.signIn.id,
      url: ctx.signIn.url,
      manageRole: options.manageRole ?? 'developer',
      ...(ctx.signIn.revoke && {
        connect: {
          path: `/api/auth/${ctx.signIn.id}/connect`,
          writeAccess: ctx.signIn.writeAccess === true,
          revoke: ctx.signIn.revoke,
          ...(ctx.signIn.refresh && { refresh: ctx.signIn.refresh }),
        },
      }),
    },
    accessChanged: (userId) => ctx.access.invalidate(userId),
    context: ctx,
    async authenticate(request) {
      const user = await sessionUser(ctx, request)
      if (!user) return undefined
      await touchLastSeen(ctx, user)
      return ctx.access.principalFor(user)
    },
    async principalFor(id) {
      const user = await ctx.store.getUser(id)
      return user && ctx.access.principalFor(user)
    },
    attach,
    async accountOf(id) {
      const user = await ctx.store.getUser(id)
      if (!user) return undefined
      const identity = (await ctx.store.listIdentities(id)).find(
        (each) => each.provider === ctx.signIn.id,
      )
      return {
        superAdmin: await ctx.access.isSuperAdmin(user),
        ...(identity?.username && {
          signIn: {
            provider: ctx.signIn.id,
            username: identity.username,
            webUrl: `${ctx.signIn.url}/${identity.username}`,
          },
        }),
      }
    },
    async handle(request, path, principal) {
      const sentFrom = request.headers.get('origin')
      if (
        request.method !== 'GET' &&
        request.method !== 'HEAD' &&
        sentFrom &&
        sentFrom !== ctx.origin
      )
        return json({ error: 'cross-origin request rejected' }, { status: 403 })
      return router(request, path, principal)
    },
    info: () => ({
      provider: 'users',
      methods: [
        {
          kind: 'oauth',
          id: ctx.signIn.id,
          label: ctx.signIn.label,
          url: `/api/auth/${ctx.signIn.id}/login`,
        },
      ],
      logoutUrl: '/api/auth/logout',
    }),
    async start() {
      const count = options.superAdmins?.length ?? 0
      const lines = [
        `sign-in: ${ctx.signIn.label} ${ctx.signIn.url}, ${count} super admin${count === 1 ? '' : 's'}`,
      ]
      const host = ctx.host()
      if (
        host?.forgeMatches &&
        !(await host.forgeMatches({ provider: ctx.signIn.id, url: ctx.signIn.url }))
      )
        lines.push(
          `sign-in: warning: no panel forge serves ${ctx.signIn.url}; only super admins can sign in until one is added`,
        )
      return lines
    },
  }
}

/**
 * Accounts that sign in through one OAuth provider (GitLab), plus agent accounts with login
 * links. Access is derived from the person's forge role per tracked repository; super admins
 * come from `superAdmins`. Endpoints live under `/api/auth/`; see the module docs.
 */
export const usersAuth = (options: UsersAuthOptions): AuthProvider => createUsersAuth(options)
