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
  atlassianQueryTerms,
  atlassianSearchTerms,
  confluenceContextAdjust,
  cosineSimilarity,
  decodeFloat32,
  encodeFloat32,
  extractIssueKeys,
  fuseRankedResults,
  selectPassages,
} from '@holtkeeper/store'
import type { SQL } from 'bun'

import { RANK_WEIGHTS } from './search.ts'
import type { Db } from './tables.ts'

const VECTOR_DIMENSIONS = 1536
const CHUNK_FALLBACK_SCAN = 8000

interface VectorSupport {
  schema: string
  iterative: boolean
}

interface ChunkHit {
  docId: string
  chunkIndex: number
}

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

const toStemQuery = (terms: readonly string[]): string | undefined =>
  terms.length ? terms.map((term) => `'${term}'`).join(' | ') : undefined

const vectorLiteral = (vec: Float32Array): string => `[${Array.from(vec).join(',')}]`

const parseVectorLiteral = (raw: string | null): Uint8Array | undefined => {
  if (!raw || !raw.startsWith('[') || !raw.endsWith(']')) return undefined
  const inner = raw.slice(1, -1).trim()
  if (!inner) return undefined
  const nums = inner.split(',').map(Number)
  if (!nums.length || nums.some((n) => !Number.isFinite(n))) return undefined
  return encodeFloat32(new Float32Array(nums))
}

const groupHits = (hits: readonly ChunkHit[]) => {
  const order: string[] = []
  const byDoc = new Map<string, number[]>()
  for (const hit of hits) {
    const list = byDoc.get(hit.docId)
    if (list) {
      if (!list.includes(hit.chunkIndex)) list.push(hit.chunkIndex)
    } else {
      byDoc.set(hit.docId, [hit.chunkIndex])
      order.push(hit.docId)
    }
  }
  return { order, byDoc }
}

export function postgresAtlassianIndex(
  db: () => Promise<Db>,
  schema = 'holtkeeper',
): AtlassianIndexStore {
  let vectorSupport: Promise<VectorSupport | null> | undefined

  const vectorInfo = (sql: Db['sql']): Promise<VectorSupport | null> => {
    vectorSupport ??= (async () => {
      const [column]: { ok: number }[] = await sql`
        SELECT 1 AS ok FROM information_schema.columns
        WHERE table_schema = ${schema} AND table_name = 'atlassian_chunks'
          AND column_name = 'embedding_vec'`
      if (!column) return null
      const [ext]: { schema: string; version: string }[] = await sql`
        SELECT n.nspname AS schema, e.extversion AS version
        FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname = 'vector'`
      if (!ext) return null
      const [major = 0, minor = 0] = ext.version.split('.').map(Number)
      return { schema: ext.schema, iterative: major > 0 || minor >= 8 }
    })().catch(() => {
      vectorSupport = undefined
      return null
    })
    return vectorSupport
  }

  const writeChunks = async (
    tx: Db['sql'],
    t: Db['t'],
    kind: AtlassianDocKind,
    docId: string,
    chunks: readonly IndexedAtlassianChunk[],
    vs: VectorSupport | null,
  ) => {
    await tx`DELETE FROM ${t.atlassianChunks} WHERE kind = ${kind} AND doc_id = ${docId}`
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!
      const vec = decodeFloat32(chunk.embedding)
      const heading = cleanText(chunk.heading ?? '')
      const text = cleanText(chunk.text)
      if (vs && vec?.length === VECTOR_DIMENSIONS) {
        // oxlint-disable-next-line no-await-in-loop -- ordered chunk rows inside one transaction
        await tx`
          INSERT INTO ${t.atlassianChunks} (kind, doc_id, chunk_index, heading, text, embedding_vec)
          VALUES (${kind}, ${docId}, ${i}, ${heading}, ${text}, ${vectorLiteral(vec)}::${tx(vs.schema)}.vector)`
      } else {
        // oxlint-disable-next-line no-await-in-loop -- ordered chunk rows inside one transaction
        await tx`
          INSERT INTO ${t.atlassianChunks} (kind, doc_id, chunk_index, heading, text, embedding)
          VALUES (${kind}, ${docId}, ${i}, ${heading}, ${text}, ${vs ? null : (chunk.embedding ?? null)})`
      }
    }
  }

  const searchChunks = async (input: {
    kind: AtlassianDocKind
    docTable: SQL.Query<unknown>
    docIdColumn: 'issue_key' | 'page_id'
    updatedColumn: 'issue_updated_at' | 'page_updated_at'
    filterSql: SQL.Query<unknown>
    terms: readonly string[]
    rawTerms: readonly string[]
    queryEmbedding?: Float32Array
    limit: number
  }): Promise<{ lexical: ChunkHit[]; vector: ChunkHit[]; vs: VectorSupport | null }> => {
    const { sql, t } = await db()
    const vs = await vectorInfo(sql)
    const idCol = sql(input.docIdColumn)
    const updCol = sql(input.updatedColumn)
    const take = input.limit * 8
    const tsQuery = toTsQuery(input.terms)
    const stemQuery = toStemQuery(input.rawTerms)

    const chunkRows: { doc_id: string; chunk_index: number }[] = tsQuery
      ? await sql`
            SELECT c.doc_id, c.chunk_index,
              ts_rank_cd(ARRAY[${RANK_WEIGHTS[0]}, ${RANK_WEIGHTS[1]}, ${RANK_WEIGHTS[2]}, ${RANK_WEIGHTS[3]}]::float4[],
                c.search, to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))) +
              ts_rank_cd(ARRAY[${RANK_WEIGHTS[0]}, ${RANK_WEIGHTS[1]}, ${RANK_WEIGHTS[2]}, ${RANK_WEIGHTS[3]}]::float4[],
                c.search_stem, to_tsquery('russian', ${t.knowledgeFold}(${stemQuery ?? ''}::text))) AS rank
            FROM ${t.atlassianChunks} c
            JOIN ${input.docTable} d ON d.${idCol} = c.doc_id
            WHERE c.kind = ${input.kind} AND ${input.filterSql}
              AND (c.search @@ to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))
                OR c.search_stem @@ to_tsquery('russian', ${t.knowledgeFold}(${stemQuery ?? ''}::text)))
            ORDER BY rank DESC, COALESCE(d.${updCol}, d.indexed_at) DESC
            LIMIT ${take}`
      : []
    const lexical: ChunkHit[] = chunkRows.map((row) => ({
      docId: row.doc_id,
      chunkIndex: row.chunk_index,
    }))

    let vector: ChunkHit[] = []
    if (input.queryEmbedding) {
      if (vs && input.queryEmbedding.length === VECTOR_DIMENSIONS) {
        const literal = vectorLiteral(input.queryEmbedding)
        const rows: { doc_id: string; chunk_index: number }[] = await sql.begin(async (tx) => {
          await tx`SELECT set_config('hnsw.ef_search', '200', true)`
          if (vs.iterative) {
            await tx`SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)`
          }
          return tx`
            SELECT c.doc_id, c.chunk_index
            FROM ${t.atlassianChunks} c
            JOIN ${input.docTable} d ON d.${idCol} = c.doc_id
            WHERE c.kind = ${input.kind} AND c.embedding_vec IS NOT NULL AND ${input.filterSql}
            ORDER BY c.embedding_vec OPERATOR(${tx(vs.schema)}.<=>) ${literal}::${tx(vs.schema)}.vector
            LIMIT ${take}`
        })
        vector = rows.map((row) => ({ docId: row.doc_id, chunkIndex: row.chunk_index }))
      } else if (!vs) {
        const rows: { doc_id: string; chunk_index: number; embedding: Uint8Array | null }[] =
          await sql`
            SELECT c.doc_id, c.chunk_index, c.embedding
            FROM ${t.atlassianChunks} c
            JOIN ${input.docTable} d ON d.${idCol} = c.doc_id
            WHERE c.kind = ${input.kind} AND c.embedding IS NOT NULL AND ${input.filterSql}
            ORDER BY COALESCE(d.${updCol}, d.indexed_at) DESC
            LIMIT ${CHUNK_FALLBACK_SCAN}`
        vector = rows
          .map((row) => {
            const vec = decodeFloat32(row.embedding)
            return {
              docId: row.doc_id,
              chunkIndex: row.chunk_index,
              sim: vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0,
            }
          })
          .filter((row) => row.sim > 0.05)
          .toSorted((a, b) => b.sim - a.sim)
          .slice(0, take)
          .map(({ docId, chunkIndex }) => ({ docId, chunkIndex }))
      }
    }
    return { lexical, vector, vs }
  }

  const loadChunks = async (kind: AtlassianDocKind, ids: readonly string[]) => {
    const out = new Map<string, IndexedAtlassianChunk[]>()
    if (!ids.length) return out
    const { sql, t } = await db()
    const rows: { doc_id: string; chunk_index: number; heading: string; text: string }[] =
      await sql`
        SELECT doc_id, chunk_index, heading, text FROM ${t.atlassianChunks}
        WHERE kind = ${kind} AND doc_id = ANY(${[...ids]}::text[])
        ORDER BY doc_id, chunk_index`
    for (const row of rows) {
      const list = out.get(row.doc_id) ?? []
      list[row.chunk_index] = { ...(row.heading ? { heading: row.heading } : {}), text: row.text }
      out.set(row.doc_id, list)
    }
    for (const [id, list] of out) out.set(id, list.filter(Boolean))
    return out
  }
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
      const vs = await vectorInfo(sql)
      const writeWithChunks = async (tx: typeof sql, issue: IndexedJiraIssueRecord) => {
        await writeOne(tx, issue)
        if (issue.chunks) {
          await writeChunks(
            tx,
            t,
            'jira',
            cleanText(issue.issueKey.toUpperCase()),
            issue.chunks,
            vs,
          )
        }
      }
      try {
        await sql.begin(async (tx) => {
          for (const issue of issues) {
            // oxlint-disable-next-line no-await-in-loop -- batched inside transaction
            await writeWithChunks(tx, issue)
          }
        })
      } catch {
        for (const issue of issues) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- isolate failing row after batch rollback
            await sql.begin((tx) => writeWithChunks(tx, issue))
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
      await sql`DELETE FROM ${t.atlassianChunks} WHERE kind = 'jira' AND doc_id = ${issueKey.toUpperCase()}`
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

      const terms = atlassianSearchTerms(input.queries)
      const rawTerms = atlassianQueryTerms(input.queries)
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

      const chunkHits = await searchChunks({
        kind: 'jira',
        docTable: t.atlassianJiraIssues,
        docIdColumn: 'issue_key',
        updatedColumn: 'issue_updated_at',
        filterSql,
        terms,
        rawTerms,
        ...(input.queryEmbedding ? { queryEmbedding: input.queryEmbedding } : {}),
        limit,
      })
      const chunkLexical = groupHits(chunkHits.lexical)
      const chunkVector = groupHits(chunkHits.vector)

      let vectorList: { id: string; item: IndexedJiraIssueRecord }[] = []
      if (input.queryEmbedding) {
        const rows: JiraRow[] = await sql`
          SELECT * FROM ${t.atlassianJiraIssues} d
          WHERE ${filterSql} AND embedding IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM ${t.atlassianChunks} c WHERE c.kind = 'jira' AND c.doc_id = d.issue_key)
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

      const known = new Map<string, IndexedJiraIssueRecord>()
      for (const row of [...lexicalList, ...vectorList]) known.set(row.id, row.item)
      const missing = [...new Set([...chunkLexical.order, ...chunkVector.order])].filter(
        (id) => !known.has(id),
      )
      if (missing.length) {
        const rows: JiraRow[] = await sql`
          SELECT * FROM ${t.atlassianJiraIssues} WHERE issue_key = ANY(${missing}::text[])`
        for (const row of rows) known.set(row.issue_key, toJira(row))
      }
      const asList = (order: readonly string[]) =>
        order.flatMap((id) => {
          const item = known.get(id)
          return item ? [{ id, item }] : []
        })

      const fused = fuseRankedResults(
        [lexicalList, asList(chunkLexical.order), asList(chunkVector.order), vectorList],
        limit,
      )
      const chunks = await loadChunks(
        'jira',
        fused.map((row) => row.item.issueKey),
      )
      return fused.map((row) => ({
        issue: row.item,
        score: row.score,
        passages: selectPassages(chunks.get(row.item.issueKey) ?? [], {
          terms,
          hits: [
            ...(chunkVector.byDoc.get(row.item.issueKey) ?? []),
            ...(chunkLexical.byDoc.get(row.item.issueKey) ?? []),
          ],
          max: 3,
        }),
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
      const vs = await vectorInfo(sql)
      const writeWithChunks = async (tx: typeof sql, page: IndexedConfluencePageRecord) => {
        await writeOne(tx, page)
        if (page.chunks) {
          await writeChunks(tx, t, 'confluence', cleanText(page.pageId), page.chunks, vs)
        }
      }
      try {
        await sql.begin(async (tx) => {
          for (const page of pages) {
            // oxlint-disable-next-line no-await-in-loop -- batched inside transaction
            await writeWithChunks(tx, page)
          }
        })
      } catch {
        for (const page of pages) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- isolate failing row after batch rollback
            await sql.begin((tx) => writeWithChunks(tx, page))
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
      await sql`DELETE FROM ${t.atlassianChunks} WHERE kind = 'confluence' AND doc_id = ${pageId}`
      const rows: { page_id: string }[] = await sql`
        DELETE FROM ${t.atlassianConfluencePages} WHERE page_id = ${pageId} RETURNING page_id`
      return rows.length > 0
    },
    async searchConfluencePages(input = {}) {
      const { sql, t } = await db()
      const limit = Math.min(Math.max(input.limit ?? 10, 1), 100)
      const spaces = input.spaceKeys?.length ? input.spaceKeys.map((s) => s.toUpperCase()) : null
      const ancestorId = input.ancestorId?.trim() || null
      const filterSql = sql`(${spaces}::text[] IS NULL OR space_key = ANY(${spaces}::text[]))
        AND (${ancestorId}::text IS NULL OR page_id = ${ancestorId}::text OR ancestors @> jsonb_build_array(jsonb_build_object('id', ${ancestorId}::text)))`
      const terms = atlassianSearchTerms(input.queries)
      const rawTerms = atlassianQueryTerms(input.queries)
      const tsQuery = toTsQuery(terms)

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

      const chunkHits = await searchChunks({
        kind: 'confluence',
        docTable: t.atlassianConfluencePages,
        docIdColumn: 'page_id',
        updatedColumn: 'page_updated_at',
        filterSql,
        terms,
        rawTerms,
        ...(input.queryEmbedding ? { queryEmbedding: input.queryEmbedding } : {}),
        limit,
      })
      const chunkLexical = groupHits(chunkHits.lexical)
      const chunkVector = groupHits(chunkHits.vector)

      let vectorList: { id: string; item: IndexedConfluencePageRecord }[] = []
      if (input.queryEmbedding) {
        const rows: ConfluenceRow[] = await sql`
          SELECT * FROM ${t.atlassianConfluencePages} d
          WHERE ${filterSql} AND embedding IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM ${t.atlassianChunks} c WHERE c.kind = 'confluence' AND c.doc_id = d.page_id)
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

      const known = new Map<string, IndexedConfluencePageRecord>()
      for (const row of [...lexicalList, ...vectorList]) known.set(row.id, row.item)
      const missing = [...new Set([...chunkLexical.order, ...chunkVector.order])].filter(
        (id) => !known.has(id),
      )
      if (missing.length) {
        const rows: ConfluenceRow[] = await sql`
          SELECT * FROM ${t.atlassianConfluencePages} WHERE page_id = ANY(${missing}::text[])`
        for (const row of rows) known.set(row.page_id, toPage(row))
      }
      const asList = (order: readonly string[]) =>
        order.flatMap((id) => {
          const item = known.get(id)
          return item ? [{ id, item }] : []
        })

      const fused = fuseRankedResults(
        [lexicalList, asList(chunkLexical.order), asList(chunkVector.order), vectorList],
        limit * 2,
      )
        .map((row) => ({
          item: row.item,
          score: Math.max(0.0001, row.score + confluenceContextAdjust(row.item, input.queries)),
        }))
        .toSorted((a, b) => b.score - a.score)
        .slice(0, limit)
      const chunks = await loadChunks(
        'confluence',
        fused.map((row) => row.item.pageId),
      )
      return fused.map((row) => ({
        page: row.item,
        score: row.score,
        passages: selectPassages(chunks.get(row.item.pageId) ?? [], {
          terms,
          hits: [
            ...(chunkVector.byDoc.get(row.item.pageId) ?? []),
            ...(chunkLexical.byDoc.get(row.item.pageId) ?? []),
          ],
          max: 3,
        }),
      }))
    },
    async listConfluenceChildren(input) {
      const { sql, t } = await db()
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
      const spaces = input.spaceKeys?.length ? input.spaceKeys.map((s) => s.toUpperCase()) : null
      const ancestorId = input.ancestorId?.trim() || null
      const escaped = input.titleQuery?.trim().replaceAll(/[%_\\]/gu, '\\$&') || null
      const titlePattern = escaped ? `%${escaped}%` : null
      const fetchLimit = input.directOnly && ancestorId ? Math.max(limit * 8, 400) : limit
      const rows: ConfluenceRow[] = await sql`
        SELECT * FROM ${t.atlassianConfluencePages}
        WHERE (${spaces}::text[] IS NULL OR space_key = ANY(${spaces}::text[]))
          AND (${ancestorId}::text IS NULL OR ancestors @> jsonb_build_array(jsonb_build_object('id', ${ancestorId}::text)))
          AND (${titlePattern}::text IS NULL OR title ILIKE ${titlePattern}::text)
        ORDER BY jsonb_array_length(ancestors) ASC, title ASC
        LIMIT ${fetchLimit}`
      const pages = rows.map(toPage)
      if (input.directOnly && ancestorId) {
        return pages.filter((p) => p.ancestors.at(-1)?.id === ancestorId).slice(0, limit)
      }
      return pages.slice(0, limit)
    },
    async putChunks(kind, docId, chunks) {
      const { sql, t } = await db()
      const vs = await vectorInfo(sql)
      const id = cleanText(kind === 'jira' ? docId.toUpperCase() : docId)
      await sql.begin((tx) => writeChunks(tx, t, kind, id, chunks, vs))
    },
    async getChunks(kind, docId) {
      const { sql, t } = await db()
      const vs = await vectorInfo(sql)
      const id = cleanText(kind === 'jira' ? docId.toUpperCase() : docId)
      if (vs) {
        const rows: {
          heading: string
          text: string
          embedding: Uint8Array | null
          vec_text: string | null
        }[] = await sql`
          SELECT heading, text, embedding, embedding_vec::text AS vec_text
          FROM ${t.atlassianChunks}
          WHERE kind = ${kind} AND doc_id = ${id}
          ORDER BY chunk_index`
        return rows.map((row) => {
          const emb = row.embedding
            ? new Uint8Array(row.embedding)
            : parseVectorLiteral(row.vec_text)
          return {
            ...(row.heading ? { heading: row.heading } : {}),
            text: row.text,
            ...(emb ? { embedding: emb } : {}),
          }
        })
      }
      const rows: {
        heading: string
        text: string
        embedding: Uint8Array | null
      }[] = await sql`
        SELECT heading, text, embedding
        FROM ${t.atlassianChunks}
        WHERE kind = ${kind} AND doc_id = ${id}
        ORDER BY chunk_index`
      return rows.map((row) => ({
        ...(row.heading ? { heading: row.heading } : {}),
        text: row.text,
        ...(row.embedding ? { embedding: new Uint8Array(row.embedding) } : {}),
      }))
    },
    async listDocsWithoutChunks(kind, limit) {
      const { sql, t } = await db()
      const rows: { id: string }[] =
        kind === 'jira'
          ? await sql`
              SELECT issue_key AS id FROM ${t.atlassianJiraIssues} d
              WHERE NOT EXISTS (
                SELECT 1 FROM ${t.atlassianChunks} c WHERE c.kind = 'jira' AND c.doc_id = d.issue_key)
              ORDER BY COALESCE(issue_updated_at, indexed_at) DESC
              LIMIT ${limit}`
          : await sql`
              SELECT page_id AS id FROM ${t.atlassianConfluencePages} d
              WHERE NOT EXISTS (
                SELECT 1 FROM ${t.atlassianChunks} c WHERE c.kind = 'confluence' AND c.doc_id = d.page_id)
              ORDER BY COALESCE(page_updated_at, indexed_at) DESC
              LIMIT ${limit}`
      return rows.map((row) => row.id)
    },
    async scanConfluencePages({ contains, afterPageId, spaceKeys, excludePersonalSpaces, limit }) {
      const { sql, t } = await db()
      const spaces = spaceKeys?.length ? spaceKeys.map((s) => s.toUpperCase()) : null
      const noPersonal = excludePersonalSpaces === true
      const rows: ConfluenceRow[] = await sql`
        SELECT * FROM ${t.atlassianConfluencePages}
        WHERE page_id COLLATE "C" > ${afterPageId ?? ''}
          AND strpos(body_text, ${contains}) > 0
          AND (${spaces}::text[] IS NULL OR space_key = ANY(${spaces}::text[]))
          AND (NOT ${noPersonal}::boolean OR space_key NOT LIKE '~%')
        ORDER BY page_id COLLATE "C"
        LIMIT ${limit}`
      return rows.map(toPage)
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
