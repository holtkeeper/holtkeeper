import { type Grant, READ_ACTIONS } from '@holtkeeper/access'
import type { AuditStore, User, UserStore } from '@holtkeeper/store'

import { type IssuedLink, issueLink } from './links.ts'

/** Grants of an administrator: every action on everything. */
export const adminGrants: Grant[] = [{ scope: { all: true }, actions: ['*'] }]

/** Grants of a viewer agent: every repository read action on everything. */
export const viewerGrants: Grant[] = [{ scope: { all: true }, actions: [...READ_ACTIONS] }]

/** Grant presets an agent account can hold. */
export type AgentPreset = 'viewer' | 'admin'

export const presetGrants = (preset: AgentPreset): Grant[] =>
  structuredClone(preset === 'admin' ? adminGrants : viewerGrants)

export interface ManageOptions {
  store: UserStore
  audit?: Pick<AuditStore, 'append'>
  /** Who acts, recorded as `createdBy` and audit actor (via `system`), e.g. `cli`. */
  actor: string
  now?: () => Date
}

/** The user whose id, email or exact name is `ref`; a name shared by several users matches none. */
export async function findUser(store: UserStore, ref: string): Promise<User | undefined> {
  const direct = (await store.getUser(ref)) ?? (await store.findUserByEmail(ref))
  if (direct) return direct
  const named = (await store.listUsers()).filter((user) => user.name === ref)
  return named.length === 1 ? named[0] : undefined
}

/** Whether the user signs in through a provider (and so is not an agent account). */
export const hasSignInIdentity = async (store: UserStore, user: User) =>
  (await store.listIdentities(user.id)).length > 0

/**
 * Creates an enabled agent account (no sign-in identity, signs in only through login links),
 * bypassing permission checks: only for operators with access to the store.
 */
export async function createUser(
  options: ManageOptions,
  input: { name: string; grants: Grant[] },
): Promise<User> {
  const now = (options.now ?? (() => new Date()))()
  const user: User = {
    id: crypto.randomUUID(),
    name: input.name,
    grants: input.grants,
    disabled: false,
    sessionVersion: 1,
    createdAt: now.toISOString(),
    createdBy: options.actor,
  }
  await options.store.putUser(user)
  await options.audit?.append({
    at: now.toISOString(),
    actor: { id: options.actor, name: options.actor, provider: 'system' },
    via: 'system',
    action: 'user.created',
    target: { type: 'user', id: user.id },
    outcome: 'ok',
    details: { name: user.name, grants: user.grants, via: 'agent' },
  })
  return user
}

/**
 * A single-use login link for an agent account: `/api/auth/link/<token>/login` signs the holder
 * in, e.g. an AI agent driving the web UI. Throws for users with a sign-in identity: a link for a
 * person would let its holder impersonate them. `origin` is the public origin of the web UI.
 */
export async function issueUserLink(
  options: ManageOptions,
  input: { user: User; origin: string; ttlMs: number },
): Promise<IssuedLink> {
  if (await hasSignInIdentity(options.store, input.user))
    throw new Error(`${input.user.name} signs in with GitLab; login links are for agent accounts`)
  const now = (options.now ?? (() => new Date()))()
  const issued = await issueLink(options.store, {
    origin: input.origin.replace(/\/+$/, ''),
    userId: input.user.id,
    ttlMs: input.ttlMs,
    now,
    createdBy: options.actor,
  })
  await options.audit?.append({
    at: now.toISOString(),
    actor: { id: options.actor, name: options.actor, provider: 'system' },
    via: 'system',
    action: 'user.link_issued',
    target: { type: 'user', id: input.user.id },
    outcome: 'ok',
    details: { purpose: 'login', expiresAt: issued.expiresAt },
  })
  return issued
}
