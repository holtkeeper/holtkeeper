import type { AccessSyncStatus } from './types.ts'

/**
 * `GET /api/auth/admin/summary`: enabled users by role, legacy accounts (enabled or not), disabled
 * users, enabled GitLab members without any repository access left (`noAccess`), and the last
 * access sweep.
 */
export interface PeopleSummary {
  total: number
  superAdmins: number
  admins: number
  members: number
  agents: number
  legacy: number
  disabled: number
  noAccess: number
  lastSync?: AccessSyncStatus
}
