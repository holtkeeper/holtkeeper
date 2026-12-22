import type { MyGitLabConnectionView } from '@holtkeeper/api'
import type { ForgeConnection } from '@holtkeeper/auth'
import { type ForgeFetch, type GitForge, type RepoRef, forgeErrorStatus } from '@holtkeeper/forge'
import { z } from 'zod'

import type { ServerDeps } from './context.ts'
import { signInProviderFor } from './forge-actors.ts'

const ACTING_KEY_PREFIX = 'forge:acting-token:'
const REQUEST_TIMEOUT_MS = 20_000
const REFRESH_SKEW_MS = 60_000

const storedActingSchema = z.object({
  source: z.enum(['oauth', 'pat']),
  sealedToken: z.string(),
  sealedRefreshToken: z.string().optional(),
  expiresAt: z.string().optional(),
  username: z.string().optional(),
  displayName: z.string().optional(),
  connectedAt: z.string(),
  expired: z.boolean().optional(),
})

type StoredActing = z.infer<typeof storedActingSchema>

export class UserGitLabInputError extends Error {}

const actingKey = (userId: string) => `${ACTING_KEY_PREFIX}${userId}`

const personalFetch: ForgeFetch = (input, init) =>
  fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) })

const isExpired = (expiresAt: string | undefined, nowMs: number) =>
  expiresAt !== undefined && Date.parse(expiresAt) - REFRESH_SKEW_MS <= nowMs

export function userForgeTokens(
  deps: Pick<ServerDeps, 'config' | 'auth' | 'store' | 'vault' | 'now'>,
) {
  const readRaw = async (userId: string): Promise<StoredActing | undefined> => {
    const parsed = storedActingSchema.safeParse(await deps.store.kv?.get(actingKey(userId)))
    return parsed.success ? parsed.data : undefined
  }

  const writeRaw = async (userId: string, record: StoredActing) => {
    if (!deps.store.kv) throw new Error('storing a GitLab token needs a key-value store')
    await deps.store.kv.set(actingKey(userId), record)
  }

  const signInForgeIds = () =>
    Object.keys(deps.config.forges).filter((id) => signInProviderFor(deps, id) !== undefined)

  const matchingForgeId = () =>
    signInForgeIds().find((id) => deps.config.forges[id]?.withAccessToken) ??
    (!deps.auth.signIn
      ? Object.keys(deps.config.forges).find((id) => deps.config.forges[id]?.withAccessToken)
      : undefined)

  const matchingForgeDef = (repo?: RepoRef) => {
    if (repo) {
      const def = deps.config.forges[repo.forge]
      if (!def?.withAccessToken) return undefined
      if (!deps.auth.signIn || signInForgeIds().includes(repo.forge)) return def
      const signInUrl = deps.auth.signIn?.url
      if (signInUrl && new URL(def.url).origin === new URL(signInUrl).origin) return def
      return undefined
    }
    const id = matchingForgeId()
    return id ? deps.config.forges[id] : undefined
  }

  const drop = async (userId: string) => {
    const stored = await readRaw(userId)
    await deps.store.kv?.delete(actingKey(userId))
    if (stored?.source === 'oauth') {
      try {
        const token = await deps.vault.open(stored.sealedToken)
        await deps.auth.signIn?.connect?.revoke(token)
      } catch {}
    }
  }

  const refreshIfNeeded = async (
    userId: string,
    stored: StoredActing,
  ): Promise<{ token: string; stored: StoredActing } | undefined> => {
    if (!stored.expired && !isExpired(stored.expiresAt, deps.now().getTime())) {
      try {
        return { token: await deps.vault.open(stored.sealedToken), stored }
      } catch {
        return undefined
      }
    }
    if (stored.source !== 'oauth' || !stored.sealedRefreshToken) {
      return undefined
    }
    const refreshFn = deps.auth.signIn?.connect?.refresh
    if (!refreshFn) return undefined
    let refreshToken: string
    try {
      refreshToken = await deps.vault.open(stored.sealedRefreshToken)
    } catch {
      return undefined
    }
    try {
      const refreshed = await refreshFn(refreshToken)
      const expiresAt =
        refreshed.expiresIn !== undefined
          ? new Date(deps.now().getTime() + refreshed.expiresIn * 1000).toISOString()
          : undefined
      const updated: StoredActing = {
        ...stored,
        sealedToken: await deps.vault.seal(refreshed.token),
        ...(refreshed.refreshToken
          ? { sealedRefreshToken: await deps.vault.seal(refreshed.refreshToken) }
          : {}),
        ...(expiresAt ? { expiresAt } : {}),
        expired: false,
      }
      await writeRaw(userId, updated)
      return { token: refreshed.token, stored: updated }
    } catch {
      await writeRaw(userId, { ...stored, expired: true })
      return undefined
    }
  }

  return {
    drop,
    async keepFromOAuth(userId: string, connection: ForgeConnection) {
      await drop(userId)
      const provider = deps.auth.signIn?.provider
      const identity = provider
        ? (await deps.store.users.listIdentities(userId)).find((each) => each.provider === provider)
        : undefined
      const expiresAt =
        connection.expiresIn !== undefined
          ? new Date(deps.now().getTime() + connection.expiresIn * 1000).toISOString()
          : undefined
      await writeRaw(userId, {
        source: 'oauth',
        sealedToken: await deps.vault.seal(connection.token),
        ...(connection.refreshToken
          ? { sealedRefreshToken: await deps.vault.seal(connection.refreshToken) }
          : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(identity?.username ? { username: identity.username } : {}),
        connectedAt: deps.now().toISOString(),
      })
    },
    async connectPat(userId: string, pat: string): Promise<MyGitLabConnectionView> {
      const token = pat.trim()
      if (!token) throw new UserGitLabInputError('Enter a GitLab personal access token.')
      const def = matchingForgeDef()
      if (!def?.withAccessToken) {
        throw new UserGitLabInputError('No matching GitLab forge is configured.')
      }
      const client = def.withAccessToken(token, personalFetch).create()
      let me: Awaited<ReturnType<NonNullable<GitForge['getCurrentUser']>>> | undefined
      try {
        me = await client.getCurrentUser?.()
      } catch (error) {
        const status = forgeErrorStatus(error)
        throw new UserGitLabInputError(
          status === 401
            ? 'GitLab rejected the token (401 Unauthorized).'
            : `Could not verify GitLab token: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      if (!me) throw new UserGitLabInputError('Could not read GitLab account for this token.')
      const provider = deps.auth.signIn?.provider
      const identity = provider
        ? (await deps.store.users.listIdentities(userId)).find((each) => each.provider === provider)
        : undefined
      if (identity && identity.subject !== me.id) {
        throw new UserGitLabInputError(
          `This token belongs to @${me.username}, not your signed-in account (@${identity.username ?? identity.subject}).`,
        )
      }
      await drop(userId)
      await writeRaw(userId, {
        source: 'pat',
        sealedToken: await deps.vault.seal(token),
        username: me.username,
        displayName: me.name,
        connectedAt: deps.now().toISOString(),
      })
      return this.status(userId)
    },
    async status(userId: string): Promise<MyGitLabConnectionView> {
      const def = matchingForgeDef()
      const connect = deps.auth.signIn?.connect
      const stored = await readRaw(userId)
      const provider = deps.auth.signIn?.provider
      const identity = provider
        ? (await deps.store.users.listIdentities(userId)).find((each) => each.provider === provider)
        : undefined
      const canOAuth = Boolean(def && connect?.writeAccess && identity)
      const expired = stored
        ? Boolean(stored.expired) ||
          (isExpired(stored.expiresAt, deps.now().getTime()) && !stored.sealedRefreshToken)
        : false
      return {
        available: Boolean(def),
        ...(def ? { forgeUrl: def.url.replace(/\/+$/u, '') } : {}),
        canOAuth,
        ...(canOAuth && connect
          ? {
              oauthUrl: `${connect.path}?access=write&purpose=acting&returnTo=${encodeURIComponent('/account/agents#gitlab')}`,
            }
          : {}),
        connected: Boolean(stored && !expired),
        ...(stored
          ? {
              source: stored.source,
              connectedAt: stored.connectedAt,
              expired,
              ...(stored.username ? { username: stored.username } : {}),
              ...(stored.displayName ? { displayName: stored.displayName } : {}),
              ...(stored.expiresAt ? { expiresAt: stored.expiresAt } : {}),
            }
          : {}),
      }
    },
    async forgeFor(userId: string, repo: RepoRef): Promise<GitForge | undefined> {
      const def = matchingForgeDef(repo)
      if (!def?.withAccessToken) return undefined
      const stored = await readRaw(userId)
      if (!stored) return undefined
      const resolved = await refreshIfNeeded(userId, stored)
      if (!resolved) return undefined
      return def.withAccessToken(resolved.token, def.fetch ? undefined : personalFetch).create()
    },
    async markExpired(userId: string): Promise<void> {
      const stored = await readRaw(userId)
      if (!stored) return
      await writeRaw(userId, { ...stored, expired: true })
    },
  }
}
