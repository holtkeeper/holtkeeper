import type { ManageRole } from '@holtkeeper/access'
import type { OAuthSignIn } from '@holtkeeper/auth'
import type { Secret } from '@holtkeeper/forge'
import type { AuditStore, KvStore, UserStore } from '@holtkeeper/store'

/** Configuration of `usersAuth`. */
export interface UsersAuthOptions {
  store: UserStore
  /**
   * The server's key-value store (`store.kv`): pins super admins to their GitLab id (trust on
   * first use), keeps background sign-ins so any process answers their status (`compareAndSet`
   * makes handing out their session atomic across processes) and reads the last access sweep for
   * the People summary. Without it a configured username alone makes a super admin.
   */
  kv?: Pick<KvStore, 'get' | 'set' | 'compareAndSet'>
  /** Receives sign-ins, refused sign-ins and what users change about themselves. */
  audit?: Pick<AuditStore, 'append'>
  /** Signs session and flow cookies; at least 32 characters. */
  sessionSecret: Secret
  /**
   * Public origin of the web UI, e.g. `https://keeper.example.com`. The OAuth redirect URI is
   * `${origin}/api/auth/<provider>/callback`; login links are `${origin}/api/auth/link/<token>/login`.
   */
  origin: string
  /** The one OAuth provider people sign in with. */
  signIn: OAuthSignIn
  /** Usernames at the sign-in provider that are super admins (case-insensitive). */
  superAdmins?: readonly string[]
  /** Minimum forge role that manages a repository in Holtkeeper. Default `developer`. */
  manageRole?: ManageRole
  /** Default 12. */
  sessionTtlHours?: number
  /** Default true when `origin` is https. */
  secureCookies?: boolean
  /**
   * How recent a person's stored repository access must be for a returning sign-in to enter at
   * once, refreshing it in the background. Older or none: they wait on the progress page while
   * their memberships load. Default 24.
   */
  membershipsFreshHours?: number
  /** How long the background listing of a person's memberships may take. Default 180. */
  signInTimeoutSeconds?: number
  /** How long a computed principal is reused per user. Default 30 seconds. */
  accessCacheMs?: number
  now?: () => Date
}
