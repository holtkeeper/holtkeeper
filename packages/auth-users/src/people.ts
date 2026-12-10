import { type TeamDefinition, teamKeySchema, teamsOfPrincipal } from '@holtkeeper/access'
import type { KvStore, User, UserStore } from '@holtkeeper/store'
import { z } from 'zod'

import type { PersonView } from './views.ts'

/** What the people views read besides the user store. */
export interface PeopleDeps {
  store: UserStore
  kv?: Pick<KvStore, 'get' | 'set'>
  /** The configured teams, read on every call; their members count as teams of the user. */
  teams?: () => Readonly<Record<string, TeamDefinition>>
  now: () => Date
}

const homeTeamsSchema = z.object({ homeTeams: z.array(teamKeySchema).optional() })

/**
 * The user's teams: the home teams they picked (the server keeps them under `prefs:<id>` in the
 * kv store), else the teams they are a member of (`deps.teams`) followed by every team their
 * grants name, without duplicates.
 */
export async function teamsOf(deps: PeopleDeps, user: User): Promise<string[]> {
  const stored = deps.kv ? homeTeamsSchema.safeParse(await deps.kv.get(`prefs:${user.id}`)) : null
  const picked = stored?.success ? stored.data.homeTeams : undefined
  const teams = picked ?? [
    ...(deps.teams ? teamsOfPrincipal(deps.teams(), user) : []),
    ...user.grants.flatMap((grant) => grant.scope.teams ?? []),
  ]
  return [...new Set(teams)]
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
