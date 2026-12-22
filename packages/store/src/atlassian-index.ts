import type {
  AtlassianConfluenceSpaceStat,
  AtlassianIndexDetailedStats,
  AtlassianIndexStats,
  AtlassianIndexStore,
  AtlassianJiraProjectStat,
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

const cloneJira = (item: IndexedJiraIssueRecord): IndexedJiraIssueRecord => ({
  ...item,
  labels: [...item.labels],
  components: [...item.components],
  fixVersions: [...item.fixVersions],
  linkedKeys: [...item.linkedKeys],
  customFields: { ...item.customFields },
  ...(item.embedding ? { embedding: new Uint8Array(item.embedding) } : {}),
})

const clonePage = (item: IndexedConfluencePageRecord): IndexedConfluencePageRecord => ({
  ...item,
  labels: [...item.labels],
  headings: [...item.headings],
  ancestors: item.ancestors.map((a) => ({ ...a })),
  ...(item.embedding ? { embedding: new Uint8Array(item.embedding) } : {}),
})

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

export function memoryAtlassianIndex(): AtlassianIndexStore {
  const jira = new Map<string, IndexedJiraIssueRecord>()
  const pages = new Map<string, IndexedConfluencePageRecord>()

  return {
    async upsertJiraIssues(issues) {
      for (const issue of issues) {
        const key = issue.issueKey.toUpperCase()
        jira.set(
          key,
          cloneJira({ ...issue, issueKey: key, projectKey: issue.projectKey.toUpperCase() }),
        )
      }
    },
    async getJiraIssue(issueKey) {
      const found = jira.get(issueKey.toUpperCase())
      return found ? cloneJira(found) : undefined
    },
    async deleteJiraIssue(issueKey) {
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

      const terms = atlassianQueryTerms(input.queries)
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

      const vectorList = input.queryEmbedding
        ? candidates
            .map((issue) => {
              const vec = decodeFloat32(issue.embedding)
              const sim = vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0
              return { issue, sim }
            })
            .filter((row) => row.sim > 0.05)
            .toSorted((a, b) => b.sim - a.sim)
            .slice(0, limit * 3)
            .map((row) => ({ id: row.issue.issueKey, item: row.issue }))
        : []

      return fuseRankedResults([lexicalList, vectorList], limit).map((row) => ({
        issue: cloneJira(row.item),
        score: row.score,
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
      }
    },
    async getConfluencePage(pageId) {
      const found = pages.get(pageId)
      return found ? clonePage(found) : undefined
    },
    async deleteConfluencePage(pageId) {
      return pages.delete(pageId)
    },
    async searchConfluencePages(
      input: SearchIndexedConfluenceInput = {},
    ): Promise<ScoredIndexedConfluencePage[]> {
      const limit = Math.min(Math.max(input.limit ?? 10, 1), 100)
      const spaces = input.spaceKeys?.length
        ? new Set(input.spaceKeys.map((s) => s.toUpperCase()))
        : undefined
      const candidates = [...pages.values()].filter(
        (item) => !spaces || spaces.has(item.spaceKey.toUpperCase()),
      )
      const terms = atlassianQueryTerms(input.queries)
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

      const vectorList = input.queryEmbedding
        ? candidates
            .map((page) => {
              const vec = decodeFloat32(page.embedding)
              const sim = vec ? cosineSimilarity(input.queryEmbedding!, vec) : 0
              return { page, sim }
            })
            .filter((row) => row.sim > 0.05)
            .toSorted((a, b) => b.sim - a.sim)
            .slice(0, limit * 3)
            .map((row) => ({ id: row.page.pageId, item: row.page }))
        : []

      return fuseRankedResults([lexicalList, vectorList], limit).map((row) => ({
        page: clonePage(row.item),
        score: row.score,
      }))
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
