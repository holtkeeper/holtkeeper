import { type RegistryTool } from '@holtkeeper/agent-tools'
import { defineTool } from '@holtkeeper/agent-tools'
import type { SlackOpsProgressEvent } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { z } from 'zod'

import { embedQuery } from '../atlassian-index/embeddings.ts'
import { confluenceImageText, pendingImageRefs } from '../atlassian-index/image-text.ts'
import { atlassianIndexerFor } from '../atlassian-index/indexer.ts'
import { type ServerDeps, parseRepo } from '../context.ts'
import { userJiraServiceFor } from '../jira-qa/user-connection.ts'
import { fleetLibraryUses } from '../libraries.ts'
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

const rankRepoMatch = (repo: InspectedRepo, queries: readonly string[]): number => {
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
  return (exactSegment ? 0 : 2) + (nonService ? 1 : 0)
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
  const meta = await resolved.client
    .getCreateMeta(draft.projectKey, draft.issueType)
    .catch(() => undefined)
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

const buildIssueDescription = (draft: SlackJiraIssueDraft): string => {
  const parts = [draft.description.trim()].filter(Boolean)
  const footer: string[] = []
  if (draft.reporterMode === 'bot-on-behalf') {
    const who = draft.requestedByEmail
      ? `${draft.requestedByName} (${draft.requestedByEmail})`
      : draft.requestedByName
    footer.push(`Requested by: ${who}`)
  }
  if (draft.slackPermalink) footer.push(`Slack source: ${draft.slackPermalink}`)
  if (footer.length) parts.push(footer.join('\n'))
  return parts.join('\n\n')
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
  const reporterId =
    resolved.mode === 'bot-on-behalf' ? (draft.reporterAccountId ?? resolved.person?.id) : undefined
  const created = await resolved.client.createIssue({
    projectKey: draft.projectKey,
    type: draft.issueType,
    summary: draft.summary,
    description: buildIssueDescription(draft),
    ...(draft.assigneeId ? { assigneeId: draft.assigneeId } : {}),
    ...(reporterId ? { reporterId } : {}),
    ...(draft.priority ? { priority: draft.priority } : {}),
    ...(draft.labels.length ? { labels: draft.labels } : {}),
    ...(draft.components.length ? { components: draft.components } : {}),
    ...(draft.parentKey ? { parentKey: draft.parentKey } : {}),
    ...(Object.keys(draft.customFields).length ? { fields: draft.customFields } : {}),
  })
  deps.onBackground?.(
    atlassianIndexerFor(deps)
      .indexJiraIssueByKey(created.key)
      .catch(() => undefined),
  )
  return {
    key: created.key,
    ...(created.url ? { url: created.url } : {}),
    reporterMode: resolved.mode,
  }
}

export interface AssistantToolsContext {
  deps: ServerDeps
  channelId: string
  actor: SlackActor
  state: SlackThreadState
  slackPermalink?: string
  dryRun: boolean
  onProgress?: (event: SlackOpsProgressEvent) => void
  onDraftCreated: (draft: SlackJiraIssueDraft) => void
  onAction: (action: Record<string, unknown>) => void
  onRepoTouched: (repo: string) => void
}

export function createAssistantTools(ctx: AssistantToolsContext): RegistryTool[] {
  const { deps, channelId, actor, state, slackPermalink, dryRun, onProgress } = ctx
  const userJira = userJiraServiceFor(deps)

  const canReadPage = (pageId: string, indexedBy: string | undefined) =>
    userJira
      .checkConfluenceAccessForActor({
        pageId,
        ...(indexedBy ? { indexedBy } : {}),
        ...(actor.email ? { email: actor.email } : {}),
        ...(actor.principal ? { principal: actor.principal } : {}),
      })
      .catch(() => false)

  const expandRepoQueries = async (repoQuery: string | undefined): Promise<string[]> => {
    const raw = repoQuery?.trim()
    if (!raw) return []
    const terms = new Set<string>([raw.toLowerCase()])
    const memories = (await deps.store.slackOps?.listMemories({ channelId }).catch(() => [])) ?? []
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
    const memories = (await deps.store.slackOps?.listMemories({ channelId }).catch(() => [])) ?? []
    for (const mem of memories) {
      if (mem.kind !== 'alias') continue
      const k = mem.key.toLowerCase()
      if (raw.includes(k) || k.includes(raw)) terms.add(mem.value.toLowerCase())
    }
    return [...terms]
  }

  const allKnownRepos = async () =>
    inspectScopedRepos(deps, {
      scope: { all: true },
      channelId,
      includeLiveForge: false,
      limit: 2000,
    })

  return [
    defineTool({
      name: 'search_jira_knowledge',
      description:
        'Hybrid (keyword + word-form + semantic) search over indexed Jira issues, including descriptions and comments. Issues may be written in Russian or English, so pass query variations in both languages (up to 8). Returns the most relevant passages of each issue, not just its beginning. Filter by project, status category (todo, in_progress, done) or issue type. Use read_jira_issues to read full issues before answering detailed questions.',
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
        if (idx) {
          const stats = await idx.stats()
          if (stats.jiraIssues > 0) {
            const vec = await embedQuery(deps, queries.join('\n')).catch(() => undefined)
            const hits = await idx.searchJiraIssues({
              queries,
              ...(vec ? { queryEmbedding: vec } : {}),
              ...(projectKeys?.length ? { projectKeys } : {}),
              ...(excludeProjectKeys?.length ? { excludeProjectKeys } : {}),
              ...(statusCategories?.length ? { statusCategories } : {}),
              ...(issueTypes?.length ? { issueTypes } : {}),
              limit: take,
            })
            return JSON.stringify(
              {
                source: 'index',
                count: hits.length,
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
        const found = await global.client.searchIssues(jql, { limit: take }).catch(() => [])
        return JSON.stringify({ source: 'live-jql', count: found.length, issues: found }, null, 2)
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
        'Hybrid (keyword + word-form + semantic) search over indexed Confluence pages; pages may be in Russian or English, so pass query variations in both languages (up to 8). Returns up to 30 pages with the most relevant sections (heading + text) and strictly verifies whether the Slack requester can read each page: inaccessible pages return ONLY title + url (accessVerified=false). For list/compare/collect requests spanning many pages (for example every game), run several searches (per product, space or synonym) and then call read_confluence_pages for all relevant pages.',
      input: z.object({
        queries: z.array(z.string().min(1)).min(1).max(8),
        spaceKeys: z.array(z.string().min(1)).optional(),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      run: async ({ queries, spaceKeys, limit }) => {
        onProgress?.({ phase: 'tool', label: 'Searching Confluence and checking page access…' })
        const take = limit ?? 10
        const idx = deps.store.atlassianIndex
        let candidates: {
          pageId: string
          spaceKey: string
          title: string
          url: string
          headings: string[]
          passages: { heading?: string; text: string }[]
          indexedBy?: string
          updatedAt?: string
        }[] = []

        if (idx) {
          const stats = await idx.stats()
          if (stats.confluencePages > 0) {
            const vec = await embedQuery(deps, queries.join('\n')).catch(() => undefined)
            const hits = await idx.searchConfluencePages({
              queries,
              ...(vec ? { queryEmbedding: vec } : {}),
              ...(spaceKeys?.length ? { spaceKeys } : {}),
              limit: take,
            })
            candidates = hits.map(({ page, passages }) => ({
              pageId: page.pageId,
              spaceKey: page.spaceKey,
              title: page.title,
              url: page.url,
              headings: page.headings,
              passages: passagesOut(passages, page.bodyText, PASSAGE_CONF_CHARS),
              indexedBy: page.indexedBy,
              ...(page.pageUpdatedAt ? { updatedAt: page.pageUpdatedAt } : {}),
            }))
          }
        }

        if (!candidates.length) {
          const pool = await userJira
            .resolveConfluenceIndexingPool()
            .catch(() => ({ mode: 'none' as const, clients: [] }))
          const first = pool.clients[0]
          if (first) {
            const found = await first.client
              .searchPages({
                query: queries[0]!,
                ...(spaceKeys?.length === 1 ? { space: spaceKeys[0]! } : {}),
                limit: take,
              })
              .catch(() => [])
            candidates = found.map((p) => ({
              pageId: p.id,
              spaceKey: p.spaceKey ?? '',
              title: p.title,
              url: p.url,
              headings: [],
              passages: p.excerpt ? [{ text: p.excerpt }] : [],
              indexedBy: first.sourceId,
              ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
            }))
          }
        }

        const results = await mapLimit(candidates, 4, async (page) => {
          const allowed = await canReadPage(page.pageId, page.indexedBy)
          if (!allowed) {
            return {
              pageId: page.pageId,
              title: page.title,
              spaceKey: page.spaceKey,
              url: page.url,
              accessVerified: false,
            }
          }
          return {
            pageId: page.pageId,
            title: page.title,
            spaceKey: page.spaceKey,
            url: page.url,
            accessVerified: true,
            headings: page.headings.slice(0, 20),
            passages: page.passages,
            ...(page.updatedAt ? { updatedAt: page.updatedAt } : {}),
          }
        })

        return JSON.stringify({ count: results.length, pages: results }, null, 2)
      },
    }),

    defineTool({
      name: 'read_confluence_pages',
      description:
        'Reads up to 15 Confluence pages in full (Markdown) by page id or URL, after verifying the Slack requester can read each one; inaccessible pages return only title + url. Use it to collect exact values (links, versions, environments, steps) across many pages before compiling a list or table.',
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
            if (!(await canReadPage(indexed.pageId, indexed.indexedBy))) {
              return {
                pageId: indexed.pageId,
                title: indexed.title,
                url: indexed.url,
                accessVerified: false,
              }
            }
            let bodyText = indexed.bodyText
            if (pendingImageRefs(bodyText).length > 0) {
              const source =
                pool.clients.find((c) => c.sourceId === indexed.indexedBy)?.client ??
                (pool.mode === 'global' ? pool.clients[0]?.client : undefined)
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
              accessVerified: true,
              path: indexed.ancestors.map((a) => a.title),
              updatedAt: indexed.pageUpdatedAt,
              content: clip(bodyText, perPage),
            }
          }
          const first = pool.clients[0]
          if (!first) return { ref, error: 'Page is not indexed and Confluence is not configured.' }
          const live = await first.client.getPage(ref).catch(() => undefined)
          if (!live) return { ref, error: 'Page not found or not accessible.' }
          if (!(await canReadPage(live.id, first.sourceId))) {
            return { pageId: live.id, title: live.title, url: live.url, accessVerified: false }
          }
          let bodyMarkdown = live.bodyMarkdown
          if (pendingImageRefs(bodyMarkdown).length > 0) {
            const enriched = await imgText
              .enrich({
                pageId: live.id,
                title: live.title,
                markdown: bodyMarkdown,
                source: first.client,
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
            accessVerified: true,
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
        const [memories, repos, fleet, boards] = await Promise.all([
          deps.store.slackOps?.listMemories({ channelId }).catch(() => []) ?? Promise.resolve([]),
          allKnownRepos(),
          fleetLibraryUses(deps.store.analyses).catch(() => undefined),
          deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]),
        ])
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
            (a, b) => rankRepoMatch(a, [q]) - rankRepoMatch(b, [q]) || a.path.localeCompare(b.path),
          )
          .slice(0, 60)
          .map((r) => ({ repo: r.repo, path: r.path, packages: r.packages, aliases: r.aliases }))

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
              (b.projectName?.toLowerCase().includes(q) ?? false),
          )
          .slice(0, 10)
          .map((b) => ({ boardId: b.boardId, name: b.name, projectKey: b.projectKey }))

        return JSON.stringify(
          {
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
        'Returns resolved versions of one or more npm/Go packages across matching repositories (using saved aliases like colloquial library or service names).',
      input: z.object({
        packageQuery: z.string().min(1),
        repoQuery: z.string().optional(),
      }),
      run: async ({ packageQuery, repoQuery }) => {
        onProgress?.({ phase: 'tool', label: `Checking versions of ${packageQuery}…` })
        const [pkgQueries, repoQueries, fleet] = await Promise.all([
          expandPackageQueries(packageQuery),
          expandRepoQueries(repoQuery),
          fleetLibraryUses(deps.store.analyses).catch(() => undefined),
        ])
        if (!fleet) return 'Dependency index is empty or unavailable.'

        const matches = fleet.uses.filter((use) => {
          if (!packageMatches(use.name, pkgQueries)) return false
          if (!repoQueries.length) return true
          const r = use.repo.toLowerCase()
          return repoQueries.some((q) => r.includes(q))
        })

        const byPkg = new Map<
          string,
          {
            ecosystem: string
            name: string
            internal: boolean
            repos: { repo: string; version: string }[]
          }
        >()
        for (const use of matches) {
          const key = `${use.ecosystem}:${use.name}`
          let bucket = byPkg.get(key)
          if (!bucket) {
            bucket = {
              ecosystem: use.ecosystem,
              name: use.name,
              internal: fleet.internal.has(key),
              repos: [],
            }
            byPkg.set(key, bucket)
          }
          bucket.repos.push({ repo: use.repo, version: use.version })
          ctx.onRepoTouched(use.repo)
        }

        return JSON.stringify(
          {
            packageQuery,
            ...(repoQuery ? { repoQuery } : {}),
            expandedPackageTerms: pkgQueries,
            expandedRepoTerms: repoQueries,
            count: matches.length,
            packages: [...byPkg.values()].slice(0, 15).map((p) => ({
              ...p,
              repos: p.repos.slice(0, 30),
            })),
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
        const [repoQueries, repos] = await Promise.all([
          expandRepoQueries(repoQuery),
          allKnownRepos(),
        ])
        const allMatched = repos
          .filter((r) => {
            const p = r.path.toLowerCase()
            const k = r.repo.toLowerCase()
            return repoQueries.some(
              (q) =>
                p.includes(q) ||
                k.includes(q) ||
                r.shortName.toLowerCase().includes(q) ||
                r.aliases.some((a) => a.toLowerCase().includes(q) || q.includes(a.toLowerCase())),
            )
          })
          .toSorted(
            (a, b) =>
              rankRepoMatch(a, repoQueries) - rankRepoMatch(b, repoQueries) ||
              a.path.localeCompare(b.path),
          )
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

        const inspected = await mapLimit(matched, ENV_CONCURRENCY, async (item) => {
          const ref: RepoRef | undefined = parseRepo(item.repo)
          if (!ref) return undefined
          ctx.onRepoTouched(item.repo)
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
        const [activity, boards, projects] = await Promise.all([
          idx
            ? idx
                .userProjectActivity({
                  ...(actor.email ? { email: actor.email } : {}),
                  ...(resolved.person?.id ? { accountId: resolved.person.id } : {}),
                })
                .catch(() => [])
            : Promise.resolve([]),
          deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]),
          resolved.client.listAccessibleProjects().catch(() => []),
        ])

        const projectNames = new Map<string, string>()
        for (const p of projects) projectNames.set(p.key.toUpperCase(), p.name)
        for (const b of boards) {
          if (b.projectKey && b.projectName && !projectNames.has(b.projectKey.toUpperCase())) {
            projectNames.set(b.projectKey.toUpperCase(), b.projectName)
          }
        }
        const rankedKeys = new Set<string>()
        const ranked: { key: string; name: string; activityCount: number }[] = []
        for (const a of activity) {
          const k = a.projectKey.toUpperCase()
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
              resolved.client.getCreateMeta(chosenKey, issueType).catch(() => undefined),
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
        const projects = resolved
          ? await resolved.client.listAccessibleProjects().catch(() => [])
          : []
        const activity = deps.store.atlassianIndex
          ? await deps.store.atlassianIndex
              .userProjectActivity({
                ...(actor.email ? { email: actor.email } : {}),
                ...(resolved?.person?.id ? { accountId: resolved.person.id } : {}),
              })
              .catch(() => [])
          : []
        const projectOrder = new Map<string, string>()
        for (const a of activity) {
          const k = a.projectKey.toUpperCase()
          projectOrder.set(k, a.projectName ?? k)
        }
        for (const p of projects) projectOrder.set(p.key.toUpperCase(), p.name)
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
  ]
}
