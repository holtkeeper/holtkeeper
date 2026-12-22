import { safeEqual } from '@holtkeeper/auth'
import type { User } from '@holtkeeper/store'

import type { Context } from './context.ts'
import { HttpError } from './errors.ts'
import { sessionUser } from './sessions.ts'
import { challengeOf, redirectUri, safeReturnTo } from './signin.ts'
import { randomToken } from './tokens.ts'

/** Why connecting ended without a token; the web UI reads it from `?connect=<reason>`. */
type ConnectFailure = 'denied' | 'expired' | 'other-account' | 'failed'

const back = (returnTo: string, failure?: ConnectFailure) => {
  const url = new URL(returnTo, 'http://holtkeeper.invalid')
  url.searchParams.delete('connect')
  if (failure) url.searchParams.set('connect', failure)
  return `${url.pathname}${url.search}${url.hash}`
}

const subjectOf = async (ctx: Context, userId: string) =>
  (await ctx.store.listIdentities(userId)).find((each) => each.provider === ctx.signIn.id)?.subject

/**
 * The authorize URL that connects the forge account of the signed-in `user` (`access=write` asks
 * to act as them) and the flow cookie bound to that user. 409 for accounts without a forge
 * identity, or when write access is asked for but the application does not have it.
 */
export async function startConnect(
  ctx: Context,
  user: User,
  url: URL,
): Promise<{ location: string; cookie: string }> {
  const access = url.searchParams.get('access') === 'write' ? 'write' : 'read'
  const purpose = url.searchParams.get('purpose') === 'acting' ? 'acting' : 'onboarding'
  if (!ctx.signIn.revoke || !ctx.host()?.keepConnection)
    throw new HttpError(409, 'connecting an account is not available')
  if (access === 'write' && !ctx.signIn.writeAccess)
    throw new HttpError(409, `the ${ctx.signIn.label} application has no write access`)
  if (!(await subjectOf(ctx, user.id)))
    throw new HttpError(409, `this account has no ${ctx.signIn.label} identity`)
  const state = randomToken()
  const verifier = randomToken()
  const cookie = await ctx.oauthFlows.issue({
    s: state,
    v: verifier,
    r: safeReturnTo(url.searchParams.get('returnTo')),
    c:
      purpose === 'acting' ? { uid: user.id, a: access, p: 'acting' } : { uid: user.id, a: access },
  })
  const location = ctx.signIn.authorizeUrl({
    state,
    codeChallenge: await challengeOf(verifier),
    redirectUri: redirectUri(ctx),
    access,
  })
  return { location, cookie }
}

/**
 * Finishes a callback that belongs to a connect flow and hands the token to the server: where to
 * go, with `?connect=<reason>` when it failed. `undefined` when the callback is a sign-in. Only
 * the still signed-in user who started it, with their own forge account, is connected.
 */
export async function finishConnect(
  ctx: Context,
  request: Request,
  url: URL,
): Promise<string | undefined> {
  const flow = await ctx.oauthFlows.read(request)
  if (!flow?.c) return undefined
  const error = url.searchParams.get('error')
  if (error) return back(flow.r, error === 'access_denied' ? 'denied' : 'failed')
  const code = url.searchParams.get('code')
  const user = await sessionUser(ctx, request)
  if (!code || !safeEqual(flow.s, url.searchParams.get('state') ?? '') || user?.id !== flow.c.uid)
    return back(flow.r, 'expired')
  const keep = ctx.host()?.keepConnection
  if (!keep) return back(flow.r, 'failed')
  try {
    const finished = await ctx.signIn.finish({
      code,
      codeVerifier: flow.v,
      redirectUri: redirectUri(ctx),
    })
    try {
      if (finished.identity.id !== (await subjectOf(ctx, user.id)))
        return back(flow.r, 'other-account')
      const bundle =
        finished.handOverTokens?.() ??
        (() => {
          const single = finished.handOver?.()
          return single ? { token: single } : undefined
        })()
      if (!bundle) return back(flow.r, 'failed')
      try {
        await keep(user.id, {
          ...bundle,
          access: flow.c.a,
          ...(flow.c.p === 'acting' ? { purpose: 'acting' } : {}),
        })
      } catch (failure) {
        await ctx.signIn.revoke?.(bundle.token)
        throw failure
      }
    } finally {
      await finished.release()
    }
  } catch (failure) {
    console.warn(
      `connect: ${ctx.signIn.label} failed: ${failure instanceof Error ? failure.message : String(failure)}`,
    )
    return back(flow.r, 'failed')
  }
  await ctx.log(user.id, 'user.connect', user.id, { access: flow.c.a })
  return back(flow.r)
}
