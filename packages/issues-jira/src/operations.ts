import type { IssueCategory } from '@holtkeeper/issues'
import { z } from 'zod'

import type { JiraDoc } from './doc.ts'
import { renderJiraAdf, renderJiraWiki } from './doc.ts'
import { JIRA_DESCRIPTION_MAX_CHARS, JiraApiError, adfText } from './tracker.ts'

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

export interface JiraLinkedIssue {
  type: string
  direction: 'inward' | 'outward'
  key: string
  title?: string
  status?: string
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

export interface JiraRichIssue extends JiraRichIssueSummary {
  description?: string
  components: string[]
  fixVersions: string[]
  parent?: { key: string; title?: string; status?: string }
  subtasks: { key: string; title: string; status?: string }[]
  links: JiraLinkedIssue[]
  attachments: JiraAttachment[]
  availableTransitions: JiraAvailableTransition[]
  properties: Record<string, unknown>
  customFields: Record<string, unknown>
}

export interface JiraCreateIssueInput {
  projectKey: string
  type?: string
  summary: string
  description?: string | JiraDoc
  assigneeId?: string | null
  priority?: string
  labels?: readonly string[]
  parentKey?: string
  fields?: Record<string, unknown>
  properties?: Record<string, unknown>
}

export interface JiraUpdateIssueInput {
  summary?: string
  description?: string | JiraDoc | null
  assigneeId?: string | null
  priority?: string
  labels?: readonly string[]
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
  })
  .passthrough()

const richIssueSchema = z.object({
  key: z.string(),
  fields: richFieldsSchema,
  names: z.record(z.string(), z.string()).optional(),
})

const searchPageSchema = z.object({
  issues: z.array(
    z.object({
      key: z.string(),
      fields: richFieldsSchema,
    }),
  ),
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
})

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
          items: lines.map((line) => [
            { kind: 'text' as const, text: line.trim().replace(/^[-*]\s+/u, '') },
          ]),
        }
      }
      const heading = /^(#{1,4})\s+(.+)$/u.exec(chunk)
      if (heading && lines.length === 1) {
        const len = heading[1]!.length
        const level: 3 | 4 = len <= 3 ? 3 : 4
        return { kind: 'heading' as const, level, text: heading[2]!.trim() }
      }
      return { kind: 'paragraph' as const, content: [{ kind: 'text' as const, text: chunk }] }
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

const flattenCustomValue = (value: unknown): unknown => {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) {
    const items = value.map(flattenCustomValue).filter((item) => item !== undefined)
    return items.length ? items : undefined
  }
  if (typeof value === 'object') {
    const rec: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    if (typeof rec['value'] === 'string') return rec['value']
    if (typeof rec['name'] === 'string') return rec['name']
    if (typeof rec['displayName'] === 'string') return rec['displayName']
    if (rec['type'] === 'doc') {
      const text = adfText(rec).trim()
      return text || undefined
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

const failed = (what: string, status: number, body?: unknown) => {
  let detail = ''
  if (body && typeof body === 'object') {
    const rec = body as { errorMessages?: unknown; errors?: unknown }
    const msgs: string[] = []
    if (Array.isArray(rec.errorMessages)) {
      for (const m of rec.errorMessages) if (typeof m === 'string' && m) msgs.push(m)
    }
    if (rec.errors && typeof rec.errors === 'object') {
      for (const [k, v] of Object.entries(rec.errors)) {
        if (typeof v === 'string' && v) msgs.push(`${k}: ${v}`)
      }
    }
    if (msgs.length) detail = `: ${msgs.join('; ').slice(0, 260)}`
  }
  return new JiraApiError(status, `Jira ${what} failed with ${status}${detail}`)
}

export function createJiraOperations(deps: JiraOperationsDeps) {
  const { flavor, api, browse, authorization, send, allowedKey, allowedProject, request } = deps

  let fieldsByNameCache: Promise<Map<string, string>> | undefined

  const fieldsByName = (): Promise<Map<string, string>> => {
    fieldsByNameCache ??= request('GET', `${api}/field`)
      .then(({ status, body }) => {
        if (status !== 200) return new Map<string, string>()
        const parsed = z.array(fieldMetaSchema).safeParse(body)
        if (!parsed.success) return new Map<string, string>()
        const map = new Map<string, string>()
        for (const item of parsed.data) map.set(item.name.trim().toLowerCase(), item.id)
        return map
      })
      .catch(() => new Map<string, string>())
    return fieldsByNameCache
  }

  const resolveExtraFields = async (
    extra: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown>> => {
    if (!extra || !Object.keys(extra).length) return {}
    const out: Record<string, unknown> = {}
    let catalog: Map<string, string> | undefined
    for (const [rawKey, value] of Object.entries(extra)) {
      const trimmed = rawKey.trim()
      if (!trimmed) continue
      if (/^[a-z][a-zA-Z0-9_]*$/u.test(trimmed)) {
        out[trimmed] = value
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- fetched once and cached on the promise
      catalog ??= await fieldsByName()
      const mapped = catalog.get(trimmed.toLowerCase())
      out[mapped ?? trimmed] = value
    }
    return out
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
      .filter((k) => !k.startsWith('com.atlassian.'))
      .slice(0, 15)
    const pairs = await Promise.all(
      keys.map(async (propKey) => {
        const res = await request(
          'GET',
          `${api}/issue/${key}/properties/${encodeURIComponent(propKey)}`,
        ).catch(() => ({ status: 0, body: undefined }))
        if (res.status !== 200) return undefined
        const val = propertyValueSchema.safeParse(res.body)
        return val.success ? ([propKey, val.data.value] as const) : undefined
      }),
    )
    const out: Record<string, unknown> = {}
    for (const pair of pairs) if (pair) out[pair[0]] = pair[1]
    return out
  }

  return {
    async searchUsers(query: string, limit = 10): Promise<JiraPerson[]> {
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
    },

    async searchIssues(
      jql: string,
      options: { limit?: number } = {},
    ): Promise<JiraRichIssueSummary[]> {
      const limit = Math.min(Math.max(options.limit ?? 30, 1), 100)
      const fields =
        'summary,status,issuetype,priority,assignee,reporter,labels,created,updated,project'
      const params = new URLSearchParams({
        jql,
        fields,
        maxResults: String(limit),
        ...(flavor === 'datacenter' ? { validateQuery: 'warn' } : {}),
      })
      const path = flavor === 'cloud' ? 'search/jql' : 'search'
      const { status, body } = await request('GET', `${api}/${path}?${params.toString()}`)
      if (status !== 200) throw failed('issue search', status, body)
      const parsed = searchPageSchema.safeParse(body)
      if (!parsed.success) throw new JiraApiError(status, 'Jira search returned unexpected data')
      return parsed.data.issues
        .filter((raw) => allowedKey(raw.key))
        .map((raw) => toSummary(raw.key, raw.fields, browse))
    },

    async richIssue(key: string): Promise<JiraRichIssue | undefined> {
      if (!allowedKey(key)) return undefined
      const [{ status, body }, availableTransitions, properties] = await Promise.all([
        request('GET', `${api}/issue/${key}?expand=names`),
        readAvailableTransitions(key).catch(() => []),
        readIssueProperties(key).catch(() => ({})),
      ])
      if (status === 404 || status === 401 || status === 403) return undefined
      if (status !== 200) throw failed(`issue ${key}`, status, body)
      const parsed = richIssueSchema.safeParse(body)
      if (!parsed.success) return undefined
      const { fields, names } = parsed.data
      const summary = toSummary(parsed.data.key, fields, browse)
      const rawDesc = fields.description
      const descText = (typeof rawDesc === 'string' ? rawDesc : adfText(rawDesc))
        .replace(/\n{3,}/gu, '\n\n')
        .trim()

      const links: JiraLinkedIssue[] = []
      for (const link of fields.issuelinks ?? []) {
        if (link.outwardIssue && allowedKey(link.outwardIssue.key)) {
          links.push({
            type: link.type?.outward ?? link.type?.name ?? 'relates to',
            direction: 'outward',
            key: link.outwardIssue.key,
            ...(link.outwardIssue.fields?.summary
              ? { title: link.outwardIssue.fields.summary }
              : {}),
            ...(link.outwardIssue.fields?.status?.name
              ? { status: link.outwardIssue.fields.status.name }
              : {}),
          })
        }
        if (link.inwardIssue && allowedKey(link.inwardIssue.key)) {
          links.push({
            type: link.type?.inward ?? link.type?.name ?? 'relates to',
            direction: 'inward',
            key: link.inwardIssue.key,
            ...(link.inwardIssue.fields?.summary ? { title: link.inwardIssue.fields.summary } : {}),
            ...(link.inwardIssue.fields?.status?.name
              ? { status: link.inwardIssue.fields.status.name }
              : {}),
          })
        }
      }

      const customFields: Record<string, unknown> = {}
      for (const [fieldId, rawVal] of Object.entries(fields)) {
        if (!fieldId.startsWith('customfield_')) continue
        const flat = flattenCustomValue(rawVal)
        if (flat === undefined || flat === '') continue
        const label = names?.[fieldId] ?? fieldId
        customFields[label] = flat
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
          .map((sub) => ({
            key: sub.key,
            title: sub.fields?.summary ?? sub.key,
            ...(sub.fields?.status?.name ? { status: sub.fields.status.name } : {}),
          })),
        links,
        attachments: (fields.attachment ?? []).map(toAttachment),
        availableTransitions,
        properties,
        customFields,
      }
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
        project: { key: projectKey },
        issuetype: { name: input.type?.trim() || 'Task' },
        summary: input.summary.trim(),
        ...(description !== undefined ? { description } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(input.priority ? { priority: { name: input.priority } } : {}),
        ...(input.labels ? { labels: [...input.labels] } : {}),
        ...(input.parentKey ? { parent: { key: input.parentKey.trim().toUpperCase() } } : {}),
      }
      const { status, body } = await request('POST', `${api}/issue`, { fields })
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

    setIssueProperty,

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
