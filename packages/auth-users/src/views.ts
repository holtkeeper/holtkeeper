import { type Grant, repoRoleOf } from '@holtkeeper/access'
import type { RepoAccess, Timestamp, User } from '@holtkeeper/store'

import { hasAdminGrant } from './access.ts'
import type { Context } from './context.ts'
import { creatorOf } from './people.ts'

/** Matches `PersonView` in `@holtkeeper/api`. */
export interface PersonView {
  name: string
  avatarUrl: string
}

/** Matches `UserRole` in `@holtkeeper/api`. */
export type UserRole = 'super-admin' | 'admin' | 'member' | 'agent' | 'legacy'

/** A user as the admin API returns it; matches `UserView` in `@holtkeeper/api`. */
export interface UserView {
  id: string
  name: string
  email?: string
  /** Manual grants only (admin flag, agent presets); repository access is in `access`. */
  grants: Grant[]
  disabled: boolean
  createdAt: Timestamp
  createdBy?: string
  creator?: PersonView
  gitlab?: { id: string; username: string; webUrl?: string }
  role: UserRole
  access: { manage: number; read: number; syncedAt?: Timestamp }
  /** `/api/avatars/<seed>.svg`; the seed is `avatarSeed` or the user id. */
  avatarUrl: string
  lastSeenAt?: Timestamp
}

/** Matches `RepoAccessView` in `@holtkeeper/api`. */
export interface RepoAccessView {
  forge: string
  path: string
  level: number
  role: 'manage' | 'read'
  source: RepoAccess['source']
  syncedAt: Timestamp
}

/** Matches `UserAccessView` in `@holtkeeper/api`. */
export interface UserAccessView {
  repos: RepoAccessView[]
  /** The level at and above which a repository is managed. */
  manageLevel: number
}

/** Matches `AccountView` in `@holtkeeper/api`. */
export interface AccountView extends UserView {
  repos: RepoAccessView[]
  manageLevel: number
}

/** Matches `AccessSyncStatus` in `@holtkeeper/api`. */
export interface AccessSyncStatus {
  at: Timestamp
  repos: number
  users: number
  added: number
  removed: number
  failed: { repo: string; error: string }[]
  forgeMatched: boolean
}

/** Matches `PeopleSummary` in `@holtkeeper/api`. */
export interface PeopleSummary {
  total: number
  superAdmins: number
  admins: number
  members: number
  agents: number
  /** Accounts from before GitLab sign-in that are not agent accounts, enabled or not. */
  legacy: number
  disabled: number
  /** Enabled GitLab members without any repository access left. */
  noAccess: number
  lastSync?: AccessSyncStatus
}

/** Matches `SignInRunFailure` in `@holtkeeper/api`. */
export type SignInRunFailure = 'no-access' | 'disabled' | 'failed' | 'timeout' | 'interrupted'

/** Matches `SignInProgress` in `@holtkeeper/api`. */
export interface SignInProgress {
  state: 'running' | 'done' | 'failed'
  provider: string
  username: string
  step: 'reading' | 'matching' | 'access'
  read: number
  total?: number
  tracked?: number
  failure?: SignInRunFailure
  next?: string
}

/** Matches `LinkResponse` in `@holtkeeper/api`. */
export interface LinkResponse {
  user: UserView
  link: string
  expiresAt: Timestamp
}

/** Matches `DeleteUsersResult` in `@holtkeeper/api`. */
export interface DeleteResult {
  deleted: { id: string; name: string; kind: 'gitlab' | 'agent' | 'legacy' }[]
  skipped: { id: string; name: string; reason: string }[]
}

/** Matches `UserList` in `@holtkeeper/api`. */
export interface UserList {
  users: UserView[]
}

const avatarUrl = (seed: string) => `/api/avatars/${encodeURIComponent(seed)}.svg`

const avatarOf = (user: User) => avatarUrl(user.avatarSeed ?? user.id)

const toRepoAccessView = (row: RepoAccess, manageLevel: number): RepoAccessView => ({
  forge: row.forge,
  path: row.path,
  level: row.level,
  role: repoRoleOf(row.level, manageLevel) === 'manage' ? 'manage' : 'read',
  source: row.source,
  syncedAt: row.syncedAt,
})

export async function toUserView(ctx: Context, user: User): Promise<UserView> {
  const [identities, creator, rows, superAdmin] = await Promise.all([
    ctx.store.listIdentities(user.id),
    creatorOf(ctx.store, user.createdBy, avatarOf),
    ctx.store.listRepoAccess(user.id),
    ctx.access.isSuperAdmin(user),
  ])
  const identity = identities.find((each) => each.provider === ctx.signIn.id)
  const role: UserRole = superAdmin
    ? 'super-admin'
    : identities.length === 0
      ? user.legacy
        ? 'legacy'
        : 'agent'
      : hasAdminGrant(user.grants)
        ? 'admin'
        : 'member'
  const manage = rows.filter((row) => repoRoleOf(row.level, ctx.manageLevel) === 'manage').length
  const read = rows.filter((row) => repoRoleOf(row.level, ctx.manageLevel) === 'read').length
  const syncedAt = rows
    .map((row) => row.syncedAt)
    .toSorted()
    .at(-1)
  return {
    id: user.id,
    name: user.name,
    ...(user.email !== undefined && { email: user.email }),
    grants: user.grants,
    disabled: user.disabled,
    createdAt: user.createdAt,
    ...(user.createdBy !== undefined && { createdBy: user.createdBy }),
    ...(creator && { creator }),
    ...(identity && {
      gitlab: {
        id: identity.subject,
        username: identity.username ?? identity.subject,
        ...(identity.username && { webUrl: `${ctx.signIn.url}/${identity.username}` }),
      },
    }),
    role,
    access: { manage, read, ...(syncedAt && { syncedAt }) },
    avatarUrl: avatarOf(user),
    ...(user.lastSeenAt && { lastSeenAt: user.lastSeenAt }),
  }
}

export async function toUserAccessView(ctx: Context, user: User): Promise<UserAccessView> {
  const rows = await ctx.store.listRepoAccess(user.id)
  return {
    repos: rows.map((row) => toRepoAccessView(row, ctx.manageLevel)),
    manageLevel: ctx.manageLevel,
  }
}
