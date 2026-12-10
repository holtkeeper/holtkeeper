import type { KvStore, User, UserStore } from '@holtkeeper/store'

import type { PersonView } from './views.ts'

/** What the people views read besides the user store. */
export interface PeopleDeps {
  store: UserStore
  kv?: Pick<KvStore, 'get' | 'set'>
  now: () => Date
}

/** How often a signed-in request moves `User.lastSeenAt`. */
const touchEveryMs = 60_000

/** Records a signed-in request at most once a minute per user; a failed write never fails it. */
export async function touchLastSeen(
  deps: Pick<PeopleDeps, 'store' | 'now'>,
  user: User,
): Promise<void> {
  const now = deps.now()
  const last = user.lastSeenAt ? Date.parse(user.lastSeenAt) : Number.NaN
  if (now.getTime() - last < touchEveryMs) return
  try {
    await deps.store.touchUser(user.id, now.toISOString())
  } catch {
    return
  }
}

/** The name and avatar of the person behind `createdBy`, when it names a user. */
export async function creatorOf(
  store: UserStore,
  createdBy: string | undefined,
  avatarUrl: (user: User) => string,
): Promise<PersonView | undefined> {
  const creator = createdBy ? await store.getUser(createdBy) : undefined
  return creator && { name: creator.name, avatarUrl: avatarUrl(creator) }
}
