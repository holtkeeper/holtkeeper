import type { ReactionSignal, ReviewSignalStore } from '@holtkeeper/store'
import { reactionsOf, sumReactions } from '@holtkeeper/store'

import type { Db } from './tables.ts'

/**
 * The SQL `ReviewSignalStore`: handled sources in `review_claims`, reaction counts in
 * `review_reactions`.
 */
export function postgresReviewSignals(db: () => Promise<Db>): ReviewSignalStore {
  return {
    async claim(key, at) {
      const { sql, t } = await db()
      const rows = await sql`
        INSERT INTO ${t.reviewClaims} (key, at) VALUES (${key}, ${at})
        ON CONFLICT DO NOTHING RETURNING key`
      return rows.length > 0
    },
    async release(key) {
      const { sql, t } = await db()
      await sql`DELETE FROM ${t.reviewClaims} WHERE key = ${key}`
    },
    async putReactions(signal) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.reviewReactions} (repo, merge_request, note_id, data)
        VALUES (${signal.repo}, ${signal.mergeRequest}, ${signal.noteId}, ${sql.json(signal)})
        ON CONFLICT (repo, merge_request, note_id) DO UPDATE SET data = excluded.data`
    },
    async reactionTotals(filter) {
      const { sql, t } = await db()
      const rows: { data: ReactionSignal }[] = await sql`SELECT data FROM ${t.reviewReactions}`
      return sumReactions(
        rows.map((row) => row.data),
        filter?.repos,
      )
    },
    async reactions(filter) {
      const { sql, t } = await db()
      const rows: { data: ReactionSignal }[] =
        filter?.repo === undefined
          ? await sql`SELECT data FROM ${t.reviewReactions}`
          : await sql`SELECT data FROM ${t.reviewReactions} WHERE repo = ${filter.repo}`
      return reactionsOf(
        rows.map((row) => row.data),
        filter,
      )
    },
  }
}
