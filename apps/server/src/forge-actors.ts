import type { Principal } from '@holtkeeper/access'
import type { User } from '@holtkeeper/store'

import type { ServerDeps } from './context.ts'

type Deps = Pick<ServerDeps, 'config' | 'auth' | 'store'>

const originOf = (url: string) => {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

/**
 * The sign-in provider (e.g. `gitlab`) whose accounts are the accounts of panel forge
 * `forgeId`: same kind and same origin. `undefined` when the forge is another instance.
 */
export function signInProviderFor(
  deps: Pick<Deps, 'config' | 'auth'>,
  forgeId: string,
): string | undefined {
  const signIn = deps.auth.signIn
  const forge = deps.config.forges[forgeId]
  if (!signIn || !forge || forge.kind !== signIn.provider) return undefined
  const origin = originOf(forge.url)
  return origin !== undefined && origin === originOf(signIn.url) ? signIn.provider : undefined
}

/** A forge account of panel forge `forgeId`: its numeric id and, when known, its username. */
export interface ForgeAccount {
  id?: string
  username?: string
}

/**
 * The Holtkeeper user behind a forge account: by numeric id, else (only without an id) by
 * username, case-insensitively. `undefined` when the forge is not the sign-in instance.
 */
async function userForForgeAccount(
  deps: Deps,
  forgeId: string,
  account: ForgeAccount,
): Promise<User | undefined> {
  const provider = signInProviderFor(deps, forgeId)
  if (!provider) return undefined
  const identity = account.id
    ? await deps.store.users.findIdentity(provider, account.id)
    : account.username
      ? await deps.store.users.findIdentityByUsername(provider, account.username)
      : undefined
  return identity ? deps.store.users.getUser(identity.userId) : undefined
}

/** The current principal of the user behind a forge account, if any and still allowed in. */
export async function principalForForgeAccount(
  deps: Deps,
  forgeId: string,
  account: ForgeAccount,
): Promise<Principal | undefined> {
  const user = await userForForgeAccount(deps, forgeId, account)
  return user && deps.auth.principalFor?.(user.id)
}

/** `superAdmin` and `signIn` of `GET /api/me` for a stored user. */
export async function signInAccountOf(
  deps: Pick<Deps, 'auth'>,
  userId: string,
): Promise<{
  superAdmin?: boolean
  signIn?: { provider: string; username: string; webUrl?: string }
}> {
  const account = await deps.auth.accountOf?.(userId)
  if (!account) return {}
  return {
    ...(account.superAdmin && { superAdmin: true }),
    ...(account.signIn && { signIn: account.signIn }),
  }
}
