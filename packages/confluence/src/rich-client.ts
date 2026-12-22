import { resolveSecret } from '@holtkeeper/forge'
import { z } from 'zod'

import { type ConfluenceOptions, detectFlavor } from './confluence.ts'
import { ConfluenceApiError, ConfluenceInputError, VersionConflictError } from './errors.ts'
import { appendToStorage, replaceHeadingSectionInStorage } from './heading-section.ts'
import { sanitizeHtml } from './html.ts'
import { markdownToStorage } from './markdown.ts'
import { replaceSectionInStorage } from './markers.ts'
import {
  type ConfluenceHeading,
  extractConfluenceExcerpt,
  extractHeadingList,
  storageToMarkdown,
} from './storage-view.ts'
import type { DocumentFormat } from './types.ts'
import { decodeTinyLinkPageId, parseConfluenceUrl } from './url.ts'

export interface ConfluenceCache {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>
  delete(key: string): Promise<void>
}

export interface ConfluencePerson {
  id: string
  username?: string
  displayName: string
  email?: string
  avatarUrl?: string
}

export interface ConfluenceSpace {
  id: string
  key: string
  name: string
  type: string
  url: string
}

export interface ConfluencePageSummary {
  id: string
  title: string
  spaceKey?: string
  spaceName?: string
  version: number
  status: string
  updatedAt?: string
  author?: ConfluencePerson
  excerpt?: string
  url: string
}

export interface ConfluenceAncestor {
  id: string
  title: string
  url: string
}

export interface ConfluenceAttachment {
  id: string
  filename: string
  mimeType: string
  size: number
  downloadPath?: string
  createdAt?: string
  author?: ConfluencePerson
}

export interface ConfluenceComment {
  id: string
  bodyMarkdown: string
  bodyStorage: string
  createdAt: string
  author?: ConfluencePerson
  location: 'footer' | 'inline'
  selection?: string
  parentId?: string
}

export interface ConfluenceVersion {
  number: number
  when?: string
  message?: string
  by?: ConfluencePerson
}

export interface ConfluenceRichPage extends ConfluencePageSummary {
  bodyStorage: string
  bodyMarkdown: string
  ancestors: ConfluenceAncestor[]
  labels: string[]
  headings: ConfluenceHeading[]
  isRestricted?: boolean
}

export interface ConfluenceSearchInput {
  query?: string
  cql?: string
  space?: string
  label?: string
  contributor?: string
  ancestorId?: string
  updatedWithinDays?: number
  limit?: number
  start?: number
  cursor?: string
}

export interface ConfluenceSearchPage {
  pages: ConfluencePageSummary[]
  totalSize?: number
  nextStart?: number
  nextCursor?: string
  isLast: boolean
}

export interface ConfluenceRichSearchPage {
  pages: ConfluenceRichPage[]
  totalSize?: number
  nextStart?: number
  nextCursor?: string
  isLast: boolean
}

export interface ConfluenceRichClientOptions extends ConfluenceOptions {
  cache?: ConfluenceCache
  viewerId?: string
}

export interface ConfluenceRichClient {
  readonly flavor: 'cloud' | 'datacenter'
  readonly siteUrl: string
  readonly webBase: string
  currentUser(): Promise<ConfluencePerson>
  listSpaces(options?: { limit?: number }): Promise<ConfluenceSpace[]>
  resolveRef(ref: string | { spaceKey: string; title?: string }): Promise<string>
  searchPages(input: ConfluenceSearchInput): Promise<ConfluencePageSummary[]>
  searchPagesPage(input: ConfluenceSearchInput): Promise<ConfluenceSearchPage>
  searchRichPagesPage(input: ConfluenceSearchInput): Promise<ConfluenceRichSearchPage>
  getPageSummary(
    ref: string,
    options?: { anchor?: string; refresh?: boolean },
  ): Promise<ConfluencePageSummary>
  getPage(ref: string, options?: { version?: number }): Promise<ConfluenceRichPage>
  checkUserReadAccess(
    pageId: string,
    accountId?: string,
  ): Promise<{ allowed: boolean; isRestricted: boolean }>
  listChildren(pageId: string, limit?: number): Promise<ConfluencePageSummary[]>
  listComments(pageId: string, limit?: number): Promise<ConfluenceComment[]>
  listAttachments(pageId: string, limit?: number): Promise<ConfluenceAttachment[]>
  downloadAttachment(
    pageId: string,
    attachmentId: string,
    maxBytes?: number,
  ): Promise<{ filename: string; mimeType: string; size: number; bytes: Uint8Array }>
  listVersions(pageId: string, limit?: number): Promise<ConfluenceVersion[]>
  createPage(input: {
    spaceKey: string
    title: string
    content: string
    format: DocumentFormat
    parentId?: string
    labels?: readonly string[]
  }): Promise<ConfluenceRichPage>
  updatePage(input: {
    pageId: string
    title?: string
    content: string
    format: DocumentFormat
    expectedVersion: number
    message?: string
  }): Promise<ConfluenceRichPage>
  replaceHeadingSection(input: {
    pageId: string
    heading: string
    content: string
    format: DocumentFormat
    expectedVersion?: number
    message?: string
  }): Promise<{ page: ConfluenceRichPage; changed: boolean; matchedHeading: string }>
  replaceMarkerSection(input: {
    pageId: string
    markerId: string
    content: string
    format: DocumentFormat
    expectedVersion?: number
    message?: string
  }): Promise<{ page: ConfluenceRichPage; changed: boolean }>
  appendPage(input: {
    pageId: string
    content: string
    format: DocumentFormat
    expectedVersion?: number
    message?: string
  }): Promise<ConfluenceRichPage>
  addComment(input: {
    pageId: string
    content: string
    format: DocumentFormat
    parentCommentId?: string
  }): Promise<{ id: string; url: string }>
  uploadAttachment(
    pageId: string,
    file: { filename: string; bytes: Uint8Array; mimeType?: string },
  ): Promise<ConfluenceAttachment>
  setLabels(pageId: string, labels: readonly string[]): Promise<string[]>
}

const ACCESS_TTL_SECONDS = 15 * 60
const META_TTL_SECONDS = 10 * 60
const TINY_TTL_SECONDS = 24 * 60 * 60
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024

const trimSlashes = (value: string) => value.replace(/\/+$/u, '')
const escapeCql = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')

const toStorage = (content: string, format: DocumentFormat): string => {
  if (format === 'markdown') return markdownToStorage(content)
  if (format === 'html') return sanitizeHtml(content)
  if (format === 'storage') return content
  throw new ConfluenceInputError(`unsupported format ${JSON.stringify(format)}`)
}

const optStr = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined)

const optNum = z
  .number()
  .nullish()
  .transform((v) => v ?? undefined)

const userSchema = z.object({
  accountId: optStr,
  username: optStr,
  userKey: optStr,
  displayName: optStr,
  publicName: optStr,
  email: optStr,
  profilePicture: z
    .object({ path: optStr })
    .nullish()
    .transform((v) => v ?? undefined),
})

const linksSchema = z
  .object({
    webui: optStr,
    base: optStr,
    download: optStr,
  })
  .nullish()
  .transform((v) => v ?? undefined)

const spaceSchema = z.object({
  id: z.coerce
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  key: z.string(),
  name: z.string(),
  type: optStr,
  homepage: z
    .object({ id: z.coerce.string() })
    .nullish()
    .transform((v) => v ?? undefined),
  _links: linksSchema,
})

const contentSchema = z.object({
  id: z.coerce.string(),
  type: optStr,
  status: optStr,
  title: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  space: z
    .object({ key: optStr, name: optStr })
    .nullish()
    .transform((v) => v ?? undefined),
  version: z
    .object({
      number: z.number().int().positive(),
      when: optStr,
      message: optStr,
      by: userSchema.nullish().transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  history: z
    .object({
      lastUpdated: z
        .object({
          when: optStr,
          by: userSchema.nullish().transform((v) => v ?? undefined),
        })
        .nullish()
        .transform((v) => v ?? undefined),
      createdBy: userSchema.nullish().transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  ancestors: z
    .array(
      z.object({
        id: z.coerce.string(),
        title: z
          .string()
          .nullish()
          .transform((v) => v ?? ''),
        _links: linksSchema,
      }),
    )
    .nullish()
    .transform((v) => v ?? undefined),
  metadata: z
    .object({
      mediaType: optStr,
      labels: z
        .object({
          results: z.array(z.object({ name: z.string() })).default([]),
        })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  extensions: z
    .object({
      mediaType: optStr,
      fileSize: optNum,
      location: optStr,
      inlineProperties: z
        .object({
          originalSelection: optStr,
        })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  body: z
    .object({
      storage: z
        .object({ value: z.string() })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  restrictions: z
    .object({
      read: z
        .object({
          restrictions: z
            .object({
              user: z
                .object({ results: z.array(userSchema).default([]) })
                .nullish()
                .transform((v) => v ?? undefined),
              group: z
                .object({ results: z.array(z.object({ name: optStr })).default([]) })
                .nullish()
                .transform((v) => v ?? undefined),
            })
            .nullish()
            .transform((v) => v ?? undefined),
        })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  _links: linksSchema,
})

const permissionCheckSchema = z.object({
  hasPermission: z.boolean(),
})

const readRestrictionSchema = z.object({
  restrictions: z
    .object({
      user: z
        .object({ results: z.array(userSchema).default([]) })
        .nullish()
        .transform((v) => v ?? undefined),
      group: z
        .object({ results: z.array(z.object({ name: optStr })).default([]) })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
})

const searchResultSchema = z.object({
  start: optNum,
  limit: optNum,
  size: optNum,
  totalSize: optNum,
  _links: z
    .object({ next: optStr })
    .passthrough()
    .nullish()
    .transform((v) => v ?? undefined),
  results: z
    .array(
      z.object({
        excerpt: optStr,
        lastModified: optStr,
        url: optStr,
        content: contentSchema.nullish().transform((v) => v ?? undefined),
      }),
    )
    .default([]),
})

const contentListSchema = z.object({
  start: optNum,
  limit: optNum,
  size: optNum,
  totalSize: optNum,
  _links: z
    .object({ next: optStr })
    .passthrough()
    .nullish()
    .transform((v) => v ?? undefined),
  results: z.array(contentSchema).default([]),
})

const spaceListSchema = z.object({
  results: z.array(spaceSchema).default([]),
})

const versionListSchema = z.object({
  results: z
    .array(
      z.object({
        number: z.number().int().positive(),
        when: optStr,
        message: optStr,
        by: userSchema.nullish().transform((v) => v ?? undefined),
      }),
    )
    .default([]),
})

const labelsResponseSchema = z.object({
  results: z.array(z.object({ name: z.string() })).default([]),
})

const v2SpaceSchema = z.object({
  id: z.coerce.string(),
  key: z.string(),
  name: z.string(),
  type: optStr,
  homepageId: z.coerce
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  _links: linksSchema,
})

const v2SpaceListSchema = z.object({
  results: z.array(v2SpaceSchema).default([]),
})

const v2PageSchema = z.object({
  id: z.coerce.string(),
  title: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  status: optStr,
  spaceId: z.coerce
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  parentId: z.coerce
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  createdAt: optStr,
  authorId: optStr,
  version: z
    .object({
      number: z.number().int().positive(),
      createdAt: optStr,
      message: optStr,
      authorId: optStr,
    })
    .nullish()
    .transform((v) => v ?? undefined),
  body: z
    .object({
      storage: z
        .object({ value: z.string() })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  labels: z
    .object({ results: z.array(z.object({ name: z.string() })).default([]) })
    .nullish()
    .transform((v) => v ?? undefined),
  _links: linksSchema,
})

const v2CommentSchema = z.object({
  id: z.coerce.string(),
  parentCommentId: z.coerce
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  createdAt: optStr,
  version: z
    .object({
      createdAt: optStr,
      authorId: optStr,
    })
    .nullish()
    .transform((v) => v ?? undefined),
  properties: z
    .object({
      inlineOriginalSelection: optStr,
    })
    .nullish()
    .transform((v) => v ?? undefined),
  body: z
    .object({
      storage: z
        .object({ value: z.string() })
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  _links: linksSchema,
})

const v2CommentListSchema = z.object({
  results: z.array(v2CommentSchema).default([]),
})

const v2AttachmentSchema = z.object({
  id: z.coerce.string(),
  title: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  mediaType: optStr,
  fileSize: optNum,
  downloadLink: optStr,
  createdAt: optStr,
  version: z
    .object({
      createdAt: optStr,
      authorId: optStr,
    })
    .nullish()
    .transform((v) => v ?? undefined),
  _links: linksSchema,
})

const v2AttachmentListSchema = z.object({
  results: z.array(v2AttachmentSchema).default([]),
})

const v2VersionListSchema = z.object({
  results: z
    .array(
      z.object({
        number: z.number().int().positive(),
        createdAt: optStr,
        message: optStr,
        authorId: optStr,
      }),
    )
    .default([]),
})

const isGone = (error: unknown): boolean =>
  error instanceof ConfluenceApiError && error.status === 410

const extractNextCursor = (nextLink: string | undefined): string | undefined => {
  if (!nextLink) return undefined
  try {
    const cur = new URL(nextLink, 'https://confluence.local').searchParams.get('cursor')
    return cur || undefined
  } catch {
    return undefined
  }
}

const toV2Comment = (
  item: z.infer<typeof v2CommentSchema>,
  location: 'footer' | 'inline',
): ConfluenceComment => {
  const storage = item.body?.storage?.value ?? ''
  const selection = item.properties?.inlineOriginalSelection
  return {
    id: item.id,
    bodyStorage: storage,
    bodyMarkdown: storageToMarkdown(storage),
    createdAt: item.version?.createdAt ?? item.createdAt ?? '',
    location,
    ...(selection ? { selection } : {}),
    ...(item.parentCommentId ? { parentId: item.parentCommentId } : {}),
  }
}

const cachedMetaSchema = z.object({
  id: z.string(),
  title: z.string(),
  spaceKey: z.string().optional(),
  spaceName: z.string().optional(),
  version: z.number(),
  status: z.string(),
  updatedAt: z.string().optional(),
  author: z
    .object({
      id: z.string(),
      username: z.string().optional(),
      displayName: z.string(),
      email: z.string().optional(),
      avatarUrl: z.string().optional(),
    })
    .optional(),
  url: z.string(),
  markdown: z.string(),
})

const stripHtmlExcerpt = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined
  const cleaned = raw
    .replaceAll('@@@hl@@@', '')
    .replaceAll('@@@endhl@@@', '')
    .replace(/<[^>]+>/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned || undefined
}

const isReadRestricted = (raw: z.infer<typeof contentSchema>): boolean => {
  if (raw.space?.key?.startsWith('~')) return true
  const users = raw.restrictions?.read?.restrictions?.user?.results ?? []
  const groups = raw.restrictions?.read?.restrictions?.group?.results ?? []
  return users.length > 0 || groups.length > 0
}

export function createConfluenceRichClient(
  options: ConfluenceRichClientOptions,
): ConfluenceRichClient {
  if (!URL.canParse(options.url) || !['http:', 'https:'].includes(new URL(options.url).protocol)) {
    throw new ConfluenceInputError('url must be an http(s) URL')
  }
  const flavor = options.flavor ?? detectFlavor(options.url)
  const site = new URL(options.url)
  site.search = ''
  site.hash = ''
  const base = trimSlashes(site.toString())
  const cloudBase = base.replace(/\/wiki$/iu, '')
  const webBase = flavor === 'cloud' ? `${cloudBase}/wiki` : base
  const restApi = `${webBase}/rest/api`
  const v2Api = `${webBase}/api/v2`
  const origin = new URL(webBase).origin
  const siteHost = new URL(webBase).host.toLowerCase()
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
  const cache = options.cache
  let v1ContentRemoved = false
  let v1SpaceRemoved = false
  const spaceById = new Map<string, { key: string; name: string }>()

  let resolvedAuth: { authorization: string; secrets: string[] } | undefined
  const authInfo = () => {
    if (resolvedAuth) return resolvedAuth
    const token = resolveSecret(options.auth.token)
    if (options.auth.kind === 'basic') {
      const encoded = Buffer.from(`${options.auth.email}:${token}`).toString('base64')
      resolvedAuth = { authorization: `Basic ${encoded}`, secrets: [token, encoded] }
    } else {
      resolvedAuth = { authorization: `Bearer ${token}`, secrets: [token] }
    }
    return resolvedAuth
  }

  const redact = (value: string) =>
    (resolvedAuth?.secrets ?? []).reduce(
      (text, secret) => (secret ? text.replaceAll(secret, '[redacted]') : text),
      value,
    )

  const toPerson = (raw: z.infer<typeof userSchema> | undefined): ConfluencePerson | undefined => {
    if (!raw) return undefined
    const id = raw.accountId ?? raw.username ?? raw.userKey ?? raw.displayName
    if (!id) return undefined
    const pic = raw.profilePicture?.path
    const avatarUrl = pic
      ? pic.startsWith('http')
        ? pic
        : `${origin}${pic.startsWith('/') ? '' : '/'}${pic}`
      : undefined
    return {
      id,
      ...(raw.username ? { username: raw.username } : {}),
      displayName: raw.displayName ?? raw.publicName ?? raw.username ?? id,
      ...(raw.email ? { email: raw.email } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    }
  }

  const pageUrlOf = (id: string, links: z.infer<typeof linksSchema>): string => {
    const linkBase =
      links?.base && /^https?:\/\//iu.test(links.base) ? trimSlashes(links.base) : webBase
    if (links?.webui?.startsWith('/')) return `${linkBase}${links.webui}`
    return `${webBase}/pages/viewpage.action?pageId=${encodeURIComponent(id)}`
  }

  const hasAccess = async (pageId: string): Promise<boolean> => {
    if (!cache || !options.viewerId) return false
    return Boolean(await cache.get(`confluence:access:${options.viewerId}:${pageId}`))
  }

  const grantAccess = async (pageId: string): Promise<void> => {
    if (!cache || !options.viewerId) return
    await cache.set(`confluence:access:${options.viewerId}:${pageId}`, true, ACCESS_TTL_SECONDS)
  }

  const saveMeta = async (page: ConfluenceRichPage): Promise<void> => {
    if (!cache) return
    await cache.set(
      `confluence:meta:${siteHost}:${page.id}`,
      {
        id: page.id,
        title: page.title,
        ...(page.spaceKey ? { spaceKey: page.spaceKey } : {}),
        ...(page.spaceName ? { spaceName: page.spaceName } : {}),
        version: page.version,
        status: page.status,
        ...(page.updatedAt ? { updatedAt: page.updatedAt } : {}),
        ...(page.author ? { author: page.author } : {}),
        url: page.url,
        markdown: page.bodyMarkdown.slice(0, 8000),
      },
      META_TTL_SECONDS,
    )
  }

  const invalidateMeta = async (pageId: string): Promise<void> => {
    if (!cache) return
    await cache.delete(`confluence:meta:${siteHost}:${pageId}`)
  }

  const requestJson = async <T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> => {
    const label = `Confluence ${method} ${new URL(url).pathname}`
    const headers: Record<string, string> = {
      Authorization: authInfo().authorization,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    }
    let response: Response
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new ConfluenceApiError(0, `${label} failed: ${redact(reason).slice(0, 400)}`)
    }
    const text = await response.text()
    let parsedBody: unknown
    try {
      parsedBody = text ? JSON.parse(text) : undefined
    } catch {
      parsedBody = undefined
    }
    if (!response.ok) {
      const message =
        typeof parsedBody === 'object' &&
        parsedBody !== null &&
        'message' in parsedBody &&
        typeof parsedBody.message === 'string'
          ? parsedBody.message
          : response.statusText || 'request failed'
      throw new ConfluenceApiError(
        response.status,
        `${label} failed with ${response.status}: ${redact(message).slice(0, 400)}`,
      )
    }
    const parsed = schema.safeParse(parsedBody)
    if (!parsed.success) {
      throw new ConfluenceApiError(
        response.status,
        `${label} returned unexpected data (${parsed.error.issues.map((i) => i.path.join('.')).join(', ')})`,
      )
    }
    return parsed.data
  }

  const toSummary = (
    raw: z.infer<typeof contentSchema>,
    excerpt?: string,
  ): ConfluencePageSummary => {
    const updatedAt = raw.history?.lastUpdated?.when ?? raw.version?.when
    const author = toPerson(
      raw.history?.lastUpdated?.by ?? raw.version?.by ?? raw.history?.createdBy,
    )
    return {
      id: raw.id,
      title: raw.title,
      ...(raw.space?.key ? { spaceKey: raw.space.key } : {}),
      ...(raw.space?.name ? { spaceName: raw.space.name } : {}),
      version: raw.version?.number ?? 1,
      status: raw.status ?? 'current',
      ...(updatedAt ? { updatedAt } : {}),
      ...(author ? { author } : {}),
      ...(excerpt ? { excerpt } : {}),
      url: pageUrlOf(raw.id, raw['_links']),
    }
  }

  const toRichPage = (raw: z.infer<typeof contentSchema>): ConfluenceRichPage => {
    const storage = raw.body?.storage?.value ?? ''
    const markdown = storageToMarkdown(storage)
    const summary = toSummary(raw, extractConfluenceExcerpt(markdown))
    const ancestors: ConfluenceAncestor[] = (raw.ancestors ?? []).map((item) => ({
      id: item.id,
      title: item.title,
      url: pageUrlOf(item.id, item['_links']),
    }))
    const labels = (raw.metadata?.labels?.results ?? []).map((item) => item.name)
    return {
      ...summary,
      bodyStorage: storage,
      bodyMarkdown: markdown,
      ancestors,
      labels,
      headings: extractHeadingList(storage),
      ...(raw.restrictions || raw.space?.key?.startsWith('~')
        ? { isRestricted: isReadRestricted(raw) }
        : {}),
    }
  }

  const resolveTinyCode = async (code: string): Promise<string> => {
    const cacheKey = `confluence:tiny:${siteHost}:${code}`
    if (cache) {
      const cached = await cache.get(cacheKey)
      if (typeof cached === 'string' && /^\d+$/u.test(cached)) return cached
    }
    const endpoint = `${webBase}/x/${encodeURIComponent(code)}`
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { Authorization: authInfo().authorization },
      redirect: 'manual',
    }).catch(() => undefined)
    if (response && [301, 302, 303, 307, 308].includes(response.status)) {
      const loc = response.headers.get('location')
      if (loc) {
        const target = new URL(loc, endpoint)
        if (target.host.toLowerCase() === siteHost) {
          const parsed = parseConfluenceUrl(target.href, siteHost)
          if (parsed?.pageId) {
            if (cache) await cache.set(cacheKey, parsed.pageId, TINY_TTL_SECONDS)
            return parsed.pageId
          }
        }
      }
    }
    const decoded = decodeTinyLinkPageId(code)
    if (decoded) {
      if (cache) await cache.set(cacheKey, decoded, TINY_TTL_SECONDS)
      return decoded
    }
    throw new ConfluenceInputError(`Could not resolve Confluence tiny link /x/${code}`)
  }

  const v2SpaceById = async (
    spaceId: string | undefined,
  ): Promise<{ key: string; name: string } | undefined> => {
    if (!spaceId) return undefined
    const cached = spaceById.get(spaceId)
    if (cached) return cached
    const sp = await requestJson(
      'GET',
      `${v2Api}/spaces/${encodeURIComponent(spaceId)}`,
      v2SpaceSchema,
    ).catch(() => undefined)
    if (!sp) return undefined
    const entry = { key: sp.key, name: sp.name }
    spaceById.set(sp.id, entry)
    return entry
  }

  const v2PageToRich = async (
    raw: z.infer<typeof v2PageSchema>,
    spaceHint?: { key: string; name: string },
  ): Promise<ConfluenceRichPage> => {
    const space = spaceHint ?? (await v2SpaceById(raw.spaceId))
    const storage = raw.body?.storage?.value ?? ''
    const markdown = storageToMarkdown(storage)
    const updatedAt = raw.version?.createdAt ?? raw.createdAt
    const labels = (raw.labels?.results ?? []).map((item) => item.name)
    return {
      id: raw.id,
      title: raw.title,
      ...(space?.key ? { spaceKey: space.key } : {}),
      ...(space?.name ? { spaceName: space.name } : {}),
      version: raw.version?.number ?? 1,
      status: raw.status ?? 'current',
      ...(updatedAt ? { updatedAt } : {}),
      excerpt: extractConfluenceExcerpt(markdown),
      url: pageUrlOf(raw.id, raw['_links']),
      bodyStorage: storage,
      bodyMarkdown: markdown,
      ancestors: [],
      labels,
      headings: extractHeadingList(storage),
      ...(space?.key?.startsWith('~') ? { isRestricted: true } : {}),
    }
  }

  const fetchV2Page = async (
    id: string,
    version?: number,
  ): Promise<z.infer<typeof v2PageSchema>> => {
    const query = new URLSearchParams({ 'body-format': 'storage', 'include-labels': 'true' })
    if (version !== undefined) query.set('version', String(version))
    try {
      return await requestJson(
        'GET',
        `${v2Api}/pages/${encodeURIComponent(id)}?${query.toString()}`,
        v2PageSchema,
      )
    } catch (error) {
      if (error instanceof ConfluenceApiError && error.status === 404) {
        return requestJson(
          'GET',
          `${v2Api}/blogposts/${encodeURIComponent(id)}?${query.toString()}`,
          v2PageSchema,
        )
      }
      throw error
    }
  }

  const searchByCql = async (
    cql: string,
    limit: number,
    offset: number,
    cursor: string | undefined,
    searchExpand: string,
    fallbackExpand: string,
  ) => {
    const params = new URLSearchParams({
      cql,
      limit: String(limit),
      ...(offset > 0 ? { start: String(offset) } : {}),
      ...(cursor ? { next: 'true', cursor } : {}),
      expand: searchExpand,
    })
    return requestJson('GET', `${restApi}/search?${params.toString()}`, searchResultSchema).catch(
      async (error) => {
        if (error instanceof ConfluenceApiError && error.status === 404) {
          const fallbackParams = new URLSearchParams({
            cql,
            limit: String(limit),
            ...(offset > 0 ? { start: String(offset) } : {}),
            ...(cursor ? { next: 'true', cursor } : {}),
            expand: fallbackExpand,
          })
          const list = await requestJson(
            'GET',
            `${restApi}/content/search?${fallbackParams.toString()}`,
            contentListSchema,
          )
          return {
            ...(list.start !== undefined ? { start: list.start } : {}),
            ...(list.totalSize !== undefined ? { totalSize: list.totalSize } : {}),
            ...(list['_links'] ? { _links: list['_links'] } : {}),
            results: list.results.map((content) => ({
              content,
              excerpt: undefined as string | undefined,
            })),
          }
        }
        throw error
      },
    )
  }

  const buildCql = (input: ConfluenceSearchInput): string => {
    const clauses: string[] = []
    if (input.cql?.trim()) {
      clauses.push(`(${input.cql.trim()})`)
    } else {
      clauses.push('type in (page, blogpost)')
      if (input.query?.trim()) {
        const escaped = escapeCql(input.query.trim())
        clauses.push(flavor === 'cloud' ? `siteSearch ~ "${escaped}"` : `text ~ "${escaped}"`)
      }
      if (input.space?.trim()) clauses.push(`space = "${escapeCql(input.space.trim())}"`)
      if (input.label?.trim()) clauses.push(`label = "${escapeCql(input.label.trim())}"`)
      if (input.ancestorId?.trim())
        clauses.push(`ancestor = "${escapeCql(input.ancestorId.trim())}"`)
      if (input.contributor?.trim()) {
        const who =
          input.contributor.trim().toLowerCase() === 'me'
            ? 'currentUser()'
            : `"${escapeCql(input.contributor.trim())}"`
        clauses.push(`contributor = ${who}`)
      }
      if (input.updatedWithinDays && input.updatedWithinDays > 0) {
        clauses.push(`lastModified >= now("-${Math.floor(input.updatedWithinDays)}d")`)
      }
    }
    return `${clauses.join(' AND ')} order by lastmodified desc`
  }

  const resolveRef = async (
    ref: string | { spaceKey: string; title?: string },
  ): Promise<string> => {
    if (typeof ref !== 'string') {
      if (ref.title) {
        const findViaSearch = async () => {
          const cql = `space = "${escapeCql(ref.spaceKey)}" AND title = "${escapeCql(ref.title!)}" AND type in (page, blogpost)`
          const res = await requestJson(
            'GET',
            `${restApi}/search?cql=${encodeURIComponent(cql)}&limit=1`,
            searchResultSchema,
          )
          const found = res.results[0]?.content
          if (!found) {
            throw new ConfluenceApiError(
              404,
              `No Confluence page titled "${ref.title}" in space ${ref.spaceKey}`,
            )
          }
          return found.id
        }
        if (v1ContentRemoved) return findViaSearch()
        try {
          const params = new URLSearchParams({
            spaceKey: ref.spaceKey,
            title: ref.title,
            limit: '1',
          })
          const res = await requestJson(
            'GET',
            `${restApi}/content?${params.toString()}`,
            contentListSchema,
          )
          const found = res.results[0]
          if (!found) {
            throw new ConfluenceApiError(
              404,
              `No Confluence page titled "${ref.title}" in space ${ref.spaceKey}`,
            )
          }
          return found.id
        } catch (error) {
          if (!isGone(error)) throw error
          v1ContentRemoved = true
          return findViaSearch()
        }
      }
      const findHomepageV2 = async () => {
        const res = await requestJson(
          'GET',
          `${v2Api}/spaces?keys=${encodeURIComponent(ref.spaceKey)}&limit=1`,
          v2SpaceListSchema,
        )
        const sp = res.results[0]
        if (!sp?.homepageId) {
          throw new ConfluenceApiError(404, `Space ${ref.spaceKey} has no homepage`)
        }
        return sp.homepageId
      }
      if (v1SpaceRemoved) return findHomepageV2()
      try {
        const space = await requestJson(
          'GET',
          `${restApi}/space/${encodeURIComponent(ref.spaceKey)}?expand=homepage`,
          spaceSchema,
        )
        if (!space.homepage?.id) {
          throw new ConfluenceApiError(404, `Space ${ref.spaceKey} has no homepage`)
        }
        return space.homepage.id
      } catch (error) {
        if (!isGone(error)) throw error
        v1SpaceRemoved = true
        return findHomepageV2()
      }
    }

    const trimmed = ref.trim()
    if (/^\d+$/u.test(trimmed)) return trimmed
    const parsed = parseConfluenceUrl(trimmed, siteHost)
    if (!parsed) {
      throw new ConfluenceInputError(`Not a valid Confluence page ID or URL: ${trimmed}`)
    }
    if (parsed.pageId) return parsed.pageId
    if (parsed.kind === 'tiny' && parsed.tinyCode) return resolveTinyCode(parsed.tinyCode)
    if (parsed.kind === 'display' && parsed.spaceKey && parsed.titleHint) {
      return resolveRef({ spaceKey: parsed.spaceKey, title: parsed.titleHint })
    }
    if (parsed.kind === 'space' && parsed.spaceKey) {
      return resolveRef({ spaceKey: parsed.spaceKey })
    }
    throw new ConfluenceInputError(`Could not resolve Confluence reference: ${trimmed}`)
  }

  const RICH_SEARCH_EXPAND =
    'content.body.storage,content.space,content.version,content.ancestors,content.metadata.labels,content.history.lastUpdated,content.restrictions.read.restrictions.user,content.restrictions.read.restrictions.group'
  const RICH_CONTENT_EXPAND =
    'body.storage,version,space,ancestors,metadata.labels,history.lastUpdated,restrictions.read.restrictions.user,restrictions.read.restrictions.group'

  const getPage = async (ref: string, opts?: { version?: number }): Promise<ConfluenceRichPage> => {
    const id = await resolveRef(ref)
    const fallbackGet = async (): Promise<ConfluenceRichPage> => {
      if (opts?.version === undefined) {
        const res = await requestJson(
          'GET',
          `${restApi}/search?cql=${encodeURIComponent(`id = ${id}`)}&limit=1&expand=${RICH_SEARCH_EXPAND}`,
          searchResultSchema,
        ).catch(() => undefined)
        const hit = res?.results[0]?.content
        if (hit?.body?.storage?.value !== undefined) {
          return toRichPage(hit)
        }
      }
      return v2PageToRich(await fetchV2Page(id, opts?.version))
    }

    let page: ConfluenceRichPage
    if (v1ContentRemoved) {
      page = await fallbackGet()
    } else {
      const params = new URLSearchParams({ expand: RICH_CONTENT_EXPAND })
      if (opts?.version !== undefined) {
        params.set('status', 'historical')
        params.set('version', String(opts.version))
      }
      try {
        const raw = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(id)}?${params.toString()}`,
          contentSchema,
        )
        page = toRichPage(raw)
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        page = await fallbackGet()
      }
    }
    await grantAccess(page.id)
    if (opts?.version === undefined) await saveMeta(page)
    return page
  }

  const putContent = async (
    page: ConfluenceRichPage,
    title: string,
    storageBody: string,
    expectedVersion: number,
    message?: string,
  ): Promise<ConfluenceRichPage> => {
    if (expectedVersion !== page.version) {
      throw new VersionConflictError(page.id, expectedVersion, page.version)
    }
    const putV2 = async () => {
      const updated = await requestJson(
        'PUT',
        `${v2Api}/pages/${encodeURIComponent(page.id)}`,
        v2PageSchema,
        {
          id: page.id,
          status: 'current',
          title,
          body: { representation: 'storage', value: storageBody },
          version: { number: page.version + 1, ...(message ? { message } : {}) },
        },
      )
      const hint = page.spaceKey
        ? { key: page.spaceKey, name: page.spaceName ?? page.spaceKey }
        : undefined
      const rich = await v2PageToRich(updated, hint)
      await invalidateMeta(rich.id)
      await saveMeta(rich)
      await grantAccess(rich.id)
      return rich
    }
    try {
      if (v1ContentRemoved) return await putV2()
      const payload = {
        id: page.id,
        type: 'page',
        status: 'current',
        title,
        body: { storage: { value: storageBody, representation: 'storage' } },
        version: { number: page.version + 1, ...(message ? { message } : {}) },
      }
      const updated = await requestJson(
        'PUT',
        `${restApi}/content/${encodeURIComponent(page.id)}?expand=body.storage,version,space,ancestors,metadata.labels,history.lastUpdated`,
        contentSchema,
        payload,
      )
      const rich = toRichPage(updated)
      await invalidateMeta(rich.id)
      await saveMeta(rich)
      await grantAccess(rich.id)
      return rich
    } catch (error) {
      if (isGone(error)) {
        v1ContentRemoved = true
        return putV2().catch(async (v2Err) => {
          if (v2Err instanceof ConfluenceApiError && v2Err.status === 409) {
            const latest = await getPage(page.id)
            if (latest.version !== page.version) {
              throw new VersionConflictError(page.id, page.version, latest.version)
            }
          }
          throw v2Err
        })
      }
      if (error instanceof ConfluenceApiError && error.status === 409) {
        const latest = await getPage(page.id)
        if (latest.version !== page.version) {
          throw new VersionConflictError(page.id, page.version, latest.version)
        }
      }
      throw error
    }
  }

  const setLabels = async (pageId: string, labels: readonly string[]): Promise<string[]> => {
    const clean = [...new Set(labels.map((l) => l.trim()).filter(Boolean))]
    if (!clean.length) return []
    const payload = clean.map((name) => ({ prefix: 'global', name }))
    const res = await requestJson(
      'POST',
      `${restApi}/content/${encodeURIComponent(pageId)}/label`,
      labelsResponseSchema,
      payload,
    )
    return res.results.map((item) => item.name)
  }

  return {
    flavor,
    siteUrl: base,
    webBase,

    async currentUser() {
      const raw = await requestJson('GET', `${restApi}/user/current`, userSchema)
      return toPerson(raw) ?? { id: 'unknown', displayName: 'Confluence user' }
    },

    async listSpaces(opts = {}) {
      const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100)
      const listV2 = async () => {
        const res = await requestJson(
          'GET',
          `${v2Api}/spaces?limit=${limit}&type=global`,
          v2SpaceListSchema,
        )
        return res.results.map((item) => {
          spaceById.set(item.id, { key: item.key, name: item.name })
          return {
            id: item.id,
            key: item.key,
            name: item.name,
            type: item.type ?? 'global',
            url: item['_links']?.webui
              ? `${webBase}${item['_links'].webui}`
              : `${webBase}/spaces/${encodeURIComponent(item.key)}/overview`,
          }
        })
      }
      if (v1SpaceRemoved) return listV2()
      try {
        const res = await requestJson(
          'GET',
          `${restApi}/space?limit=${limit}&type=global`,
          spaceListSchema,
        )
        return res.results.map((item) => ({
          id: item.id ?? item.key,
          key: item.key,
          name: item.name,
          type: item.type ?? 'global',
          url: item['_links']?.webui
            ? `${webBase}${item['_links'].webui}`
            : `${webBase}/spaces/${encodeURIComponent(item.key)}/overview`,
        }))
      } catch (error) {
        if (!isGone(error)) throw error
        v1SpaceRemoved = true
        return listV2()
      }
    },

    resolveRef,

    async checkUserReadAccess(pageId, accountId) {
      const targetId = accountId?.trim()
      if (!targetId) return { allowed: false, isRestricted: true }
      const permUrl = `${restApi}/content/${encodeURIComponent(pageId)}/permission/check`
      const permRes = await fetchImpl(permUrl, {
        method: 'POST',
        headers: {
          Authorization: authInfo().authorization,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          subject: { type: 'user', identifier: targetId },
          operation: 'read',
        }),
        redirect: 'error',
      }).catch(() => undefined)
      if (permRes?.ok) {
        const parsed = permissionCheckSchema.safeParse(await permRes.json().catch(() => undefined))
        if (parsed.success) {
          return { allowed: parsed.data.hasPermission, isRestricted: !parsed.data.hasPermission }
        }
      }
      if (permRes && ![401, 403, 404, 405, 410].includes(permRes.status)) {
        return { allowed: false, isRestricted: true }
      }

      const matchesUser = (users: readonly z.infer<typeof userSchema>[]) =>
        users.some(
          (u) => u.accountId === targetId || u.username === targetId || u.userKey === targetId,
        )
      const loadViaSearch = () =>
        requestJson(
          'GET',
          `${restApi}/search?cql=${encodeURIComponent(`id = ${pageId}`)}&limit=1&expand=content.space,content.ancestors,content.restrictions.read.restrictions.user,content.restrictions.read.restrictions.group`,
          searchResultSchema,
        )
          .then((res) => res.results[0]?.content)
          .catch(() => undefined)

      let content: z.infer<typeof contentSchema> | undefined
      if (v1ContentRemoved) {
        content = await loadViaSearch()
      } else {
        content = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(pageId)}?expand=space,ancestors,restrictions.read.restrictions.user,restrictions.read.restrictions.group`,
          contentSchema,
        ).catch(async (error: unknown) => {
          if (isGone(error)) {
            v1ContentRemoved = true
            return loadViaSearch()
          }
          return undefined
        })
      }
      if (!content) return { allowed: false, isRestricted: true }
      if (content.space?.key?.startsWith('~')) return { allowed: false, isRestricted: true }

      const pageUsers = content.restrictions?.read?.restrictions?.user?.results ?? []
      const pageGroups = content.restrictions?.read?.restrictions?.group?.results ?? []
      if (pageUsers.length > 0 || pageGroups.length > 0) {
        const allowed = pageGroups.length === 0 && matchesUser(pageUsers)
        return { allowed, isRestricted: true }
      }

      const ancestors = (content.ancestors ?? []).slice(-4)
      for (const anc of ancestors) {
        // oxlint-disable-next-line no-await-in-loop -- stop at first restricting ancestor
        const r = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(anc.id)}/restriction/byOperation/read`,
          readRestrictionSchema,
        ).catch(() => undefined)
        if (!r) return { allowed: false, isRestricted: true }
        const ancUsers = r.restrictions?.user?.results ?? []
        const ancGroups = r.restrictions?.group?.results ?? []
        if (ancUsers.length > 0 || ancGroups.length > 0) {
          if (ancGroups.length > 0 || !matchesUser(ancUsers)) {
            return { allowed: false, isRestricted: true }
          }
        }
      }
      return { allowed: true, isRestricted: false }
    },

    async searchPagesPage(input): Promise<ConfluenceSearchPage> {
      const limit = Math.min(Math.max(input.limit ?? 20, 1), 50)
      const offset = input.start && input.start > 0 ? Math.floor(input.start) : 0
      const parsed = await searchByCql(
        buildCql(input),
        limit,
        offset,
        input.cursor,
        'content.space,content.version,content.history.lastUpdated',
        'space,version,history.lastUpdated',
      )

      const out: ConfluencePageSummary[] = []
      for (const item of parsed.results) {
        if (!item.content) continue
        out.push(toSummary(item.content, stripHtmlExcerpt(item.excerpt)))
      }
      const advanced = offset + parsed.results.length
      const nextCursor = extractNextCursor(parsed['_links']?.next)
      const hasNext = nextCursor
        ? true
        : input.cursor
          ? false
          : Boolean(parsed['_links']?.next) ||
            (parsed.totalSize !== undefined
              ? advanced < parsed.totalSize && parsed.results.length > 0
              : parsed.results.length >= limit)
      return {
        pages: out,
        ...(parsed.totalSize !== undefined ? { totalSize: parsed.totalSize } : {}),
        ...(hasNext ? { nextStart: advanced } : {}),
        ...(hasNext && nextCursor ? { nextCursor } : {}),
        isLast: !hasNext,
      }
    },

    async searchRichPagesPage(input): Promise<ConfluenceRichSearchPage> {
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 50)
      const offset = input.start && input.start > 0 ? Math.floor(input.start) : 0
      const parsed = await searchByCql(
        buildCql(input),
        limit,
        offset,
        input.cursor,
        RICH_SEARCH_EXPAND,
        RICH_CONTENT_EXPAND,
      )

      const out: ConfluenceRichPage[] = []
      for (const item of parsed.results) {
        if (!item.content) continue
        if (item.content.body?.storage?.value !== undefined) {
          out.push(toRichPage(item.content))
          continue
        }
        // oxlint-disable-next-line no-await-in-loop -- fallback only when search omits body.storage
        const page = await getPage(item.content.id).catch(() => undefined)
        if (page) out.push(page)
      }
      const advanced = offset + parsed.results.length
      const nextCursor = extractNextCursor(parsed['_links']?.next)
      const hasNext = nextCursor
        ? true
        : input.cursor
          ? false
          : Boolean(parsed['_links']?.next) ||
            (parsed.totalSize !== undefined
              ? advanced < parsed.totalSize && parsed.results.length > 0
              : parsed.results.length >= limit)
      return {
        pages: out,
        ...(parsed.totalSize !== undefined ? { totalSize: parsed.totalSize } : {}),
        ...(hasNext ? { nextStart: advanced } : {}),
        ...(hasNext && nextCursor ? { nextCursor } : {}),
        isLast: !hasNext,
      }
    },

    async searchPages(input) {
      return (await this.searchPagesPage(input)).pages
    },

    async getPageSummary(ref, opts = {}) {
      const id = await resolveRef(ref)
      if (!opts.refresh && cache && (await hasAccess(id))) {
        const raw = await cache.get(`confluence:meta:${siteHost}:${id}`)
        const parsed = cachedMetaSchema.safeParse(raw)
        if (parsed.success) {
          const { markdown, ...meta } = parsed.data
          return {
            id: meta.id,
            title: meta.title,
            ...(meta.spaceKey ? { spaceKey: meta.spaceKey } : {}),
            ...(meta.spaceName ? { spaceName: meta.spaceName } : {}),
            version: meta.version,
            status: meta.status,
            ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
            ...(meta.author ? { author: meta.author } : {}),
            excerpt: extractConfluenceExcerpt(markdown, {
              ...(opts.anchor ? { anchor: opts.anchor } : {}),
              maxChars: 240,
            }),
            url: meta.url,
          }
        }
      }
      const page = await getPage(id)
      return {
        id: page.id,
        title: page.title,
        ...(page.spaceKey ? { spaceKey: page.spaceKey } : {}),
        ...(page.spaceName ? { spaceName: page.spaceName } : {}),
        version: page.version,
        status: page.status,
        ...(page.updatedAt ? { updatedAt: page.updatedAt } : {}),
        ...(page.author ? { author: page.author } : {}),
        excerpt: extractConfluenceExcerpt(page.bodyMarkdown, {
          ...(opts.anchor ? { anchor: opts.anchor } : {}),
          maxChars: 240,
        }),
        url: page.url,
      }
    },

    getPage,

    async listChildren(pageId, limit = 30) {
      const clamped = Math.min(Math.max(limit, 1), 100)
      const listViaSearch = async () => {
        const res = await requestJson(
          'GET',
          `${restApi}/search?cql=${encodeURIComponent(`parent = ${pageId} AND type = page`)}&limit=${Math.min(clamped, 50)}&expand=content.space,content.version,content.history.lastUpdated`,
          searchResultSchema,
        )
        return res.results.flatMap((item) => (item.content ? [toSummary(item.content)] : []))
      }
      if (v1ContentRemoved) return listViaSearch()
      try {
        const res = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(pageId)}/child/page?limit=${clamped}&expand=version,space,history.lastUpdated`,
          contentListSchema,
        )
        return res.results.map((item) => toSummary(item))
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        return listViaSearch()
      }
    },

    async listComments(pageId, limit = 40) {
      const clamped = Math.min(Math.max(limit, 1), 100)
      const listV2 = async (): Promise<ConfluenceComment[]> => {
        const [footer, inline] = await Promise.all([
          requestJson(
            'GET',
            `${v2Api}/pages/${encodeURIComponent(pageId)}/footer-comments?body-format=storage&limit=${clamped}`,
            v2CommentListSchema,
          ).catch(() => ({ results: [] })),
          requestJson(
            'GET',
            `${v2Api}/pages/${encodeURIComponent(pageId)}/inline-comments?body-format=storage&limit=${clamped}`,
            v2CommentListSchema,
          ).catch(() => ({ results: [] })),
        ])
        return [
          ...footer.results.map((item) => toV2Comment(item, 'footer')),
          ...inline.results.map((item) => toV2Comment(item, 'inline')),
        ]
      }
      if (v1ContentRemoved) return listV2()
      try {
        const res = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(pageId)}/child/comment?limit=${clamped}&expand=body.storage,version,history.createdBy,extensions.inlineProperties`,
          contentListSchema,
        )
        return res.results.map((item): ConfluenceComment => {
          const storage = item.body?.storage?.value ?? ''
          const author = toPerson(item.version?.by ?? item.history?.createdBy)
          const location = item.extensions?.location === 'inline' ? 'inline' : 'footer'
          const selection = item.extensions?.inlineProperties?.originalSelection
          const parentId = item.ancestors?.at(-1)?.id
          return {
            id: item.id,
            bodyStorage: storage,
            bodyMarkdown: storageToMarkdown(storage),
            createdAt: item.version?.when ?? item.history?.lastUpdated?.when ?? '',
            ...(author ? { author } : {}),
            location,
            ...(selection ? { selection } : {}),
            ...(parentId ? { parentId } : {}),
          }
        })
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        return listV2()
      }
    },

    async listAttachments(pageId, limit = 30) {
      const clamped = Math.min(Math.max(limit, 1), 100)
      const listV2 = async (): Promise<ConfluenceAttachment[]> => {
        const res = await requestJson(
          'GET',
          `${v2Api}/pages/${encodeURIComponent(pageId)}/attachments?limit=${clamped}`,
          v2AttachmentListSchema,
        )
        return res.results.map((item) => {
          const downloadPath = item.downloadLink ?? item['_links']?.download
          const createdAt = item.createdAt ?? item.version?.createdAt
          return {
            id: item.id,
            filename: item.title,
            mimeType: item.mediaType ?? 'application/octet-stream',
            size: item.fileSize ?? 0,
            ...(downloadPath ? { downloadPath } : {}),
            ...(createdAt ? { createdAt } : {}),
          }
        })
      }
      if (v1ContentRemoved) return listV2()
      try {
        const res = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(pageId)}/child/attachment?limit=${clamped}&expand=version,history.createdBy`,
          contentListSchema,
        )
        return res.results.map((item): ConfluenceAttachment => {
          const author = toPerson(item.version?.by ?? item.history?.createdBy)
          const mimeType =
            item.metadata?.mediaType ?? item.extensions?.mediaType ?? 'application/octet-stream'
          return {
            id: item.id,
            filename: item.title,
            mimeType,
            size: item.extensions?.fileSize ?? 0,
            ...(item['_links']?.download ? { downloadPath: item['_links'].download } : {}),
            ...(item.version?.when ? { createdAt: item.version.when } : {}),
            ...(author ? { author } : {}),
          }
        })
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        return listV2()
      }
    },

    async downloadAttachment(pageId, attachmentId, maxBytes = DEFAULT_MAX_BYTES) {
      const fetchMetaV2 = async () => {
        const item = await requestJson(
          'GET',
          `${v2Api}/attachments/${encodeURIComponent(attachmentId)}`,
          v2AttachmentSchema,
        )
        return {
          title: item.title,
          fileSize: item.fileSize ?? 0,
          downloadPath: item.downloadLink ?? item['_links']?.download,
          mimeType: item.mediaType,
        }
      }
      let metaInfo: { title: string; fileSize: number; downloadPath?: string; mimeType?: string }
      if (v1ContentRemoved) {
        metaInfo = await fetchMetaV2()
      } else {
        try {
          const meta = await requestJson(
            'GET',
            `${restApi}/content/${encodeURIComponent(attachmentId)}?expand=version`,
            contentSchema,
          )
          metaInfo = {
            title: meta.title,
            fileSize: meta.extensions?.fileSize ?? 0,
            ...(meta['_links']?.download ? { downloadPath: meta['_links'].download } : {}),
            ...((meta.metadata?.mediaType ?? meta.extensions?.mediaType)
              ? { mimeType: meta.metadata?.mediaType ?? meta.extensions?.mediaType }
              : {}),
          }
        } catch (error) {
          if (!isGone(error)) throw error
          v1ContentRemoved = true
          metaInfo = await fetchMetaV2()
        }
      }
      if (metaInfo.fileSize > maxBytes) {
        throw new ConfluenceApiError(
          413,
          `Attachment ${metaInfo.title} (${metaInfo.fileSize} bytes) exceeds ${maxBytes} bytes limit`,
        )
      }
      const downloadPath =
        metaInfo.downloadPath ??
        `/download/attachments/${encodeURIComponent(pageId)}/${encodeURIComponent(metaInfo.title)}`
      const endpoint = downloadPath.startsWith('http')
        ? downloadPath
        : `${webBase}${downloadPath.startsWith('/') ? '' : '/'}${downloadPath}`
      const first = await fetchImpl(endpoint, {
        method: 'GET',
        headers: { Authorization: authInfo().authorization },
        redirect: 'manual',
      })
      let finalResponse = first
      if ([301, 302, 303, 307, 308].includes(first.status)) {
        const location = first.headers.get('location')
        if (!location) {
          throw new ConfluenceApiError(first.status, 'Confluence attachment redirect had no URL')
        }
        const target = new URL(location, endpoint)
        const sameHost = target.host.toLowerCase() === siteHost
        finalResponse = await fetchImpl(target.href, {
          method: 'GET',
          ...(sameHost ? { headers: { Authorization: authInfo().authorization } } : {}),
          redirect: 'error',
        })
      }
      if (!finalResponse.ok) {
        throw new ConfluenceApiError(
          finalResponse.status,
          `Confluence attachment download failed with ${finalResponse.status}`,
        )
      }
      const bytes = new Uint8Array(await finalResponse.arrayBuffer())
      if (bytes.byteLength > maxBytes) {
        throw new ConfluenceApiError(
          413,
          `Attachment ${metaInfo.title} (${bytes.byteLength} bytes) exceeds ${maxBytes} bytes limit`,
        )
      }
      return {
        filename: metaInfo.title,
        mimeType:
          metaInfo.mimeType ??
          finalResponse.headers.get('content-type') ??
          'application/octet-stream',
        size: bytes.byteLength,
        bytes,
      }
    },

    async listVersions(pageId, limit = 20) {
      const clamped = Math.min(Math.max(limit, 1), 50)
      const listV2 = async () => {
        const res = await requestJson(
          'GET',
          `${v2Api}/pages/${encodeURIComponent(pageId)}/versions?limit=${clamped}`,
          v2VersionListSchema,
        )
        return res.results.map((item) => ({
          number: item.number,
          ...(item.createdAt ? { when: item.createdAt } : {}),
          ...(item.message ? { message: item.message } : {}),
        }))
      }
      if (v1ContentRemoved) return listV2()
      try {
        const res = await requestJson(
          'GET',
          `${restApi}/content/${encodeURIComponent(pageId)}/version?limit=${clamped}&expand=by`,
          versionListSchema,
        )
        return res.results.map((item) => {
          const by = toPerson(item.by)
          return {
            number: item.number,
            ...(item.when ? { when: item.when } : {}),
            ...(item.message ? { message: item.message } : {}),
            ...(by ? { by } : {}),
          }
        })
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        return listV2()
      }
    },

    async createPage(input) {
      const storage = toStorage(input.content, input.format)
      const createV2 = async () => {
        const spaces = await requestJson(
          'GET',
          `${v2Api}/spaces?keys=${encodeURIComponent(input.spaceKey.trim())}&limit=1`,
          v2SpaceListSchema,
        )
        const sp = spaces.results[0]
        if (!sp) {
          throw new ConfluenceApiError(404, `Space ${input.spaceKey} was not found`)
        }
        const created = await requestJson('POST', `${v2Api}/pages`, v2PageSchema, {
          spaceId: sp.id,
          status: 'current',
          title: input.title.trim(),
          ...(input.parentId ? { parentId: input.parentId.trim() } : {}),
          body: { representation: 'storage', value: storage },
        })
        const rich = await v2PageToRich(created, { key: sp.key, name: sp.name })
        if (input.labels?.length) {
          rich.labels = await setLabels(rich.id, input.labels).catch(() => [])
        }
        await grantAccess(rich.id)
        await saveMeta(rich)
        return rich
      }
      if (v1ContentRemoved) return createV2()
      try {
        const payload = {
          type: 'page',
          title: input.title.trim(),
          space: { key: input.spaceKey.trim() },
          ...(input.parentId ? { ancestors: [{ id: input.parentId.trim() }] } : {}),
          body: { storage: { value: storage, representation: 'storage' } },
        }
        const created = await requestJson(
          'POST',
          `${restApi}/content?expand=body.storage,version,space,ancestors,metadata.labels,history.lastUpdated`,
          contentSchema,
          payload,
        )
        const rich = toRichPage(created)
        if (input.labels?.length) {
          rich.labels = await setLabels(rich.id, input.labels)
        }
        await grantAccess(rich.id)
        await saveMeta(rich)
        return rich
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        return createV2()
      }
    },

    async updatePage(input) {
      const page = await getPage(input.pageId)
      const storage = toStorage(input.content, input.format)
      return putContent(
        page,
        input.title?.trim() || page.title,
        storage,
        input.expectedVersion,
        input.message,
      )
    },

    async replaceHeadingSection(input) {
      const page = await getPage(input.pageId)
      if (input.expectedVersion !== undefined && input.expectedVersion !== page.version) {
        throw new VersionConflictError(page.id, input.expectedVersion, page.version)
      }
      const storage = toStorage(input.content, input.format)
      const updated = replaceHeadingSectionInStorage(page.bodyStorage, input.heading, storage)
      if (!updated.changed) {
        return { page, changed: false, matchedHeading: updated.matchedHeading }
      }
      const saved = await putContent(page, page.title, updated.body, page.version, input.message)
      return { page: saved, changed: true, matchedHeading: updated.matchedHeading }
    },

    async replaceMarkerSection(input) {
      const page = await getPage(input.pageId)
      if (input.expectedVersion !== undefined && input.expectedVersion !== page.version) {
        throw new VersionConflictError(page.id, input.expectedVersion, page.version)
      }
      const storage = toStorage(input.content, input.format)
      const updated = replaceSectionInStorage(page.bodyStorage, input.markerId, storage)
      if (!updated.changed) return { page, changed: false }
      const saved = await putContent(page, page.title, updated.body, page.version, input.message)
      return { page: saved, changed: true }
    },

    async appendPage(input) {
      const page = await getPage(input.pageId)
      if (input.expectedVersion !== undefined && input.expectedVersion !== page.version) {
        throw new VersionConflictError(page.id, input.expectedVersion, page.version)
      }
      const storage = toStorage(input.content, input.format)
      const nextBody = appendToStorage(page.bodyStorage, storage)
      return putContent(page, page.title, nextBody, page.version, input.message)
    },

    async addComment(input) {
      const storage = toStorage(input.content, input.format)
      const addV2 = async () => {
        const created = await requestJson('POST', `${v2Api}/footer-comments`, v2CommentSchema, {
          pageId: input.pageId,
          ...(input.parentCommentId ? { parentCommentId: input.parentCommentId } : {}),
          body: { representation: 'storage', value: storage },
        })
        return { id: created.id, url: pageUrlOf(created.id, created['_links']) }
      }
      if (v1ContentRemoved) return addV2()
      try {
        const payload = {
          type: 'comment',
          container: { id: input.pageId, type: 'page' },
          ...(input.parentCommentId ? { ancestors: [{ id: input.parentCommentId }] } : {}),
          body: { storage: { value: storage, representation: 'storage' } },
        }
        const created = await requestJson('POST', `${restApi}/content`, contentSchema, payload)
        return { id: created.id, url: pageUrlOf(created.id, created['_links']) }
      } catch (error) {
        if (!isGone(error)) throw error
        v1ContentRemoved = true
        return addV2()
      }
    },

    async uploadAttachment(pageId, file) {
      const form = new FormData()
      const copy = new Uint8Array(file.bytes.byteLength)
      copy.set(file.bytes)
      form.append(
        'file',
        new Blob([copy], { type: file.mimeType ?? 'application/octet-stream' }),
        file.filename,
      )
      const response = await fetchImpl(
        `${restApi}/content/${encodeURIComponent(pageId)}/child/attachment`,
        {
          method: 'POST',
          headers: {
            Authorization: authInfo().authorization,
            Accept: 'application/json',
            'X-Atlassian-Token': 'nocheck',
          },
          body: form,
          redirect: 'error',
        },
      )
      const text = await response.text()
      let parsedBody: unknown
      try {
        parsedBody = text ? JSON.parse(text) : undefined
      } catch {
        parsedBody = undefined
      }
      if (!response.ok) {
        throw new ConfluenceApiError(
          response.status,
          `Confluence attachment upload failed with ${response.status}`,
        )
      }
      const list = contentListSchema.safeParse(parsedBody)
      const item = list.success ? list.data.results[0] : contentSchema.safeParse(parsedBody).data
      if (!item) {
        throw new ConfluenceApiError(
          response.status,
          'Confluence attachment upload returned unexpected data',
        )
      }
      return {
        id: item.id,
        filename: item.title,
        mimeType:
          item.metadata?.mediaType ??
          item.extensions?.mediaType ??
          file.mimeType ??
          'application/octet-stream',
        size: item.extensions?.fileSize ?? file.bytes.byteLength,
        ...(item['_links']?.download ? { downloadPath: item['_links'].download } : {}),
      }
    },

    setLabels,
  }
}
