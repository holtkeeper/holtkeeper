import type { Action, Grant } from './model.ts'

/** Minimum forge role that manages a repository in Holtkeeper. */
export type ManageRole = 'reporter' | 'developer' | 'maintainer' | 'owner'

/**
 * Provider-neutral numeric access levels, GitLab's numbers: 10 guest, 15 planner, 20 reporter,
 * 30 developer, 40 maintainer, 50 owner. Below `guest` (minimal access) grants nothing.
 */
export const forgeAccessLevels = {
  guest: 10,
  planner: 15,
  reporter: 20,
  developer: 30,
  maintainer: 40,
  owner: 50,
} as const

/** The level each `ManageRole` stands for. */
export const manageLevels: Readonly<Record<ManageRole, number>> = {
  reporter: forgeAccessLevels.reporter,
  developer: forgeAccessLevels.developer,
  maintainer: forgeAccessLevels.maintainer,
  owner: forgeAccessLevels.owner,
}

/** Whether `value` names a `ManageRole`. */
export const isManageRole = (value: string): value is ManageRole =>
  Object.hasOwn(manageLevels, value)

/** What a repository member below the manage level may do on that repository. */
export const READ_ACTIONS: readonly Action[] = [
  'repos:read',
  'analyses:read',
  'audits:read',
  'releases:read',
  'knowledge:read',
  'settings:read',
]

/** What a repository member at or above the manage level may do on that repository. */
export const MANAGE_ACTIONS: readonly Action[] = [
  ...READ_ACTIONS,
  'analyses:run',
  'audits:run',
  'knowledge:write',
  'releases:run',
  'settings:write',
  'ai:read',
]

/** One person's access level on one repository. */
export interface RepoLevel {
  forge: string
  path: string
  level: number
}

/**
 * Grants for a person's repository levels: at most one read grant and one manage grant, each
 * scoped to exact `forge:path` patterns. Levels below guest are ignored; never a global scope.
 */
export function accessGrants(rows: readonly RepoLevel[], manageLevel: number): Grant[] {
  const manage: string[] = []
  const read: string[] = []
  for (const row of rows) {
    if (row.level < forgeAccessLevels.guest) continue
    ;(row.level >= manageLevel ? manage : read).push(`${row.forge}:${row.path}`)
  }
  const grants: Grant[] = []
  if (manage.length)
    grants.push({ scope: { repos: manage.toSorted() }, actions: [...MANAGE_ACTIONS] })
  if (read.length) grants.push({ scope: { repos: read.toSorted() }, actions: [...READ_ACTIONS] })
  return grants
}

/** Holtkeeper's reading of a forge level: `manage`, `read`, or `none` below guest. */
export function repoRoleOf(level: number, manageLevel: number): 'manage' | 'read' | 'none' {
  if (level < forgeAccessLevels.guest) return 'none'
  return level >= manageLevel ? 'manage' : 'read'
}
