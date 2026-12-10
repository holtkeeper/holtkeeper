import type {
  ReviewGate,
  ReviewGateLevel,
  ReviewGateStore,
  ReviewRequestVia,
} from '@holtkeeper/store'

import { type PgTimestamp, iso } from './rows.ts'
import type { Db } from './tables.ts'

interface GateRow {
  forge: string
  repo: string
  merge_request: number
  level: ReviewGateLevel
  note_id: string | null
  opted_out_at: PgTimestamp | null
  requested_at: PgTimestamp | null
  requested_by: string | null
  requested_via: ReviewRequestVia | null
  requested_head: string | null
  requests: number
  requests_since: PgTimestamp | null
  closed_at: PgTimestamp | null
  created_at: PgTimestamp
  updated_at: PgTimestamp
}

const toGate = (row: GateRow): ReviewGate => ({
  repo: { forge: row.forge, path: row.repo },
  mergeRequest: row.merge_request,
  level: (row.level as string) === 'silent' ? 'no-offer' : row.level,
  ...(row.note_id !== null && { noteId: row.note_id }),
  ...(row.opted_out_at !== null && { optedOutAt: iso(row.opted_out_at) }),
  ...(row.requested_at !== null && { requestedAt: iso(row.requested_at) }),
  ...(row.requested_by !== null && { requestedBy: row.requested_by }),
  ...(row.requested_via !== null && { requestedVia: row.requested_via }),
  ...(row.requested_head !== null && { requestedHead: row.requested_head }),
  requests: row.requests,
  ...(row.requests_since !== null && { requestsSince: iso(row.requests_since) }),
  ...(row.closed_at !== null && { closedAt: iso(row.closed_at) }),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
})

/** The SQL `ReviewGateStore`, one row per merge request in `review_gates`. */
export function postgresReviewGates(db: () => Promise<Db>): ReviewGateStore {
  return {
    async get(repo, mergeRequest) {
      const { sql, t } = await db()
      const [row]: GateRow[] = await sql`
        SELECT * FROM ${t.reviewGates}
        WHERE forge = ${repo.forge} AND repo = ${repo.path} AND merge_request = ${mergeRequest}`
      return row ? toGate(row) : undefined
    },
    async create(gate) {
      const { sql, t } = await db()
      const rows = await sql`
        INSERT INTO ${t.reviewGates} (forge, repo, merge_request, level, note_id, opted_out_at,
          requested_at, requested_by, requested_via, requested_head, requests, requests_since,
          closed_at, created_at, updated_at)
        VALUES (${gate.repo.forge}, ${gate.repo.path}, ${gate.mergeRequest}, ${gate.level},
          ${gate.noteId ?? null}, ${gate.optedOutAt ?? null}, ${gate.requestedAt ?? null},
          ${gate.requestedBy ?? null}, ${gate.requestedVia ?? null}, ${gate.requestedHead ?? null},
          ${gate.requests}, ${gate.requestsSince ?? null}, ${gate.closedAt ?? null},
          ${gate.createdAt}, ${gate.updatedAt})
        ON CONFLICT DO NOTHING RETURNING 1`
      return rows.length > 0
    },
    async update(gate, expectedUpdatedAt) {
      const { sql, t } = await db()
      const rows = await sql`
        UPDATE ${t.reviewGates} SET level = ${gate.level}, note_id = ${gate.noteId ?? null},
          opted_out_at = ${gate.optedOutAt ?? null}, requested_at = ${gate.requestedAt ?? null},
          requested_by = ${gate.requestedBy ?? null}, requested_via = ${gate.requestedVia ?? null},
          requested_head = ${gate.requestedHead ?? null}, requests = ${gate.requests},
          requests_since = ${gate.requestsSince ?? null}, closed_at = ${gate.closedAt ?? null},
          created_at = ${gate.createdAt}, updated_at = ${gate.updatedAt}
        WHERE forge = ${gate.repo.forge} AND repo = ${gate.repo.path}
          AND merge_request = ${gate.mergeRequest} AND updated_at = ${expectedUpdatedAt}
        RETURNING 1`
      return rows.length > 0
    },
    async remove(repo, mergeRequest) {
      const { sql, t } = await db()
      await sql`
        DELETE FROM ${t.reviewGates}
        WHERE forge = ${repo.forge} AND repo = ${repo.path} AND merge_request = ${mergeRequest}`
    },
    async prune(before) {
      const { sql, t } = await db()
      const rows = await sql`
        DELETE FROM ${t.reviewGates} WHERE closed_at IS NOT NULL AND closed_at < ${before}
        RETURNING 1`
      return rows.length
    },
  }
}
