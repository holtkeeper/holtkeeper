import type { Database } from 'bun:sqlite'

import type {
  ReviewGate,
  ReviewGateLevel,
  ReviewGateStore,
  ReviewRequestVia,
} from '@holtkeeper/store'

interface GateRow {
  forge: string
  repo: string
  merge_request: number
  level: ReviewGateLevel
  note_id: string | null
  opted_out_at: string | null
  requested_at: string | null
  requested_by: string | null
  requested_via: ReviewRequestVia | null
  requested_head: string | null
  requests: number
  requests_since: string | null
  closed_at: string | null
  created_at: string
  updated_at: string
}

const toGate = (row: GateRow): ReviewGate => ({
  repo: { forge: row.forge, path: row.repo },
  mergeRequest: row.merge_request,
  level: (row.level as string) === 'silent' ? 'no-offer' : row.level,
  ...(row.note_id !== null && { noteId: row.note_id }),
  ...(row.opted_out_at !== null && { optedOutAt: row.opted_out_at }),
  ...(row.requested_at !== null && { requestedAt: row.requested_at }),
  ...(row.requested_by !== null && { requestedBy: row.requested_by }),
  ...(row.requested_via !== null && { requestedVia: row.requested_via }),
  ...(row.requested_head !== null && { requestedHead: row.requested_head }),
  requests: row.requests,
  ...(row.requests_since !== null && { requestsSince: row.requests_since }),
  ...(row.closed_at !== null && { closedAt: row.closed_at }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const values = (gate: ReviewGate) =>
  [
    gate.level,
    gate.noteId ?? null,
    gate.optedOutAt ?? null,
    gate.requestedAt ?? null,
    gate.requestedBy ?? null,
    gate.requestedVia ?? null,
    gate.requestedHead ?? null,
    gate.requests,
    gate.requestsSince ?? null,
    gate.closedAt ?? null,
    gate.createdAt,
    gate.updatedAt,
  ] as const

/** The SQLite `ReviewGateStore`, one row per merge request in `review_gates`. */
export function sqliteReviewGates(db: Database): ReviewGateStore {
  const sql = {
    get: db.query<GateRow, [string, string, number]>(
      'SELECT * FROM review_gates WHERE forge = ? AND repo = ? AND merge_request = ?',
    ),
    create: db.prepare(
      `INSERT INTO review_gates (forge, repo, merge_request, level, note_id, opted_out_at,
         requested_at, requested_by, requested_via, requested_head, requests, requests_since,
         closed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    ),
    update: db.prepare(
      `UPDATE review_gates SET level = ?, note_id = ?, opted_out_at = ?, requested_at = ?,
         requested_by = ?, requested_via = ?, requested_head = ?, requests = ?,
         requests_since = ?, closed_at = ?, created_at = ?, updated_at = ?
       WHERE forge = ? AND repo = ? AND merge_request = ? AND updated_at = ?`,
    ),
    remove: db.prepare(
      'DELETE FROM review_gates WHERE forge = ? AND repo = ? AND merge_request = ?',
    ),
    prune: db.prepare('DELETE FROM review_gates WHERE closed_at IS NOT NULL AND closed_at < ?'),
  }
  return {
    get: async (repo, mergeRequest) => {
      const row = sql.get.get(repo.forge, repo.path, mergeRequest)
      return row ? toGate(row) : undefined
    },
    create: async (gate) =>
      sql.create.run(gate.repo.forge, gate.repo.path, gate.mergeRequest, ...values(gate)).changes >
      0,
    update: async (gate, expectedUpdatedAt) =>
      sql.update.run(
        ...values(gate),
        gate.repo.forge,
        gate.repo.path,
        gate.mergeRequest,
        expectedUpdatedAt,
      ).changes > 0,
    async remove(repo, mergeRequest) {
      sql.remove.run(repo.forge, repo.path, mergeRequest)
    },
    prune: async (before) => sql.prune.run(before).changes,
  }
}
