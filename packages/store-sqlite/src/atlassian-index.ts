import type { Database } from 'bun:sqlite'

import {
  type AtlassianDocKind,
  type AtlassianIndexDetailedStats,
  type AtlassianIndexStats,
  type AtlassianIndexStore,
  type IndexedAtlassianChunk,
  type IndexedConfluencePageRecord,
  type IndexedJiraIssueRecord,
  type IndexedJiraStatusCategory,
  type UserJiraProjectActivity,
  atlassianSearchTerms,
  bestChunkLexicalScore,
  confluenceContextAdjust,
  cosineSimilarity,
  decodeFloat32,
  extractIssueKeys,
  fuseRankedResults,
  selectPassages,
} from '@holtkeeper/store'

const CHUNK_VECTOR_SCAN = 20_000

interface ChunkRow {
  doc_id: string
  chunk_index: number
  heading: string
  text: string
  embedding: Uint8Array | null
}

const toChunk = (row: ChunkRow): IndexedAtlassianChunk => ({
  ...(row.heading ? { heading: row.heading } : {}),
  text: row.text,
  ...(row.embedding ? { embedding: new Uint8Array(row.embedding) } : {}),
})

interface JiraRow {
  issue_key: string
  project_key: string
  project_name: string | null
  issue_type: string | null
  status: string | null
  status_category: IndexedJiraStatusCategory | null
  priority: string | null
  summary: string
  meta_text: string
  body_text: string
  assignee_id: string | null
  assignee_email: string | null
  assignee_name: string | null
  reporter_id: string | null
  reporter_email: string | null
  reporter_name: string | null
  labels: string
  components: string
  fix_versions: string
  parent_key: string | null
  parent_title: string | null
  linked_keys: string
  custom_fields: string
  url: string
  embedding: Uint8Array | null
  issue_updated_at: string | null
  indexed_at: string
}

interface ConfluenceRow {
  page_id: string
  space_key: string
  space_name: string | null
  title: string
  meta_text: string
  body_text: string
  version_number: number
  is_restricted: number
  indexed_by: string
  labels: string
  headings: string
  ancestors: string
  author_name: string | null
  author_email: string | null
  url: string
  embedding: Uint8Array | null
  page_updated_at: string | null
  indexed_at: string
}

const toJira = (row: JiraRow): IndexedJiraIssueRecord => ({
  issueKey: row.issue_key,
  projectKey: row.project_key,
  ...(row.project_name !== null ? { projectName: row.project_name } : {}),
  ...(row.issue_type !== null ? { issueType: row.issue_type } : {}),
  ...(row.status !== null ? { status: row.status } : {}),
  ...(row.status_category !== null ? { statusCategory: row.status_category } : {}),
  ...(row.priority !== null ? { priority: row.priority } : {}),
  summary: row.summary,
  metaText: row.meta_text,
  bodyText: row.body_text,
  ...(row.assignee_id !== null ? { assigneeId: row.assignee_id } : {}),
  ...(row.assignee_email !== null ? { assigneeEmail: row.assignee_email } : {}),
  ...(row.assignee_name !== null ? { assigneeName: row.assignee_name } : {}),
  ...(row.reporter_id !== null ? { reporterId: row.reporter_id } : {}),
  ...(row.reporter_email !== null ? { reporterEmail: row.reporter_email } : {}),
  ...(row.reporter_name !== null ? { reporterName: row.reporter_name } : {}),
  labels: JSON.parse(row.labels),
  components: JSON.parse(row.components),
  fixVersions: JSON.parse(row.fix_versions),
  ...(row.parent_key !== null ? { parentKey: row.parent_key } : {}),
  ...(row.parent_title !== null ? { parentTitle: row.parent_title } : {}),
  linkedKeys: JSON.parse(row.linked_keys),
  customFields: JSON.parse(row.custom_fields),
  url: row.url,
  ...(row.embedding ? { embedding: new Uint8Array(row.embedding) } : {}),
  ...(row.issue_updated_at !== null ? { issueUpdatedAt: row.issue_updated_at } : {}),
  indexedAt: row.indexed_at,
})

const toPage = (row: ConfluenceRow): IndexedConfluencePageRecord => ({
  pageId: row.page_id,
  spaceKey: row.space_key,
  ...(row.space_name !== null ? { spaceName: row.space_name } : {}),
  title: row.title,
  metaText: row.meta_text,
  bodyText: row.body_text,
  versionNumber: row.version_number,
  isRestricted: row.is_restricted === 1,
  indexedBy: row.indexed_by,
  labels: JSON.parse(row.labels),
  headings: JSON.parse(row.headings),
  ancestors: JSON.parse(row.ancestors),
  ...(row.author_name !== null ? { authorName: row.author_name } : {}),
  ...(row.author_email !== null ? { authorEmail: row.author_email } : {}),
  url: row.url,
  ...(row.embedding ? { embedding: new Uint8Array(row.embedding) } : {}),
  ...(row.page_updated_at !== null ? { pageUpdatedAt: row.page_updated_at } : {}),
  indexedAt: row.indexed_at,
})

const toFtsQuery = (terms: readonly string[]): string | undefined =>
  terms.length ? terms.map((term) => `"${term}"*`).join(' OR ') : undefined

const matchesJiraFilters = (
  row: JiraRow,
  includeProjects?: ReadonlySet<string>,
  excludeProjects?: ReadonlySet<string>,
  statuses?: ReadonlySet<string>,
  issueTypes?: ReadonlySet<string>,
) =>
  (!includeProjects || includeProjects.has(row.project_key)) &&
  (!excludeProjects || !excludeProjects.has(row.project_key)) &&
  (!statuses || (row.status_category !== null && statuses.has(row.status_category))) &&
  (!issueTypes || (row.issue_type !== null && issueTypes.has(row.issue_type.toLowerCase())))

export function sqliteAtlassianIndex(db: Database): AtlassianIndexStore {
  const sql = {
    deleteChunks: db.prepare('DELETE FROM atlassian_chunks WHERE kind = ? AND doc_id = ?'),
    insertChunk: db.prepare(
      'INSERT INTO atlassian_chunks (kind, doc_id, chunk_index, heading, text, embedding) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    listChunks: db.query<ChunkRow, [string, string]>(
      'SELECT doc_id, chunk_index, heading, text, embedding FROM atlassian_chunks WHERE kind = ? AND doc_id = ? ORDER BY chunk_index',
    ),
    chunkEmbeddings: db.query<ChunkRow, [string, number]>(
      'SELECT doc_id, chunk_index, heading, text, embedding FROM atlassian_chunks WHERE kind = ? AND embedding IS NOT NULL LIMIT ?',
    ),
    jiraWithoutChunks: db.query<{ id: string }, [number]>(
      `SELECT issue_key AS id FROM atlassian_jira_issues i
       WHERE NOT EXISTS (SELECT 1 FROM atlassian_chunks c WHERE c.kind = 'jira' AND c.doc_id = i.issue_key)
       ORDER BY COALESCE(issue_updated_at, indexed_at) DESC LIMIT ?`,
    ),
    scanPages: db.query<ConfluenceRow, [string, string, number]>(
      `SELECT * FROM atlassian_confluence_pages
       WHERE page_id > ? AND instr(body_text, ?) > 0
       ORDER BY page_id LIMIT ?`,
    ),
    pagesWithoutChunks: db.query<{ id: string }, [number]>(
      `SELECT page_id AS id FROM atlassian_confluence_pages p
       WHERE NOT EXISTS (SELECT 1 FROM atlassian_chunks c WHERE c.kind = 'confluence' AND c.doc_id = p.page_id)
       ORDER BY COALESCE(page_updated_at, indexed_at) DESC LIMIT ?`,
    ),
    upsertJira: db.prepare(
      `INSERT INTO atlassian_jira_issues (
        issue_key, project_key, project_name, issue_type, status, status_category, priority,
        head_text, summary, meta_text, body_text, assignee_id, assignee_email, assignee_name,
        reporter_id, reporter_email, reporter_name, labels, components, fix_versions,
        parent_key, parent_title, linked_keys, custom_fields, url, embedding,
        issue_updated_at, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (issue_key) DO UPDATE SET
        project_key = excluded.project_key,
        project_name = excluded.project_name,
        issue_type = excluded.issue_type,
        status = excluded.status,
        status_category = excluded.status_category,
        priority = excluded.priority,
        head_text = excluded.head_text,
        summary = excluded.summary,
        meta_text = excluded.meta_text,
        body_text = excluded.body_text,
        assignee_id = excluded.assignee_id,
        assignee_email = excluded.assignee_email,
        assignee_name = excluded.assignee_name,
        reporter_id = excluded.reporter_id,
        reporter_email = excluded.reporter_email,
        reporter_name = excluded.reporter_name,
        labels = excluded.labels,
        components = excluded.components,
        fix_versions = excluded.fix_versions,
        parent_key = excluded.parent_key,
        parent_title = excluded.parent_title,
        linked_keys = excluded.linked_keys,
        custom_fields = excluded.custom_fields,
        url = excluded.url,
        embedding = COALESCE(excluded.embedding, atlassian_jira_issues.embedding),
        issue_updated_at = excluded.issue_updated_at,
        indexed_at = excluded.indexed_at`,
    ),
    getJira: db.query<JiraRow, [string]>('SELECT * FROM atlassian_jira_issues WHERE issue_key = ?'),
    deleteJira: db.prepare('DELETE FROM atlassian_jira_issues WHERE issue_key = ?'),
    searchJiraFts: db.query<JiraRow, [string, number]>(
      `SELECT i.* FROM atlassian_jira_issues_fts f
       JOIN atlassian_jira_issues i ON i.seq = f.rowid
       WHERE atlassian_jira_issues_fts MATCH ?
       ORDER BY bm25(atlassian_jira_issues_fts, 5.0, 3.0, 1.0), COALESCE(i.issue_updated_at, i.indexed_at) DESC
       LIMIT ?`,
    ),
    listJiraAll: db.query<JiraRow, [number]>(
      `SELECT * FROM atlassian_jira_issues ORDER BY COALESCE(issue_updated_at, indexed_at) DESC LIMIT ?`,
    ),
    listJiraEmbeddings: db.query<JiraRow, [number]>(
      `SELECT * FROM atlassian_jira_issues WHERE embedding IS NOT NULL ORDER BY COALESCE(issue_updated_at, indexed_at) DESC LIMIT ?`,
    ),
    userActivity: db.query<
      { project_key: string; project_name: string | null; count: number; last_updated_at: string },
      [string | null, string | null]
    >(
      `SELECT project_key, max(project_name) AS project_name, count(*) AS count,
         max(COALESCE(issue_updated_at, indexed_at)) AS last_updated_at
       FROM atlassian_jira_issues
       WHERE (?1 IS NOT NULL AND (lower(assignee_email) = ?1 OR lower(reporter_email) = ?1))
         OR (?2 IS NOT NULL AND (assignee_id = ?2 OR reporter_id = ?2))
       GROUP BY project_key
       ORDER BY count DESC, last_updated_at DESC`,
    ),
    recentProject: db.query<JiraRow, [string, string | null, number]>(
      `SELECT * FROM atlassian_jira_issues
       WHERE project_key = ?1 AND (?2 IS NULL OR lower(issue_type) = ?2)
       ORDER BY COALESCE(issue_updated_at, indexed_at) DESC
       LIMIT ?3`,
    ),
    upsertPage: db.prepare(
      `INSERT INTO atlassian_confluence_pages (
        page_id, space_key, space_name, title, meta_text, body_text, version_number,
        is_restricted, indexed_by, labels, headings, ancestors, author_name, author_email,
        url, embedding, page_updated_at, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (page_id) DO UPDATE SET
        space_key = excluded.space_key,
        space_name = excluded.space_name,
        title = excluded.title,
        meta_text = excluded.meta_text,
        body_text = excluded.body_text,
        version_number = excluded.version_number,
        is_restricted = excluded.is_restricted,
        indexed_by = excluded.indexed_by,
        labels = excluded.labels,
        headings = excluded.headings,
        ancestors = excluded.ancestors,
        author_name = excluded.author_name,
        author_email = excluded.author_email,
        url = excluded.url,
        embedding = COALESCE(excluded.embedding, atlassian_confluence_pages.embedding),
        page_updated_at = excluded.page_updated_at,
        indexed_at = excluded.indexed_at`,
    ),
    getPage: db.query<ConfluenceRow, [string]>(
      'SELECT * FROM atlassian_confluence_pages WHERE page_id = ?',
    ),
    deletePage: db.prepare('DELETE FROM atlassian_confluence_pages WHERE page_id = ?'),
    searchPageFts: db.query<ConfluenceRow, [string, number]>(
      `SELECT p.* FROM atlassian_confluence_pages_fts f
       JOIN atlassian_confluence_pages p ON p.seq = f.rowid
       WHERE atlassian_confluence_pages_fts MATCH ?
       ORDER BY bm25(atlassian_confluence_pages_fts, 5.0, 3.0, 1.0), COALESCE(p.page_updated_at, p.indexed_at) DESC
       LIMIT ?`,
    ),
    listPagesAll: db.query<ConfluenceRow, [number]>(
      `SELECT * FROM atlassian_confluence_pages ORDER BY COALESCE(page_updated_at, indexed_at) DESC LIMIT ?`,
    ),
    listPagesEmbeddings: db.query<ConfluenceRow, [number]>(
      `SELECT * FROM atlassian_confluence_pages WHERE embedding IS NOT NULL ORDER BY COALESCE(page_updated_at, indexed_at) DESC LIMIT ?`,
    ),
    jiraStats: db.query<{ issues: number; projects: number; last_indexed_at: string | null }, []>(
      `SELECT count(*) AS issues, count(DISTINCT project_key) AS projects,
         max(indexed_at) AS last_indexed_at
       FROM atlassian_jira_issues`,
    ),
    confStats: db.query<{ pages: number; spaces: number; last_indexed_at: string | null }, []>(
      `SELECT count(*) AS pages, count(DISTINCT space_key) AS spaces,
         max(indexed_at) AS last_indexed_at
       FROM atlassian_confluence_pages`,
    ),
    projectStats: db.query<
      {
        project_key: string
        project_name: string | null
        total: number
        todo_count: number
        in_progress_count: number
        done_count: number
        embedded_count: number
        last_issue_updated_at: string | null
        last_indexed_at: string
      },
      []
    >(
      `SELECT project_key,
         max(project_name) AS project_name,
         count(*) AS total,
         SUM(CASE WHEN status_category = 'todo' THEN 1 ELSE 0 END) AS todo_count,
         SUM(CASE WHEN status_category = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
         SUM(CASE WHEN status_category = 'done' THEN 1 ELSE 0 END) AS done_count,
         SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS embedded_count,
         max(issue_updated_at) AS last_issue_updated_at,
         max(indexed_at) AS last_indexed_at
       FROM atlassian_jira_issues
       GROUP BY project_key
       ORDER BY total DESC, project_key ASC`,
    ),
    spaceStats: db.query<
      {
        space_key: string
        space_name: string | null
        total: number
        restricted_count: number
        embedded_count: number
        last_page_updated_at: string | null
        last_indexed_at: string
      },
      []
    >(
      `SELECT space_key,
         max(space_name) AS space_name,
         count(*) AS total,
         SUM(CASE WHEN is_restricted = 1 THEN 1 ELSE 0 END) AS restricted_count,
         SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS embedded_count,
         max(page_updated_at) AS last_page_updated_at,
         max(indexed_at) AS last_indexed_at
       FROM atlassian_confluence_pages
       GROUP BY space_key
       ORDER BY total DESC, space_key ASC`,
    ),
  }

  const writeChunks = (
    kind: AtlassianDocKind,
    docId: string,
    chunks: readonly IndexedAtlassianChunk[],
  ) => {
    sql.deleteChunks.run(kind, docId)
    chunks.forEach((chunk, index) => {
      sql.insertChunk.run(
        kind,
        docId,
        index,
        chunk.heading ?? '',
        chunk.text,
        chunk.embedding ?? null,
      )
    })
  }

  const chunksOf = (kind: AtlassianDocKind, docId: string) =>
    sql.listChunks.all(kind, docId).map(toChunk)

  const chunkLexical = (kind: AtlassianDocKind, terms: readonly string[]): string[] => {
    if (!terms.length) return []
    const best = new Map<string, number>()
    const where = terms.map(() => '(text LIKE ? OR heading LIKE ?)').join(' OR ')
    const rows = db
      .query<ChunkRow, string[]>(
        `SELECT doc_id, chunk_index, heading, text, NULL AS embedding FROM atlassian_chunks
         WHERE kind = ? AND (${where}) LIMIT 4000`,
      )
      .all(kind, ...terms.flatMap((term) => [`%${term}%`, `%${term}%`]))
    for (const row of rows) {
      const score = bestChunkLexicalScore([toChunk(row)], terms)
      if (score > (best.get(row.doc_id) ?? 0)) best.set(row.doc_id, score)
    }
    return [...best.entries()].toSorted((a, b) => b[1] - a[1]).map(([id]) => id)
  }

  const chunkSimilarities = (kind: AtlassianDocKind, query: Float32Array) => {
    const best = new Map<string, number>()
    for (const row of sql.chunkEmbeddings.all(kind, CHUNK_VECTOR_SCAN)) {
      const vec = decodeFloat32(row.embedding)
      if (!vec) continue
      const sim = cosineSimilarity(query, vec)
      if (sim > (best.get(row.doc_id) ?? 0)) best.set(row.doc_id, sim)
    }
    return best
  }

  return {
    async upsertJiraIssues(issues) {
      if (!issues.length) return
      db.transaction(() => {
        for (const issue of issues) {
          const key = issue.issueKey.toUpperCase()
          if (issue.chunks) writeChunks('jira', key, issue.chunks)
          sql.upsertJira.run(
            key,
            issue.projectKey.toUpperCase(),
            issue.projectName ?? null,
            issue.issueType ?? null,
            issue.status ?? null,
            issue.statusCategory ?? null,
            issue.priority ?? null,
            `${key} ${issue.summary}`,
            issue.summary,
            issue.metaText,
            issue.bodyText,
            issue.assigneeId ?? null,
            issue.assigneeEmail ?? null,
            issue.assigneeName ?? null,
            issue.reporterId ?? null,
            issue.reporterEmail ?? null,
            issue.reporterName ?? null,
            JSON.stringify(issue.labels),
            JSON.stringify(issue.components),
            JSON.stringify(issue.fixVersions),
            issue.parentKey ?? null,
            issue.parentTitle ?? null,
            JSON.stringify(issue.linkedKeys),
            JSON.stringify(issue.customFields),
            issue.url,
            issue.embedding ?? null,
            issue.issueUpdatedAt ?? null,
            issue.indexedAt,
          )
        }
      })()
    },
    async getJiraIssue(issueKey) {
      const row = sql.getJira.get(issueKey.toUpperCase())
      return row ? toJira(row) : undefined
    },
    async deleteJiraIssue(issueKey) {
      sql.deleteChunks.run('jira', issueKey.toUpperCase())
      return sql.deleteJira.run(issueKey.toUpperCase()).changes > 0
    },
    async searchJiraIssues(input = {}) {
      const limit = Math.min(Math.max(input.limit ?? 15, 1), 100)
      const includeProjects = input.projectKeys?.length
        ? new Set(input.projectKeys.map((p) => p.toUpperCase()))
        : undefined
      const excludeProjects = input.excludeProjectKeys?.length
        ? new Set(input.excludeProjectKeys.map((p) => p.toUpperCase()))
        : undefined
      const statuses = input.statusCategories?.length ? new Set(input.statusCategories) : undefined
      const issueTypes = input.issueTypes?.length
        ? new Set(input.issueTypes.map((v) => v.toLowerCase()))
        : undefined

      const terms = atlassianSearchTerms(input.queries)
      const ftsQuery = toFtsQuery(terms)
      const exactKeys = extractIssueKeys(input.queries)
      const exactSet = new Set(exactKeys)

      if (!ftsQuery && !exactKeys.length && !input.queryEmbedding) {
        return sql.listJiraAll
          .all(Math.max(limit * 5, 200))
          .filter((r) =>
            matchesJiraFilters(r, includeProjects, excludeProjects, statuses, issueTypes),
          )
          .slice(0, limit)
          .map((row) => ({ issue: toJira(row), score: 1 }))
      }

      const lexicalRows: JiraRow[] = []
      const seen = new Set<string>()
      for (const key of exactKeys) {
        const found = sql.getJira.get(key)
        if (
          found &&
          matchesJiraFilters(found, includeProjects, excludeProjects, statuses, issueTypes)
        ) {
          lexicalRows.push(found)
          seen.add(found.issue_key)
        }
      }
      if (ftsQuery) {
        const rows = sql.searchJiraFts.all(ftsQuery, Math.max(limit * 10, 200))
        for (const row of rows) {
          if (seen.has(row.issue_key)) continue
          if (!matchesJiraFilters(row, includeProjects, excludeProjects, statuses, issueTypes))
            continue
          lexicalRows.push(row)
          seen.add(row.issue_key)
          if (lexicalRows.length >= limit * 3) break
        }
      }
      const lexicalList = lexicalRows.map((row) => ({
        id: row.issue_key,
        item: toJira(row),
        boost: exactSet.has(row.issue_key) ? 0.5 : 0,
      }))

      const chunkLexicalList: { id: string; item: IndexedJiraIssueRecord }[] = []
      for (const id of chunkLexical('jira', terms)) {
        const row = sql.getJira.get(id)
        if (!row) continue
        if (!matchesJiraFilters(row, includeProjects, excludeProjects, statuses, issueTypes))
          continue
        chunkLexicalList.push({ id, item: toJira(row) })
        if (chunkLexicalList.length >= limit * 3) break
      }

      const vectorList: { id: string; item: IndexedJiraIssueRecord }[] = []
      if (input.queryEmbedding) {
        const sims = chunkSimilarities('jira', input.queryEmbedding)
        for (const row of sql.listJiraEmbeddings.all(2500)) {
          const vec = decodeFloat32(row.embedding)
          const sim = vec ? cosineSimilarity(input.queryEmbedding, vec) : 0
          if (sim > (sims.get(row.issue_key) ?? 0)) sims.set(row.issue_key, sim)
        }
        const ranked = [...sims.entries()]
          .filter(([, sim]) => sim > 0.05)
          .toSorted((a, b) => b[1] - a[1])
        for (const [id] of ranked) {
          const row = sql.getJira.get(id)
          if (!row) continue
          if (!matchesJiraFilters(row, includeProjects, excludeProjects, statuses, issueTypes))
            continue
          vectorList.push({ id, item: toJira(row) })
          if (vectorList.length >= limit * 3) break
        }
      }

      return fuseRankedResults([lexicalList, chunkLexicalList, vectorList], limit).map((row) => ({
        issue: row.item,
        score: row.score,
        passages: selectPassages(chunksOf('jira', row.item.issueKey), {
          terms,
          ...(input.queryEmbedding ? { queryEmbedding: input.queryEmbedding } : {}),
          max: 3,
        }),
      }))
    },
    async userProjectActivity({ email, accountId }): Promise<UserJiraProjectActivity[]> {
      const targetEmail = email?.trim().toLowerCase() ?? null
      const targetId = accountId?.trim() ?? null
      if (!targetEmail && !targetId) return []
      return sql.userActivity.all(targetEmail, targetId).map((row) => ({
        projectKey: row.project_key,
        ...(row.project_name !== null ? { projectName: row.project_name } : {}),
        count: row.count,
        lastUpdatedAt: row.last_updated_at,
      }))
    },
    async recentProjectIssues(projectKey, options = {}) {
      const limit = Math.min(Math.max(options.limit ?? 10, 1), 50)
      return sql.recentProject
        .all(projectKey.toUpperCase(), options.issueType?.toLowerCase() ?? null, limit)
        .map(toJira)
    },
    async upsertConfluencePages(pages) {
      if (!pages.length) return
      db.transaction(() => {
        for (const page of pages) {
          if (page.chunks) writeChunks('confluence', page.pageId, page.chunks)
          sql.upsertPage.run(
            page.pageId,
            page.spaceKey.toUpperCase(),
            page.spaceName ?? null,
            page.title,
            page.metaText,
            page.bodyText,
            page.versionNumber,
            page.isRestricted ? 1 : 0,
            page.indexedBy,
            JSON.stringify(page.labels),
            JSON.stringify(page.headings),
            JSON.stringify(page.ancestors),
            page.authorName ?? null,
            page.authorEmail ?? null,
            page.url,
            page.embedding ?? null,
            page.pageUpdatedAt ?? null,
            page.indexedAt,
          )
        }
      })()
    },
    async getConfluencePage(pageId) {
      const row = sql.getPage.get(pageId)
      return row ? toPage(row) : undefined
    },
    async deleteConfluencePage(pageId) {
      sql.deleteChunks.run('confluence', pageId)
      return sql.deletePage.run(pageId).changes > 0
    },
    async searchConfluencePages(input = {}) {
      const limit = Math.min(Math.max(input.limit ?? 10, 1), 100)
      const spaces = input.spaceKeys?.length
        ? new Set(input.spaceKeys.map((s) => s.toUpperCase()))
        : undefined
      const ancestorId = input.ancestorId?.trim() || undefined
      const acceptPage = (page: IndexedConfluencePageRecord) =>
        (!spaces || spaces.has(page.spaceKey)) &&
        (!ancestorId ||
          page.pageId === ancestorId ||
          page.ancestors.some((a) => a.id === ancestorId))
      const terms = atlassianSearchTerms(input.queries)
      const ftsQuery = toFtsQuery(terms)
      if (!ftsQuery && !input.queryEmbedding) {
        return sql.listPagesAll
          .all(Math.max(limit * 10, 500))
          .map(toPage)
          .filter(acceptPage)
          .slice(0, limit)
          .map((page) => ({ page, score: 1 }))
      }
      const lexicalList = ftsQuery
        ? sql.searchPageFts
            .all(ftsQuery, Math.max(limit * 12, 400))
            .map(toPage)
            .filter(acceptPage)
            .slice(0, limit * 3)
            .map((item) => ({ id: item.pageId, item }))
        : []
      const chunkLexicalList: { id: string; item: IndexedConfluencePageRecord }[] = []
      for (const id of chunkLexical('confluence', terms)) {
        const row = sql.getPage.get(id)
        if (!row) continue
        const item = toPage(row)
        if (!acceptPage(item)) continue
        chunkLexicalList.push({ id, item })
        if (chunkLexicalList.length >= limit * 3) break
      }

      const vectorList: { id: string; item: IndexedConfluencePageRecord }[] = []
      if (input.queryEmbedding) {
        const sims = chunkSimilarities('confluence', input.queryEmbedding)
        for (const row of sql.listPagesEmbeddings.all(2000)) {
          const vec = decodeFloat32(row.embedding)
          const sim = vec ? cosineSimilarity(input.queryEmbedding, vec) : 0
          if (sim > (sims.get(row.page_id) ?? 0)) sims.set(row.page_id, sim)
        }
        const ranked = [...sims.entries()]
          .filter(([, sim]) => sim > 0.05)
          .toSorted((a, b) => b[1] - a[1])
        for (const [id] of ranked) {
          const row = sql.getPage.get(id)
          if (!row) continue
          const item = toPage(row)
          if (!acceptPage(item)) continue
          vectorList.push({ id, item })
          if (vectorList.length >= limit * 3) break
        }
      }
      const fused = fuseRankedResults([lexicalList, chunkLexicalList, vectorList], limit * 2)
        .map((row) => ({
          item: row.item,
          score: Math.max(0.0001, row.score + confluenceContextAdjust(row.item, input.queries)),
        }))
        .toSorted((a, b) => b.score - a.score)
        .slice(0, limit)
      return fused.map((row) => ({
        page: row.item,
        score: row.score,
        passages: selectPassages(chunksOf('confluence', row.item.pageId), {
          terms,
          ...(input.queryEmbedding ? { queryEmbedding: input.queryEmbedding } : {}),
          max: 3,
        }),
      }))
    },
    async listConfluenceChildren(input) {
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
      const spaces = input.spaceKeys?.length
        ? new Set(input.spaceKeys.map((s) => s.toUpperCase()))
        : undefined
      const ancestorId = input.ancestorId?.trim() || undefined
      const needle = input.titleQuery?.trim().toLowerCase() || undefined
      const all = db
        .query<ConfluenceRow, []>('SELECT * FROM atlassian_confluence_pages')
        .all()
        .map(toPage)
      return all
        .filter((page) => {
          if (spaces && !spaces.has(page.spaceKey)) return false
          if (ancestorId) {
            const match = input.directOnly
              ? page.ancestors.at(-1)?.id === ancestorId
              : page.ancestors.some((a) => a.id === ancestorId)
            if (!match) return false
          }
          if (needle && !page.title.toLowerCase().includes(needle)) return false
          return true
        })
        .toSorted(
          (a, b) => a.ancestors.length - b.ancestors.length || a.title.localeCompare(b.title),
        )
        .slice(0, limit)
    },
    async putChunks(kind, docId, chunks) {
      const id = kind === 'jira' ? docId.toUpperCase() : docId
      db.transaction(() => writeChunks(kind, id, chunks))()
    },
    async getChunks(kind, docId) {
      const id = kind === 'jira' ? docId.toUpperCase() : docId
      return chunksOf(kind, id)
    },
    async listDocsWithoutChunks(kind, limit) {
      const rows =
        kind === 'jira' ? sql.jiraWithoutChunks.all(limit) : sql.pagesWithoutChunks.all(limit)
      return rows.map((row) => row.id)
    },
    async scanConfluencePages({ contains, afterPageId, spaceKeys, excludePersonalSpaces, limit }) {
      if (!spaceKeys?.length && !excludePersonalSpaces) {
        return sql.scanPages.all(afterPageId ?? '', contains, limit).map(toPage)
      }
      const spaces = spaceKeys?.length ? new Set(spaceKeys.map((s) => s.toUpperCase())) : undefined
      return db
        .query<ConfluenceRow, [string, string]>(
          `SELECT * FROM atlassian_confluence_pages
           WHERE page_id > ? AND instr(body_text, ?) > 0
           ORDER BY page_id`,
        )
        .all(afterPageId ?? '', contains)
        .filter(
          (row) =>
            (!spaces || spaces.has(row.space_key)) &&
            (!excludePersonalSpaces || !row.space_key.startsWith('~')),
        )
        .slice(0, limit)
        .map(toPage)
    },
    async stats(): Promise<AtlassianIndexStats> {
      const jiraRow = sql.jiraStats.get()
      const confRow = sql.confStats.get()
      return {
        jiraIssues: jiraRow?.issues ?? 0,
        jiraProjects: jiraRow?.projects ?? 0,
        confluencePages: confRow?.pages ?? 0,
        confluenceSpaces: confRow?.spaces ?? 0,
        ...(jiraRow?.last_indexed_at ? { lastJiraIndexedAt: jiraRow.last_indexed_at } : {}),
        ...(confRow?.last_indexed_at ? { lastConfluenceIndexedAt: confRow.last_indexed_at } : {}),
      }
    },
    async detailedStats(): Promise<AtlassianIndexDetailedStats> {
      const projectRows = sql.projectStats.all()
      const spaceRows = sql.spaceStats.all()
      let jiraIssues = 0
      let embeddedJiraIssues = 0
      let lastJiraIndexedAt: string | undefined
      const projects = projectRows.map((row) => {
        jiraIssues += row.total
        embeddedJiraIssues += row.embedded_count
        if (!lastJiraIndexedAt || row.last_indexed_at > lastJiraIndexedAt) {
          lastJiraIndexedAt = row.last_indexed_at
        }
        return {
          projectKey: row.project_key,
          ...(row.project_name !== null ? { projectName: row.project_name } : {}),
          total: row.total,
          todoCount: row.todo_count,
          inProgressCount: row.in_progress_count,
          doneCount: row.done_count,
          embeddedCount: row.embedded_count,
          ...(row.last_issue_updated_at !== null
            ? { lastIssueUpdatedAt: row.last_issue_updated_at }
            : {}),
          lastIndexedAt: row.last_indexed_at,
        }
      })
      let confluencePages = 0
      let embeddedConfluencePages = 0
      let lastConfluenceIndexedAt: string | undefined
      const spaces = spaceRows.map((row) => {
        confluencePages += row.total
        embeddedConfluencePages += row.embedded_count
        if (!lastConfluenceIndexedAt || row.last_indexed_at > lastConfluenceIndexedAt) {
          lastConfluenceIndexedAt = row.last_indexed_at
        }
        return {
          spaceKey: row.space_key,
          ...(row.space_name !== null ? { spaceName: row.space_name } : {}),
          total: row.total,
          restrictedCount: row.restricted_count,
          embeddedCount: row.embedded_count,
          ...(row.last_page_updated_at !== null
            ? { lastPageUpdatedAt: row.last_page_updated_at }
            : {}),
          lastIndexedAt: row.last_indexed_at,
        }
      })
      return {
        jiraIssues,
        jiraProjects: projects.length,
        confluencePages,
        confluenceSpaces: spaces.length,
        embeddedJiraIssues,
        embeddedConfluencePages,
        ...(lastJiraIndexedAt ? { lastJiraIndexedAt } : {}),
        ...(lastConfluenceIndexedAt ? { lastConfluenceIndexedAt } : {}),
        projects,
        spaces,
      }
    },
  }
}
