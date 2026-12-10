import type { CatalogReach, PersonView, Scope, UserRole, UserView } from '@holtkeeper/api'

import { formatRelative } from './format.ts'

/** Up to two initials of a name, `?` when it has none. */
export const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || '?'

/** Generated avatar of an id that is not a known user, e.g. a service account. */
export const avatarOf = (seed: string): string => `/api/avatars/${encodeURIComponent(seed)}.svg`

/** How an actor or a person named by id is shown: the user's name and avatar, else the raw id. */
export const personOf = (
  people: Readonly<Record<string, PersonView>>,
  id: string,
): PersonView & { known: boolean } => {
  const person = people[id]
  return person ? { ...person, known: true } : { name: id, avatarUrl: avatarOf(id), known: false }
}

/**
 * How the actor of an audit event is shown: the user as they are now, or the name the event
 * recorded, marked `(deleted)` for a `users` account that no longer exists.
 */
export const actorPersonOf = (
  people: Readonly<Record<string, PersonView>>,
  actor: { id: string; name: string; provider: string },
): PersonView & { known: boolean } => {
  const known = personOf(people, actor.id)
  if (known.known) return known
  return { ...known, name: actor.provider === 'users' ? `${actor.name} (deleted)` : actor.name }
}

/**
 * Where a person stands: signing in, a GitLab member whose repository access is gone (they cannot
 * sign in until GitLab gives them a tracked repository again), or switched off.
 */
export type UserStatus = 'active' | 'no-access' | 'disabled'

/** A person's `UserStatus`: disabled wins; only GitLab members can lose all access. */
export const userStatusOf = (user: UserView): UserStatus =>
  user.disabled
    ? 'disabled'
    : user.role === 'member' && user.access.manage + user.access.read === 0
      ? 'no-access'
      : 'active'

/** Words for every `UserStatus`. */
export const userStatusLabels: Readonly<Record<UserStatus, string>> = {
  active: 'Active',
  'no-access': 'No access',
  disabled: 'Disabled',
}

/** The tag tone of every `UserStatus`. */
export const userStatusTone = {
  active: 'success',
  'no-access': 'warning',
  disabled: 'default',
} as const satisfies Record<UserStatus, string>

/** `12 manage · 30 read`, `Everything` for admins, `None` without repositories. */
export function accessLabel(user: UserView): string {
  if (user.role === 'legacy') return 'Cannot sign in'
  if (user.role === 'super-admin' || user.role === 'admin') return 'Everything'
  const { manage, read } = user.access
  if (user.role === 'agent' && manage + read === 0) return 'Reads everything'
  const parts = [manage ? `${manage} manage` : '', read ? `${read} read` : ''].filter(Boolean)
  return parts.join(' · ') || 'None'
}

/** The line under a person's name: `@username`, `Legacy account` or `Agent account`. */
export const accountLine = (user: UserView): string =>
  user.gitlab
    ? `@${user.gitlab.username}`
    : user.role === 'legacy'
      ? 'Legacy account'
      : 'Agent account'

/** `just now`, `3 hours ago` or `Never`. */
export const lastSeenLabel = (user: UserView, now: Date): string =>
  user.lastSeenAt ? formatRelative(user.lastSeenAt, now) : 'Never'

/** `All repositories`, `acme/**`, `acme/**, tools/* +1`, or `Nothing` for a scope. */
export function scopeLabel(scope: Scope): string {
  if (scope.all) return 'All repositories'
  const parts = scope.repos ?? []
  const [only] = parts
  if (parts.length === 0 || only === undefined) return 'Nothing'
  if (parts.length === 1) return only
  return parts.length > 2
    ? `${parts.slice(0, 2).join(', ')} +${parts.length - 2}`
    : parts.join(', ')
}

/** What the People table filters by; empty lists match everyone. */
export interface PeopleFilter {
  query: string
  roles: readonly UserRole[]
  statuses: readonly UserStatus[]
}

/** The filter People opens with: everyone who is not disabled. */
export const defaultPeopleFilter: PeopleFilter = {
  query: '',
  roles: [],
  statuses: ['active', 'no-access'],
}

/** Whether a person passes the filter; the query matches name, email and GitLab username. */
export function matchesPeople(user: UserView, filter: PeopleFilter): boolean {
  const query = filter.query.trim().toLowerCase()
  if (
    query &&
    ![user.name, user.email ?? '', user.gitlab?.username ?? ''].some((text) =>
      text.toLowerCase().includes(query),
    )
  )
    return false
  if (filter.roles.length && !filter.roles.includes(user.role)) return false
  if (filter.statuses.length && !filter.statuses.includes(userStatusOf(user))) return false
  return true
}

/** The `access.catalogReach` levels, narrowest first, with what each one actually lets people read. */
export const reachLevels: readonly {
  level: CatalogReach
  label: string
  description: string
}[] = [
  {
    level: 'off',
    label: 'Own repositories only',
    description:
      "Only the repositories a person's grants cover. Agents working without an asker stay within the repository they work on.",
  },
  {
    level: 'metadata',
    label: 'Catalog of every repository',
    description:
      'Anyone who reads some repository also reads every repository’s packages and versions, public API, stack, usage counts and notes marked shared. No code.',
  },
  {
    level: 'snippets',
    label: 'Catalog and usage code of every repository',
    description:
      'The catalog plus the code of how other repositories use a package: usages and upgrade call sites.',
  },
]
