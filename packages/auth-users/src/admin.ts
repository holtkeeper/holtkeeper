import { type Grant, type Principal, can } from '@holtkeeper/access'
import type { User } from '@holtkeeper/store'
import { z } from 'zod'

import { hasAdminGrant } from './access.ts'
import type { Context } from './context.ts'
import { HttpError } from './errors.ts'
import { issueLink } from './links.ts'
import { type AccountKind, accountKind, adminGrants, presetGrants } from './manage.ts'
import type { AccessSyncStatus } from './views.ts'
import {
  type DeleteResult,
  type LinkResponse,
  type PeopleSummary,
  type UserAccessView,
  type UserView,
  toUserAccessView,
  toUserView,
} from './views.ts'

const global = { kind: 'global' } as const

/** Callers with global `users:read` see every user. */
const canSeeUsers = (caller: Principal) => can(caller, 'users:read', global)

/** Callers with global `users:write` (admins) manage users. */
const canManageUsers = (caller: Principal) => can(caller, 'users:write', global)

export const createAgentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  preset: z.enum(['viewer', 'admin']),
})

export const updateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  disabled: z.boolean().optional(),
  admin: z.boolean().optional(),
  preset: z.enum(['viewer', 'admin']).optional(),
})

const linkTtls = { '15m': 15 * 60_000, '1h': 3_600_000, '24h': 24 * 3_600_000 } as const

export const loginLinkSchema = z.object({ ttl: z.enum(['15m', '1h', '24h']).default('15m') })

const sameGrants = (a: readonly Grant[], b: readonly Grant[]) =>
  JSON.stringify(a) === JSON.stringify(b)

function requireRead(caller: Principal) {
  if (!canSeeUsers(caller)) throw new HttpError(403, 'you may not see people')
}

function requireAdmin(caller: Principal) {
  if (!canManageUsers(caller)) throw new HttpError(403, 'you may not manage people')
}

/** Whether the caller is a stored user who is a super admin right now. */
async function callerIsSuperAdmin(ctx: Context, caller: Principal): Promise<boolean> {
  if (caller.provider !== 'users') return false
  const user = await ctx.store.getUser(caller.id)
  return user !== undefined && (await ctx.access.isSuperAdmin(user))
}

async function targetUser(ctx: Context, id: string): Promise<User> {
  const user = await ctx.store.getUser(id)
  if (!user) throw new HttpError(404, 'user not found')
  return user
}

export async function listUsers(ctx: Context, caller: Principal): Promise<UserView[]> {
  requireRead(caller)
  const users = (await ctx.store.listUsers()).toSorted((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  )
  return Promise.all(users.map((user) => toUserView(ctx, user)))
}

export async function userAccess(
  ctx: Context,
  caller: Principal,
  id: string,
): Promise<UserAccessView> {
  requireRead(caller)
  return toUserAccessView(ctx, await targetUser(ctx, id))
}

async function link(
  ctx: Context,
  caller: Principal,
  user: User,
  ttlMs: number,
): Promise<LinkResponse> {
  const issued = await issueLink(ctx.store, {
    origin: ctx.origin,
    userId: user.id,
    ttlMs,
    now: ctx.now(),
    createdBy: caller.id,
  })
  return { user: await toUserView(ctx, user), ...issued }
}

/** Creates an agent account with a preset and returns its first login link (15 minutes). */
export async function createAgent(
  ctx: Context,
  caller: Principal,
  input: z.infer<typeof createAgentSchema>,
): Promise<LinkResponse> {
  requireAdmin(caller)
  if (input.preset === 'admin' && !(await callerIsSuperAdmin(ctx, caller)))
    throw new HttpError(403, 'only super admins may create admin agents')
  const user: User = {
    id: crypto.randomUUID(),
    name: input.name,
    grants: presetGrants(input.preset),
    disabled: false,
    sessionVersion: 1,
    createdAt: ctx.now().toISOString(),
    createdBy: caller.id,
  }
  await ctx.store.putUser(user)
  return link(ctx, caller, user, linkTtls['15m'])
}

/**
 * Applies a patch. Nobody changes themselves or a super admin from config; admin powers (the
 * `admin` flag, the admin preset, disabling an admin) need a super admin. Disable, admin and
 * preset changes end every session of the user.
 */
export async function updateUser(
  ctx: Context,
  caller: Principal,
  id: string,
  input: z.infer<typeof updateSchema>,
): Promise<UserView> {
  requireAdmin(caller)
  const user = await targetUser(ctx, id)
  if (user.id === caller.id) throw new HttpError(403, 'you may not change your own account here')
  if (await ctx.access.isSuperAdmin(user))
    throw new HttpError(403, 'super admins come from the config file')
  const kind = await accountKind(ctx.store, user)
  const agent = kind === 'agent'
  const superAdmin = await callerIsSuperAdmin(ctx, caller)
  const isAdmin = hasAdminGrant(user.grants)

  let grants = user.grants
  if (kind === 'legacy' && (input.admin !== undefined || input.preset !== undefined))
    throw new HttpError(400, 'legacy accounts cannot sign in; delete them instead')
  if (input.admin !== undefined) {
    if (agent) throw new HttpError(400, 'agent accounts use presets')
    grants = input.admin
      ? [...adminGrants, ...user.grants.filter((grant) => !hasAdminGrant([grant]))]
      : user.grants.filter((grant) => !hasAdminGrant([grant]))
  }
  if (input.preset !== undefined) {
    if (!agent) throw new HttpError(400, 'presets are for agent accounts')
    grants = presetGrants(input.preset)
  }
  const grantsChanged = !sameGrants(grants, user.grants)
  const disabledChanged = input.disabled !== undefined && input.disabled !== user.disabled
  if (
    !superAdmin &&
    ((grantsChanged && (isAdmin || hasAdminGrant(grants))) || (disabledChanged && isAdmin))
  )
    throw new HttpError(403, 'only super admins may change admins')

  const updated: User = {
    ...user,
    name: input.name ?? user.name,
    grants,
    disabled: input.disabled ?? user.disabled,
    sessionVersion:
      grantsChanged || disabledChanged ? user.sessionVersion + 1 : user.sessionVersion,
  }
  await ctx.store.putUser(updated)
  ctx.access.invalidate(user.id)
  return toUserView(ctx, updated)
}

/** A login link for an agent account; people with a sign-in identity never get one. */
export async function loginLink(
  ctx: Context,
  caller: Principal,
  id: string,
  input: z.infer<typeof loginLinkSchema>,
): Promise<LinkResponse> {
  requireAdmin(caller)
  const user = await targetUser(ctx, id)
  if (user.disabled) throw new HttpError(409, 'the account is disabled')
  if ((await accountKind(ctx.store, user)) !== 'agent')
    throw new HttpError(409, 'login links are only for agent accounts')
  if (hasAdminGrant(user.grants) && !(await callerIsSuperAdmin(ctx, caller)))
    throw new HttpError(403, 'only super admins may sign in as an admin agent')
  return link(ctx, caller, user, linkTtls[input.ttl])
}

/** Why `user` may not be deleted by `caller`, as an `HttpError`; `undefined` when it may. */
async function deleteRefusal(
  ctx: Context,
  caller: Principal,
  user: User,
  kind: AccountKind,
): Promise<HttpError | undefined> {
  if (user.id === caller.id) return new HttpError(403, 'you may not delete your own account')
  if (await ctx.access.isSuperAdmin(user))
    return new HttpError(403, 'super admins come from the config file')
  if (!hasAdminGrant(user.grants)) return undefined
  if (!(await callerIsSuperAdmin(ctx, caller)))
    return new HttpError(403, 'only super admins may delete admins')
  if (kind === 'legacy' || user.disabled) return undefined
  const others = await Promise.all(
    (await ctx.store.listUsers())
      .filter((each) => each.id !== user.id && !each.disabled && !each.legacy)
      .map(async (each) => hasAdminGrant(each.grants) || (await ctx.access.isSuperAdmin(each))),
  )
  return others.some(Boolean) ? undefined : new HttpError(409, 'the last admin cannot be deleted')
}

async function remove(ctx: Context, caller: Principal, user: User, kind: AccountKind) {
  await ctx.store.removeUser(user.id)
  ctx.access.invalidate(user.id)
  await ctx.host()?.forgetUser?.(user.id)
  await ctx.log(caller.id, 'user.deleted', user.id, { name: user.name, kind })
}

/**
 * Deletes one account for good: nobody deletes themselves or a super admin from config, admins
 * need a super admin, and the last enabled admin stays. Its sessions and tokens stop working at
 * once.
 */
export async function deleteAccount(
  ctx: Context,
  caller: Principal,
  id: string,
): Promise<DeleteResult> {
  requireAdmin(caller)
  const user = await targetUser(ctx, id)
  const kind = await accountKind(ctx.store, user)
  const refusal = await deleteRefusal(ctx, caller, user, kind)
  if (refusal) throw refusal
  await remove(ctx, caller, user, kind)
  return { deleted: [{ id: user.id, name: user.name, kind }], skipped: [] }
}

/**
 * Deletes every legacy account the caller may delete; the ones they may not (legacy admins for
 * callers who are not super admins) are skipped with the reason.
 */
export async function deleteLegacyAccounts(ctx: Context, caller: Principal): Promise<DeleteResult> {
  requireAdmin(caller)
  const result: DeleteResult = { deleted: [], skipped: [] }
  const legacy = (await ctx.store.listUsers()).filter((user) => user.legacy)
  for (const user of legacy) {
    // oxlint-disable-next-line no-await-in-loop -- one account at a time keeps the audit order
    const kind = await accountKind(ctx.store, user)
    if (kind !== 'legacy') continue
    // oxlint-disable-next-line no-await-in-loop -- see above
    const refusal = await deleteRefusal(ctx, caller, user, kind)
    if (refusal) {
      result.skipped.push({ id: user.id, name: user.name, reason: refusal.message })
      continue
    }
    // oxlint-disable-next-line no-await-in-loop -- see above
    await remove(ctx, caller, user, kind)
    result.deleted.push({ id: user.id, name: user.name, kind })
  }
  return result
}

const syncStatusKey = 'access:sync:status'

const isSyncStatus = (value: unknown): value is AccessSyncStatus =>
  typeof value === 'object' && value !== null && 'at' in value && 'forgeMatched' in value

/** Counts by role and the last access sweep. */
export async function summarizeUsers(ctx: Context, caller: Principal): Promise<PeopleSummary> {
  requireRead(caller)
  const views = await Promise.all(
    (await ctx.store.listUsers()).map((user) => toUserView(ctx, user)),
  )
  const enabled = views.filter((view) => !view.disabled)
  const stored = await ctx.kv?.get(syncStatusKey)
  const lastSync = isSyncStatus(stored) ? stored : undefined
  return {
    total: views.length,
    superAdmins: enabled.filter((view) => view.role === 'super-admin').length,
    admins: enabled.filter((view) => view.role === 'admin').length,
    members: enabled.filter((view) => view.role === 'member').length,
    agents: enabled.filter((view) => view.role === 'agent').length,
    legacy: views.filter((view) => view.role === 'legacy').length,
    disabled: views.length - enabled.length,
    noAccess: enabled.filter(
      (view) => view.role === 'member' && view.access.manage + view.access.read === 0,
    ).length,
    ...(lastSync && typeof lastSync === 'object' && { lastSync }),
  }
}
