import type { OAuthSignIn } from '@holtkeeper/auth'
import { type Secret, resolveSecret } from '@holtkeeper/forge'
import { z } from 'zod'

import { type GitLabApi, currentUser, memberships } from './api.ts'
import { GitLabSignInError } from './errors.ts'

/** The GitLab OAuth application Holtkeeper signs people in with. */
export interface GitLabSignInOptions {
  /** Base URL of the GitLab instance, e.g. `https://gitlab.com`. */
  url: string
  /** The application id, as a value or an `env()` reference; resolved when the sign-in is built. */
  clientId: Secret
  /** The application secret, as a value or an `env()` reference; resolved when the sign-in is built. */
  clientSecret: Secret
  /**
   * Whether the application also has the `api` scope, so people can let Holtkeeper invite its bot
   * as them. GitLab refuses scopes the application lacks, so leave it off otherwise. Default `false`.
   */
  writeAccess?: boolean
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch
  /** Membership pages read per access level before giving up. Default 50. */
  maxPages?: number
  /** Receives warnings, e.g. a membership listing cut short. Default `console.warn`. */
  warn?: (message: string) => void
}

const SCOPES = { read: 'read_user read_api', write: 'read_user api' }

const tokenSchema = z.object({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  expires_in: z.number().optional(),
})

const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams(fields),
})

/**
 * Sign-in through a GitLab OAuth application (authorization code + PKCE, scopes `read_user` and
 * `read_api`; `read_user` and `api` for `write` access). The access token stays in memory for the
 * identity and memberships and is revoked best effort on `release`, unless `handOver` took it.
 */
export function gitlabSignIn(options: GitLabSignInOptions): OAuthSignIn {
  const url = new URL(options.url).origin
  const clientId = resolveSecret(options.clientId)
  const clientSecret = resolveSecret(options.clientSecret)
  const api: GitLabApi = {
    url,
    fetch: options.fetch ?? fetch,
    maxPages: options.maxPages ?? 50,
    warn: options.warn ?? ((message) => console.warn(message)),
  }
  async function revoke(token: string): Promise<void> {
    try {
      await api.fetch(
        `${url}/oauth/revoke`,
        form({ client_id: clientId, client_secret: clientSecret, token }),
      )
    } catch {}
  }

  return {
    id: 'gitlab',
    label: url === 'https://gitlab.com' ? 'GitLab' : `GitLab (${new URL(url).host})`,
    url,
    writeAccess: options.writeAccess === true,
    revoke,
    async refresh(refreshToken) {
      const response = await api.fetch(
        `${url}/oauth/token`,
        form({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      )
      if (!response.ok) throw new GitLabSignInError('token refresh', response.status)
      const parsed = tokenSchema.parse(await response.json())
      return {
        token: parsed.access_token,
        ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
        ...(parsed.expires_in !== undefined ? { expiresIn: parsed.expires_in } : {}),
      }
    },
    authorizeUrl({ state, codeChallenge, redirectUri, access = 'read' }) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES[access],
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      })
      return `${url}/oauth/authorize?${params.toString()}`
    },
    async finish({ code, codeVerifier, redirectUri }) {
      const response = await api.fetch(
        `${url}/oauth/token`,
        form({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      )
      if (!response.ok) throw new GitLabSignInError('token exchange', response.status)
      const tokens = tokenSchema.parse(await response.json())
      let token: string | undefined = tokens.access_token
      let refreshToken: string | undefined = tokens.refresh_token
      const expiresIn = tokens.expires_in
      const release = async () => {
        const held = token
        token = undefined
        refreshToken = undefined
        if (held) await revoke(held)
      }
      let identity: Awaited<ReturnType<typeof currentUser>>
      try {
        identity = await currentUser(api, token)
      } catch (error) {
        await release()
        throw error
      }
      return {
        identity,
        async memberships(listing = {}) {
          if (!identity.active || identity.bot) return []
          if (!token) throw new Error('GitLab sign-in: the token was already released')
          return memberships(api, token, listing.levels ?? [], {
            ...(listing.signal && { signal: listing.signal }),
            ...(listing.onProgress && { onProgress: listing.onProgress }),
          })
        },
        release,
        handOver() {
          const held = token
          token = undefined
          refreshToken = undefined
          return held
        },
        handOverTokens() {
          const held = token
          if (!held) return undefined
          const heldRefresh = refreshToken
          token = undefined
          refreshToken = undefined
          return {
            token: held,
            ...(heldRefresh ? { refreshToken: heldRefresh } : {}),
            ...(expiresIn !== undefined ? { expiresIn } : {}),
          }
        },
      }
    },
  }
}
