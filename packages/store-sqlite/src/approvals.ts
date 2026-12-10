import type { Database } from 'bun:sqlite'

import type {
  ApprovalDecision,
  ApprovalStore,
  ApprovalsFileRevision,
  VirtualApprovalsFile,
  VirtualApprovalsFileInput,
} from '@holtkeeper/store'
import { ApprovalsFileVersionConflictError } from '@holtkeeper/store'

interface FileRow {
  repo: string
  text: string
  version: number
  updated_at: string
  updated_by: string
}

interface RevisionRow {
  repo: string
  version: number
  text: string
  author: string
  at: string
  note: string | null
}

const toFile = (row: FileRow): VirtualApprovalsFile => ({
  repo: row.repo,
  text: row.text,
  version: row.version,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
})

const toRevision = (row: RevisionRow): ApprovalsFileRevision => ({
  repo: row.repo,
  version: row.version,
  text: row.text,
  author: row.author,
  at: row.at,
  ...(row.note !== null && { note: row.note }),
})

/**
 * The SQLite `ApprovalStore`: virtual files in `approval_files` with versions in
 * `approval_file_history`, decisions as JSON rows in `approval_decisions`.
 */
export function sqliteApprovals(db: Database): ApprovalStore {
  const sql = {
    getFile: db.query<FileRow, [string]>('SELECT * FROM approval_files WHERE repo = ?'),
    upsertFile: db.query<FileRow, [string, string, number, string, string]>(
      `INSERT INTO approval_files (repo, text, version, updated_at, updated_by)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (repo) DO UPDATE SET text = excluded.text, version = excluded.version,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by
       RETURNING *`,
    ),
    addRevision: db.prepare(
      `INSERT INTO approval_file_history (repo, version, text, author, at, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    history: db.query<RevisionRow, [string, number]>(
      'SELECT * FROM approval_file_history WHERE repo = ? ORDER BY version DESC LIMIT ?',
    ),
    record: db.prepare(
      `INSERT INTO approval_decisions (id, repo, merge_request, at, data) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET repo = excluded.repo, merge_request = excluded.merge_request,
         at = excluded.at, data = excluded.data`,
    ),
    decisions: db.query<{ data: string }, [string, number | null, string | null, number]>(
      `SELECT data FROM approval_decisions
       WHERE repo = ?1 AND (?2 IS NULL OR merge_request = ?2) AND (?3 IS NULL OR at >= ?3)
       ORDER BY at DESC, id LIMIT ?4`,
    ),
  }
  const putFile = db.transaction(
    (input: VirtualApprovalsFileInput, expectedVersion: number | undefined) => {
      const stored = sql.getFile.get(input.repo)?.version ?? 0
      if (expectedVersion !== undefined && expectedVersion !== stored)
        throw new ApprovalsFileVersionConflictError(input.repo, stored)
      const row = sql.upsertFile.get(input.repo, input.text, stored + 1, input.at, input.by)
      if (!row) throw new Error('approval file upsert returned nothing')
      sql.addRevision.run(
        input.repo,
        row.version,
        input.text,
        input.by,
        input.at,
        input.note ?? null,
      )
      return toFile(row)
    },
  )
  return {
    async getFile(repo) {
      const row = sql.getFile.get(repo)
      return row ? toFile(row) : undefined
    },
    putFile: async (input, expectedVersion) => putFile(input, expectedVersion),
    history: async (repo, limit = 50) => sql.history.all(repo, limit).map(toRevision),
    async record(decision) {
      sql.record.run(
        decision.id,
        decision.repo,
        decision.mergeRequest,
        decision.at,
        JSON.stringify(decision),
      )
    },
    decisions: async (filter) =>
      sql.decisions
        .all(filter.repo, filter.mergeRequest ?? null, filter.since ?? null, filter.limit ?? 500)
        .map((row): ApprovalDecision => JSON.parse(row.data)),
  }
}
