import type { Issue, IssueCategory, IssueDetails, IssueTracker } from '@holtkeeper/issues'
import { z } from 'zod'

/** The subset of `fetch` the client uses; the global `fetch` satisfies it. */
type FetchLike = (input: string, init: RequestInit) => Promise<Response>

/** Options of `jiraTracker`. */
export interface JiraOptions {
  /** Cloud `https://<site>.atlassian.net`, or the Data Center base URL with its context path. */
  url: string
  auth: { kind: 'basic'; email: string; token: string } | { kind: 'bearer'; token: string }
  /** Default `cloud` for `*.atlassian.net` and `api.atlassian.com`, `datacenter` otherwise. */
  flavor?: 'cloud' | 'datacenter'
  /** Project keys (`ABC`) whose issues may be read; other keys are never sent. Default: any. */
  projects?: readonly string[]
  fetch?: FetchLike
}

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/u
const BATCH = 100
const SINGLE_CONCURRENCY = 5

const issueSchema = z.object({
  key: z.string(),
  fields: z.object({
    summary: z.string().nullish(),
    status: z
      .object({
        name: z.string().optional(),
        statusCategory: z.object({ key: z.string().optional() }).optional(),
      })
      .nullish(),
    issuetype: z.object({ name: z.string().optional() }).nullish(),
  }),
})

const searchSchema = z.object({ issues: z.array(issueSchema) })

const detailsSchema = issueSchema.extend({
  fields: issueSchema.shape.fields.extend({ description: z.unknown().optional() }),
})

/** How much of a description `issue` returns. */
export const JIRA_DESCRIPTION_MAX_CHARS = 6000

interface AdfNode {
  type?: unknown
  text?: unknown
  content?: unknown
  attrs?: { text?: unknown; shortName?: unknown; url?: unknown } | null
}

const BLOCKS = new Set(['paragraph', 'heading', 'codeBlock', 'blockquote', 'rule', 'panel'])

/** Plain text of an Atlassian Document Format node: paragraphs on lines, list items with `- `. */
export function adfText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const { type, text, content, attrs } = node as AdfNode
  if (type === 'text') return typeof text === 'string' ? text : ''
  if (type === 'hardBreak') return '\n'
  if (type === 'mention' || type === 'emoji' || type === 'inlineCard') {
    const label = attrs?.text ?? attrs?.shortName ?? attrs?.url
    return typeof label === 'string' ? label : ''
  }
  const inner = Array.isArray(content) ? content.map(adfText).join('') : ''
  if (type === 'listItem') return `- ${inner.trim()}\n`
  if (typeof type === 'string' && BLOCKS.has(type)) return `${inner.trim()}\n\n`
  return inner
}

/** A description as Jira returns it: wiki text (REST v2) or a document (REST v3). */
const descriptionText = (value: unknown): string =>
  (typeof value === 'string' ? value : adfText(value)).replace(/\n{3,}/g, '\n\n').trim()

const categories: Record<string, IssueCategory> = {
  new: 'todo',
  indeterminate: 'doing',
  done: 'done',
}

/** A Jira request that failed; the message carries the status and never the credentials. */
export class JiraApiError extends Error {
  readonly status: number
  readonly fieldErrors?: Readonly<Record<string, string>>
  readonly errorMessages?: readonly string[]
  readonly rejectedFieldKeys?: readonly string[]

  constructor(
    status: number,
    message: string,
    details?: {
      fieldErrors?: Readonly<Record<string, string>>
      errorMessages?: readonly string[]
      rejectedFieldKeys?: readonly string[]
    },
  ) {
    super(message)
    this.status = status
    if (details?.fieldErrors && Object.keys(details.fieldErrors).length > 0) {
      this.fieldErrors = details.fieldErrors
    }
    if (details?.errorMessages && details.errorMessages.length > 0) {
      this.errorMessages = details.errorMessages
    }
    if (details?.rejectedFieldKeys && details.rejectedFieldKeys.length > 0) {
      this.rejectedFieldKeys = details.rejectedFieldKeys
    }
  }
}

export function isJiraScopeMismatch(status: number, body: unknown): boolean {
  if (status !== 401 && status !== 403) return false
  if (!body || typeof body !== 'object') return false
  const message = (body as { message?: unknown }).message
  return typeof message === 'string' && message.toLowerCase().includes('scope does not match')
}

const scopeHintFor = (what: string): string => {
  if (what.includes('board')) {
    return ' (add read:board-scope:jira-software, read:issue:jira-software, and read:project:jira to the Jira token scopes)'
  }
  if (what.includes('myself') || what.includes('user')) {
    return ' (add read:jira-user to the Jira token scopes)'
  }
  if (
    what.includes('comment') ||
    what.includes('create') ||
    what.includes('update') ||
    what.includes('transition') ||
    what.includes('property') ||
    what.includes('attachment')
  ) {
    return ' (add write:jira-work to the Jira token scopes)'
  }
  return ' (add read:jira-work to the Jira token scopes)'
}

export function jiraErrorMessage(what: string, status: number, body?: unknown): JiraApiError {
  const msgs: string[] = []
  const errorMessages: string[] = []
  const fieldErrors: Record<string, string> = {}
  if (body && typeof body === 'object') {
    const rec = body as {
      message?: unknown
      error?: unknown
      errorMessages?: unknown
      errors?: unknown
    }
    if (typeof rec.message === 'string' && rec.message) msgs.push(rec.message)
    if (typeof rec.error === 'string' && rec.error) msgs.push(rec.error)
    if (Array.isArray(rec.errorMessages)) {
      for (const m of rec.errorMessages) {
        if (typeof m === 'string' && m) {
          msgs.push(m)
          errorMessages.push(m)
        }
      }
    }
    if (rec.errors && typeof rec.errors === 'object') {
      for (const [k, v] of Object.entries(rec.errors)) {
        if (typeof v === 'string' && v) {
          msgs.push(`${k}: ${v}`)
          fieldErrors[k] = v
        }
      }
    }
  }
  const detail = [...new Set(msgs)].join('; ').slice(0, 260)
  const hint = detail.toLowerCase().includes('scope does not match') ? scopeHintFor(what) : ''
  return new JiraApiError(
    status,
    `Jira ${what} failed with ${status}${detail ? `: ${detail}` : ''}${hint}`,
    { fieldErrors, errorMessages },
  )
}

const wrappedTransports = new WeakSet<FetchLike>()
const tenantCloudIds = new Map<string, Promise<string | undefined>>()
const SCOPED_CLOUD_TOKEN = /^AT[SC]TT/u
const tenantInfoSchema = z.object({ cloudId: z.string().trim().min(1) })

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504])
const MAX_TRANSIENT_RETRIES = 2

const isIdempotentJiraRequest = (input: string, init: RequestInit): boolean => {
  const method = (init.method ?? 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return true
  if (method === 'POST') {
    return /\/rest\/api\/[23]\/search(?:\/jql)?(?:\?|$)/u.test(input)
  }
  return false
}

const retryDelayMs = (response: Response | undefined, attempt: number, isMock: boolean): number => {
  const retryAfter = response?.headers.get('retry-after')
  if (retryAfter) {
    const seconds = Number.parseFloat(retryAfter)
    if (Number.isFinite(seconds)) return Math.min(Math.max(seconds * 1000, 10), 2500)
  }
  if (isMock) return 10
  return attempt === 0 ? 150 : 450
}

const withTransientRetry = (send: FetchLike, isMock: boolean): FetchLike => {
  return async (input, init) => {
    const canRetry = isIdempotentJiraRequest(input, init)
    let attempt = 0
    while (true) {
      let response: Response | undefined
      try {
        // oxlint-disable-next-line no-await-in-loop -- sequential retry on transient errors
        response = await send(input, init)
      } catch (err) {
        if (!canRetry || attempt >= MAX_TRANSIENT_RETRIES) throw err
        const delay = retryDelayMs(undefined, attempt, isMock)
        attempt += 1
        // oxlint-disable-next-line no-await-in-loop -- backoff before retry
        await new Promise((resolve) => setTimeout(resolve, delay))
        continue
      }
      if (
        !canRetry ||
        !RETRYABLE_STATUSES.has(response.status) ||
        attempt >= MAX_TRANSIENT_RETRIES
      ) {
        return response
      }
      const delay = retryDelayMs(response, attempt, isMock)
      attempt += 1
      // oxlint-disable-next-line no-await-in-loop -- backoff before retry
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

export function createJiraTransport(
  base: URL,
  options: Pick<JiraOptions, 'auth' | 'fetch'>,
): FetchLike {
  const rawSend: FetchLike = options.fetch ?? fetch
  if (wrappedTransports.has(rawSend)) return rawSend
  const sendWithRetry = withTransientRetry(rawSend, Boolean(options.fetch))
  if (!base.hostname.endsWith('.atlassian.net')) {
    wrappedTransports.add(sendWithRetry)
    return sendWithRetry
  }
  const root = base.href.replace(/\/+$/u, '')
  const restPrefix = `${root}/rest/`
  let localCloudIdPromise: Promise<string | undefined> | undefined

  const fetchCloudId = async (): Promise<string | undefined> => {
    try {
      const response = await sendWithRetry(`${root}/_edge/tenant_info`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
      })
      if (response.status !== 200) return undefined
      const parsed = tenantInfoSchema.safeParse(await response.json().catch(() => undefined))
      return parsed.success ? parsed.data.cloudId : undefined
    } catch {
      return undefined
    }
  }

  const resolveCloudId = (): Promise<string | undefined> => {
    if (options.fetch) {
      localCloudIdPromise ??= fetchCloudId()
      return localCloudIdPromise
    }
    const existing = tenantCloudIds.get(root)
    if (existing) return existing
    const pending = fetchCloudId().then((id) => {
      if (!id) tenantCloudIds.delete(root)
      return id
    })
    tenantCloudIds.set(root, pending)
    return pending
  }

  let mode: 'direct' | 'gateway' | 'auto' = SCOPED_CLOUD_TOKEN.test(options.auth.token)
    ? 'gateway'
    : 'auto'

  const transport: FetchLike = async (input, init) => {
    if (!input.startsWith(restPrefix) || mode === 'direct') return sendWithRetry(input, init)
    const suffix = input.slice(root.length)
    if (mode === 'gateway') {
      const cloudId = await resolveCloudId()
      if (!cloudId) return sendWithRetry(input, init)
      return sendWithRetry(
        `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}${suffix}`,
        init,
      )
    }
    const directRes = await sendWithRetry(input, init)
    if (directRes.status !== 401 && directRes.status !== 403) {
      mode = 'direct'
      return directRes
    }
    const replayable =
      !init.body ||
      typeof init.body === 'string' ||
      init.body instanceof Uint8Array ||
      init.body instanceof FormData
    if (!replayable) return directRes
    const cloudId = await resolveCloudId()
    if (!cloudId) {
      mode = 'direct'
      return directRes
    }
    const gatewayRes = await sendWithRetry(
      `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}${suffix}`,
      init,
    ).catch(() => undefined)
    if (!gatewayRes) return directRes
    if (gatewayRes.ok) {
      mode = 'gateway'
      return gatewayRes
    }
    const text = await gatewayRes
      .clone()
      .text()
      .catch(() => '')
    if (text.toLowerCase().includes('scope does not match')) {
      mode = 'gateway'
      return gatewayRes
    }
    mode = 'direct'
    return directRes
  }

  wrappedTransports.add(transport)
  return transport
}

export const isCloud = (url: URL) =>
  url.hostname.endsWith('.atlassian.net') || url.hostname === 'api.atlassian.com'

/**
 * A read-only `IssueTracker` for one Jira site: up to 100 keys per search (`key in (...)`), and
 * when Jira refuses the search because a key does not exist, one request per key with unknown
 * ones left out. `issue` reads one issue with its description as plain text (documents of REST v3
 * flattened, at most `JIRA_DESCRIPTION_MAX_CHARS`), and `undefined` when Jira answers 401, 403 or
 * 404. Keys that do not look like Jira keys, or belong to a project outside `projects`, are never
 * sent. Requests never follow
 * redirects, so the credentials stay on the configured host.
 */
export function jiraTracker(options: JiraOptions): IssueTracker {
  const base = new URL(options.url.replace(/\/+$/u, ''))
  const root = base.href.replace(/\/+$/u, '')
  const flavor = options.flavor ?? (isCloud(base) ? 'cloud' : 'datacenter')
  const api = flavor === 'cloud' ? `${root}/rest/api/3` : `${root}/rest/api/2`
  const browse = base.hostname === 'api.atlassian.com' ? undefined : `${root}/browse`
  const projects = options.projects?.length ? new Set(options.projects) : undefined
  const send = createJiraTransport(base, options)
  const authorization =
    options.auth.kind === 'basic'
      ? `Basic ${btoa(`${options.auth.email}:${options.auth.token}`)}`
      : `Bearer ${options.auth.token}`
  const fields = 'summary,status,issuetype'

  const get = async (url: string): Promise<{ status: number; body: unknown }> => {
    let response: Response
    try {
      response = await send(url, {
        method: 'GET',
        headers: { Authorization: authorization, Accept: 'application/json' },
        redirect: 'error',
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new JiraApiError(0, `Jira GET ${new URL(url).pathname} failed: ${reason.slice(0, 300)}`)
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

  const toIssue = (raw: z.infer<typeof issueSchema>): Issue => {
    const category = categories[raw.fields.status?.statusCategory?.key ?? '']
    return {
      key: raw.key,
      title: raw.fields.summary ?? raw.key,
      ...(raw.fields.status?.name ? { status: raw.fields.status.name } : {}),
      ...(category ? { category } : {}),
      ...(raw.fields.issuetype?.name ? { type: raw.fields.issuetype.name } : {}),
      ...(browse ? { url: `${browse}/${raw.key}` } : {}),
    }
  }

  const one = async (key: string): Promise<Issue | undefined> => {
    const { status, body } = await get(`${api}/issue/${key}?fields=${fields}`)
    if (status === 404) return undefined
    if (status !== 200) throw jiraErrorMessage(`issue ${key}`, status, body)
    const parsed = issueSchema.safeParse(body)
    return parsed.success ? toIssue(parsed.data) : undefined
  }

  const details = async (key: string): Promise<IssueDetails | undefined> => {
    if (!KEY.test(key) || (projects && !projects.has(key.slice(0, key.lastIndexOf('-')))))
      return undefined
    const { status, body } = await get(`${api}/issue/${key}?fields=${fields},description`)
    if (status === 404 || status === 401 || status === 403) return undefined
    if (status !== 200) throw jiraErrorMessage(`issue ${key}`, status, body)
    const parsed = detailsSchema.safeParse(body)
    if (!parsed.success) return undefined
    const description = descriptionText(parsed.data.fields.description)
    return {
      ...toIssue(parsed.data),
      ...(description && { description: description.slice(0, JIRA_DESCRIPTION_MAX_CHARS) }),
    }
  }

  const singly = async (keys: readonly string[]) => {
    const found: Issue[] = []
    for (let at = 0; at < keys.length; at += SINGLE_CONCURRENCY) {
      // oxlint-disable-next-line no-await-in-loop -- a few requests at a time keep Jira's rate limits
      const issues = await Promise.all(keys.slice(at, at + SINGLE_CONCURRENCY).map(one))
      found.push(...issues.filter((issue) => issue !== undefined))
    }
    return found
  }

  const batch = async (keys: readonly string[]) => {
    const params = new URLSearchParams({
      jql: `key in (${keys.join(',')})`,
      fields,
      maxResults: String(keys.length),
      ...(flavor === 'datacenter' ? { validateQuery: 'warn' } : {}),
    })
    const path = flavor === 'cloud' ? 'search/jql' : 'search'
    const { status, body } = await get(`${api}/${path}?${params.toString()}`)
    if (status === 400) return singly(keys)
    if (status !== 200) throw jiraErrorMessage('search', status, body)
    const parsed = searchSchema.safeParse(body)
    if (!parsed.success)
      throw new JiraApiError(status, 'Jira search returned an unexpected response')
    return parsed.data.issues.map(toIssue)
  }

  return {
    provider: 'jira',
    issue: details,
    async issues(keys) {
      const valid = [...new Set(keys)].filter(
        (key) => KEY.test(key) && (!projects || projects.has(key.slice(0, key.lastIndexOf('-')))),
      )
      const found: Issue[] = []
      for (let at = 0; at < valid.length; at += BATCH)
        // oxlint-disable-next-line no-await-in-loop -- one search after another
        found.push(...(await batch(valid.slice(at, at + BATCH))))
      return found
    },
  }
}

/** Credential kind for Jira sites; the secret is the API token or personal access token. */
export const JIRA_CREDENTIAL_KIND = 'jira'

const sharedOptions = {
  flavor: z.enum(['cloud', 'datacenter']).optional(),
  projects: z
    .array(z.string().regex(/^[A-Z][A-Z0-9_]+$/u, { message: 'must be a project key like ABC' }))
    .optional(),
}

const optionsSchema = z.discriminatedUnion('authKind', [
  z.object({
    authKind: z.literal('basic'),
    email: z.string().trim().min(1).includes('@', { message: 'must be an email address' }),
    ...sharedOptions,
  }),
  z.object({ authKind: z.literal('bearer'), ...sharedOptions }),
])

/**
 * A `CredentialOptionsValidator` for `@holtkeeper/credentials`: checks `jira` options and returns
 * `field: message` problems; `undefined` for other kinds.
 */
export function validateJiraCredentialOptions(
  kind: string,
  options: Record<string, unknown> | undefined,
): string[] | undefined {
  if (kind !== JIRA_CREDENTIAL_KIND) return undefined
  const parsed = optionsSchema.safeParse(options ?? {})
  if (parsed.success) return []
  return parsed.error.issues.map(
    (issue) => `options.${issue.path.join('.') || '(root)'}: ${issue.message}`,
  )
}

export function parseJiraCredentialOptions(options: Record<string, unknown> | undefined) {
  const parsed = optionsSchema.safeParse(options ?? {})
  if (!parsed.success)
    throw new Error(
      `invalid jira credential options: ${validateJiraCredentialOptions(JIRA_CREDENTIAL_KIND, options)!.join('; ')}`,
    )
  return parsed.data
}

/**
 * The tracker of a stored `jira` credential (`url`, options `{ authKind: 'basic', email }` or
 * `{ authKind: 'bearer' }`, optional `flavor` and `projects`) and its revealed secret. Throws when the kind or
 * options are wrong.
 */
export function jiraFromCredential(
  credential: { kind: string; url: string; options?: Record<string, unknown> },
  secret: string,
  overrides: Pick<JiraOptions, 'fetch'> = {},
): IssueTracker {
  if (credential.kind !== JIRA_CREDENTIAL_KIND)
    throw new Error(`expected a ${JIRA_CREDENTIAL_KIND} credential, got ${credential.kind}`)
  const options = parseJiraCredentialOptions(credential.options)
  return jiraTracker({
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
