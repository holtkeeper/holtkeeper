import type { ManageRole, Principal } from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'

/** A way to sign in that the web UI can offer: a redirect to an OAuth provider. */
export interface LoginMethod {
  kind: 'oauth'
  id: string
  label: string
  /** Starts the sign-in; the UI appends `?returnTo=<path>`. */
  url: string
}

/** What the UI needs to know about the active provider. */
export interface AuthInfo {
  provider: string
  /** Empty when sign-in happens outside Holtkeeper (no auth, tests). */
  methods: LoginMethod[]
  /** `POST` here to sign out; absent when the provider has no sessions. */
  logoutUrl?: string
}

/** A person as an OAuth provider reports them after sign-in. */
export interface SignInIdentity {
  /** Provider key, e.g. `gitlab`. */
  provider: string
  /** The provider's stable numeric user id, as a string. */
  id: string
  username: string
  name: string
  /** The provider-confirmed primary email, when it shares one. */
  email?: string
  avatarUrl?: string
  webUrl?: string
  /** `false` for blocked or deactivated accounts. */
  active: boolean
  bot: boolean
}

/** One repository the person is a member of, with their numeric access level on it. */
export interface SignInMembership {
  path: string
  level: number
}

/** How `OAuthSignInResult.memberships` lists and reports. */
export interface MembershipListing {
  /** Levels to tell apart; each membership gets the highest it reaches, at least guest. */
  levels?: readonly number[]
  /** Stops the listing; the promise then rejects. */
  signal?: AbortSignal
  /**
   * Called as pages arrive: `read` distinct repositories so far, never decreasing, and `total`
   * when the provider says how many there are.
   */
  onProgress?: (progress: { read: number; total?: number }) => void
}

/** What a person lets Holtkeeper do on the forge as them: only read, or also act as them. */
export type ForgeConnectionAccess = 'read' | 'write'

/** Why a person connected their forge account. */
export type ForgeConnectionPurpose = 'onboarding' | 'acting'

/** OAuth token bundle returned by `handOverTokens` or `refresh`. */
export interface OAuthTokenBundle {
  token: string
  refreshToken?: string
  expiresIn?: number
}

/** A finished code exchange: who signed in, with their token held in memory until `release`. */
export interface OAuthSignInResult {
  identity: SignInIdentity
  /**
   * The repositories the person is a member of (guest or higher), read with the held token.
   * Empty for inactive and bot accounts. Throws on provider errors and when aborted.
   */
  memberships(options?: MembershipListing): Promise<SignInMembership[]>
  /** Revokes the token, best effort, and forgets it. Idempotent; never throws. */
  release(): Promise<void>
  /**
   * Gives the token to the caller, who revokes it with `OAuthSignIn.revoke`; `release` then does
   * nothing. `undefined` once released or handed over.
   */
  handOver?(): string | undefined
  /** Gives the access token, refresh token and lifetime to the caller; `release` then does nothing. */
  handOverTokens?(): OAuthTokenBundle | undefined
}

/**
 * One OAuth 2 provider (authorization code + PKCE). Holds the client credentials; never stores
 * user tokens: the token `finish` obtains lives in memory until the caller releases it.
 */
export interface OAuthSignIn {
  /** Provider key and route segment, e.g. `gitlab`. */
  readonly id: string
  /** Button label, e.g. `GitLab`. */
  readonly label: string
  /** Base URL of the provider, e.g. `https://gitlab.com`. */
  readonly url: string
  /** The provider's authorize URL for this attempt. */
  authorizeUrl(input: {
    state: string
    codeChallenge: string
    redirectUri: string
    /** `write` asks for a token that may change things as the person. Default `read`. */
    access?: ForgeConnectionAccess
  }): string
  /** Whether the provider's application may ask for `write` access. Default `false`. */
  readonly writeAccess?: boolean
  /** Revokes a token `handOver` gave out, best effort; never throws. */
  revoke?: (token: string) => Promise<void>
  /** Exchanges a refresh token for a fresh access token bundle. */
  refresh?: (refreshToken: string) => Promise<OAuthTokenBundle>
  /**
   * Exchanges the code and reads who signed in. Throws on provider errors, having released the
   * token. On success the caller must call `release` once done with the result, on every path.
   */
  finish(input: {
    code: string
    codeVerifier: string
    redirectUri: string
  }): Promise<OAuthSignInResult>
}

/** A stored user's sign-in, as `AuthProvider.accountOf` reports it. */
export interface SignInAccount {
  superAdmin: boolean
  signIn?: { provider: string; username: string; webUrl?: string }
}

/** What the server tells a provider about the repositories Holtkeeper tracks. */
export interface AuthHost {
  /**
   * Which of `paths` (repository paths on the sign-in provider at `url`) Holtkeeper tracks, keyed
   * by path, as the panel forges that serve them. Paths it does not track are absent.
   */
  trackedRepos(
    signIn: { provider: string; url: string },
    paths: readonly string[],
  ): Promise<Map<string, RepoRef[]>>
  /** Whether at least one panel forge serves the sign-in provider at `url`. */
  forgeMatches?(signIn: { provider: string; url: string }): Promise<boolean>
  /**
   * Drops what the server keeps for a deleted user outside the user store: its tokens,
   * preferences and snoozes. Called after the user is removed.
   */
  forgetUser?(userId: string): Promise<void>
  /**
   * Takes the forge token of a signed-in person who connected their account to add repositories.
   * The server keeps it sealed for a short time. Without it the provider offers no connection.
   */
  keepConnection?: (userId: string, connection: ForgeConnection) => Promise<void>
}

/** A signed-in person's own forge token and what it may do. */
export interface ForgeConnection {
  token: string
  refreshToken?: string
  expiresIn?: number
  access: ForgeConnectionAccess
  purpose?: ForgeConnectionPurpose
}

/**
 * Decides who a request comes from. The server asks exactly one provider per request; providers
 * are interchangeable as long as they implement this interface.
 */
export interface AuthProvider {
  /** Unique name, used in logs. */
  readonly name: string
  /**
   * The OAuth provider people sign in with, when there is one: its key (e.g. `gitlab`) and base
   * URL. The server matches panel forges against it to map forge accounts to users.
   */
  readonly signIn?: {
    provider: string
    url: string
    /** The forge role that manages a repository in Holtkeeper. */
    manageRole?: ManageRole
    /** How people connect their forge account; absent when they cannot. */
    connect?: {
      /** Path that starts it; takes `returnTo`, `access=write` and `purpose=acting`. */
      path: string
      writeAccess: boolean
      revoke: (token: string) => Promise<void>
      refresh?: (refreshToken: string) => Promise<OAuthTokenBundle>
    }
  }
  /** Told after the server changed a user's stored repository access, so it applies at once. */
  accessChanged?(userId: string): void
  /** The principal behind the request, or `undefined` for anonymous requests. */
  authenticate(request: Request): Promise<Principal | undefined>
  /**
   * Serves the provider's endpoints under `/api/auth`. `path` is the part after `/api/auth`,
   * starting with `/`. `principal` is the already authenticated caller, if any. Returns
   * `undefined` for unknown paths.
   */
  handle?(
    request: Request,
    path: string,
    principal: Principal | undefined,
  ): Promise<Response | undefined>
  info(): AuthInfo
  /** Called once by the server before it serves requests, with what the provider may ask it. */
  attach?(host: AuthHost): void
  /**
   * The current principal of a stored user (e.g. the owner of an MCP token), or `undefined` when
   * the user is unknown, disabled or no longer allowed in.
   */
  principalFor?(id: string): Promise<Principal | undefined>
  /**
   * What the UI shows about a stored user's sign-in: whether they are a super admin and their
   * account at the sign-in provider. `undefined` for unknown users.
   */
  accountOf?(id: string): Promise<SignInAccount | undefined>
  /** Called once when the server starts. Returns lines for the server log. */
  start?(): Promise<string[]>
}
