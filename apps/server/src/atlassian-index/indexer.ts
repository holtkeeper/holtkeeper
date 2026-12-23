import { type Principal, can } from '@holtkeeper/access'
import type {
  AtlassianKnowledgeStatusView,
  AtlassianRateLimitView,
  LimitUsagePolicy,
  SlackKnowledgeIndexView,
} from '@holtkeeper/api'
import { CONFLUENCE_CREDENTIAL_KIND, type ConfluenceRichPage } from '@holtkeeper/confluence'
import { JIRA_CREDENTIAL_KIND, type JiraClient, type JiraRichIssue } from '@holtkeeper/issues-jira'
import { type KeySnapshot, type LimitPolicy, resolveLimitPolicy } from '@holtkeeper/limits'
import {
  type AtlassianIndexDetailedStats,
  type IndexedAtlassianChunk,
  type IndexedConfluencePageRecord,
  type IndexedJiraIssueRecord,
  type IndexedJiraStatusCategory,
  encodeFloat32,
} from '@holtkeeper/store'
import { z } from 'zod'

import { globalLimits } from '../atlassian-limits.ts'
import type { ServerDeps } from '../context.ts'
import { userJiraServiceFor } from '../jira-qa/user-connection.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { type ChunkSource, chunkDocument, chunkEmbeddingText } from './chunks.ts'
import { embedTexts, hasEmbeddingProvider } from './embeddings.ts'
import { type ImageSource, confluenceImageText, pendingImageRefs } from './image-text.ts'

const INDEX_INTERVAL_MS = 90_000
const FAST_BACKFILL_INTERVAL_MS = 10_000
const JIRA_CURSOR_VERSION = 2
const CONF_CURSOR_VERSION = 3
const COUNT_TTL_MS = 15 * 60_000
const STATUS_KEY = 'atlassian:index:status'
const JIRA_CURSOR_KEY = 'atlassian:index:jira-cursor'
const JIRA_STATE_KEY = 'atlassian:index:jira-state'
const CONF_CURSOR_KEY = 'atlassian:index:conf-cursor'
const CONF_STATE_KEY = 'atlassian:index:conf-state'
const CONF_SOURCES_KEY = 'atlassian:index:conf-sources'
const DEFAULT_MAX_JIRA = 500
const JIRA_BULK_PAGE = 100
const DEFAULT_MAX_CONF = 250
const CONF_BULK_PAGE = 50
const MAX_JIRA_BODY_CHARS = 24_000
const MAX_CONF_BODY_CHARS = 48_000
const MAX_EMBED_BATCH = 64
const EMBED_CONCURRENCY = 2
const MAX_JIRA_CHUNKS = 16
const MAX_CONF_CHUNKS = 28
const CHUNK_BACKFILL_JIRA = 300
const CHUNK_BACKFILL_CONF = 80
const IMAGE_CURSOR_KEY = 'atlassian:index:image-cursor:v2'
const IMAGE_PAGES_PER_SWEEP = 40
const IMAGES_PER_SWEEP = 12
const IMAGE_MARKER = '](attachment:'
const PRIORITY_IMAGE_SPACES = [
  'PD',
  'IN',
  'EN',
  'TSD',
  'SRE',
  'DATA',
  'INTEGR',
  'QA',
  'BLACK',
  'RD',
  'TM',
  'VD',
  'VID',
  'JDW',
  'WIKI',
  'AT',
  'PT',
  'AI',
  'ANALYTICS',
  'RECOGNITIO',
  'SGD',
  'VSD',
  'SICP',
] as const
const GLOBAL = { kind: 'global' } as const

const statusSchema = z.object({
  jiraIssues: z.number(),
  jiraProjects: z.number(),
  confluencePages: z.number(),
  confluenceSpaces: z.number(),
  confluenceAuthMode: z.enum(['global', 'user-pool', 'none']),
  jiraTotalEstimated: z.number().optional(),
  jiraBackfillComplete: z.boolean().optional(),
  confluenceTotalEstimated: z.number().optional(),
  confluenceBackfillComplete: z.boolean().optional(),
  throttledUntil: z.string().optional(),
  lastError: z.string().optional(),
  lastSyncedAt: z.string().optional(),
  running: z.boolean().optional(),
})

const jiraStateSchema = z.object({
  cursorVersion: z.number().int().optional(),
  highWaterUpdated: z.string().optional(),
  backfillComplete: z.boolean().default(false),
  backfillNextPageToken: z.string().optional(),
  backfillStartAt: z.number().int().nonnegative().optional(),
  backfillBeforeUpdated: z.string().optional(),
  totalEstimated: z.number().int().nonnegative().optional(),
  totalCountedAt: z.string().optional(),
  lastError: z.string().optional(),
})

const confStateSchema = z.object({
  cursorVersion: z.number().int().optional(),
  highWaterUpdated: z.string().optional(),
  backfillComplete: z.boolean().default(false),
  backfillStart: z.number().int().nonnegative().optional(),
  backfillCursor: z.string().optional(),
  totalEstimated: z.number().int().nonnegative().optional(),
  lastError: z.string().optional(),
})

const stringListSchema = z.array(z.string())

type JiraSyncState = z.infer<typeof jiraStateSchema>
type ConfSyncState = z.infer<typeof confStateSchema>

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const sanitizeText = (value: string): string => value.replaceAll('\u0000', '').toWellFormed()

const normalizeIsoTimestamp = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : raw
}

const isTimestampAtLeast = (
  existing: string | undefined,
  incoming: string | undefined,
): boolean => {
  if (!existing || !incoming) return false
  if (existing === incoming) return true
  const a = Date.parse(existing)
  const b = Date.parse(incoming)
  return Number.isFinite(a) && Number.isFinite(b) && a >= b
}

const newerTimestamp = (a: string | undefined, b: string | undefined): string | undefined => {
  if (!a) return normalizeIsoTimestamp(b)
  if (!b) return normalizeIsoTimestamp(a)
  const msA = Date.parse(a)
  const msB = Date.parse(b)
  if (Number.isFinite(msA) && Number.isFinite(msB)) {
    return new Date(Math.max(msA, msB)).toISOString()
  }
  return b > a ? b : a
}

const olderTimestamp = (a: string | undefined, b: string | undefined): string | undefined => {
  if (!a) return normalizeIsoTimestamp(b)
  if (!b) return normalizeIsoTimestamp(a)
  const msA = Date.parse(a)
  const msB = Date.parse(b)
  if (Number.isFinite(msA) && Number.isFinite(msB)) {
    return new Date(Math.min(msA, msB)).toISOString()
  }
  return b < a ? b : a
}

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
  const customFields = Object.fromEntries(
    Object.entries(formatCustomFields(issue)).map(([k, v]) => [sanitizeText(k), sanitizeText(v)]),
  )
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
  const bodyText = sanitizeText(
    [issue.description ?? '', commentText]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, MAX_JIRA_BODY_CHARS),
  )
  const cat = mapStatusCategory(issue.category)

  return {
    issueKey: issue.key.toUpperCase(),
    projectKey: issue.projectKey.toUpperCase(),
    ...(issue.projectName ? { projectName: sanitizeText(issue.projectName) } : {}),
    ...(issue.type ? { issueType: sanitizeText(issue.type) } : {}),
    ...(issue.status ? { status: sanitizeText(issue.status) } : {}),
    ...(cat ? { statusCategory: cat } : {}),
    ...(issue.priority ? { priority: sanitizeText(issue.priority) } : {}),
    summary: sanitizeText(issue.title),
    metaText: sanitizeText(metaParts.join(' ')),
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
    ...(issue.updatedAt ? { issueUpdatedAt: normalizeIsoTimestamp(issue.updatedAt) } : {}),
    indexedAt,
  }
}

const toConfluenceRecord = (
  page: Pick<
    ConfluenceRichPage,
    | 'id'
    | 'spaceKey'
    | 'spaceName'
    | 'title'
    | 'bodyMarkdown'
    | 'version'
    | 'isRestricted'
    | 'labels'
    | 'headings'
    | 'ancestors'
    | 'author'
    | 'url'
    | 'updatedAt'
  >,
  sourceId: string,
  indexedAt: string,
): IndexedConfluencePageRecord => {
  const metaText = [
    page.spaceKey ?? '',
    page.spaceName ?? '',
    ...page.labels,
    ...page.ancestors.map((a) => a.title),
    ...page.headings.map((h) => h.title),
  ]
    .filter(Boolean)
    .join(' ')
  return {
    pageId: page.id,
    spaceKey: (page.spaceKey ?? 'UNKNOWN').toUpperCase(),
    ...(page.spaceName ? { spaceName: sanitizeText(page.spaceName) } : {}),
    title: sanitizeText(page.title),
    metaText: sanitizeText(metaText),
    bodyText: sanitizeText(page.bodyMarkdown.slice(0, MAX_CONF_BODY_CHARS)),
    versionNumber: page.version,
    isRestricted: page.isRestricted === true || Boolean(page.spaceKey?.startsWith('~')),
    indexedBy: sourceId,
    labels: page.labels.map(sanitizeText),
    headings: page.headings.map((h) => sanitizeText(h.title)),
    ancestors: page.ancestors.map((a) => ({ id: a.id, title: sanitizeText(a.title) })),
    ...(page.author?.displayName ? { authorName: sanitizeText(page.author.displayName) } : {}),
    ...(page.author?.email ? { authorEmail: sanitizeText(page.author.email) } : {}),
    url: page.url,
    ...(page.updatedAt ? { pageUpdatedAt: normalizeIsoTimestamp(page.updatedAt) } : {}),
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

const toPolicyView = (policy: LimitPolicy): LimitUsagePolicy => ({
  ...(policy.maxConcurrent !== undefined ? { maxConcurrent: policy.maxConcurrent } : {}),
  ...(policy.requestsPerMinute !== undefined
    ? { requestsPerMinute: policy.requestsPerMinute }
    : {}),
  ...(policy.burst !== undefined ? { burst: policy.burst } : {}),
  ...(policy.tokensPerMinute !== undefined ? { tokensPerMinute: policy.tokensPerMinute } : {}),
  ...(policy.tokensPerDay !== undefined ? { tokensPerDay: policy.tokensPerDay } : {}),
  ...(policy.costPerDayUsd !== undefined ? { costPerDayUsd: policy.costPerDayUsd } : {}),
})

export interface AtlassianIndexer {
  indexJiraIssueByKey(issueKey: string): Promise<boolean>
  indexConfluencePageMarkdown(pageId: string, enrichedMarkdown: string): Promise<boolean>
  removeJiraIssue(issueKey: string): Promise<void>
  sweep(opts?: {
    maxJira?: number
    maxConfluence?: number
    background?: boolean
  }): Promise<SlackKnowledgeIndexView>
  status(): Promise<SlackKnowledgeIndexView>
  detailedStatus(principal?: Principal): Promise<AtlassianKnowledgeStatusView>
  resetCursors(): Promise<void>
  triggerBackground(): void
  hasChunkBacklog(): boolean
}

const indexers = new WeakMap<ServerDeps, AtlassianIndexer>()

export function atlassianIndexerFor(deps: ServerDeps): AtlassianIndexer {
  const existing = indexers.get(deps)
  if (existing) return existing
  const created = createAtlassianIndexer(deps)
  indexers.set(deps, created)
  return created
}

async function embedAll(
  depsObj: ServerDeps,
  texts: readonly string[],
): Promise<(Float32Array | undefined)[] | undefined> {
  if (!texts.length) return []
  const out: (Float32Array | undefined)[] = Array.from({ length: texts.length })
  const starts: number[] = []
  for (let i = 0; i < texts.length; i += MAX_EMBED_BATCH) starts.push(i)
  let failed = false
  let next = 0
  const worker = async () => {
    while (!failed && next < starts.length) {
      const start = starts[next++]!
      // oxlint-disable-next-line no-await-in-loop -- bounded concurrent embedding batches
      const vectors = await embedTexts(depsObj, texts.slice(start, start + MAX_EMBED_BATCH)).catch(
        () => undefined,
      )
      if (!vectors) {
        failed = true
        return
      }
      vectors.forEach((vec, j) => {
        out[start + j] = vec
      })
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(EMBED_CONCURRENCY, starts.length) }, () => worker()),
  )
  return failed ? undefined : out
}

const jiraChunkSource = (r: IndexedJiraIssueRecord): ChunkSource => ({
  title: `${r.issueKey} ${r.summary}`,
  preface: r.metaText.slice(0, 1500),
  body: r.bodyText,
  markdownHeadings: true,
  maxChunks: MAX_JIRA_CHUNKS,
})

const confChunkSource = (r: IndexedConfluencePageRecord): ChunkSource => ({
  title: r.title,
  preface: [r.spaceKey, r.spaceName ?? '', ...r.ancestors.map((a) => a.title)]
    .filter(Boolean)
    .join(' / '),
  body: r.bodyText,
  markdownHeadings: true,
  maxChunks: MAX_CONF_CHUNKS,
})

function reusableEmbeddingsFor<T extends { embedding?: Uint8Array }>(
  priorRecord: T,
  priorChunks: readonly IndexedAtlassianChunk[],
  sourceOf: (r: T) => ChunkSource,
): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>()
  const priorSource = sourceOf(priorRecord)
  if (priorChunks.length > 0) {
    priorChunks.forEach((chunk, index) => {
      if (chunk.embedding?.byteLength) {
        map.set(chunkEmbeddingText(priorSource, chunk, index), chunk.embedding)
      }
    })
  } else if (priorRecord.embedding?.byteLength) {
    const derived = chunkDocument(priorSource)
    if (derived.length === 1) {
      map.set(chunkEmbeddingText(priorSource, derived[0]!, 0), priorRecord.embedding)
    }
  }
  return map
}

async function attachChunks<T extends { embedding?: Uint8Array; chunks?: IndexedAtlassianChunk[] }>(
  depsObj: ServerDeps,
  records: readonly T[],
  sourceOf: (r: T) => ChunkSource,
  options?: {
    reuseDocEmbedding?: boolean
    reusableByRecord?: ReadonlyMap<T, ReadonlyMap<string, Uint8Array>>
  },
): Promise<boolean> {
  if (!records.length) return true
  const plans = records.map((record) => {
    const source = sourceOf(record)
    const chunks = chunkDocument(source)
    if (options?.reuseDocEmbedding && chunks.length === 1 && record.embedding?.byteLength) {
      chunks[0]!.embedding = record.embedding
    }
    const reusable = options?.reusableByRecord?.get(record)
    if (reusable?.size) {
      chunks.forEach((chunk, index) => {
        if (chunk.embedding) return
        const hit = reusable.get(chunkEmbeddingText(source, chunk, index))
        if (hit?.byteLength) chunk.embedding = hit
      })
    }
    return { record, source, chunks }
  })
  const pending = plans.flatMap((plan) =>
    plan.chunks.flatMap((chunk, index) =>
      chunk.embedding ? [] : [{ chunk, text: chunkEmbeddingText(plan.source, chunk, index) }],
    ),
  )
  const vectors = pending.length
    ? await embedAll(
        depsObj,
        pending.map((p) => p.text),
      )
    : []
  if (vectors) {
    pending.forEach((p, i) => {
      const vec = vectors[i]
      if (vec) p.chunk.embedding = encodeFloat32(vec)
    })
  }
  for (const plan of plans) {
    plan.record.chunks = plan.chunks
    if (plan.chunks[0]?.embedding) plan.record.embedding = plan.chunks[0].embedding
  }
  return Boolean(vectors) || !pending.length
}

function createAtlassianIndexer(deps: ServerDeps): AtlassianIndexer {
  const userJira = userJiraServiceFor(deps)
  let running: Promise<SlackKnowledgeIndexView> | undefined
  let chunkBacklog = true
  let imageBacklog = true
  let lastJiraIncrementalAtMs = 0
  let lastConfIncrementalAtMs = 0
  const imageText = confluenceImageText(deps, { automatic: true })

  const describeImages = async (pool: {
    mode: 'global' | 'user-pool' | 'none'
    clients: { sourceId: string; client: ImageSource }[]
  }): Promise<void> => {
    const store = deps.store.atlassianIndex
    if (
      !store ||
      (!deps.agentFor && !deps.automaticAgentFor && !deps.askAgentFor) ||
      !pool.clients.length
    ) {
      imageBacklog = false
      return
    }
    const rawCursor = await deps.store.kv?.get(IMAGE_CURSOR_KEY).catch(() => undefined)
    const cursorStr = typeof rawCursor === 'string' ? rawCursor : ''
    const colonIdx = cursorStr.indexOf(':')
    let tier =
      colonIdx > 0 && ['0', '1', '2'].includes(cursorStr.slice(0, colonIdx))
        ? Number(cursorStr.slice(0, colonIdx))
        : 0
    let cursor = colonIdx > 0 ? cursorStr.slice(colonIdx + 1) || undefined : undefined

    const scanTier = (t: number, after: string | undefined) =>
      store.scanConfluencePages({
        contains: IMAGE_MARKER,
        ...(after ? { afterPageId: after } : {}),
        ...(t === 0
          ? { spaceKeys: PRIORITY_IMAGE_SPACES }
          : t === 1
            ? { excludePersonalSpaces: true }
            : {}),
        limit: IMAGE_PAGES_PER_SWEEP,
      })

    let budget = IMAGES_PER_SWEEP
    const prioritySet = new Set<string>(PRIORITY_IMAGE_SPACES)
    const maxBatches = 10

    for (let batchIdx = 0; batchIdx < maxBatches; batchIdx++) {
      // oxlint-disable-next-line no-await-in-loop -- bounded page scan batches within one sweep
      let pages = await scanTier(tier, cursor)
      while (!pages.length && tier < 2) {
        tier += 1
        cursor = undefined
        // oxlint-disable-next-line no-await-in-loop -- at most 2 tier transitions (0 -> 1 -> 2)
        pages = await scanTier(tier, undefined)
      }
      if (!pages.length) {
        // oxlint-disable-next-line no-await-in-loop -- clear cursor on completion
        await deps.store.kv?.delete(IMAGE_CURSOR_KEY).catch(() => {})
        imageBacklog = false
        return
      }

      imageBacklog = true
      let stoppedOnBudget = false
      for (const page of pages) {
        if (tier === 1 && prioritySet.has(page.spaceKey.toUpperCase())) {
          cursor = page.pageId
          continue
        }
        if (tier === 2 && !page.spaceKey.startsWith('~')) {
          cursor = page.pageId
          continue
        }
        const pending = pendingImageRefs(page.bodyText)
        const source =
          pool.clients.find((c) => c.sourceId === page.indexedBy)?.client ?? pool.clients[0]?.client
        if (pending.length && source) {
          if (budget <= 0) {
            stoppedOnBudget = true
            break
          }
          // oxlint-disable-next-line no-await-in-loop -- vision calls stay within the per-sweep budget
          const res = await imageText.enrich({
            pageId: page.pageId,
            title: page.title,
            markdown: page.bodyText,
            source,
            budget,
            timeoutMs: 30_000,
          })
          budget -= Math.max(1, res.attempted)
          if (res.texts.size && res.markdown !== page.bodyText) {
            // oxlint-disable-next-line no-await-in-loop -- load prior chunk vectors for updated page
            const priorChunks = (await store.getChunks?.('confluence', page.pageId)) ?? []
            const record: IndexedConfluencePageRecord = {
              ...page,
              bodyText: sanitizeText(res.markdown.slice(0, MAX_CONF_BODY_CHARS)),
            }
            const reusableByRecord = new Map([
              [record, reusableEmbeddingsFor(page, priorChunks, confChunkSource)],
            ])
            // oxlint-disable-next-line no-await-in-loop -- re-chunk the updated page
            await attachChunks(deps, [record], confChunkSource, { reusableByRecord })
            // oxlint-disable-next-line no-await-in-loop -- persist before moving the cursor
            await store.upsertConfluencePages([record])
          }
          if (res.pending > 0 && budget <= 0 && res.attempted > 0) {
            stoppedOnBudget = true
            break
          }
        }
        cursor = page.pageId
      }

      if (stoppedOnBudget || budget <= 0) break
    }

    if (cursor) {
      await deps.store.kv?.set(IMAGE_CURSOR_KEY, `${tier}:${cursor}`).catch(() => {})
    }
  }

  const backfillChunks = async (): Promise<void> => {
    const store = deps.store.atlassianIndex
    if (!store) {
      chunkBacklog = false
      return
    }
    const embeddable = await hasEmbeddingProvider(deps)
    let processed = 0
    for (const kind of ['jira', 'confluence'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one kind at a time keeps embedding load bounded
      const ids = await store.listDocsWithoutChunks(
        kind,
        kind === 'jira' ? CHUNK_BACKFILL_JIRA : CHUNK_BACKFILL_CONF,
      )
      if (!ids.length) continue
      if (kind === 'jira') {
        // oxlint-disable-next-line no-await-in-loop -- see above
        const docs = (await Promise.all(ids.map((id) => store.getJiraIssue(id)))).filter(
          (d): d is IndexedJiraIssueRecord => d !== undefined,
        )
        // oxlint-disable-next-line no-await-in-loop -- see above
        const ok = await attachChunks(deps, docs, jiraChunkSource, { reuseDocEmbedding: true })
        if (embeddable && !ok) return
        for (const doc of docs) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction per document
          await store.putChunks('jira', doc.issueKey, doc.chunks ?? [])
        }
        processed += docs.length
      } else {
        // oxlint-disable-next-line no-await-in-loop -- see above
        const docs = (await Promise.all(ids.map((id) => store.getConfluencePage(id)))).filter(
          (d): d is IndexedConfluencePageRecord => d !== undefined,
        )
        // oxlint-disable-next-line no-await-in-loop -- see above
        const ok = await attachChunks(deps, docs, confChunkSource, { reuseDocEmbedding: true })
        if (embeddable && !ok) return
        for (const doc of docs) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction per document
          await store.putChunks('confluence', doc.pageId, doc.chunks ?? [])
        }
        processed += docs.length
      }
    }
    chunkBacklog = processed > 0
  }

  const checkBackgroundHeadroom = async (
    limiterKey: string | undefined,
  ): Promise<{ pause: boolean; coolDownUntil?: string }> => {
    if (!deps.limiter || !limiterKey) return { pause: false }
    const snapshot: Record<string, KeySnapshot> = await deps.limiter
      .snapshot()
      .catch((): Record<string, KeySnapshot> => ({}))
    const snap = snapshot[limiterKey]
    if (!snap) return { pause: false }
    if (snap.coolDownUntil && Date.parse(snap.coolDownUntil) > deps.now().getTime()) {
      return { pause: true, coolDownUntil: snap.coolDownUntil }
    }
    if ((snap.queued ?? 0) > 0) return { pause: true }
    return { pause: false }
  }

  const readJiraState = async (): Promise<JiraSyncState> => {
    const raw = await deps.store.kv?.get(JIRA_STATE_KEY)
    const parsed = jiraStateSchema.safeParse(raw)
    if (parsed.success) {
      const state = parsed.data
      if (state.lastError?.includes('0x00')) {
        delete state.lastError
      }
      if (state.cursorVersion !== JIRA_CURSOR_VERSION && !state.backfillComplete) {
        delete state.backfillNextPageToken
        delete state.backfillStartAt
        delete state.backfillBeforeUpdated
        state.cursorVersion = JIRA_CURSOR_VERSION
      }
      return state
    }
    const legacy = await deps.store.kv?.get(JIRA_CURSOR_KEY)
    if (typeof legacy === 'string' && legacy) {
      return {
        cursorVersion: JIRA_CURSOR_VERSION,
        highWaterUpdated: legacy,
        backfillComplete: false,
      }
    }
    return { cursorVersion: JIRA_CURSOR_VERSION, backfillComplete: false }
  }

  const writeJiraState = async (state: JiraSyncState): Promise<void> => {
    if (!deps.store.kv) return
    const next: JiraSyncState = { ...state, cursorVersion: JIRA_CURSOR_VERSION }
    await deps.store.kv.set(JIRA_STATE_KEY, next)
    if (next.highWaterUpdated) {
      await deps.store.kv.set(JIRA_CURSOR_KEY, next.highWaterUpdated)
    }
  }

  const readConfSources = async (): Promise<string[]> => {
    const raw = await deps.store.kv?.get(CONF_SOURCES_KEY)
    const parsed = stringListSchema.safeParse(raw)
    return parsed.success ? parsed.data : []
  }

  const trackConfSource = async (sourceId: string): Promise<void> => {
    if (!deps.store.kv) return
    const existing = new Set(await readConfSources())
    if (existing.has(sourceId)) return
    existing.add(sourceId)
    await deps.store.kv.set(CONF_SOURCES_KEY, [...existing])
  }

  const readConfState = async (sourceId: string): Promise<ConfSyncState> => {
    const raw = await deps.store.kv?.get(`${CONF_STATE_KEY}:${sourceId}`)
    const parsed = confStateSchema.safeParse(raw)
    if (parsed.success) {
      const state = parsed.data
      if (state.cursorVersion !== CONF_CURSOR_VERSION && !state.backfillComplete) {
        delete state.backfillStart
        delete state.backfillCursor
        state.cursorVersion = CONF_CURSOR_VERSION
      }
      return state
    }
    const legacy = await deps.store.kv?.get(`${CONF_CURSOR_KEY}:${sourceId}`)
    if (typeof legacy === 'string' && legacy) {
      return {
        cursorVersion: CONF_CURSOR_VERSION,
        highWaterUpdated: legacy,
        backfillComplete: false,
      }
    }
    return { cursorVersion: CONF_CURSOR_VERSION, backfillComplete: false }
  }

  const writeConfState = async (sourceId: string, state: ConfSyncState): Promise<void> => {
    if (!deps.store.kv) return
    await trackConfSource(sourceId)
    const next: ConfSyncState = { ...state, cursorVersion: CONF_CURSOR_VERSION }
    await deps.store.kv.set(`${CONF_STATE_KEY}:${sourceId}`, next)
    if (next.highWaterUpdated) {
      await deps.store.kv.set(`${CONF_CURSOR_KEY}:${sourceId}`, next.highWaterUpdated)
    }
  }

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

  const storeJiraBulkItems = async (
    items: readonly {
      issue: JiraRichIssue
      comments: readonly { authorName: string; body: string }[]
    }[],
    siteUrl: string,
    seen: Set<string>,
  ): Promise<{ newestUpdated?: string; oldestUpdated?: string }> => {
    const store = deps.store.atlassianIndex
    if (!store || !items.length) return {}
    const indexedAt = deps.now().toISOString()
    const records: IndexedJiraIssueRecord[] = []
    const reusableByRecord = new Map<IndexedJiraIssueRecord, Map<string, Uint8Array>>()
    let newestUpdated: string | undefined
    let oldestUpdated: string | undefined

    for (const item of items) {
      const upper = item.issue.key.toUpperCase()
      if (item.issue.updatedAt) {
        newestUpdated = newerTimestamp(newestUpdated, item.issue.updatedAt)
        oldestUpdated = olderTimestamp(oldestUpdated, item.issue.updatedAt)
      }
      if (seen.has(upper)) continue
      seen.add(upper)
      // oxlint-disable-next-line no-await-in-loop -- skip unchanged issues
      const existing = await store.getJiraIssue(upper)
      if (existing && isTimestampAtLeast(existing.issueUpdatedAt, item.issue.updatedAt)) {
        continue
      }
      const nextRecord = buildJiraRecord(item.issue, item.comments, siteUrl, indexedAt)
      if (existing) {
        // oxlint-disable-next-line no-await-in-loop -- reuse unchanged chunk vectors on updated issue
        const priorChunks = (await store.getChunks?.('jira', upper)) ?? []
        const reusable = reusableEmbeddingsFor(existing, priorChunks, jiraChunkSource)
        if (reusable.size) reusableByRecord.set(nextRecord, reusable)
      }
      records.push(nextRecord)
    }

    if (records.length) {
      await attachChunks(deps, records, jiraChunkSource, { reusableByRecord })
      await store.upsertJiraIssues(records)
    }

    return {
      ...(newestUpdated ? { newestUpdated } : {}),
      ...(oldestUpdated ? { oldestUpdated } : {}),
    }
  }

  const syncJira = async (
    maxJira: number,
  ): Promise<{ state: JiraSyncState; throttledUntil?: string }> => {
    const store = deps.store.atlassianIndex
    if (!store) return { state: { cursorVersion: JIRA_CURSOR_VERSION, backfillComplete: false } }
    const global = await userJira.resolveGlobalJiraClient().catch(() => undefined)
    if (!global) return { state: await readJiraState() }

    const state = await readJiraState()
    const initialHeadroom = await checkBackgroundHeadroom(global.credentialId)
    if (initialHeadroom.pause) {
      return {
        state,
        ...(initialHeadroom.coolDownUntil ? { throttledUntil: initialHeadroom.coolDownUntil } : {}),
      }
    }

    const projects = await global.client.listAccessibleProjects().catch(() => [])
    const projectClause =
      projects.length > 0
        ? `project in (${projects.map((p) => `"${p.key.toUpperCase()}"`).join(', ')})`
        : undefined

    const nowMs = deps.now().getTime()
    const countedMs = state.totalCountedAt ? Date.parse(state.totalCountedAt) : 0
    if (
      state.totalEstimated === undefined ||
      !Number.isFinite(countedMs) ||
      nowMs - countedMs >= COUNT_TTL_MS
    ) {
      const counted = await global.client.countIssues(projectClause).catch(() => undefined)
      if (counted !== undefined) {
        state.totalEstimated = counted
        state.totalCountedAt = deps.now().toISOString()
      }
    }

    const seen = new Set<string>()
    let remaining = maxJira
    let throttledUntil: string | undefined
    delete state.lastError

    try {
      if (state.highWaterUpdated && remaining > 0) {
        const incLimit = Math.min(remaining, JIRA_BULK_PAGE)
        const incWhere = [projectClause, `updated >= "${formatJqlDate(state.highWaterUpdated)}"`]
          .filter(Boolean)
          .join(' AND ')
        const incJql = `${incWhere} ORDER BY updated DESC`
        const incPage = await global.client.searchIssuesForIndex(incJql, { limit: incLimit })
        remaining -= incPage.items.length
        const incResult = await storeJiraBulkItems(incPage.items, global.siteUrl, seen)
        if (incResult.newestUpdated) {
          state.highWaterUpdated = newerTimestamp(state.highWaterUpdated, incResult.newestUpdated)
        }
      }

      while (!state.backfillComplete && remaining > 0 && !throttledUntil) {
        // oxlint-disable-next-line no-await-in-loop -- check limiter between bulk pages
        const headroom = await checkBackgroundHeadroom(global.credentialId)
        if (headroom.pause) {
          throttledUntil = headroom.coolDownUntil
          break
        }
        const pageLimit = Math.min(remaining, JIRA_BULK_PAGE)
        const fetchPage = async (useFallbackBefore: boolean) => {
          const jql =
            useFallbackBefore && state.backfillBeforeUpdated
              ? `${[projectClause, `updated <= "${formatJqlDate(state.backfillBeforeUpdated)}"`].filter(Boolean).join(' AND ')} ORDER BY updated DESC`
              : projectClause
                ? `${projectClause} ORDER BY updated DESC`
                : 'ORDER BY updated DESC'
          return global.client.searchIssuesForIndex(jql, {
            limit: pageLimit,
            ...(!useFallbackBefore && state.backfillNextPageToken
              ? { nextPageToken: state.backfillNextPageToken }
              : {}),
            ...(!useFallbackBefore && state.backfillStartAt !== undefined
              ? { startAt: state.backfillStartAt }
              : {}),
          })
        }

        // oxlint-disable-next-line no-await-in-loop -- sequential pagination via nextPageToken
        const page = await fetchPage(
          Boolean(
            !state.backfillNextPageToken &&
            state.backfillStartAt === undefined &&
            state.backfillBeforeUpdated,
          ),
        ).catch(async (err: unknown) => {
          if (state.backfillNextPageToken) {
            delete state.backfillNextPageToken
            return fetchPage(Boolean(state.backfillBeforeUpdated))
          }
          throw err
        })

        if (page.total !== undefined && state.totalEstimated === undefined) {
          state.totalEstimated = page.total
          state.totalCountedAt = deps.now().toISOString()
        }
        // oxlint-disable-next-line no-await-in-loop -- persist page before advancing cursor
        const bfResult = await storeJiraBulkItems(page.items, global.siteUrl, seen)
        if (bfResult.newestUpdated) {
          state.highWaterUpdated = newerTimestamp(state.highWaterUpdated, bfResult.newestUpdated)
        }
        if (bfResult.oldestUpdated) {
          state.backfillBeforeUpdated = olderTimestamp(
            state.backfillBeforeUpdated,
            bfResult.oldestUpdated,
          )
        }
        if (page.isLast) {
          state.backfillComplete = true
          delete state.backfillNextPageToken
          delete state.backfillStartAt
        } else {
          if (page.nextPageToken) state.backfillNextPageToken = page.nextPageToken
          else delete state.backfillNextPageToken
          if (page.nextStartAt !== undefined) state.backfillStartAt = page.nextStartAt
          else delete state.backfillStartAt
        }
        // oxlint-disable-next-line no-await-in-loop -- expose live progress after each page
        await writeJiraState(state)
        remaining -= Math.max(1, page.items.length)
      }
    } catch (err) {
      state.lastError = messageOf(err).slice(0, 400)
      console.error('atlassian-index: jira sync failed', err)
    }

    await writeJiraState(state)
    return { state, ...(throttledUntil ? { throttledUntil } : {}) }
  }

  const storeConfluenceRichPages = async (
    pages: readonly ConfluenceRichPage[],
    sourceId: string,
    seen: Set<string>,
  ): Promise<{ newestUpdated?: string }> => {
    const store = deps.store.atlassianIndex
    if (!store || !pages.length) return {}
    const indexedAt = deps.now().toISOString()
    const records: IndexedConfluencePageRecord[] = []
    const reusableByRecord = new Map<IndexedConfluencePageRecord, Map<string, Uint8Array>>()
    let newestUpdated: string | undefined

    for (const page of pages) {
      if (page.updatedAt) {
        newestUpdated = newerTimestamp(newestUpdated, page.updatedAt)
      }
      if (seen.has(page.id)) continue
      seen.add(page.id)
      // oxlint-disable-next-line no-await-in-loop -- skip unchanged page versions
      const existing = await store.getConfluencePage(page.id)
      if (existing && existing.versionNumber >= page.version) continue
      const record = toConfluenceRecord(page, sourceId, indexedAt)
      if (record.bodyText.includes(IMAGE_MARKER)) {
        // oxlint-disable-next-line no-await-in-loop -- cached image text lookups only
        const enriched = await imageText.enrich({
          pageId: record.pageId,
          title: record.title,
          markdown: record.bodyText,
        })
        record.bodyText = sanitizeText(enriched.markdown.slice(0, MAX_CONF_BODY_CHARS))
        if (pendingImageRefs(record.bodyText).length > 0) {
          imageBacklog = true
        }
      }
      if (existing) {
        // oxlint-disable-next-line no-await-in-loop -- reuse unchanged chunk vectors on updated page
        const priorChunks = (await store.getChunks?.('confluence', page.id)) ?? []
        const reusable = reusableEmbeddingsFor(existing, priorChunks, confChunkSource)
        if (reusable.size) reusableByRecord.set(record, reusable)
      }
      records.push(record)
    }

    if (records.length) {
      await attachChunks(deps, records, confChunkSource, { reusableByRecord })
      await store.upsertConfluencePages(records)
    }

    return newestUpdated ? { newestUpdated } : {}
  }

  const syncConfluenceFromClient = async (
    entry: {
      sourceId: string
      limiterKey?: string
      client: {
        searchRichPagesPage: (input: {
          limit?: number
          start?: number
          cursor?: string
          updatedWithinDays?: number
        }) => Promise<{
          pages: ConfluenceRichPage[]
          totalSize?: number
          nextStart?: number
          nextCursor?: string
          isLast: boolean
        }>
      }
    },
    maxPages: number,
  ): Promise<{ state: ConfSyncState; throttledUntil?: string }> => {
    const store = deps.store.atlassianIndex
    if (!store) return { state: { cursorVersion: CONF_CURSOR_VERSION, backfillComplete: false } }
    const state = await readConfState(entry.sourceId)
    const initialHeadroom = await checkBackgroundHeadroom(entry.limiterKey)
    if (initialHeadroom.pause) {
      return {
        state,
        ...(initialHeadroom.coolDownUntil ? { throttledUntil: initialHeadroom.coolDownUntil } : {}),
      }
    }

    const seen = new Set<string>()
    let remaining = maxPages
    let throttledUntil: string | undefined
    delete state.lastError

    try {
      if (state.highWaterUpdated && remaining > 0) {
        const updatedDays = Math.max(
          1,
          Math.ceil((deps.now().getTime() - Date.parse(state.highWaterUpdated)) / 86_400_000) + 1,
        )
        if (Number.isFinite(updatedDays)) {
          const incPage = await entry.client.searchRichPagesPage({
            limit: Math.min(remaining, CONF_BULK_PAGE),
            updatedWithinDays: updatedDays,
          })
          const incResult = await storeConfluenceRichPages(incPage.pages, entry.sourceId, seen)
          if (incResult.newestUpdated) {
            state.highWaterUpdated = newerTimestamp(state.highWaterUpdated, incResult.newestUpdated)
          }
        }
      }

      while (!state.backfillComplete && remaining > 0 && !throttledUntil) {
        // oxlint-disable-next-line no-await-in-loop -- check limiter between bulk pages
        const headroom = await checkBackgroundHeadroom(entry.limiterKey)
        if (headroom.pause) {
          throttledUntil = headroom.coolDownUntil
          break
        }
        const pageLimit = Math.min(remaining, CONF_BULK_PAGE)
        // oxlint-disable-next-line no-await-in-loop -- sequential offset pagination
        const bfPage = await entry.client.searchRichPagesPage({
          limit: pageLimit,
          ...(state.backfillStart ? { start: state.backfillStart } : {}),
          ...(state.backfillCursor ? { cursor: state.backfillCursor } : {}),
        })
        if (bfPage.totalSize !== undefined) state.totalEstimated = bfPage.totalSize
        // oxlint-disable-next-line no-await-in-loop -- persist page before advancing cursor
        const bfResult = await storeConfluenceRichPages(bfPage.pages, entry.sourceId, seen)
        if (bfResult.newestUpdated) {
          state.highWaterUpdated = newerTimestamp(state.highWaterUpdated, bfResult.newestUpdated)
        }
        if (bfPage.isLast) {
          state.backfillComplete = true
          delete state.backfillStart
          delete state.backfillCursor
        } else {
          state.backfillStart = bfPage.nextStart ?? (state.backfillStart ?? 0) + bfPage.pages.length
          if (bfPage.nextCursor) state.backfillCursor = bfPage.nextCursor
          else delete state.backfillCursor
        }
        // oxlint-disable-next-line no-await-in-loop -- expose live progress after each page
        await writeConfState(entry.sourceId, state)
        remaining -= Math.max(1, bfPage.pages.length)
      }
    } catch (err) {
      state.lastError = messageOf(err).slice(0, 400)
    }

    await writeConfState(entry.sourceId, state)
    return { state, ...(throttledUntil ? { throttledUntil } : {}) }
  }

  const aggregateConfStates = async (
    knownSources?: readonly string[],
  ): Promise<{
    totalEstimated?: number
    backfillComplete: boolean
    highWaterUpdated?: string
    lastError?: string
  }> => {
    const sourceIds = knownSources ? [...knownSources] : await readConfSources()
    if (!sourceIds.length) return { backfillComplete: false }
    let maxEstimated: number | undefined
    let allComplete = true
    let highWater: string | undefined
    let lastError: string | undefined
    for (const id of sourceIds) {
      // oxlint-disable-next-line no-await-in-loop -- small source list in KV
      const st = await readConfState(id)
      if (!st.backfillComplete) allComplete = false
      if (st.totalEstimated !== undefined) {
        maxEstimated =
          maxEstimated === undefined ? st.totalEstimated : Math.max(maxEstimated, st.totalEstimated)
      }
      if (st.highWaterUpdated && (!highWater || st.highWaterUpdated > highWater)) {
        highWater = st.highWaterUpdated
      }
      if (st.lastError) lastError = st.lastError
    }
    return {
      ...(maxEstimated !== undefined ? { totalEstimated: maxEstimated } : {}),
      backfillComplete: allComplete,
      ...(highWater ? { highWaterUpdated: highWater } : {}),
      ...(lastError ? { lastError } : {}),
    }
  }

  const runSweep = async (opts?: {
    maxJira?: number
    maxConfluence?: number
    background?: boolean
  }): Promise<SlackKnowledgeIndexView> => {
    const store = deps.store.atlassianIndex
    const maxJira = opts?.maxJira ?? DEFAULT_MAX_JIRA
    const maxConf = opts?.maxConfluence ?? DEFAULT_MAX_CONF
    const nowMs = deps.now().getTime()

    const prevJiraState = await readJiraState()
    const skipBackgroundJira =
      opts?.background === true &&
      prevJiraState.backfillComplete &&
      lastJiraIncrementalAtMs > 0 &&
      nowMs - lastJiraIncrementalAtMs < INDEX_INTERVAL_MS
    const jiraResult = skipBackgroundJira
      ? { state: prevJiraState }
      : await syncJira(maxJira).then((res) => {
          lastJiraIncrementalAtMs = deps.now().getTime()
          return res
        })
    let throttledUntil: string | undefined = jiraResult.throttledUntil

    const pool = await userJira
      .resolveConfluenceIndexingPool()
      .catch(() => ({ mode: 'none' as const, clients: [] }))
    const activeSources: string[] = []
    if (pool.clients.length > 0) {
      const poolSourceIds = pool.clients.map((entry) => entry.sourceId)
      const prevConfAgg = await aggregateConfStates(poolSourceIds)
      const skipBackgroundConf =
        opts?.background === true &&
        prevConfAgg.backfillComplete &&
        lastConfIncrementalAtMs > 0 &&
        nowMs - lastConfIncrementalAtMs < INDEX_INTERVAL_MS
      if (skipBackgroundConf) {
        activeSources.push(...poolSourceIds)
      } else {
        const perClient =
          pool.mode === 'global' ? maxConf : Math.max(10, Math.ceil(maxConf / pool.clients.length))
        for (const entry of pool.clients) {
          activeSources.push(entry.sourceId)
          // oxlint-disable-next-line no-await-in-loop -- serialize Confluence sync across token pool
          const res = await syncConfluenceFromClient(entry, perClient)
          if (res.throttledUntil && (!throttledUntil || res.throttledUntil > throttledUntil)) {
            throttledUntil = res.throttledUntil
          }
        }
        lastConfIncrementalAtMs = deps.now().getTime()
      }
    }

    const confAgg = await aggregateConfStates(activeSources.length ? activeSources : undefined)
    await backfillChunks().catch((err: unknown) => {
      console.error('atlassian-index: chunk backfill failed', err)
    })
    await describeImages(pool).catch((err: unknown) => {
      console.error('atlassian-index: image description failed', err)
    })
    const stats = store
      ? await store.stats()
      : { jiraIssues: 0, jiraProjects: 0, confluencePages: 0, confluenceSpaces: 0 }
    const lastError = jiraResult.state.lastError ?? confAgg.lastError
    const view: SlackKnowledgeIndexView = {
      jiraIssues: stats.jiraIssues,
      jiraProjects: stats.jiraProjects,
      confluencePages: stats.confluencePages,
      confluenceSpaces: stats.confluenceSpaces,
      confluenceAuthMode: pool.mode,
      ...(jiraResult.state.totalEstimated !== undefined
        ? { jiraTotalEstimated: jiraResult.state.totalEstimated }
        : {}),
      jiraBackfillComplete: jiraResult.state.backfillComplete,
      ...(confAgg.totalEstimated !== undefined
        ? { confluenceTotalEstimated: confAgg.totalEstimated }
        : {}),
      ...(pool.mode !== 'none' ? { confluenceBackfillComplete: confAgg.backfillComplete } : {}),
      ...(throttledUntil ? { throttledUntil } : {}),
      ...(lastError ? { lastError } : {}),
      lastSyncedAt: deps.now().toISOString(),
      running: false,
    }
    if (deps.store.kv) await deps.store.kv.set(STATUS_KEY, view)
    return view
  }

  const readRateLimits = async (principal?: Principal): Promise<AtlassianRateLimitView[]> => {
    const [views, entries] = await Promise.all([
      deps.credentials.list().catch(() => []),
      deps.store.settings.list('limits.credentials').catch(() => []),
    ])
    const configured = globalLimits(entries) ?? {}
    const atlassian = views.filter((v) => {
      if (v.kind !== JIRA_CREDENTIAL_KIND && v.kind !== CONFLUENCE_CREDENTIAL_KIND) return false
      if (!principal) return true
      return (
        can(principal, 'settings:read', GLOBAL) ||
        can(principal, 'credentials:read', { kind: 'scope', scope: v.scope })
      )
    })
    const resolved = atlassian.map((view) => ({
      view,
      policy: resolveLimitPolicy(view, configured),
      set: configured[view.id] !== undefined || configured[view.name] !== undefined,
    }))
    for (const { view, policy } of resolved) deps.limiter?.configure(view.id, policy)
    const snapshot: Record<string, KeySnapshot> = deps.limiter
      ? await deps.limiter.snapshot().catch((): Record<string, KeySnapshot> => ({}))
      : {}
    const rows: AtlassianRateLimitView[] = resolved.map(
      ({ view, policy, set }): AtlassianRateLimitView => {
        const snap = snapshot[view.id]
        return {
          key: view.id,
          credentialId: view.id,
          name: view.name,
          kind: view.kind === CONFLUENCE_CREDENTIAL_KIND ? 'confluence' : 'jira',
          source: set ? 'configured' : 'default',
          policy: toPolicyView(policy),
          requestsLastHour: snap?.requestsLastHour ?? 0,
          inFlight: snap?.inFlight ?? 0,
          queued: snap?.queued ?? 0,
          ...(snap?.requestsLeft !== undefined ? { requestsLeft: snap.requestsLeft } : {}),
          ...(snap?.coolDownUntil ? { coolDownUntil: snap.coolDownUntil } : {}),
          ...(snap?.last429At ? { last429At: snap.last429At } : {}),
        }
      },
    )
    const hasConfluenceCred = resolved.some(({ view }) => view.kind === CONFLUENCE_CREDENTIAL_KIND)
    const userPoolSnaps = Object.entries(snapshot).filter(([k]) => k.startsWith('jira-user:'))
    if (!hasConfluenceCred && userPoolSnaps.length > 0) {
      let requestsLastHour = 0
      let inFlight = 0
      let queued = 0
      let coolDownUntil: string | undefined
      let last429At: string | undefined
      for (const [, snap] of userPoolSnaps) {
        requestsLastHour += snap.requestsLastHour ?? 0
        inFlight += snap.inFlight ?? 0
        queued += snap.queued ?? 0
        if (snap.coolDownUntil && (!coolDownUntil || snap.coolDownUntil > coolDownUntil)) {
          coolDownUntil = snap.coolDownUntil
        }
        if (snap.last429At && (!last429At || snap.last429At > last429At)) {
          last429At = snap.last429At
        }
      }
      const policy = resolveLimitPolicy({ id: 'jira-user-pool', kind: 'confluence' })
      rows.push({
        key: 'jira-user-pool',
        credentialId: 'jira-user-pool',
        name: 'User token pool',
        kind: 'confluence',
        source: 'default',
        policy: toPolicyView(policy),
        requestsLastHour,
        inFlight,
        queued,
        ...(coolDownUntil ? { coolDownUntil } : {}),
        ...(last429At ? { last429At } : {}),
      })
    }
    return rows
  }

  return {
    async indexJiraIssueByKey(issueKey) {
      const store = deps.store.atlassianIndex
      if (!store) return false
      const global = await userJira.resolveGlobalJiraClient().catch(() => undefined)
      if (!global) return false
      const record = await indexJiraIssue(global.client, global.siteUrl, issueKey)
      if (!record) return false
      const existing = await store.getJiraIssue(record.issueKey)
      const reusableByRecord = new Map<IndexedJiraIssueRecord, Map<string, Uint8Array>>()
      if (existing) {
        const priorChunks = (await store.getChunks?.('jira', record.issueKey)) ?? []
        const reusable = reusableEmbeddingsFor(existing, priorChunks, jiraChunkSource)
        if (reusable.size) reusableByRecord.set(record, reusable)
      }
      await attachChunks(deps, [record], jiraChunkSource, { reusableByRecord })
      await store.upsertJiraIssues([record])
      return true
    },

    async indexConfluencePageMarkdown(pageId, enrichedMarkdown) {
      const store = deps.store.atlassianIndex
      if (!store) return false
      const existing = await store.getConfluencePage(pageId)
      if (!existing) return false
      const nextBody = sanitizeText(enrichedMarkdown.slice(0, MAX_CONF_BODY_CHARS))
      if (nextBody === existing.bodyText) return false
      const priorChunks = (await store.getChunks?.('confluence', pageId)) ?? []
      const updated: IndexedConfluencePageRecord = { ...existing, bodyText: nextBody }
      const reusableByRecord = new Map([
        [updated, reusableEmbeddingsFor(existing, priorChunks, confChunkSource)],
      ])
      await attachChunks(deps, [updated], confChunkSource, { reusableByRecord })
      await store.upsertConfluencePages([updated])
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
      const [raw, jiraState, confAgg] = await Promise.all([
        deps.store.kv?.get(STATUS_KEY),
        readJiraState(),
        aggregateConfStates(),
      ])
      const parsed = statusSchema.safeParse(raw)
      const poolMode = parsed.success ? parsed.data.confluenceAuthMode : 'none'
      const lastSyncedAt =
        parsed.success && parsed.data.lastSyncedAt
          ? parsed.data.lastSyncedAt
          : (stats.lastJiraIndexedAt ?? stats.lastConfluenceIndexedAt)
      const lastError = jiraState.lastError ?? confAgg.lastError ?? parsed.data?.lastError
      return {
        jiraIssues: stats.jiraIssues,
        jiraProjects: stats.jiraProjects,
        confluencePages: stats.confluencePages,
        confluenceSpaces: stats.confluenceSpaces,
        confluenceAuthMode: poolMode,
        ...(jiraState.totalEstimated !== undefined
          ? { jiraTotalEstimated: jiraState.totalEstimated }
          : parsed.success && parsed.data.jiraTotalEstimated !== undefined
            ? { jiraTotalEstimated: parsed.data.jiraTotalEstimated }
            : {}),
        jiraBackfillComplete: jiraState.backfillComplete,
        ...(confAgg.totalEstimated !== undefined
          ? { confluenceTotalEstimated: confAgg.totalEstimated }
          : parsed.success && parsed.data.confluenceTotalEstimated !== undefined
            ? { confluenceTotalEstimated: parsed.data.confluenceTotalEstimated }
            : {}),
        ...(poolMode !== 'none' ? { confluenceBackfillComplete: confAgg.backfillComplete } : {}),
        ...(parsed.success && parsed.data.throttledUntil
          ? { throttledUntil: parsed.data.throttledUntil }
          : {}),
        ...(lastError ? { lastError } : {}),
        ...(lastSyncedAt ? { lastSyncedAt } : {}),
        running: Boolean(running),
      }
    },

    async detailedStatus(principal) {
      const store = deps.store.atlassianIndex
      const [detailed, rawStatus, jiraState, confAgg, embeddingsEnabled, rateLimits] =
        await Promise.all([
          store
            ? store.detailedStats()
            : Promise.resolve<AtlassianIndexDetailedStats>({
                jiraIssues: 0,
                jiraProjects: 0,
                confluencePages: 0,
                confluenceSpaces: 0,
                embeddedJiraIssues: 0,
                embeddedConfluencePages: 0,
                projects: [],
                spaces: [],
              }),
          deps.store.kv?.get(STATUS_KEY),
          readJiraState(),
          aggregateConfStates(),
          hasEmbeddingProvider(deps),
          readRateLimits(principal),
        ])
      const parsed = statusSchema.safeParse(rawStatus)
      const authMode = parsed.success ? parsed.data.confluenceAuthMode : 'none'
      const lastSyncedAt =
        parsed.success && parsed.data.lastSyncedAt
          ? parsed.data.lastSyncedAt
          : (detailed.lastJiraIndexedAt ?? detailed.lastConfluenceIndexedAt)
      const nowMs = deps.now().getTime()
      let throttledUntil =
        parsed.success &&
        parsed.data.throttledUntil &&
        Date.parse(parsed.data.throttledUntil) > nowMs
          ? parsed.data.throttledUntil
          : undefined
      for (const limit of rateLimits) {
        if (limit.coolDownUntil && Date.parse(limit.coolDownUntil) > nowMs) {
          if (!throttledUntil || limit.coolDownUntil > throttledUntil) {
            throttledUntil = limit.coolDownUntil
          }
        }
      }

      return {
        jira: {
          indexedIssues: detailed.jiraIssues,
          projectCount: detailed.jiraProjects,
          embeddedIssues: detailed.embeddedJiraIssues,
          ...(jiraState.totalEstimated !== undefined
            ? { totalEstimated: jiraState.totalEstimated }
            : {}),
          backfillComplete: jiraState.backfillComplete,
          ...(jiraState.highWaterUpdated ? { highWaterUpdated: jiraState.highWaterUpdated } : {}),
          ...(detailed.lastJiraIndexedAt ? { lastIndexedAt: detailed.lastJiraIndexedAt } : {}),
          ...(jiraState.lastError ? { lastError: jiraState.lastError } : {}),
          projects: detailed.projects,
        },
        confluence: {
          indexedPages: detailed.confluencePages,
          spaceCount: detailed.confluenceSpaces,
          embeddedPages: detailed.embeddedConfluencePages,
          authMode,
          ...(confAgg.totalEstimated !== undefined
            ? { totalEstimated: confAgg.totalEstimated }
            : {}),
          backfillComplete: confAgg.backfillComplete,
          ...(confAgg.highWaterUpdated ? { highWaterUpdated: confAgg.highWaterUpdated } : {}),
          ...(detailed.lastConfluenceIndexedAt
            ? { lastIndexedAt: detailed.lastConfluenceIndexedAt }
            : {}),
          ...(confAgg.lastError ? { lastError: confAgg.lastError } : {}),
          spaces: detailed.spaces,
        },
        embeddingsEnabled:
          embeddingsEnabled || detailed.embeddedJiraIssues + detailed.embeddedConfluencePages > 0,
        running: Boolean(running),
        ...(lastSyncedAt ? { lastSyncedAt } : {}),
        ...(throttledUntil ? { throttledUntil } : {}),
        rateLimits,
      }
    },

    async resetCursors() {
      if (!deps.store.kv) return
      const sources = await readConfSources()
      chunkBacklog = true
      imageBacklog = true
      lastJiraIncrementalAtMs = 0
      lastConfIncrementalAtMs = 0
      await Promise.all([
        deps.store.kv.delete(JIRA_STATE_KEY),
        deps.store.kv.delete(JIRA_CURSOR_KEY),
        deps.store.kv.delete(IMAGE_CURSOR_KEY),
        ...sources.flatMap((id) => [
          deps.store.kv!.delete(`${CONF_STATE_KEY}:${id}`),
          deps.store.kv!.delete(`${CONF_CURSOR_KEY}:${id}`),
        ]),
        deps.store.kv.delete(CONF_SOURCES_KEY),
      ])
    },

    triggerBackground() {
      const work = this.sweep()
        .then(() => undefined)
        .catch(() => undefined)
      deps.onBackground?.(work)
    },

    hasChunkBacklog() {
      return chunkBacklog || imageBacklog
    },
  }
}

export function atlassianIndexDuty(deps: ServerDeps, log?: (line: string) => void): LeaderDuty {
  let lastSweepFailed = false
  return periodicDuty(
    'atlassian index',
    async () => {
      const indexer = atlassianIndexerFor(deps)
      const cur = await indexer.status()
      const needsBackfill =
        (!cur.jiraBackfillComplete && (cur.jiraTotalEstimated ?? 1) > 0) ||
        (cur.confluenceAuthMode !== 'none' && !cur.confluenceBackfillComplete) ||
        indexer.hasChunkBacklog()
      if (!needsBackfill || lastSweepFailed) {
        const lastMs = cur.lastSyncedAt ? Date.parse(cur.lastSyncedAt) : 0
        if (lastMs && deps.now().getTime() - lastMs < INDEX_INTERVAL_MS) return
      }
      const res = await indexer.sweep({ background: true })
      lastSweepFailed = Boolean(res.lastError)
    },
    {
      intervalMs: FAST_BACKFILL_INTERVAL_MS,
      ...(log ? { log } : {}),
    },
  )
}
