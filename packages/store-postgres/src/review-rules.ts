import type {
  ReviewFileRevision,
  ReviewLink,
  ReviewProposal,
  ReviewRulesStore,
  VirtualReviewFile,
} from '@holtkeeper/store'
import { includeCountsOf, ReviewFileVersionConflictError, sameLinkSource } from '@holtkeeper/store'
import type { SQL } from 'bun'

import { iso, num, type PgTimestamp } from './rows.ts'
import type { Db } from './tables.ts'

interface FileRow {
  repo: string
  text: string
  kind: string
  use_virtual: boolean
  version: number
  updated_at: PgTimestamp
  updated_by: string
}

interface RevisionRow {
  repo: string
  version: number
  text: string
  kind: string
  use_virtual: boolean
  author: string
  at: PgTimestamp
  note: string | null
}

interface LinkRow {
  id: string
  repo: string
  source_repo: string
  source_kind: 'file' | 'virtual'
  source_path: string
  created_at: PgTimestamp
  created_by: string
}

const kindOf = (kind: string) => (kind === 'page' ? 'page' : 'virtual')

const toFile = (row: FileRow): VirtualReviewFile => ({
  repo: row.repo,
  text: row.text,
  kind: kindOf(row.kind),
  useVirtual: row.use_virtual,
  version: num(row.version),
  updatedAt: iso(row.updated_at),
  updatedBy: row.updated_by,
})

const toRevision = (row: RevisionRow): ReviewFileRevision => ({
  repo: row.repo,
  version: num(row.version),
  text: row.text,
  kind: kindOf(row.kind),
  useVirtual: row.use_virtual,
  author: row.author,
  at: iso(row.at),
  ...(row.note !== null && { note: row.note }),
})

const toLink = (row: LinkRow): ReviewLink => ({
  id: row.id,
  repo: row.repo,
  source: {
    repo: row.source_repo,
    kind: row.source_kind,
    ...(row.source_path && { path: row.source_path }),
  },
  createdAt: iso(row.created_at),
  createdBy: row.created_by,
})

const writeProposal = (sql: SQL, table: SQL.Query<unknown>, proposal: ReviewProposal) => sql`
  INSERT INTO ${table} (id, repo, key, status, origin, text, count, created_at, updated_at, data)
  VALUES (${proposal.id}, ${proposal.repo}, ${proposal.key}, ${proposal.status},
    ${proposal.origin}, ${proposal.text}, ${proposal.count}, ${proposal.createdAt},
    ${proposal.updatedAt}, ${sql.json(proposal)})
  ON CONFLICT (id) DO UPDATE SET repo = excluded.repo, key = excluded.key,
    status = excluded.status, origin = excluded.origin, text = excluded.text,
    count = excluded.count, created_at = excluded.created_at,
    updated_at = excluded.updated_at, data = excluded.data`

/**
 * The SQL `ReviewRulesStore`: virtual files in `review_files` with versions in
 * `review_file_history`, links in `review_links`, proposals as JSON rows in `review_proposals`.
 */
export function postgresReviewRules(db: () => Promise<Db>, schema: string): ReviewRulesStore {
  return {
    async getFile(repo) {
      const { sql, t } = await db()
      const [row]: FileRow[] = await sql`SELECT * FROM ${t.reviewFiles} WHERE repo = ${repo}`
      return row ? toFile(row) : undefined
    },
    async putFile(input, expectedVersion) {
      const { sql, t } = await db()
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`holtkeeper.review-files:${schema}:${input.repo}`}, 0))`
        const [row]: FileRow[] = await tx`SELECT * FROM ${t.reviewFiles} WHERE repo = ${input.repo}`
        const stored = row ? num(row.version) : 0
        if (expectedVersion !== undefined && expectedVersion !== stored)
          throw new ReviewFileVersionConflictError(input.repo, stored)
        const version = stored + 1
        const [saved]: FileRow[] = await tx`
          INSERT INTO ${t.reviewFiles} (repo, text, use_virtual, version, updated_at, updated_by, kind)
          VALUES (${input.repo}, ${input.text}, ${input.useVirtual}, ${version}, ${input.at}, ${input.by},
            ${input.kind ?? 'virtual'})
          ON CONFLICT (repo) DO UPDATE SET text = excluded.text, use_virtual = excluded.use_virtual,
            kind = excluded.kind,
            version = excluded.version, updated_at = excluded.updated_at,
            updated_by = excluded.updated_by
          RETURNING *`
        await tx`
          INSERT INTO ${t.reviewFileHistory} (repo, version, text, use_virtual, author, at, note, kind)
          VALUES (${input.repo}, ${version}, ${input.text}, ${input.useVirtual}, ${input.by},
            ${input.at}, ${input.note ?? null}, ${input.kind ?? 'virtual'})`
        if (!saved) throw new Error('virtual REVIEW.md upsert returned nothing')
        return toFile(saved)
      })
    },
    async history(repo, limit = 50) {
      const { sql, t } = await db()
      const rows: RevisionRow[] = await sql`
        SELECT * FROM ${t.reviewFileHistory} WHERE repo = ${repo}
        ORDER BY version DESC LIMIT ${limit}`
      return rows.map(toRevision)
    },
    async links(repo) {
      const { sql, t } = await db()
      const rows: LinkRow[] = await sql`
        SELECT * FROM ${t.reviewLinks} WHERE repo = ${repo} ORDER BY created_at, id COLLATE "C"`
      return rows.map(toLink)
    },
    async linkedTo(source) {
      const { sql, t } = await db()
      const rows: LinkRow[] = await sql`
        SELECT * FROM ${t.reviewLinks}
        WHERE source_repo = ${source.repo} AND source_kind = ${source.kind}
          AND source_path = ${source.path ?? ''}
        ORDER BY created_at, id COLLATE "C"`
      return rows.map(toLink)
    },
    async addLink(link) {
      const { sql, t } = await db()
      const path = link.source.path ?? ''
      await sql`
        INSERT INTO ${t.reviewLinks}
          (id, repo, source_repo, source_kind, source_path, created_at, created_by)
        VALUES (${link.id}, ${link.repo}, ${link.source.repo}, ${link.source.kind}, ${path},
          ${link.createdAt}, ${link.createdBy})
        ON CONFLICT DO NOTHING`
      const [row]: LinkRow[] = await sql`
        SELECT * FROM ${t.reviewLinks}
        WHERE repo = ${link.repo} AND source_repo = ${link.source.repo}
          AND source_kind = ${link.source.kind} AND source_path = ${path}`
      return row ? toLink(row) : link
    },
    async removeLink(id) {
      const { sql, t } = await db()
      const rows = await sql`DELETE FROM ${t.reviewLinks} WHERE id = ${id} RETURNING id`
      return rows.length > 0
    },
    async replaceLinks(repo, sources, at, by) {
      const { sql, t } = await db()
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`holtkeeper.review-links:${schema}:${repo}`}, 0))`
        const current: LinkRow[] = await tx`SELECT * FROM ${t.reviewLinks} WHERE repo = ${repo}`
        for (const link of current.map(toLink))
          if (!sources.some((source) => sameLinkSource(source, link.source)))
            await tx`DELETE FROM ${t.reviewLinks} WHERE id = ${link.id}`
        for (const source of sources) {
          if (current.some((row) => sameLinkSource(toLink(row).source, source))) continue
          await tx`
            INSERT INTO ${t.reviewLinks}
              (id, repo, source_repo, source_kind, source_path, created_at, created_by)
            VALUES (${crypto.randomUUID()}, ${repo}, ${source.repo}, ${source.kind},
              ${source.path ?? ''}, ${at}, ${by})
            ON CONFLICT DO NOTHING`
        }
      })
    },
    async includeCounts() {
      const { sql, t } = await db()
      const rows: LinkRow[] = await sql`SELECT * FROM ${t.reviewLinks} WHERE repo <> source_repo`
      return includeCountsOf(rows.map(toLink))
    },
    async proposals(filter) {
      const { sql, t } = await db()
      const statuses = filter.status ? sql.json([...filter.status]) : null
      const rows: { data: ReviewProposal }[] = await sql`
        SELECT data FROM ${t.reviewProposals}
        WHERE (${filter.repo ?? null}::text IS NULL OR repo = ${filter.repo ?? null})
          AND (${statuses}::jsonb IS NULL
            OR status IN (SELECT jsonb_array_elements_text(${statuses}::jsonb)))
        ORDER BY updated_at COLLATE "C" DESC, id COLLATE "C"
        LIMIT ${filter.limit ?? 200}`
      return rows.map((row) => row.data)
    },
    async getProposal(id) {
      const { sql, t } = await db()
      const [row]: { data: ReviewProposal }[] =
        await sql`SELECT data FROM ${t.reviewProposals} WHERE id = ${id}`
      return row?.data
    },
    async putProposal(proposal) {
      const { sql, t } = await db()
      await writeProposal(sql, t.reviewProposals, proposal)
      return structuredClone(proposal)
    },
    async setProposalStatus(ids, status, by, at) {
      const { sql, t } = await db()
      return sql.begin(async (tx) => {
        const rows: { data: ReviewProposal }[] = await tx`
          SELECT data FROM ${t.reviewProposals}
          WHERE id IN (SELECT jsonb_array_elements_text(${tx.json([...ids])}::jsonb))
          FOR UPDATE`
        let changed = 0
        for (const { data } of rows) {
          if (data.status === status) continue
          await writeProposal(tx, t.reviewProposals, {
            ...data,
            status,
            decidedAt: at,
            decidedBy: by,
            updatedAt: at,
          })
          changed += 1
        }
        return changed
      })
    },
  }
}
