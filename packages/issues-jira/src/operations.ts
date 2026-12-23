import type { IssueCategory } from '@holtkeeper/issues'
import { z } from 'zod'

import type { JiraDoc, JiraInline } from './doc.ts'
import { renderJiraAdf, renderJiraWiki } from './doc.ts'
import {
  JIRA_DESCRIPTION_MAX_CHARS,
  JiraApiError,
  adfText,
  jiraErrorMessage as failed,
} from './tracker.ts'

/** Default byte ceiling (5 MB) when downloading a Jira attachment into memory. */
export const JIRA_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024

export interface JiraPerson {
  id: string
  username?: string
  displayName: string
  email?: string
  avatarUrl?: string
}

export interface JiraAttachment {
  id: string
  filename: string
  mimeType: string
  size: number
  createdAt?: string
  authorName?: string
  contentUrl?: string
  thumbnailUrl?: string
}

export interface JiraAvailableTransition {
  id: string
  name: string
  toStatus: string
  toCategory?: IssueCategory
}

export type JiraCustomFieldKind =
  | 'number'
  | 'text'
  | 'textarea'
  | 'option'
  | 'multi-option'
  | 'user'
  | 'date'
  | 'datetime'
  | 'issue'
  | 'tags'

export interface JiraFieldOption {
  id?: string
  value: string
}

export interface JiraCustomFieldView {
  id: string
  name: string
  kind: JiraCustomFieldKind
  value: string | number | boolean | string[] | JiraPerson | null
  editable: boolean
  options?: JiraFieldOption[]
}

export interface JiraIssueLinkType {
  id: string
  name: string
  inward: string
  outward: string
}

export interface JiraLinkedIssue {
  id?: string
  type: string
  linkTypeName?: string
  direction: 'inward' | 'outward'
  key: string
  title?: string
  status?: string
  category?: IssueCategory
  issueType?: string
  priority?: string
}

export interface JiraRichIssueSummary {
  key: string
  projectKey: string
  projectName?: string
  title: string
  status?: string
  category?: IssueCategory
  type?: string
  priority?: string
  assignee?: JiraPerson
  reporter?: JiraPerson
  labels: string[]
  createdAt?: string
  updatedAt?: string
  url?: string
}

export interface JiraSearchPage {
  issues: JiraRichIssueSummary[]
  nextPageToken?: string
  nextStartAt?: number
  total?: number
  isLast: boolean
}

export interface JiraIndexedIssueItem {
  issue: JiraRichIssue
  comments: { authorName: string; body: string }[]
}

export interface JiraIndexSearchPage {
  items: JiraIndexedIssueItem[]
  nextPageToken?: string
  nextStartAt?: number
  total?: number
  isLast: boolean
}

export interface JiraRichIssue extends JiraRichIssueSummary {
  description?: string
  components: string[]
  fixVersions: string[]
  parent?: { key: string; title?: string; status?: string }
  subtasks: {
    key: string
    title: string
    status?: string
    category?: IssueCategory
    issueType?: string
    priority?: string
  }[]
  links: JiraLinkedIssue[]
  attachments: JiraAttachment[]
  availableTransitions: JiraAvailableTransition[]
  editablePriorities?: JiraFieldOption[]
  properties: Record<string, unknown>
  customFields: Record<string, unknown>
  customFieldDefs?: JiraCustomFieldView[]
}

export interface JiraCreateIssueInput {
  projectKey: string
  type?: string
  summary: string
  description?: string | JiraDoc
  assigneeId?: string | null
  reporterId?: string
  priority?: string
  labels?: readonly string[]
  components?: readonly string[]
  parentKey?: string
  fields?: Record<string, unknown>
  properties?: Record<string, unknown>
}

export interface JiraCreateFieldMeta {
  id: string
  name: string
  required: boolean
  kind: JiraCustomFieldKind
  system?: string
  options?: JiraFieldOption[]
}

export interface JiraIssueTypeCreateMeta {
  id: string
  name: string
  subtask: boolean
  fields: JiraCreateFieldMeta[]
}

export interface JiraProjectCreateMeta {
  projectKey: string
  issueTypes: JiraIssueTypeCreateMeta[]
}

export interface JiraUpdateIssueInput {
  summary?: string
  description?: string | JiraDoc | null
  assigneeId?: string | null
  priority?: string
  labels?: readonly string[]
  parentKey?: string | null
  fields?: Record<string, unknown>
  properties?: Record<string, unknown>
}

const categories: Record<string, IssueCategory> = {
  new: 'todo',
  indeterminate: 'doing',
  done: 'done',
}

const personSchema = z
  .object({
    accountId: z.string().optional(),
    key: z.string().optional(),
    name: z.string().optional(),
    displayName: z.string().optional(),
    emailAddress: z.string().optional(),
    avatarUrls: z.record(z.string(), z.string()).optional(),
  })
  .nullish()

const toPerson = (raw: z.infer<typeof personSchema>): JiraPerson | undefined => {
  if (!raw) return undefined
  const id = raw.accountId ?? raw.name ?? raw.key ?? raw.displayName
  if (!id) return undefined
  const avatarUrl = raw.avatarUrls?.['48x48'] ?? Object.values(raw.avatarUrls ?? {})[0]
  return {
    id,
    ...(raw.name ? { username: raw.name } : {}),
    displayName: raw.displayName ?? raw.name ?? id,
    ...(raw.emailAddress ? { email: raw.emailAddress } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
  }
}

const attachmentSchema = z.object({
  id: z.union([z.string(), z.number()]),
  filename: z.string(),
  mimeType: z.string().optional(),
  size: z.number().optional(),
  created: z.string().optional(),
  author: personSchema,
  content: z.string().optional(),
  thumbnail: z.string().optional(),
})

const toAttachment = (raw: z.infer<typeof attachmentSchema>): JiraAttachment => ({
  id: String(raw.id),
  filename: raw.filename,
  mimeType: raw.mimeType ?? 'application/octet-stream',
  size: raw.size ?? 0,
  ...(raw.created ? { createdAt: raw.created } : {}),
  ...(raw.author?.displayName
    ? { authorName: raw.author.displayName }
    : raw.author?.name
      ? { authorName: raw.author.name }
      : {}),
  ...(raw.content ? { contentUrl: raw.content } : {}),
  ...(raw.thumbnail ? { thumbnailUrl: raw.thumbnail } : {}),
})

const briefIssueFieldsSchema = z.object({
  summary: z.string().nullish(),
  issuetype: z.object({ name: z.string().optional() }).nullish(),
  priority: z.object({ name: z.string().optional() }).nullish(),
  status: z
    .object({
      name: z.string().optional(),
      statusCategory: z.object({ key: z.string().optional() }).optional(),
    })
    .nullish(),
})

const richFieldsSchema = z
  .object({
    summary: z.string().nullish(),
    description: z.unknown().optional(),
    created: z.string().nullish(),
    updated: z.string().nullish(),
    project: z
      .object({
        key: z.string().optional(),
        name: z.string().optional(),
      })
      .nullish(),
    status: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
        statusCategory: z.object({ key: z.string().optional() }).optional(),
      })
      .nullish(),
    issuetype: z.object({ name: z.string().optional() }).nullish(),
    priority: z.object({ name: z.string().optional() }).nullish(),
    assignee: personSchema,
    reporter: personSchema,
    labels: z.array(z.string()).nullish(),
    components: z.array(z.object({ name: z.string().optional() })).nullish(),
    fixVersions: z.array(z.object({ name: z.string().optional() })).nullish(),
    parent: z
      .object({
        key: z.string(),
        fields: briefIssueFieldsSchema.optional(),
      })
      .nullish(),
    subtasks: z
      .array(
        z.object({
          key: z.string(),
          fields: briefIssueFieldsSchema.optional(),
        }),
      )
      .nullish(),
    issuelinks: z
      .array(
        z.object({
          id: z.union([z.string(), z.number()]).optional(),
          type: z
            .object({
              name: z.string().optional(),
              inward: z.string().optional(),
              outward: z.string().optional(),
            })
            .optional(),
          inwardIssue: z
            .object({ key: z.string(), fields: briefIssueFieldsSchema.optional() })
            .optional(),
          outwardIssue: z
            .object({ key: z.string(), fields: briefIssueFieldsSchema.optional() })
            .optional(),
        }),
      )
      .nullish(),
    attachment: z.array(attachmentSchema).nullish(),
    comment: z
      .object({
        comments: z
          .array(
            z.object({
              author: personSchema,
              body: z.unknown().optional(),
              created: z.string().nullish(),
            }),
          )
          .nullish(),
      })
      .nullish(),
  })
  .passthrough()

const fieldSchemaShape = z.object({
  type: z.string().optional(),
  items: z.string().optional(),
  custom: z.string().optional(),
  system: z.string().optional(),
})

const editMetaFieldSchema = z.object({
  name: z.string().optional(),
  schema: fieldSchemaShape.optional(),
  allowedValues: z.array(z.unknown()).optional(),
})

const richIssueSchema = z.object({
  key: z.string(),
  fields: richFieldsSchema,
  names: z.record(z.string(), z.string()).optional(),
  schema: z.record(z.string(), fieldSchemaShape).optional(),
  editmeta: z
    .object({
      fields: z.record(z.string(), editMetaFieldSchema).optional(),
    })
    .optional(),
})

const searchPageSchema = z.object({
  issues: z.array(
    z.object({
      key: z.string(),
      fields: richFieldsSchema,
    }),
  ),
  nextPageToken: z.string().optional(),
  isLast: z.boolean().optional(),
  startAt: z.number().optional(),
  maxResults: z.number().optional(),
  total: z.number().optional(),
})

const approxCountSchema = z.object({
  count: z.number(),
})

const transitionsResponseSchema = z.object({
  transitions: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      to: z
        .object({
          name: z.string().optional(),
          statusCategory: z.object({ key: z.string().optional() }).optional(),
        })
        .optional(),
    }),
  ),
})

const propertiesListSchema = z.object({
  keys: z.array(z.object({ key: z.string() })).optional(),
})

const propertyValueSchema = z.object({
  key: z.string().optional(),
  value: z.unknown().optional(),
})

const createdIssueSchema = z.object({
  id: z.union([z.string(), z.number()]),
  key: z.string(),
})

const fieldMetaSchema = z.object({
  id: z.string(),
  name: z.string(),
  schema: fieldSchemaShape.optional(),
})

const issueLinkTypeSchema = z.object({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  inward: z.string(),
  outward: z.string(),
})

const issueLinksOnlySchema = z.object({
  fields: z.object({
    issuelinks: richFieldsSchema.shape.issuelinks,
  }),
})

const DEFAULT_LINK_TYPES: JiraIssueLinkType[] = [
  { id: 'blocks', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: 'relates', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  { id: 'duplicate', name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
]

const extractFieldOptions = (allowed: unknown[] | undefined): JiraFieldOption[] | undefined => {
  if (!allowed?.length) return undefined
  const out: JiraFieldOption[] = []
  for (const raw of allowed) {
    if (typeof raw === 'string' && raw.trim()) {
      out.push({ value: raw.trim() })
      continue
    }
    if (typeof raw !== 'object' || raw === null) continue
    const rec = Object.fromEntries(Object.entries(raw))
    const value =
      typeof rec['value'] === 'string'
        ? rec['value'].trim()
        : typeof rec['name'] === 'string'
          ? rec['name'].trim()
          : ''
    if (!value) continue
    const id =
      typeof rec['id'] === 'string' || typeof rec['id'] === 'number' ? String(rec['id']) : undefined
    out.push({ ...(id ? { id } : {}), value })
  }
  return out.length ? out : undefined
}

const inferFieldKind = (
  schema: z.infer<typeof fieldSchemaShape> | undefined,
  rawVal: unknown,
  flatVal: unknown,
): JiraCustomFieldKind | undefined => {
  const custom = schema?.custom?.toLowerCase() ?? ''
  if (custom.includes('gh-sprint') || custom.includes('gh-lexo-rank')) return undefined
  if (schema?.type === 'user') return 'user'
  if (schema?.type === 'option') return 'option'
  if (schema?.type === 'array' && schema.items === 'option') return 'multi-option'
  if (schema?.type === 'array') return 'tags'
  if (schema?.type === 'number') return 'number'
  if (schema?.type === 'date') return 'date'
  if (schema?.type === 'datetime') return 'datetime'
  if (custom.includes('gh-epic-link')) return 'issue'
  if (custom.includes('textarea')) return 'textarea'
  if (schema?.type === 'string') {
    return typeof flatVal === 'string' && (flatVal.includes('\n') || flatVal.length > 90)
      ? 'textarea'
      : 'text'
  }
  if (typeof flatVal === 'number') return 'number'
  if (Array.isArray(flatVal)) return 'tags'
  if (typeof rawVal === 'object' && rawVal !== null && !Array.isArray(rawVal)) {
    const parsedUser = personSchema.safeParse(rawVal)
    if (
      parsedUser.success &&
      parsedUser.data &&
      (parsedUser.data.accountId || parsedUser.data.avatarUrls)
    ) {
      return 'user'
    }
  }
  if (typeof flatVal === 'string') {
    if (/^[A-Z][A-Z0-9_]+-\d+$/u.test(flatVal)) return 'issue'
    if (/^\d{4}-\d{2}-\d{2}$/u.test(flatVal)) return 'date'
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(flatVal)) return 'datetime'
    if (flatVal.includes('\n') || flatVal.length > 90) return 'textarea'
    return 'text'
  }
  return undefined
}

const INLINE_MENTION_OR_URL = /\[~accountid:([^\]|]+)(?:\|([^\]]*))?\]|(https?:\/\/\S+)/gu

function parseTextInlines(raw: string): JiraInline[] {
  const out: JiraInline[] = []
  let cursor = 0
  for (const match of raw.matchAll(INLINE_MENTION_OR_URL)) {
    const idx = match.index ?? 0
    if (idx > cursor) {
      out.push({ kind: 'text', text: raw.slice(cursor, idx) })
    }
    if (match[1]) {
      const id = match[1].trim()
      const label = (match[2] ?? '').trim() || id
      if (id) out.push({ kind: 'mention', id, text: label })
    } else if (match[3]) {
      const url = match[3].replace(/[).,;:!?]+$/u, '')
      const trailing = match[3].slice(url.length)
      out.push({ kind: 'link', text: url, href: url })
      if (trailing) out.push({ kind: 'text', text: trailing })
    }
    cursor = idx + match[0].length
  }
  if (cursor < raw.length) {
    out.push({ kind: 'text', text: raw.slice(cursor) })
  }
  return out.length ? out : [{ kind: 'text', text: raw }]
}

/** Turns plain Markdown-like prose into a `JiraDoc` suitable for Cloud ADF or Data Center Wiki. */
export function textToJiraDoc(text: string): JiraDoc {
  const paragraphs = text
    .replaceAll('\r\n', '\n')
    .split(/\n{2,}/u)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
  if (!paragraphs.length) {
    return { blocks: [{ kind: 'paragraph', content: [{ kind: 'text', text: '' }] }] }
  }
  return {
    blocks: paragraphs.map((chunk) => {
      const lines = chunk.split('\n')
      if (lines.every((line) => /^[-*]\s+/u.test(line.trim()))) {
        return {
          kind: 'bullets' as const,
          items: lines.map((line) => parseTextInlines(line.trim().replace(/^[-*]\s+/u, ''))),
        }
      }
      const heading = /^(#{1,4})\s+(.+)$/u.exec(chunk)
      if (heading && lines.length === 1) {
        const len = heading[1]!.length
        const level: 3 | 4 = len <= 3 ? 3 : 4
        return { kind: 'heading' as const, level, text: heading[2]!.trim() }
      }
      return { kind: 'paragraph' as const, content: parseTextInlines(chunk) }
    }),
  }
}

const renderDescription = (
  flavor: 'cloud' | 'datacenter',
  value: string | JiraDoc | null | undefined,
): unknown => {
  if (value === undefined) return undefined
  if (value === null) return null
  const doc = typeof value === 'string' ? textToJiraDoc(value) : value
  return flavor === 'cloud' ? renderJiraAdf(doc) : renderJiraWiki(doc)
}

const NOISY_PROPERTY_KEY = /^(?:com\.atlassian\.|ari:|jira\.|sd\.|jsd\.|opsbar|hipchat|tempo)/iu
const NOISY_CUSTOM_FIELD_NAME =
  /^(?:rank|global rank|development|\[chart\]\s*.*|days since last comment|time in status)$/iu
const LEXO_RANK_VALUE = /^\d+\|[0-9a-z]+:[0-9a-z]*$/iu
const DEV_STATUS_BLOB = /^\s*\{[a-zA-Z]+=\{/u
const JSON_CONTAINER_STRING = /^\s*(?:\{[\s\S]*\}|\[[\s\S]*\])\s*$/u
const TEMPLATE_HEADERS =
  /\b(?:bug description|steps to reproduce|expected result|actual result|attachments\s*\([^)]*\)|additional information\s*\([^)]*\))\s*:/giu

const isPrimitive = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

const isNoisyPropertyKey = (key: string): boolean =>
  NOISY_PROPERTY_KEY.test(key) || key.includes('::extension/') || key.includes('/static/')

const isCleanPropertyValue = (value: unknown): boolean => {
  if (isPrimitive(value)) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed || trimmed === 'null' || trimmed === '{}' || trimmed === '[]') return false
      if (JSON_CONTAINER_STRING.test(trimmed)) return false
    }
    return true
  }
  if (Array.isArray(value)) {
    return value.length > 0 && value.length <= 20 && value.every(isPrimitive)
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
    return entries.length > 0 && entries.length <= 6 && entries.every(([, v]) => isPrimitive(v))
  }
  return false
}

const isUnfilledTemplate = (value: string): boolean => {
  const matches = value.match(TEMPLATE_HEADERS)
  if (!matches || matches.length < 3) return false
  const stripped = value.replace(TEMPLATE_HEADERS, '').replace(/[\s,;:.-]+/gu, '')
  return stripped.length === 0
}

const isNoisyCustomString = (value: string): boolean => {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'null' || trimmed === '{}' || trimmed === '[]') return true
  if (DEV_STATUS_BLOB.test(trimmed) || LEXO_RANK_VALUE.test(trimmed)) return true
  if (JSON_CONTAINER_STRING.test(trimmed)) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'object' && parsed !== null) return true
    } catch {
      return false
    }
  }
  return isUnfilledTemplate(trimmed)
}

const flattenCustomValue = (value: unknown): unknown => {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string') return isNoisyCustomString(value) ? undefined : value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    const items = value.map(flattenCustomValue).filter((item) => item !== undefined)
    return items.length ? items : undefined
  }
  if (typeof value === 'object') {
    const rec: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    if (typeof rec['value'] === 'string') return flattenCustomValue(rec['value'])
    if (typeof rec['name'] === 'string') return flattenCustomValue(rec['name'])
    if (typeof rec['displayName'] === 'string') return flattenCustomValue(rec['displayName'])
    if (rec['type'] === 'doc') {
      const text = adfText(rec).trim()
      return text ? flattenCustomValue(text) : undefined
    }
  }
  return undefined
}

const toSummary = (
  key: string,
  fields: z.infer<typeof richFieldsSchema>,
  browse: string | undefined,
): JiraRichIssueSummary => {
  const category = categories[fields.status?.statusCategory?.key ?? '']
  const projectKey = fields.project?.key ?? key.slice(0, Math.max(0, key.lastIndexOf('-')))
  const assignee = toPerson(fields.assignee)
  const reporter = toPerson(fields.reporter)
  return {
    key,
    projectKey,
    ...(fields.project?.name ? { projectName: fields.project.name } : {}),
    title: fields.summary ?? key,
    ...(fields.status?.name ? { status: fields.status.name } : {}),
    ...(category ? { category } : {}),
    ...(fields.issuetype?.name ? { type: fields.issuetype.name } : {}),
    ...(fields.priority?.name ? { priority: fields.priority.name } : {}),
    ...(assignee ? { assignee } : {}),
    ...(reporter ? { reporter } : {}),
    labels: fields.labels ?? [],
    ...(fields.created ? { createdAt: fields.created } : {}),
    ...(fields.updated ? { updatedAt: fields.updated } : {}),
    ...(browse ? { url: `${browse}/${key}` } : {}),
  }
}

export interface JiraOperationsDeps {
  flavor: 'cloud' | 'datacenter'
  api: string
  browse: string | undefined
  authorization: string
  send: (input: string, init: RequestInit) => Promise<Response>
  allowedKey: (key: string) => boolean
  allowedProject: (projectKey: string) => boolean
  request: (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ) => Promise<{ status: number; body: unknown }>
}

const PROJECTS_CACHE_TTL_MS = 10 * 60_000
const SEARCH_FIELD_LIST = [
  'summary',
  'status',
  'issuetype',
  'priority',
  'assignee',
  'reporter',
  'labels',
  'created',
  'updated',
  'project',
]

const splitJqlOrderBy = (jql: string): { whereClause: string; orderClause: string } => {
  const trimmed = jql.trim()
  if (/^order\s+by\b/iu.test(trimmed)) return { whereClause: '', orderClause: trimmed }
  const match = /^(.*?)\s+(order\s+by\s+.+)$/isu.exec(trimmed)
  return match
    ? { whereClause: match[1]!.trim(), orderClause: match[2]!.trim() }
    : { whereClause: trimmed, orderClause: '' }
}

const isTriviallyUnboundedWhere = (whereClause: string): boolean => {
  const lower = whereClause.trim().toLowerCase()
  return lower === '' || lower === 'created is not empty' || lower === 'updated is not empty'
}

const isUnboundedJqlError = (status: number, body: unknown): boolean =>
  status === 400 &&
  body !== null &&
  typeof body === 'object' &&
  JSON.stringify(body).toLowerCase().includes('unbounded jql')

export function createJiraOperations(deps: JiraOperationsDeps) {
  const { flavor, api, browse, authorization, send, allowedKey, allowedProject, request } = deps

  let fieldCatalogCache:
    | Promise<{
        byName: Map<string, string>
        nameById: Map<string, string>
        schemaById: Map<string, z.infer<typeof fieldSchemaShape> | undefined>
      }>
    | undefined
  let linkTypesCache: Promise<JiraIssueLinkType[]> | undefined
  const createMetaCache = new Map<string, { at: number; value: JiraProjectCreateMeta }>()
  const CREATE_META_TTL_MS = 30 * 60_000
  let projectsCache:
    | { at: number; projects: { key: string; name: string }[]; definitiveEmpty: boolean }
    | undefined

  const loadAccessibleProjects = async (): Promise<{
    projects: { key: string; name: string }[]
    definitiveEmpty: boolean
  }> => {
    if (projectsCache && Date.now() - projectsCache.at < PROJECTS_CACHE_TTL_MS) {
      return { projects: projectsCache.projects, definitiveEmpty: projectsCache.definitiveEmpty }
    }
    const projectItemSchema = z.object({ key: z.string(), name: z.string() })
    const pagedSchema = z.object({
      values: z.array(projectItemSchema).default([]),
      isLast: z.boolean().optional(),
    })
    const collected: { key: string; name: string }[] = []
    let startAt = 0
    let searchOk = false
    while (collected.length < 500) {
      // oxlint-disable-next-line no-await-in-loop -- sequential pagination over Jira projects
      const res = await request('GET', `${api}/project/search?startAt=${startAt}&maxResults=100`)
      if (res.status !== 200) break
      const parsed = pagedSchema.safeParse(res.body)
      if (!parsed.success) break
      searchOk = true
      for (const p of parsed.data.values) {
        if (allowedProject(p.key.toUpperCase())) collected.push(p)
      }
      if (parsed.data.isLast === true || parsed.data.values.length < 100) break
      startAt += parsed.data.values.length
    }
    if (searchOk) {
      const result = { projects: collected, definitiveEmpty: collected.length === 0 }
      projectsCache = { at: Date.now(), ...result }
      return result
    }
    const fallback = await request('GET', `${api}/project`)
    if (fallback.status !== 200) return { projects: [], definitiveEmpty: false }
    const parsedList = z.array(projectItemSchema).safeParse(fallback.body)
    if (!parsedList.success) return { projects: [], definitiveEmpty: false }
    const filtered = parsedList.data.filter((p) => allowedProject(p.key.toUpperCase()))
    const result = { projects: filtered, definitiveEmpty: filtered.length === 0 }
    projectsCache = { at: Date.now(), ...result }
    return result
  }

  const boundCloudJql = async (
    jql: string,
    forceProjectScope: boolean,
  ): Promise<{ jql: string; noAccessibleProjects: boolean }> => {
    const { whereClause, orderClause } = splitJqlOrderBy(jql)
    const loaded = await loadAccessibleProjects().catch(() => ({
      projects: [],
      definitiveEmpty: false,
    }))
    const keys = loaded.projects.map((p) => p.key.toUpperCase())
    if (loaded.definitiveEmpty && keys.length === 0) {
      return { jql: jql.trim(), noAccessibleProjects: true }
    }
    const bound =
      keys.length > 0 ? `project in (${keys.map((k) => `"${k}"`).join(', ')})` : 'updated >= -3650d'
    if (isTriviallyUnboundedWhere(whereClause)) {
      return { jql: orderClause ? `${bound} ${orderClause}` : bound, noAccessibleProjects: false }
    }
    if (forceProjectScope) {
      return {
        jql: `${bound} AND (${whereClause})${orderClause ? ` ${orderClause}` : ''}`,
        noAccessibleProjects: false,
      }
    }
    return { jql: jql.trim(), noAccessibleProjects: false }
  }

  const buildRichIssueFromFields = (
    key: string,
    fields: z.infer<typeof richFieldsSchema>,
    meta: {
      names?: Record<string, string> | undefined
      nameById?: Map<string, string> | undefined
      schemaMap?: Record<string, z.infer<typeof fieldSchemaShape>> | undefined
      schemaById?: Map<string, z.infer<typeof fieldSchemaShape> | undefined> | undefined
      editFields?: Record<string, z.infer<typeof editMetaFieldSchema>> | undefined
      availableTransitions?: JiraAvailableTransition[]
      properties?: Record<string, unknown>
    },
  ): JiraRichIssue => {
    const summary = toSummary(key, fields, browse)
    const rawDesc = fields.description
    const descText = (typeof rawDesc === 'string' ? rawDesc : adfText(rawDesc))
      .replace(/\n{3,}/gu, '\n\n')
      .trim()

    const links: JiraLinkedIssue[] = []
    for (const link of fields.issuelinks ?? []) {
      const linkId = link.id !== undefined ? String(link.id) : undefined
      const linkTypeName = link.type?.name
      if (link.outwardIssue && allowedKey(link.outwardIssue.key)) {
        const cat = categories[link.outwardIssue.fields?.status?.statusCategory?.key ?? '']
        links.push({
          ...(linkId ? { id: linkId } : {}),
          type: link.type?.outward ?? link.type?.name ?? 'relates to',
          ...(linkTypeName ? { linkTypeName } : {}),
          direction: 'outward',
          key: link.outwardIssue.key,
          ...(link.outwardIssue.fields?.summary ? { title: link.outwardIssue.fields.summary } : {}),
          ...(link.outwardIssue.fields?.status?.name
            ? { status: link.outwardIssue.fields.status.name }
            : {}),
          ...(cat ? { category: cat } : {}),
          ...(link.outwardIssue.fields?.issuetype?.name
            ? { issueType: link.outwardIssue.fields.issuetype.name }
            : {}),
          ...(link.outwardIssue.fields?.priority?.name
            ? { priority: link.outwardIssue.fields.priority.name }
            : {}),
        })
      }
      if (link.inwardIssue && allowedKey(link.inwardIssue.key)) {
        const cat = categories[link.inwardIssue.fields?.status?.statusCategory?.key ?? '']
        links.push({
          ...(linkId ? { id: linkId } : {}),
          type: link.type?.inward ?? link.type?.name ?? 'relates to',
          ...(linkTypeName ? { linkTypeName } : {}),
          direction: 'inward',
          key: link.inwardIssue.key,
          ...(link.inwardIssue.fields?.summary ? { title: link.inwardIssue.fields.summary } : {}),
          ...(link.inwardIssue.fields?.status?.name
            ? { status: link.inwardIssue.fields.status.name }
            : {}),
          ...(cat ? { category: cat } : {}),
          ...(link.inwardIssue.fields?.issuetype?.name
            ? { issueType: link.inwardIssue.fields.issuetype.name }
            : {}),
          ...(link.inwardIssue.fields?.priority?.name
            ? { priority: link.inwardIssue.fields.priority.name }
            : {}),
        })
      }
    }

    const editFields = meta.editFields ?? {}
    const editablePriorities = extractFieldOptions(editFields['priority']?.allowedValues)
    const customFields: Record<string, unknown> = {}
    const customFieldDefs: JiraCustomFieldView[] = []
    const seenFieldIds = new Set<string>([
      ...Object.keys(fields).filter((id) => id.startsWith('customfield_')),
      ...Object.keys(editFields).filter((id) => id.startsWith('customfield_')),
    ])

    for (const fieldId of seenFieldIds) {
      const editMeta = editFields[fieldId]
      const label =
        meta.names?.[fieldId] ?? meta.nameById?.get(fieldId) ?? editMeta?.name ?? fieldId
      if (NOISY_CUSTOM_FIELD_NAME.test(label.trim())) continue
      const schema = meta.schemaMap?.[fieldId] ?? meta.schemaById?.get(fieldId) ?? editMeta?.schema
      const rawVal = fields[fieldId]
      const flat = flattenCustomValue(rawVal)
      const kind = inferFieldKind(schema, rawVal, flat)
      const editable = Boolean(editMeta)
      const options = extractFieldOptions(editMeta?.allowedValues)

      let typedVal: JiraCustomFieldView['value'] = null
      if (kind === 'user') {
        const parsedUser = personSchema.safeParse(rawVal)
        const person = parsedUser.success ? toPerson(parsedUser.data) : undefined
        typedVal = person ?? null
        if (person) customFields[label] = person.displayName
      } else if (flat !== undefined && flat !== '') {
        if (
          typeof flat === 'string' ||
          typeof flat === 'number' ||
          typeof flat === 'boolean' ||
          Array.isArray(flat)
        ) {
          typedVal = flat as JiraCustomFieldView['value']
          customFields[label] = flat
        }
      }

      if (kind && (typedVal !== null || editable)) {
        customFieldDefs.push({
          id: fieldId,
          name: label,
          kind,
          value: typedVal,
          editable,
          ...(options ? { options } : {}),
        })
      }
    }

    return {
      ...summary,
      ...(descText ? { description: descText.slice(0, JIRA_DESCRIPTION_MAX_CHARS) } : {}),
      components: (fields.components ?? []).flatMap((c) => (c.name ? [c.name] : [])),
      fixVersions: (fields.fixVersions ?? []).flatMap((v) => (v.name ? [v.name] : [])),
      ...(fields.parent && allowedKey(fields.parent.key)
        ? {
            parent: {
              key: fields.parent.key,
              ...(fields.parent.fields?.summary ? { title: fields.parent.fields.summary } : {}),
              ...(fields.parent.fields?.status?.name
                ? { status: fields.parent.fields.status.name }
                : {}),
            },
          }
        : {}),
      subtasks: (fields.subtasks ?? [])
        .filter((sub) => allowedKey(sub.key))
        .map((sub) => {
          const cat = categories[sub.fields?.status?.statusCategory?.key ?? '']
          return {
            key: sub.key,
            title: sub.fields?.summary ?? sub.key,
            ...(sub.fields?.status?.name ? { status: sub.fields.status.name } : {}),
            ...(cat ? { category: cat } : {}),
            ...(sub.fields?.issuetype?.name ? { issueType: sub.fields.issuetype.name } : {}),
            ...(sub.fields?.priority?.name ? { priority: sub.fields.priority.name } : {}),
          }
        }),
      links,
      attachments: (fields.attachment ?? []).map(toAttachment),
      availableTransitions: meta.availableTransitions ?? [],
      ...(editablePriorities ? { editablePriorities } : {}),
      properties: meta.properties ?? {},
      customFields,
      ...(customFieldDefs.length ? { customFieldDefs } : {}),
    }
  }

  const executeRawSearch = async (
    jql: string,
    fields: readonly string[],
    options: { limit?: number; nextPageToken?: string; startAt?: number } = {},
  ): Promise<{
    rawIssues: z.infer<typeof searchPageSchema>['issues']
    nextPageToken?: string
    nextStartAt?: number
    total?: number
    isLast: boolean
  }> => {
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100)
    const path = flavor === 'cloud' ? 'search/jql' : 'search'
    const executeCloudSearch = (queryJql: string) => {
      if (queryJql.length > 1800) {
        return request('POST', `${api}/${path}`, {
          jql: queryJql,
          fields: [...fields],
          maxResults: limit,
          ...(options.nextPageToken ? { nextPageToken: options.nextPageToken } : {}),
        })
      }
      const params = new URLSearchParams({
        jql: queryJql,
        fields: fields.join(','),
        maxResults: String(limit),
        ...(options.nextPageToken ? { nextPageToken: options.nextPageToken } : {}),
      })
      return request('GET', `${api}/${path}?${params.toString()}`)
    }

    let status: number
    let body: unknown
    if (flavor === 'cloud') {
      const { whereClause } = splitJqlOrderBy(jql)
      let effectiveJql = jql.trim()
      if (isTriviallyUnboundedWhere(whereClause)) {
        const bounded = await boundCloudJql(jql, false)
        if (bounded.noAccessibleProjects) return { rawIssues: [], total: 0, isLast: true }
        effectiveJql = bounded.jql
      }
      ;({ status, body } = await executeCloudSearch(effectiveJql))
      if (isUnboundedJqlError(status, body)) {
        const retried = await boundCloudJql(jql, true)
        if (retried.noAccessibleProjects) return { rawIssues: [], total: 0, isLast: true }
        if (retried.jql !== effectiveJql) {
          ;({ status, body } = await executeCloudSearch(retried.jql))
        }
      }
    } else {
      const params = new URLSearchParams({
        jql,
        fields: fields.join(','),
        maxResults: String(limit),
        validateQuery: 'warn',
        ...(options.startAt && options.startAt > 0
          ? { startAt: String(Math.floor(options.startAt)) }
          : {}),
      })
      ;({ status, body } = await request('GET', `${api}/${path}?${params.toString()}`))
    }

    if (status !== 200) throw failed('issue search', status, body)
    const parsed = searchPageSchema.safeParse(body)
    if (!parsed.success) throw new JiraApiError(status, 'Jira search returned unexpected data')
    if (flavor === 'cloud') {
      const isLast =
        parsed.data.isLast === true || !parsed.data.nextPageToken || parsed.data.issues.length === 0
      return {
        rawIssues: parsed.data.issues,
        ...(!isLast && parsed.data.nextPageToken
          ? { nextPageToken: parsed.data.nextPageToken }
          : {}),
        ...(parsed.data.total !== undefined ? { total: parsed.data.total } : {}),
        isLast,
      }
    }
    const nextStartAt = (parsed.data.startAt ?? options.startAt ?? 0) + parsed.data.issues.length
    const isLast =
      parsed.data.issues.length < limit ||
      (parsed.data.total !== undefined && nextStartAt >= parsed.data.total)
    return {
      rawIssues: parsed.data.issues,
      ...(!isLast ? { nextStartAt } : {}),
      ...(parsed.data.total !== undefined ? { total: parsed.data.total } : {}),
      isLast,
    }
  }

  const searchIssuesPage = async (
    jql: string,
    options: { limit?: number; nextPageToken?: string; startAt?: number } = {},
  ): Promise<JiraSearchPage> => {
    const res = await executeRawSearch(jql, SEARCH_FIELD_LIST, options)
    return {
      issues: res.rawIssues
        .filter((raw) => allowedKey(raw.key))
        .map((raw) => toSummary(raw.key, raw.fields, browse)),
      ...(res.nextPageToken ? { nextPageToken: res.nextPageToken } : {}),
      ...(res.nextStartAt !== undefined ? { nextStartAt: res.nextStartAt } : {}),
      ...(res.total !== undefined ? { total: res.total } : {}),
      isLast: res.isLast,
    }
  }

  const createMetaFieldSchema = z.object({
    fieldId: z.string().optional(),
    key: z.string().optional(),
    name: z.string().optional(),
    required: z.boolean().optional(),
    schema: fieldSchemaShape.optional(),
    allowedValues: z.array(z.unknown()).optional(),
  })

  const parseCreateFields = (
    rawFields: Record<string, z.infer<typeof createMetaFieldSchema>>,
  ): JiraCreateFieldMeta[] => {
    const out: JiraCreateFieldMeta[] = []
    for (const [key, field] of Object.entries(rawFields)) {
      const id = field.fieldId ?? field.key ?? key
      if (['project', 'issuetype', 'attachment', 'issuelinks'].includes(id)) continue
      const kind = inferFieldKind(field.schema, undefined, undefined) ?? 'text'
      const options = extractFieldOptions(field.allowedValues)
      out.push({
        id,
        name: field.name ?? id,
        required: field.required === true,
        kind,
        ...(field.schema?.system ? { system: field.schema.system } : {}),
        ...(options?.length ? { options: options.slice(0, 40) } : {}),
      })
    }
    return out
  }

  const fieldCatalog = () => {
    fieldCatalogCache ??= request('GET', `${api}/field`)
      .then(({ status, body }) => {
        const byName = new Map<string, string>()
        const nameById = new Map<string, string>()
        const schemaById = new Map<string, z.infer<typeof fieldSchemaShape> | undefined>()
        if (status !== 200) return { byName, nameById, schemaById }
        const parsed = z.array(fieldMetaSchema).safeParse(body)
        if (!parsed.success) return { byName, nameById, schemaById }
        for (const item of parsed.data) {
          byName.set(item.name.trim().toLowerCase(), item.id)
          nameById.set(item.id, item.name.trim())
          schemaById.set(item.id, item.schema)
        }
        return { byName, nameById, schemaById }
      })
      .catch(() => ({
        byName: new Map<string, string>(),
        nameById: new Map<string, string>(),
        schemaById: new Map<string, z.infer<typeof fieldSchemaShape> | undefined>(),
      }))
    return fieldCatalogCache
  }

  const searchUsers = async (query: string, limit = 10): Promise<JiraPerson[]> => {
    const trimmed = query.trim()
    if (!trimmed) return []
    const maxResults = String(Math.min(Math.max(limit, 1), 50))
    const params =
      flavor === 'cloud'
        ? new URLSearchParams({ query: trimmed, maxResults })
        : new URLSearchParams({ username: trimmed, maxResults })
    const { status, body } = await request('GET', `${api}/user/search?${params.toString()}`)
    if (status === 401 || status === 403 || status === 404) return []
    if (status !== 200) throw failed('user search', status, body)
    const parsed = z.array(personSchema).safeParse(body)
    if (!parsed.success) return []
    return parsed.data.map(toPerson).filter((person) => person !== undefined)
  }

  const coerceFieldValue = async (
    schema: z.infer<typeof fieldSchemaShape> | undefined,
    value: unknown,
  ): Promise<unknown> => {
    if (!schema) return value
    if (schema.type === 'option' && typeof value === 'string') {
      return value.trim() ? { value: value.trim() } : null
    }
    if (schema.type === 'array' && schema.items === 'option') {
      const list =
        typeof value === 'string'
          ? value
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : Array.isArray(value)
            ? value
            : undefined
      if (list) {
        return list.map((item) => (typeof item === 'string' ? { value: item } : item))
      }
    }
    if (schema.type === 'number' && typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed) return null
      const num = Number(trimmed)
      return Number.isFinite(num) ? num : value
    }
    if (schema.type === 'user' && typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed || trimmed.toLowerCase() === 'none' || trimmed.toLowerCase() === 'unassigned') {
        return null
      }
      let userId = trimmed
      if (trimmed.includes('@') || trimmed.includes(' ')) {
        const matches = await searchUsers(trimmed, 3).catch(() => [])
        const exact = matches.find(
          (u) =>
            u.email?.toLowerCase() === trimmed.toLowerCase() ||
            u.displayName.toLowerCase() === trimmed.toLowerCase(),
        )
        userId = exact?.id ?? matches[0]?.id ?? trimmed
      }
      return flavor === 'cloud' ? { accountId: userId } : { name: userId }
    }
    return value
  }

  const resolveExtraFields = async (
    extra: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown>> => {
    if (!extra || !Object.keys(extra).length) return {}
    const out: Record<string, unknown> = {}
    const catalog = await fieldCatalog()
    for (const [rawKey, value] of Object.entries(extra)) {
      const trimmed = rawKey.trim()
      if (!trimmed) continue
      const mappedId = /^[a-z][a-zA-Z0-9_]*$/u.test(trimmed)
        ? trimmed
        : (catalog.byName.get(trimmed.toLowerCase()) ?? trimmed)
      const schema = catalog.schemaById.get(mappedId)
      // oxlint-disable-next-line no-await-in-loop -- resolves optional user lookup per field
      out[mappedId] = await coerceFieldValue(schema, value)
    }
    return out
  }

  const listIssueLinkTypes = (): Promise<JiraIssueLinkType[]> => {
    linkTypesCache ??= request('GET', `${api}/issueLinkType`)
      .then(({ status, body }) => {
        if (status !== 200) return DEFAULT_LINK_TYPES
        const rec =
          typeof body === 'object' && body !== null && 'issueLinkTypes' in body
            ? body.issueLinkTypes
            : undefined
        const parsed = z.array(issueLinkTypeSchema).safeParse(rec)
        if (!parsed.success || !parsed.data.length) return DEFAULT_LINK_TYPES
        return parsed.data.map((item) => ({
          id: String(item.id),
          name: item.name,
          inward: item.inward,
          outward: item.outward,
        }))
      })
      .catch(() => DEFAULT_LINK_TYPES)
    return linkTypesCache
  }

  const setIssueProperty = async (key: string, propertyKey: string, value: unknown) => {
    if (!allowedKey(key)) throw new JiraApiError(403, `Issue ${key} is outside allowed projects`)
    const cleanProp = propertyKey.trim()
    if (!cleanProp) throw new JiraApiError(400, 'Property key must not be empty')
    const url = `${api}/issue/${key}/properties/${encodeURIComponent(cleanProp)}`
    if (value === null) {
      const { status } = await request('DELETE', url)
      if (status !== 204 && status !== 200 && status !== 404)
        throw failed(`delete property ${cleanProp} on ${key}`, status)
      return
    }
    const { status, body } = await request('PUT', url, value)
    if (status !== 200 && status !== 201 && status !== 204)
      throw failed(`set property ${cleanProp} on ${key}`, status, body)
  }

  const readAvailableTransitions = async (key: string): Promise<JiraAvailableTransition[]> => {
    const { status, body } = await request('GET', `${api}/issue/${key}/transitions`)
    if (status !== 200) return []
    const parsed = transitionsResponseSchema.safeParse(body)
    if (!parsed.success) return []
    return parsed.data.transitions.map((item) => {
      const toCategory = categories[item.to?.statusCategory?.key ?? '']
      return {
        id: item.id,
        name: item.name,
        toStatus: item.to?.name ?? item.name,
        ...(toCategory ? { toCategory } : {}),
      }
    })
  }

  const readIssueProperties = async (key: string): Promise<Record<string, unknown>> => {
    const { status, body } = await request('GET', `${api}/issue/${key}/properties`)
    if (status !== 200) return {}
    const parsed = propertiesListSchema.safeParse(body)
    if (!parsed.success || !parsed.data.keys?.length) return {}
    const keys = parsed.data.keys
      .map((item) => item.key)
      .filter((k) => !isNoisyPropertyKey(k))
      .slice(0, 15)
    const pairs = await Promise.all(
      keys.map(async (propKey) => {
        const res = await request(
          'GET',
          `${api}/issue/${key}/properties/${encodeURIComponent(propKey)}`,
        ).catch(() => ({ status: 0, body: undefined }))
        if (res.status !== 200) return undefined
        const val = propertyValueSchema.safeParse(res.body)
        if (!val.success || !isCleanPropertyValue(val.data.value)) return undefined
        return [propKey, val.data.value] as const
      }),
    )
    const out: Record<string, unknown> = {}
    for (const pair of pairs) if (pair) out[pair[0]] = pair[1]
    return out
  }

  return {
    searchUsers,

    async searchAssignableUsers(input: {
      query?: string
      issueKey?: string
      projectKey?: string
      limit?: number
    }): Promise<JiraPerson[]> {
      const limit = Math.min(Math.max(input.limit ?? 20, 1), 50)
      const params = new URLSearchParams({ maxResults: String(limit) })
      const trimmed = input.query?.trim() ?? ''
      if (trimmed) params.set(flavor === 'cloud' ? 'query' : 'username', trimmed)
      if (input.issueKey) params.set('issueKey', input.issueKey.trim().toUpperCase())
      else if (input.projectKey) params.set('project', input.projectKey.trim().toUpperCase())
      const { status, body } = await request(
        'GET',
        `${api}/user/assignable/search?${params.toString()}`,
      )
      if (status === 200) {
        const parsed = z.array(personSchema).safeParse(body)
        if (parsed.success) {
          const users = parsed.data.map(toPerson).filter((person) => person !== undefined)
          if (users.length > 0 || !trimmed) return users
        }
      } else if (status !== 401 && status !== 403 && status !== 404) {
        throw failed('assignable user search', status, body)
      }
      return trimmed ? searchUsers(trimmed, limit) : []
    },

    searchIssuesPage,

    async searchIssuesForIndex(
      jql: string,
      options: { limit?: number; nextPageToken?: string; startAt?: number } = {},
    ): Promise<JiraIndexSearchPage> {
      const limit = Math.min(Math.max(options.limit ?? 100, 1), 100)
      const [catalog, res] = await Promise.all([
        fieldCatalog(),
        executeRawSearch(jql, ['*navigable', 'comment'], { ...options, limit }),
      ])
      const items: JiraIndexedIssueItem[] = res.rawIssues
        .filter((raw) => allowedKey(raw.key))
        .map((raw) => {
          const issue = buildRichIssueFromFields(raw.key, raw.fields, {
            nameById: catalog.nameById,
            schemaById: catalog.schemaById,
          })
          const comments = (raw.fields.comment?.comments ?? [])
            .slice(-15)
            .map((entry) => ({
              authorName: entry.author?.displayName ?? entry.author?.name ?? 'Unknown',
              body: (typeof entry.body === 'string' ? entry.body : adfText(entry.body))
                .replace(/\n{3,}/gu, '\n\n')
                .trim()
                .slice(0, 4000),
            }))
            .filter((entry) => entry.body.length > 0)
          return { issue, comments }
        })
      return {
        items,
        ...(res.nextPageToken ? { nextPageToken: res.nextPageToken } : {}),
        ...(res.nextStartAt !== undefined ? { nextStartAt: res.nextStartAt } : {}),
        ...(res.total !== undefined ? { total: res.total } : {}),
        isLast: res.isLast,
      }
    },

    async searchIssues(
      jql: string,
      options: { limit?: number } = {},
    ): Promise<JiraRichIssueSummary[]> {
      return (await searchIssuesPage(jql, options)).issues
    },

    async countIssues(jql?: string): Promise<number | undefined> {
      const clean = jql?.trim() ?? ''
      if (flavor === 'cloud') {
        const initial = await boundCloudJql(clean, false)
        if (initial.noAccessibleProjects) return 0
        let res = await request('POST', `${api}/search/approximate-count`, {
          jql: initial.jql,
        }).catch(() => undefined)
        if (res && isUnboundedJqlError(res.status, res.body)) {
          const retried = await boundCloudJql(clean, true)
          if (retried.noAccessibleProjects) return 0
          if (retried.jql !== initial.jql) {
            res = await request('POST', `${api}/search/approximate-count`, {
              jql: retried.jql,
            }).catch(() => undefined)
          }
        }
        if (!res || res.status !== 200) return undefined
        const parsed = approxCountSchema.safeParse(res.body)
        return parsed.success ? parsed.data.count : undefined
      }
      const params = new URLSearchParams({
        jql: clean,
        maxResults: '1',
        fields: 'key',
      })
      const res = await request('GET', `${api}/search?${params.toString()}`).catch(() => undefined)
      if (!res || res.status !== 200) return undefined
      const parsed = searchPageSchema.safeParse(res.body)
      return parsed.success ? parsed.data.total : undefined
    },

    async richIssue(key: string): Promise<JiraRichIssue | undefined> {
      if (!allowedKey(key)) return undefined
      const [{ status, body }, availableTransitions, properties] = await Promise.all([
        request('GET', `${api}/issue/${key}?expand=names,schema,editmeta`),
        readAvailableTransitions(key).catch(() => []),
        readIssueProperties(key).catch(() => ({})),
      ])
      if (status === 404 || status === 401 || status === 403) return undefined
      if (status !== 200) throw failed(`issue ${key}`, status, body)
      const parsed = richIssueSchema.safeParse(body)
      if (!parsed.success) return undefined
      const { fields, names, schema: schemaMap, editmeta } = parsed.data
      return buildRichIssueFromFields(parsed.data.key, fields, {
        names,
        schemaMap,
        editFields: editmeta?.fields,
        availableTransitions,
        properties,
      })
    },

    async createIssue(
      input: JiraCreateIssueInput,
    ): Promise<{ key: string; id: string; url?: string }> {
      const projectKey = input.projectKey.trim().toUpperCase()
      if (!allowedProject(projectKey)) {
        throw new JiraApiError(403, `Project ${projectKey} is outside allowed projects`)
      }
      const extra = await resolveExtraFields(input.fields)
      const description = renderDescription(flavor, input.description)
      const personRef = (id: string) => (flavor === 'cloud' ? { accountId: id } : { name: id })
      const assignee =
        input.assigneeId === undefined
          ? undefined
          : input.assigneeId === null
            ? null
            : personRef(input.assigneeId)
      const fields: Record<string, unknown> = {
        ...extra,
        project: { key: projectKey },
        issuetype: { name: input.type?.trim() || 'Task' },
        summary: input.summary.trim(),
        ...(description !== undefined ? { description } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(input.reporterId ? { reporter: personRef(input.reporterId) } : {}),
        ...(input.priority ? { priority: { name: input.priority } } : {}),
        ...(input.labels ? { labels: [...input.labels] } : {}),
        ...(input.components?.length
          ? { components: input.components.map((name) => ({ name })) }
          : {}),
        ...(input.parentKey ? { parent: { key: input.parentKey.trim().toUpperCase() } } : {}),
      }
      let { status, body } = await request('POST', `${api}/issue`, { fields })
      if (
        status === 400 &&
        input.reporterId &&
        JSON.stringify(body ?? '')
          .toLowerCase()
          .includes('reporter')
      ) {
        const { reporter: _ignoredReporter, ...withoutReporter } = fields
        ;({ status, body } = await request('POST', `${api}/issue`, { fields: withoutReporter }))
      }
      if (status !== 201 && status !== 200) throw failed('create issue', status, body)
      const parsed = createdIssueSchema.safeParse(body)
      if (!parsed.success)
        throw new JiraApiError(status, 'Jira create issue returned unexpected data')
      const createdKey = parsed.data.key
      if (input.properties) {
        await Promise.all(
          Object.entries(input.properties).map(([propKey, val]) =>
            setIssueProperty(createdKey, propKey, val),
          ),
        )
      }
      return {
        key: createdKey,
        id: String(parsed.data.id),
        ...(browse ? { url: `${browse}/${createdKey}` } : {}),
      }
    },

    async updateIssue(key: string, input: JiraUpdateIssueInput): Promise<void> {
      if (!allowedKey(key)) throw new JiraApiError(403, `Issue ${key} is outside allowed projects`)
      const extra = await resolveExtraFields(input.fields)
      const description = renderDescription(flavor, input.description)
      const assignee =
        input.assigneeId === undefined
          ? undefined
          : input.assigneeId === null
            ? null
            : flavor === 'cloud'
              ? { accountId: input.assigneeId }
              : { name: input.assigneeId }
      const fields: Record<string, unknown> = {
        ...extra,
        ...(input.summary !== undefined ? { summary: input.summary.trim() } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(input.priority !== undefined ? { priority: { name: input.priority } } : {}),
        ...(input.labels !== undefined ? { labels: [...input.labels] } : {}),
        ...(input.parentKey !== undefined
          ? { parent: input.parentKey ? { key: input.parentKey.trim().toUpperCase() } : null }
          : {}),
      }
      if (Object.keys(fields).length > 0) {
        const { status, body } = await request('PUT', `${api}/issue/${key}`, { fields })
        if (status !== 204 && status !== 200) throw failed(`update issue ${key}`, status, body)
      }
      if (input.properties) {
        await Promise.all(
          Object.entries(input.properties).map(([propKey, val]) =>
            setIssueProperty(key, propKey, val),
          ),
        )
      }
    },

    async transitionIssue(
      key: string,
      targetStatusOrTransitionId: string,
    ): Promise<{ transitionId: string; toStatus: string }> {
      if (!allowedKey(key)) throw new JiraApiError(403, `Issue ${key} is outside allowed projects`)
      const transitions = await readAvailableTransitions(key)
      const needle = targetStatusOrTransitionId.trim().toLowerCase()
      const match =
        transitions.find((t) => t.id === targetStatusOrTransitionId.trim()) ??
        transitions.find((t) => t.toStatus.toLowerCase() === needle) ??
        transitions.find((t) => t.name.toLowerCase() === needle)
      if (!match) {
        const available = transitions.map((t) => `${t.toStatus} (${t.id})`).join(', ') || 'none'
        throw new JiraApiError(
          400,
          `Cannot transition ${key} to "${targetStatusOrTransitionId}". Available transitions: ${available}`,
        )
      }
      const { status, body } = await request('POST', `${api}/issue/${key}/transitions`, {
        transition: { id: match.id },
      })
      if (status !== 204 && status !== 200) throw failed(`transition ${key}`, status, body)
      return { transitionId: match.id, toStatus: match.toStatus }
    },

    listIssueLinkTypes,

    async linkIssues(input: {
      key: string
      targetKey: string
      relationship?: string
    }): Promise<{ linkType: string; relationship: string; targetKey: string }> {
      const key = input.key.trim().toUpperCase()
      const targetKey = input.targetKey.trim().toUpperCase()
      if (!allowedKey(key)) throw new JiraApiError(403, `Issue ${key} is outside allowed projects`)
      if (!allowedKey(targetKey)) {
        throw new JiraApiError(403, `Issue ${targetKey} is outside allowed projects`)
      }
      const types = await listIssueLinkTypes()
      const rawRel = (input.relationship ?? 'relates to').trim().toLowerCase()
      const match =
        types.find((t) => t.outward.toLowerCase() === rawRel) ??
        types.find((t) => t.inward.toLowerCase() === rawRel) ??
        types.find((t) => t.name.toLowerCase() === rawRel) ??
        types.find((t) => t.name.toLowerCase().includes(rawRel))
      if (!match) {
        const names = types.map((t) => `${t.outward} / ${t.inward}`).join(', ')
        throw new JiraApiError(
          400,
          `Unknown issue link type "${input.relationship}". Available: ${names}`,
        )
      }
      const isInwardOnly =
        match.inward.toLowerCase() === rawRel &&
        match.inward.toLowerCase() !== match.outward.toLowerCase()
      const payload = isInwardOnly
        ? {
            type: { name: match.name },
            inwardIssue: { key: targetKey },
            outwardIssue: { key },
          }
        : {
            type: { name: match.name },
            inwardIssue: { key },
            outwardIssue: { key: targetKey },
          }
      const { status, body } = await request('POST', `${api}/issueLink`, payload)
      if (status !== 200 && status !== 201 && status !== 204) {
        throw failed(`link ${key} to ${targetKey}`, status, body)
      }
      return {
        linkType: match.name,
        relationship: isInwardOnly ? match.inward : match.outward,
        targetKey,
      }
    },

    async unlinkIssues(
      key: string,
      input: { linkId?: string; targetKey?: string; relationship?: string },
    ): Promise<number> {
      const cleanKey = key.trim().toUpperCase()
      if (!allowedKey(cleanKey)) {
        throw new JiraApiError(403, `Issue ${cleanKey} is outside allowed projects`)
      }
      const { status, body } = await request('GET', `${api}/issue/${cleanKey}?fields=issuelinks`)
      if (status !== 200) throw failed(`issue ${cleanKey} links`, status, body)
      const parsed = issueLinksOnlySchema.safeParse(body)
      const links = parsed.success ? (parsed.data.fields.issuelinks ?? []) : []
      const wantId = input.linkId?.trim()
      const wantTarget = input.targetKey?.trim().toUpperCase()
      const wantRel = input.relationship?.trim().toLowerCase()

      const idsToDelete: string[] = []
      for (const link of links) {
        if (link.id === undefined) continue
        const id = String(link.id)
        const otherKey = link.outwardIssue?.key ?? link.inwardIssue?.key
        const rel = link.outwardIssue
          ? (link.type?.outward ?? link.type?.name)
          : (link.type?.inward ?? link.type?.name)
        if (wantId) {
          if (id === wantId) idsToDelete.push(id)
          continue
        }
        if (wantTarget && otherKey?.toUpperCase() !== wantTarget) continue
        if (
          wantRel &&
          rel?.toLowerCase() !== wantRel &&
          link.type?.name?.toLowerCase() !== wantRel
        ) {
          continue
        }
        idsToDelete.push(id)
      }
      if (!idsToDelete.length) {
        throw new JiraApiError(404, `No matching issue link found on ${cleanKey}.`)
      }
      for (const id of idsToDelete) {
        // oxlint-disable-next-line no-await-in-loop -- sequential deletion per link id
        const del = await request('DELETE', `${api}/issueLink/${encodeURIComponent(id)}`)
        if (del.status !== 200 && del.status !== 204 && del.status !== 404) {
          throw failed(`unlink ${id} from ${cleanKey}`, del.status, del.body)
        }
      }
      return idsToDelete.length
    },

    setIssueProperty,

    async listAccessibleProjects(): Promise<{ key: string; name: string }[]> {
      return (await loadAccessibleProjects()).projects
    },

    async getCreateMeta(projectKey: string, issueType?: string): Promise<JiraProjectCreateMeta> {
      const cleanKey = projectKey.trim().toUpperCase()
      if (!allowedProject(cleanKey)) {
        throw new JiraApiError(403, `Project ${cleanKey} is outside allowed projects`)
      }
      const cacheKey = `${cleanKey}:${issueType?.trim().toLowerCase() ?? '*'}`
      const hit = createMetaCache.get(cacheKey)
      if (hit && Date.now() - hit.at < CREATE_META_TTL_MS) return hit.value

      const typesListSchema = z.object({
        issueTypes: z
          .array(
            z.object({
              id: z.coerce.string(),
              name: z.string(),
              subtask: z.boolean().optional(),
            }),
          )
          .optional(),
        values: z
          .array(
            z.object({
              id: z.coerce.string(),
              name: z.string(),
              subtask: z.boolean().optional(),
            }),
          )
          .optional(),
      })
      const fieldsPageSchema = z.object({
        fields: z.array(createMetaFieldSchema).optional(),
        values: z.array(createMetaFieldSchema).optional(),
      })

      let issueTypes: JiraIssueTypeCreateMeta[] = []
      const listRes = await request(
        'GET',
        `${api}/issue/createmeta/${encodeURIComponent(cleanKey)}/issuetypes?maxResults=50`,
      )
      if (listRes.status === 200) {
        const parsedTypes = typesListSchema.safeParse(listRes.body)
        const allTypes = parsedTypes.success
          ? (parsedTypes.data.issueTypes ?? parsedTypes.data.values ?? [])
          : []
        const wanted = issueType?.trim().toLowerCase()
        const selected = wanted
          ? allTypes.filter((t) => t.name.toLowerCase() === wanted)
          : allTypes.filter((t) => !t.subtask).slice(0, 6)
        const targets = selected.length ? selected : allTypes.slice(0, 6)
        for (const it of targets) {
          // oxlint-disable-next-line no-await-in-loop -- bounded per project issue type
          const fieldsRes = await request(
            'GET',
            `${api}/issue/createmeta/${encodeURIComponent(cleanKey)}/issuetypes/${encodeURIComponent(it.id)}?maxResults=200`,
          )
          const rawMap: Record<string, z.infer<typeof createMetaFieldSchema>> = {}
          if (fieldsRes.status === 200) {
            const parsedFields = fieldsPageSchema.safeParse(fieldsRes.body)
            const arr = parsedFields.success
              ? (parsedFields.data.fields ?? parsedFields.data.values ?? [])
              : []
            for (const f of arr) {
              const id = f.fieldId ?? f.key
              if (id) rawMap[id] = f
            }
          }
          issueTypes.push({
            id: it.id,
            name: it.name,
            subtask: it.subtask === true,
            fields: parseCreateFields(rawMap),
          })
        }
      } else if (listRes.status === 404 || listRes.status === 400) {
        const legacySchema = z.object({
          projects: z
            .array(
              z.object({
                key: z.string(),
                issuetypes: z
                  .array(
                    z.object({
                      id: z.coerce.string(),
                      name: z.string(),
                      subtask: z.boolean().optional(),
                      fields: z.record(z.string(), createMetaFieldSchema).optional(),
                    }),
                  )
                  .default([]),
              }),
            )
            .default([]),
        })
        const legacyRes = await request(
          'GET',
          `${api}/issue/createmeta?projectKeys=${encodeURIComponent(cleanKey)}&expand=projects.issuetypes.fields`,
        )
        if (legacyRes.status === 200) {
          const parsedLegacy = legacySchema.safeParse(legacyRes.body)
          const proj = parsedLegacy.success ? parsedLegacy.data.projects[0] : undefined
          if (proj) {
            const wanted = issueType?.trim().toLowerCase()
            issueTypes = proj.issuetypes
              .filter((t) => (!wanted ? true : t.name.toLowerCase() === wanted))
              .slice(0, 8)
              .map((it) => ({
                id: it.id,
                name: it.name,
                subtask: it.subtask === true,
                fields: parseCreateFields(it.fields ?? {}),
              }))
          }
        }
      }

      const result: JiraProjectCreateMeta = { projectKey: cleanKey, issueTypes }
      createMetaCache.set(cacheKey, { at: Date.now(), value: result })
      return result
    },

    async downloadAttachment(
      attachmentId: string,
      maxBytes = JIRA_ATTACHMENT_MAX_BYTES,
    ): Promise<{ filename: string; mimeType: string; size: number; bytes: Uint8Array }> {
      const cleanId = attachmentId.trim()
      if (!/^\w[\w-]{0,80}$/u.test(cleanId)) {
        throw new JiraApiError(400, `Invalid attachment id ${attachmentId}`)
      }
      const metaRes = await request('GET', `${api}/attachment/${encodeURIComponent(cleanId)}`)
      if (metaRes.status !== 200)
        throw failed(`attachment ${cleanId} metadata`, metaRes.status, metaRes.body)
      const meta = attachmentSchema.safeParse(metaRes.body)
      if (!meta.success) {
        throw new JiraApiError(metaRes.status, 'Jira attachment metadata returned unexpected data')
      }
      const declaredSize = meta.data.size ?? 0
      if (declaredSize > maxBytes) {
        throw new JiraApiError(
          413,
          `Attachment ${meta.data.filename} (${declaredSize} bytes) exceeds ${maxBytes} bytes limit`,
        )
      }
      const contentEndpoint = `${api}/attachment/content/${encodeURIComponent(cleanId)}`
      const first = await send(contentEndpoint, {
        method: 'GET',
        headers: { Authorization: authorization },
        redirect: 'manual',
      })
      let finalResponse = first
      if ([301, 302, 303, 307, 308].includes(first.status)) {
        const location = first.headers.get('location')
        if (!location) throw new JiraApiError(first.status, 'Jira attachment redirect had no URL')
        const target = new URL(location, contentEndpoint)
        if (target.protocol !== 'https:' && target.protocol !== 'http:') {
          throw new JiraApiError(400, 'Jira attachment redirect used an unsupported protocol')
        }
        // Signed media CDN URLs authenticate via query signature; never forward Jira credentials.
        finalResponse = await send(target.href, { method: 'GET', redirect: 'error' })
      }
      if (finalResponse.status !== 200) {
        throw failed(`attachment ${cleanId} download`, finalResponse.status)
      }
      const buffer = new Uint8Array(await finalResponse.arrayBuffer())
      if (buffer.byteLength > maxBytes) {
        throw new JiraApiError(
          413,
          `Attachment ${meta.data.filename} (${buffer.byteLength} bytes) exceeds ${maxBytes} bytes limit`,
        )
      }
      return {
        filename: meta.data.filename,
        mimeType:
          meta.data.mimeType ??
          finalResponse.headers.get('content-type') ??
          'application/octet-stream',
        size: buffer.byteLength,
        bytes: buffer,
      }
    },

    async uploadAttachment(
      key: string,
      file: { filename: string; bytes: Uint8Array; mimeType?: string },
    ): Promise<JiraAttachment> {
      if (!allowedKey(key)) throw new JiraApiError(403, `Issue ${key} is outside allowed projects`)
      const form = new FormData()
      const copy = new Uint8Array(file.bytes.byteLength)
      copy.set(file.bytes)
      const blob = new Blob([copy], {
        type: file.mimeType ?? 'application/octet-stream',
      })
      form.append('file', blob, file.filename)
      let response: Response
      try {
        response = await send(`${api}/issue/${key}/attachments`, {
          method: 'POST',
          headers: {
            Authorization: authorization,
            Accept: 'application/json',
            'X-Atlassian-Token': 'no-check',
          },
          body: form,
          redirect: 'error',
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new JiraApiError(
          0,
          `Jira upload attachment on ${key} failed: ${reason.slice(0, 240)}`,
        )
      }
      const text = await response.text()
      let body: unknown
      try {
        body = text ? JSON.parse(text) : undefined
      } catch {
        body = undefined
      }
      if (response.status !== 200 && response.status !== 201) {
        throw failed(`upload attachment on ${key}`, response.status, body)
      }
      const list = z.array(attachmentSchema).safeParse(body)
      if (list.success && list.data[0]) return toAttachment(list.data[0])
      const single = attachmentSchema.safeParse(body)
      if (single.success) return toAttachment(single.data)
      throw new JiraApiError(response.status, 'Jira attachment upload returned unexpected data')
    },
  }
}
