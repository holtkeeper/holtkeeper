import type { SlackReviewStatus } from '@holtkeeper/store'

import type { ServerDeps } from '../context.ts'
import type { SlackApi } from '../slack/client.ts'
import { slackConnection } from '../slack/connection.ts'
import { slackEmojiCatalog } from '../slack/emoji.ts'

const goneErrors = new Set(['message_not_found', 'channel_not_found', 'not_in_channel'])

const MAX_TRACKED = 2000

export type SlackOpsReactionState = 'working' | 'done' | 'failed'

const statusOf: Record<SlackOpsReactionState, SlackReviewStatus> = {
  working: 'reviewing',
  done: 'clean',
  failed: 'changes',
}

/**
 * Status reactions on Slack messages the release agent handles, drawn from the review status
 * emoji (custom Holtkeeper set with standard fallbacks and the workspace overrides): working is
 * the review's "reviewing", done its "clean", failed its "changes". `set` swaps whatever the agent
 * put on a message for the new state; `undefined` clears it. Returns false for a message Slack no
 * longer has.
 */
export function slackOpsReactions(deps: Pick<ServerDeps, 'store' | 'vault' | 'now'>) {
  const catalog = slackEmojiCatalog({ store: deps.store, now: deps.now })
  const tracked = new Map<string, string[]>()

  const track = (key: string, names: string[]) => {
    if (names.length) tracked.set(key, names)
    else tracked.delete(key)
    if (tracked.size > MAX_TRACKED) {
      const oldest = tracked.keys().next().value
      if (oldest !== undefined) tracked.delete(oldest)
    }
  }

  const set = async (
    api: SlackApi,
    channel: string,
    ts: string,
    state: SlackOpsReactionState | undefined,
  ): Promise<boolean> => {
    const key = `${channel}:${ts}`
    const current = tracked.get(key) ?? []
    const connection = state ? await slackConnection(deps) : undefined
    const choice =
      connection && state ? await catalog.choose(connection, statusOf[state]) : undefined
    const wanted = choice?.name
    const remaining: string[] = []
    for (const name of current) {
      if (name === wanted) {
        remaining.push(name)
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- at most two reactions per message
      const removed = await api.removeReaction({ channel, ts, name })
      if (removed.error && goneErrors.has(removed.error)) {
        track(key, [])
        return false
      }
      if (!removed.ok) remaining.push(name)
    }
    if (!connection || !choice || remaining.includes(choice.name)) {
      track(key, remaining)
      return true
    }
    let name = choice.name
    let added = await api.addReaction({ channel, ts, name })
    if (added.error === 'invalid_name' && choice.fallback) {
      await catalog.remember(connection, name, false)
      name = choice.fallback
      added = await api.addReaction({ channel, ts, name })
    } else if (added.ok && choice.fallback && choice.known === undefined) {
      await catalog.remember(connection, name, true)
    }
    if (added.error && goneErrors.has(added.error)) {
      track(key, [])
      return false
    }
    track(key, added.ok ? [...remaining, name] : remaining)
    return true
  }

  return { set }
}
