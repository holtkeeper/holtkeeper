import type { CrossTeamLevel, PersonView, Scope, UserRole, UserView } from '@holtkeeper/api'

import { formatRelative } from './format.ts'
import { type TeamTitleOf, keyAsTitle } from './team-titles.ts'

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
  if (user.role === 'super-admin' || user.role === 'admin') return 'Everything'
  const { manage, read } = user.access
  if (user.role === 'agent' && manage + read === 0) return 'Reads everything'
  const parts = [manage ? `${manage} manage` : '', read ? `${read} read` : ''].filter(Boolean)
  return parts.join(' · ') || 'None'
}

/** `just now`, `3 hours ago` or `Never`. */
export const lastSeenLabel = (user: UserView, now: Date): string =>
  user.lastSeenAt ? formatRelative(user.lastSeenAt, now) : 'Never'

/** `All repositories`, `Team Widgets`, `Widgets, acme/** +1`, or `Nothing` for a scope. */
export function scopeLabel(scope: Scope, titleOf: TeamTitleOf = keyAsTitle): string {
  if (scope.all) return 'All repositories'
  const parts = [...(scope.teams ?? []).map(titleOf), ...(scope.repos ?? [])]
  const [only] = parts
  if (parts.length === 0 || only === undefined) return 'Nothing'
  if (parts.length === 1) return scope.teams?.length ? `Team ${only}` : only
  return parts.length > 2
    ? `${parts.slice(0, 2).join(', ')} +${parts.length - 2}`
    : parts.join(', ')
}

/** What the People table filters by; empty lists match everyone. */
export interface PeopleFilter {
  query: string
  roles: readonly UserRole[]
  teams: readonly string[]
  statuses: readonly UserStatus[]
}

/** The filter People opens with: everyone who is not disabled. */
export const defaultPeopleFilter: PeopleFilter = {
  query: '',
  roles: [],
  teams: [],
  statuses: ['active', 'no-access'],
}

/** Whether a person passes the filter; the query matches name, email, GitLab username and teams. */
export function matchesPeople(user: UserView, filter: PeopleFilter): boolean {
  const query = filter.query.trim().toLowerCase()
  const teams = user.teams ?? []
  if (
    query &&
    ![user.name, user.email ?? '', user.gitlab?.username ?? '', ...teams].some((text) =>
      text.toLowerCase().includes(query),
    )
  )
    return false
  if (filter.roles.length && !filter.roles.includes(user.role)) return false
  if (filter.teams.length && !teams.some((team) => filter.teams.includes(team))) return false
  if (filter.statuses.length && !filter.statuses.includes(userStatusOf(user))) return false
  return true
}

/** Every team among the people, sorted. */
export const teamOptions = (users: readonly UserView[]): string[] =>
  [...new Set(users.flatMap((user) => user.teams ?? []))].toSorted((a, b) => a.localeCompare(b))

/** The `access.crossTeam` levels, narrowest first, with what each one actually lets people read. */
export const reachLevels: readonly {
  level: CrossTeamLevel
  label: string
  description: string
}[] = [
  {
    level: 'off',
    label: 'Own teams only',
    description:
      "Only the repositories a person's grants cover. Agents working without an asker stay within the teams of the repository they work on.",
  },
  {
    level: 'metadata',
    label: 'Catalog of every team',
    description:
      'Anyone who reads some repository also reads every repository’s packages and versions, public API, stack, usage counts and notes marked shared. No code.',
  },
  {
    level: 'snippets',
    label: 'Catalog and usage code of every team',
    description:
      'The catalog plus the code of how other teams use a package: usages and upgrade call sites.',
  },
]
