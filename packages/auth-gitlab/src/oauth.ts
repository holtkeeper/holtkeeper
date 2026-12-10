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
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch
  /** Membership pages read per access level before giving up. Default 50. */
  maxPages?: number
  /** Receives warnings, e.g. a membership listing cut short. Default `console.warn`. */
  warn?: (message: string) => void
}

const SCOPES = 'read_user read_api'

const tokenSchema = z.object({ access_token: z.string() })

/**
 * Sign-in through a GitLab OAuth application (authorization code + PKCE, scopes `read_user` and
 * `read_api`). The access token is used for the identity and memberships, revoked best effort
 * and never stored.
 */
const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  body: new URLSearchParams(fields),
})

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
    authorizeUrl({ state, codeChallenge, redirectUri }) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      })
      return `${url}/oauth/authorize?${params.toString()}`
    },
    async finish({ code, codeVerifier, redirectUri, levels }) {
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
      const token = tokenSchema.parse(await response.json()).access_token
      try {
        const identity = await currentUser(api, token)
        const found =
          identity.active && !identity.bot ? await memberships(api, token, levels ?? []) : []
        return { identity, memberships: found }
      } finally {
        await revoke(token)
      }
    },
  }
}
