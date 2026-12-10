import type { Database } from 'bun:sqlite'

import type { ReactionSignal, ReviewSignalStore } from '@holtkeeper/store'
import { reactionsOf, sumReactions } from '@holtkeeper/store'

interface DataRow {
  data: string
}

const toSignal = (row: DataRow): ReactionSignal => JSON.parse(row.data)

/**
 * The SQLite `ReviewSignalStore`: handled sources in `review_claims`, reaction counts in
 * `review_reactions`.
 */
export function sqliteReviewSignals(db: Database): ReviewSignalStore {
  const sql = {
    claim: db.prepare('INSERT INTO review_claims (key, at) VALUES (?, ?) ON CONFLICT DO NOTHING'),
    release: db.prepare('DELETE FROM review_claims WHERE key = ?'),
    putReactions: db.prepare(
      `INSERT INTO review_reactions (repo, merge_request, note_id, data) VALUES (?, ?, ?, ?)
       ON CONFLICT (repo, merge_request, note_id) DO UPDATE SET data = excluded.data`,
    ),
    reactions: db.query<DataRow, []>('SELECT data FROM review_reactions'),
    reactionsOfRepo: db.query<DataRow, [string]>(
      'SELECT data FROM review_reactions WHERE repo = ?',
    ),
  }
  return {
    claim: async (key, at) => sql.claim.run(key, at).changes > 0,
    async release(key) {
      sql.release.run(key)
    },
    async putReactions(signal) {
      sql.putReactions.run(signal.repo, signal.mergeRequest, signal.noteId, JSON.stringify(signal))
    },
    reactionTotals: async (filter) =>
      sumReactions(sql.reactions.all().map(toSignal), filter?.repos),
    reactions: async (filter) =>
      reactionsOf(
        (filter?.repo === undefined
          ? sql.reactions.all()
          : sql.reactionsOfRepo.all(filter.repo)
        ).map(toSignal),
        filter,
      ),
  }
}
