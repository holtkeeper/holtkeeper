import {
  type AtlassianIndexDetailedStats,
  type AtlassianIndexStats,
  type AtlassianIndexStore,
  type IndexedConfluencePageRecord,
  type IndexedJiraIssueRecord,
  type IndexedJiraStatusCategory,
  type UserJiraProjectActivity,
  atlassianQueryTerms,
  cosineSimilarity,
  decodeFloat32,
  extractIssueKeys,
  fuseRankedResults,
} from '@holtkeeper/store'

import { RANK_WEIGHTS } from './search.ts'
import type { Db } from './tables.ts'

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
  labels: string[]
  components: string[]
  fix_versions: string[]
  parent_key: string | null
  parent_title: string | null
  linked_keys: string[]
  custom_fields: Record<string, string>
  url: string
  embedding: Uint8Array | null
  issue_updated_at: Date | string | null
  indexed_at: Date | string
}

interface ConfluenceRow {
  page_id: string
  space_key: string
  space_name: string | null
  title: string
  meta_text: string
  body_text: string
  version_number: number
  is_restricted: boolean
  indexed_by: string
  labels: string[]
  headings: string[]
  ancestors: { id: string; title: string }[]
  author_name: string | null
  author_email: string | null
  url: string
  embedding: Uint8Array | null
  page_updated_at: Date | string | null
  indexed_at: Date | string
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : v)

const cleanText = (value: string): string => value.replaceAll('\u0000', '').toWellFormed()
const cleanOpt = (value: string | undefined): string | null =>
  value === undefined ? null : cleanText(value)
const cleanList = (values: readonly string[]): string[] => values.map(cleanText)
const cleanRecord = (rec: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(rec).map(([k, v]) => [cleanText(k), cleanText(v)]))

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
  labels: row.labels,
  components: row.components,
  fixVersions: row.fix_versions,
  ...(row.parent_key !== null ? { parentKey: row.parent_key } : {}),
  ...(row.parent_title !== null ? { parentTitle: row.parent_title } : {}),
  linkedKeys: row.linked_keys,
  customFields: row.custom_fields,
  url: row.url,
  ...(row.embedding ? { embedding: new Uint8Array(row.embedding) } : {}),
  ...(row.issue_updated_at !== null ? { issueUpdatedAt: iso(row.issue_updated_at) } : {}),
  indexedAt: iso(row.indexed_at),
})

const toPage = (row: ConfluenceRow): IndexedConfluencePageRecord => ({
  pageId: row.page_id,
  spaceKey: row.space_key,
  ...(row.space_name !== null ? { spaceName: row.space_name } : {}),
  title: row.title,
  metaText: row.meta_text,
  bodyText: row.body_text,
  versionNumber: row.version_number,
  isRestricted: row.is_restricted,
  indexedBy: row.indexed_by,
  labels: row.labels,
  headings: row.headings,
  ancestors: row.ancestors,
  ...(row.author_name !== null ? { authorName: row.author_name } : {}),
  ...(row.author_email !== null ? { authorEmail: row.author_email } : {}),
  url: row.url,
  ...(row.embedding ? { embedding: new Uint8Array(row.embedding) } : {}),
  ...(row.page_updated_at !== null ? { pageUpdatedAt: iso(row.page_updated_at) } : {}),
  indexedAt: iso(row.indexed_at),
})

const toTsQuery = (terms: readonly string[]): string | undefined =>
  terms.length ? terms.map((term) => `'${term}':*`).join(' | ') : undefined

export function postgresAtlassianIndex(db: () => Promise<Db>): AtlassianIndexStore {
  return {
    async upsertJiraIssues(issues) {
      if (!issues.length) return
      const { sql, t } = await db()
      const writeOne = (tx: typeof sql, issue: IndexedJiraIssueRecord) => tx`
        INSERT INTO ${t.atlassianJiraIssues} (
          issue_key, project_key, project_name, issue_type, status, status_category, priority,
          summary, meta_text, body_text, assignee_id, assignee_email, assignee_name,
          reporter_id, reporter_email, reporter_name, labels, components, fix_versions,
          parent_key, parent_title, linked_keys, custom_fields, url, embedding,
          issue_updated_at, indexed_at
        ) VALUES (
          ${cleanText(issue.issueKey.toUpperCase())}, ${cleanText(issue.projectKey.toUpperCase())},
          ${cleanOpt(issue.projectName)}, ${cleanOpt(issue.issueType)}, ${cleanOpt(issue.status)},
          ${issue.statusCategory ?? null}, ${cleanOpt(issue.priority)}, ${cleanText(issue.summary)},
          ${cleanText(issue.metaText)}, ${cleanText(issue.bodyText)}, ${cleanOpt(issue.assigneeId)},
          ${cleanOpt(issue.assigneeEmail)}, ${cleanOpt(issue.assigneeName)},
          ${cleanOpt(issue.reporterId)}, ${cleanOpt(issue.reporterEmail)},
          ${cleanOpt(issue.reporterName)}, ${tx.json(cleanList(issue.labels))},
          ${tx.json(cleanList(issue.components))}, ${tx.json(cleanList(issue.fixVersions))},
          ${cleanOpt(issue.parentKey)}, ${cleanOpt(issue.parentTitle)},
          ${tx.json(cleanList(issue.linkedKeys))}, ${tx.json(cleanRecord(issue.customFields))},
          ${cleanText(issue.url)}, ${issue.embedding ?? null},
          ${issue.issueUpdatedAt ?? null}, ${issue.indexedAt}
        )
        ON CONFLICT (issue_key) DO UPDATE SET
          project_key = EXCLUDED.project_key,
          project_name = EXCLUDED.project_name,
          issue_type = EXCLUDED.issue_type,
          status = EXCLUDED.status,
          status_category = EXCLUDED.status_category,
          priority = EXCLUDED.priority,
          summary = EXCLUDED.summary,
          meta_text = EXCLUDED.meta_text,
          body_text = EXCLUDED.body_text,
          assignee_id = EXCLUDED.assignee_id,
          assignee_email = EXCLUDED.assignee_email,
          assignee_name = EXCLUDED.assignee_name,
          reporter_id = EXCLUDED.reporter_id,
          reporter_email = EXCLUDED.reporter_email,
          reporter_name = EXCLUDED.reporter_name,
          labels = EXCLUDED.labels,
          components = EXCLUDED.components,
          fix_versions = EXCLUDED.fix_versions,
          parent_key = EXCLUDED.parent_key,
          parent_title = EXCLUDED.parent_title,
          linked_keys = EXCLUDED.linked_keys,
          custom_fields = EXCLUDED.custom_fields,
          url = EXCLUDED.url,
          embedding = COALESCE(EXCLUDED.embedding, ${t.atlassianJiraIssues}.embedding),
          issue_updated_at = EXCLUDED.issue_updated_at,
          indexed_at = EXCLUDED.indexed_at`
      try {
        await sql.begin(async (tx) => {
          for (const issue of issues) {
            // oxlint-disable-next-line no-await-in-loop -- batched inside transaction
            await writeOne(tx, issue)
          }
        })
      } catch {
        for (const issue of issues) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- isolate failing row after batch rollback
            await writeOne(sql, issue)
          } catch (err) {
            console.error(`atlassian-index: failed to upsert Jira issue ${issue.issueKey}`, err)
          }
        }
      }
    },
    async getJiraIssue(issueKey) {
      const { sql, t } = await db()
      const [row]: JiraRow[] = await sql`
        SELECT * FROM ${t.atlassianJiraIssues} WHERE issue_key = ${issueKey.toUpperCase()}`
      return row ? toJira(row) : undefined
    },
    async deleteJiraIssue(issueKey) {
      const { sql, t } = await db()
      const rows: { issue_key: string }[] = await sql`
        DELETE FROM ${t.atlassianJiraIssues} WHERE issue_key = ${issueKey.toUpperCase()} RETURNING issue_key`
      return rows.length > 0
    },
    async searchJiraIssues(input = {}) {
      const { sql, t } = await db()
      const limit = Math.min(Math.max(input.limit ?? 15, 1), 100)
      const includeProjects = input.projectKeys?.length
        ? input.projectKeys.map((p) => p.toUpperCase())
        : null
      const excludeProjects = input.excludeProjectKeys?.length
        ? input.excludeProjectKeys.map((p) => p.toUpperCase())
        : null
      const statuses = input.statusCategories?.length ? [...input.statusCategories] : null
      const issueTypes = input.issueTypes?.length
        ? input.issueTypes.map((v) => v.toLowerCase())
        : null
      const filterSql = sql`
        (${includeProjects}::text[] IS NULL OR project_key = ANY(${includeProjects}::text[]))
        AND (${excludeProjects}::text[] IS NULL OR NOT (project_key = ANY(${excludeProjects}::text[])))
        AND (${statuses}::text[] IS NULL OR status_category = ANY(${statuses}::text[]))
        AND (${issueTypes}::text[] IS NULL OR lower(issue_type) = ANY(${issueTypes}::text[]))`

      const terms = atlassianQueryTerms(input.queries)
      const exactKeys = extractIssueKeys(input.queries)
      const tsQuery = toTsQuery(terms)

      if (!tsQuery && !exactKeys.length && !input.queryEmbedding) {
        const rows: JiraRow[] = await sql`
          SELECT * FROM ${t.atlassianJiraIssues}
          WHERE ${filterSql}
          ORDER BY COALESCE(issue_updated_at, indexed_at) DESC
          LIMIT ${limit}`
        return rows.map((row) => ({ issue: toJira(row), score: 1 }))
      }

      const exactSet = new Set(exactKeys)
      let lexicalRows: JiraRow[] = []
      if (exactKeys.length) {
        const exactFound: JiraRow[] = await sql`
          SELECT * FROM ${t.atlassianJiraIssues}
          WHERE ${filterSql} AND issue_key = ANY(${exactKeys}::text[])`
        lexicalRows.push(...exactFound)
      }
      if (tsQuery) {
        const rows: JiraRow[] = await sql`
          SELECT *, ts_rank_cd(ARRAY[${RANK_WEIGHTS[0]}, ${RANK_WEIGHTS[1]}, ${RANK_WEIGHTS[2]}, ${RANK_WEIGHTS[3]}]::float4[],
            search, to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))) AS rank
          FROM ${t.atlassianJiraIssues}
          WHERE ${filterSql} AND search @@ to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))
          ORDER BY rank DESC, COALESCE(issue_updated_at, indexed_at) DESC
          LIMIT ${limit * 3}`
        const seen = new Set(lexicalRows.map((r) => r.issue_key))
        for (const r of rows) if (!seen.has(r.issue_key)) lexicalRows.push(r)
      }

      const lexicalList = lexicalRows.map((row) => ({
        id: row.issue_key,
        item: toJira(row),
        boost: exactSet.has(row.issue_key) ? 0.5 : 0,
      }))

      let vectorList: { id: string; item: IndexedJiraIssueRecord }[] = []
      if (input.queryEmbedding) {
        const rows: JiraRow[] = await sql`
          SELECT * FROM ${t.atlassianJiraIssues}
          WHERE ${filterSql} AND embedding IS NOT NULL
          ORDER BY COALESCE(issue_updated_at, indexed_at) DESC
          LIMIT 2500`
        vectorList = rows
          .map((row) => {
            const vec = decodeFloat32(row.embedding)
            const sim = vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0
            return { row, sim }
          })
          .filter((item) => item.sim > 0.05)
          .toSorted((a, b) => b.sim - a.sim)
          .slice(0, limit * 3)
          .map((item) => ({ id: item.row.issue_key, item: toJira(item.row) }))
      }

      return fuseRankedResults([lexicalList, vectorList], limit).map((row) => ({
        issue: row.item,
        score: row.score,
      }))
    },
    async userProjectActivity({ email, accountId }): Promise<UserJiraProjectActivity[]> {
      const targetEmail = email?.trim().toLowerCase() ?? null
      const targetId = accountId?.trim() ?? null
      if (!targetEmail && !targetId) return []
      const { sql, t } = await db()
      const rows: {
        project_key: string
        project_name: string | null
        count: number
        last_updated_at: Date | string
      }[] = await sql`
        SELECT project_key,
          max(project_name) AS project_name,
          count(*)::int AS count,
          max(COALESCE(issue_updated_at, indexed_at)) AS last_updated_at
        FROM ${t.atlassianJiraIssues}
        WHERE (${targetEmail}::text IS NOT NULL AND (lower(assignee_email) = ${targetEmail} OR lower(reporter_email) = ${targetEmail}))
          OR (${targetId}::text IS NOT NULL AND (assignee_id = ${targetId} OR reporter_id = ${targetId}))
        GROUP BY project_key
        ORDER BY count DESC, last_updated_at DESC`
      return rows.map((row) => ({
        projectKey: row.project_key,
        ...(row.project_name !== null ? { projectName: row.project_name } : {}),
        count: row.count,
        lastUpdatedAt: iso(row.last_updated_at),
      }))
    },
    async recentProjectIssues(projectKey, options = {}) {
      const { sql, t } = await db()
      const type = options.issueType?.toLowerCase() ?? null
      const limit = Math.min(Math.max(options.limit ?? 10, 1), 50)
      const rows: JiraRow[] = await sql`
        SELECT * FROM ${t.atlassianJiraIssues}
        WHERE project_key = ${projectKey.toUpperCase()}
          AND (${type}::text IS NULL OR lower(issue_type) = ${type})
        ORDER BY COALESCE(issue_updated_at, indexed_at) DESC
        LIMIT ${limit}`
      return rows.map(toJira)
    },
    async upsertConfluencePages(pages) {
      if (!pages.length) return
      const { sql, t } = await db()
      const writeOne = (tx: typeof sql, page: IndexedConfluencePageRecord) => tx`
        INSERT INTO ${t.atlassianConfluencePages} (
          page_id, space_key, space_name, title, meta_text, body_text, version_number,
          is_restricted, indexed_by, labels, headings, ancestors, author_name, author_email,
          url, embedding, page_updated_at, indexed_at
        ) VALUES (
          ${cleanText(page.pageId)}, ${cleanText(page.spaceKey.toUpperCase())},
          ${cleanOpt(page.spaceName)}, ${cleanText(page.title)}, ${cleanText(page.metaText)},
          ${cleanText(page.bodyText)}, ${page.versionNumber}, ${page.isRestricted},
          ${cleanText(page.indexedBy)}, ${tx.json(cleanList(page.labels))},
          ${tx.json(cleanList(page.headings))},
          ${tx.json(page.ancestors.map((a) => ({ id: cleanText(a.id), title: cleanText(a.title) })))},
          ${cleanOpt(page.authorName)}, ${cleanOpt(page.authorEmail)}, ${cleanText(page.url)},
          ${page.embedding ?? null}, ${page.pageUpdatedAt ?? null}, ${page.indexedAt}
        )
        ON CONFLICT (page_id) DO UPDATE SET
          space_key = EXCLUDED.space_key,
          space_name = EXCLUDED.space_name,
          title = EXCLUDED.title,
          meta_text = EXCLUDED.meta_text,
          body_text = EXCLUDED.body_text,
          version_number = EXCLUDED.version_number,
          is_restricted = EXCLUDED.is_restricted,
          indexed_by = EXCLUDED.indexed_by,
          labels = EXCLUDED.labels,
          headings = EXCLUDED.headings,
          ancestors = EXCLUDED.ancestors,
          author_name = EXCLUDED.author_name,
          author_email = EXCLUDED.author_email,
          url = EXCLUDED.url,
          embedding = COALESCE(EXCLUDED.embedding, ${t.atlassianConfluencePages}.embedding),
          page_updated_at = EXCLUDED.page_updated_at,
          indexed_at = EXCLUDED.indexed_at`
      try {
        await sql.begin(async (tx) => {
          for (const page of pages) {
            // oxlint-disable-next-line no-await-in-loop -- batched inside transaction
            await writeOne(tx, page)
          }
        })
      } catch {
        for (const page of pages) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- isolate failing row after batch rollback
            await writeOne(sql, page)
          } catch (err) {
            console.error(`atlassian-index: failed to upsert Confluence page ${page.pageId}`, err)
          }
        }
      }
    },
    async getConfluencePage(pageId) {
      const { sql, t } = await db()
      const [row]: ConfluenceRow[] = await sql`
        SELECT * FROM ${t.atlassianConfluencePages} WHERE page_id = ${pageId}`
      return row ? toPage(row) : undefined
    },
    async deleteConfluencePage(pageId) {
      const { sql, t } = await db()
      const rows: { page_id: string }[] = await sql`
        DELETE FROM ${t.atlassianConfluencePages} WHERE page_id = ${pageId} RETURNING page_id`
      return rows.length > 0
    },
    async searchConfluencePages(input = {}) {
      const { sql, t } = await db()
      const limit = Math.min(Math.max(input.limit ?? 10, 1), 100)
      const spaces = input.spaceKeys?.length ? input.spaceKeys.map((s) => s.toUpperCase()) : null
      const filterSql = sql`(${spaces}::text[] IS NULL OR space_key = ANY(${spaces}::text[]))`
      const tsQuery = toTsQuery(atlassianQueryTerms(input.queries))

      if (!tsQuery && !input.queryEmbedding) {
        const rows: ConfluenceRow[] = await sql`
          SELECT * FROM ${t.atlassianConfluencePages}
          WHERE ${filterSql}
          ORDER BY COALESCE(page_updated_at, indexed_at) DESC
          LIMIT ${limit}`
        return rows.map((row) => ({ page: toPage(row), score: 1 }))
      }

      const lexicalRows: ConfluenceRow[] = tsQuery
        ? await sql`
            SELECT *, ts_rank_cd(ARRAY[${RANK_WEIGHTS[0]}, ${RANK_WEIGHTS[1]}, ${RANK_WEIGHTS[2]}, ${RANK_WEIGHTS[3]}]::float4[],
              search, to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))) AS rank
            FROM ${t.atlassianConfluencePages}
            WHERE ${filterSql} AND search @@ to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))
            ORDER BY rank DESC, COALESCE(page_updated_at, indexed_at) DESC
            LIMIT ${limit * 3}`
        : []
      const lexicalList = lexicalRows.map((row) => ({ id: row.page_id, item: toPage(row) }))

      let vectorList: { id: string; item: IndexedConfluencePageRecord }[] = []
      if (input.queryEmbedding) {
        const rows: ConfluenceRow[] = await sql`
          SELECT * FROM ${t.atlassianConfluencePages}
          WHERE ${filterSql} AND embedding IS NOT NULL
          ORDER BY COALESCE(page_updated_at, indexed_at) DESC
          LIMIT 2000`
        vectorList = rows
          .map((row) => {
            const vec = decodeFloat32(row.embedding)
            const sim = vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0
            return { row, sim }
          })
          .filter((item) => item.sim > 0.05)
          .toSorted((a, b) => b.sim - a.sim)
          .slice(0, limit * 3)
          .map((item) => ({ id: item.row.page_id, item: toPage(item.row) }))
      }

      return fuseRankedResults([lexicalList, vectorList], limit).map((row) => ({
        page: row.item,
        score: row.score,
      }))
    },
    async stats(): Promise<AtlassianIndexStats> {
      const { sql, t } = await db()
      const [jiraStats]: {
        issues: number
        projects: number
        last_indexed_at: Date | string | null
      }[] = await sql`
        SELECT count(*)::int AS issues, count(DISTINCT project_key)::int AS projects,
          max(indexed_at) AS last_indexed_at
        FROM ${t.atlassianJiraIssues}`
      const [confStats]: {
        pages: number
        spaces: number
        last_indexed_at: Date | string | null
      }[] = await sql`
        SELECT count(*)::int AS pages, count(DISTINCT space_key)::int AS spaces,
          max(indexed_at) AS last_indexed_at
        FROM ${t.atlassianConfluencePages}`
      return {
        jiraIssues: jiraStats?.issues ?? 0,
        jiraProjects: jiraStats?.projects ?? 0,
        confluencePages: confStats?.pages ?? 0,
        confluenceSpaces: confStats?.spaces ?? 0,
        ...(jiraStats?.last_indexed_at
          ? { lastJiraIndexedAt: iso(jiraStats.last_indexed_at) }
          : {}),
        ...(confStats?.last_indexed_at
          ? { lastConfluenceIndexedAt: iso(confStats.last_indexed_at) }
          : {}),
      }
    },
    async detailedStats(): Promise<AtlassianIndexDetailedStats> {
      const { sql, t } = await db()
      const projectRows: {
        project_key: string
        project_name: string | null
        total: number
        todo_count: number
        in_progress_count: number
        done_count: number
        embedded_count: number
        last_issue_updated_at: Date | string | null
        last_indexed_at: Date | string
      }[] = await sql`
        SELECT project_key,
          max(project_name) AS project_name,
          count(*)::int AS total,
          count(*) FILTER (WHERE status_category = 'todo')::int AS todo_count,
          count(*) FILTER (WHERE status_category = 'in_progress')::int AS in_progress_count,
          count(*) FILTER (WHERE status_category = 'done')::int AS done_count,
          count(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedded_count,
          max(issue_updated_at) AS last_issue_updated_at,
          max(indexed_at) AS last_indexed_at
        FROM ${t.atlassianJiraIssues}
        GROUP BY project_key
        ORDER BY total DESC, project_key ASC`
      const spaceRows: {
        space_key: string
        space_name: string | null
        total: number
        restricted_count: number
        embedded_count: number
        last_page_updated_at: Date | string | null
        last_indexed_at: Date | string
      }[] = await sql`
        SELECT space_key,
          max(space_name) AS space_name,
          count(*)::int AS total,
          count(*) FILTER (WHERE is_restricted)::int AS restricted_count,
          count(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedded_count,
          max(page_updated_at) AS last_page_updated_at,
          max(indexed_at) AS last_indexed_at
        FROM ${t.atlassianConfluencePages}
        GROUP BY space_key
        ORDER BY total DESC, space_key ASC`

      let jiraIssues = 0
      let embeddedJiraIssues = 0
      let lastJiraIndexedAt: string | undefined
      const projects = projectRows.map((row) => {
        jiraIssues += row.total
        embeddedJiraIssues += row.embedded_count
        const indexedAt = iso(row.last_indexed_at)
        if (!lastJiraIndexedAt || indexedAt > lastJiraIndexedAt) lastJiraIndexedAt = indexedAt
        return {
          projectKey: row.project_key,
          ...(row.project_name !== null ? { projectName: row.project_name } : {}),
          total: row.total,
          todoCount: row.todo_count,
          inProgressCount: row.in_progress_count,
          doneCount: row.done_count,
          embeddedCount: row.embedded_count,
          ...(row.last_issue_updated_at !== null
            ? { lastIssueUpdatedAt: iso(row.last_issue_updated_at) }
            : {}),
          lastIndexedAt: indexedAt,
        }
      })

      let confluencePages = 0
      let embeddedConfluencePages = 0
      let lastConfluenceIndexedAt: string | undefined
      const spaces = spaceRows.map((row) => {
        confluencePages += row.total
        embeddedConfluencePages += row.embedded_count
        const indexedAt = iso(row.last_indexed_at)
        if (!lastConfluenceIndexedAt || indexedAt > lastConfluenceIndexedAt) {
          lastConfluenceIndexedAt = indexedAt
        }
        return {
          spaceKey: row.space_key,
          ...(row.space_name !== null ? { spaceName: row.space_name } : {}),
          total: row.total,
          restrictedCount: row.restricted_count,
          embeddedCount: row.embedded_count,
          ...(row.last_page_updated_at !== null
            ? { lastPageUpdatedAt: iso(row.last_page_updated_at) }
            : {}),
          lastIndexedAt: indexedAt,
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
