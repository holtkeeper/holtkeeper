import type { Database } from 'bun:sqlite'

import type {
  ReviewFileRevision,
  ReviewLink,
  ReviewLinkSource,
  ReviewProposal,
  ReviewRulesStore,
  VirtualReviewFile,
  VirtualReviewFileInput,
} from '@holtkeeper/store'
import { includeCountsOf, ReviewFileVersionConflictError, sameLinkSource } from '@holtkeeper/store'

interface FileRow {
  repo: string
  text: string
  kind: string
  use_virtual: number
  version: number
  updated_at: string
  updated_by: string
}

interface RevisionRow {
  repo: string
  version: number
  text: string
  kind: string
  use_virtual: number
  author: string
  at: string
  note: string | null
}

interface LinkRow {
  id: string
  repo: string
  source_repo: string
  source_kind: 'file' | 'virtual'
  source_path: string
  created_at: string
  created_by: string
}

interface DataRow {
  data: string
}

const kindOf = (kind: string) => (kind === 'page' ? 'page' : 'virtual')

const toFile = (row: FileRow): VirtualReviewFile => ({
  repo: row.repo,
  text: row.text,
  kind: kindOf(row.kind),
  useVirtual: row.use_virtual === 1,
  version: row.version,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
})

const toRevision = (row: RevisionRow): ReviewFileRevision => ({
  repo: row.repo,
  version: row.version,
  text: row.text,
  kind: kindOf(row.kind),
  useVirtual: row.use_virtual === 1,
  author: row.author,
  at: row.at,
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
  createdAt: row.created_at,
  createdBy: row.created_by,
})

const toProposal = (row: DataRow): ReviewProposal => JSON.parse(row.data)

/**
 * The SQLite `ReviewRulesStore`: virtual files in `review_files` with versions in
 * `review_file_history`, links in `review_links`, proposals as JSON rows in `review_proposals`.
 */
export function sqliteReviewRules(db: Database): ReviewRulesStore {
  const sql = {
    getFile: db.query<FileRow, [string]>('SELECT * FROM review_files WHERE repo = ?'),
    upsertFile: db.query<FileRow, [string, string, number, number, string, string, string]>(
      `INSERT INTO review_files (repo, text, use_virtual, version, updated_at, updated_by, kind)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (repo) DO UPDATE SET text = excluded.text, use_virtual = excluded.use_virtual,
         kind = excluded.kind,
         version = excluded.version, updated_at = excluded.updated_at, updated_by = excluded.updated_by
       RETURNING *`,
    ),
    addRevision: db.prepare(
      `INSERT INTO review_file_history (repo, version, text, use_virtual, author, at, note, kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    history: db.query<RevisionRow, [string, number]>(
      'SELECT * FROM review_file_history WHERE repo = ? ORDER BY version DESC LIMIT ?',
    ),
    links: db.query<LinkRow, [string]>(
      'SELECT * FROM review_links WHERE repo = ? ORDER BY created_at, id',
    ),
    linkedTo: db.query<LinkRow, [string, string, string]>(
      `SELECT * FROM review_links WHERE source_repo = ? AND source_kind = ? AND source_path = ?
       ORDER BY created_at, id`,
    ),
    addLink: db.prepare(
      `INSERT INTO review_links (id, repo, source_repo, source_kind, source_path, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    ),
    findLink: db.query<LinkRow, [string, string, string, string]>(
      `SELECT * FROM review_links
       WHERE repo = ? AND source_repo = ? AND source_kind = ? AND source_path = ?`,
    ),
    removeLink: db.prepare('DELETE FROM review_links WHERE id = ?'),
    allLinks: db.query<LinkRow, []>('SELECT * FROM review_links'),
    proposals: db.query<DataRow, [string | null, string | null, number]>(
      `SELECT data FROM review_proposals
       WHERE (?1 IS NULL OR repo = ?1)
         AND (?2 IS NULL OR status IN (SELECT value FROM json_each(?2)))
       ORDER BY updated_at DESC, id LIMIT ?3`,
    ),
    getProposal: db.query<DataRow, [string]>('SELECT data FROM review_proposals WHERE id = ?'),
    putProposal: db.prepare(
      `INSERT INTO review_proposals (id, repo, key, status, origin, text, count, created_at, updated_at, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET repo = excluded.repo, key = excluded.key,
         status = excluded.status, origin = excluded.origin, text = excluded.text,
         count = excluded.count, created_at = excluded.created_at,
         updated_at = excluded.updated_at, data = excluded.data`,
    ),
  }

  const putFile = db.transaction(
    (input: VirtualReviewFileInput, expectedVersion?: number): VirtualReviewFile => {
      const stored = sql.getFile.get(input.repo)?.version ?? 0
      if (expectedVersion !== undefined && expectedVersion !== stored)
        throw new ReviewFileVersionConflictError(input.repo, stored)
      const version = stored + 1
      const row = sql.upsertFile.get(
        input.repo,
        input.text,
        input.useVirtual ? 1 : 0,
        version,
        input.at,
        input.by,
        input.kind ?? 'virtual',
      )
      sql.addRevision.run(
        input.repo,
        version,
        input.text,
        input.useVirtual ? 1 : 0,
        input.by,
        input.at,
        input.note ?? null,
        input.kind ?? 'virtual',
      )
      if (!row) throw new Error(`virtual REVIEW.md of ${input.repo} was not written`)
      return toFile(row)
    },
  )

  const replaceLinks = db.transaction(
    (repo: string, sources: readonly ReviewLinkSource[], at: string, by: string) => {
      const current = sql.links.all(repo).map(toLink)
      for (const link of current)
        if (!sources.some((source) => sameLinkSource(source, link.source)))
          sql.removeLink.run(link.id)
      for (const source of sources) {
        if (current.some((link) => sameLinkSource(link.source, source))) continue
        sql.addLink.run(
          crypto.randomUUID(),
          repo,
          source.repo,
          source.kind,
          source.path ?? '',
          at,
          by,
        )
      }
    },
  )

  const writeProposal = (proposal: ReviewProposal) =>
    sql.putProposal.run(
      proposal.id,
      proposal.repo,
      proposal.key,
      proposal.status,
      proposal.origin,
      proposal.text,
      proposal.count,
      proposal.createdAt,
      proposal.updatedAt,
      JSON.stringify(proposal),
    )

  const setStatus = db.transaction(
    (ids: readonly string[], status: ReviewProposal['status'], by: string, at: string) => {
      let changed = 0
      for (const id of ids) {
        const row = sql.getProposal.get(id)
        if (!row) continue
        const proposal = toProposal(row)
        if (proposal.status === status) continue
        writeProposal({ ...proposal, status, decidedAt: at, decidedBy: by, updatedAt: at })
        changed += 1
      }
      return changed
    },
  )

  return {
    async getFile(repo) {
      const row = sql.getFile.get(repo)
      return row ? toFile(row) : undefined
    },
    putFile: async (input, expectedVersion) => putFile(input, expectedVersion),
    history: async (repo, limit = 50) => sql.history.all(repo, limit).map(toRevision),
    links: async (repo) => sql.links.all(repo).map(toLink),
    linkedTo: async (source) =>
      sql.linkedTo.all(source.repo, source.kind, source.path ?? '').map(toLink),
    async addLink(link) {
      const path = link.source.path ?? ''
      sql.addLink.run(
        link.id,
        link.repo,
        link.source.repo,
        link.source.kind,
        path,
        link.createdAt,
        link.createdBy,
      )
      const row = sql.findLink.get(link.repo, link.source.repo, link.source.kind, path)
      return row ? toLink(row) : link
    },
    removeLink: async (id) => sql.removeLink.run(id).changes > 0,
    replaceLinks: async (repo, sources, at, by) => replaceLinks(repo, sources, at, by),
    includeCounts: async () => includeCountsOf(sql.allLinks.all().map(toLink)),
    proposals: async (filter) =>
      sql.proposals
        .all(
          filter.repo ?? null,
          filter.status ? JSON.stringify(filter.status) : null,
          filter.limit ?? 200,
        )
        .map(toProposal),
    async getProposal(id) {
      const row = sql.getProposal.get(id)
      return row ? toProposal(row) : undefined
    },
    async putProposal(proposal) {
      writeProposal(proposal)
      return structuredClone(proposal)
    },
    setProposalStatus: async (ids, status, by, at) => setStatus(ids, status, by, at),
  }
}
