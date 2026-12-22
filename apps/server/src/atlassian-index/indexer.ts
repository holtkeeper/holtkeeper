import type { SlackKnowledgeIndexView } from '@holtkeeper/api'
import type { ConfluenceRichClient } from '@holtkeeper/confluence'
import type { JiraClient, JiraRichIssue } from '@holtkeeper/issues-jira'
import {
  type IndexedConfluencePageRecord,
  type IndexedJiraIssueRecord,
  type IndexedJiraStatusCategory,
  encodeFloat32,
} from '@holtkeeper/store'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import { userJiraServiceFor } from '../jira-qa/user-connection.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { embedTexts } from './embeddings.ts'

const INDEX_INTERVAL_MS = 3 * 60_000
const STATUS_KEY = 'atlassian:index:status'
const JIRA_CURSOR_KEY = 'atlassian:index:jira-cursor'
const CONF_CURSOR_KEY = 'atlassian:index:conf-cursor'
const DEFAULT_MAX_JIRA = 40
const DEFAULT_MAX_CONF = 30
const MAX_JIRA_BODY_CHARS = 24_000
const MAX_CONF_BODY_CHARS = 32_000
const MAX_EMBED_BATCH = 16

const statusSchema = z.object({
  jiraIssues: z.number(),
  jiraProjects: z.number(),
  confluencePages: z.number(),
  confluenceSpaces: z.number(),
  confluenceAuthMode: z.enum(['global', 'user-pool', 'none']),
  lastSyncedAt: z.string().optional(),
  running: z.boolean().optional(),
})

const mapStatusCategory = (category: string | undefined): IndexedJiraStatusCategory | undefined => {
  if (category === 'done') return 'done'
  if (category === 'doing') return 'in_progress'
  if (category === 'todo') return 'todo'
  return undefined
}

const formatCustomFields = (issue: JiraRichIssue): Record<string, string> => {
  const out: Record<string, string> = {}
  if (issue.customFieldDefs?.length) {
    for (const def of issue.customFieldDefs) {
      if (def.value === null || def.value === undefined) continue
      if (Array.isArray(def.value)) {
        if (def.value.length) out[def.name] = def.value.join(', ')
      } else if (typeof def.value === 'object') {
        out[def.name] = def.value.displayName
      } else {
        const text = String(def.value).trim()
        if (text) out[def.name] = text
      }
    }
    return out
  }
  for (const [k, v] of Object.entries(issue.customFields)) {
    if (v === null || v === undefined) continue
    const text = Array.isArray(v)
      ? v
          .map((item) => (typeof item === 'object' && item !== null ? '' : String(item)))
          .filter(Boolean)
          .join(', ')
      : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
        ? String(v).trim()
        : ''
    if (text) out[k] = text.slice(0, 200)
  }
  return out
}

const buildJiraRecord = (
  issue: JiraRichIssue,
  comments: readonly { authorName: string; body: string }[],
  siteUrl: string,
  indexedAt: string,
): IndexedJiraIssueRecord => {
  const customFields = formatCustomFields(issue)
  const linkedKeys = [...issue.links.map((l) => l.key), ...issue.subtasks.map((s) => s.key)]
  const metaParts = [
    issue.projectKey,
    issue.projectName ?? '',
    issue.type ?? '',
    issue.status ?? '',
    issue.priority ?? '',
    ...issue.labels,
    ...issue.components,
    ...issue.fixVersions,
    issue.parent?.key ?? '',
    issue.parent?.title ?? '',
    ...linkedKeys,
    ...Object.entries(customFields).map(([k, v]) => `${k}: ${v}`),
  ].filter(Boolean)
  const commentText = comments.map((c) => `${c.authorName}: ${c.body}`).join('\n')
  const bodyText = [issue.description ?? '', commentText]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, MAX_JIRA_BODY_CHARS)
  const cat = mapStatusCategory(issue.category)

  return {
    issueKey: issue.key.toUpperCase(),
    projectKey: issue.projectKey.toUpperCase(),
    ...(issue.projectName ? { projectName: issue.projectName } : {}),
    ...(issue.type ? { issueType: issue.type } : {}),
    ...(issue.status ? { status: issue.status } : {}),
    ...(cat ? { statusCategory: cat } : {}),
    ...(issue.priority ? { priority: issue.priority } : {}),
    summary: issue.title,
    metaText: metaParts.join(' '),
    bodyText,
    ...(issue.assignee?.id ? { assigneeId: issue.assignee.id } : {}),
    ...(issue.assignee?.email ? { assigneeEmail: issue.assignee.email } : {}),
    ...(issue.assignee?.displayName ? { assigneeName: issue.assignee.displayName } : {}),
    ...(issue.reporter?.id ? { reporterId: issue.reporter.id } : {}),
    ...(issue.reporter?.email ? { reporterEmail: issue.reporter.email } : {}),
    ...(issue.reporter?.displayName ? { reporterName: issue.reporter.displayName } : {}),
    labels: issue.labels,
    components: issue.components,
    fixVersions: issue.fixVersions,
    ...(issue.parent?.key ? { parentKey: issue.parent.key } : {}),
    ...(issue.parent?.title ? { parentTitle: issue.parent.title } : {}),
    linkedKeys: [...new Set(linkedKeys)],
    customFields,
    url: issue.url ?? `${siteUrl.replace(/\/+$/u, '')}/browse/${issue.key}`,
    ...(issue.updatedAt ? { issueUpdatedAt: issue.updatedAt } : {}),
    indexedAt,
  }
}

const formatJqlDate = (iso: string): string => {
  const ms = Date.parse(iso)
  const shifted = Number.isFinite(ms) ? new Date(ms - 2 * 60_000) : new Date()
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${y}-${m}-${d} ${hh}:${mm}`
}

export interface AtlassianIndexer {
  indexJiraIssueByKey(issueKey: string): Promise<boolean>
  removeJiraIssue(issueKey: string): Promise<void>
  sweep(opts?: { maxJira?: number; maxConfluence?: number }): Promise<SlackKnowledgeIndexView>
  status(): Promise<SlackKnowledgeIndexView>
  triggerBackground(): void
}

const indexers = new WeakMap<ServerDeps, AtlassianIndexer>()

export function atlassianIndexerFor(deps: ServerDeps): AtlassianIndexer {
  const existing = indexers.get(deps)
  if (existing) return existing
  const created = createAtlassianIndexer(deps)
  indexers.set(deps, created)
  return created
}

async function attachEmbeddings<T extends { embedding?: Uint8Array }>(
  depsObj: ServerDeps,
  records: T[],
  textOf: (r: T) => string,
): Promise<void> {
  for (let i = 0; i < records.length; i += MAX_EMBED_BATCH) {
    const slice = records.slice(i, i + MAX_EMBED_BATCH)
    // oxlint-disable-next-line no-await-in-loop -- bounded batch embedding
    const vectors = await embedTexts(depsObj, slice.map(textOf))
    if (!vectors) return
    for (let j = 0; j < slice.length; j++) {
      const vec = vectors[j]
      if (vec) slice[j]!.embedding = encodeFloat32(vec)
    }
  }
}

function createAtlassianIndexer(deps: ServerDeps): AtlassianIndexer {
  const userJira = userJiraServiceFor(deps)
  let running: Promise<SlackKnowledgeIndexView> | undefined

  const indexJiraIssue = async (
    client: JiraClient,
    siteUrl: string,
    issueKey: string,
  ): Promise<IndexedJiraIssueRecord | undefined> => {
    const issue = await client.richIssue(issueKey).catch(() => undefined)
    if (!issue) return undefined
    const comments = await client.issueComments(issue.key, { limit: 15 }).catch(() => [])
    return buildJiraRecord(issue, comments, siteUrl, deps.now().toISOString())
  }

  const syncJira = async (maxJira: number): Promise<void> => {
    const store = deps.store.atlassianIndex
    if (!store) return
    const global = await userJira.resolveGlobalJiraClient().catch(() => undefined)
    if (!global) return

    const cursorRaw = await deps.store.kv?.get(JIRA_CURSOR_KEY)
    const cursor = typeof cursorRaw === 'string' ? cursorRaw : undefined
    const jql = cursor
      ? `updated >= "${formatJqlDate(cursor)}" ORDER BY updated DESC`
      : 'ORDER BY updated DESC'

    const summaries = await global.client
      .searchIssues(jql, { limit: maxJira })
      .catch(async () =>
        cursor
          ? global.client.searchIssues('ORDER BY updated DESC', { limit: maxJira }).catch(() => [])
          : [],
      )
    if (!summaries.length) return

    const records: IndexedJiraIssueRecord[] = []
    let newestUpdated = cursor ?? ''
    for (const summary of summaries) {
      if (summary.updatedAt && summary.updatedAt > newestUpdated) {
        newestUpdated = summary.updatedAt
      }
      // oxlint-disable-next-line no-await-in-loop -- respect Jira rate limits
      const record = await indexJiraIssue(global.client, global.siteUrl, summary.key)
      if (record) records.push(record)
    }

    if (records.length) {
      await attachEmbeddings(
        deps,
        records,
        (r) => `${r.issueKey} ${r.summary}\n${r.metaText}\n${r.bodyText.slice(0, 3000)}`,
      )
      await store.upsertJiraIssues(records)
    }
    if (newestUpdated && deps.store.kv) {
      await deps.store.kv.set(JIRA_CURSOR_KEY, newestUpdated)
    }
  }

  const syncConfluenceFromClient = async (
    client: ConfluenceRichClient,
    sourceId: string,
    maxPages: number,
  ): Promise<string | undefined> => {
    const store = deps.store.atlassianIndex
    if (!store) return undefined
    const cursorRaw = await deps.store.kv?.get(`${CONF_CURSOR_KEY}:${sourceId}`)
    const cursor = typeof cursorRaw === 'string' ? cursorRaw : undefined
    const updatedDays = cursor
      ? Math.max(1, Math.ceil((deps.now().getTime() - Date.parse(cursor)) / 86_400_000) + 1)
      : undefined
    const summaries = await client
      .searchPages({
        limit: maxPages,
        ...(updatedDays && Number.isFinite(updatedDays) ? { updatedWithinDays: updatedDays } : {}),
      })
      .catch(() => [])
    if (!summaries.length) return cursor

    const records: IndexedConfluencePageRecord[] = []
    let newestUpdated = cursor ?? ''
    for (const summary of summaries) {
      if (summary.updatedAt && summary.updatedAt > newestUpdated) {
        newestUpdated = summary.updatedAt
      }
      // oxlint-disable-next-line no-await-in-loop -- skip unchanged page versions
      const existing = await store.getConfluencePage(summary.id)
      if (existing && existing.versionNumber >= summary.version) continue

      // oxlint-disable-next-line no-await-in-loop -- fetch changed page body sequentially
      const page = await client.getPage(summary.id).catch(() => undefined)
      if (!page) continue
      const metaText = [
        page.spaceKey ?? '',
        page.spaceName ?? '',
        ...page.labels,
        ...page.ancestors.map((a) => a.title),
        ...page.headings.map((h) => h.title),
      ]
        .filter(Boolean)
        .join(' ')
      records.push({
        pageId: page.id,
        spaceKey: (page.spaceKey ?? 'UNKNOWN').toUpperCase(),
        ...(page.spaceName ? { spaceName: page.spaceName } : {}),
        title: page.title,
        metaText,
        bodyText: page.bodyMarkdown.slice(0, MAX_CONF_BODY_CHARS),
        versionNumber: page.version,
        isRestricted: page.isRestricted === true || Boolean(page.spaceKey?.startsWith('~')),
        indexedBy: sourceId,
        labels: page.labels,
        headings: page.headings.map((h) => h.title),
        ancestors: page.ancestors.map((a) => ({ id: a.id, title: a.title })),
        ...(page.author?.displayName ? { authorName: page.author.displayName } : {}),
        ...(page.author?.email ? { authorEmail: page.author.email } : {}),
        url: page.url,
        ...(page.updatedAt ? { pageUpdatedAt: page.updatedAt } : {}),
        indexedAt: deps.now().toISOString(),
      })
    }

    if (records.length) {
      await attachEmbeddings(
        deps,
        records,
        (r) => `${r.title}\n${r.metaText}\n${r.bodyText.slice(0, 3000)}`,
      )
      await store.upsertConfluencePages(records)
    }
    if (newestUpdated && deps.store.kv) {
      await deps.store.kv.set(`${CONF_CURSOR_KEY}:${sourceId}`, newestUpdated)
    }
    return newestUpdated || cursor
  }

  const runSweep = async (opts?: {
    maxJira?: number
    maxConfluence?: number
  }): Promise<SlackKnowledgeIndexView> => {
    const store = deps.store.atlassianIndex
    const maxJira = opts?.maxJira ?? DEFAULT_MAX_JIRA
    const maxConf = opts?.maxConfluence ?? DEFAULT_MAX_CONF

    await syncJira(maxJira).catch((err: unknown) =>
      console.error('atlassian-index: jira sync failed', err),
    )

    const pool = await userJira
      .resolveConfluenceIndexingPool()
      .catch(() => ({ mode: 'none' as const, clients: [] }))
    if (pool.clients.length > 0) {
      const perClient =
        pool.mode === 'global' ? maxConf : Math.max(10, Math.ceil(maxConf / pool.clients.length))
      for (const entry of pool.clients) {
        // oxlint-disable-next-line no-await-in-loop -- serialize Confluence sync across token pool
        await syncConfluenceFromClient(entry.client, entry.sourceId, perClient).catch(
          () => undefined,
        )
      }
    }

    const stats = store
      ? await store.stats()
      : { jiraIssues: 0, jiraProjects: 0, confluencePages: 0, confluenceSpaces: 0 }
    const view: SlackKnowledgeIndexView = {
      jiraIssues: stats.jiraIssues,
      jiraProjects: stats.jiraProjects,
      confluencePages: stats.confluencePages,
      confluenceSpaces: stats.confluenceSpaces,
      confluenceAuthMode: pool.mode,
      lastSyncedAt: deps.now().toISOString(),
      running: false,
    }
    if (deps.store.kv) await deps.store.kv.set(STATUS_KEY, view)
    return view
  }

  return {
    async indexJiraIssueByKey(issueKey) {
      const store = deps.store.atlassianIndex
      if (!store) return false
      const global = await userJira.resolveGlobalJiraClient().catch(() => undefined)
      if (!global) return false
      const record = await indexJiraIssue(global.client, global.siteUrl, issueKey)
      if (!record) return false
      await attachEmbeddings(
        deps,
        [record],
        (r) => `${r.issueKey} ${r.summary}\n${r.metaText}\n${r.bodyText.slice(0, 3000)}`,
      )
      await store.upsertJiraIssues([record])
      return true
    },

    async removeJiraIssue(issueKey) {
      await deps.store.atlassianIndex?.deleteJiraIssue(issueKey)
    },

    sweep(opts) {
      if (running) return running
      running = runSweep(opts).finally(() => {
        running = undefined
      })
      return running
    },

    async status() {
      const store = deps.store.atlassianIndex
      const stats = store
        ? await store.stats()
        : { jiraIssues: 0, jiraProjects: 0, confluencePages: 0, confluenceSpaces: 0 }
      const raw = await deps.store.kv?.get(STATUS_KEY)
      const parsed = statusSchema.safeParse(raw)
      const poolMode = parsed.success ? parsed.data.confluenceAuthMode : 'none'
      const lastSyncedAt =
        parsed.success && parsed.data.lastSyncedAt
          ? parsed.data.lastSyncedAt
          : (stats.lastJiraIndexedAt ?? stats.lastConfluenceIndexedAt)
      return {
        jiraIssues: stats.jiraIssues,
        jiraProjects: stats.jiraProjects,
        confluencePages: stats.confluencePages,
        confluenceSpaces: stats.confluenceSpaces,
        confluenceAuthMode: poolMode,
        ...(lastSyncedAt ? { lastSyncedAt } : {}),
        running: Boolean(running),
      }
    },

    triggerBackground() {
      const work = this.sweep()
        .then(() => undefined)
        .catch(() => undefined)
      deps.onBackground?.(work)
    },
  }
}

export function atlassianIndexDuty(deps: ServerDeps, log?: (line: string) => void): LeaderDuty {
  return periodicDuty(
    'atlassian index',
    async () => {
      await atlassianIndexerFor(deps).sweep()
    },
    {
      intervalMs: INDEX_INTERVAL_MS,
      ...(log ? { log } : {}),
    },
  )
}
