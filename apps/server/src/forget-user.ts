import type { Store } from '@holtkeeper/store'

import { removeTokensOf } from './api-surface/tokens.ts'
import { preferencesKey } from './preferences.ts'
import { snoozesKey } from './snoozes.ts'

/**
 * Drops what the server keeps for a deleted user outside the user store: MCP and API tokens,
 * preferences and snoozes. Audit events stay.
 */
export async function forgetUser(store: Pick<Store, 'kv'>, userId: string): Promise<void> {
  const kv = store.kv
  if (!kv) return
  await removeTokensOf(kv, userId)
  await kv.delete(preferencesKey(userId))
  await kv.delete(snoozesKey(userId))
  await kv.delete(`forge:acting-token:${userId}`)
  await kv.delete(`jira-user:${userId}`)
}
