import { safeEqual } from '@holtkeeper/auth'
import type { SignInIdentity, SignInMembership } from '@holtkeeper/auth'
import type { RepoAccess, User } from '@holtkeeper/store'

import { hasAdminGrant } from './access.ts'
import type { Context } from './context.ts'
import { randomToken, toBase64Url } from './tokens.ts'

/** Why a sign-in ended without a session; the web UI reads it from `/?signin=<reason>`. */
type SignInFailure = 'denied' | 'expired' | 'no-access' | 'disabled' | 'blocked' | 'failed'

/** A same-origin path to go back to after sign-in; anything else becomes `/`. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/'
  try {
    const url = new URL(value, 'http://holtkeeper.invalid')
    const out = `${url.pathname}${url.search}${url.hash}`
    return url.origin === 'http://holtkeeper.invalid' &&
      out.startsWith('/') &&
      !out.startsWith('//') &&
      !out.includes('\\')
      ? out
      : '/'
  } catch {
    return '/'
  }
}

const redirectUri = (ctx: Context) => `${ctx.origin}/api/auth/${ctx.signIn.id}/callback`

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return toBase64Url(new Uint8Array(digest))
}

/** The provider's authorize URL and the flow cookie binding state, verifier and return path. */
export async function startSignIn(
  ctx: Context,
  url: URL,
): Promise<{ location: string; cookie: string }> {
  const state = randomToken()
  const verifier = randomToken()
  const cookie = await ctx.oauthFlows.issue({
    s: state,
    v: verifier,
    r: safeReturnTo(url.searchParams.get('returnTo')),
  })
  const location = ctx.signIn.authorizeUrl({
    state,
    codeChallenge: await challengeOf(verifier),
    redirectUri: redirectUri(ctx),
  })
  return { location, cookie }
}

/** The outcome of a callback: a signed-in user with where to go, or why not. */
export type CallbackResult = { user: User; returnTo: string } | { failure: SignInFailure }

/** Checks the flow cookie and state, finishes the OAuth exchange and signs the person in. */
export async function finishSignIn(
  ctx: Context,
  request: Request,
  url: URL,
): Promise<CallbackResult> {
  const error = url.searchParams.get('error')
  if (error) return { failure: error === 'access_denied' ? 'denied' : 'failed' }
  const flow = await ctx.oauthFlows.read(request)
  const state = url.searchParams.get('state') ?? ''
  const code = url.searchParams.get('code')
  if (!flow || !code || !safeEqual(flow.s, state)) return { failure: 'expired' }
  let finished: Awaited<ReturnType<Context['signIn']['finish']>>
  try {
    finished = await ctx.signIn.finish({
      code,
      codeVerifier: flow.v,
      redirectUri: redirectUri(ctx),
      levels: [ctx.manageLevel],
    })
  } catch (failure) {
    console.warn(
      `sign-in: ${ctx.signIn.label} failed: ${failure instanceof Error ? failure.message : String(failure)}`,
    )
    return { failure: 'failed' }
  }
  const result = await signInPerson(ctx, finished.identity, finished.memberships)
  return 'user' in result ? { user: result.user, returnTo: flow.r } : result
}

async function accessRows(
  ctx: Context,
  memberships: readonly SignInMembership[],
  at: string,
): Promise<RepoAccess[]> {
  const host = ctx.host()
  if (!host || !memberships.length) return []
  const levels = new Map(memberships.map((m) => [m.path, m.level]))
  const tracked = await host.trackedRepos({ provider: ctx.signIn.id, url: ctx.signIn.url }, [
    ...levels.keys(),
  ])
  const rows = new Map<string, RepoAccess>()
  for (const [path, refs] of tracked) {
    const level = levels.get(path)
    if (level === undefined) continue
    for (const ref of refs) {
      rows.set(`${ref.forge}\u0000${ref.path}`, {
        userId: '',
        forge: ref.forge,
        path: ref.path,
        level,
        source: 'sign-in',
        syncedAt: at,
      })
    }
  }
  return [...rows.values()]
}

async function existingUser(
  ctx: Context,
  identity: SignInIdentity,
): Promise<{ user?: User; linked: boolean }> {
  const found = await ctx.store.findIdentity(identity.provider, identity.id)
  if (found) return { user: await ctx.store.getUser(found.userId), linked: false }
  if (!identity.email) return { linked: false }
  const byEmail = await ctx.store.findUserByEmail(identity.email)
  if (!byEmail || byEmail.disabled) return { linked: false }
  const identities = await ctx.store.listIdentities(byEmail.id)
  if (identities.some((each) => each.provider === identity.provider)) return { linked: false }
  return { user: byEmail, linked: true }
}

/**
 * Signs a person in from what the provider reported: eligible when a super admin, an admin, or
 * a member of at least one tracked repository. Refusals create nothing; a known user's derived
 * access is cleared when they lost it. Success refreshes the identity and the derived access.
 */
async function signInPerson(
  ctx: Context,
  identity: SignInIdentity,
  memberships: readonly SignInMembership[],
): Promise<{ user: User } | { failure: SignInFailure }> {
  const refuse = async (failure: SignInFailure, userId?: string) => {
    await ctx.logSystem('user.signin_refused', userId, {
      reason: failure,
      provider: identity.provider,
      username: identity.username,
    })
    return { failure }
  }
  if (!identity.active || identity.bot) return refuse('blocked')

  const at = ctx.now().toISOString()
  const rows = await accessRows(ctx, memberships, at)
  const { user: known, linked } = await existingUser(ctx, identity)
  const superAdmin = await ctx.access.checkSuperAdmin(identity.username, identity.id)
  if (superAdmin === 'mismatch') {
    console.warn(
      `sign-in: ${identity.username} matches a super admin name but not its pinned ${ctx.signIn.label} id`,
    )
    await ctx.logSystem('user.super_admin_mismatch', known?.id, {
      username: identity.username,
      subject: identity.id,
    })
  }
  const admin = known !== undefined && hasAdminGrant(known.grants)
  if (superAdmin !== true && !admin && rows.length === 0) {
    if (known && !linked) {
      await ctx.store.replaceRepoAccess(known.id, [])
      ctx.access.invalidate(known.id)
    }
    return refuse('no-access', known?.id)
  }
  if (known?.disabled) return refuse('disabled', known.id)

  let user = known
  if (!user) {
    user = {
      id: crypto.randomUUID(),
      name: identity.name,
      ...(identity.email && { email: identity.email }),
      grants: [],
      disabled: false,
      sessionVersion: 1,
      createdAt: at,
      createdBy: identity.provider,
    }
    await ctx.store.putUser(user)
    await ctx.logSystem('user.created', user.id, {
      via: identity.provider,
      username: identity.username,
    })
  } else if (linked) {
    if (user.legacy) {
      const { legacy: _, ...person } = user
      user = person
      await ctx.store.putUser(user)
    }
    await ctx.logSystem('user.linked', user.id, { via: 'email', username: identity.username })
  }
  if (identity.email && user.email !== identity.email) {
    user = { ...user, email: identity.email }
    await ctx.store.putUser(user)
  }
  await ctx.store.putIdentity({
    provider: identity.provider,
    subject: identity.id,
    userId: user.id,
    ...(identity.email && { email: identity.email }),
    username: identity.username,
    ...(identity.avatarUrl && { avatarUrl: identity.avatarUrl }),
    updatedAt: at,
  })
  await ctx.store.replaceRepoAccess(
    user.id,
    rows.map((row) => ({ ...row, userId: user.id })),
  )
  ctx.access.invalidate(user.id)
  await ctx.log(user.id, 'user.login', user.id, { method: identity.provider })
  return { user }
}
