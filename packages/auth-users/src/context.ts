import type { AuthHost, ForgeConnectionAccess, OAuthSignIn } from '@holtkeeper/auth'
import type { AuditStore, KvStore, UserStore } from '@holtkeeper/store'

import type { Access } from './access.ts'
import type { SignedCookie } from './cookies.ts'
import type { Background, RunStore } from './runs.ts'

interface SessionPayload {
  uid: string
  v: number
}

interface OAuthFlow {
  s: string
  v: string
  r: string
  /** Load the memberships on the progress page even when the stored access is fresh. */
  f?: boolean
  /** Connects the forge account of this signed-in user instead of signing in. */
  c?: { uid: string; a: ForgeConnectionAccess; p?: 'onboarding' | 'acting' }
}

interface PendingSignIn {
  /** The background run. */
  id: string
  /** Where to go once it is done. */
  r: string
}

/** Everything the flows share; built once by the provider. */
export interface Context {
  store: UserStore
  kv?: Pick<KvStore, 'get' | 'set'>
  origin: string
  now: () => Date
  sessions: SignedCookie<SessionPayload>
  oauthFlows: SignedCookie<OAuthFlow>
  /** Binds a browser to the background sign-in it waits for. */
  pendingSignIns: SignedCookie<PendingSignIn>
  runs: RunStore
  background: Background
  /** Stored access younger than this lets a returning person in at once. */
  freshMs: number
  /** How long a background membership listing may take. */
  timeoutMs: number
  signIn: OAuthSignIn
  manageLevel: number
  access: Access
  host(): AuthHost | undefined
  log(
    actor: string,
    action: string,
    subject?: string,
    details?: Record<string, unknown>,
  ): Promise<void>
  /** Appends an event of the system itself, e.g. a refused sign-in. */
  logSystem(action: string, subject?: string, details?: Record<string, unknown>): Promise<void>
}

/** Appends what users do to the audit log under their current name; without a log, nothing. */
export function auditLogger(
  audit: Pick<AuditStore, 'append'> | undefined,
  store: UserStore,
  now: () => Date,
): Pick<Context, 'log' | 'logSystem'> {
  return {
    async log(actor, action, subject, details) {
      if (!audit) return
      const user = await store.getUser(actor)
      await audit.append({
        at: now().toISOString(),
        actor: { id: actor, name: user?.name ?? actor, provider: 'users' },
        via: 'ui',
        action,
        target: { type: 'user', ...(subject !== undefined && { id: subject }) },
        outcome: 'ok',
        ...(details && { details }),
      })
    },
    async logSystem(action, subject, details) {
      if (!audit) return
      await audit.append({
        at: now().toISOString(),
        actor: { id: 'system', name: 'system', provider: 'system' },
        via: 'system',
        action,
        target: { type: 'user', ...(subject !== undefined && { id: subject }) },
        outcome: action === 'user.signin_refused' ? 'denied' : 'ok',
        ...(details && { details }),
      })
    },
  }
}
