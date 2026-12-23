import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import { type Principal, can } from '@holtkeeper/access'
import type {
  JiraBoardActivityCounts,
  JiraBoardDetail,
  JiraBoardList,
  JiraBoardView,
  JiraBotAccount,
  JiraCredentialAccountView,
  JiraCredentialSummary,
  JiraDefaults,
  JiraDefaultsInput,
  JiraDeliveryList,
  JiraMyActiveProjects,
  JiraOverview,
  JiraPreviewResult,
  JiraWebhookSecretResult,
  UpdateJiraBoardInput,
} from '@holtkeeper/api'
import {
  JIRA_CREDENTIAL_KIND,
  type JiraClient,
  type JiraDoc,
  isCloud,
  jiraClientFromCredential,
  parseJiraCredentialOptions,
  renderJiraWiki,
  suggestTestingStatuses,
} from '@holtkeeper/issues-jira'
import {
  type QaDeltaDiffItem,
  type QaSummaryChange,
  changeDetail,
  computeQaDelta,
  diffExcerpt,
  qaChangeSnapshotSchema,
  snapshotChanges,
  summarizeTask,
  summarizeTaskDelta,
} from '@holtkeeper/qa'
import type {
  JiraQaBoardRecord,
  JiraQaDeliveryFilter,
  JiraQaDeliveryRecord,
  JiraQaStore,
  KvStore,
  StoredCredential,
} from '@holtkeeper/store'
import { memoryJiraQa } from '@holtkeeper/store'
import { webUrl } from '@holtkeeper/web-paths'
import { z } from 'zod'

import { aiLanguageOf } from '../ai-language.ts'
import { createApiCatalog } from '../api-surface/catalog.ts'
import { createUsageIndex } from '../api-surface/usages.ts'
import { atlassianIndexerFor } from '../atlassian-index/indexer.ts'
import { atlassianCredentialFetch } from '../atlassian-limits.ts'
import { type ServerDeps, repoKey } from '../context.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { type ChangeWithRefs, analyzeChangeDependencies } from './dependencies.ts'
import { createIssueChangeDiscovery, loadChangeDiff } from './discovery.ts'
import { buildDeltaComment, buildNoChangesComment, buildRoundOneComment } from './format.ts'
import { resolveJiraQaMessages } from './messages.ts'
import { userJiraServiceFor } from './user-connection.ts'

const DEFAULTS_KEY = 'jira:qa:defaults'
const POLL_INTERVAL_SECONDS = 120
const SWEEP_INTERVAL_MS = 60_000
const LEASE_MS = 5 * 60_000
const MAX_ATTEMPTS = 3
const RETRY_BACKOFF_MS = 2 * 60_000
const BOT_CACHE_MS = 5 * 60_000
const DAY_30_MS = 30 * 24 * 60 * 60_000
const SUMMARY_CHANGE_CAP = 25
const DETAIL_CONCURRENCY = 4

const GLOBAL = { kind: 'global' } as const

const storedDefaultsSchema = z.object({
  credentialId: z.string().min(1).optional(),
  defaultLanguage: z.string().min(1).optional(),
  keepEnglishTerms: z.boolean().default(true),
  repoScope: z.enum(['all-accessible', 'fleet']).default('all-accessible'),
  settleSeconds: z.number().int().min(0).max(600).default(45),
  webhookSecret: z.string().optional(),
})

type StoredDefaults = z.infer<typeof storedDefaultsSchema>

const webhookPayloadSchema = z.object({
  webhookEvent: z.string().optional(),
  issue: z
    .object({
      key: z.string().min(1),
      fields: z
        .object({
          summary: z.string().nullish(),
          status: z
            .object({
              id: z.string().optional(),
              name: z.string().optional(),
            })
            .nullish(),
        })
        .optional(),
    })
    .optional(),
  changelog: z
    .object({
      id: z.union([z.string(), z.number()]).optional(),
      items: z
        .array(
          z.object({
            field: z.string().optional(),
            fieldId: z.string().optional(),
            from: z.string().nullish(),
            fromString: z.string().nullish(),
            to: z.string().nullish(),
            toString: z.string().nullish(),
          }),
        )
        .optional(),
    })
    .optional(),
})

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const digest = (value: string) => createHash('sha256').update(value).digest()
const sameSecret = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))

function memoryKv(): Pick<KvStore, 'get' | 'set' | 'delete'> {
  const map = new Map<string, unknown>()
  return {
    get: async (k) => map.get(k),
    set: async (k, v) => void map.set(k, v),
    delete: async (k) => void map.delete(k),
  }
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const idx = next++
      // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
      results[idx] = await run(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export class JiraNotConfiguredError extends Error {}
export class JiraBoardNotFoundError extends Error {}
export class JiraWebhookAuthError extends Error {}

export interface JiraQaService {
  overview(principal: Principal, publicUrl?: string): Promise<JiraOverview>
  updateDefaults(
    input: JiraDefaultsInput,
    principal: Principal,
    publicUrl?: string,
  ): Promise<JiraOverview>
  rotateWebhookSecret(publicUrl: string): Promise<JiraWebhookSecretResult>
  listBoards(principal: Principal): Promise<JiraBoardList>
  myActiveProjects(principal: Principal, days?: number): Promise<JiraMyActiveProjects>
  refreshBoards(principal: Principal): Promise<JiraBoardList>
  boardDetail(boardId: number, principal: Principal): Promise<JiraBoardDetail>
  updateBoard(
    boardId: number,
    input: UpdateJiraBoardInput,
    principal: Principal,
  ): Promise<JiraBoardDetail>
  listDeliveries(filter?: JiraQaDeliveryFilter): Promise<JiraDeliveryList>
  previewIssue(
    input: { boardId?: number; issueKey: string; post?: boolean },
    principal: Principal,
    publicUrl?: string,
  ): Promise<JiraPreviewResult>
  credentialAccount(credentialId: string): Promise<JiraCredentialAccountView>
  credentialAvatar(
    credentialId: string,
  ): Promise<{ bytes: Uint8Array; contentType: string } | undefined>
  setCredentialAvatar(
    credentialId: string,
    input: { bytes: Uint8Array; filename: string; contentType: string },
  ): Promise<JiraCredentialAccountView>
  handleWebhook(secret: string, body: unknown): Promise<{ enqueued: number; ignored?: string }>
  sweep(): Promise<{ polled: number; enqueued: number; processed: number }>
}

function toCredentialSummary(cred: StoredCredential): JiraCredentialSummary | undefined {
  if (cred.kind !== JIRA_CREDENTIAL_KIND) return undefined
  try {
    const options = parseJiraCredentialOptions(cred.options)
    const flavor = options.flavor ?? (isCloud(new URL(cred.url)) ? 'cloud' : 'datacenter')
    return {
      id: cred.id,
      name: cred.name,
      url: cred.url,
      flavor,
      ...(options.projects?.length ? { projects: options.projects } : {}),
    }
  } catch {
    return undefined
  }
}

function statusMatcher(board: JiraQaBoardRecord) {
  const wantedIds = new Set(board.testingStatuses)
  const wantedNames = new Set(board.testingStatuses.map((s) => s.toLowerCase()))
  for (const col of board.columns ?? []) {
    for (const status of col.statuses) {
      if (wantedIds.has(status.id)) wantedNames.add(status.name.toLowerCase())
    }
  }
  return (id: string | undefined | null, name: string | undefined | null): boolean =>
    Boolean((id && wantedIds.has(id)) || (name && wantedNames.has(name.toLowerCase())))
}

const publicDefaults = (stored: StoredDefaults): JiraDefaults => ({
  ...(stored.credentialId ? { credentialId: stored.credentialId } : {}),
  ...(stored.defaultLanguage ? { defaultLanguage: stored.defaultLanguage } : {}),
  keepEnglishTerms: stored.keepEnglishTerms,
  repoScope: stored.repoScope,
  settleSeconds: stored.settleSeconds,
})

const normalizeBoardUrl = (
  record: Pick<JiraQaBoardRecord, 'projectKey' | 'url'>,
  siteUrl?: string,
): string | undefined => {
  if (record.projectKey) {
    const cleanSite = siteUrl?.replace(/\/+$/u, '')
    if (cleanSite) return `${cleanSite}/browse/${encodeURIComponent(record.projectKey)}`
    if (record.url) {
      try {
        const parsed = new URL(record.url)
        return `${parsed.origin}/browse/${encodeURIComponent(record.projectKey)}`
      } catch {
        return record.url
      }
    }
  }
  return record.url
}

const toBoardView = (
  record: JiraQaBoardRecord,
  defaults: StoredDefaults,
  fbLang: string,
  activity?: JiraBoardActivityCounts,
  siteUrl?: string,
): JiraBoardView => {
  const statusNames = new Map<string, string>()
  for (const col of record.columns ?? []) {
    for (const s of col.statuses) statusNames.set(s.id, s.name)
  }
  const boardUrl = normalizeBoardUrl(record, siteUrl)
  return {
    credentialId: record.credentialId,
    boardId: record.boardId,
    name: record.name,
    type: record.type,
    ...(record.projectKey ? { projectKey: record.projectKey } : {}),
    ...(record.projectName ? { projectName: record.projectName } : {}),
    ...(boardUrl ? { url: boardUrl } : {}),
    enabled: record.enabled,
    ...(record.activatedAt ? { activatedAt: record.activatedAt } : {}),
    testingStatuses: record.testingStatuses,
    testingStatusLabels: record.testingStatuses.map((id) => ({
      id,
      name: statusNames.get(id) ?? id,
    })),
    ...(record.language ? { language: record.language } : {}),
    effectiveLanguage: record.language ?? defaults.defaultLanguage ?? fbLang,
    ...(record.keepEnglishTerms !== undefined ? { keepEnglishTerms: record.keepEnglishTerms } : {}),
    effectiveKeepEnglishTerms: record.keepEnglishTerms ?? defaults.keepEnglishTerms,
    onNoChanges: record.onNoChanges,
    readQaComments: record.readQaComments,
    ...(record.instructions ? { instructions: record.instructions } : {}),
    ...(record.columns ? { columns: record.columns } : {}),
    ...(record.cursorAt ? { cursorAt: record.cursorAt } : {}),
    ...(record.lastError ? { lastError: record.lastError } : {}),
    updatedAt: record.updatedAt,
    activity: activity ?? { posted30d: 0, deltas30d: 0, skipped30d: 0, failed30d: 0 },
  }
}

const jiraMetaOf = (cred: StoredCredential) => {
  const options = parseJiraCredentialOptions(cred.options)
  const parsedUrl = new URL(cred.url.replace(/\/+$/u, ''))
  const siteUrl = parsedUrl.href.replace(/\/+$/u, '')
  const flavor = options.flavor ?? (isCloud(parsedUrl) ? 'cloud' : 'datacenter')
  const canSetAvatar = flavor === 'datacenter'
  const manageAvatarUrl =
    flavor === 'cloud'
      ? 'https://id.atlassian.com/manage-profile/profile-and-visibility'
      : `${siteUrl}/secure/ViewProfile.jspa`
  return { siteUrl, flavor, canSetAvatar, manageAvatarUrl }
}

const formatBotAccount = (
  credentialId: string,
  user: JiraBotAccount,
  meta: ReturnType<typeof jiraMetaOf>,
): JiraBotAccount => ({
  ...user,
  ...(user.avatarUrl
    ? { avatarUrl: `/api/jira/credentials/${encodeURIComponent(credentialId)}/avatar` }
    : {}),
  canSetAvatar: meta.canSetAvatar,
  manageAvatarUrl: meta.manageAvatarUrl,
})

function createJiraQaService(deps: ServerDeps): JiraQaService {
  const kv = deps.store.kv ?? memoryKv()
  const fallbackJiraStore = memoryJiraQa()
  const jiraStore = (): JiraQaStore => deps.store.jiraQa ?? fallbackJiraStore
  const holder = `jira-qa-${crypto.randomUUID().slice(0, 8)}`
  const catalog = createApiCatalog({ analyses: deps.store.analyses })
  const usages = createUsageIndex({ analyses: deps.store.analyses })
  const discover = createIssueChangeDiscovery(deps, { catalog, usages })

  let botCache:
    | { credentialId: string; updatedAt: string; at: number; bot?: JiraBotAccount; error?: string }
    | undefined
  const lastBoardPoll = new Map<string, number>()
  const inFlightMyProjects = new Map<string, Promise<JiraMyActiveProjects>>()

  const readStoredDefaults = async (): Promise<StoredDefaults> => {
    const parsed = storedDefaultsSchema.safeParse(await kv.get(DEFAULTS_KEY))
    return parsed.success ? parsed.data : storedDefaultsSchema.parse({})
  }

  const fallbackLanguage = async () =>
    aiLanguageOf(deps, { forge: Object.keys(deps.config.forges)[0] ?? 'default', path: '' })

  const jiraCredentials = async () => {
    const all = await deps.store.credentials.list()
    return all
      .filter((c) => c.kind === JIRA_CREDENTIAL_KIND)
      .flatMap((c) => {
        const summary = toCredentialSummary(c)
        return summary ? [{ stored: c, summary }] : []
      })
  }

  const activeCredentialOf = async (stored: StoredDefaults) => {
    const list = await jiraCredentials()
    if (!list.length) return { list, active: undefined }
    const chosen = stored.credentialId
      ? list.find((item) => item.stored.id === stored.credentialId)
      : list[0]
    return { list, active: chosen ?? list[0] }
  }

  const openClient = async (cred: StoredCredential): Promise<JiraClient> => {
    const fetchImpl = await atlassianCredentialFetch(deps, cred, deps.jiraFetch ?? fetch)
    return jiraClientFromCredential(cred, await deps.credentials.reveal(cred.id), {
      fetch: fetchImpl,
    })
  }

  const loadJiraCredential = async (credentialId: string): Promise<StoredCredential> => {
    const cred = await deps.store.credentials.get(credentialId)
    if (!cred || cred.kind !== JIRA_CREDENTIAL_KIND) {
      throw new JiraBoardNotFoundError(`Unknown Jira credential ${credentialId}`)
    }
    return cred
  }

  const probeBot = async (
    cred: StoredCredential,
  ): Promise<{ bot?: JiraBotAccount; error?: string }> => {
    const meta = jiraMetaOf(cred)
    const now = deps.now().getTime()
    if (
      botCache &&
      botCache.credentialId === cred.id &&
      botCache.updatedAt === cred.updatedAt &&
      now - botCache.at < BOT_CACHE_MS
    ) {
      return {
        ...(botCache.bot ? { bot: formatBotAccount(cred.id, botCache.bot, meta) } : {}),
        ...(botCache.error ? { error: botCache.error } : {}),
      }
    }
    try {
      const client = await openClient(cred)
      const user = await client.currentUser()
      botCache = { credentialId: cred.id, updatedAt: cred.updatedAt, at: now, bot: user }
      return { bot: formatBotAccount(cred.id, user, meta) }
    } catch (error) {
      const err = messageOf(error)
      botCache = { credentialId: cred.id, updatedAt: cred.updatedAt, at: now, error: err }
      return { error: err }
    }
  }

  const boardActivityMap = async (credentialId: string) => {
    const since = new Date(deps.now().getTime() - DAY_30_MS).toISOString()
    const recent = await jiraStore().listDeliveries({ credentialId, since, limit: 1000 })
    const byBoard = new Map<number, JiraBoardActivityCounts>()
    for (const del of recent) {
      const counts = byBoard.get(del.boardId) ?? {
        posted30d: 0,
        deltas30d: 0,
        skipped30d: 0,
        failed30d: 0,
      }
      if (del.status === 'posted') {
        counts.posted30d += 1
        if ((del.round ?? 1) >= 2) counts.deltas30d += 1
      } else if (del.status === 'skipped') {
        counts.skipped30d += 1
      } else if (del.status === 'failed') {
        counts.failed30d += 1
      }
      if (!counts.lastAt || del.createdAt > counts.lastAt) counts.lastAt = del.createdAt
      byBoard.set(del.boardId, counts)
    }
    return { byBoard, recent }
  }

  const webhookUrlOf = async (stored: StoredDefaults, basePublicUrl?: string) => {
    const root = (basePublicUrl ?? deps.config.server?.publicUrl)?.replace(/\/+$/u, '')
    if (!root || !stored.webhookSecret) return undefined
    try {
      const secret = await deps.vault.open(stored.webhookSecret)
      return `${root}/api/webhooks/jira/${encodeURIComponent(secret)}`
    } catch {
      return undefined
    }
  }

  const agentRepoFallback = (): { forge: string; path: string } => ({
    forge: Object.keys(deps.config.forges)[0] ?? 'jira',
    path: 'jira-qa',
  })

  interface PreparedComment {
    issueKey: string
    issueTitle: string
    issueStatus?: string
    issueUrl?: string
    round: number
    isDelta: boolean
    skipped: boolean
    skipReason?: string
    language: string
    keepEnglishTerms: boolean
    repos: { forge: string; path: string; tracked: boolean; changes: number }[]
    unmergedBranches: { repo: string; branch: string; sha: string }[]
    upgrades: JiraPreviewResult['upgrades']
    doc?: JiraDoc
    snapshots: ReturnType<typeof snapshotChanges>
    summaryData: unknown
    model?: string
    costUsd?: number
  }

  const evaluateIssue = async (options: {
    client: JiraClient
    credentialId: string
    board?: JiraQaBoardRecord
    issueKey: string
    defaults: StoredDefaults
    fbLang: string
    interactive: boolean
    publicUrl?: string
  }): Promise<PreparedComment> => {
    const { client, credentialId, board, issueKey, defaults, fbLang, interactive } = options
    const language = board?.language ?? defaults.defaultLanguage ?? fbLang
    const keepEnglishTerms = board?.keepEnglishTerms ?? defaults.keepEnglishTerms
    const onNoChanges = board?.onNoChanges ?? 'skip'
    const readQaComments = board?.readQaComments ?? true
    const instructions = board?.instructions

    const [details, previousRounds] = await Promise.all([
      client.issue?.(issueKey),
      jiraStore().listRounds(credentialId, issueKey),
    ])
    const issueTitle = details?.title ?? issueKey
    const round = previousRounds.length + 1
    const isDelta = previousRounds.length > 0

    const discovered = await discover(issueKey, { repoScope: defaults.repoScope })
    const primaryRepo = discovered.changes[0]?.repo ?? agentRepoFallback()
    const agent = interactive
      ? await deps.agentFor?.(primaryRepo)
      : await (deps.automaticAgentFor
          ? deps.automaticAgentFor(primaryRepo, 'agent:jira-qa')
          : deps.agentFor?.(primaryRepo))

    const panelRoot = (options.publicUrl ?? deps.config.server?.publicUrl)?.replace(/\/+$/u, '')
    const taskUrl = panelRoot
      ? webUrl(panelRoot, `/releases/qa/${encodeURIComponent(issueKey)}`)
      : undefined

    if (!isDelta) {
      if (discovered.changes.length === 0 && discovered.unmergedBranches.length === 0) {
        if (onNoChanges === 'skip') {
          return {
            issueKey,
            issueTitle,
            ...(details?.status ? { issueStatus: details.status } : {}),
            ...(details?.url ? { issueUrl: details.url } : {}),
            round,
            isDelta: false,
            skipped: true,
            skipReason: 'no repository changes found',
            language,
            keepEnglishTerms,
            repos: [],
            unmergedBranches: [],
            upgrades: [],
            snapshots: [],
            summaryData: null,
          }
        }
        const messages = await resolveJiraQaMessages({ kv: deps.store.kv, agent, language })
        const doc = buildNoChangesComment(issueKey, messages)
        return {
          issueKey,
          issueTitle,
          ...(details?.status ? { issueStatus: details.status } : {}),
          ...(details?.url ? { issueUrl: details.url } : {}),
          round,
          isDelta: false,
          skipped: false,
          language,
          keepEnglishTerms,
          repos: [],
          unmergedBranches: [],
          upgrades: [],
          doc,
          snapshots: [],
          summaryData: { kind: 'no-changes' },
        }
      }

      if (!agent) throw new Error('no AI agent is configured for Jira QA summaries')

      const loaded = await mapLimited(
        discovered.changes.map((change, index) => ({ change, index })),
        DETAIL_CONCURRENCY,
        async ({ change, index }) => {
          const forge = deps.config.forges[change.repo.forge]?.create()
          if (!forge || index >= SUMMARY_CHANGE_CAP) {
            return {
              summaryChange: { change } satisfies QaSummaryChange,
              depRef: undefined,
            }
          }
          try {
            const diff = await loadChangeDiff(forge, change)
            return {
              summaryChange: {
                change,
                detail: diff.detail,
                excerpt: diffExcerpt(diff.files, { budget: 20_000 }),
              } satisfies QaSummaryChange,
              depRef: {
                repo: change.repo,
                ...(diff.baseSha ? { baseSha: diff.baseSha } : {}),
                headSha: diff.headSha,
                files: diff.files,
              } satisfies ChangeWithRefs,
            }
          } catch {
            return {
              summaryChange: { change } satisfies QaSummaryChange,
              depRef: undefined,
            }
          }
        },
      )

      const depRefs = loaded.map((item) => item.depRef).filter((item) => item !== undefined)
      const dependencyUpgrades = await analyzeChangeDependencies(deps, { catalog, usages }, depRefs)

      const [result, messages] = await Promise.all([
        summarizeTask(agent, {
          key: issueKey,
          title: issueTitle,
          ...(details ? { issue: details } : {}),
          ...(details?.description ? { issueDescription: details.description } : {}),
          changes: loaded.map((item) => item.summaryChange),
          unmergedBranches: discovered.unmergedBranches,
          downstreamConsumers: discovered.downstreamConsumers,
          dependencyUpgrades,
          language,
          keepEnglishTerms,
          ...(instructions ? { instructions } : {}),
        }),
        resolveJiraQaMessages({ kv: deps.store.kv, agent, language }),
      ])

      const changesWithDetail = loaded.map((item) => ({
        change: item.summaryChange.change,
        ...(item.summaryChange.detail ? { detail: item.summaryChange.detail } : {}),
      }))
      const doc = buildRoundOneComment({
        sections: result.sections,
        changes: changesWithDetail,
        unmergedBranches: discovered.unmergedBranches,
        dependencyUpgrades,
        messages,
        ...(taskUrl ? { taskUrl } : {}),
      })
      const snapshots = snapshotChanges(
        changesWithDetail.map((item) => ({
          ...item.change,
          ...(item.detail ? { detail: item.detail } : {}),
        })),
      )

      return {
        issueKey,
        issueTitle,
        ...(details?.status ? { issueStatus: details.status } : {}),
        ...(details?.url ? { issueUrl: details.url } : {}),
        round,
        isDelta: false,
        skipped: false,
        language,
        keepEnglishTerms,
        repos: discovered.repos.map((r) => ({
          forge: r.repo.forge,
          path: r.repo.path,
          tracked: r.tracked,
          changes: r.changes,
        })),
        unmergedBranches: discovered.unmergedBranches.map((b) => ({
          repo: repoKey(b.repo),
          branch: b.branch,
          sha: b.sha,
        })),
        upgrades: dependencyUpgrades.map((u) => ({
          repo: repoKey(u.repo),
          name: u.name,
          ecosystem: u.ecosystem,
          change: u.change,
          ...(u.from ? { from: u.from } : {}),
          ...(u.to ? { to: u.to } : {}),
          owner: u.owner,
          hasLibraryChanges: Boolean(u.libraryChanges),
          hasApiDiff: Boolean(u.apiDiff),
          hasProjectImpact: Boolean(u.projectImpact || u.usedInProject),
        })),
        doc,
        snapshots,
        summaryData: result.sections,
        ...(result.model ? { model: result.model } : {}),
        ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
      }
    }

    const lastRound = previousRounds.at(-1)!
    const prevSnapshots = z.array(qaChangeSnapshotSchema).safeParse(lastRound.snapshots)
    const previous = prevSnapshots.success ? prevSnapshots.data : []
    const delta = computeQaDelta(previous, discovered.changes)

    if (!delta.hasChanges && discovered.unmergedBranches.length === 0) {
      return {
        issueKey,
        issueTitle,
        ...(details?.status ? { issueStatus: details.status } : {}),
        ...(details?.url ? { issueUrl: details.url } : {}),
        round,
        isDelta: true,
        skipped: true,
        skipReason: 'no changes since previous testing round',
        language,
        keepEnglishTerms,
        repos: discovered.repos.map((r) => ({
          forge: r.repo.forge,
          path: r.repo.path,
          tracked: r.tracked,
          changes: r.changes,
        })),
        unmergedBranches: [],
        upgrades: [],
        snapshots: snapshotChanges(discovered.changes),
        summaryData: null,
      }
    }

    if (!agent) throw new Error('no AI agent is configured for Jira QA summaries')

    const deltaLoaded = await mapLimited(
      [
        ...delta.added.map((change) => ({ kind: 'added' as const, change, previous: undefined })),
        ...delta.updated.map((u) => ({
          kind: 'updated' as const,
          change: u.current,
          previous: u.previous,
        })),
      ].slice(0, SUMMARY_CHANGE_CAP),
      DETAIL_CONCURRENCY,
      async (entry) => {
        const forge = deps.config.forges[entry.change.repo.forge]?.create()
        if (!forge) {
          return {
            item: {
              kind: entry.kind,
              change: entry.change,
              ...(entry.previous
                ? { previousHead: entry.previous.head, previousKind: entry.previous.kind }
                : {}),
            } satisfies QaDeltaDiffItem,
            depRef: undefined,
          }
        }
        try {
          if (
            entry.kind === 'updated' &&
            entry.previous &&
            entry.previous.head !== entry.change.head &&
            forge.compareCommits
          ) {
            const files = await forge.compareCommits(
              entry.change.repo.path,
              entry.previous.head,
              entry.change.head,
            )
            const detail = changeDetail(files)
            return {
              item: {
                kind: 'updated',
                change: entry.change,
                previousHead: entry.previous.head,
                previousKind: entry.previous.kind,
                detail,
                excerpt: diffExcerpt(files, { budget: 20_000 }),
              } satisfies QaDeltaDiffItem,
              depRef: {
                repo: entry.change.repo,
                baseSha: entry.previous.head,
                headSha: entry.change.head,
                files,
              } satisfies ChangeWithRefs,
            }
          }
          if (entry.kind === 'added') {
            const diff = await loadChangeDiff(forge, entry.change)
            return {
              item: {
                kind: 'added',
                change: entry.change,
                detail: diff.detail,
                excerpt: diffExcerpt(diff.files, { budget: 20_000 }),
              } satisfies QaDeltaDiffItem,
              depRef: {
                repo: entry.change.repo,
                ...(diff.baseSha ? { baseSha: diff.baseSha } : {}),
                headSha: diff.headSha,
                files: diff.files,
              } satisfies ChangeWithRefs,
            }
          }
          return {
            item: {
              kind: 'updated',
              change: entry.change,
              ...(entry.previous
                ? { previousHead: entry.previous.head, previousKind: entry.previous.kind }
                : {}),
            } satisfies QaDeltaDiffItem,
            depRef: undefined,
          }
        } catch {
          return {
            item: {
              kind: entry.kind,
              change: entry.change,
              ...(entry.previous
                ? { previousHead: entry.previous.head, previousKind: entry.previous.kind }
                : {}),
            } satisfies QaDeltaDiffItem,
            depRef: undefined,
          }
        }
      },
    )

    const depRefs = deltaLoaded.map((entry) => entry.depRef).filter((item) => item !== undefined)
    const dependencyUpgrades = await analyzeChangeDependencies(deps, { catalog, usages }, depRefs)

    const botIds = new Set(previousRounds.map((r) => r.commentId))
    const botAccount = await client.currentUser().catch(() => undefined)
    const rawComments = readQaComments
      ? await client
          .issueComments(issueKey, { since: lastRound.createdAt, limit: 30 })
          .catch(() => [])
      : []
    const qaComments = rawComments
      .filter(
        (c) =>
          !botIds.has(c.id) &&
          (!botAccount || c.authorId !== botAccount.id) &&
          c.body.trim().length > 0,
      )
      .map((c) => ({ author: c.authorName, at: c.createdAt, body: c.body }))

    const items = deltaLoaded.map((entry) => entry.item)
    const [result, messages] = await Promise.all([
      summarizeTaskDelta(agent, {
        key: issueKey,
        title: issueTitle,
        round,
        previousRoundAt: lastRound.createdAt,
        ...(details ? { issue: details } : {}),
        ...(details?.description ? { issueDescription: details.description } : {}),
        items,
        removed: delta.removed,
        unchangedCount: delta.unchanged.length,
        qaComments,
        unmergedBranches: discovered.unmergedBranches,
        downstreamConsumers: discovered.downstreamConsumers,
        dependencyUpgrades,
        language,
        keepEnglishTerms,
        ...(instructions ? { instructions } : {}),
      }),
      resolveJiraQaMessages({ kv: deps.store.kv, agent, language }),
    ])

    const doc = buildDeltaComment({
      round,
      sections: result.sections,
      items,
      removed: delta.removed,
      unchangedCount: delta.unchanged.length,
      unmergedBranches: discovered.unmergedBranches,
      dependencyUpgrades,
      messages,
      ...(taskUrl ? { taskUrl } : {}),
    })

    return {
      issueKey,
      issueTitle,
      ...(details?.status ? { issueStatus: details.status } : {}),
      ...(details?.url ? { issueUrl: details.url } : {}),
      round,
      isDelta: true,
      skipped: false,
      language,
      keepEnglishTerms,
      repos: discovered.repos.map((r) => ({
        forge: r.repo.forge,
        path: r.repo.path,
        tracked: r.tracked,
        changes: r.changes,
      })),
      unmergedBranches: discovered.unmergedBranches.map((b) => ({
        repo: repoKey(b.repo),
        branch: b.branch,
        sha: b.sha,
      })),
      upgrades: dependencyUpgrades.map((u) => ({
        repo: repoKey(u.repo),
        name: u.name,
        ecosystem: u.ecosystem,
        change: u.change,
        ...(u.from ? { from: u.from } : {}),
        ...(u.to ? { to: u.to } : {}),
        owner: u.owner,
        hasLibraryChanges: Boolean(u.libraryChanges),
        hasApiDiff: Boolean(u.apiDiff),
        hasProjectImpact: Boolean(u.projectImpact || u.usedInProject),
      })),
      doc,
      snapshots: snapshotChanges(discovered.changes),
      summaryData: result.sections,
      ...(result.model ? { model: result.model } : {}),
      ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
    }
  }

  const processOneDelivery = async (delivery: JiraQaDeliveryRecord) => {
    const store = jiraStore()
    const now = deps.now()
    try {
      const cred = await deps.store.credentials.get(delivery.credentialId)
      if (!cred || cred.kind !== JIRA_CREDENTIAL_KIND) {
        await store.finishDelivery(delivery.id, {
          status: 'failed',
          finishedAt: now.toISOString(),
          error: 'Jira credential no longer exists',
        })
        return
      }
      const [client, board, defaults, fbLang] = await Promise.all([
        openClient(cred),
        store.getBoard(delivery.credentialId, delivery.boardId),
        readStoredDefaults(),
        fallbackLanguage(),
      ])

      const evaluated = await evaluateIssue({
        client,
        credentialId: cred.id,
        ...(board ? { board } : {}),
        issueKey: delivery.issueKey,
        defaults,
        fbLang,
        interactive: delivery.via === 'manual',
      })

      if (evaluated.skipped || !evaluated.doc) {
        await store.finishDelivery(delivery.id, {
          status: 'skipped',
          finishedAt: deps.now().toISOString(),
          round: evaluated.round,
          repos: evaluated.repos.map((r) => `${r.forge}:${r.path}`),
          skipReason: evaluated.skipReason ?? 'skipped',
          issueTitle: evaluated.issueTitle,
          ...(evaluated.issueUrl ? { issueUrl: evaluated.issueUrl } : {}),
        })
        return
      }

      const posted = deps.config.dryRun
        ? { id: `dry-run-${evaluated.round}` }
        : await client.postComment(delivery.issueKey, evaluated.doc)

      const finishedAt = deps.now().toISOString()
      await store.addRound({
        credentialId: cred.id,
        issueKey: delivery.issueKey,
        round: evaluated.round,
        boardId: delivery.boardId,
        transitionId: delivery.transitionId,
        status: delivery.transitionStatus,
        commentId: posted.id,
        ...(posted.url ? { commentUrl: posted.url } : {}),
        snapshots: evaluated.snapshots,
        summary: evaluated.summaryData,
        ...(evaluated.model ? { model: evaluated.model } : {}),
        ...(evaluated.costUsd !== undefined ? { costUsd: evaluated.costUsd } : {}),
        createdAt: finishedAt,
      })

      await store.finishDelivery(delivery.id, {
        status: 'posted',
        finishedAt,
        round: evaluated.round,
        repos: evaluated.repos.map((r) => `${r.forge}:${r.path}`),
        commentId: posted.id,
        ...(posted.url ? { commentUrl: posted.url } : {}),
        ...(evaluated.model ? { model: evaluated.model } : {}),
        ...(evaluated.costUsd !== undefined ? { costUsd: evaluated.costUsd } : {}),
        issueTitle: evaluated.issueTitle,
        ...(evaluated.issueUrl ? { issueUrl: evaluated.issueUrl } : {}),
      })
    } catch (error) {
      const errText = messageOf(error)
      const finishedAt = deps.now()
      if (delivery.attempts < MAX_ATTEMPTS) {
        await store.finishDelivery(delivery.id, {
          status: 'pending',
          runAfter: new Date(finishedAt.getTime() + RETRY_BACKOFF_MS).toISOString(),
          error: errText,
        })
      } else {
        await store.finishDelivery(delivery.id, {
          status: 'failed',
          finishedAt: finishedAt.toISOString(),
          error: errText,
        })
      }
    }
  }

  const processDueDeliveries = async (): Promise<number> => {
    const now = deps.now()
    const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString()
    const claimed = await jiraStore().claimDeliveries(holder, now.toISOString(), leaseUntil, 5)
    for (const delivery of claimed) {
      // oxlint-disable-next-line no-await-in-loop -- sequential processing bounds LLM and Jira concurrency
      await processOneDelivery(delivery)
    }
    return claimed.length
  }

  const pollActiveBoards = async (): Promise<{ polled: number; enqueued: number }> => {
    const defaults = await readStoredDefaults()
    const { active } = await activeCredentialOf(defaults)
    if (!active) return { polled: 0, enqueued: 0 }
    const store = jiraStore()
    const boards = (await store.listBoards(active.stored.id)).filter(
      (b) => b.enabled && b.testingStatuses.length > 0,
    )
    if (!boards.length) return { polled: 0, enqueued: 0 }

    const now = deps.now()
    const dueBoards = boards.filter((b) => {
      const key = `${b.credentialId}:${b.boardId}`
      const last = lastBoardPoll.get(key) ?? 0
      return now.getTime() - last >= POLL_INTERVAL_SECONDS * 1000
    })
    if (!dueBoards.length) return { polled: 0, enqueued: 0 }

    let client: JiraClient
    try {
      client = await openClient(active.stored)
    } catch {
      return { polled: 0, enqueued: 0 }
    }

    let polled = 0
    let enqueued = 0

    for (const board of dueBoards) {
      const pollStarted = deps.now()
      lastBoardPoll.set(`${board.credentialId}:${board.boardId}`, pollStarted.getTime())
      polled += 1
      const since = board.cursorAt ?? board.activatedAt ?? board.updatedAt
      const baselineMs = Date.parse(board.activatedAt ?? board.updatedAt)
      const matchesTesting = statusMatcher(board)

      try {
        // oxlint-disable-next-line no-await-in-loop -- sequential board polling respects Jira rate limits
        const issues = await client.listBoardIssues(board.boardId, {
          statusIds: board.testingStatuses,
          updatedSince: since,
          limit: 50,
          ...(board.projectKey ? { projectKey: board.projectKey } : {}),
        })

        for (const issue of issues) {
          // oxlint-disable-next-line no-await-in-loop
          const transitions = await client.issueTransitions(issue.key)
          const qualifying = transitions.filter((tr) => {
            const atMs = Date.parse(tr.at)
            if (Number.isFinite(baselineMs) && atMs < baselineMs) return false
            const intoTesting = matchesTesting(tr.toId, tr.toName)
            const wasInTesting = matchesTesting(tr.fromId, tr.fromName)
            return intoTesting && !wasInTesting
          })
          const newest = qualifying.at(-1)
          if (!newest) continue

          const runAfter = new Date(
            Math.max(pollStarted.getTime(), Date.parse(newest.at) + defaults.settleSeconds * 1000),
          ).toISOString()

          // oxlint-disable-next-line no-await-in-loop
          const added = await store.enqueueDelivery({
            credentialId: board.credentialId,
            boardId: board.boardId,
            issueKey: issue.key,
            issueTitle: issue.title,
            ...(issue.url ? { issueUrl: issue.url } : {}),
            transitionId: newest.id,
            transitionStatus: newest.toName ?? issue.status ?? 'Testing',
            transitionAt: newest.at,
            via: 'poll',
            runAfter,
            repos: [],
            createdAt: pollStarted.toISOString(),
          })
          if (added) enqueued += 1
        }

        const nextBoard: JiraQaBoardRecord = {
          ...board,
          cursorAt: pollStarted.toISOString(),
        }
        delete nextBoard.lastError
        // oxlint-disable-next-line no-await-in-loop
        await store.putBoard(nextBoard)
      } catch (error) {
        // oxlint-disable-next-line no-await-in-loop
        await store.putBoard({
          ...board,
          lastError: messageOf(error),
        })
      }
    }

    return { polled, enqueued }
  }

  return {
    async overview(principal, publicUrl) {
      const [stored, fbLang] = await Promise.all([readStoredDefaults(), fallbackLanguage()])
      const { list, active } = await activeCredentialOf(stored)
      const canWrite = can(principal, 'settings:write', GLOBAL)
      const webhookUrl = await webhookUrlOf(stored, publicUrl)

      if (!active) {
        return {
          credentials: [],
          defaults: publicDefaults(stored),
          fallbackLanguage: fbLang,
          ...(webhookUrl ? { webhookUrl } : {}),
          hasWebhookSecret: Boolean(stored.webhookSecret),
          pollIntervalSeconds: POLL_INTERVAL_SECONDS,
          canWrite,
          totals: {
            boards: 0,
            activeBoards: 0,
            posted30d: 0,
            deltas30d: 0,
            pending: 0,
            failed30d: 0,
          },
        }
      }

      const [probe, boards, { recent }, pending] = await Promise.all([
        probeBot(active.stored),
        jiraStore().listBoards(active.stored.id),
        boardActivityMap(active.stored.id),
        jiraStore().listDeliveries({
          credentialId: active.stored.id,
          status: 'pending',
          limit: 200,
        }),
      ])

      return {
        credentials: list.map((item) => item.summary),
        activeCredential: active.summary,
        ...(probe.bot ? { bot: probe.bot } : {}),
        ...(probe.error ? { botError: probe.error } : {}),
        defaults: publicDefaults(stored),
        fallbackLanguage: fbLang,
        ...(webhookUrl ? { webhookUrl } : {}),
        hasWebhookSecret: Boolean(stored.webhookSecret),
        pollIntervalSeconds: POLL_INTERVAL_SECONDS,
        canWrite,
        totals: {
          boards: boards.length,
          activeBoards: boards.filter((b) => b.enabled).length,
          posted30d: recent.filter((d) => d.status === 'posted').length,
          deltas30d: recent.filter((d) => d.status === 'posted' && (d.round ?? 1) >= 2).length,
          pending: pending.length,
          failed30d: recent.filter((d) => d.status === 'failed').length,
        },
      }
    },

    async updateDefaults(input, principal, publicUrl) {
      const current = await readStoredDefaults()
      const next: StoredDefaults = {
        ...current,
        ...(input.keepEnglishTerms !== undefined
          ? { keepEnglishTerms: input.keepEnglishTerms }
          : {}),
        ...(input.repoScope !== undefined ? { repoScope: input.repoScope } : {}),
        ...(input.settleSeconds !== undefined ? { settleSeconds: input.settleSeconds } : {}),
      }
      if (input.credentialId === null || input.credentialId === '') {
        delete next.credentialId
      } else if (input.credentialId !== undefined) {
        const cred = await deps.store.credentials.get(input.credentialId)
        if (!cred || cred.kind !== JIRA_CREDENTIAL_KIND) {
          throw new JiraNotConfiguredError(`Unknown Jira credential ${input.credentialId}`)
        }
        next.credentialId = input.credentialId
      }
      if (input.defaultLanguage === null || input.defaultLanguage?.trim() === '') {
        delete next.defaultLanguage
      } else if (input.defaultLanguage !== undefined) {
        next.defaultLanguage = input.defaultLanguage.trim()
      }
      await kv.set(DEFAULTS_KEY, next)
      return this.overview(principal, publicUrl)
    },

    async rotateWebhookSecret(publicUrl) {
      const current = await readStoredDefaults()
      const secret = randomBytes(24).toString('base64url')
      const sealed = await deps.vault.seal(secret)
      await kv.set(DEFAULTS_KEY, { ...current, webhookSecret: sealed })
      const root = publicUrl.replace(/\/+$/u, '')
      return {
        webhookUrl: `${root}/api/webhooks/jira/${encodeURIComponent(secret)}`,
        secret,
      }
    },

    async listBoards(principal) {
      const [stored, fbLang] = await Promise.all([readStoredDefaults(), fallbackLanguage()])
      const { active } = await activeCredentialOf(stored)
      const canWrite = can(principal, 'settings:write', GLOBAL)
      if (!active) return { boards: [], canWrite }
      let records = await jiraStore().listBoards(active.stored.id)
      if (records.length === 0) {
        try {
          const refreshed = await this.refreshBoards(principal)
          return refreshed
        } catch {
          records = []
        }
      }
      const { byBoard } = await boardActivityMap(active.stored.id)
      return {
        boards: records.map((rec) =>
          toBoardView(rec, stored, fbLang, byBoard.get(rec.boardId), active.summary.url),
        ),
        canWrite,
      }
    },

    async myActiveProjects(principal, rawDays = 90) {
      const days = Math.min(Math.max(Math.round(rawDays) || 90, 1), 365)
      const stored = await readStoredDefaults()
      const { active } = await activeCredentialOf(stored)
      if (!active) return { projectKeys: [], days, resolved: false }

      const cacheKey = `jira:my-projects:${active.stored.id}:${principal.id}:${days}`
      const cached = z
        .object({
          projectKeys: z.array(z.string()),
          days: z.number(),
          resolved: z.boolean(),
          accountName: z.string().optional(),
        })
        .safeParse(await kv.get(cacheKey))
      if (cached.success) return cached.data

      const inflight = inFlightMyProjects.get(cacheKey)
      if (inflight) return inflight

      const load = (async (): Promise<JiraMyActiveProjects> => {
        const caller = await userJiraServiceFor(deps)
          .resolveCaller(principal)
          .catch(() => undefined)
        if (!caller) return { projectKeys: [], days, resolved: false }

        let searchClient: JiraClient
        let jql: string
        if (caller.mode === 'personal') {
          searchClient = caller.client
          jql = `(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= -${days}d ORDER BY updated DESC`
        } else if (caller.me) {
          searchClient = await openClient(active.stored)
          const userRef =
            caller.flavor === 'cloud' ? caller.me.id : (caller.me.username ?? caller.me.id)
          const safeRef = userRef.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
          jql = `(assignee = "${safeRef}" OR reporter = "${safeRef}") AND updated >= -${days}d ORDER BY updated DESC`
        } else {
          return { projectKeys: [], days, resolved: false }
        }

        const issues = await searchClient.searchIssues(jql, { limit: 100 }).catch(() => [])
        const projectKeys = [
          ...new Set(issues.map((issue) => issue.projectKey).filter(Boolean)),
        ].toSorted()
        const result: JiraMyActiveProjects = {
          projectKeys,
          days,
          resolved: true,
          ...(caller.me?.displayName ? { accountName: caller.me.displayName } : {}),
        }
        await kv.set(cacheKey, result, 600)
        return result
      })()
      inFlightMyProjects.set(cacheKey, load)
      try {
        return await load
      } finally {
        inFlightMyProjects.delete(cacheKey)
      }
    },

    async refreshBoards(principal) {
      const [stored, fbLang] = await Promise.all([readStoredDefaults(), fallbackLanguage()])
      const { active } = await activeCredentialOf(stored)
      if (!active) throw new JiraNotConfiguredError('No Jira credential is configured')
      const client = await openClient(active.stored)
      const remoteBoards = await client.listBoards()
      const store = jiraStore()
      const existing = new Map(
        (await store.listBoards(active.stored.id)).map((b) => [b.boardId, b]),
      )
      const now = deps.now().toISOString()

      for (const remote of remoteBoards) {
        const prev = existing.get(remote.id)
        const merged: JiraQaBoardRecord = prev
          ? {
              ...prev,
              name: remote.name,
              type: remote.type,
              ...(remote.projectKey ? { projectKey: remote.projectKey } : {}),
              ...(remote.projectName ? { projectName: remote.projectName } : {}),
              ...(remote.url ? { url: remote.url } : {}),
            }
          : {
              credentialId: active.stored.id,
              boardId: remote.id,
              name: remote.name,
              type: remote.type,
              ...(remote.projectKey ? { projectKey: remote.projectKey } : {}),
              ...(remote.projectName ? { projectName: remote.projectName } : {}),
              ...(remote.url ? { url: remote.url } : {}),
              enabled: false,
              testingStatuses: [],
              onNoChanges: 'skip',
              readQaComments: true,
              updatedAt: now,
              updatedBy: principal.id,
            }
        // oxlint-disable-next-line no-await-in-loop -- bounded board upserts
        await store.putBoard(merged)
      }

      const [updatedRecords, { byBoard }] = await Promise.all([
        store.listBoards(active.stored.id),
        boardActivityMap(active.stored.id),
      ])
      return {
        boards: updatedRecords.map((rec) =>
          toBoardView(rec, stored, fbLang, byBoard.get(rec.boardId), active.summary.url),
        ),
        canWrite: can(principal, 'settings:write', GLOBAL),
      }
    },

    async boardDetail(boardId, principal) {
      const [stored, fbLang] = await Promise.all([readStoredDefaults(), fallbackLanguage()])
      const { active } = await activeCredentialOf(stored)
      if (!active) throw new JiraNotConfiguredError('No Jira credential is configured')
      const store = jiraStore()
      let record = await store.getBoard(active.stored.id, boardId)
      if (!record) throw new JiraBoardNotFoundError(`Board ${boardId} not found`)

      if (!record.columns) {
        try {
          const client = await openClient(active.stored)
          const cfg = await client.boardConfiguration(
            boardId,
            record.projectKey ? { projectKey: record.projectKey } : undefined,
          )
          record = { ...record, columns: cfg.columns }
          await store.putBoard(record)
        } catch {
          // Keep existing board view if configuration endpoint is unavailable.
        }
      }

      const [{ byBoard }, deliveries] = await Promise.all([
        boardActivityMap(active.stored.id),
        store.listDeliveries({ credentialId: active.stored.id, boardId, limit: 30 }),
      ])

      return {
        board: toBoardView(record, stored, fbLang, byBoard.get(boardId), active.summary.url),
        deliveries,
        canWrite: can(principal, 'settings:write', GLOBAL),
      }
    },

    async updateBoard(boardId, input, principal) {
      const [stored, fbLang] = await Promise.all([readStoredDefaults(), fallbackLanguage()])
      const { active } = await activeCredentialOf(stored)
      if (!active) throw new JiraNotConfiguredError('No Jira credential is configured')
      const store = jiraStore()
      const current = await store.getBoard(active.stored.id, boardId)
      if (!current) throw new JiraBoardNotFoundError(`Board ${boardId} not found`)

      let columns = current.columns
      if (!columns && (input.enabled || input.testingStatuses === undefined)) {
        try {
          const client = await openClient(active.stored)
          columns = (
            await client.boardConfiguration(
              boardId,
              current.projectKey ? { projectKey: current.projectKey } : undefined,
            )
          ).columns
        } catch {
          columns = undefined
        }
      }

      const now = deps.now().toISOString()
      const turningOn = input.enabled === true && !current.enabled
      let testingStatuses = input.testingStatuses ?? current.testingStatuses
      if (turningOn && testingStatuses.length === 0 && columns) {
        testingStatuses = suggestTestingStatuses(columns)
      }

      const next: JiraQaBoardRecord = {
        ...current,
        ...(columns ? { columns } : {}),
        enabled: input.enabled ?? current.enabled,
        ...(turningOn ? { activatedAt: now, cursorAt: now } : {}),
        testingStatuses,
        onNoChanges: input.onNoChanges ?? current.onNoChanges,
        readQaComments: input.readQaComments ?? current.readQaComments,
        updatedAt: now,
        updatedBy: principal.id,
      }

      if (input.language === null || input.language?.trim() === '') {
        delete next.language
      } else if (input.language !== undefined) {
        next.language = input.language.trim()
      }

      if (input.keepEnglishTerms === null) {
        delete next.keepEnglishTerms
      } else if (input.keepEnglishTerms !== undefined) {
        next.keepEnglishTerms = input.keepEnglishTerms
      }

      if (input.instructions === null || input.instructions?.trim() === '') {
        delete next.instructions
      } else if (input.instructions !== undefined) {
        next.instructions = input.instructions.trim()
      }

      await store.putBoard(next)
      const [{ byBoard }, deliveries] = await Promise.all([
        boardActivityMap(active.stored.id),
        store.listDeliveries({ credentialId: active.stored.id, boardId, limit: 30 }),
      ])

      return {
        board: toBoardView(next, stored, fbLang, byBoard.get(boardId)),
        deliveries,
        canWrite: can(principal, 'settings:write', GLOBAL),
      }
    },

    async listDeliveries(filter = {}) {
      const stored = await readStoredDefaults()
      const { active } = await activeCredentialOf(stored)
      if (!active) return { deliveries: [] }
      const deliveries = await jiraStore().listDeliveries({
        ...filter,
        credentialId: active.stored.id,
        limit: filter.limit ?? 50,
      })
      return { deliveries }
    },

    async previewIssue(input, principal, publicUrl) {
      const [stored, fbLang] = await Promise.all([readStoredDefaults(), fallbackLanguage()])
      const { active } = await activeCredentialOf(stored)
      if (!active) throw new JiraNotConfiguredError('No Jira credential is configured')
      const client = await openClient(active.stored)
      const store = jiraStore()
      const board =
        input.boardId !== undefined
          ? await store.getBoard(active.stored.id, input.boardId)
          : undefined
      const key = input.issueKey.trim().toUpperCase()

      const evaluated = await evaluateIssue({
        client,
        credentialId: active.stored.id,
        ...(board ? { board } : {}),
        issueKey: key,
        defaults: stored,
        fbLang,
        interactive: true,
        ...(publicUrl ? { publicUrl } : {}),
      })

      const renderedPreview = evaluated.doc ? renderJiraWiki(evaluated.doc) : ''
      let posted: JiraPreviewResult['posted']

      if (input.post && evaluated.doc && !evaluated.skipped) {
        const now = deps.now().toISOString()
        const transitionId = `manual:${crypto.randomUUID()}`
        const comment = deps.config.dryRun
          ? { id: `dry-run-${evaluated.round}` }
          : await client.postComment(key, evaluated.doc)

        await store.addRound({
          credentialId: active.stored.id,
          issueKey: key,
          round: evaluated.round,
          ...(board ? { boardId: board.boardId } : {}),
          transitionId,
          status: evaluated.issueStatus ?? 'Manual',
          commentId: comment.id,
          ...(comment.url ? { commentUrl: comment.url } : {}),
          snapshots: evaluated.snapshots,
          summary: evaluated.summaryData,
          ...(evaluated.model ? { model: evaluated.model } : {}),
          ...(evaluated.costUsd !== undefined ? { costUsd: evaluated.costUsd } : {}),
          createdAt: now,
        })

        const del = await store.enqueueDelivery({
          credentialId: active.stored.id,
          boardId: board?.boardId ?? 0,
          issueKey: key,
          issueTitle: evaluated.issueTitle,
          ...(evaluated.issueUrl ? { issueUrl: evaluated.issueUrl } : {}),
          transitionId,
          transitionStatus: evaluated.issueStatus ?? 'Manual',
          transitionAt: now,
          via: 'manual',
          runAfter: now,
          repos: evaluated.repos.map((r) => `${r.forge}:${r.path}`),
          createdAt: now,
        })
        if (del) {
          await store.finishDelivery(del.id, {
            status: 'posted',
            finishedAt: now,
            round: evaluated.round,
            repos: evaluated.repos.map((r) => `${r.forge}:${r.path}`),
            commentId: comment.id,
            ...(comment.url ? { commentUrl: comment.url } : {}),
            ...(evaluated.model ? { model: evaluated.model } : {}),
            ...(evaluated.costUsd !== undefined ? { costUsd: evaluated.costUsd } : {}),
          })
        }

        await deps.store.audit.append({
          at: now,
          actor: { id: principal.id, name: principal.name, provider: principal.provider },
          via: 'api',
          action: 'jira.qa_comment_post',
          target: { type: 'jira-issue', id: key },
          outcome: 'ok',
          status: 200,
          details: {
            round: evaluated.round,
            commentId: comment.id,
            repos: evaluated.repos.map((r) => `${r.forge}:${r.path}`),
          },
        })

        posted = {
          commentId: comment.id,
          ...(comment.url ? { commentUrl: comment.url } : {}),
          ...(del ? { deliveryId: del.id } : {}),
        }
      }

      return {
        issueKey: evaluated.issueKey,
        issueTitle: evaluated.issueTitle,
        ...(evaluated.issueStatus ? { issueStatus: evaluated.issueStatus } : {}),
        ...(evaluated.issueUrl ? { issueUrl: evaluated.issueUrl } : {}),
        round: evaluated.round,
        isDelta: evaluated.isDelta,
        skipped: evaluated.skipped,
        ...(evaluated.skipReason ? { skipReason: evaluated.skipReason } : {}),
        language: evaluated.language,
        keepEnglishTerms: evaluated.keepEnglishTerms,
        repos: evaluated.repos,
        unmergedBranches: evaluated.unmergedBranches,
        upgrades: evaluated.upgrades,
        renderedPreview,
        ...(evaluated.model ? { model: evaluated.model } : {}),
        ...(evaluated.costUsd !== undefined ? { costUsd: evaluated.costUsd } : {}),
        ...(posted ? { posted } : {}),
      }
    },

    async handleWebhook(givenSecret, body) {
      const stored = await readStoredDefaults()
      if (!stored.webhookSecret) {
        throw new JiraWebhookAuthError('Jira webhook is not configured')
      }
      const expected = await deps.vault.open(stored.webhookSecret)
      if (!sameSecret(givenSecret, expected)) {
        throw new JiraWebhookAuthError('Invalid Jira webhook secret')
      }
      const parsed = webhookPayloadSchema.safeParse(body)
      if (!parsed.success || !parsed.data.issue) {
        return { enqueued: 0, ignored: 'no issue in payload' }
      }
      const indexer = atlassianIndexerFor(deps)
      if (parsed.data.webhookEvent === 'jira:issue_deleted') {
        deps.onBackground?.(indexer.removeJiraIssue(parsed.data.issue.key).catch(() => undefined))
      } else {
        deps.onBackground?.(
          indexer.indexJiraIssueByKey(parsed.data.issue.key).catch(() => undefined),
        )
      }
      const statusItems = (parsed.data.changelog?.items ?? []).filter(
        (item) => item.fieldId === 'status' || item.field?.toLowerCase() === 'status',
      )
      if (!statusItems.length) {
        return { enqueued: 0, ignored: 'no status transition in changelog' }
      }

      const { active } = await activeCredentialOf(stored)
      if (!active) return { enqueued: 0, ignored: 'no active Jira credential' }

      const issueKey = parsed.data.issue.key
      const projectPrefix = issueKey.slice(0, issueKey.lastIndexOf('-'))
      const boards = (await jiraStore().listBoards(active.stored.id)).filter(
        (b) =>
          b.enabled &&
          b.testingStatuses.length > 0 &&
          (!b.projectKey || b.projectKey === projectPrefix),
      )

      const now = deps.now()
      const transitionId = String(
        parsed.data.changelog?.id ?? `${now.toISOString()}:${statusItems[0]?.to ?? ''}`,
      )
      let enqueued = 0

      for (const board of boards) {
        const matches = statusMatcher(board)
        const item = statusItems.find(
          (i) => matches(i.to, i.toString) && !matches(i.from, i.fromString),
        )
        if (!item) continue
        const runAfter = new Date(now.getTime() + stored.settleSeconds * 1000).toISOString()
        // oxlint-disable-next-line no-await-in-loop -- deduplicated per issueKey + transitionId
        const added = await jiraStore().enqueueDelivery({
          credentialId: active.stored.id,
          boardId: board.boardId,
          issueKey,
          ...(parsed.data.issue.fields?.summary
            ? { issueTitle: parsed.data.issue.fields.summary }
            : {}),
          transitionId,
          transitionStatus: item.toString ?? parsed.data.issue.fields?.status?.name ?? 'Testing',
          transitionAt: now.toISOString(),
          via: 'webhook',
          runAfter,
          repos: [],
          createdAt: now.toISOString(),
        })
        if (added) enqueued += 1
      }

      if (enqueued > 0 && stored.settleSeconds === 0) {
        deps.onBackground?.(processDueDeliveries().then(() => undefined))
      }

      return enqueued > 0 ? { enqueued } : { enqueued: 0, ignored: 'no matching active board' }
    },

    async credentialAccount(credentialId) {
      const cred = await loadJiraCredential(credentialId)
      const meta = jiraMetaOf(cred)
      const client = await openClient(cred)
      const user = await client.currentUser()
      botCache = {
        credentialId: cred.id,
        updatedAt: cred.updatedAt,
        at: deps.now().getTime(),
        bot: user,
      }
      return {
        credentialId: cred.id,
        flavor: meta.flavor,
        siteUrl: meta.siteUrl,
        account: formatBotAccount(cred.id, user, meta),
        canSetAvatar: meta.canSetAvatar,
        manageAvatarUrl: meta.manageAvatarUrl,
      }
    },

    async credentialAvatar(credentialId) {
      const cred = await loadJiraCredential(credentialId)
      const client = await openClient(cred)
      return client.fetchCurrentUserAvatar?.()
    },

    async setCredentialAvatar(credentialId, input) {
      const cred = await loadJiraCredential(credentialId)
      const client = await openClient(cred)
      if (!client.setCurrentUserAvatar) {
        throw new JiraNotConfiguredError('This Jira client does not support uploading avatars')
      }
      await client.setCurrentUserAvatar(input)
      botCache = undefined
      return this.credentialAccount(credentialId)
    },

    async sweep() {
      const { polled, enqueued } = await pollActiveBoards()
      const processed = await processDueDeliveries()
      return { polled, enqueued, processed }
    },
  }
}

const services = new WeakMap<ServerDeps, JiraQaService>()

/** Singleton `JiraQaService` of a server instance. */
export function jiraQaServiceFor(deps: ServerDeps): JiraQaService {
  let service = services.get(deps)
  if (!service) {
    service = createJiraQaService(deps)
    services.set(deps, service)
  }
  return service
}

/** Periodic leader duty polling active Jira boards and processing due QA comment deliveries. */
export function jiraQaDuty(deps: ServerDeps, log?: (line: string) => void): LeaderDuty {
  return periodicDuty('jira qa', () => jiraQaServiceFor(deps).sweep(), {
    intervalMs: SWEEP_INTERVAL_MS,
    ...(log ? { log } : {}),
  })
}
