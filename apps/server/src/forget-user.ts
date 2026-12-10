import type { Store } from '@holtkeeper/store'

import { removeTokensOf } from './api-surface/tokens.ts'
import { preferencesKey } from './preferences.ts'
import { snoozesKey } from './snoozes.ts'

/**
 * Drops what the server keeps for a deleted user outside the user store: MCP and API tokens,
 * preferences, snoozes, and chat read markers and mutes. Chat messages and audit events stay.
 */
export async function forgetUser(store: Pick<Store, 'kv' | 'chat'>, userId: string): Promise<void> {
  const kv = store.kv
  if (kv) {
    await removeTokensOf(kv, userId)
    await kv.delete(preferencesKey(userId))
    await kv.delete(snoozesKey(userId))
  }
  await store.chat.forgetUser(userId)
}
