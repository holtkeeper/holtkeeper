import type { Action, Grant, Scope, UserRole } from '@holtkeeper/api'

import { normalizeScope } from './scope.ts'

/** The four presets People hands out, narrowest first. */
export const rolePresetIds = ['viewer', 'developer', 'maintainer', 'admin'] as const

export type RolePresetId = (typeof rolePresetIds)[number]

/** A preset, or `custom` for grants matching none, or `none` without grants. */
export type RoleId = RolePresetId | 'custom' | 'none'

interface RolePreset {
  label: string
  summary: string
  description: string
  /** `*` only for Admin, which always applies to every repository. */
  actions: readonly (Action | '*')[]
}

const viewer: readonly Action[] = [
  'repos:read',
  'analyses:read',
  'audits:read',
  'releases:read',
  'settings:read',
]
const developer: readonly Action[] = [...viewer, 'analyses:run', 'audits:run']
const maintainer: readonly Action[] = [...developer, 'releases:run', 'settings:write']

/** What each preset allows; a preset applies to one scope, except Admin, which is org-wide. */
export const rolePresets: Readonly<Record<RolePresetId, RolePreset>> = {
  viewer: {
    label: 'Viewer',
    summary: 'Read only',
    description: 'Reads health, libraries, releases and settings in its scope.',
    actions: viewer,
  },
  developer: {
    label: 'Developer',
    summary: 'Run analyzers',
    description: 'Viewer, plus runs analyzers and audits.',
    actions: developer,
  },
  maintainer: {
    label: 'Maintainer',
    summary: 'Run release steps, edit settings in scope',
    description:
      'Developer, plus runs release steps and edits settings and REVIEW.md in its scope.',
    actions: maintainer,
  },
  admin: {
    label: 'Admin',
    summary: 'Org-wide, including people and credentials',
    description: 'Everything on every repository: people, credentials, AI budget and integrations.',
    actions: ['*'],
  },
}

/** Words for every `RoleId`. */
export const roleNames: Readonly<Record<RoleId, string>> = {
  viewer: 'Viewer',
  developer: 'Developer',
  maintainer: 'Maintainer',
  admin: 'Admin',
  custom: 'Custom',
  none: 'No access',
}

const sameActions = (a: readonly (Action | '*')[], b: readonly (Action | '*')[]) =>
  a.length === b.length && new Set(a).size === b.length && b.every((action) => a.includes(action))

function mergeScopes(scopes: readonly Scope[]): Scope {
  if (scopes.some((scope) => scope.all)) return { all: true }
  return normalizeScope({
    repos: scopes.flatMap((scope) => scope.repos ?? []),
  })
}

/** How a set of grants reads in People: a preset with the scope it applies to, or not. */
type RoleMatch = { role: RolePresetId; scope: Scope } | { role: 'custom' | 'none' }

/**
 * The preset `grants` are exactly: Admin when any grant is `*` on every repository (the others add
 * nothing, as `roleOf` of `@holtkeeper/access` counts admins), else every grant allows the same
 * actions as one preset and the scope is the union of the grants' scopes. Anything else is
 * `custom`, which People shows as it is and never rewrites unless someone picks a preset.
 */
export function roleOf(grants: readonly Grant[]): RoleMatch {
  if (grants.length === 0) return { role: 'none' }
  if (grants.some((grant) => grant.scope.all && grant.actions.includes('*')))
    return { role: 'admin', scope: { all: true } }
  const preset = rolePresetIds.find(
    (id) =>
      id !== 'admin' &&
      grants.every((grant) => sameActions(grant.actions, rolePresets[id].actions)),
  )
  if (!preset) return { role: 'custom' }
  return { role: preset, scope: mergeScopes(grants.map((grant) => grant.scope)) }
}

/** The grants of a preset on `scope`; Admin ignores the scope and covers every repository. */
export function grantsForRole(role: RolePresetId, scope: Scope): Grant[] {
  if (role === 'admin') return [{ scope: { all: true }, actions: ['*'] }]
  return [{ scope: normalizeScope(scope), actions: [...rolePresets[role].actions] }]
}

/** Words for every `UserRole` of People. */
export const userRoleLabels: Readonly<Record<UserRole, string>> = {
  'super-admin': 'Super admin',
  admin: 'Admin',
  member: 'Member',
  agent: 'Agent',
  legacy: 'Legacy',
}

/** The tag tone of every `UserRole`. */
export const userRoleTone = {
  'super-admin': 'accent',
  admin: 'info',
  member: 'default',
  agent: 'default',
  legacy: 'warning',
} as const satisfies Record<UserRole, string>

/** What each `UserRole` means, for Settings › People & access. */
export const userRoleDescriptions: Readonly<Record<UserRole, string>> = {
  'super-admin':
    'Listed in the server config by GitLab username. Everything everywhere, and the only ones who make admins.',
  admin: 'Everything on every repository: people, credentials, AI budget and integrations.',
  member: 'Signed in with GitLab. Reads and manages the repositories their GitLab roles allow.',
  agent: 'An account without GitLab for AI agents and scripts, signing in with login links.',
  legacy:
    'An account from before GitLab sign-in. It cannot sign in any more; delete it unless the person signs in with GitLab again.',
}

/** `Manage` or `Read`: what a repository role from GitLab allows in Holtkeeper. */
export const repoRoleLabel = (role: 'manage' | 'read'): string =>
  role === 'manage' ? 'Manage' : 'Read'

const forgeLevelNames: Readonly<Record<number, string>> = {
  10: 'Guest',
  15: 'Planner',
  20: 'Reporter',
  30: 'Developer',
  40: 'Maintainer',
  50: 'Owner',
}

/** The GitLab role of an access level, e.g. `Developer` for 30; the number for unknown levels. */
export const forgeLevelLabel = (level: number): string => forgeLevelNames[level] ?? `Level ${level}`

/** The presets agent accounts get. */
export const agentPresets: readonly { id: 'viewer' | 'admin'; label: string; summary: string }[] = [
  { id: 'viewer', label: 'Viewer', summary: 'Reads every repository, changes nothing' },
  { id: 'admin', label: 'Admin', summary: 'Everything; only super admins give it' },
]

/** The preset an agent's grants match: `admin` for `*` on every repository, else `viewer`. */
export const agentPresetOf = (grants: readonly Grant[]): 'viewer' | 'admin' =>
  grants.some((grant) => grant.scope.all && grant.actions.includes('*')) ? 'admin' : 'viewer'

/**
 * The People role of the signed-in caller with the `users` provider: super admin from config,
 * admin, member (signed in with GitLab) or agent; `undefined` with other providers.
 */
export function callerRoleOf(session: {
  auth: { provider: string }
  principal: { grants: readonly Grant[] }
  superAdmin?: boolean
  signIn?: unknown
}): UserRole | undefined {
  if (session.auth.provider !== 'users') return undefined
  if (session.superAdmin) return 'super-admin'
  if (session.signIn === undefined) return 'agent'
  return session.principal.grants.some((grant) => grant.scope.all && grant.actions.includes('*'))
    ? 'admin'
    : 'member'
}
