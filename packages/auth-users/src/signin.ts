import { safeEqual } from '@holtkeeper/auth'
import type { OAuthSignInResult, SignInIdentity, SignInMembership } from '@holtkeeper/auth'
import type { RepoAccess, User } from '@holtkeeper/store'

import { hasAdminGrant } from './access.ts'
import type { Context } from './context.ts'
import { HttpError } from './errors.ts'
import { HEARTBEAT_MS, progressOf, runWriter } from './runs.ts'
import { startSession } from './sessions.ts'
import { randomToken, toBase64Url } from './tokens.ts'
import type { SignInProgress } from './views.ts'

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

export const redirectUri = (ctx: Context) => `${ctx.origin}/api/auth/${ctx.signIn.id}/callback`

export async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return toBase64Url(new Uint8Array(digest))
}

/**
 * The provider's authorize URL and the flow cookie binding state, verifier and return path.
 * `?sync=1` sends the person to the progress page even when their stored access is fresh.
 */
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
    ...(url.searchParams.get('sync') === '1' && { f: true }),
  })
  const location = ctx.signIn.authorizeUrl({
    state,
    codeChallenge: await challengeOf(verifier),
    redirectUri: redirectUri(ctx),
  })
  return { location, cookie }
}

/**
 * The outcome of a callback: signed in now with where to go, waiting on the progress page (the
 * `hk_signin` cookie to set), or why not.
 */
export type CallbackResult =
  | { user: User; returnTo: string }
  | { pending: string; returnTo: string }
  | { failure: SignInFailure }

function releasedOnce(result: OAuthSignInResult): OAuthSignInResult {
  let released: Promise<void> | undefined
  return {
    identity: result.identity,
    memberships: (options) => result.memberships(options),
    release: () => (released ??= result.release().catch(() => undefined)),
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Checks the flow cookie and state, finishes the OAuth exchange and reads who signed in; never
 * waits for their memberships. A returning person whose stored access is fresh, an admin and a
 * super admin enter at once while the memberships refresh in the background. Everyone else gets
 * a background run and waits for it on the progress page.
 */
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
  let finished: OAuthSignInResult
  try {
    finished = releasedOnce(
      await ctx.signIn.finish({ code, codeVerifier: flow.v, redirectUri: redirectUri(ctx) }),
    )
  } catch (failure) {
    console.warn(`sign-in: ${ctx.signIn.label} failed: ${messageOf(failure)}`)
    return { failure: 'failed' }
  }
  let handedOver = false
  try {
    const { identity } = finished
    if (!identity.active || identity.bot) return await refuse(ctx, identity, 'blocked')
    const { user: known, linked } = await existingUser(ctx, identity)
    if (known?.disabled) return await refuse(ctx, identity, 'disabled', known.id)
    const superAdmin = (await superAdminOf(ctx, identity, known)) === true
    const admin = known !== undefined && hasAdminGrant(known.grants)
    const fresh = known !== undefined && !linked && (await hasFreshAccess(ctx, known.id))
    if (!flow.f && (superAdmin || admin || fresh)) {
      const user = await enter(ctx, identity, known, linked)
      handedOver = true
      ctx.background.track(refreshAccess(ctx, finished, user.id, superAdmin))
      return { user, returnTo: flow.r }
    }
    const id = await startRun(ctx, finished, superAdmin)
    handedOver = true
    return { pending: await ctx.pendingSignIns.issue({ id, r: flow.r }), returnTo: flow.r }
  } finally {
    if (!handedOver) await finished.release()
  }
}

/**
 * The background sign-in this browser waits for, from its `hk_signin` cookie: 401 without one,
 * 404 once the run is forgotten or its session was handed out. A finished run hands out the
 * session cookie once and drops `hk_signin`.
 */
export async function signInStatus(
  ctx: Context,
  request: Request,
): Promise<{ progress: SignInProgress; cookies: string[] }> {
  const pending = await ctx.pendingSignIns.read(request)
  if (!pending) throw new HttpError(401, 'no sign-in in progress')
  const run = await ctx.runs.get(pending.id)
  if (!run || run.consumed) throw new HttpError(404, 'this sign-in is over; sign in again')
  const progress = progressOf(run, ctx.now(), ctx.timeoutMs)
  if (progress.state !== 'done') {
    const cookies = progress.state === 'failed' ? [ctx.pendingSignIns.clear()] : []
    return { progress, cookies }
  }
  const user = run.userId ? await ctx.store.getUser(run.userId) : undefined
  if (!user || user.disabled)
    return {
      progress: { ...progress, state: 'failed', failure: 'disabled' },
      cookies: [ctx.pendingSignIns.clear()],
    }
  if (!(await ctx.runs.claim(pending.id, run)))
    throw new HttpError(404, 'this sign-in is over; sign in again')
  return {
    progress: { ...progress, next: pending.r },
    cookies: [await startSession(ctx, user), ctx.pendingSignIns.clear()],
  }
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

async function refuse(
  ctx: Context,
  identity: SignInIdentity,
  failure: SignInFailure,
  userId?: string,
): Promise<{ failure: SignInFailure }> {
  await ctx.logSystem('user.signin_refused', userId, {
    reason: failure,
    provider: identity.provider,
    username: identity.username,
  })
  return { failure }
}

async function superAdminOf(ctx: Context, identity: SignInIdentity, known: User | undefined) {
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
  return superAdmin
}

async function hasFreshAccess(ctx: Context, userId: string): Promise<boolean> {
  const latest = (await ctx.store.listRepoAccess(userId))
    .map((row) => Date.parse(row.syncedAt))
    .reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY)
  return ctx.now().getTime() - latest < ctx.freshMs
}

/**
 * Creates or refreshes the user and their identity and logs the sign-in. `rows` replaces their
 * repository access; without it the stored access stays.
 */
async function enter(
  ctx: Context,
  identity: SignInIdentity,
  known: User | undefined,
  linked: boolean,
  rows?: readonly RepoAccess[],
): Promise<User> {
  const at = ctx.now().toISOString()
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
  if (rows) await ctx.store.replaceRepoAccess(user.id, rows)
  ctx.access.invalidate(user.id)
  await ctx.log(user.id, 'user.login', user.id, { method: identity.provider })
  return user
}

/**
 * Admits a person once their memberships are known: eligible when a super admin, an admin, or a
 * member of at least one tracked repository. Refusals create nothing; a known user's derived
 * access is cleared when they lost it.
 */
async function admit(
  ctx: Context,
  identity: SignInIdentity,
  rows: readonly RepoAccess[],
  superAdmin: boolean,
): Promise<{ user: User } | { failure: SignInFailure }> {
  const { user: known, linked } = await existingUser(ctx, identity)
  const admin = known !== undefined && hasAdminGrant(known.grants)
  if (!superAdmin && !admin && rows.length === 0) {
    if (known && !linked) {
      await ctx.store.replaceRepoAccess(known.id, [])
      ctx.access.invalidate(known.id)
    }
    return refuse(ctx, identity, 'no-access', known?.id)
  }
  if (known?.disabled) return refuse(ctx, identity, 'disabled', known.id)
  return { user: await enter(ctx, identity, known, linked, rows) }
}

/** Rejects with the signal's reason once it aborts, so a listing that ignores it still ends. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/** Lists the memberships with the held token under the sign-in deadline, releasing it after. */
async function listMemberships(
  ctx: Context,
  finished: OAuthSignInResult,
  onProgress?: (progress: { read: number; total?: number }) => void,
): Promise<{ memberships: SignInMembership[] } | { timedOut: true } | { error: unknown }> {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new Error('timed out')), ctx.timeoutMs)
  try {
    const memberships = await abortable(
      finished.memberships({
        levels: [ctx.manageLevel],
        signal: deadline.signal,
        ...(onProgress && { onProgress }),
      }),
      deadline.signal,
    )
    return { memberships }
  } catch (error) {
    return deadline.signal.aborted ? { timedOut: true } : { error }
  } finally {
    clearTimeout(timer)
    await finished.release()
  }
}

/** Writes the run's first record and starts it in this process; resolves with its id. */
async function startRun(
  ctx: Context,
  finished: OAuthSignInResult,
  superAdmin: boolean,
): Promise<string> {
  const id = randomToken()
  const startedAt = ctx.now().toISOString()
  const writer = runWriter(
    ctx.runs,
    id,
    {
      provider: ctx.signIn.label,
      username: finished.identity.username,
      state: 'running',
      step: 'reading',
      read: 0,
      startedAt,
      heartbeatAt: startedAt,
    },
    ctx.now,
  )
  await ctx.runs.set(id, writer.current)
  ctx.background.track(runSignIn(ctx, finished, superAdmin, writer))
  return id
}

async function runSignIn(
  ctx: Context,
  finished: OAuthSignInResult,
  superAdmin: boolean,
  writer: ReturnType<typeof runWriter>,
): Promise<void> {
  const { identity } = finished
  const beat = setInterval(() => void writer.save({}), HEARTBEAT_MS)
  try {
    const listed = await listMemberships(ctx, finished, (progress) => {
      void writer.save({
        read: progress.read,
        ...(progress.total !== undefined && { total: progress.total }),
      })
    })
    if ('timedOut' in listed) {
      console.warn(`sign-in: listing the memberships of ${identity.username} timed out`)
      await writer.save({ state: 'failed', failure: 'timeout' })
      return
    }
    if ('error' in listed) {
      console.warn(
        `sign-in: ${ctx.signIn.label} memberships of ${identity.username} failed: ${messageOf(listed.error)}`,
      )
      await writer.save({ state: 'failed', failure: 'failed' })
      return
    }
    const read = Math.max(writer.current.read, listed.memberships.length)
    await writer.save({ step: 'matching', read })
    const rows = await accessRows(ctx, listed.memberships, ctx.now().toISOString())
    await writer.save({ step: 'access', tracked: new Set(rows.map((row) => row.path)).size })
    const result = await admit(ctx, identity, rows, superAdmin)
    await writer.save(
      'user' in result
        ? { state: 'done', userId: result.user.id }
        : { state: 'failed', failure: result.failure === 'disabled' ? 'disabled' : 'no-access' },
    )
  } catch (error) {
    console.warn(`sign-in: ${identity.username} failed: ${messageOf(error)}`)
    await writer.save({ state: 'failed', failure: 'failed' })
  } finally {
    clearInterval(beat)
    await finished.release()
  }
}

/**
 * Re-reads the memberships of someone who already entered and replaces their repository access;
 * a failed or timed-out listing keeps it as it was.
 */
async function refreshAccess(
  ctx: Context,
  finished: OAuthSignInResult,
  userId: string,
  superAdmin: boolean,
): Promise<void> {
  const { identity } = finished
  const listed = await listMemberships(ctx, finished)
  if (!('memberships' in listed)) {
    const why = 'timedOut' in listed ? 'timed out' : messageOf(listed.error)
    console.warn(`sign-in: refreshing the access of ${identity.username} failed: ${why}`)
    return
  }
  const rows = await accessRows(ctx, listed.memberships, ctx.now().toISOString())
  const user = await ctx.store.getUser(userId)
  if (!user) return
  if (!rows.length && !superAdmin && !hasAdminGrant(user.grants))
    console.warn(`sign-in: ${identity.username} is no longer a member of any tracked repository`)
  await ctx.store.replaceRepoAccess(userId, rows)
  ctx.access.invalidate(userId)
}
