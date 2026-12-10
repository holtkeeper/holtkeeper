import type { Principal } from '@holtkeeper/access'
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

/**
 * One OAuth 2 provider (authorization code + PKCE). Holds the client credentials; never stores
 * user tokens: `finish` uses the token for the identity and memberships, then lets it go.
 */
export interface OAuthSignIn {
  /** Provider key and route segment, e.g. `gitlab`. */
  readonly id: string
  /** Button label, e.g. `GitLab`. */
  readonly label: string
  /** Base URL of the provider, e.g. `https://gitlab.com`. */
  readonly url: string
  /** The provider's authorize URL for this attempt. */
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string
  /**
   * Exchanges the code and reads who signed in and which repositories they are a member of
   * (guest or higher). Each membership's level is the highest of `levels` the person reaches
   * there, at least guest. Throws on provider errors.
   */
  finish(input: {
    code: string
    codeVerifier: string
    redirectUri: string
    levels?: readonly number[]
  }): Promise<{
    identity: SignInIdentity
    memberships: SignInMembership[]
  }>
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
   * preferences and chat read markers. Called after the user is removed.
   */
  forgetUser?(userId: string): Promise<void>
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
  readonly signIn?: { provider: string; url: string }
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
