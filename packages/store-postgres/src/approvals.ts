import type {
  ApprovalDecision,
  ApprovalStore,
  ApprovalsFileRevision,
  VirtualApprovalsFile,
} from '@holtkeeper/store'
import { ApprovalsFileVersionConflictError } from '@holtkeeper/store'

import { iso, num, type PgTimestamp } from './rows.ts'
import type { Db } from './tables.ts'

interface FileRow {
  repo: string
  text: string
  version: number
  updated_at: PgTimestamp
  updated_by: string
}

interface RevisionRow {
  repo: string
  version: number
  text: string
  author: string
  at: PgTimestamp
  note: string | null
}

const toFile = (row: FileRow): VirtualApprovalsFile => ({
  repo: row.repo,
  text: row.text,
  version: num(row.version),
  updatedAt: iso(row.updated_at),
  updatedBy: row.updated_by,
})

const toRevision = (row: RevisionRow): ApprovalsFileRevision => ({
  repo: row.repo,
  version: num(row.version),
  text: row.text,
  author: row.author,
  at: iso(row.at),
  ...(row.note !== null && { note: row.note }),
})

/**
 * The SQL `ApprovalStore`: virtual files in `approval_files` with versions in
 * `approval_file_history`, decisions as JSON rows in `approval_decisions`.
 */
export function postgresApprovals(db: () => Promise<Db>, schema: string): ApprovalStore {
  return {
    async getFile(repo) {
      const { sql, t } = await db()
      const [row]: FileRow[] = await sql`SELECT * FROM ${t.approvalFiles} WHERE repo = ${repo}`
      return row ? toFile(row) : undefined
    },
    async putFile(input, expectedVersion) {
      const { sql, t } = await db()
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`holtkeeper.approval-files:${schema}:${input.repo}`}, 0))`
        const [row]: FileRow[] =
          await tx`SELECT * FROM ${t.approvalFiles} WHERE repo = ${input.repo}`
        const stored = row ? num(row.version) : 0
        if (expectedVersion !== undefined && expectedVersion !== stored)
          throw new ApprovalsFileVersionConflictError(input.repo, stored)
        const version = stored + 1
        const [saved]: FileRow[] = await tx`
          INSERT INTO ${t.approvalFiles} (repo, text, version, updated_at, updated_by)
          VALUES (${input.repo}, ${input.text}, ${version}, ${input.at}, ${input.by})
          ON CONFLICT (repo) DO UPDATE SET text = excluded.text, version = excluded.version,
            updated_at = excluded.updated_at, updated_by = excluded.updated_by
          RETURNING *`
        await tx`
          INSERT INTO ${t.approvalFileHistory} (repo, version, text, author, at, note)
          VALUES (${input.repo}, ${version}, ${input.text}, ${input.by}, ${input.at},
            ${input.note ?? null})`
        if (!saved) throw new Error('virtual APPROVALS.md upsert returned nothing')
        return toFile(saved)
      })
    },
    async history(repo, limit = 50) {
      const { sql, t } = await db()
      const rows: RevisionRow[] = await sql`
        SELECT * FROM ${t.approvalFileHistory} WHERE repo = ${repo}
        ORDER BY version DESC LIMIT ${limit}`
      return rows.map(toRevision)
    },
    async record(decision) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.approvalDecisions} (id, repo, merge_request, at, data)
        VALUES (${decision.id}, ${decision.repo}, ${decision.mergeRequest}, ${decision.at},
          ${sql.json(decision)})
        ON CONFLICT (id) DO UPDATE SET repo = excluded.repo,
          merge_request = excluded.merge_request, at = excluded.at, data = excluded.data`
    },
    async decisions(filter) {
      const { sql, t } = await db()
      const mergeRequest = filter.mergeRequest ?? null
      const since = filter.since ?? null
      const rows: { data: ApprovalDecision }[] = await sql`
        SELECT data FROM ${t.approvalDecisions}
        WHERE repo = ${filter.repo}
          AND (${mergeRequest}::integer IS NULL OR merge_request = ${mergeRequest})
          AND (${since}::timestamptz IS NULL OR at >= ${since}::timestamptz)
        ORDER BY at DESC, id COLLATE "C"
        LIMIT ${filter.limit ?? 500}`
      return rows.map((row) => row.data)
    },
  }
}
