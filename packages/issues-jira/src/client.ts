import type { IssueCategory, IssueTracker } from '@holtkeeper/issues'
import { z } from 'zod'

import type { JiraDoc } from './doc.ts'
import { renderJiraAdf, renderJiraWiki } from './doc.ts'
import {
  type JiraAttachment,
  type JiraCreateIssueInput,
  type JiraIndexSearchPage,
  type JiraIssueLinkType,
  type JiraPerson,
  type JiraProjectCreateMeta,
  type JiraRichIssue,
  type JiraRichIssueSummary,
  type JiraSearchPage,
  type JiraTransitionIssueOptions,
  type JiraTransitionIssueResult,
  type JiraUpdateIssueInput,
  createJiraOperations,
} from './operations.ts'
import {
  JIRA_CREDENTIAL_KIND,
  JiraApiError,
  type JiraOptions,
  adfText,
  createJiraTransport,
  isCloud,
  isJiraScopeMismatch,
  jiraErrorMessage,
  jiraTracker,
  parseJiraCredentialOptions,
} from './tracker.ts'

/** Maximum characters kept per Jira issue comment when reading feedback. */
export const JIRA_COMMENT_MAX_CHARS = 4000

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/u
const BOARD_PAGE = 50
const MAX_BOARDS = 500
const ISSUE_PAGE = 50
const CHANGELOG_PAGE = 100

/** The Jira account behind the configured credentials. */
export interface JiraUser {
  id: string
  username?: string
  displayName: string
  email?: string
  avatarUrl?: string
}

/** An Agile board visible to the Jira account. */
export interface JiraBoard {
  id: number
  name: string
  type: 'scrum' | 'kanban' | 'simple'
  projectKey?: string
  projectName?: string
  url?: string
}

/** One workflow status mapped onto a board column. */
export interface JiraBoardStatus {
  id: string
  name: string
  category?: IssueCategory
}

/** One column of a Jira Agile board with its mapped workflow statuses. */
export interface JiraBoardColumn {
  name: string
  statuses: JiraBoardStatus[]
}

/** Board workflow layout read from Jira Agile configuration. */
export interface JiraBoardConfig {
  boardId: number
  name: string
  projectKey?: string
  columns: JiraBoardColumn[]
}

/** An issue returned when polling a board for recent updates in testing statuses. */
export interface JiraBoardIssue {
  key: string
  title: string
  statusId?: string
  status?: string
  category?: IssueCategory
  type?: string
  createdAt?: string
  updatedAt?: string
  url?: string
}

/** One status transition from an issue's changelog. */
export interface JiraStatusTransition {
  id: string
  at: string
  author?: string
  fromId?: string
  fromName?: string
  toId?: string
  toName?: string
}

/** One comment on a Jira issue, flattened to plain text. */
export interface JiraIssueComment {
  id: string
  authorId?: string
  authorName: string
  authorAvatarUrl?: string
  createdAt: string
  updatedAt?: string
  body: string
}

export interface JiraRemoteLink {
  id: string
  title: string
  url: string
  summary?: string
  applicationType?: string
  relationship?: string
}

/** Extended Jira client for board discovery, transition reading and QA comment posting. */
export interface JiraClient extends IssueTracker {
  readonly flavor: 'cloud' | 'datacenter'
  readonly siteUrl: string
  currentUser(): Promise<JiraUser>
  listBoards(): Promise<JiraBoard[]>
  boardConfiguration(boardId: number, options?: { projectKey?: string }): Promise<JiraBoardConfig>
  listBoardIssues(
    boardId: number,
    query: {
      statusIds: readonly string[]
      updatedSince: string
      limit?: number
      projectKey?: string
    },
  ): Promise<JiraBoardIssue[]>
  issueTransitions(key: string): Promise<JiraStatusTransition[]>
  issueComments(
    key: string,
    options?: { since?: string; limit?: number },
  ): Promise<JiraIssueComment[]>
  issueRemoteLinks(key: string): Promise<JiraRemoteLink[]>
  postComment(key: string, doc: JiraDoc): Promise<{ id: string; url?: string }>
  updateComment(key: string, commentId: string, doc: JiraDoc): Promise<{ id: string; url?: string }>
  searchUsers(query: string, limit?: number): Promise<JiraPerson[]>
  searchAssignableUsers(input: {
    query?: string
    issueKey?: string
    projectKey?: string
    limit?: number
  }): Promise<JiraPerson[]>
  searchIssues(jql: string, options?: { limit?: number }): Promise<JiraRichIssueSummary[]>
  searchIssuesPage(
    jql: string,
    options?: { limit?: number; nextPageToken?: string; startAt?: number },
  ): Promise<JiraSearchPage>
  searchIssuesForIndex(
    jql: string,
    options?: { limit?: number; nextPageToken?: string; startAt?: number },
  ): Promise<JiraIndexSearchPage>
  countIssues(jql?: string): Promise<number | undefined>
  richIssue(key: string): Promise<JiraRichIssue | undefined>
  createIssue(input: JiraCreateIssueInput): Promise<{ key: string; id: string; url?: string }>
  listAccessibleProjects(): Promise<{ key: string; name: string }[]>
  getCreateMeta(projectKey: string, issueType?: string): Promise<JiraProjectCreateMeta>
  updateIssue(key: string, input: JiraUpdateIssueInput): Promise<void>
  listIssueLinkTypes(): Promise<JiraIssueLinkType[]>
  linkIssues(input: {
    key: string
    targetKey: string
    relationship?: string
  }): Promise<{ linkType: string; relationship: string; targetKey: string }>
  unlinkIssues(
    key: string,
    input: { linkId?: string; targetKey?: string; relationship?: string },
  ): Promise<number>
  transitionIssue(
    key: string,
    targetStatusOrTransitionId: string,
    options?: JiraTransitionIssueOptions,
  ): Promise<JiraTransitionIssueResult>
  setIssueProperty(key: string, propertyKey: string, value: unknown): Promise<void>
  downloadAttachment(
    attachmentId: string,
    maxBytes?: number,
  ): Promise<{ filename: string; mimeType: string; size: number; bytes: Uint8Array }>
  uploadAttachment(
    key: string,
    file: { filename: string; bytes: Uint8Array; mimeType?: string },
  ): Promise<JiraAttachment>
  setCurrentUserAvatar?(input: {
    bytes: Uint8Array
    filename: string
    contentType: string
  }): Promise<void>
  fetchCurrentUserAvatar?(
    maxBytes?: number,
  ): Promise<{ bytes: Uint8Array; contentType: string } | undefined>
}

const categories: Record<string, IssueCategory> = {
  new: 'todo',
  indeterminate: 'doing',
  done: 'done',
}

const userSchema = z.object({
  accountId: z.string().optional(),
  key: z.string().optional(),
  name: z.string().optional(),
  displayName: z.string().optional(),
  emailAddress: z.string().optional(),
  avatarUrls: z.record(z.string(), z.string()).optional(),
})

const boardSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  type: z.string().optional(),
  location: z
    .object({
      projectKey: z.string().optional(),
      projectName: z.string().optional(),
      displayName: z.string().optional(),
    })
    .optional(),
})

const boardsPageSchema = z.object({
  values: z.array(boardSchema),
  isLast: z.boolean().optional(),
  total: z.number().optional(),
})

const boardConfigSchema = z.object({
  id: z.number().int().optional(),
  name: z.string().optional(),
  location: z.object({ projectKey: z.string().optional() }).optional(),
  columnConfig: z
    .object({
      columns: z.array(
        z.object({
          name: z.string(),
          statuses: z
            .array(
              z.object({
                id: z.string(),
                name: z.string().optional(),
                statusCategory: z.object({ key: z.string().optional() }).optional(),
              }),
            )
            .optional(),
        }),
      ),
    })
    .optional(),
})

const statusRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  statusCategory: z.object({ key: z.string().optional() }).optional(),
})

const projectSchema = z.object({
  id: z.union([z.string(), z.number()]),
  key: z.string(),
  name: z.string(),
  archived: z.boolean().optional(),
  deleted: z.boolean().optional(),
})

const projectsPageSchema = z.object({
  values: z.array(projectSchema),
  isLast: z.boolean().optional(),
  total: z.number().optional(),
})

const projectIssueTypeStatusesSchema = z.object({
  name: z.string().optional(),
  statuses: z.array(statusRecordSchema).optional(),
})

const agileIssueSchema = z.object({
  key: z.string(),
  fields: z.object({
    summary: z.string().nullish(),
    created: z.string().nullish(),
    updated: z.string().nullish(),
    issuetype: z.object({ name: z.string().optional() }).nullish(),
    status: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
        statusCategory: z.object({ key: z.string().optional() }).optional(),
      })
      .nullish(),
  }),
})

const agileIssuesPageSchema = z.object({
  issues: z.array(agileIssueSchema),
  total: z.number().optional(),
})

const changelogHistorySchema = z.object({
  id: z.union([z.string(), z.number()]),
  created: z.string(),
  author: z.object({ displayName: z.string().optional() }).nullish(),
  items: z.array(
    z.object({
      field: z.string().optional(),
      fieldId: z.string().optional(),
      from: z.string().nullish(),
      fromString: z.string().nullish(),
      to: z.string().nullish(),
      toString: z.string().nullish(),
    }),
  ),
})

const cloudChangelogPageSchema = z.object({
  values: z.array(changelogHistorySchema),
  isLast: z.boolean().optional(),
  total: z.number().optional(),
})

const dcChangelogSchema = z.object({
  changelog: z
    .object({
      histories: z.array(changelogHistorySchema).optional(),
    })
    .optional(),
})

const commentAuthorSchema = z
  .object({
    accountId: z.string().optional(),
    key: z.string().optional(),
    name: z.string().optional(),
    displayName: z.string().optional(),
    avatarUrls: z.record(z.string(), z.string()).optional(),
  })
  .nullish()

const remoteLinkSchema = z.object({
  id: z.union([z.string(), z.number()]),
  relationship: z.string().optional(),
  application: z.object({ type: z.string().optional() }).optional(),
  object: z.object({
    url: z.string(),
    title: z.string().optional(),
    summary: z.string().optional(),
  }),
})

const commentItemSchema = z.object({
  id: z.union([z.string(), z.number()]),
  author: commentAuthorSchema,
  created: z.string(),
  updated: z.string().optional(),
  body: z.unknown(),
})

const commentsPageSchema = z.object({
  comments: z.array(commentItemSchema),
  total: z.number().optional(),
})

const commentPostedSchema = z.object({
  id: z.union([z.string(), z.number()]),
})

const avatarIdSchema = z.object({
  id: z.union([z.string(), z.number()]),
})

const avatarCropSchema = z.object({
  cropperWidth: z.number().optional(),
  cropperOffsetX: z.number().optional(),
  cropperOffsetY: z.number().optional(),
  needsCropping: z.boolean().optional(),
  url: z.string().optional(),
})

const recordCookies = (headers: Headers, jar: Map<string, string>) => {
  const list =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (() => {
          const single = headers.get('set-cookie')
          return single ? [single] : []
        })()
  for (const header of list) {
    const pair = header.split(';', 1)[0]?.trim()
    if (!pair) continue
    const eq = pair.indexOf('=')
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
  }
}

const cookieHeader = (jar: Map<string, string>): string | undefined =>
  jar.size ? [...jar.entries()].map(([name, val]) => `${name}=${val}`).join('; ') : undefined

const TESTING_NAME =
  /\b(?:qa|test|testing|verif\w*|uat|ready\s+for\s+(?:qa|test\w*)|in\s+(?:qa|test\w*))\b/iu

/**
 * Status IDs of `columns` whose column name or status name looks like a QA / testing stage.
 * Returns empty when nothing matches, leaving selection to the board editor.
 */
export function suggestTestingStatuses(columns: readonly JiraBoardColumn[]): string[] {
  const picked = new Set<string>()
  for (const column of columns) {
    const columnMatches = TESTING_NAME.test(column.name)
    for (const status of column.statuses) {
      if (columnMatches || TESTING_NAME.test(status.name)) picked.add(status.id)
    }
  }
  return [...picked]
}

const pad2 = (n: number) => String(n).padStart(2, '0')

const jqlTimestamp = (iso: string): string => {
  const ms = Date.parse(iso)
  const safe = Number.isFinite(ms) ? new Date(Math.max(0, ms - 5 * 60_000)) : new Date(0)
  return `${safe.getUTCFullYear()}-${pad2(safe.getUTCMonth() + 1)}-${pad2(safe.getUTCDate())} ${pad2(safe.getUTCHours())}:${pad2(safe.getUTCMinutes())}`
}

const extractTransitions = (
  histories: readonly z.infer<typeof changelogHistorySchema>[],
): JiraStatusTransition[] => {
  const found: JiraStatusTransition[] = []
  for (const history of histories) {
    for (const item of history.items) {
      const isStatus = item.fieldId === 'status' || item.field?.toLowerCase() === 'status'
      if (!isStatus) continue
      found.push({
        id: String(history.id),
        at: history.created,
        ...(history.author?.displayName ? { author: history.author.displayName } : {}),
        ...(item.from ? { fromId: item.from } : {}),
        ...(item.fromString ? { fromName: item.fromString } : {}),
        ...(item.to ? { toId: item.to } : {}),
        ...(item.toString ? { toName: item.toString } : {}),
      })
    }
  }
  return found.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
}

const boardTypeOf = (raw: string | undefined): JiraBoard['type'] =>
  raw === 'scrum' ? 'scrum' : raw === 'kanban' ? 'kanban' : 'simple'

const boardWebUrl = (root: string, board: z.infer<typeof boardSchema>): string => {
  const key = board.location?.projectKey
  return key
    ? `${root}/browse/${encodeURIComponent(key)}`
    : `${root}/secure/RapidBoard.jspa?rapidView=${board.id}`
}

const parseProjectId = (raw: string | number): number | undefined => {
  const num = typeof raw === 'number' ? raw : Number.parseInt(raw, 10)
  return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

const projectFallbackBoardId = (projectId: number): number => -projectId

const projectIdFromFallback = (boardId: number): number | undefined =>
  boardId < 0 ? -boardId : undefined

const categoryColumnOrder: { key: IssueCategory | 'other'; label: string }[] = [
  { key: 'todo', label: 'To Do' },
  { key: 'doing', label: 'In Progress' },
  { key: 'done', label: 'Done' },
  { key: 'other', label: 'Statuses' },
]

const groupStatusesIntoColumns = (statuses: readonly JiraBoardStatus[]): JiraBoardColumn[] => {
  const byCategory = new Map<IssueCategory | 'other', JiraBoardStatus[]>()
  for (const status of statuses) {
    const bucket = status.category ?? 'other'
    const list = byCategory.get(bucket)
    if (list) list.push(status)
    else byCategory.set(bucket, [status])
  }
  const columns: JiraBoardColumn[] = []
  for (const { key, label } of categoryColumnOrder) {
    const list = byCategory.get(key)
    if (list?.length) columns.push({ name: label, statuses: list })
  }
  return columns
}

/**
 * Creates a `JiraClient` for one Jira site: read-only `IssueTracker` lookups plus Agile board
 * discovery, column/status resolution, changelog transitions, issue comments and native ADF/Wiki
 * comment writing. Requests never follow redirects and never leak credentials in errors.
 */
export function jiraClient(options: JiraOptions): JiraClient {
  const base = new URL(options.url.replace(/\/+$/u, ''))
  const root = base.href.replace(/\/+$/u, '')
  const flavor = options.flavor ?? (isCloud(base) ? 'cloud' : 'datacenter')
  const api = flavor === 'cloud' ? `${root}/rest/api/3` : `${root}/rest/api/2`
  const agile = `${root}/rest/agile/1.0`
  const browse = base.hostname === 'api.atlassian.com' ? undefined : `${root}/browse`
  const projects = options.projects?.length ? new Set(options.projects) : undefined
  const send = createJiraTransport(base, options)
  const authorization =
    options.auth.kind === 'basic'
      ? `Basic ${btoa(`${options.auth.email}:${options.auth.token}`)}`
      : `Bearer ${options.auth.token}`
  const tracker = jiraTracker({ ...options, fetch: send })

  const allowedProject = (projectKey: string) =>
    /^[A-Z][A-Z0-9_]+$/u.test(projectKey) && (!projects || projects.has(projectKey))

  const allowedKey = (key: string) =>
    KEY.test(key) && allowedProject(key.slice(0, key.lastIndexOf('-')))

  const request = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<{ status: number; body: unknown }> => {
    let response: Response
    try {
      response = await send(url, {
        method,
        headers: {
          Authorization: authorization,
          Accept: 'application/json',
          ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
        redirect: 'error',
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new JiraApiError(
        0,
        `Jira ${method} ${new URL(url).pathname} failed: ${reason.slice(0, 300)}`,
      )
    }
    const text = await response.text()
    let body: unknown
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      body = undefined
    }
    return { status: response.status, body }
  }

  let statusCache: Promise<Map<string, JiraBoardStatus>> | undefined

  const statusesById = (): Promise<Map<string, JiraBoardStatus>> => {
    statusCache ??= request('GET', `${api}/status`)
      .then(({ status, body }) => {
        if (status !== 200) return new Map<string, JiraBoardStatus>()
        const parsed = z.array(statusRecordSchema).safeParse(body)
        if (!parsed.success) return new Map<string, JiraBoardStatus>()
        return new Map(
          parsed.data.map((entry) => {
            const category = categories[entry.statusCategory?.key ?? '']
            return [
              entry.id,
              {
                id: entry.id,
                name: entry.name,
                ...(category ? { category } : {}),
              },
            ]
          }),
        )
      })
      .catch(() => new Map<string, JiraBoardStatus>())
    return statusCache
  }

  const ops = createJiraOperations({
    flavor,
    api,
    browse,
    authorization,
    send,
    allowedKey,
    allowedProject,
    request,
  })

  const readCurrentUser = async (): Promise<JiraUser> => {
    const { status, body } = await request('GET', `${api}/myself`)
    if (status !== 200) {
      if (flavor === 'cloud' && isJiraScopeMismatch(status, body)) {
        const email = options.auth.kind === 'basic' ? options.auth.email : undefined
        const localPart = email?.split('@')[0]?.trim()
        return {
          id: email ?? 'jira-scoped-token',
          displayName: localPart || 'Jira service account',
          ...(email ? { email } : {}),
        }
      }
      throw jiraErrorMessage('myself', status, body)
    }
    const parsed = userSchema.safeParse(body)
    if (!parsed.success) throw new JiraApiError(status, 'Jira myself returned unexpected data')
    const data = parsed.data
    const id = data.accountId ?? data.key ?? data.name ?? data.displayName ?? 'jira-bot'
    const avatarUrl = data.avatarUrls?.['48x48'] ?? Object.values(data.avatarUrls ?? {})[0]
    return {
      id,
      ...(data.name ? { username: data.name } : {}),
      displayName: data.displayName ?? data.name ?? id,
      ...(data.emailAddress ? { email: data.emailAddress } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    }
  }

  const listProjectsAsBoards = async (): Promise<JiraBoard[]> => {
    const boards: JiraBoard[] = []
    let startAt = 0
    while (boards.length < MAX_BOARDS) {
      const params = new URLSearchParams({
        startAt: String(startAt),
        maxResults: String(BOARD_PAGE),
      })
      // oxlint-disable-next-line no-await-in-loop -- sequential pagination over Jira projects
      const { status, body } = await request('GET', `${api}/project/search?${params.toString()}`)
      if (status !== 200) throw jiraErrorMessage('projects', status, body)
      const parsed = projectsPageSchema.safeParse(body)
      if (!parsed.success) throw new JiraApiError(status, 'Jira projects returned unexpected data')
      for (const raw of parsed.data.values) {
        if (raw.archived || raw.deleted) continue
        if (projects && !projects.has(raw.key)) continue
        const numericId = parseProjectId(raw.id)
        if (!numericId) continue
        boards.push({
          id: projectFallbackBoardId(numericId),
          name: `${raw.name} (${raw.key})`,
          type: 'simple',
          projectKey: raw.key,
          projectName: raw.name,
          url: `${root}/browse/${encodeURIComponent(raw.key)}`,
        })
      }
      if (
        parsed.data.isLast ||
        parsed.data.values.length < BOARD_PAGE ||
        (parsed.data.total !== undefined &&
          startAt + parsed.data.values.length >= parsed.data.total)
      ) {
        break
      }
      startAt += parsed.data.values.length
    }
    return boards
  }

  const readProjectConfig = async (
    boardId: number,
    projectKeyOrId: string,
  ): Promise<JiraBoardConfig> => {
    const { status, body } = await request(
      'GET',
      `${api}/project/${encodeURIComponent(projectKeyOrId)}/statuses`,
    )
    if (status !== 200) throw jiraErrorMessage(`project ${projectKeyOrId} statuses`, status, body)
    const parsed = z.array(projectIssueTypeStatusesSchema).safeParse(body)
    if (!parsed.success) {
      throw new JiraApiError(status, 'Jira project statuses returned unexpected data')
    }
    const seen = new Map<string, JiraBoardStatus>()
    for (const issueType of parsed.data) {
      for (const entry of issueType.statuses ?? []) {
        if (seen.has(entry.id)) continue
        const category = categories[entry.statusCategory?.key ?? '']
        seen.set(entry.id, {
          id: entry.id,
          name: entry.name,
          ...(category ? { category } : {}),
        })
      }
    }
    return {
      boardId,
      name: projectKeyOrId,
      ...(/^[A-Z][A-Z0-9_]+$/u.test(projectKeyOrId) ? { projectKey: projectKeyOrId } : {}),
      columns: groupStatusesIntoColumns([...seen.values()]),
    }
  }

  const searchProjectIssues = async (
    projectKey: string,
    jql: string,
    limit: number,
  ): Promise<JiraBoardIssue[]> => {
    const found: JiraBoardIssue[] = []
    const fullJql = `project = "${projectKey}" AND ${jql}`
    if (flavor === 'cloud') {
      let nextPageToken: string | undefined
      while (found.length < limit) {
        const pageSize = Math.min(ISSUE_PAGE, limit - found.length)
        const params = new URLSearchParams({
          jql: fullJql,
          fields: 'summary,status,issuetype,created,updated',
          maxResults: String(pageSize),
          ...(nextPageToken ? { nextPageToken } : {}),
        })
        // oxlint-disable-next-line no-await-in-loop -- sequential pagination of JQL issues
        const { status, body } = await request('GET', `${api}/search/jql?${params.toString()}`)
        if (status !== 200) throw jiraErrorMessage(`project ${projectKey} issues`, status, body)
        const parsed = agileIssuesPageSchema
          .extend({ nextPageToken: z.string().optional(), isLast: z.boolean().optional() })
          .safeParse(body)
        if (!parsed.success) {
          throw new JiraApiError(status, 'Jira project issues returned unexpected data')
        }
        pushBoardIssues(parsed.data.issues, found)
        if (
          parsed.data.isLast ||
          !parsed.data.nextPageToken ||
          parsed.data.issues.length < pageSize
        ) {
          break
        }
        nextPageToken = parsed.data.nextPageToken
      }
      return found
    }

    let startAt = 0
    while (found.length < limit) {
      const pageSize = Math.min(ISSUE_PAGE, limit - found.length)
      const params = new URLSearchParams({
        jql: fullJql,
        fields: 'summary,status,issuetype,created,updated',
        startAt: String(startAt),
        maxResults: String(pageSize),
      })
      // oxlint-disable-next-line no-await-in-loop -- sequential pagination of JQL issues
      const { status, body } = await request('GET', `${api}/search?${params.toString()}`)
      if (status !== 200) throw jiraErrorMessage(`project ${projectKey} issues`, status, body)
      const parsed = agileIssuesPageSchema.safeParse(body)
      if (!parsed.success) {
        throw new JiraApiError(status, 'Jira project issues returned unexpected data')
      }
      pushBoardIssues(parsed.data.issues, found)
      if (
        parsed.data.issues.length < pageSize ||
        (parsed.data.total !== undefined &&
          startAt + parsed.data.issues.length >= parsed.data.total)
      ) {
        break
      }
      startAt += parsed.data.issues.length
    }
    return found
  }

  const readBoardConfig = async (
    boardId: number,
    configOptions?: { projectKey?: string },
  ): Promise<JiraBoardConfig> => {
    const fallbackProjectId = projectIdFromFallback(boardId)
    if (fallbackProjectId !== undefined) {
      return readProjectConfig(boardId, configOptions?.projectKey ?? String(fallbackProjectId))
    }
    const [{ status, body }, catalog] = await Promise.all([
      request('GET', `${agile}/board/${boardId}/configuration`),
      statusesById(),
    ])
    if (status !== 200) {
      if (
        flavor === 'cloud' &&
        isJiraScopeMismatch(status, body) &&
        configOptions?.projectKey &&
        allowedProject(configOptions.projectKey)
      ) {
        return readProjectConfig(boardId, configOptions.projectKey)
      }
      throw jiraErrorMessage(`board ${boardId} configuration`, status, body)
    }
    const parsed = boardConfigSchema.safeParse(body)
    if (!parsed.success)
      throw new JiraApiError(status, 'Jira board configuration returned unexpected data')
    const columns: JiraBoardColumn[] = (parsed.data.columnConfig?.columns ?? []).map((col) => ({
      name: col.name,
      statuses: (col.statuses ?? []).map((entry) => {
        const known = catalog.get(entry.id)
        const category = categories[entry.statusCategory?.key ?? ''] ?? known?.category
        return {
          id: entry.id,
          name: entry.name ?? known?.name ?? col.name,
          ...(category ? { category } : {}),
        }
      }),
    }))
    return {
      boardId,
      name: parsed.data.name ?? `Board ${boardId}`,
      ...(parsed.data.location?.projectKey ? { projectKey: parsed.data.location.projectKey } : {}),
      columns,
    }
  }

  const pushBoardIssues = (
    rawIssues: readonly z.infer<typeof agileIssueSchema>[],
    out: JiraBoardIssue[],
  ) => {
    for (const raw of rawIssues) {
      if (!allowedKey(raw.key)) continue
      const category = categories[raw.fields.status?.statusCategory?.key ?? '']
      out.push({
        key: raw.key,
        title: raw.fields.summary ?? raw.key,
        ...(raw.fields.status?.id ? { statusId: raw.fields.status.id } : {}),
        ...(raw.fields.status?.name ? { status: raw.fields.status.name } : {}),
        ...(category ? { category } : {}),
        ...(raw.fields.issuetype?.name ? { type: raw.fields.issuetype.name } : {}),
        ...(raw.fields.created ? { createdAt: raw.fields.created } : {}),
        ...(raw.fields.updated ? { updatedAt: raw.fields.updated } : {}),
        ...(browse ? { url: `${browse}/${raw.key}` } : {}),
      })
    }
  }

  return {
    provider: tracker.provider,
    flavor,
    siteUrl: root,
    issues: tracker.issues.bind(tracker),
    ...(tracker.issue ? { issue: tracker.issue.bind(tracker) } : {}),
    ...ops,

    currentUser: readCurrentUser,

    async listBoards() {
      const boards: JiraBoard[] = []
      let startAt = 0
      while (boards.length < MAX_BOARDS) {
        const params = new URLSearchParams({
          startAt: String(startAt),
          maxResults: String(BOARD_PAGE),
        })
        // oxlint-disable-next-line no-await-in-loop -- sequential pagination over Jira Agile boards
        const { status, body } = await request('GET', `${agile}/board?${params.toString()}`)
        if (status !== 200) {
          if (flavor === 'cloud' && startAt === 0 && isJiraScopeMismatch(status, body)) {
            return listProjectsAsBoards()
          }
          throw jiraErrorMessage('boards', status, body)
        }
        const parsed = boardsPageSchema.safeParse(body)
        if (!parsed.success) throw new JiraApiError(status, 'Jira boards returned unexpected data')
        for (const raw of parsed.data.values) {
          const projectKey = raw.location?.projectKey
          if (projects && projectKey && !projects.has(projectKey)) continue
          const projectName = raw.location?.projectName ?? raw.location?.displayName
          boards.push({
            id: raw.id,
            name: raw.name,
            type: boardTypeOf(raw.type),
            ...(projectKey ? { projectKey } : {}),
            ...(projectName ? { projectName } : {}),
            ...(browse ? { url: boardWebUrl(root, raw) } : {}),
          })
        }
        if (
          parsed.data.isLast ||
          parsed.data.values.length < BOARD_PAGE ||
          (parsed.data.total !== undefined &&
            startAt + parsed.data.values.length >= parsed.data.total)
        ) {
          break
        }
        startAt += parsed.data.values.length
      }
      return boards
    },

    boardConfiguration: readBoardConfig,

    async listBoardIssues(boardId, query) {
      const cleanIds = query.statusIds.filter((id) => /^\w[\w -]{0,80}$/u.test(id))
      if (!cleanIds.length) return []
      const limit = Math.min(Math.max(query.limit ?? 100, 1), 200)
      const quoted = cleanIds.map((id) => (/^\d+$/u.test(id) ? id : `"${id.replaceAll('"', '')}"`))
      const jql = `status in (${quoted.join(',')}) AND updated >= "${jqlTimestamp(query.updatedSince)}" ORDER BY updated ASC`
      const fallbackProjectId = projectIdFromFallback(boardId)
      if (fallbackProjectId !== undefined) {
        const projectKey = query.projectKey
        if (!projectKey || !allowedProject(projectKey)) return []
        return searchProjectIssues(projectKey, jql, limit)
      }
      const found: JiraBoardIssue[] = []
      let startAt = 0
      while (found.length < limit) {
        const pageSize = Math.min(ISSUE_PAGE, limit - found.length)
        const params = new URLSearchParams({
          jql,
          fields: 'summary,status,issuetype,created,updated',
          startAt: String(startAt),
          maxResults: String(pageSize),
        })
        // oxlint-disable-next-line no-await-in-loop -- sequential pagination of board issues
        const { status, body } = await request(
          'GET',
          `${agile}/board/${boardId}/issue?${params.toString()}`,
        )
        if (status !== 200) {
          if (flavor === 'cloud' && (status === 401 || status === 410) && startAt === 0) {
            const projectKey =
              query.projectKey ??
              (await readBoardConfig(boardId).catch(() => undefined))?.projectKey
            if (projectKey && allowedProject(projectKey)) {
              return searchProjectIssues(projectKey, jql, limit)
            }
          }
          throw jiraErrorMessage(`board ${boardId} issues`, status, body)
        }
        const parsed = agileIssuesPageSchema.safeParse(body)
        if (!parsed.success)
          throw new JiraApiError(status, 'Jira board issues returned unexpected data')
        pushBoardIssues(parsed.data.issues, found)
        if (
          parsed.data.issues.length < pageSize ||
          (parsed.data.total !== undefined &&
            startAt + parsed.data.issues.length >= parsed.data.total)
        ) {
          break
        }
        startAt += parsed.data.issues.length
      }
      return found
    },

    async issueTransitions(key) {
      if (!allowedKey(key)) return []
      if (flavor === 'cloud') {
        const histories: z.infer<typeof changelogHistorySchema>[] = []
        let startAt = 0
        for (let page = 0; page < 5; page++) {
          const params = new URLSearchParams({
            startAt: String(startAt),
            maxResults: String(CHANGELOG_PAGE),
          })
          // oxlint-disable-next-line no-await-in-loop -- sequential changelog pages
          const { status, body } = await request(
            'GET',
            `${api}/issue/${key}/changelog?${params.toString()}`,
          )
          if (status === 404 || status === 403 || status === 401) return []
          if (status !== 200) throw jiraErrorMessage(`issue ${key} changelog`, status, body)
          const parsed = cloudChangelogPageSchema.safeParse(body)
          if (!parsed.success) return []
          histories.push(...parsed.data.values)
          if (
            parsed.data.isLast ||
            parsed.data.values.length < CHANGELOG_PAGE ||
            (parsed.data.total !== undefined &&
              startAt + parsed.data.values.length >= parsed.data.total)
          ) {
            break
          }
          startAt += parsed.data.values.length
        }
        return extractTransitions(histories)
      }
      const { status, body } = await request(
        'GET',
        `${api}/issue/${key}?fields=created&expand=changelog`,
      )
      if (status === 404 || status === 403 || status === 401) return []
      if (status !== 200) throw jiraErrorMessage(`issue ${key} changelog`, status, body)
      const parsed = dcChangelogSchema.safeParse(body)
      return parsed.success ? extractTransitions(parsed.data.changelog?.histories ?? []) : []
    },

    async issueComments(key, query = {}) {
      if (!allowedKey(key)) return []
      const limit = Math.min(Math.max(query.limit ?? 50, 1), 100)
      const params = new URLSearchParams({
        maxResults: String(limit),
        orderBy: '-created',
      })
      const { status, body } = await request(
        'GET',
        `${api}/issue/${key}/comment?${params.toString()}`,
      )
      if (status === 404 || status === 403 || status === 401) return []
      if (status !== 200) throw jiraErrorMessage(`issue ${key} comments`, status, body)
      const parsed = commentsPageSchema.safeParse(body)
      if (!parsed.success) return []
      const sinceMs = query.since ? Date.parse(query.since) : undefined
      return parsed.data.comments
        .filter((item) =>
          sinceMs !== undefined && Number.isFinite(sinceMs)
            ? Date.parse(item.created) > sinceMs
            : true,
        )
        .map((item): JiraIssueComment => {
          const text = (typeof item.body === 'string' ? item.body : adfText(item.body))
            .replace(/\n{3,}/gu, '\n\n')
            .trim()
            .slice(0, JIRA_COMMENT_MAX_CHARS)
          const authorId = item.author?.accountId ?? item.author?.key ?? item.author?.name
          const authorAvatarUrl =
            item.author?.avatarUrls?.['48x48'] ?? Object.values(item.author?.avatarUrls ?? {})[0]
          return {
            id: String(item.id),
            ...(authorId ? { authorId } : {}),
            authorName: item.author?.displayName ?? item.author?.name ?? 'Unknown',
            ...(authorAvatarUrl ? { authorAvatarUrl } : {}),
            createdAt: item.created,
            ...(item.updated ? { updatedAt: item.updated } : {}),
            body: text,
          }
        })
        .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    },

    async issueRemoteLinks(key) {
      if (!allowedKey(key)) return []
      const { status, body } = await request('GET', `${api}/issue/${key}/remotelink`)
      if (status === 404 || status === 403 || status === 401) return []
      if (status !== 200) throw jiraErrorMessage(`issue ${key} remote links`, status, body)
      const parsed = z.array(remoteLinkSchema).safeParse(body)
      if (!parsed.success) return []
      return parsed.data.map((item) => ({
        id: String(item.id),
        title: item.object.title?.trim() || item.object.url,
        url: item.object.url,
        ...(item.object.summary?.trim() ? { summary: item.object.summary.trim() } : {}),
        ...(item.application?.type ? { applicationType: item.application.type } : {}),
        ...(item.relationship ? { relationship: item.relationship } : {}),
      }))
    },

    async postComment(key, doc) {
      if (!allowedKey(key)) throw new JiraApiError(400, `Issue key ${key} is not allowed`)
      const commentBody = flavor === 'cloud' ? renderJiraAdf(doc) : renderJiraWiki(doc)
      const { status, body } = await request('POST', `${api}/issue/${key}/comment`, {
        body: commentBody,
      })
      if (status !== 201 && status !== 200)
        throw jiraErrorMessage(`comment on ${key}`, status, body)
      const parsed = commentPostedSchema.safeParse(body)
      if (!parsed.success)
        throw new JiraApiError(status, 'Jira comment post returned unexpected data')
      const id = String(parsed.data.id)
      return {
        id,
        ...(browse ? { url: `${browse}/${key}?focusedCommentId=${id}#comment-${id}` } : {}),
      }
    },

    async updateComment(key, commentId, doc) {
      if (!allowedKey(key)) throw new JiraApiError(400, `Issue key ${key} is not allowed`)
      const commentBody = flavor === 'cloud' ? renderJiraAdf(doc) : renderJiraWiki(doc)
      const { status, body } = await request(
        'PUT',
        `${api}/issue/${key}/comment/${encodeURIComponent(commentId)}`,
        { body: commentBody },
      )
      if (status !== 200)
        throw jiraErrorMessage(`update comment ${commentId} on ${key}`, status, body)
      const parsed = commentPostedSchema.safeParse(body)
      const id = parsed.success ? String(parsed.data.id) : commentId
      return {
        id,
        ...(browse ? { url: `${browse}/${key}?focusedCommentId=${id}#comment-${id}` } : {}),
      }
    },

    async setCurrentUserAvatar(input) {
      if (flavor === 'cloud') {
        throw new JiraApiError(
          409,
          'Jira Cloud manages user avatars in Atlassian Account settings, not via REST API tokens',
        )
      }
      const me = await readCurrentUser()
      const username = me.username ?? me.id
      const jar = new Map<string, string>()

      const rawFetch = async (
        method: 'POST' | 'PUT',
        url: string,
        init: { headers?: Record<string, string>; body?: RequestInit['body'] },
      ) => {
        const cookie = cookieHeader(jar)
        const response = await send(url, {
          method,
          headers: {
            Authorization: authorization,
            Accept: 'application/json',
            'X-Atlassian-Token': 'no-check',
            ...(cookie ? { Cookie: cookie } : {}),
            ...init.headers,
          },
          ...(init.body !== undefined ? { body: init.body } : {}),
          redirect: 'error',
        })
        recordCookies(response.headers, jar)
        const text = await response.text()
        let body: unknown
        try {
          body = text ? JSON.parse(text) : undefined
        } catch {
          body = undefined
        }
        return { status: response.status, body }
      }

      const encodedUser = encodeURIComponent(username)
      const encodedName = encodeURIComponent(input.filename)
      let tempRes = await rawFetch(
        'POST',
        `${api}/user/avatar/temporary?username=${encodedUser}&filename=${encodedName}&size=${input.bytes.byteLength}`,
        {
          headers: { 'Content-Type': input.contentType },
          body: new Uint8Array(input.bytes),
        },
      )
      if (tempRes.status === 404 || tempRes.status === 415) {
        const form = new FormData()
        form.append(
          'avatar',
          new Blob([new Uint8Array(input.bytes)], { type: input.contentType }),
          input.filename,
        )
        tempRes = await rawFetch('POST', `${api}/avatar/user/temporary?username=${encodedUser}`, {
          body: form,
        })
      }
      if (tempRes.status !== 200 && tempRes.status !== 201) {
        throw jiraErrorMessage('upload temporary avatar', tempRes.status, tempRes.body)
      }

      const direct = avatarIdSchema.safeParse(tempRes.body)
      let avatarId: string
      if (direct.success) {
        avatarId = String(direct.data.id)
      } else {
        const cropParsed = avatarCropSchema.safeParse(tempRes.body)
        const crop = cropParsed.success ? cropParsed.data : {}
        const cropPayload = JSON.stringify({
          cropperOffsetX: crop.cropperOffsetX ?? 0,
          cropperOffsetY: crop.cropperOffsetY ?? 0,
          cropperWidth: crop.cropperWidth ?? 48,
          needsCropping: crop.needsCropping ?? true,
          ...(crop.url ? { url: crop.url } : {}),
        })
        let cropRes = await rawFetch('POST', `${api}/user/avatar?username=${encodedUser}`, {
          headers: { 'Content-Type': 'application/json' },
          body: cropPayload,
        })
        if (cropRes.status === 404) {
          cropRes = await rawFetch(
            'POST',
            `${api}/avatar/user/temporaryCrop?username=${encodedUser}`,
            {
              headers: { 'Content-Type': 'application/json' },
              body: cropPayload,
            },
          )
        }
        if (cropRes.status !== 200 && cropRes.status !== 201) {
          throw jiraErrorMessage(
            'create avatar from temporary upload',
            cropRes.status,
            cropRes.body,
          )
        }
        const created = avatarIdSchema.safeParse(cropRes.body)
        if (!created.success) {
          throw new JiraApiError(cropRes.status, 'Jira avatar creation returned no avatar id')
        }
        avatarId = String(created.data.id)
      }

      const assignRes = await rawFetch('PUT', `${api}/user/avatar?username=${encodedUser}`, {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: avatarId }),
      })
      if (assignRes.status !== 200 && assignRes.status !== 204) {
        throw jiraErrorMessage('set user avatar', assignRes.status, assignRes.body)
      }
    },

    async fetchCurrentUserAvatar(maxBytes = 2 * 1024 * 1024) {
      const me = await readCurrentUser()
      if (!me.avatarUrl) return undefined
      let target: URL
      try {
        target = new URL(me.avatarUrl, root)
      } catch {
        return undefined
      }
      const response = await send(target.href, {
        method: 'GET',
        headers: target.origin === base.origin ? { Authorization: authorization } : {},
        redirect: 'error',
      }).catch(() => undefined)
      if (!response || response.status !== 200) return undefined
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return undefined
      return {
        bytes,
        contentType: response.headers.get('content-type') ?? 'image/png',
      }
    },
  }
}

/**
 * Builds a `JiraClient` from a stored `jira` credential and its revealed secret. Throws when the
 * credential kind or options are invalid.
 */
export function jiraClientFromCredential(
  credential: { kind: string; url: string; options?: Record<string, unknown> },
  secret: string,
  overrides: Pick<JiraOptions, 'fetch'> = {},
): JiraClient {
  if (credential.kind !== JIRA_CREDENTIAL_KIND)
    throw new Error(`expected a ${JIRA_CREDENTIAL_KIND} credential, got ${credential.kind}`)
  const options = parseJiraCredentialOptions(credential.options)
  return jiraClient({
    url: credential.url,
    auth:
      options.authKind === 'basic'
        ? { kind: 'basic', email: options.email, token: secret }
        : { kind: 'bearer', token: secret },
    ...(options.flavor ? { flavor: options.flavor } : {}),
    ...(options.projects ? { projects: options.projects } : {}),
    ...overrides,
  })
}
