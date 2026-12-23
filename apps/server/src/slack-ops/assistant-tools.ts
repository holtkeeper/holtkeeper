import { type Scope } from '@holtkeeper/access'
import { patternMatches } from '@holtkeeper/access/paths'
import { redactText } from '@holtkeeper/agent'
import { type RegistryTool } from '@holtkeeper/agent-tools'
import { defineTool } from '@holtkeeper/agent-tools'
import type { SlackOpsProgressEvent } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { JiraApiError } from '@holtkeeper/issues-jira'
import { z } from 'zod'

import { embedQuery } from '../atlassian-index/embeddings.ts'
import { confluenceImageText, pendingImageRefs } from '../atlassian-index/image-text.ts'
import { atlassianIndexerFor } from '../atlassian-index/indexer.ts'
import { type ServerDeps, parseRepo } from '../context.ts'
import { userJiraServiceFor } from '../jira-qa/user-connection.ts'
import { type FleetLibraryUses, fleetLibraryUses } from '../libraries.ts'
import { repoSnapshotIndexerFor } from '../repo-snapshots/indexer.ts'
import { type SlackActor } from './executor.ts'
import { type InspectedRepo, inspectDeployedVersions, inspectScopedRepos } from './inspector.ts'
import { type SlackJiraIssueDraft, type SlackThreadState } from './proposals.ts'

const MAX_ENV_INSPECT_REPOS = 40
const ENV_CONCURRENCY = 6
const DEFAULT_PRIORITIES = ['Highest', 'High', 'Medium', 'Low', 'Lowest']
const DEFAULT_TYPES = ['Bug', 'Task', 'Story']
const PASSAGE_JIRA_CHARS = 900
const PASSAGE_CONF_CHARS = 1400
const READ_BUDGET_CHARS = 100_000
const REPO_FILE_BUDGET_CHARS = 60_000

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}\n[truncated ${text.length - max} chars]` : text

const passagesOut = (
  passages: readonly { heading?: string; text: string }[] | undefined,
  fallback: string,
  max: number,
): { heading?: string; text: string }[] =>
  passages?.length
    ? passages.map((p) => ({
        ...(p.heading ? { heading: p.heading } : {}),
        text: clip(p.text, max),
      }))
    : fallback.trim()
      ? [{ text: clip(fallback, max) }]
      : []

const confluencePageIdOf = (ref: string): string | undefined => {
  if (/^\d+$/u.test(ref)) return ref
  return /\/pages\/(\d+)/u.exec(ref)?.[1] ?? /[?&]pageId=(\d+)/u.exec(ref)?.[1]
}

const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const idx = next++
      // oxlint-disable-next-line no-await-in-loop -- bounded parallel inspection
      results[idx] = await fn(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const normalize = (value: string) => value.trim().toLowerCase()

const envMatches = (envName: string, query: string | undefined): boolean => {
  if (!query) return true
  const q = normalize(query)
  const e = normalize(envName)
  if (e === q || e.includes(q) || q.includes(e)) return true
  if (q === 'production' && e === 'prod') return true
  if (q === 'pre-prod' && e === 'preprod') return true
  if (q === 'cert' && e.startsWith('cert')) return true
  return false
}

const packageMatches = (pkgName: string, queries: readonly string[]): boolean => {
  const lower = pkgName.toLowerCase()
  return queries.some((raw) => {
    const q = raw.trim().toLowerCase()
    if (!q) return false
    if (lower === q || lower.includes(q)) return true
    const parts = q.split(/[\s./@_-]+/u).filter((p) => p.length >= 2)
    return parts.length > 0 && parts.every((p) => lower.includes(p))
  })
}

const NON_SERVICE_PATH_RE =
  /(?:^|\/)(?:libs?|mocks?|deploy-for-qa)(?:\/|$)|-(?:libs?|mock|common)$/iu

const rankRepoMatch = (
  repo: InspectedRepo,
  queries: readonly string[],
  preferred = false,
): number => {
  const lowerPath = repo.path.toLowerCase()
  const lowerRepo = repo.repo.toLowerCase()
  const segments = lowerPath.split('/')
  const exactSegment = queries.some((raw) => {
    const q = raw.trim().toLowerCase()
    if (!q) return false
    if (lowerPath === q || lowerRepo === q || lowerPath.startsWith(`${q}/`)) return true
    if (q.includes('/')) {
      return lowerPath.includes(`/${q}/`) || lowerPath.endsWith(`/${q}`)
    }
    return segments.includes(q) || repo.aliases.some((a) => a.toLowerCase() === q)
  })
  const nonService = NON_SERVICE_PATH_RE.test(lowerPath)
  return (preferred ? -4 : 0) + (exactSegment ? 0 : 2) + (nonService ? 1 : 0)
}

const repoMatchesScope = (scope: Scope | undefined, forge: string, path: string): boolean => {
  if (!scope || scope.all || !scope.repos?.length) return false
  return scope.repos.some((pattern) => patternMatches(pattern, forge, path))
}

const listMergedAccessibleProjects = async (resolved: {
  client: { listAccessibleProjects(): Promise<{ key: string; name: string }[]> }
  botClient: { listAccessibleProjects(): Promise<{ key: string; name: string }[]> }
}): Promise<{ key: string; name: string }[]> => {
  const [primary, botList] = await Promise.all([
    resolved.client.listAccessibleProjects().catch(() => []),
    resolved.botClient !== resolved.client
      ? resolved.botClient.listAccessibleProjects().catch(() => [])
      : Promise.resolve([]),
  ])
  const byKey = new Map<string, { key: string; name: string }>()
  for (const item of [...primary, ...botList]) {
    const k = item.key.toUpperCase()
    if (!byKey.has(k)) byKey.set(k, { key: k, name: item.name })
  }
  return [...byKey.values()]
}

const getCreateMetaWithFallback = async (
  resolved: {
    client: {
      getCreateMeta: (
        projectKey: string,
        issueType?: string,
      ) => ReturnType<
        NonNullable<
          Awaited<ReturnType<ReturnType<typeof userJiraServiceFor>['resolveSlackJiraActor']>>
        >['client']['getCreateMeta']
      >
    }
    botClient: {
      getCreateMeta: (
        projectKey: string,
        issueType?: string,
      ) => ReturnType<
        NonNullable<
          Awaited<ReturnType<ReturnType<typeof userJiraServiceFor>['resolveSlackJiraActor']>>
        >['client']['getCreateMeta']
      >
    }
  },
  projectKey: string,
  issueType?: string,
) => {
  const primary = await resolved.client.getCreateMeta(projectKey, issueType).catch(() => undefined)
  if (primary?.issueTypes.length || resolved.botClient === resolved.client) return primary
  return resolved.botClient.getCreateMeta(projectKey, issueType).catch(() => primary)
}

export async function refreshDraftMetaForProject(
  deps: ServerDeps,
  draft: SlackJiraIssueDraft,
  actor: SlackActor,
): Promise<SlackJiraIssueDraft> {
  const userJira = userJiraServiceFor(deps)
  const resolved = await userJira
    .resolveSlackJiraActor({
      ...(actor.email ? { email: actor.email } : {}),
      displayName: actor.name,
      ...(actor.principal ? { principal: actor.principal } : {}),
    })
    .catch(() => undefined)
  if (!resolved) return draft
  const meta = await getCreateMetaWithFallback(resolved, draft.projectKey, draft.issueType)
  const typeMeta =
    meta?.issueTypes.find((t) => t.name.toLowerCase() === draft.issueType.toLowerCase()) ??
    meta?.issueTypes[0]
  const priorityField = typeMeta?.fields.find((f) => f.id === 'priority' || f.system === 'priority')
  const availableTypes = meta?.issueTypes.length
    ? meta.issueTypes.map((t) => ({ value: t.name, label: t.name }))
    : draft.availableTypes
  const availablePriorities = priorityField?.options?.length
    ? priorityField.options.map((o) => ({ value: o.value, label: o.value }))
    : draft.availablePriorities
  const missingRequiredFields = computeMissingRequiredFields(typeMeta?.fields ?? [], draft)
  return {
    ...draft,
    availableTypes,
    availablePriorities,
    missingRequiredFields,
  }
}

function computeMissingRequiredFields(
  fields: readonly { id: string; name: string; required: boolean; system?: string }[],
  draft: Pick<
    SlackJiraIssueDraft,
    'summary' | 'description' | 'priority' | 'components' | 'labels' | 'parentKey' | 'customFields'
  >,
): string[] {
  const missing: string[] = []
  for (const field of fields) {
    if (!field.required) continue
    const id = field.id
    if (id === 'summary' || id === 'reporter' || id === 'project' || id === 'issuetype') continue
    if (id === 'description' && draft.description.trim()) continue
    if (id === 'priority' && draft.priority) continue
    if (id === 'components' && draft.components.length > 0) continue
    if (id === 'labels' && draft.labels.length > 0) continue
    if (id === 'parent' && draft.parentKey) continue
    if (id in draft.customFields || field.name in draft.customFields) continue
    missing.push(field.name)
  }
  return missing
}

const formatRequesterTag = (
  draft: Pick<
    SlackJiraIssueDraft,
    | 'requestedByName'
    | 'requestedByEmail'
    | 'requestedBySlackId'
    | 'reporterAccountId'
    | 'reporterDisplayName'
  >,
  person?: { id?: string; displayName?: string },
): string => {
  const accountId = draft.reporterAccountId ?? person?.id
  const displayName = draft.reporterDisplayName ?? person?.displayName ?? draft.requestedByName
  const emailPart = draft.requestedByEmail ? ` (${draft.requestedByEmail})` : ''
  if (accountId) {
    const safeName = displayName.replaceAll(/[\]|]/gu, '').trim() || accountId
    return `[~accountid:${accountId}|${safeName}]${emailPart}`
  }
  const slackPart =
    !draft.requestedByEmail && draft.requestedBySlackId
      ? ` (Slack ${draft.requestedBySlackId})`
      : ''
  return `${draft.requestedByName}${emailPart}${slackPart}`
}

const buildIssueDescription = (
  draft: SlackJiraIssueDraft,
  mode: 'personal' | 'bot-on-behalf' = draft.reporterMode,
  person?: { id?: string; displayName?: string },
): string => {
  const parts = [draft.description.trim()].filter(Boolean)
  const footer: string[] = []
  if (mode === 'bot-on-behalf') {
    footer.push(`Requested by: ${formatRequesterTag(draft, person)}`)
  }
  if (draft.slackPermalink) footer.push(`Slack source: ${draft.slackPermalink}`)
  if (footer.length) parts.push(footer.join('\n'))
  return parts.join('\n\n')
}

const isPermissionOrFieldError = (error: unknown): boolean => {
  if (error instanceof JiraApiError) {
    return (
      error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404
    )
  }
  const msg = error instanceof Error ? error.message : String(error)
  return /\b(?:400|401|403|404)\b|permission|forbidden|unauthorized|reporter/iu.test(msg)
}

export async function executeJiraDraftCreation(
  deps: ServerDeps,
  draft: SlackJiraIssueDraft,
  actor: SlackActor,
): Promise<{ key: string; url?: string; reporterMode: 'personal' | 'bot-on-behalf' }> {
  const userJira = userJiraServiceFor(deps)
  const resolved = await userJira.resolveSlackJiraActor({
    ...(draft.requestedByEmail
      ? { email: draft.requestedByEmail }
      : actor.email
        ? { email: actor.email }
        : {}),
    displayName: draft.requestedByName || actor.name,
    ...(actor.principal ? { principal: actor.principal } : {}),
  })
  if (!resolved) {
    throw new Error('Jira integration is not configured in Holtkeeper yet.')
  }

  const baseFields = {
    projectKey: draft.projectKey,
    type: draft.issueType,
    summary: draft.summary,
    ...(draft.assigneeId ? { assigneeId: draft.assigneeId } : {}),
    ...(draft.priority ? { priority: draft.priority } : {}),
    ...(draft.labels.length ? { labels: draft.labels } : {}),
    ...(draft.components.length ? { components: draft.components } : {}),
    ...(draft.parentKey ? { parentKey: draft.parentKey } : {}),
    ...(Object.keys(draft.customFields).length ? { fields: draft.customFields } : {}),
  }

  const createViaBot = async () => {
    const description = buildIssueDescription(draft, 'bot-on-behalf', resolved.person)
    const reporterId = draft.reporterAccountId ?? resolved.person?.id
    if (reporterId) {
      try {
        return await resolved.botClient.createIssue({
          ...baseFields,
          description,
          reporterId,
        })
      } catch (err) {
        if (!isPermissionOrFieldError(err)) throw err
      }
    }
    return resolved.botClient.createIssue({
      ...baseFields,
      description,
    })
  }

  let created: { key: string; url?: string }
  let effectiveMode: 'personal' | 'bot-on-behalf' = resolved.mode

  if (resolved.mode === 'personal') {
    try {
      created = await resolved.client.createIssue({
        ...baseFields,
        description: buildIssueDescription(draft, 'personal', resolved.person),
      })
    } catch (err) {
      if (resolved.botClient !== resolved.client && isPermissionOrFieldError(err)) {
        created = await createViaBot()
        effectiveMode = 'bot-on-behalf'
      } else {
        throw err
      }
    }
  } else {
    created = await createViaBot()
    effectiveMode = 'bot-on-behalf'
  }

  deps.onBackground?.(
    atlassianIndexerFor(deps)
      .indexJiraIssueByKey(created.key)
      .catch(() => undefined),
  )
  return {
    key: created.key,
    ...(created.url ? { url: created.url } : {}),
    reporterMode: effectiveMode,
  }
}

export interface AssistantToolsContext {
  deps: ServerDeps
  channelId: string
  channelScope?: Scope
  channelBoardIds?: readonly number[]
  actor: SlackActor
  state: SlackThreadState
  slackPermalink?: string
  dryRun: boolean
  onProgress?: (event: SlackOpsProgressEvent) => void
  onDraftCreated: (draft: SlackJiraIssueDraft) => void
  onAction: (action: Record<string, unknown>) => void
  onRepoTouched: (repo: string) => void
}

const GENERIC_REPO_SEGMENTS = new Set([
  'src',
  'app',
  'apps',
  'pkg',
  'pkgs',
  'lib',
  'libs',
  'packages',
  'services',
  'service',
  'frontend',
  'backend',
  'common',
  'shared',
  'monorepo',
  'game-frontend',
  'game-backend',
  'dealer-frontend',
  'dealer-backend',
  'bet-service',
])

export function createAssistantTools(ctx: AssistantToolsContext): RegistryTool[] {
  const {
    deps,
    channelId,
    channelScope,
    channelBoardIds,
    actor,
    state,
    slackPermalink,
    dryRun,
    onProgress,
  } = ctx
  const userJira = userJiraServiceFor(deps)

  const isPreferredRepo = (forge: string, path: string): boolean =>
    repoMatchesScope(channelScope, forge, path)

  const isPreferredRepoKey = (repoKeyStr: string): boolean => {
    const colon = repoKeyStr.indexOf(':')
    if (colon <= 0) return false
    return isPreferredRepo(repoKeyStr.slice(0, colon), repoKeyStr.slice(colon + 1))
  }

  let priorityContextPromise:
    | Promise<{
        preferredProjectKeys: Set<string>
        preferredProjectList: string[]
        productHints: string[]
      }>
    | undefined
  const getChannelPriorityContext = () => {
    priorityContextPromise ??= (async () => {
      const boards = await (deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]))
      const boardIdSet = new Set(channelBoardIds ?? [])
      const preferredProjectList: string[] = []
      const preferredProjectKeys = new Set<string>()
      const hints = new Set<string>()

      for (const id of channelBoardIds ?? []) {
        const board = boards.find((b) => b.boardId === id)
        if (!board) continue
        if (board.projectKey) {
          const upper = board.projectKey.toUpperCase()
          if (!preferredProjectKeys.has(upper)) {
            preferredProjectKeys.add(upper)
            preferredProjectList.push(upper)
          }
          hints.add(board.projectKey.toLowerCase())
        }
        const rawName = (board.projectName ?? board.name).replace(/\([^)]*\)/gu, '').trim()
        if (rawName.length >= 3) hints.add(rawName.toLowerCase())
      }

      for (const b of boards) {
        if (boardIdSet.has(b.boardId) && b.name.trim().length >= 3) {
          const cleaned = b.name
            .replace(/\s+board$/iu, '')
            .replace(/\([^)]*\)/gu, '')
            .trim()
          if (cleaned.length >= 3) hints.add(cleaned.toLowerCase())
        }
      }

      for (const rawPattern of channelScope?.repos ?? []) {
        const colon = rawPattern.indexOf(':')
        const pathPart = (colon > 0 ? rawPattern.slice(colon + 1) : rawPattern).replace(
          /\/?\*+$/u,
          '',
        )
        const segments = pathPart
          .split('/')
          .map((s) => s.replaceAll('*', '').trim().toLowerCase())
          .filter((s) => s.length >= 3 && !GENERIC_REPO_SEGMENTS.has(s))
        for (const seg of segments.slice(1)) hints.add(seg)
        if (segments.length === 1 && segments[0]) hints.add(segments[0])
      }

      return {
        preferredProjectKeys,
        preferredProjectList,
        productHints: [...hints],
      }
    })()
    return priorityContextPromise
  }

  let knownReposPromise: Promise<InspectedRepo[]> | undefined
  const allKnownRepos = (): Promise<InspectedRepo[]> => {
    knownReposPromise ??= inspectScopedRepos(deps, {
      scope: { all: true },
      channelId,
      includeLiveForge: false,
      limit: 2000,
    })
    return knownReposPromise
  }

  let fleetPromise: Promise<FleetLibraryUses | undefined> | undefined
  const cachedFleetUses = (): Promise<FleetLibraryUses | undefined> => {
    fleetPromise ??= fleetLibraryUses(deps.store.analyses).catch(() => undefined)
    return fleetPromise
  }

  let channelMemoriesPromise:
    | Promise<Awaited<ReturnType<NonNullable<typeof deps.store.slackOps>['listMemories']>>>
    | undefined
  const listChannelMemories = async () => {
    if (!deps.store.slackOps) return []
    channelMemoriesPromise ??= deps.store.slackOps.listMemories({ channelId }).catch(() => [])
    return channelMemoriesPromise
  }

  const expandRepoQueries = async (repoQuery: string | undefined): Promise<string[]> => {
    const raw = repoQuery?.trim()
    if (!raw) return []
    const terms = new Set<string>([raw.toLowerCase()])
    const memories = await listChannelMemories()
    for (const mem of memories) {
      if (mem.kind !== 'alias') continue
      const k = mem.key.toLowerCase()
      const v = mem.value.toLowerCase()
      if (raw.toLowerCase().includes(k) || k.includes(raw.toLowerCase())) {
        terms.add(v)
        if (mem.repo) terms.add(mem.repo.toLowerCase())
      }
    }
    return [...terms]
  }

  const expandPackageQueries = async (packageQuery: string): Promise<string[]> => {
    const raw = packageQuery.trim().toLowerCase()
    const terms = new Set<string>([raw])
    const memories = await listChannelMemories()
    for (const mem of memories) {
      if (mem.kind !== 'alias') continue
      const k = mem.key.toLowerCase()
      if (raw.includes(k) || k.includes(raw)) terms.add(mem.value.toLowerCase())
    }
    return [...terms]
  }

  const matchKnownRepos = async (repoQueries: readonly string[]): Promise<InspectedRepo[]> => {
    if (!repoQueries.length) return []
    const repos = await allKnownRepos()
    return repos
      .filter((r) => {
        const p = r.path.toLowerCase()
        const k = r.repo.toLowerCase()
        return repoQueries.some(
          (q) =>
            p.includes(q) ||
            k.includes(q) ||
            r.shortName.toLowerCase().includes(q) ||
            r.packages.some((pkg) => pkg.toLowerCase().includes(q)) ||
            r.aliases.some((a) => a.toLowerCase().includes(q) || q.includes(a.toLowerCase())),
        )
      })
      .toSorted(
        (a, b) =>
          rankRepoMatch(a, repoQueries, isPreferredRepo(a.forge, a.path)) -
            rankRepoMatch(b, repoQueries, isPreferredRepo(b.forge, b.path)) ||
          a.path.localeCompare(b.path),
      )
  }

  const resolveForgeRepo = async (
    rawRepo: string,
  ): Promise<
    | { ok: true; repoKey: string; forgeName: string; path: string; defaultBranch?: string }
    | { ok: false; error: string }
  > => {
    const cleaned = rawRepo.trim().replace(/^\/+|\/+$/gu, '')
    const colon = cleaned.indexOf(':')
    if (colon > 0) {
      const forgeId = cleaned.slice(0, colon)
      const repoPath = cleaned.slice(colon + 1).replace(/^\/+|\/+$/gu, '')
      if (repoPath && deps.config.forges[forgeId]) {
        const forge = deps.config.forges[forgeId]?.create()
        const meta = await forge?.getRepository(repoPath).catch(() => undefined)
        return {
          ok: true,
          repoKey: `${forgeId}:${meta?.path ?? repoPath}`,
          forgeName: forgeId,
          path: meta?.path ?? repoPath,
          ...(meta?.defaultBranch ? { defaultBranch: meta.defaultBranch } : {}),
        }
      }
    }
    const repos = await allKnownRepos()
    const exact = repos.find(
      (r) =>
        r.repo.toLowerCase() === cleaned.toLowerCase() ||
        r.path.toLowerCase() === cleaned.toLowerCase(),
    )
    if (exact) {
      return {
        ok: true,
        repoKey: exact.repo,
        forgeName: exact.forge,
        path: exact.path,
        defaultBranch: exact.targetBranch,
      }
    }
    const suffixMatches = repos.filter(
      (r) =>
        r.path.toLowerCase().endsWith(`/${cleaned.toLowerCase()}`) ||
        r.shortName.toLowerCase() === cleaned.toLowerCase(),
    )
    if (suffixMatches.length === 1) {
      const hit = suffixMatches[0]!
      return {
        ok: true,
        repoKey: hit.repo,
        forgeName: hit.forge,
        path: hit.path,
        defaultBranch: hit.targetBranch,
      }
    }
    if (suffixMatches.length > 1) {
      const preferredMatches = suffixMatches.filter((r) => isPreferredRepo(r.forge, r.path))
      if (preferredMatches.length === 1) {
        const hit = preferredMatches[0]!
        return {
          ok: true,
          repoKey: hit.repo,
          forgeName: hit.forge,
          path: hit.path,
          defaultBranch: hit.targetBranch,
        }
      }
      const ordered = [
        ...preferredMatches,
        ...suffixMatches.filter((r) => !isPreferredRepo(r.forge, r.path)),
      ]
      return {
        ok: false,
        error: `Ambiguous repository "${cleaned}". Candidates: ${ordered
          .slice(0, 12)
          .map((r) => r.path)
          .join(', ')}`,
      }
    }
    if (cleaned.includes('/')) {
      for (const [forgeName, forgeDef] of Object.entries(deps.config.forges)) {
        const forge = forgeDef.create()
        // oxlint-disable-next-line no-await-in-loop -- usually 1 configured forge
        const meta = await forge.getRepository(cleaned).catch(() => undefined)
        if (meta) {
          return {
            ok: true,
            repoKey: `${forgeName}:${meta.path}`,
            forgeName,
            path: meta.path,
            defaultBranch: meta.defaultBranch,
          }
        }
      }
    }
    return {
      ok: false,
      error: `Unknown repository "${cleaned}". Call resolve_fleet_entities first to find the exact repository path.`,
    }
  }

  return [
    defineTool({
      name: 'search_jira_knowledge',
      description:
        'Hybrid (keyword + word-form + semantic) search over indexed Jira issues (descriptions and comments). Call ONLY when the user explicitly asks about Jira tasks, bugs, tickets, incidents, assignees, task/sprint status, release tasks, whether an issue was reported or fixed, or names an issue key/project. Do NOT call this tool for general documentation, architecture, specification, state-machine, game logic, or environment URL questions — use search_confluence_knowledge and read_confluence_pages instead.',
      input: z.object({
        queries: z.array(z.string().min(1)).min(1).max(8),
        projectKeys: z.array(z.string().min(1)).optional(),
        excludeProjectKeys: z.array(z.string().min(1)).optional(),
        statusCategories: z.array(z.enum(['todo', 'in_progress', 'done'])).optional(),
        issueTypes: z.array(z.string().min(1)).optional(),
        limit: z.number().int().min(1).max(40).optional(),
      }),
      run: async ({
        queries,
        projectKeys,
        excludeProjectKeys,
        statusCategories,
        issueTypes,
        limit,
      }) => {
        onProgress?.({ phase: 'tool', label: 'Searching Jira knowledge index…' })
        const idx = deps.store.atlassianIndex
        const take = limit ?? 10
        const { preferredProjectKeys, preferredProjectList } = await getChannelPriorityContext()
        const applyProjectPriority = !projectKeys?.length && preferredProjectList.length > 0
        if (idx) {
          const stats = await idx.stats()
          if (stats.jiraIssues > 0) {
            const vec = await embedQuery(deps, queries.join('\n')).catch(() => undefined)
            const [globalHits, preferredHits] = await Promise.all([
              idx.searchJiraIssues({
                queries,
                ...(vec ? { queryEmbedding: vec } : {}),
                ...(projectKeys?.length ? { projectKeys } : {}),
                ...(excludeProjectKeys?.length ? { excludeProjectKeys } : {}),
                ...(statusCategories?.length ? { statusCategories } : {}),
                ...(issueTypes?.length ? { issueTypes } : {}),
                limit: applyProjectPriority ? Math.max(take * 2, 24) : take,
              }),
              applyProjectPriority
                ? idx.searchJiraIssues({
                    queries,
                    ...(vec ? { queryEmbedding: vec } : {}),
                    projectKeys: preferredProjectList.filter(
                      (k) => !(excludeProjectKeys ?? []).some((ex) => ex.toUpperCase() === k),
                    ),
                    ...(statusCategories?.length ? { statusCategories } : {}),
                    ...(issueTypes?.length ? { issueTypes } : {}),
                    limit: take,
                  })
                : Promise.resolve([]),
            ])
            const mergedByKey = new Map<string, (typeof globalHits)[number]>()
            for (const item of [...preferredHits, ...globalHits]) {
              const boost =
                applyProjectPriority &&
                preferredProjectKeys.has(item.issue.projectKey.toUpperCase())
                  ? 0.035
                  : 0
              const boostedScore = item.score + boost
              const prev = mergedByKey.get(item.issue.issueKey)
              if (!prev || boostedScore > prev.score) {
                mergedByKey.set(item.issue.issueKey, { ...item, score: boostedScore })
              }
            }
            const hits = [...mergedByKey.values()]
              .toSorted((a, b) => b.score - a.score)
              .slice(0, take)
            return JSON.stringify(
              {
                source: 'index',
                count: hits.length,
                ...(applyProjectPriority ? { prioritizedProjects: preferredProjectList } : {}),
                issues: hits.map(({ issue, score, passages }) => ({
                  key: issue.issueKey,
                  projectKey: issue.projectKey,
                  ...(issue.projectName ? { projectName: issue.projectName } : {}),
                  type: issue.issueType,
                  status: issue.status,
                  statusCategory: issue.statusCategory,
                  priority: issue.priority,
                  summary: issue.summary,
                  url: issue.url,
                  ...(issue.parentKey ? { parentKey: issue.parentKey } : {}),
                  ...(issue.assigneeName ? { assignee: issue.assigneeName } : {}),
                  labels: issue.labels,
                  components: issue.components,
                  passages: passagesOut(passages, issue.bodyText, PASSAGE_JIRA_CHARS),
                  updatedAt: issue.issueUpdatedAt ?? issue.indexedAt,
                  score: Number(score.toFixed(4)),
                })),
              },
              null,
              2,
            )
          }
        }
        const global = await userJira.resolveGlobalJiraClient().catch(() => undefined)
        if (!global) return 'Jira is not configured or indexed yet.'
        const textClause = queries
          .slice(0, 4)
          .map((q) => `text ~ "${q.replaceAll('"', '\\"')}"`)
          .join(' OR ')
        const parts = [`(${textClause})`]
        if (projectKeys?.length) parts.push(`project in (${projectKeys.join(', ')})`)
        if (excludeProjectKeys?.length)
          parts.push(`project not in (${excludeProjectKeys.join(', ')})`)
        const jql = `${parts.join(' AND ')} ORDER BY updated DESC`
        const found = await global.client
          .searchIssues(jql, { limit: applyProjectPriority ? Math.max(take * 2, 20) : take })
          .catch(() => [])
        const sortedFound = applyProjectPriority
          ? found
              .toSorted(
                (a, b) =>
                  Number(preferredProjectKeys.has(b.projectKey.toUpperCase())) -
                  Number(preferredProjectKeys.has(a.projectKey.toUpperCase())),
              )
              .slice(0, take)
          : found
        return JSON.stringify(
          { source: 'live-jql', count: sortedFound.length, issues: sortedFound },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'read_jira_issues',
      description:
        'Reads up to 20 Jira issues in full (description, comments, custom fields, links). Use it after search_jira_knowledge when the answer needs details beyond the passages, or when the user names issue keys.',
      input: z.object({
        keys: z.array(z.string().min(1)).min(1).max(20),
      }),
      run: async ({ keys }) => {
        onProgress?.({ phase: 'tool', label: `Reading ${keys.length} Jira issue(s)…` })
        const unique = [...new Set(keys.map((k) => k.trim().toUpperCase()))]
        const perIssue = Math.max(2000, Math.floor(READ_BUDGET_CHARS / unique.length))
        const idx = deps.store.atlassianIndex
        const global = await userJira.resolveGlobalJiraClient().catch(() => undefined)
        const issues = await mapLimit(unique, 4, async (key) => {
          const indexed = await idx?.getJiraIssue(key).catch(() => undefined)
          if (indexed) {
            return {
              key: indexed.issueKey,
              summary: indexed.summary,
              projectKey: indexed.projectKey,
              type: indexed.issueType,
              status: indexed.status,
              priority: indexed.priority,
              assignee: indexed.assigneeName,
              reporter: indexed.reporterName,
              parent: indexed.parentKey
                ? `${indexed.parentKey}${indexed.parentTitle ? ` ${indexed.parentTitle}` : ''}`
                : undefined,
              linkedKeys: indexed.linkedKeys,
              labels: indexed.labels,
              components: indexed.components,
              fixVersions: indexed.fixVersions,
              customFields: indexed.customFields,
              url: indexed.url,
              updatedAt: indexed.issueUpdatedAt,
              content: clip(indexed.bodyText, perIssue),
            }
          }
          if (!global) return { key, error: 'Not indexed and Jira is not configured.' }
          const live = await global.client.richIssue(key).catch(() => undefined)
          if (!live) return { key, error: 'Issue not found or not accessible.' }
          const comments = await global.client.issueComments(key, { limit: 30 }).catch(() => [])
          const content = [
            live.description ?? '',
            ...comments.map((c) => `${c.authorName}: ${c.body}`),
          ]
            .filter(Boolean)
            .join('\n\n')
          return {
            key: live.key,
            summary: live.title,
            projectKey: live.projectKey,
            type: live.type,
            status: live.status,
            priority: live.priority,
            assignee: live.assignee?.displayName,
            labels: live.labels,
            components: live.components,
            url: live.url,
            content: clip(content, perIssue),
          }
        })
        return JSON.stringify({ count: issues.length, issues }, null, 2)
      },
    }),

    defineTool({
      name: 'search_confluence_knowledge',
      description:
        'Hybrid (keyword + word-form + semantic) search over indexed Confluence pages; pages may be in Russian or English, so pass query variations in both languages (up to 8). Each result includes `breadcrumb` and `ancestors` (`[{ id, title }]`) showing the exact folder tree — ALWAYS check `breadcrumb` to distinguish a base product (e.g. `Live games › Baccarat`) from sibling variants (`Speed Baccarat Project`, `RNG Games(INSTANT) › RNG Baccarat`, `Private Baccarat Hub`). Pass `ancestorId` to restrict search strictly inside one product folder.',
      input: z.object({
        queries: z.array(z.string().min(1)).min(1).max(8),
        spaceKeys: z.array(z.string().min(1)).optional(),
        ancestorId: z
          .string()
          .min(1)
          .optional()
          .describe('Confluence folder/parent pageId from ancestors/browse_confluence_tree'),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      run: async ({ queries, spaceKeys, ancestorId, limit }) => {
        onProgress?.({ phase: 'tool', label: 'Searching Confluence knowledge index…' })
        const take = limit ?? 10
        const idx = deps.store.atlassianIndex
        let candidates: {
          pageId: string
          spaceKey: string
          spaceName?: string
          title: string
          breadcrumb: string
          ancestors: { id: string; title: string }[]
          url: string
          headings: string[]
          passages: { heading?: string; text: string }[]
          hasImages?: boolean
          updatedAt?: string
        }[] = []

        if (idx) {
          const stats = await idx.stats()
          if (stats.confluencePages > 0) {
            const { preferredProjectKeys, productHints } = await getChannelPriorityContext()
            const hasConfPriority =
              !ancestorId && (productHints.length > 0 || preferredProjectKeys.size > 0)
            const vec = await embedQuery(deps, queries.join('\n')).catch(() => undefined)
            const rawHits = await idx.searchConfluencePages({
              queries,
              ...(vec ? { queryEmbedding: vec } : {}),
              ...(spaceKeys?.length ? { spaceKeys } : {}),
              ...(ancestorId ? { ancestorId } : {}),
              limit: hasConfPriority ? Math.min(30, Math.max(take * 2, 20)) : take,
            })
            const hits = hasConfPriority
              ? rawHits
                  .map((item) => {
                    const crumb = [...item.page.ancestors.map((a) => a.title), item.page.title]
                      .join(' › ')
                      .toLowerCase()
                    const matchesHint =
                      preferredProjectKeys.has(item.page.spaceKey.toUpperCase()) ||
                      productHints.some((hint) => {
                        const escaped = hint.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
                        return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'iu').test(
                          crumb,
                        )
                      })
                    return { ...item, score: item.score + (matchesHint ? 0.02 : 0) }
                  })
                  .toSorted((a, b) => b.score - a.score)
                  .slice(0, take)
              : rawHits
            candidates = hits.map(({ page, passages }) => ({
              pageId: page.pageId,
              spaceKey: page.spaceKey,
              ...(page.spaceName ? { spaceName: page.spaceName } : {}),
              title: page.title,
              breadcrumb: [...page.ancestors.map((a) => a.title), page.title].join(' › '),
              ancestors: page.ancestors,
              url: page.url,
              headings: page.headings.slice(0, 20),
              passages: passagesOut(passages, page.bodyText, PASSAGE_CONF_CHARS),
              ...(page.bodyText.includes('](attachment:') ? { hasImages: true } : {}),
              ...(page.pageUpdatedAt ? { updatedAt: page.pageUpdatedAt } : {}),
            }))
          }
        }

        if (!candidates.length && !ancestorId) {
          const pool = await userJira
            .resolveConfluenceIndexingPool()
            .catch(() => ({ mode: 'none' as const, clients: [] }))
          for (const entry of pool.clients) {
            // oxlint-disable-next-line no-await-in-loop -- stop at first client returning results
            const found = await entry.client
              .searchPages({
                query: queries[0]!,
                ...(spaceKeys?.length === 1 ? { space: spaceKeys[0]! } : {}),
                limit: take,
              })
              .catch(() => [])
            if (found.length) {
              candidates = found.map((p) => ({
                pageId: p.id,
                spaceKey: p.spaceKey ?? '',
                title: p.title,
                breadcrumb: p.title,
                ancestors: [],
                url: p.url,
                headings: [],
                passages: p.excerpt ? [{ text: p.excerpt }] : [],
                ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
              }))
              break
            }
          }
        }

        return JSON.stringify({ count: candidates.length, pages: candidates }, null, 2)
      },
    }),

    defineTool({
      name: 'browse_confluence_tree',
      description:
        'Browses the indexed Confluence folder/page hierarchy. Pass `titleQuery` (e.g. "Baccarat") to locate a product’s root folders and distinguish base products from variants (`Live games › Baccarat` vs `RNG Baccarat` vs `Speed Baccarat Project`), or pass `ancestorId` to list all child pages inside a product folder (e.g. `Common architecture`, `Dealer module backend`, `Bet Service` — pages whose diagrams hold state machines even when "States" is not in the title).',
      input: z.object({
        ancestorId: z
          .string()
          .min(1)
          .optional()
          .describe('Parent Confluence pageId whose child/descendant pages to list'),
        titleQuery: z
          .string()
          .min(1)
          .optional()
          .describe('Case-insensitive substring filter on page title'),
        spaceKeys: z.array(z.string().min(1)).optional(),
        directOnly: z
          .boolean()
          .optional()
          .describe('If true with ancestorId, list only immediate children'),
        limit: z.number().int().min(1).max(120).optional(),
      }),
      run: async ({ ancestorId, titleQuery, spaceKeys, directOnly, limit }) => {
        if (!ancestorId && !titleQuery && !spaceKeys?.length) {
          return 'Provide at least one of ancestorId, titleQuery, or spaceKeys.'
        }
        onProgress?.({ phase: 'tool', label: 'Browsing Confluence page hierarchy…' })
        const idx = deps.store.atlassianIndex
        if (!idx) return 'Confluence index is not available.'
        const pages = await idx.listConfluenceChildren({
          ...(ancestorId ? { ancestorId } : {}),
          ...(titleQuery ? { titleQuery } : {}),
          ...(spaceKeys?.length ? { spaceKeys } : {}),
          ...(directOnly !== undefined ? { directOnly } : {}),
          limit: limit ?? 60,
        })
        return JSON.stringify(
          {
            count: pages.length,
            pages: pages.map((page) => ({
              pageId: page.pageId,
              spaceKey: page.spaceKey,
              ...(page.spaceName ? { spaceName: page.spaceName } : {}),
              title: page.title,
              breadcrumb: [...page.ancestors.map((a) => a.title), page.title].join(' › '),
              ancestors: page.ancestors,
              headings: page.headings.slice(0, 15),
              hasImages: page.bodyText.includes('](attachment:'),
              url: page.url,
              ...(page.pageUpdatedAt ? { updatedAt: page.pageUpdatedAt } : {}),
            })),
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'read_confluence_pages',
      description:
        'Reads up to 15 Confluence pages in full (Markdown, including extracted state-machine, flowchart, and table image transcriptions) by page id or URL from the knowledge index or available Confluence credentials. Use it to read full specifications, diagrams, or collect exact values across many pages before answering.',
      input: z.object({
        pages: z.array(z.string().min(1)).min(1).max(15),
      }),
      run: async ({ pages }) => {
        onProgress?.({ phase: 'tool', label: `Reading ${pages.length} Confluence page(s)…` })
        const refs = [...new Set(pages.map((p) => p.trim()))]
        const perPage = Math.max(3000, Math.floor(READ_BUDGET_CHARS / refs.length))
        const imageBudgetPerPage = Math.max(2, Math.min(5, Math.floor(8 / refs.length)))
        const imgText = confluenceImageText(deps, { automatic: true })
        const idx = deps.store.atlassianIndex
        const pool = await userJira
          .resolveConfluenceIndexingPool()
          .catch(() => ({ mode: 'none' as const, clients: [] }))
        const results = await mapLimit(refs, 4, async (ref) => {
          const pageId = confluencePageIdOf(ref)
          const indexed = pageId
            ? await idx?.getConfluencePage(pageId).catch(() => undefined)
            : undefined
          if (indexed) {
            let bodyText = indexed.bodyText
            if (pendingImageRefs(bodyText).length > 0) {
              const source =
                pool.clients.find((c) => c.sourceId === indexed.indexedBy)?.client ??
                pool.clients[0]?.client
              const enriched = await imgText
                .enrich({
                  pageId: indexed.pageId,
                  title: indexed.title,
                  markdown: bodyText,
                  ...(source ? { source, budget: imageBudgetPerPage, timeoutMs: 18_000 } : {}),
                })
                .catch(() => undefined)
              if (enriched && enriched.markdown !== bodyText) {
                bodyText = enriched.markdown
                deps.onBackground?.(
                  atlassianIndexerFor(deps)
                    .indexConfluencePageMarkdown(indexed.pageId, bodyText)
                    .catch(() => undefined),
                )
              }
            }
            return {
              pageId: indexed.pageId,
              title: indexed.title,
              spaceKey: indexed.spaceKey,
              url: indexed.url,
              path: indexed.ancestors.map((a) => a.title),
              updatedAt: indexed.pageUpdatedAt,
              content: clip(bodyText, perPage),
            }
          }
          if (!pool.clients.length) {
            return { ref, error: 'Page is not indexed and Confluence is not configured.' }
          }
          let live:
            | Awaited<ReturnType<(typeof pool.clients)[number]['client']['getPage']>>
            | undefined
          let liveClient: (typeof pool.clients)[number]['client'] | undefined
          for (const entry of pool.clients) {
            // oxlint-disable-next-line no-await-in-loop -- try pool credentials until one can read the page
            const fetched = await entry.client.getPage(ref).catch(() => undefined)
            if (fetched) {
              live = fetched
              liveClient = entry.client
              break
            }
          }
          if (!live || !liveClient) return { ref, error: 'Page not found or not accessible.' }
          let bodyMarkdown = live.bodyMarkdown
          if (pendingImageRefs(bodyMarkdown).length > 0) {
            const enriched = await imgText
              .enrich({
                pageId: live.id,
                title: live.title,
                markdown: bodyMarkdown,
                source: liveClient,
                budget: imageBudgetPerPage,
                timeoutMs: 18_000,
              })
              .catch(() => undefined)
            if (enriched) bodyMarkdown = enriched.markdown
          }
          return {
            pageId: live.id,
            title: live.title,
            spaceKey: live.spaceKey,
            url: live.url,
            updatedAt: live.updatedAt,
            content: clip(bodyMarkdown, perPage),
          }
        })
        return JSON.stringify({ count: results.length, pages: results }, null, 2)
      },
    }),

    defineTool({
      name: 'resolve_fleet_entities',
      description:
        'Resolves colloquial team terms, aliases, repositories, internal/third-party packages, and Jira projects from workspace memory, analyzed repositories, package usage graph, and Jira boards.',
      input: z.object({
        query: z.string().min(1),
      }),
      run: async ({ query }) => {
        onProgress?.({ phase: 'tool', label: `Resolving "${query}" across fleet…` })
        const q = query.trim().toLowerCase()
        const [memories, repos, fleet, boards, priority] = await Promise.all([
          listChannelMemories(),
          allKnownRepos(),
          cachedFleetUses(),
          deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]),
          getChannelPriorityContext(),
        ])
        const boardIdSet = new Set(channelBoardIds ?? [])
        const matchingMemories = memories.filter(
          (m) =>
            m.key.toLowerCase().includes(q) ||
            q.includes(m.key.toLowerCase()) ||
            m.value.toLowerCase().includes(q),
        )
        const matchingRepos = repos
          .filter(
            (r) =>
              r.path.toLowerCase().includes(q) ||
              r.shortName.toLowerCase().includes(q) ||
              r.packages.some((p) => p.toLowerCase().includes(q)) ||
              r.aliases.some((a) => a.toLowerCase().includes(q) || q.includes(a.toLowerCase())),
          )
          .toSorted(
            (a, b) =>
              rankRepoMatch(a, [q], isPreferredRepo(a.forge, a.path)) -
                rankRepoMatch(b, [q], isPreferredRepo(b.forge, b.path)) ||
              a.path.localeCompare(b.path),
          )
          .slice(0, 60)
          .map((r) => ({
            repo: r.repo,
            path: r.path,
            packages: r.packages,
            aliases: r.aliases,
            ...(isPreferredRepo(r.forge, r.path) ? { channelPreferred: true } : {}),
          }))

        const packageNames = new Set<string>()
        if (fleet) {
          for (const use of fleet.uses) {
            if (packageMatches(use.name, [q])) packageNames.add(use.name)
          }
        }
        const matchingBoards = boards
          .filter(
            (b) =>
              b.name.toLowerCase().includes(q) ||
              (b.projectKey?.toLowerCase().includes(q) ?? false) ||
              (b.projectName?.toLowerCase().includes(q) ?? false) ||
              boardIdSet.has(b.boardId),
          )
          .toSorted(
            (a, b) =>
              Number(boardIdSet.has(b.boardId)) - Number(boardIdSet.has(a.boardId)) ||
              a.name.localeCompare(b.name),
          )
          .slice(0, 12)
          .map((b) => ({
            boardId: b.boardId,
            name: b.name,
            projectKey: b.projectKey,
            ...(boardIdSet.has(b.boardId) ? { channelPreferred: true } : {}),
          }))

        return JSON.stringify(
          {
            ...(channelScope?.repos?.length || priority.preferredProjectList.length
              ? {
                  channelPriority: {
                    ...(channelScope?.repos?.length ? { repos: channelScope.repos } : {}),
                    ...(priority.preferredProjectList.length
                      ? { jiraProjects: priority.preferredProjectList }
                      : {}),
                  },
                }
              : {}),
            memories: matchingMemories.map((m) => ({
              kind: m.kind,
              key: m.key,
              value: m.value,
              global: !m.channelId,
            })),
            repos: matchingRepos,
            packages: [...packageNames].slice(0, 20),
            internalPackages: fleet
              ? [...fleet.defined.entries()]
                  .slice(0, 40)
                  .map(([pkg, definedIn]) => ({ package: pkg, definedIn }))
              : [],
            jiraBoards: matchingBoards,
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'query_library_versions',
      description:
        'Returns resolved direct and transitive versions (including dependency `via` chains from lockfiles) of npm/Go packages across matching repositories, environments (e.g. `prod`, `preprod`, `cert`), and branches (e.g. `dev`, `main`, `release`).',
      input: z.object({
        packageQuery: z.string().min(1),
        repoQuery: z.string().optional(),
        environment: z
          .string()
          .optional()
          .describe('Optional environment filter such as prod, preprod, cert, stage'),
        branch: z.string().optional().describe('Optional branch filter such as dev, main, release'),
        includeTransitive: z
          .boolean()
          .optional()
          .describe('Include transitive lockfile dependencies and their via chains (default true)'),
      }),
      run: async ({ packageQuery, repoQuery, environment, branch, includeTransitive }) => {
        onProgress?.({
          phase: 'tool',
          label: `Checking versions of ${packageQuery}${environment ? ` on ${environment}` : branch ? ` on ${branch}` : ''}…`,
        })
        const wantTransitive = includeTransitive ?? true
        const [pkgQueries, repoQueries, fleet] = await Promise.all([
          expandPackageQueries(packageQuery),
          expandRepoQueries(repoQuery),
          cachedFleetUses(),
        ])

        const matchedRepos = repoQueries.length ? await matchKnownRepos(repoQueries) : []
        const effectiveRepoTerms = [
          ...new Set([...repoQueries, ...matchedRepos.map((r) => r.repo.toLowerCase())]),
        ]

        const snapStore = deps.store.repoSnapshots
        if (snapStore && matchedRepos.length > 0) {
          const indexedSet = new Set(await snapStore.indexedRepos())
          const missingRefs = matchedRepos
            .filter((r) => !indexedSet.has(r.repo))
            .slice(0, 8)
            .map((r) => parseRepo(r.repo))
            .filter((r): r is RepoRef => Boolean(r))
          if (missingRefs.length > 0) {
            await repoSnapshotIndexerFor(deps).syncRepos(missingRefs, { indexFiles: false })
          }
        }

        const snapshotHits = snapStore
          ? await snapStore.queryPackageVersions({
              packageTerms: pkgQueries,
              ...(effectiveRepoTerms.length ? { repoTerms: effectiveRepoTerms } : {}),
              ...(environment ? { environment } : {}),
              ...(branch ? { branch } : {}),
              includeTransitive: wantTransitive,
              limit: 400,
            })
          : []

        const snapshotCoveredRepos = new Set(snapshotHits.map((h) => h.repo))
        const hasRefFilter = Boolean(environment?.trim() || branch?.trim())

        const fallbackUses =
          !hasRefFilter && fleet
            ? fleet.uses.filter((use) => {
                if (snapshotCoveredRepos.has(use.repo)) return false
                if (!packageMatches(use.name, pkgQueries)) return false
                if (!effectiveRepoTerms.length) return true
                const r = use.repo.toLowerCase()
                return effectiveRepoTerms.some((q) => r.includes(q))
              })
            : []

        if (!snapStore && !fleet) {
          return 'Dependency index is empty or unavailable.'
        }

        interface RepoVersionEntry {
          repo: string
          version: string
          direct: boolean
          via?: string
          importer?: string
          refs: {
            kind: 'branch' | 'env' | 'tag' | 'analysis'
            name: string
            versionTag?: string
            deployedAt?: string
          }[]
        }

        const byPkg = new Map<
          string,
          {
            ecosystem: string
            name: string
            internal: boolean
            repos: Map<string, RepoVersionEntry>
          }
        >()

        const ensurePkgBucket = (ecosystem: string, name: string) => {
          const key = `${ecosystem}:${name}`
          let bucket = byPkg.get(key)
          if (!bucket) {
            bucket = {
              ecosystem,
              name,
              internal: fleet?.internal.has(key) ?? false,
              repos: new Map(),
            }
            byPkg.set(key, bucket)
          }
          return bucket
        }

        for (const hit of snapshotHits) {
          const bucket = ensurePkgBucket(hit.ecosystem, hit.name)
          const rKey = `${hit.repo}\u0000${hit.version}`
          let entry = bucket.repos.get(rKey)
          if (!entry) {
            entry = {
              repo: hit.repo,
              version: hit.version,
              direct: hit.direct,
              ...(hit.via ? { via: hit.via } : {}),
              ...(hit.importer ? { importer: hit.importer } : {}),
              refs: [],
            }
            bucket.repos.set(rKey, entry)
          } else if (hit.direct && !entry.direct) {
            entry.direct = true
            delete entry.via
          }
          entry.refs.push({
            kind: hit.refKind,
            name: hit.refName,
            ...(hit.versionTag ? { versionTag: hit.versionTag } : {}),
            ...(hit.deployedAt ? { deployedAt: hit.deployedAt } : {}),
          })
          ctx.onRepoTouched(hit.repo)
        }

        for (const use of fallbackUses) {
          const bucket = ensurePkgBucket(use.ecosystem, use.name)
          const rKey = `${use.repo}\u0000${use.version}`
          if (!bucket.repos.has(rKey)) {
            bucket.repos.set(rKey, {
              repo: use.repo,
              version: use.version,
              direct: true,
              refs: [{ kind: 'analysis', name: 'default' }],
            })
          }
          ctx.onRepoTouched(use.repo)
        }

        const packagesOut = [...byPkg.values()].slice(0, 20).map((p) => ({
          ecosystem: p.ecosystem,
          name: p.name,
          internal: p.internal,
          repos: [...p.repos.values()]
            .toSorted(
              (a, b) =>
                Number(isPreferredRepoKey(b.repo)) - Number(isPreferredRepoKey(a.repo)) ||
                a.repo.localeCompare(b.repo),
            )
            .slice(0, 40),
        }))
        const totalEntries = packagesOut.reduce((sum, p) => sum + p.repos.length, 0)

        return JSON.stringify(
          {
            packageQuery,
            ...(repoQuery ? { repoQuery } : {}),
            ...(environment ? { environment } : {}),
            ...(branch ? { branch } : {}),
            includeTransitive: wantTransitive,
            expandedPackageTerms: pkgQueries,
            expandedRepoTerms: repoQueries,
            count: totalEntries,
            packages: packagesOut,
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'query_deployed_versions',
      description:
        'Returns currently deployed versions/tags across environments (prod, preprod, release, certification, perf) for one repository or a whole group of matching services (e.g. all baccarat repos).',
      input: z.object({
        repoQuery: z.string().min(1),
        environment: z.string().optional(),
      }),
      run: async ({ repoQuery, environment }) => {
        onProgress?.({
          phase: 'tool',
          label: `Checking deployed versions for ${repoQuery}${environment ? ` (${environment})` : ''}…`,
        })
        const repoQueries = await expandRepoQueries(repoQuery)
        const allMatched = await matchKnownRepos(repoQueries)
        const matched = allMatched.slice(0, MAX_ENV_INSPECT_REPOS)
        const omittedRepos = allMatched.slice(MAX_ENV_INSPECT_REPOS).map((r) => r.path)

        if (!matched.length) {
          return JSON.stringify({
            repoQuery,
            expandedRepoTerms: repoQueries,
            totalMatched: 0,
            count: 0,
            repos: [],
          })
        }

        const snapStore = deps.store.repoSnapshots
        const pointersByRepo = new Map<
          string,
          Awaited<ReturnType<NonNullable<typeof snapStore>['listPointers']>>
        >()
        if (snapStore) {
          const allPointers = await snapStore.listPointers({
            repos: matched.map((m) => m.repo),
          })
          for (const p of allPointers) {
            let list = pointersByRepo.get(p.repo)
            if (!list) {
              list = []
              pointersByRepo.set(p.repo, list)
            }
            list.push(p)
          }
        }

        const inspected = await mapLimit(matched, ENV_CONCURRENCY, async (item) => {
          const ref: RepoRef | undefined = parseRepo(item.repo)
          if (!ref) return undefined
          ctx.onRepoTouched(item.repo)

          const indexedPointers = pointersByRepo.get(item.repo)
          const hasIndexedEnvs = indexedPointers?.some((p) => p.refKind === 'env') ?? false
          if (indexedPointers && hasIndexedEnvs) {
            const latestTag = indexedPointers.find((p) => p.refKey === 'tag:latest')
            const envs = indexedPointers
              .filter((p) => p.refKind === 'env' && envMatches(p.refName, environment))
              .map((p) => ({
                environment: p.refName,
                ref: p.versionTag ? `v${p.versionTag.replace(/^v/u, '')}` : p.sha,
                ...(p.versionTag
                  ? {
                      version: p.versionTag.replace(/^v/u, ''),
                      tag: p.versionTag.startsWith('v') ? p.versionTag : `v${p.versionTag}`,
                    }
                  : {}),
                ...(p.deployedAt ? { deployedAt: p.deployedAt } : {}),
              }))
            return {
              repo: item.repo,
              path: item.path,
              ...(latestTag?.versionTag ? { latestVersion: latestTag.versionTag } : {}),
              ...(latestTag?.deployedAt ? { latestVersionCreatedAt: latestTag.deployedAt } : {}),
              environments: envs,
              configuredEnvironments: item.environments.map((e) => e.name),
            }
          }

          repoSnapshotIndexerFor(deps).triggerRepoBackground(ref, { indexFiles: false })
          const info = await inspectDeployedVersions(deps, ref).catch(() => undefined)
          const envs = (info?.deployedEnvironments ?? []).filter((e) =>
            envMatches(e.environment, environment),
          )
          return {
            repo: item.repo,
            path: item.path,
            ...(info?.currentVersion ? { latestVersion: info.currentVersion } : {}),
            ...(info?.currentVersionCreatedAt
              ? { latestVersionCreatedAt: info.currentVersionCreatedAt }
              : {}),
            environments: envs,
            configuredEnvironments: (info?.environments ?? []).map((e) => e.name),
          }
        })

        const valid = inspected.filter((item): item is NonNullable<typeof item> => Boolean(item))
        const withDeployments = environment
          ? valid.filter((item) => item.environments.length > 0)
          : valid
        const withoutDeployments = environment
          ? valid
              .filter((item) => item.environments.length === 0)
              .map((item) => ({
                path: item.path,
                ...(item.latestVersion ? { latestVersion: item.latestVersion } : {}),
                ...(item.latestVersionCreatedAt
                  ? { latestVersionCreatedAt: item.latestVersionCreatedAt }
                  : {}),
              }))
          : []

        return JSON.stringify(
          {
            repoQuery,
            ...(environment ? { environment } : {}),
            totalMatched: allMatched.length,
            inspectedCount: valid.length,
            count: withDeployments.length,
            repos: withDeployments,
            ...(withoutDeployments.length ? { withoutDeployments } : {}),
            ...(omittedRepos.length ? { omittedRepos } : {}),
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'inspect_jira_create_context',
      description:
        'Resolves the Slack requester by email (works with or without a Holtkeeper account), ranks candidate Jira projects/boards, fetches createmeta required fields/options, and returns recent issues in the top project so you can prefill properties accurately.',
      input: z.object({
        projectKey: z.string().optional(),
        issueType: z.string().optional(),
      }),
      run: async ({ projectKey, issueType }) => {
        onProgress?.({ phase: 'tool', label: 'Resolving Jira projects and field schema…' })
        const resolved = await userJira
          .resolveSlackJiraActor({
            ...(actor.email ? { email: actor.email } : {}),
            displayName: actor.name,
            ...(actor.principal ? { principal: actor.principal } : {}),
          })
          .catch(() => undefined)
        if (!resolved) return 'Jira is not configured in Holtkeeper yet.'

        const idx = deps.store.atlassianIndex
        const [activity, boards, projects, priority] = await Promise.all([
          idx
            ? idx
                .userProjectActivity({
                  ...(actor.email ? { email: actor.email } : {}),
                  ...(resolved.person?.id ? { accountId: resolved.person.id } : {}),
                })
                .catch(() => [])
            : Promise.resolve([]),
          deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]),
          listMergedAccessibleProjects(resolved),
          getChannelPriorityContext(),
        ])

        const activityCounts = new Map<string, number>()
        const projectNames = new Map<string, string>()
        for (const p of projects) projectNames.set(p.key.toUpperCase(), p.name)
        for (const b of boards) {
          if (b.projectKey && b.projectName && !projectNames.has(b.projectKey.toUpperCase())) {
            projectNames.set(b.projectKey.toUpperCase(), b.projectName)
          }
        }
        for (const a of activity) {
          const k = a.projectKey.toUpperCase()
          activityCounts.set(k, a.count)
          if (a.projectName && !projectNames.has(k)) projectNames.set(k, a.projectName)
        }
        const rankedKeys = new Set<string>()
        const ranked: {
          key: string
          name: string
          activityCount: number
          channelPreferred?: boolean
        }[] = []
        for (const prefKey of priority.preferredProjectList) {
          rankedKeys.add(prefKey)
          ranked.push({
            key: prefKey,
            name: projectNames.get(prefKey) ?? prefKey,
            activityCount: activityCounts.get(prefKey) ?? 0,
            channelPreferred: true,
          })
        }
        for (const a of activity) {
          const k = a.projectKey.toUpperCase()
          if (rankedKeys.has(k)) continue
          rankedKeys.add(k)
          ranked.push({
            key: k,
            name: a.projectName ?? projectNames.get(k) ?? k,
            activityCount: a.count,
          })
        }
        for (const p of projects) {
          const k = p.key.toUpperCase()
          if (!rankedKeys.has(k)) {
            rankedKeys.add(k)
            ranked.push({ key: k, name: p.name, activityCount: 0 })
          }
        }

        const chosenKey = projectKey?.trim().toUpperCase() || ranked[0]?.key
        const [createMeta, recent] = chosenKey
          ? await Promise.all([
              getCreateMetaWithFallback(resolved, chosenKey, issueType),
              idx
                ? idx.recentProjectIssues(chosenKey, {
                    ...(issueType ? { issueType } : {}),
                    limit: 6,
                  })
                : Promise.resolve([]),
            ])
          : [undefined, []]

        return JSON.stringify(
          {
            requester: {
              name: actor.name,
              ...(actor.email ? { email: actor.email } : {}),
              mode: resolved.mode,
              ...(resolved.person ? { jiraAccount: resolved.person } : {}),
            },
            rankedProjects: ranked.slice(0, 20),
            ...(createMeta ? { createMeta } : {}),
            recentExamples: recent.map((r) => ({
              key: r.issueKey,
              type: r.issueType,
              priority: r.priority,
              components: r.components,
              labels: r.labels,
              parentKey: r.parentKey,
              customFields: r.customFields,
              summary: r.summary,
            })),
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'propose_jira_issue',
      description:
        'Creates or updates a pending Draft Jira Issue confirmation card in the Slack thread. Automatically includes the Slack source permalink and resolves the requester as Jira reporter. Never creates the issue until the user confirms.',
      input: z.object({
        draftId: z.string().optional(),
        projectKey: z.string().min(1),
        issueType: z.string().min(1).default('Bug'),
        priority: z.string().optional(),
        summary: z.string().min(1).max(250),
        description: z.string().min(1).max(8000),
        assigneeId: z.string().optional(),
        assigneeName: z.string().optional(),
        parentKey: z.string().optional(),
        components: z.array(z.string().min(1)).optional(),
        labels: z.array(z.string().min(1)).optional(),
        customFields: z.record(z.string(), z.unknown()).optional(),
      }),
      readOnly: false,
      run: async (input) => {
        onProgress?.({ phase: 'tool', label: `Preparing draft Jira issue in ${input.projectKey}…` })
        const existing = input.draftId
          ? state.jiraDrafts.find((d) => d.id === input.draftId && d.status === 'pending')
          : state.jiraDrafts.findLast((d) => d.status === 'pending')
        const resolved = await userJira
          .resolveSlackJiraActor({
            ...(actor.email ? { email: actor.email } : {}),
            displayName: actor.name,
            ...(actor.principal ? { principal: actor.principal } : {}),
          })
          .catch(() => undefined)
        const cleanProject = input.projectKey.trim().toUpperCase()
        const [projects, boards, activity, priority] = await Promise.all([
          resolved ? listMergedAccessibleProjects(resolved) : Promise.resolve([]),
          deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]),
          deps.store.atlassianIndex
            ? deps.store.atlassianIndex
                .userProjectActivity({
                  ...(actor.email ? { email: actor.email } : {}),
                  ...(resolved?.person?.id ? { accountId: resolved.person.id } : {}),
                })
                .catch(() => [])
            : Promise.resolve([]),
          getChannelPriorityContext(),
        ])
        const knownNames = new Map<string, string>()
        for (const p of projects) knownNames.set(p.key.toUpperCase(), p.name)
        for (const b of boards) {
          if (b.projectKey && b.projectName && !knownNames.has(b.projectKey.toUpperCase())) {
            knownNames.set(b.projectKey.toUpperCase(), b.projectName)
          }
        }
        for (const a of activity) {
          const k = a.projectKey.toUpperCase()
          if (a.projectName && !knownNames.has(k)) knownNames.set(k, a.projectName)
        }
        const projectOrder = new Map<string, string>()
        for (const prefKey of priority.preferredProjectList) {
          projectOrder.set(prefKey, knownNames.get(prefKey) ?? prefKey)
        }
        for (const a of activity) {
          const k = a.projectKey.toUpperCase()
          if (!projectOrder.has(k)) projectOrder.set(k, a.projectName ?? knownNames.get(k) ?? k)
        }
        for (const p of projects) {
          const k = p.key.toUpperCase()
          if (!projectOrder.has(k)) projectOrder.set(k, p.name)
        }
        const availableProjects = [...projectOrder.entries()].slice(0, 25).map(([value, name]) => ({
          value,
          label: name && name !== value ? `${value} · ${name}` : value,
        }))

        const draft: SlackJiraIssueDraft = {
          id: existing?.id ?? `jd-${crypto.randomUUID().slice(0, 10)}`,
          status: 'pending',
          createdAt: existing?.createdAt ?? deps.now().toISOString(),
          requestedBySlackId: existing?.requestedBySlackId ?? actor.slackUserId,
          requestedByName: existing?.requestedByName ?? actor.name,
          ...(existing?.requestedByEmail
            ? { requestedByEmail: existing.requestedByEmail }
            : actor.email
              ? { requestedByEmail: actor.email }
              : {}),
          reporterMode: resolved?.mode ?? 'bot-on-behalf',
          ...(resolved?.person?.id ? { reporterAccountId: resolved.person.id } : {}),
          ...(resolved?.person?.displayName
            ? { reporterDisplayName: resolved.person.displayName }
            : {}),
          projectKey: cleanProject,
          ...(projectOrder.get(cleanProject)
            ? { projectName: projectOrder.get(cleanProject)! }
            : {}),
          issueType: input.issueType.trim(),
          ...(input.priority ? { priority: input.priority.trim() } : {}),
          summary: input.summary.trim(),
          description: input.description.trim(),
          ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
          ...(input.assigneeName ? { assigneeName: input.assigneeName } : {}),
          ...(input.parentKey ? { parentKey: input.parentKey.trim().toUpperCase() } : {}),
          components: input.components ?? [],
          labels: input.labels ?? [],
          customFields: input.customFields ?? {},
          missingRequiredFields: [],
          availableProjects,
          availableTypes: DEFAULT_TYPES.map((t) => ({ value: t, label: t })),
          availablePriorities: DEFAULT_PRIORITIES.map((p) => ({ value: p, label: p })),
          ...(existing?.slackPermalink
            ? { slackPermalink: existing.slackPermalink }
            : slackPermalink
              ? { slackPermalink }
              : {}),
          ...(existing?.messageTs ? { messageTs: existing.messageTs } : {}),
        }

        const enriched = await refreshDraftMetaForProject(deps, draft, actor)
        ctx.onDraftCreated(enriched)
        ctx.onAction({ kind: 'jira-draft', draftId: enriched.id, projectKey: enriched.projectKey })
        return `Jira draft ${enriched.id} prepared for ${enriched.projectKey} (${enriched.issueType}): "${enriched.summary}".${enriched.missingRequiredFields.length ? ` Missing required fields: ${enriched.missingRequiredFields.join(', ')}.` : ''} Wait for user confirmation.`
      },
    }),

    defineTool({
      name: 'confirm_jira_issue_draft',
      description:
        'Creates the pending Draft Jira Issue when the user explicitly confirms creation in thread text (e.g. "yes, create it").',
      input: z.object({
        draftId: z.string().optional(),
      }),
      readOnly: false,
      run: async ({ draftId }) => {
        onProgress?.({ phase: 'tool', label: 'Creating Jira issue…' })
        const pending =
          (draftId
            ? state.jiraDrafts.find((d) => d.id === draftId && d.status === 'pending')
            : undefined) ?? state.jiraDrafts.findLast((d) => d.status === 'pending')
        if (!pending) return 'No pending Jira issue draft exists in this thread.'
        if (dryRun) {
          ctx.onAction({ kind: 'would-create-jira', draftId: pending.id })
          return `Dry run: would create Jira issue in ${pending.projectKey}: "${pending.summary}".`
        }
        const created = await executeJiraDraftCreation(deps, pending, actor)
        pending.status = 'created'
        pending.createdIssueKey = created.key
        if (created.url) pending.createdIssueUrl = created.url
        pending.reporterMode = created.reporterMode
        ctx.onAction({ kind: 'jira-created', draftId: pending.id, issueKey: created.key })
        return `Created Jira issue ${created.key}${created.url ? ` (${created.url})` : ''}.`
      },
    }),

    defineTool({
      name: 'search_repository_code',
      description:
        'Fast full-text and identifier search across indexed Git repository source code, with optional filtering by `repoQuery` (service/product name or alias), `environment` (e.g. `prod`, `preprod`), `branch` (e.g. `dev`, `main`), and `pathFilter` (e.g. `.go`, `state`, `config`). Returns matching file paths, line-numbered snippets, and active branches/environments.',
      input: z.object({
        queries: z.array(z.string().min(1)).min(1).max(6),
        repoQuery: z
          .string()
          .optional()
          .describe('Optional repository, product group, or colloquial service filter'),
        environment: z
          .string()
          .optional()
          .describe('Optional deployed environment filter such as prod, preprod, cert'),
        branch: z.string().optional().describe('Optional branch filter such as dev, main, release'),
        pathFilter: z
          .string()
          .optional()
          .describe('Optional substring/extension filter on file paths, e.g. ".go" or "fsm"'),
        limit: z.number().int().min(1).max(40).optional(),
      }),
      run: async ({ queries, repoQuery, environment, branch, pathFilter, limit }) => {
        onProgress?.({
          phase: 'tool',
          label: `Searching repository code${repoQuery ? ` in ${repoQuery}` : ''}…`,
        })
        const snapStore = deps.store.repoSnapshots
        if (!snapStore) return 'Repository code index is not available.'

        const repoQueries = await expandRepoQueries(repoQuery)
        const matchedRepos = repoQueries.length ? await matchKnownRepos(repoQueries) : []
        const effectiveRepoTerms = [
          ...new Set([...repoQueries, ...matchedRepos.map((r) => r.repo.toLowerCase())]),
        ]

        if (matchedRepos.length > 0) {
          const candidates = matchedRepos.slice(0, 4)
          const pointers = await snapStore.listPointers({ repos: candidates.map((c) => c.repo) })
          const filesReadyRepos = new Set<string>()
          await Promise.all(
            pointers.map(async (p) => {
              const snap = await snapStore.getSnapshot(p.repo, p.sha)
              if (snap?.filesIndexed) filesReadyRepos.add(p.repo)
            }),
          )
          const missingRefs = candidates
            .filter((r) => !filesReadyRepos.has(r.repo))
            .map((r) => parseRepo(r.repo))
            .filter((r): r is RepoRef => Boolean(r))
          if (missingRefs.length > 0) {
            await repoSnapshotIndexerFor(deps).syncRepos(missingRefs, { indexFiles: true })
          }
        }

        const take = limit ?? 15
        const hasPreferredRepos = Boolean(channelScope?.repos?.length && !channelScope.all)
        const rawCodeHits = await snapStore.searchCode({
          queries,
          ...(effectiveRepoTerms.length ? { repoTerms: effectiveRepoTerms } : {}),
          ...(environment ? { environment } : {}),
          ...(branch ? { branch } : {}),
          ...(pathFilter ? { pathFilter } : {}),
          limit: hasPreferredRepos ? Math.min(60, Math.max(take * 3, 30)) : take,
        })
        const hits = hasPreferredRepos
          ? rawCodeHits
              .map((h) => ({
                ...h,
                score: isPreferredRepoKey(h.repo) ? h.score * 1.5 + 5 : h.score,
              }))
              .toSorted((a, b) => b.score - a.score)
              .slice(0, take)
          : rawCodeHits

        for (const hit of hits) ctx.onRepoTouched(hit.repo)

        return JSON.stringify(
          {
            queries,
            ...(repoQuery ? { repoQuery } : {}),
            ...(environment ? { environment } : {}),
            ...(branch ? { branch } : {}),
            ...(pathFilter ? { pathFilter } : {}),
            count: hits.length,
            hits: hits.map((h) => ({
              repo: h.repo,
              path: h.path,
              refs: h.refs.map((r) => ({
                kind: r.refKind,
                name: r.refName,
                ...(r.versionTag ? { version: r.versionTag } : {}),
                ...(r.deployedAt ? { deployedAt: r.deployedAt } : {}),
              })),
              snippets: h.snippets.map((s) => ({
                line: s.line,
                text: redactText(s.text),
              })),
              score: Number(h.score.toFixed(2)),
            })),
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'list_repository_files',
      description:
        'Lists read-only file and directory paths in a Git repository (default branch unless `ref` is specified). Use `filter` (case-insensitive substring, e.g. "state", "fsm", "round", "config") to quickly find implementation files in service repositories (`wnf3/baccarat/dealer-backend`, `bet-service`, etc.).',
      input: z.object({
        repo: z.string().min(1).describe('Repository path (e.g. wnf3/baccarat/dealer-backend)'),
        path: z.string().optional().describe('Subdirectory path relative to repository root'),
        ref: z.string().optional().describe('Branch, tag or SHA; defaults to default branch'),
        recursive: z.boolean().optional(),
        filter: z.string().optional().describe('Case-insensitive substring filter on file paths'),
        limit: z.number().int().min(1).max(300).optional(),
      }),
      run: async ({ repo, path, ref, recursive, filter, limit }) => {
        const resolved = await resolveForgeRepo(repo)
        if (!resolved.ok) return resolved.error
        const forge = deps.config.forges[resolved.forgeName]?.create()
        if (!forge?.listFiles) {
          return `Forge "${resolved.forgeName}" does not support file tree listing.`
        }
        ctx.onRepoTouched(resolved.repoKey)
        onProgress?.({
          phase: 'tool',
          label: `Listing files in ${resolved.path}…`,
          repo: resolved.repoKey,
        })
        const entries = await forge
          .listFiles(resolved.path, {
            ...(path ? { path: path.replace(/^\/+|\/+$/gu, '') } : {}),
            ...(ref ? { ref } : resolved.defaultBranch ? { ref: resolved.defaultBranch } : {}),
            recursive: recursive ?? true,
            limit: 4000,
          })
          .catch(() => undefined)
        if (!entries) return `Could not list files in ${resolved.path}.`
        const needle = filter?.trim().toLowerCase()
        const matched = needle
          ? entries.filter((e) => e.path.toLowerCase().includes(needle))
          : entries
        const take = limit ?? 150
        return JSON.stringify(
          {
            repo: resolved.path,
            ...((ref ?? resolved.defaultBranch) ? { ref: ref ?? resolved.defaultBranch } : {}),
            totalMatched: matched.length,
            truncated: matched.length > take,
            entries: matched.slice(0, take),
          },
          null,
          2,
        )
      },
    }),

    defineTool({
      name: 'read_repository_files',
      description:
        'Reads up to 10 source files (read-only) from a Git repository on its default branch (or `ref`). Use it to verify actual state machines, transition tables, API contracts, configs, and business logic directly in service repositories.',
      input: z.object({
        repo: z.string().min(1).describe('Repository path (e.g. wnf3/baccarat/dealer-backend)'),
        files: z.array(z.string().min(1)).min(1).max(10),
        ref: z.string().optional().describe('Branch, tag or SHA; defaults to default branch'),
      }),
      run: async ({ repo, files, ref }) => {
        const resolved = await resolveForgeRepo(repo)
        if (!resolved.ok) return resolved.error
        const forge = deps.config.forges[resolved.forgeName]?.create()
        if (!forge) return `Forge "${resolved.forgeName}" is not available.`
        ctx.onRepoTouched(resolved.repoKey)
        const targetRef = ref ?? resolved.defaultBranch
        const uniqueFiles = [...new Set(files.map((f) => f.trim().replace(/^\/+/u, '')))]
        onProgress?.({
          phase: 'tool',
          label: `Reading ${uniqueFiles.length} file(s) from ${resolved.path}…`,
          repo: resolved.repoKey,
        })
        const perFile = Math.max(4000, Math.floor(REPO_FILE_BUDGET_CHARS / uniqueFiles.length))
        const results = await mapLimit(uniqueFiles, 4, async (filePath) => {
          const content = await forge
            .readFile(resolved.path, filePath, targetRef)
            .catch(() => undefined)
          if (content === undefined) return { path: filePath, error: 'File not found.' }
          return { path: filePath, content: clip(redactText(content), perFile) }
        })
        return JSON.stringify(
          {
            repo: resolved.path,
            ...(targetRef ? { ref: targetRef } : {}),
            files: results,
          },
          null,
          2,
        )
      },
    }),
  ]
}
