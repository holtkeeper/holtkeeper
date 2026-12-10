import { type Grant, type Principal, accessGrants } from '@holtkeeper/access'
import type { KvStore, RepoAccess, User, UserStore } from '@holtkeeper/store'

import { adminGrants } from './manage.ts'

/** What `principalFor` reads; built once by the provider. */
export interface AccessDeps {
  store: UserStore
  kv?: Pick<KvStore, 'get' | 'set'>
  /** Provider key of sign-in identities, e.g. `gitlab`. */
  provider: string
  superAdmins: readonly string[]
  manageLevel: number
  cacheMs: number
  now: () => Date
}

/** Who a stored user is now: super admin, derived repository access, principal. */
export interface Access {
  /** The user's current principal, or `undefined` when disabled or no longer allowed in. */
  principalFor(user: User): Promise<Principal | undefined>
  isSuperAdmin(user: User): Promise<boolean>
  /**
   * Whether `username` with numeric `subject` is a configured super admin. The first match pins
   * the subject; a later match with another subject is `'mismatch'`.
   */
  checkSuperAdmin(username: string, subject: string): Promise<boolean | 'mismatch'>
  rows(userId: string): Promise<RepoAccess[]>
  invalidate(userId: string): void
}

const superAdminKey = (username: string) => `auth:super-admin:${username.toLowerCase()}`

/** Whether the grants hold every action on everything. */
export const hasAdminGrant = (grants: readonly Grant[]) =>
  grants.some((grant) => grant.scope.all === true && grant.actions.includes('*'))

export function createAccess(deps: AccessDeps): Access {
  const names = new Set(deps.superAdmins.map((name) => name.toLowerCase()))
  const cache = new Map<string, { until: number; rows: RepoAccess[]; superAdmin: boolean }>()

  async function checkSuperAdmin(username: string, subject: string) {
    if (!names.has(username.toLowerCase())) return false
    if (!deps.kv) return true
    const pinned = await deps.kv.get(superAdminKey(username))
    if (typeof pinned === 'string') return pinned === subject ? true : ('mismatch' as const)
    await deps.kv.set(superAdminKey(username), subject)
    return true
  }

  async function isSuperAdmin(user: User): Promise<boolean> {
    if (!names.size) return false
    const identity = (await deps.store.listIdentities(user.id)).find(
      (each) => each.provider === deps.provider,
    )
    if (!identity?.username) return false
    return (await checkSuperAdmin(identity.username, identity.subject)) === true
  }

  async function load(user: User) {
    const now = deps.now().getTime()
    const hit = cache.get(user.id)
    if (hit && hit.until > now) return hit
    const [rows, superAdmin] = await Promise.all([
      deps.store.listRepoAccess(user.id),
      isSuperAdmin(user),
    ])
    const entry = { until: now + deps.cacheMs, rows, superAdmin }
    cache.set(user.id, entry)
    return entry
  }

  return {
    async principalFor(user) {
      if (user.disabled) return undefined
      const { rows, superAdmin } = await load(user)
      const derived = accessGrants(rows, deps.manageLevel)
      if (!superAdmin && user.grants.length === 0 && derived.length === 0) return undefined
      return {
        id: user.id,
        name: user.name,
        ...(user.email !== undefined && { email: user.email }),
        provider: 'users',
        grants: [
          ...(superAdmin && !hasAdminGrant(user.grants) ? adminGrants : []),
          ...user.grants,
          ...derived,
        ],
      }
    },
    isSuperAdmin: async (user) => (await load(user)).superAdmin,
    checkSuperAdmin,
    rows: async (userId) => deps.store.listRepoAccess(userId),
    invalidate: (userId) => void cache.delete(userId),
  }
}
