import type {
  AtlassianConfluenceSpaceStat,
  AtlassianDocKind,
  AtlassianIndexDetailedStats,
  AtlassianIndexStats,
  AtlassianIndexStore,
  AtlassianJiraProjectStat,
  AtlassianPassage,
  IndexedAtlassianChunk,
  IndexedConfluencePageRecord,
  IndexedJiraIssueRecord,
  ScoredIndexedConfluencePage,
  ScoredIndexedJiraIssue,
  SearchIndexedConfluenceInput,
  SearchIndexedJiraInput,
  UserJiraProjectActivity,
} from './types.ts'

const MAX_QUERY_TERMS = 24
const ISSUE_KEY_RE = /\b([A-Za-z][A-Za-z0-9_]+-\d+)\b/gu
const WORD_RE = /[\p{L}\p{N}_]+/gu
const CYRILLIC_RE = /[\u0400-\u04ff]/u
const LATIN_RE = /^[a-z]+$/u
const RU_SUFFIXES = [
  '\u0438\u044f\u043c\u0438',
  '\u044f\u043c\u0438',
  '\u0430\u043c\u0438',
  '\u043e\u0433\u043e',
  '\u0435\u0433\u043e',
  '\u043e\u043c\u0443',
  '\u0435\u043c\u0443',
  '\u044b\u043c\u0438',
  '\u0438\u043c\u0438',
  '\u0442\u044c\u0441\u044f',
  '\u0442\u0441\u044f',
  '\u043d\u0438\u0435',
  '\u043d\u0438\u044f',
  '\u043d\u0438\u044e',
  '\u043d\u0438\u0438',
  '\u0430\u0442\u044c',
  '\u044f\u0442\u044c',
  '\u0438\u0442\u044c',
  '\u043e\u0432',
  '\u0435\u0432',
  '\u0435\u0439',
  '\u043e\u0439',
  '\u0438\u0439',
  '\u044b\u0439',
  '\u0430\u044f',
  '\u044f\u044f',
  '\u043e\u0435',
  '\u0435\u0435',
  '\u044b\u0435',
  '\u0438\u0435',
  '\u043e\u043c',
  '\u0435\u043c',
  '\u0430\u043c',
  '\u044f\u043c',
  '\u0430\u0445',
  '\u044f\u0445',
  '\u0443\u044e',
  '\u044e\u044e',
  '\u044b\u0445',
  '\u0438\u0445',
  '\u044b\u043c',
  '\u0438\u043c',
  '\u0430',
  '\u044f',
  '\u044b',
  '\u0438',
  '\u0443',
  '\u044e',
  '\u0435',
  '\u043e',
  '\u044c',
]
const EN_SUFFIXES = ['ations', 'ation', 'ings', 'ing', 'ies', 'ers', 'ed', 'es', 's']

export function encodeFloat32(vec: Float32Array): Uint8Array {
  const copy = new Float32Array(vec)
  return new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength)
}

export function decodeFloat32(bytes: Uint8Array | null | undefined): Float32Array | undefined {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) return undefined
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Float32Array(copy.buffer)
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    normA += x * x
    normB += y * y
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom === 0 ? 0 : dot / denom
}

export function atlassianQueryTerms(queries: readonly string[] | undefined): string[] {
  if (!queries?.length) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of queries) {
    const matches = raw.toLowerCase().match(WORD_RE)
    if (!matches) continue
    for (const token of matches) {
      if (token.length < 2 && !/^\d$/u.test(token)) continue
      if (seen.has(token)) continue
      seen.add(token)
      out.push(token)
      if (out.length >= MAX_QUERY_TERMS) return out
    }
  }
  return out
}

export function stemSearchTerm(term: string): string {
  if (CYRILLIC_RE.test(term)) {
    if (term.length < 5) return term
    for (const suffix of RU_SUFFIXES) {
      if (term.endsWith(suffix) && term.length - suffix.length >= 4) {
        return term.slice(0, -suffix.length)
      }
    }
    return term
  }
  if (LATIN_RE.test(term) && term.length >= 6) {
    for (const suffix of EN_SUFFIXES) {
      if (term.endsWith(suffix) && term.length - suffix.length >= 4) {
        return term.slice(0, -suffix.length)
      }
    }
  }
  return term
}

export function atlassianSearchTerms(queries: readonly string[] | undefined): string[] {
  return [...new Set(atlassianQueryTerms(queries).map(stemSearchTerm))]
}

const lexicalChunkScore = (chunk: IndexedAtlassianChunk, terms: readonly string[]): number => {
  if (!terms.length) return 0
  const head = (chunk.heading ?? '').toLowerCase()
  const body = chunk.text.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (head.includes(term)) score += 3
    if (body.includes(term)) score += 1
  }
  return score
}

export function selectPassages(
  chunks: readonly IndexedAtlassianChunk[],
  options: {
    terms: readonly string[]
    queryEmbedding?: Float32Array
    hits?: readonly number[]
    max: number
  },
): AtlassianPassage[] {
  if (!chunks.length) return []
  const hitRank = new Map((options.hits ?? []).map((index, rank) => [index, rank]))
  const scored = chunks.map((chunk, index) => {
    let score = lexicalChunkScore(chunk, options.terms)
    if (options.queryEmbedding) {
      const vec = decodeFloat32(chunk.embedding)
      if (vec) score += Math.max(0, cosineSimilarity(options.queryEmbedding, vec)) * 6
    }
    const rank = hitRank.get(index)
    if (rank !== undefined) score += 10 - Math.min(rank, 9)
    return { chunk, index, score }
  })
  const picked = scored
    .filter((row) => row.score > 0)
    .toSorted((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, options.max)
  const rows = picked.length ? picked : scored.slice(0, 1)
  return rows.map((row) => ({
    chunkIndex: row.index,
    ...(row.chunk.heading ? { heading: row.chunk.heading } : {}),
    text: row.chunk.text,
  }))
}

export function bestChunkLexicalScore(
  chunks: readonly IndexedAtlassianChunk[] | undefined,
  terms: readonly string[],
): number {
  let best = 0
  for (const chunk of chunks ?? []) best = Math.max(best, lexicalChunkScore(chunk, terms))
  return best
}

export function bestChunkSimilarity(
  chunks: readonly IndexedAtlassianChunk[] | undefined,
  query: Float32Array,
): number {
  let best = 0
  for (const chunk of chunks ?? []) {
    const vec = decodeFloat32(chunk.embedding)
    if (!vec) continue
    const sim = cosineSimilarity(query, vec)
    if (sim > best) best = sim
  }
  return best
}

export function extractIssueKeys(queries: readonly string[] | undefined): string[] {
  if (!queries?.length) return []
  const keys = new Set<string>()
  for (const raw of queries) {
    for (const match of raw.matchAll(ISSUE_KEY_RE)) {
      if (match[1]) keys.add(match[1].toUpperCase())
    }
  }
  return [...keys]
}

const VARIANT_QUALIFIERS = new Set([
  'speed',
  'rng',
  'instant',
  'private',
  'multitable',
  'dragon',
  'asmr',
  'vip',
  'auto',
  'lightning',
  'mini',
  'pilot',
  'demo',
  '\u0441\u043f\u0438\u0434',
  '\u0440\u043d\u0433',
  '\u043f\u0440\u0438\u0432\u0430\u0442',
  '\u043c\u0443\u043b\u044c\u0442\u0438\u0442\u0435\u0439\u0431\u043b',
  '\u0434\u0440\u0430\u0433\u043e\u043d',
])

const ARCHIVED_RE =
  /\b(?:deprea?cated|archived|obsolete|not\s+actual)\b|\u0443\u0441\u0442\u0430\u0440\u0435\u0432|\u0430\u0440\u0445\u0438\u0432/iu

export function confluenceContextAdjust(
  page: Pick<IndexedConfluencePageRecord, 'spaceKey' | 'title' | 'ancestors'>,
  rawQueries: readonly string[] | undefined,
): number {
  const queryWords = new Set(atlassianQueryTerms(rawQueries))
  const queryStems = new Set([...queryWords].map(stemSearchTerm))
  let delta = 0
  if (page.spaceKey.startsWith('~')) delta -= 0.008

  const contextText = [page.title, ...page.ancestors.map((a) => a.title)].join(' ')
  const asksArchived =
    queryWords.has('deprecated') ||
    queryWords.has('archived') ||
    queryStems.has('\u0430\u0440\u0445\u0438\u0432') ||
    queryStems.has('\u0443\u0441\u0442\u0430\u0440\u0435\u0432')
  if (!asksArchived && ARCHIVED_RE.test(contextText)) delta -= 0.01

  if (queryWords.size > 0) {
    const contextWords = new Set(atlassianQueryTerms([contextText]))
    const hasContextWord = (word: string) =>
      contextWords.has(word) ||
      [...contextWords].some((cw) => stemSearchTerm(cw) === stemSearchTerm(word))
    const requestedVariants = [...queryWords].filter((w) => VARIANT_QUALIFIERS.has(w))
    let unrequestedVariants = 0
    for (const word of contextWords) {
      if (
        VARIANT_QUALIFIERS.has(word) &&
        !queryWords.has(word) &&
        !queryStems.has(stemSearchTerm(word))
      ) {
        unrequestedVariants += 1
      }
    }
    if (unrequestedVariants > 0) {
      delta -= Math.min(0.014, unrequestedVariants * 0.007)
    }
    if (requestedVariants.length > 0) {
      if (requestedVariants.every(hasContextWord)) delta += 0.012
      else delta -= 0.005
    } else if (unrequestedVariants === 0) {
      for (const ancestor of page.ancestors) {
        const ancWords = atlassianQueryTerms([ancestor.title])
        if (
          ancWords.length > 0 &&
          ancWords.length <= 2 &&
          ancWords.every((w) => queryWords.has(w) || queryStems.has(stemSearchTerm(w)))
        ) {
          delta += 0.006
          break
        }
      }
    }
  }
  return delta
}

export function fuseRankedResults<T>(
  lists: readonly (readonly { id: string; item: T; boost?: number }[])[],
  limit: number,
): { item: T; score: number }[] {
  const scores = new Map<string, { item: T; score: number }>()
  for (const list of lists) {
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!
      const contribution = 1 / (60 + i + 1) + (entry.boost ?? 0)
      const existing = scores.get(entry.id)
      if (existing) existing.score += contribution
      else scores.set(entry.id, { item: entry.item, score: contribution })
    }
  }
  return [...scores.values()].toSorted((a, b) => b.score - a.score).slice(0, limit)
}

const cloneChunks = (chunks: readonly IndexedAtlassianChunk[]): IndexedAtlassianChunk[] =>
  chunks.map((chunk) => ({
    ...chunk,
    ...(chunk.embedding ? { embedding: new Uint8Array(chunk.embedding) } : {}),
  }))

const cloneJira = (item: IndexedJiraIssueRecord): IndexedJiraIssueRecord => {
  const copy: IndexedJiraIssueRecord = {
    ...item,
    labels: [...item.labels],
    components: [...item.components],
    fixVersions: [...item.fixVersions],
    linkedKeys: [...item.linkedKeys],
    customFields: { ...item.customFields },
    ...(item.embedding ? { embedding: new Uint8Array(item.embedding) } : {}),
  }
  delete copy.chunks
  return copy
}

const clonePage = (item: IndexedConfluencePageRecord): IndexedConfluencePageRecord => {
  const copy: IndexedConfluencePageRecord = {
    ...item,
    labels: [...item.labels],
    headings: [...item.headings],
    ancestors: item.ancestors.map((a) => ({ ...a })),
    ...(item.embedding ? { embedding: new Uint8Array(item.embedding) } : {}),
  }
  delete copy.chunks
  return copy
}

const scoreLexical = (head: string, meta: string, body: string, terms: readonly string[]) => {
  const h = head.toLowerCase()
  const m = meta.toLowerCase()
  const b = body.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (h.includes(term)) score += 5
    if (m.includes(term)) score += 3
    if (b.includes(term)) score += 1
  }
  return score
}

const chunkKey = (kind: AtlassianDocKind, id: string) => `${kind}:${id}`

export function memoryAtlassianIndex(): AtlassianIndexStore {
  const jira = new Map<string, IndexedJiraIssueRecord>()
  const pages = new Map<string, IndexedConfluencePageRecord>()
  const chunkMap = new Map<string, IndexedAtlassianChunk[]>()
  const chunksOf = (kind: AtlassianDocKind, id: string) => chunkMap.get(chunkKey(kind, id)) ?? []

  return {
    async upsertJiraIssues(issues) {
      for (const issue of issues) {
        const key = issue.issueKey.toUpperCase()
        jira.set(
          key,
          cloneJira({ ...issue, issueKey: key, projectKey: issue.projectKey.toUpperCase() }),
        )
        if (issue.chunks) chunkMap.set(chunkKey('jira', key), cloneChunks(issue.chunks))
      }
    },
    async getJiraIssue(issueKey) {
      const found = jira.get(issueKey.toUpperCase())
      return found ? cloneJira(found) : undefined
    },
    async deleteJiraIssue(issueKey) {
      chunkMap.delete(chunkKey('jira', issueKey.toUpperCase()))
      return jira.delete(issueKey.toUpperCase())
    },
    async searchJiraIssues(input: SearchIndexedJiraInput = {}): Promise<ScoredIndexedJiraIssue[]> {
      const limit = Math.min(Math.max(input.limit ?? 15, 1), 100)
      const includeProjects = input.projectKeys?.length
        ? new Set(input.projectKeys.map((p) => p.toUpperCase()))
        : undefined
      const excludeProjects = input.excludeProjectKeys?.length
        ? new Set(input.excludeProjectKeys.map((p) => p.toUpperCase()))
        : undefined
      const statuses = input.statusCategories?.length ? new Set(input.statusCategories) : undefined
      const issueTypes = input.issueTypes?.length
        ? new Set(input.issueTypes.map((t) => t.toLowerCase()))
        : undefined

      const candidates = [...jira.values()].filter(
        (item) =>
          (!includeProjects || includeProjects.has(item.projectKey)) &&
          (!excludeProjects || !excludeProjects.has(item.projectKey)) &&
          (!statuses || (item.statusCategory !== undefined && statuses.has(item.statusCategory))) &&
          (!issueTypes ||
            (item.issueType !== undefined && issueTypes.has(item.issueType.toLowerCase()))),
      )

      const terms = atlassianSearchTerms(input.queries)
      const exactKeys = new Set(extractIssueKeys(input.queries))
      if (!terms.length && !input.queryEmbedding) {
        return candidates
          .toSorted((a, b) =>
            (b.issueUpdatedAt ?? b.indexedAt).localeCompare(a.issueUpdatedAt ?? a.indexedAt),
          )
          .slice(0, limit)
          .map((issue) => ({ issue: cloneJira(issue), score: 1 }))
      }

      const lexicalList = candidates
        .map((issue) => {
          const base = terms.length
            ? scoreLexical(
                `${issue.issueKey} ${issue.summary}`,
                issue.metaText,
                issue.bodyText,
                terms,
              )
            : 0
          const exact = exactKeys.has(issue.issueKey)
          return { issue, base, exact }
        })
        .filter((row) => row.base > 0 || row.exact)
        .toSorted((a, b) => Number(b.exact) - Number(a.exact) || b.base - a.base)
        .slice(0, limit * 3)
        .map((row) => ({ id: row.issue.issueKey, item: row.issue, boost: row.exact ? 0.5 : 0 }))

      const chunkLexicalList = terms.length
        ? candidates
            .map((issue) => ({
              issue,
              score: bestChunkLexicalScore(chunksOf('jira', issue.issueKey), terms),
            }))
            .filter((row) => row.score > 0)
            .toSorted((a, b) => b.score - a.score)
            .slice(0, limit * 3)
            .map((row) => ({ id: row.issue.issueKey, item: row.issue }))
        : []

      const vectorList = input.queryEmbedding
        ? candidates
            .map((issue) => {
              const vec = decodeFloat32(issue.embedding)
              const docSim = vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0
              const chunkSim = bestChunkSimilarity(
                chunksOf('jira', issue.issueKey),
                input.queryEmbedding!,
              )
              return { issue, sim: Math.max(docSim, chunkSim) }
            })
            .filter((row) => row.sim > 0.05)
            .toSorted((a, b) => b.sim - a.sim)
            .slice(0, limit * 3)
            .map((row) => ({ id: row.issue.issueKey, item: row.issue }))
        : []

      return fuseRankedResults([lexicalList, chunkLexicalList, vectorList], limit).map((row) => ({
        issue: cloneJira(row.item),
        score: row.score,
        passages: selectPassages(chunksOf('jira', row.item.issueKey), {
          terms,
          ...(input.queryEmbedding ? { queryEmbedding: input.queryEmbedding } : {}),
          max: 3,
        }),
      }))
    },
    async userProjectActivity({ email, accountId }): Promise<UserJiraProjectActivity[]> {
      const targetEmail = email?.trim().toLowerCase()
      const targetId = accountId?.trim()
      if (!targetEmail && !targetId) return []
      const map = new Map<string, UserJiraProjectActivity>()
      for (const issue of jira.values()) {
        const matchesEmail =
          Boolean(targetEmail) &&
          (issue.assigneeEmail?.toLowerCase() === targetEmail ||
            issue.reporterEmail?.toLowerCase() === targetEmail)
        const matchesId =
          Boolean(targetId) && (issue.assigneeId === targetId || issue.reporterId === targetId)
        if (!matchesEmail && !matchesId) continue
        const at = issue.issueUpdatedAt ?? issue.indexedAt
        const prev = map.get(issue.projectKey)
        if (prev) {
          prev.count += 1
          if (at > prev.lastUpdatedAt) prev.lastUpdatedAt = at
          if (!prev.projectName && issue.projectName) prev.projectName = issue.projectName
        } else {
          map.set(issue.projectKey, {
            projectKey: issue.projectKey,
            ...(issue.projectName ? { projectName: issue.projectName } : {}),
            count: 1,
            lastUpdatedAt: at,
          })
        }
      }
      return [...map.values()].toSorted(
        (a, b) => b.count - a.count || b.lastUpdatedAt.localeCompare(a.lastUpdatedAt),
      )
    },
    async recentProjectIssues(projectKey, options = {}) {
      const key = projectKey.toUpperCase()
      const type = options.issueType?.toLowerCase()
      return [...jira.values()]
        .filter(
          (item) =>
            item.projectKey === key &&
            (!type || (item.issueType !== undefined && item.issueType.toLowerCase() === type)),
        )
        .toSorted((a, b) =>
          (b.issueUpdatedAt ?? b.indexedAt).localeCompare(a.issueUpdatedAt ?? a.indexedAt),
        )
        .slice(0, options.limit ?? 10)
        .map(cloneJira)
    },
    async upsertConfluencePages(items) {
      for (const page of items) {
        pages.set(page.pageId, clonePage(page))
        if (page.chunks) chunkMap.set(chunkKey('confluence', page.pageId), cloneChunks(page.chunks))
      }
    },
    async getConfluencePage(pageId) {
      const found = pages.get(pageId)
      return found ? clonePage(found) : undefined
    },
    async deleteConfluencePage(pageId) {
      chunkMap.delete(chunkKey('confluence', pageId))
      return pages.delete(pageId)
    },
    async searchConfluencePages(
      input: SearchIndexedConfluenceInput = {},
    ): Promise<ScoredIndexedConfluencePage[]> {
      const limit = Math.min(Math.max(input.limit ?? 10, 1), 100)
      const spaces = input.spaceKeys?.length
        ? new Set(input.spaceKeys.map((s) => s.toUpperCase()))
        : undefined
      const ancestorId = input.ancestorId?.trim() || undefined
      const candidates = [...pages.values()].filter(
        (item) =>
          (!spaces || spaces.has(item.spaceKey.toUpperCase())) &&
          (!ancestorId ||
            item.pageId === ancestorId ||
            item.ancestors.some((a) => a.id === ancestorId)),
      )
      const terms = atlassianSearchTerms(input.queries)
      if (!terms.length && !input.queryEmbedding) {
        return candidates
          .toSorted((a, b) =>
            (b.pageUpdatedAt ?? b.indexedAt).localeCompare(a.pageUpdatedAt ?? a.indexedAt),
          )
          .slice(0, limit)
          .map((page) => ({ page: clonePage(page), score: 1 }))
      }

      const lexicalList = candidates
        .map((page) => ({
          page,
          base: terms.length ? scoreLexical(page.title, page.metaText, page.bodyText, terms) : 0,
        }))
        .filter((row) => row.base > 0)
        .toSorted((a, b) => b.base - a.base)
        .slice(0, limit * 3)
        .map((row) => ({ id: row.page.pageId, item: row.page }))

      const chunkLexicalList = terms.length
        ? candidates
            .map((page) => ({
              page,
              score: bestChunkLexicalScore(chunksOf('confluence', page.pageId), terms),
            }))
            .filter((row) => row.score > 0)
            .toSorted((a, b) => b.score - a.score)
            .slice(0, limit * 3)
            .map((row) => ({ id: row.page.pageId, item: row.page }))
        : []

      const vectorList = input.queryEmbedding
        ? candidates
            .map((page) => {
              const vec = decodeFloat32(page.embedding)
              const docSim = vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0
              const chunkSim = bestChunkSimilarity(
                chunksOf('confluence', page.pageId),
                input.queryEmbedding!,
              )
              return { page, sim: Math.max(docSim, chunkSim) }
            })
            .filter((row) => row.sim > 0.05)
            .toSorted((a, b) => b.sim - a.sim)
            .slice(0, limit * 3)
            .map((row) => ({ id: row.page.pageId, item: row.page }))
        : []

      const fused = fuseRankedResults([lexicalList, chunkLexicalList, vectorList], limit * 2)
        .map((row) => ({
          item: row.item,
          score: Math.max(0.0001, row.score + confluenceContextAdjust(row.item, input.queries)),
        }))
        .toSorted((a, b) => b.score - a.score)
        .slice(0, limit)

      return fused.map((row) => ({
        page: clonePage(row.item),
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
      return [...pages.values()]
        .filter((page) => {
          if (spaces && !spaces.has(page.spaceKey.toUpperCase())) return false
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
        .map(clonePage)
    },
    async putChunks(kind, docId, chunks) {
      const id = kind === 'jira' ? docId.toUpperCase() : docId
      chunkMap.set(chunkKey(kind, id), cloneChunks(chunks))
    },
    async getChunks(kind, docId) {
      const id = kind === 'jira' ? docId.toUpperCase() : docId
      return cloneChunks(chunksOf(kind, id))
    },
    async listDocsWithoutChunks(kind, limit) {
      const ids = kind === 'jira' ? [...jira.keys()] : [...pages.keys()]
      return ids.filter((id) => !chunkMap.has(chunkKey(kind, id))).slice(0, limit)
    },
    async scanConfluencePages({ contains, afterPageId, spaceKeys, excludePersonalSpaces, limit }) {
      const spaces = spaceKeys?.length ? new Set(spaceKeys.map((s) => s.toUpperCase())) : undefined
      return [...pages.values()]
        .filter(
          (p) =>
            (!afterPageId || p.pageId > afterPageId) &&
            (!spaces || spaces.has(p.spaceKey.toUpperCase())) &&
            (!excludePersonalSpaces || !p.spaceKey.startsWith('~')) &&
            p.bodyText.includes(contains),
        )
        .toSorted((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0))
        .slice(0, limit)
        .map(clonePage)
    },
    async stats(): Promise<AtlassianIndexStats> {
      const jiraProjects = new Set<string>()
      const confSpaces = new Set<string>()
      let lastJiraIndexedAt: string | undefined
      let lastConfluenceIndexedAt: string | undefined
      for (const item of jira.values()) {
        jiraProjects.add(item.projectKey)
        if (!lastJiraIndexedAt || item.indexedAt > lastJiraIndexedAt) {
          lastJiraIndexedAt = item.indexedAt
        }
      }
      for (const item of pages.values()) {
        confSpaces.add(item.spaceKey)
        if (!lastConfluenceIndexedAt || item.indexedAt > lastConfluenceIndexedAt) {
          lastConfluenceIndexedAt = item.indexedAt
        }
      }
      return {
        jiraIssues: jira.size,
        jiraProjects: jiraProjects.size,
        confluencePages: pages.size,
        confluenceSpaces: confSpaces.size,
        ...(lastJiraIndexedAt ? { lastJiraIndexedAt } : {}),
        ...(lastConfluenceIndexedAt ? { lastConfluenceIndexedAt } : {}),
      }
    },
    async detailedStats(): Promise<AtlassianIndexDetailedStats> {
      const projectMap = new Map<string, AtlassianJiraProjectStat>()
      let embeddedJiraIssues = 0
      let lastJiraIndexedAt: string | undefined
      for (const item of jira.values()) {
        if (item.embedding?.byteLength) embeddedJiraIssues += 1
        if (!lastJiraIndexedAt || item.indexedAt > lastJiraIndexedAt) {
          lastJiraIndexedAt = item.indexedAt
        }
        const prev = projectMap.get(item.projectKey) ?? {
          projectKey: item.projectKey,
          ...(item.projectName ? { projectName: item.projectName } : {}),
          total: 0,
          todoCount: 0,
          inProgressCount: 0,
          doneCount: 0,
          embeddedCount: 0,
          lastIndexedAt: item.indexedAt,
        }
        prev.total += 1
        if (item.statusCategory === 'todo') prev.todoCount += 1
        else if (item.statusCategory === 'in_progress') prev.inProgressCount += 1
        else if (item.statusCategory === 'done') prev.doneCount += 1
        if (item.embedding?.byteLength) prev.embeddedCount += 1
        if (!prev.projectName && item.projectName) prev.projectName = item.projectName
        if (
          item.issueUpdatedAt &&
          (!prev.lastIssueUpdatedAt || item.issueUpdatedAt > prev.lastIssueUpdatedAt)
        ) {
          prev.lastIssueUpdatedAt = item.issueUpdatedAt
        }
        if (item.indexedAt > prev.lastIndexedAt) prev.lastIndexedAt = item.indexedAt
        projectMap.set(item.projectKey, prev)
      }

      const spaceMap = new Map<string, AtlassianConfluenceSpaceStat>()
      let embeddedConfluencePages = 0
      let lastConfluenceIndexedAt: string | undefined
      for (const item of pages.values()) {
        if (item.embedding?.byteLength) embeddedConfluencePages += 1
        if (!lastConfluenceIndexedAt || item.indexedAt > lastConfluenceIndexedAt) {
          lastConfluenceIndexedAt = item.indexedAt
        }
        const prev = spaceMap.get(item.spaceKey) ?? {
          spaceKey: item.spaceKey,
          ...(item.spaceName ? { spaceName: item.spaceName } : {}),
          total: 0,
          restrictedCount: 0,
          embeddedCount: 0,
          lastIndexedAt: item.indexedAt,
        }
        prev.total += 1
        if (item.isRestricted) prev.restrictedCount += 1
        if (item.embedding?.byteLength) prev.embeddedCount += 1
        if (!prev.spaceName && item.spaceName) prev.spaceName = item.spaceName
        if (
          item.pageUpdatedAt &&
          (!prev.lastPageUpdatedAt || item.pageUpdatedAt > prev.lastPageUpdatedAt)
        ) {
          prev.lastPageUpdatedAt = item.pageUpdatedAt
        }
        if (item.indexedAt > prev.lastIndexedAt) prev.lastIndexedAt = item.indexedAt
        spaceMap.set(item.spaceKey, prev)
      }

      return {
        jiraIssues: jira.size,
        jiraProjects: projectMap.size,
        confluencePages: pages.size,
        confluenceSpaces: spaceMap.size,
        embeddedJiraIssues,
        embeddedConfluencePages,
        ...(lastJiraIndexedAt ? { lastJiraIndexedAt } : {}),
        ...(lastConfluenceIndexedAt ? { lastConfluenceIndexedAt } : {}),
        projects: [...projectMap.values()].toSorted(
          (a, b) => b.total - a.total || a.projectKey.localeCompare(b.projectKey),
        ),
        spaces: [...spaceMap.values()].toSorted(
          (a, b) => b.total - a.total || a.spaceKey.localeCompare(b.spaceKey),
        ),
      }
    },
  }
}
