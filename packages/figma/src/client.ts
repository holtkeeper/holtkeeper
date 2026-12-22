import { z } from 'zod'

import {
  type RasterFormat,
  extensionForMime,
  inspectRasterMetadata,
  optimalFigmaScale,
  optimizeFigmaSvg,
  parseExportSize,
  transformRasterImage,
} from './export.ts'
import {
  buildFileSearchIndex,
  collectSpecInteractions,
  collectSpecComponents,
  diffSmartAnimateNodes,
  diffVariantSpecs,
  extractDesignSpec,
  parseVariantNameProps,
  type DesignSpecComponentPropertyDef,
  type DesignSpecInteraction,
  type DesignSpecNode,
  type DesignSpecReferencedComponent,
  type DesignSpecSmartAnimateDiff,
  type DesignSpecVariantDiff,
  type FigmaRawNode,
  type FileSearchEntry,
} from './spec.ts'
import { figmaNodeUrl } from './url.ts'

export interface FigmaCache {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>
  delete(key: string): Promise<void>
}

export class FigmaApiError extends Error {
  readonly status: number
  readonly retryAfterSeconds?: number
  constructor(status: number, message: string, retryAfterSeconds?: number) {
    super(message)
    this.name = 'FigmaApiError'
    this.status = status
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds
  }
}

export interface FigmaUser {
  id: string
  handle: string
  email?: string
  avatarUrl?: string
}

export interface FigmaProject {
  id: string
  name: string
  teamId: string
}

export interface FigmaProjectFile {
  key: string
  name: string
  thumbnailUrl?: string
  lastModified?: string
  projectId?: string
  projectName?: string
  teamId?: string
  url: string
}

export interface FigmaFileHead {
  fileKey: string
  name: string
  version: string
  lastModified: string
  thumbnailUrl?: string
  editorType?: string
  pages: Array<{ id: string; name: string }>
}

export interface FigmaPublishedComponentRef {
  key: string
  fileKey: string
  nodeId: string
  name: string
  description?: string
}

export interface FigmaReferencedComponentSummary extends DesignSpecReferencedComponent {
  originFileKey?: string
  originNodeId?: string
  originUrl?: string
  variants?: Array<{ nodeId: string; name: string; props: Record<string, string> }>
  variantOptions?: Record<string, string[]>
  libraryAccessRequired?: boolean
}

export interface FigmaAnimationSpec {
  nodeId: string
  nodeName: string
  interaction: DesignSpecInteraction
  destinationName?: string
  smartAnimateDiff?: DesignSpecSmartAnimateDiff
}

export interface FigmaComponentVariantEntry {
  nodeId: string
  name: string
  props: Record<string, string>
  bounds?: { x?: number; y?: number; width: number; height: number }
  isBase?: boolean
  diff?: DesignSpecVariantDiff
}

export interface FigmaComponentInspectResult {
  fileKey: string
  fileName: string
  version: string
  nodeId: string
  name: string
  type: 'COMPONENT' | 'COMPONENT_SET'
  url: string
  description?: string
  remote?: boolean
  sourceFileKey?: string
  sourceNodeId?: string
  libraryAccessRequired?: boolean
  requestMessage?: string
  propertyDefinitions?: Record<string, DesignSpecComponentPropertyDef>
  variants: FigmaComponentVariantEntry[]
  animations: FigmaAnimationSpec[]
  baseSpec?: DesignSpecNode
  thumbnailUrl?: string
  cached: boolean
}

export interface FigmaInspectResult {
  fileKey: string
  fileName: string
  version: string
  lastModified: string
  nodeId: string
  nodeName: string
  url: string
  spec: DesignSpecNode
  referencedComponents?: FigmaReferencedComponentSummary[]
  animations?: FigmaAnimationSpec[]
  thumbnailUrl?: string
  cached: boolean
}

export interface FigmaTokensResult {
  fileKey: string
  fileName: string
  version: string
  styles: Array<{
    key: string
    name: string
    styleType: string
    description?: string
  }>
  variables: Array<{
    id: string
    name: string
    resolvedType: string
    collectionName?: string
    valuesByMode: Record<string, unknown>
  }>
  variablesScopeError?: string
  cached: boolean
}

export interface FigmaComment {
  id: string
  message: string
  author: string
  createdAt: string
  resolvedAt?: string
  nodeId?: string
  parentId?: string
}

export interface FigmaExportResult {
  fileKey: string
  version: string
  format: 'png' | 'svg' | 'pdf' | 'jpg'
  scale: number
  images: Array<{ nodeId: string; url?: string }>
  cached: boolean
}

export interface FigmaSvgExportItem {
  nodeId: string
  svg?: string
  url?: string
  originalBytes?: number
  optimizedBytes?: number
  savedPercent?: number
  hasEmbeddedRaster?: boolean
  rasterSuggestion?: string
}

export interface FigmaPngExportItem {
  nodeId: string
  base64?: string
  mimeType?: string
  url?: string
}

export interface FigmaOriginalImageResult {
  fileKey: string
  version: string
  imageRef: string
  bytes: Uint8Array
  mimeType: string
  extension: string
  url: string
  width?: number
  height?: number
  hasAlpha?: boolean
}

export interface FigmaRasterAssetResult {
  fileKey: string
  version: string
  nodeId?: string
  imageRef?: string
  source: 'rendered' | 'original'
  format: string
  sizeLabel: string
  mimeType: string
  extension: string
  bytes: Uint8Array
  width?: number
  height?: number
  hasAlpha?: boolean
  originalBytes: number
  outputBytes: number
  url?: string
  cached: boolean
}

export interface FigmaClientOptions {
  token: string
  viewerId?: string
  cache?: FigmaCache
  fetch?: typeof fetch
  baseUrl?: string
}

const HEAD_TTL_SECONDS = 10 * 60
const VERSIONED_TTL_SECONDS = 7 * 24 * 60 * 60
const IMAGE_TTL_SECONDS = 25 * 60
const TEAM_TTL_SECONDS = 30 * 60
const ACCESS_TTL_SECONDS = 15 * 60
const MAX_429_RETRIES = 2
const MAX_MANIFEST_KEYS = 250
const MAX_SVG_BYTES = 512 * 1024
const MAX_PNG_BYTES = 1536 * 1024
const MAX_ORIGINAL_BYTES = 25 * 1024 * 1024

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const meSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  handle: z.string().optional(),
  email: z.string().optional(),
  img_url: z.string().optional(),
})

const teamProjectsSchema = z.object({
  name: z.string().optional(),
  projects: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).transform(String),
        name: z.string(),
      }),
    )
    .default([]),
})

const projectFilesSchema = z.object({
  name: z.string().optional(),
  files: z
    .array(
      z.object({
        key: z.string(),
        name: z.string(),
        thumbnail_url: z.string().nullish(),
        last_modified: z.string().optional(),
      }),
    )
    .default([]),
})

const styleMetaSchema = z.object({
  key: z.string().optional(),
  name: z.string(),
  styleType: z.string().optional(),
  style_type: z.string().optional(),
  description: z.string().optional(),
})

const styleMapSchema = z.record(z.string(), styleMetaSchema)

const fileResponseSchema = z.object({
  name: z.string(),
  version: z.union([z.string(), z.number()]).transform(String),
  lastModified: z.string(),
  thumbnailUrl: z.string().nullish(),
  editorType: z.string().optional(),
  document: z.custom<FigmaRawNode>((v) => isPlainObject(v)),
  styles: styleMapSchema.optional(),
})

const componentMetaSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().optional(),
  remote: z.boolean().optional(),
  componentSetId: z.string().optional(),
})

const componentSetMetaSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().optional(),
  remote: z.boolean().optional(),
})

const publishedComponentResponseSchema = z.object({
  meta: z.object({
    key: z.string(),
    file_key: z.string(),
    node_id: z.string(),
    name: z.string(),
    description: z.string().optional(),
  }),
})

const fileNodesResponseSchema = z.object({
  name: z.string(),
  version: z.union([z.string(), z.number()]).transform(String),
  lastModified: z.string(),
  thumbnailUrl: z.string().nullish(),
  nodes: z.record(
    z.string(),
    z
      .object({
        document: z.custom<FigmaRawNode>((v) => isPlainObject(v)).optional(),
        styles: styleMapSchema.optional(),
        components: z.record(z.string(), componentMetaSchema).optional(),
        componentSets: z.record(z.string(), componentSetMetaSchema).optional(),
      })
      .nullable(),
  ),
})

const imagesResponseSchema = z.object({
  err: z.string().nullish(),
  images: z.record(z.string(), z.string().nullable()).default({}),
})

const fileImageFillsResponseSchema = z.object({
  error: z.boolean().optional(),
  status: z.number().optional(),
  meta: z
    .object({
      images: z.record(z.string(), z.string()).default({}),
    })
    .optional(),
})

const commentsResponseSchema = z.object({
  comments: z
    .array(
      z.object({
        id: z.string(),
        message: z.string(),
        created_at: z.string(),
        resolved_at: z.string().nullish(),
        parent_id: z.string().nullish(),
        user: z.object({ handle: z.string().optional() }).optional(),
        client_meta: z
          .object({
            node_id: z.string().optional(),
          })
          .nullish(),
      }),
    )
    .default([]),
})

const variablesResponseSchema = z.object({
  meta: z
    .object({
      variables: z
        .record(
          z.string(),
          z.object({
            id: z.string(),
            name: z.string(),
            resolvedType: z.string(),
            variableCollectionId: z.string().optional(),
            valuesByMode: z.record(z.string(), z.unknown()).default({}),
          }),
        )
        .default({}),
      variableCollections: z
        .record(
          z.string(),
          z.object({
            id: z.string(),
            name: z.string(),
          }),
        )
        .default({}),
    })
    .optional(),
})

const cachedProjectsSchema = z.array(
  z.object({ id: z.string(), name: z.string(), teamId: z.string() }),
)

const cachedProjectFilesSchema = z.array(
  z.object({
    key: z.string(),
    name: z.string(),
    thumbnailUrl: z.string().optional(),
    lastModified: z.string().optional(),
    projectId: z.string().optional(),
    projectName: z.string().optional(),
    teamId: z.string().optional(),
    url: z.string(),
  }),
)

const cachedHeadSchema = z.object({
  fileKey: z.string(),
  name: z.string(),
  version: z.string(),
  lastModified: z.string(),
  thumbnailUrl: z.string().optional(),
  editorType: z.string().optional(),
  pages: z.array(z.object({ id: z.string(), name: z.string() })),
})

const cachedIndexSchema = z.array(
  z.object({
    nodeId: z.string(),
    name: z.string(),
    type: z.string(),
    pageName: z.string(),
    path: z.string(),
    textSnippet: z.string().optional(),
  }),
)

const cachedExportSchema = z.object({
  fileKey: z.string(),
  version: z.string(),
  format: z.enum(['png', 'svg', 'pdf', 'jpg']),
  scale: z.number(),
  images: z.array(z.object({ nodeId: z.string(), url: z.string().optional() })),
  cached: z.boolean(),
})

const cachedTokensSchema = z.object({
  fileKey: z.string(),
  fileName: z.string(),
  version: z.string(),
  styles: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      styleType: z.string(),
      description: z.string().optional(),
    }),
  ),
  variables: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      resolvedType: z.string(),
      collectionName: z.string().optional(),
      valuesByMode: z.record(z.string(), z.unknown()),
    }),
  ),
  variablesScopeError: z.string().optional(),
  cached: z.boolean(),
})

const cachedSvgSchema = z.object({
  nodeId: z.string(),
  svg: z.string().optional(),
  url: z.string().optional(),
  originalBytes: z.number().optional(),
  optimizedBytes: z.number().optional(),
  savedPercent: z.number().optional(),
  hasEmbeddedRaster: z.boolean().optional(),
  rasterSuggestion: z.string().optional(),
})

const cachedImageFillsSchema = z.record(z.string(), z.string())

const cachedRasterAssetSchema = z.object({
  fileKey: z.string(),
  version: z.string(),
  nodeId: z.string().optional(),
  imageRef: z.string().optional(),
  source: z.enum(['rendered', 'original']),
  format: z.string(),
  sizeLabel: z.string(),
  mimeType: z.string(),
  extension: z.string(),
  base64: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
  hasAlpha: z.boolean().optional(),
  originalBytes: z.number(),
  outputBytes: z.number(),
  url: z.string().optional(),
})

const cachedPngSchema = z.object({
  nodeId: z.string(),
  base64: z.string().optional(),
  mimeType: z.string().optional(),
  url: z.string().optional(),
})

const cachedSpecSchema: z.ZodType<DesignSpecNode> = z.custom<DesignSpecNode>(
  (value) => isPlainObject(value) && typeof value.id === 'string' && typeof value.name === 'string',
)

const cachedPublishedRefSchema = z.object({
  key: z.string(),
  fileKey: z.string(),
  nodeId: z.string(),
  name: z.string(),
  description: z.string().optional(),
})

const cachedSpecBundleSchema = z.object({
  spec: cachedSpecSchema,
  referencedComponents: z
    .custom<FigmaReferencedComponentSummary[]>((v) => Array.isArray(v))
    .optional(),
  animations: z.custom<FigmaAnimationSpec[]>((v) => Array.isArray(v)).optional(),
})

const stringListSchema = z.array(z.string())

function extractErrorMessage(status: number, body: unknown): string {
  if (isPlainObject(body)) {
    const msg = body.err ?? body.message ?? body.error
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return `Figma API request failed with HTTP ${status}`
}

function dedupWith<T>(map: Map<string, Promise<T>>, key: string, fn: () => Promise<T>): Promise<T> {
  const existing = map.get(key)
  if (existing) return existing
  const promise = fn().finally(() => {
    map.delete(key)
  })
  map.set(key, promise)
  return promise
}

async function readCached<T>(
  cache: FigmaCache | undefined,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  if (!cache) return undefined
  const raw = await cache.get(key)
  const parsed = schema.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

function indexSpecNodes(root: DesignSpecNode): Map<string, DesignSpecNode> {
  const map = new Map<string, DesignSpecNode>()
  const visit = (node: DesignSpecNode) => {
    map.set(node.id, node)
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return map
}

function variantOptionsFromDefs(
  defs: Record<string, DesignSpecComponentPropertyDef> | undefined,
  variants: ReadonlyArray<{ props: Record<string, string> }> | undefined,
): Record<string, string[]> | undefined {
  const out: Record<string, string[]> = {}
  if (defs) {
    for (const [k, def] of Object.entries(defs)) {
      if (def.type === 'VARIANT' && def.variantOptions?.length) {
        out[k] = [...def.variantOptions]
      }
    }
  }
  if (variants?.length) {
    for (const v of variants) {
      for (const [k, val] of Object.entries(v.props)) {
        const list = out[k] ?? []
        if (!list.includes(val)) list.push(val)
        out[k] = list
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function createFigmaClient(options: FigmaClientOptions) {
  const send = options.fetch ?? globalThis.fetch
  const base = (options.baseUrl ?? 'https://api.figma.com/v1').replace(/\/+$/, '')
  const cache = options.cache

  const projectsInflight = new Map<string, Promise<FigmaProject[]>>()
  const filesInflight = new Map<string, Promise<FigmaProjectFile[]>>()
  const headInflight = new Map<string, Promise<FigmaFileHead>>()
  const indexInflight = new Map<
    string,
    Promise<{ head: FigmaFileHead; entries: FileSearchEntry[]; cached: boolean }>
  >()
  const exportInflight = new Map<string, Promise<FigmaExportResult>>()
  const specInflight = new Map<
    string,
    Promise<{
      spec: DesignSpecNode
      referencedComponents?: FigmaReferencedComponentSummary[]
      animations?: FigmaAnimationSpec[]
    }>
  >()
  const tokensInflight = new Map<string, Promise<FigmaTokensResult>>()

  const request = async (method: 'GET' | 'POST', path: string, payload?: unknown) => {
    let attempt = 0
    while (true) {
      // oxlint-disable-next-line no-await-in-loop -- retry on 429 rate limits
      const res = await send(`${base}${path}`, {
        method,
        headers: {
          'X-Figma-Token': options.token,
          ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      })

      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        const retryHeader = res.headers.get('retry-after')
        const retrySeconds = retryHeader ? Number.parseFloat(retryHeader) : 1
        const waitMs = Number.isFinite(retrySeconds)
          ? Math.min(Math.max(retrySeconds * 1000, 10), 3000)
          : 500
        attempt += 1
        // oxlint-disable-next-line no-await-in-loop -- backoff before retry
        await new Promise((resolve) => {
          setTimeout(resolve, waitMs)
        })
        continue
      }

      const text = await res.text()
      let body: unknown = text
      if (text) {
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }

      if (!res.ok) {
        const retryHeader = res.headers.get('retry-after')
        const retryAfter = retryHeader ? Number.parseInt(retryHeader, 10) : undefined
        throw new FigmaApiError(
          res.status,
          extractErrorMessage(res.status, body),
          Number.isFinite(retryAfter) ? retryAfter : undefined,
        )
      }
      return body
    }
  }

  const recordVersionKey = async (fileKey: string, version: string, key: string) => {
    if (!cache) return
    const manifestKey = `figma:keys:${fileKey}:${version}`
    const current = (await readCached(cache, manifestKey, stringListSchema)) ?? []
    if (current.includes(key)) return
    const next = [...current, key].slice(-MAX_MANIFEST_KEYS)
    await cache.set(manifestKey, next, VERSIONED_TTL_SECONDS)
  }

  const setVersioned = async (
    fileKey: string,
    version: string,
    key: string,
    value: unknown,
    ttlSeconds = VERSIONED_TTL_SECONDS,
  ) => {
    if (!cache) return
    await cache.set(key, value, ttlSeconds)
    await recordVersionKey(fileKey, version, key)
  }

  const trackVersionAndInvalidate = async (fileKey: string, version: string) => {
    if (!cache) return
    const pointerKey = `figma:ver:${fileKey}`
    const prevRaw = await cache.get(pointerKey)
    const prev = typeof prevRaw === 'string' ? prevRaw : undefined
    if (prev && prev !== version) {
      const prevManifestKey = `figma:keys:${fileKey}:${prev}`
      const listed = (await readCached(cache, prevManifestKey, stringListSchema)) ?? []
      const keysToDelete = new Set([
        ...listed,
        `figma:index:${fileKey}:${prev}`,
        `figma:tokens:${fileKey}:${prev}`,
        `figma:styles:${fileKey}:${prev}`,
        `figma:image-fills:${fileKey}:${prev}`,
        prevManifestKey,
      ])
      await Promise.all([...keysToDelete].map((k) => cache.delete(k)))
    }
    if (prev !== version) {
      await cache.set(pointerKey, version, VERSIONED_TTL_SECONDS)
    }
  }

  const hasAccess = async (scope: 'file' | 'team' | 'project', id: string): Promise<boolean> => {
    if (!cache || !options.viewerId) return true
    return Boolean(await cache.get(`figma:access:${scope}:${options.viewerId}:${id}`))
  }

  const grantAccess = async (scope: 'file' | 'team' | 'project', id: string): Promise<void> => {
    if (!cache || !options.viewerId) return
    await cache.set(`figma:access:${scope}:${options.viewerId}:${id}`, true, ACCESS_TTL_SECONDS)
  }

  const me = async (): Promise<FigmaUser> => {
    const raw = await request('GET', '/me')
    const parsed = meSchema.safeParse(raw)
    if (!parsed.success) throw new FigmaApiError(502, 'Figma /me returned unexpected data')
    return {
      id: parsed.data.id,
      handle: parsed.data.handle ?? parsed.data.email ?? parsed.data.id,
      ...(parsed.data.email ? { email: parsed.data.email } : {}),
      ...(parsed.data.img_url ? { avatarUrl: parsed.data.img_url } : {}),
    }
  }

  const listTeamProjects = async (
    teamId: string,
    opts?: { refresh?: boolean },
  ): Promise<FigmaProject[]> => {
    const cacheKey = `figma:team:${teamId}`
    if (!opts?.refresh && (await hasAccess('team', teamId))) {
      const cached = await readCached(cache, cacheKey, cachedProjectsSchema)
      if (cached) return cached
    }
    return dedupWith(projectsInflight, `${cacheKey}:${opts?.refresh ? 'r' : 'c'}`, async () => {
      const raw = await request('GET', `/teams/${encodeURIComponent(teamId)}/projects`)
      const parsed = teamProjectsSchema.safeParse(raw)
      if (!parsed.success) {
        throw new FigmaApiError(502, 'Figma team projects returned unexpected data')
      }
      const projects = parsed.data.projects.map((p) => ({
        id: p.id,
        name: p.name,
        teamId,
      }))
      if (cache) await cache.set(cacheKey, projects, TEAM_TTL_SECONDS)
      await grantAccess('team', teamId)
      return projects
    })
  }

  const listProjectFiles = async (
    projectId: string,
    meta?: { projectName?: string; teamId?: string },
    opts?: { refresh?: boolean },
  ): Promise<FigmaProjectFile[]> => {
    const cacheKey = `figma:project:${projectId}`
    if (!opts?.refresh && (await hasAccess('project', projectId))) {
      const cached = await readCached(cache, cacheKey, cachedProjectFilesSchema)
      if (cached) return cached
    }
    return dedupWith(filesInflight, `${cacheKey}:${opts?.refresh ? 'r' : 'c'}`, async () => {
      const raw = await request('GET', `/projects/${encodeURIComponent(projectId)}/files`)
      const parsed = projectFilesSchema.safeParse(raw)
      if (!parsed.success) {
        throw new FigmaApiError(502, 'Figma project files returned unexpected data')
      }
      const projectName = meta?.projectName ?? parsed.data.name
      const files: FigmaProjectFile[] = parsed.data.files.map((f) => ({
        key: f.key,
        name: f.name,
        ...(f.thumbnail_url ? { thumbnailUrl: f.thumbnail_url } : {}),
        ...(f.last_modified ? { lastModified: f.last_modified } : {}),
        projectId,
        ...(projectName ? { projectName } : {}),
        ...(meta?.teamId ? { teamId: meta.teamId } : {}),
        url: figmaNodeUrl(f.key, undefined, f.name),
      }))
      if (cache) await cache.set(cacheKey, files, TEAM_TTL_SECONDS)
      await grantAccess('project', projectId)
      await Promise.all(files.map((f) => grantAccess('file', f.key)))
      return files
    })
  }

  const getFileHead = async (
    fileKey: string,
    opts?: { refresh?: boolean },
  ): Promise<FigmaFileHead> => {
    const headKey = `figma:head:${fileKey}`
    if (!opts?.refresh && (await hasAccess('file', fileKey))) {
      const cached = await readCached(cache, headKey, cachedHeadSchema)
      if (cached) return cached
    }
    return dedupWith(headInflight, `head:${fileKey}:${opts?.refresh ? 'r' : 'c'}`, async () => {
      const raw = await request('GET', `/files/${encodeURIComponent(fileKey)}?depth=1`)
      const parsed = fileResponseSchema.safeParse(raw)
      if (!parsed.success) throw new FigmaApiError(502, 'Figma file head returned unexpected data')
      const pages = (parsed.data.document.children ?? []).map((p) => ({
        id: p.id,
        name: p.name,
      }))
      const head: FigmaFileHead = {
        fileKey,
        name: parsed.data.name,
        version: parsed.data.version,
        lastModified: parsed.data.lastModified,
        ...(parsed.data.thumbnailUrl ? { thumbnailUrl: parsed.data.thumbnailUrl } : {}),
        ...(parsed.data.editorType ? { editorType: parsed.data.editorType } : {}),
        pages,
      }
      await trackVersionAndInvalidate(fileKey, head.version)
      if (cache) {
        await cache.set(headKey, head, HEAD_TTL_SECONDS)
        if (parsed.data.styles) {
          await setVersioned(
            fileKey,
            head.version,
            `figma:styles:${fileKey}:${head.version}`,
            parsed.data.styles,
          )
        }
      }
      await grantAccess('file', fileKey)
      return head
    })
  }

  const getCachedFileIndex = async (
    fileKey: string,
  ): Promise<{ head: FigmaFileHead; entries: FileSearchEntry[] } | undefined> => {
    if (!cache) return undefined
    if (!(await hasAccess('file', fileKey))) return undefined
    const head = await readCached(cache, `figma:head:${fileKey}`, cachedHeadSchema)
    if (!head) return undefined
    const entries = await readCached(
      cache,
      `figma:index:${fileKey}:${head.version}`,
      cachedIndexSchema,
    )
    if (!entries) return undefined
    return { head, entries }
  }

  const getFileIndex = async (
    fileKey: string,
    opts?: { refresh?: boolean },
  ): Promise<{ head: FigmaFileHead; entries: FileSearchEntry[]; cached: boolean }> => {
    const head = await getFileHead(fileKey, opts)
    const indexKey = `figma:index:${fileKey}:${head.version}`
    if (!opts?.refresh) {
      const cached = await readCached(cache, indexKey, cachedIndexSchema)
      if (cached) return { head, entries: cached, cached: true }
    }
    return dedupWith(indexInflight, indexKey, async () => {
      const raw = await request('GET', `/files/${encodeURIComponent(fileKey)}?depth=3`)
      const parsed = fileResponseSchema.safeParse(raw)
      if (!parsed.success) throw new FigmaApiError(502, 'Figma file index returned unexpected data')
      const entries = buildFileSearchIndex(parsed.data.document)
      await setVersioned(fileKey, head.version, indexKey, entries)
      return { head, entries, cached: false }
    })
  }

  const exportImages = async (
    fileKey: string,
    nodeIds: readonly string[],
    opts?: { format?: 'png' | 'svg' | 'pdf' | 'jpg'; scale?: number; refresh?: boolean },
  ): Promise<FigmaExportResult> => {
    const format = opts?.format ?? 'png'
    const scale = Math.max(0.5, Math.min(opts?.scale ?? 1, 4))
    const ids = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))]
    if (ids.length === 0) {
      return { fileKey, version: '', format, scale, images: [], cached: true }
    }
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const cacheKey = `figma:img:${fileKey}:${head.version}:${ids.toSorted().join(',')}:${format}:${scale}`
    if (!opts?.refresh) {
      const cached = await readCached(cache, cacheKey, cachedExportSchema)
      if (cached) return { ...cached, cached: true }
    }
    return dedupWith(exportInflight, cacheKey, async () => {
      const params = new URLSearchParams({
        ids: ids.join(','),
        format,
        scale: String(scale),
      })
      const raw = await request(
        'GET',
        `/images/${encodeURIComponent(fileKey)}?${params.toString()}`,
      )
      const parsed = imagesResponseSchema.safeParse(raw)
      if (!parsed.success) throw new FigmaApiError(502, 'Figma images returned unexpected data')
      if (parsed.data.err) throw new FigmaApiError(400, parsed.data.err)
      const result: FigmaExportResult = {
        fileKey,
        version: head.version,
        format,
        scale,
        images: ids.map((nodeId) => ({
          nodeId,
          ...(parsed.data.images[nodeId] ? { url: parsed.data.images[nodeId] } : {}),
        })),
        cached: false,
      }
      await setVersioned(fileKey, head.version, cacheKey, result, IMAGE_TTL_SECONDS)
      return result
    })
  }

  const exportSvgText = async (
    fileKey: string,
    nodeIds: readonly string[],
    opts?: { refresh?: boolean },
  ): Promise<FigmaSvgExportItem[]> => {
    const ids = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))]
    if (ids.length === 0) return []
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const missing: string[] = []
    const results = new Map<string, FigmaSvgExportItem>()
    for (const nodeId of ids) {
      const key = `figma:svg:${fileKey}:${head.version}:${nodeId}`
      if (!opts?.refresh) {
        // oxlint-disable-next-line no-await-in-loop -- cache lookup per requested node
        const cached = await readCached(cache, key, cachedSvgSchema)
        if (cached) {
          results.set(nodeId, cached)
          continue
        }
      }
      missing.push(nodeId)
    }
    if (missing.length > 0) {
      const exported = await exportImages(fileKey, missing, {
        format: 'svg',
        scale: 1,
        refresh: opts?.refresh,
      })
      await Promise.all(
        exported.images.map(async (item) => {
          let svg: string | undefined
          let optMeta:
            | {
                originalBytes: number
                optimizedBytes: number
                savedPercent: number
                hasEmbeddedRaster: boolean
                rasterSuggestion?: string
              }
            | undefined
          if (item.url) {
            const res = await send(item.url).catch(() => undefined)
            if (res?.ok) {
              const text = await res.text()
              if (text.length > 0 && text.length <= MAX_SVG_BYTES) {
                const optimized = optimizeFigmaSvg(text)
                svg = optimized.svg
                optMeta = {
                  originalBytes: optimized.originalBytes,
                  optimizedBytes: optimized.optimizedBytes,
                  savedPercent: optimized.savedPercent,
                  hasEmbeddedRaster: optimized.hasEmbeddedRaster,
                  ...(optimized.rasterSuggestion
                    ? { rasterSuggestion: optimized.rasterSuggestion }
                    : {}),
                }
              }
            }
          }
          const entry: FigmaSvgExportItem = {
            nodeId: item.nodeId,
            ...(svg !== undefined ? { svg } : {}),
            ...(item.url ? { url: item.url } : {}),
            ...optMeta,
          }
          results.set(item.nodeId, entry)
          await setVersioned(
            fileKey,
            head.version,
            `figma:svg:${fileKey}:${head.version}:${item.nodeId}`,
            entry,
          )
        }),
      )
    }
    return ids.map((nodeId) => results.get(nodeId) ?? { nodeId })
  }

  const exportPngBase64 = async (
    fileKey: string,
    nodeIds: readonly string[],
    opts?: { scale?: number; maxDimension?: number; refresh?: boolean },
  ): Promise<FigmaPngExportItem[]> => {
    const scale = Math.max(0.5, Math.min(opts?.scale ?? 1, 3))
    const maxDimSuffix = opts?.maxDimension ? `:m${opts.maxDimension}` : ''
    const ids = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))]
    if (ids.length === 0) return []
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const missing: string[] = []
    const results = new Map<string, FigmaPngExportItem>()
    for (const nodeId of ids) {
      const key = `figma:png:${fileKey}:${head.version}:${nodeId}:${scale}${maxDimSuffix}`
      if (!opts?.refresh) {
        // oxlint-disable-next-line no-await-in-loop -- cache lookup per requested node
        const cached = await readCached(cache, key, cachedPngSchema)
        if (cached) {
          results.set(nodeId, cached)
          continue
        }
      }
      missing.push(nodeId)
    }
    if (missing.length > 0) {
      const exported = await exportImages(fileKey, missing, {
        format: 'png',
        scale,
        refresh: opts?.refresh,
      })
      await Promise.all(
        exported.images.map(async (item) => {
          let base64: string | undefined
          let mimeType: string | undefined
          if (item.url) {
            const res = await send(item.url).catch(() => undefined)
            if (res?.ok) {
              const buf = new Uint8Array(await res.arrayBuffer())
              if (buf.byteLength > 0 && buf.byteLength <= MAX_ORIGINAL_BYTES) {
                if (
                  buf.byteLength <= MAX_PNG_BYTES &&
                  (!opts?.maxDimension || buf.byteLength <= 384 * 1024)
                ) {
                  base64 = Buffer.from(buf).toString('base64')
                  mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png'
                } else {
                  const maxDim = opts?.maxDimension ?? 1600
                  const transformed = await transformRasterImage(buf, {
                    format: 'webp',
                    size: {
                      kind: 'box',
                      width: maxDim,
                      height: maxDim,
                      label: `${maxDim}x${maxDim}`,
                    },
                    quality: 80,
                  }).catch(() => undefined)
                  if (transformed && transformed.outputBytes <= MAX_PNG_BYTES) {
                    base64 = Buffer.from(transformed.bytes).toString('base64')
                    mimeType = transformed.mimeType
                  }
                }
              }
            }
          }
          const entry: FigmaPngExportItem = {
            nodeId: item.nodeId,
            ...(base64 ? { base64 } : {}),
            ...(mimeType ? { mimeType } : {}),
            ...(item.url ? { url: item.url } : {}),
          }
          results.set(item.nodeId, entry)
          await setVersioned(
            fileKey,
            head.version,
            `figma:png:${fileKey}:${head.version}:${item.nodeId}:${scale}${maxDimSuffix}`,
            entry,
          )
        }),
      )
    }
    return ids.map((nodeId) => results.get(nodeId) ?? { nodeId })
  }

  const resolvePublishedComponent = async (
    key: string,
    kind: 'component' | 'component_set',
    opts?: { refresh?: boolean },
  ): Promise<FigmaPublishedComponentRef> => {
    const cacheKey = `figma:pub:${kind}:${key}`
    if (!opts?.refresh) {
      const cached = await readCached(cache, cacheKey, cachedPublishedRefSchema)
      if (cached) return cached
    }
    const endpoint =
      kind === 'component_set'
        ? `/component_sets/${encodeURIComponent(key)}`
        : `/components/${encodeURIComponent(key)}`
    const raw = await request('GET', endpoint)
    const parsed = publishedComponentResponseSchema.safeParse(raw)
    if (!parsed.success) {
      throw new FigmaApiError(502, `Figma ${kind} lookup returned unexpected data`)
    }
    const ref: FigmaPublishedComponentRef = {
      key: parsed.data.meta.key,
      fileKey: parsed.data.meta.file_key,
      nodeId: parsed.data.meta.node_id,
      name: parsed.data.meta.name,
      ...(parsed.data.meta.description ? { description: parsed.data.meta.description } : {}),
    }
    if (cache) await cache.set(cacheKey, ref, 24 * 60 * 60)
    return ref
  }

  const enrichReferencedComponents = async (
    fileKey: string,
    spec: DesignSpecNode,
    opts?: { refresh?: boolean },
  ): Promise<FigmaReferencedComponentSummary[]> => {
    const refs = collectSpecComponents(spec).slice(0, 6)
    if (!refs.length) return []

    const summaries: FigmaReferencedComponentSummary[] = refs.map((r) => ({
      ...r,
      ...(!r.remote
        ? {
            originFileKey: fileKey,
            originNodeId: r.componentSetId ?? r.componentId,
            originUrl: figmaNodeUrl(fileKey, r.componentSetId ?? r.componentId),
          }
        : {}),
    }))

    const localSetIds = [
      ...new Set(
        summaries.filter((s) => !s.remote && s.componentSetId).map((s) => s.componentSetId!),
      ),
    ].slice(0, 4)

    if (localSetIds.length > 0) {
      try {
        const params = new URLSearchParams({ ids: localSetIds.join(','), depth: '1' })
        const raw = await request(
          'GET',
          `/files/${encodeURIComponent(fileKey)}/nodes?${params.toString()}`,
        )
        const parsed = fileNodesResponseSchema.safeParse(raw)
        if (parsed.success) {
          for (const summary of summaries) {
            if (summary.remote || !summary.componentSetId) continue
            const doc = parsed.data.nodes[summary.componentSetId]?.document
            if (!doc) continue
            const variants = (doc.children ?? [])
              .filter((c) => c.visible !== false && c.type === 'COMPONENT')
              .slice(0, 30)
              .map((c) => ({
                nodeId: c.id,
                name: c.name,
                props: parseVariantNameProps(c.name),
              }))
            if (variants.length > 0) summary.variants = variants
            const defs = extractDesignSpec(doc, { maxDepth: 1 }).componentInfo?.propertyDefinitions
            if (defs) summary.propertyDefinitions = defs
            const vOpts = variantOptionsFromDefs(summary.propertyDefinitions, summary.variants)
            if (vOpts) summary.variantOptions = vOpts
          }
        }
      } catch {
        // Non-fatal: keep instance-level component references
      }
    }

    const remoteItems = summaries
      .filter((s) => s.remote && (s.componentSetKey || s.componentKey))
      .slice(0, 3)
    await Promise.all(
      remoteItems.map(async (summary) => {
        try {
          const isSet = Boolean(summary.componentSetKey)
          const pub = await resolvePublishedComponent(
            isSet ? summary.componentSetKey! : summary.componentKey!,
            isSet ? 'component_set' : 'component',
            opts,
          )
          summary.originFileKey = pub.fileKey
          summary.originNodeId = pub.nodeId
          summary.originUrl = figmaNodeUrl(pub.fileKey, pub.nodeId, pub.name)
          if (!summary.description && pub.description) summary.description = pub.description

          if (isSet) {
            try {
              const params = new URLSearchParams({ ids: pub.nodeId, depth: '1' })
              const raw = await request(
                'GET',
                `/files/${encodeURIComponent(pub.fileKey)}/nodes?${params.toString()}`,
              )
              const parsed = fileNodesResponseSchema.safeParse(raw)
              const doc = parsed.success ? parsed.data.nodes[pub.nodeId]?.document : undefined
              if (doc) {
                const variants = (doc.children ?? [])
                  .filter((c) => c.visible !== false && c.type === 'COMPONENT')
                  .slice(0, 30)
                  .map((c) => ({
                    nodeId: c.id,
                    name: c.name,
                    props: parseVariantNameProps(c.name),
                  }))
                if (variants.length > 0) summary.variants = variants
                const defs = extractDesignSpec(doc, { maxDepth: 1 }).componentInfo
                  ?.propertyDefinitions
                if (defs) summary.propertyDefinitions = defs
                const vOpts = variantOptionsFromDefs(summary.propertyDefinitions, summary.variants)
                if (vOpts) summary.variantOptions = vOpts
              }
            } catch (err) {
              if (err instanceof FigmaApiError && err.status === 403) {
                summary.libraryAccessRequired = true
              }
            }
          }
        } catch {
          // Non-fatal: keep remote component metadata from /nodes
        }
      }),
    )

    return summaries
  }

  const enrichAnimations = async (
    fileKey: string,
    spec: DesignSpecNode,
    existingNodeMap?: Map<string, DesignSpecNode>,
  ): Promise<FigmaAnimationSpec[]> => {
    const collected = collectSpecInteractions(spec)
    if (!collected.length) return []
    const nodeMap = existingNodeMap ?? indexSpecNodes(spec)
    const missingDestIds = [
      ...new Set(
        collected
          .filter(
            (item) =>
              item.interaction.destinationId &&
              !nodeMap.has(item.interaction.destinationId) &&
              (item.interaction.action === 'CHANGE_TO' ||
                item.interaction.transition?.type === 'SMART_ANIMATE'),
          )
          .map((item) => item.interaction.destinationId!),
      ),
    ].slice(0, 6)

    if (missingDestIds.length > 0) {
      try {
        const params = new URLSearchParams({ ids: missingDestIds.join(','), depth: '4' })
        const raw = await request(
          'GET',
          `/files/${encodeURIComponent(fileKey)}/nodes?${params.toString()}`,
        )
        const parsed = fileNodesResponseSchema.safeParse(raw)
        if (parsed.success) {
          for (const [id, entry] of Object.entries(parsed.data.nodes)) {
            if (!entry?.document) continue
            const styleNames: Record<string, string> = {}
            for (const [sid, meta] of Object.entries(entry.styles ?? {})) {
              styleNames[sid] = meta.name
            }
            nodeMap.set(
              id,
              extractDesignSpec(entry.document, {
                maxDepth: 4,
                styleNames,
                ...(entry.components ? { components: entry.components } : {}),
                ...(entry.componentSets ? { componentSets: entry.componentSets } : {}),
              }),
            )
          }
        }
      } catch {
        // Non-fatal: return raw interaction metadata without destination diff
      }
    }

    return collected.map(({ nodeId, nodeName, interaction }) => {
      const source = nodeMap.get(nodeId)
      const dest = interaction.destinationId ? nodeMap.get(interaction.destinationId) : undefined
      const smartAnimateDiff =
        source &&
        dest &&
        interaction.transition &&
        (interaction.transition.type === 'SMART_ANIMATE' || interaction.action === 'CHANGE_TO')
          ? diffSmartAnimateNodes(source, dest, interaction.transition)
          : undefined
      return {
        nodeId,
        nodeName,
        interaction,
        ...(dest?.name ? { destinationName: dest.name } : {}),
        ...(smartAnimateDiff ? { smartAnimateDiff } : {}),
      }
    })
  }

  const inspectNode = async (
    fileKey: string,
    nodeId?: string,
    opts?: { depth?: number; includePreview?: boolean; refresh?: boolean },
  ): Promise<FigmaInspectResult> => {
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const targetNodeId = nodeId ?? head.pages[0]?.id
    if (!targetNodeId) {
      throw new FigmaApiError(404, `Figma file ${fileKey} has no pages to inspect`)
    }
    const depth = Math.max(1, Math.min(opts?.depth ?? 5, 10))
    const specKey = `figma:node2:${fileKey}:${head.version}:${targetNodeId}:d${depth}`

    let bundle = !opts?.refresh
      ? await readCached(cache, specKey, cachedSpecBundleSchema)
      : undefined
    const cached = Boolean(bundle)

    if (!bundle) {
      bundle = await dedupWith(specInflight, specKey, async () => {
        const params = new URLSearchParams({
          ids: targetNodeId,
          depth: String(depth),
        })
        const raw = await request(
          'GET',
          `/files/${encodeURIComponent(fileKey)}/nodes?${params.toString()}`,
        )
        const parsed = fileNodesResponseSchema.safeParse(raw)
        if (!parsed.success) throw new FigmaApiError(502, 'Figma nodes returned unexpected data')
        const entry = parsed.data.nodes[targetNodeId]
        if (!entry?.document) {
          throw new FigmaApiError(404, `Node ${targetNodeId} was not found in file ${fileKey}`)
        }
        const styleNames: Record<string, string> = {}
        for (const [id, meta] of Object.entries(entry.styles ?? {})) {
          styleNames[id] = meta.name
        }
        const extracted = extractDesignSpec(entry.document, {
          maxDepth: depth,
          styleNames,
          ...(entry.components ? { components: entry.components } : {}),
          ...(entry.componentSets ? { componentSets: entry.componentSets } : {}),
        })
        const [referencedComponents, animations] = await Promise.all([
          enrichReferencedComponents(fileKey, extracted, opts),
          enrichAnimations(fileKey, extracted),
        ])
        const packed = {
          spec: extracted,
          ...(referencedComponents.length > 0 ? { referencedComponents } : {}),
          ...(animations.length > 0 ? { animations } : {}),
        }
        await setVersioned(fileKey, head.version, specKey, packed)
        return packed
      })
    }

    let thumbnailUrl = head.thumbnailUrl
    if (opts?.includePreview !== false) {
      try {
        const exported = await exportImages(fileKey, [targetNodeId], {
          format: 'png',
          scale: 1,
          refresh: opts?.refresh,
        })
        const imgUrl = exported.images[0]?.url
        if (imgUrl) thumbnailUrl = imgUrl
      } catch {
        // Keep file thumbnail when node rendering is unavailable
      }
    }

    return {
      fileKey,
      fileName: head.name,
      version: head.version,
      lastModified: head.lastModified,
      nodeId: targetNodeId,
      nodeName: bundle.spec.name,
      url: figmaNodeUrl(fileKey, targetNodeId, head.name),
      spec: bundle.spec,
      ...(bundle.referencedComponents?.length
        ? { referencedComponents: bundle.referencedComponents }
        : {}),
      ...(bundle.animations?.length ? { animations: bundle.animations } : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      cached,
    }
  }

  const inspectComponent = async (
    fileKey: string,
    opts: { nodeId?: string; componentKey?: string; refresh?: boolean },
  ): Promise<FigmaComponentInspectResult> => {
    let targetFileKey = fileKey
    let targetNodeId = opts.nodeId
    let baseVariantId: string | undefined
    let remote = false
    let sourceFileKey: string | undefined
    let sourceNodeId: string | undefined
    let fallbackName = opts.componentKey ?? opts.nodeId ?? 'Component'
    let fallbackDesc: string | undefined

    if (opts.componentKey && !targetNodeId) {
      let pub: FigmaPublishedComponentRef
      try {
        pub = await resolvePublishedComponent(opts.componentKey, 'component_set', opts)
      } catch {
        pub = await resolvePublishedComponent(opts.componentKey, 'component', opts)
      }
      targetFileKey = pub.fileKey
      targetNodeId = pub.nodeId
      fallbackName = pub.name
      fallbackDesc = pub.description
      remote = targetFileKey !== fileKey
    } else if (targetNodeId) {
      sourceFileKey = fileKey
      sourceNodeId = targetNodeId
      const params = new URLSearchParams({ ids: targetNodeId, depth: '2' })
      const raw = await request(
        'GET',
        `/files/${encodeURIComponent(fileKey)}/nodes?${params.toString()}`,
      )
      const parsed = fileNodesResponseSchema.safeParse(raw)
      if (!parsed.success) throw new FigmaApiError(502, 'Figma nodes returned unexpected data')
      const entry = parsed.data.nodes[targetNodeId]
      if (!entry?.document) {
        throw new FigmaApiError(404, `Node ${targetNodeId} was not found in file ${fileKey}`)
      }
      const doc = entry.document
      fallbackName = doc.name
      if (doc.type === 'INSTANCE' && doc.componentId) {
        baseVariantId = doc.componentId
        const compMeta = entry.components?.[doc.componentId]
        const setMeta = compMeta?.componentSetId
          ? entry.componentSets?.[compMeta.componentSetId]
          : undefined
        fallbackName = setMeta?.name ?? compMeta?.name ?? doc.name
        fallbackDesc = setMeta?.description ?? compMeta?.description
        if (compMeta?.remote || setMeta?.remote) {
          remote = true
          const lookupKey = setMeta?.key ?? compMeta?.key
          if (lookupKey) {
            const pub = await resolvePublishedComponent(
              lookupKey,
              setMeta?.key ? 'component_set' : 'component',
              opts,
            )
            targetFileKey = pub.fileKey
            targetNodeId = pub.nodeId
            if (!setMeta?.key) baseVariantId = pub.nodeId
          }
        } else {
          targetNodeId = compMeta?.componentSetId ?? doc.componentId
        }
      } else if (doc.type === 'COMPONENT') {
        const compMeta = entry.components?.[doc.id]
        if (compMeta?.componentSetId) {
          baseVariantId = doc.id
          targetNodeId = compMeta.componentSetId
        }
      }
    }

    if (!targetNodeId) {
      throw new FigmaApiError(400, 'Pass `nodeId` or `componentKey` to inspect a component.')
    }

    let head: FigmaFileHead
    try {
      head = await getFileHead(targetFileKey, { refresh: opts.refresh })
    } catch (err) {
      if (err instanceof FigmaApiError && err.status === 403 && remote) {
        const url = figmaNodeUrl(targetFileKey, targetNodeId, fallbackName)
        return {
          fileKey: targetFileKey,
          fileName: fallbackName,
          version: '',
          nodeId: targetNodeId,
          name: fallbackName,
          type: 'COMPONENT_SET',
          url,
          ...(fallbackDesc ? { description: fallbackDesc } : {}),
          remote: true,
          ...(sourceFileKey ? { sourceFileKey } : {}),
          ...(sourceNodeId ? { sourceNodeId } : {}),
          libraryAccessRequired: true,
          requestMessage: `Hi! Could you grant me view access to the Figma library file "${fallbackName}" (${url})?`,
          variants: [],
          animations: [],
          cached: false,
        }
      }
      throw err
    }

    const params = new URLSearchParams({ ids: targetNodeId, depth: '5' })
    const raw = await request(
      'GET',
      `/files/${encodeURIComponent(targetFileKey)}/nodes?${params.toString()}`,
    )
    const parsed = fileNodesResponseSchema.safeParse(raw)
    if (!parsed.success)
      throw new FigmaApiError(502, 'Figma component lookup returned unexpected data')
    const entry = parsed.data.nodes[targetNodeId]
    if (!entry?.document) {
      throw new FigmaApiError(
        404,
        `Component ${targetNodeId} was not found in file ${targetFileKey}`,
      )
    }
    const styleNames: Record<string, string> = {}
    for (const [sid, meta] of Object.entries(entry.styles ?? {})) {
      styleNames[sid] = meta.name
    }
    const setSpec = extractDesignSpec(entry.document, {
      maxDepth: 5,
      styleNames,
      ...(entry.components ? { components: entry.components } : {}),
      ...(entry.componentSets ? { componentSets: entry.componentSets } : {}),
    })

    const isSet = setSpec.type === 'COMPONENT_SET'
    const variantNodes = isSet
      ? (setSpec.children ?? []).filter((c) => c.type === 'COMPONENT').slice(0, 30)
      : [setSpec]
    const baseNode =
      (baseVariantId ? variantNodes.find((v) => v.id === baseVariantId) : undefined) ??
      variantNodes[0] ??
      setSpec

    const variants: FigmaComponentVariantEntry[] = variantNodes.map((v) => {
      const isBase = v.id === baseNode.id
      return {
        nodeId: v.id,
        name: v.name,
        props: parseVariantNameProps(v.name),
        ...(v.bounds ? { bounds: v.bounds } : {}),
        ...(isBase ? { isBase: true } : { diff: diffVariantSpecs(baseNode, v) }),
      }
    })

    const animations = await enrichAnimations(targetFileKey, setSpec, indexSpecNodes(setSpec))

    let thumbnailUrl = head.thumbnailUrl
    try {
      const exported = await exportImages(targetFileKey, [targetNodeId], {
        format: 'png',
        scale: 1,
        refresh: opts.refresh,
      })
      const imgUrl = exported.images[0]?.url
      if (imgUrl) thumbnailUrl = imgUrl
    } catch {
      // Optional preview
    }

    return {
      fileKey: targetFileKey,
      fileName: head.name,
      version: head.version,
      nodeId: targetNodeId,
      name: setSpec.name,
      type: isSet ? 'COMPONENT_SET' : 'COMPONENT',
      url: figmaNodeUrl(targetFileKey, targetNodeId, head.name),
      ...((setSpec.componentInfo?.description ?? fallbackDesc)
        ? { description: setSpec.componentInfo?.description ?? fallbackDesc }
        : {}),
      ...(remote ? { remote: true } : {}),
      ...(sourceFileKey ? { sourceFileKey } : {}),
      ...(sourceNodeId ? { sourceNodeId } : {}),
      ...(setSpec.componentInfo?.propertyDefinitions
        ? { propertyDefinitions: setSpec.componentInfo.propertyDefinitions }
        : {}),
      variants,
      animations,
      baseSpec: baseNode,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      cached: false,
    }
  }

  const getTokens = async (
    fileKey: string,
    opts?: { refresh?: boolean },
  ): Promise<FigmaTokensResult> => {
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const tokensKey = `figma:tokens:${fileKey}:${head.version}`
    if (!opts?.refresh) {
      const cached = await readCached(cache, tokensKey, cachedTokensSchema)
      if (cached) return { ...cached, cached: true }
    }
    return dedupWith(tokensInflight, tokensKey, async () => {
      let rawStyles = await readCached(
        cache,
        `figma:styles:${fileKey}:${head.version}`,
        styleMapSchema,
      )
      if (!rawStyles) {
        const raw = await request('GET', `/files/${encodeURIComponent(fileKey)}?depth=1`)
        const parsed = fileResponseSchema.safeParse(raw)
        if (parsed.success) rawStyles = parsed.data.styles
      }
      const styles = Object.entries(rawStyles ?? {}).map(([id, meta]) => ({
        key: meta.key ?? id,
        name: meta.name,
        styleType: meta.styleType ?? meta.style_type ?? 'STYLE',
        ...(meta.description ? { description: meta.description } : {}),
      }))

      let variables: FigmaTokensResult['variables'] = []
      let variablesScopeError: string | undefined
      try {
        const rawVars = await request(
          'GET',
          `/files/${encodeURIComponent(fileKey)}/variables/local`,
        )
        const parsedVars = variablesResponseSchema.safeParse(rawVars)
        if (parsedVars.success && parsedVars.data.meta) {
          const collections = parsedVars.data.meta.variableCollections
          variables = Object.values(parsedVars.data.meta.variables).map((v) => ({
            id: v.id,
            name: v.name,
            resolvedType: v.resolvedType,
            ...(v.variableCollectionId && collections[v.variableCollectionId]?.name
              ? { collectionName: collections[v.variableCollectionId]!.name }
              : {}),
            valuesByMode: v.valuesByMode,
          }))
        }
      } catch (error) {
        if (error instanceof FigmaApiError && (error.status === 403 || error.status === 404)) {
          variablesScopeError =
            'Local variables require Figma Enterprise and the file_variables:read scope; showing file styles instead.'
        } else {
          throw error
        }
      }

      const result: FigmaTokensResult = {
        fileKey,
        fileName: head.name,
        version: head.version,
        styles,
        variables,
        ...(variablesScopeError ? { variablesScopeError } : {}),
        cached: false,
      }
      await setVersioned(fileKey, head.version, tokensKey, result)
      return result
    })
  }

  const listComments = async (fileKey: string): Promise<FigmaComment[]> => {
    const raw = await request('GET', `/files/${encodeURIComponent(fileKey)}/comments`)
    const parsed = commentsResponseSchema.safeParse(raw)
    if (!parsed.success) throw new FigmaApiError(502, 'Figma comments returned unexpected data')
    return parsed.data.comments.map((c) => ({
      id: c.id,
      message: c.message,
      author: c.user?.handle ?? 'Unknown',
      createdAt: c.created_at,
      ...(c.resolved_at ? { resolvedAt: c.resolved_at } : {}),
      ...(c.client_meta?.node_id ? { nodeId: c.client_meta.node_id } : {}),
      ...(c.parent_id ? { parentId: c.parent_id } : {}),
    }))
  }

  const postComment = async (
    fileKey: string,
    message: string,
    nodeId?: string,
  ): Promise<FigmaComment> => {
    const payload: Record<string, unknown> = { message }
    if (nodeId) payload.client_meta = { node_id: nodeId, node_offset: { x: 0, y: 0 } }
    const raw = await request('POST', `/files/${encodeURIComponent(fileKey)}/comments`, payload)
    const item = z
      .object({
        id: z.string(),
        message: z.string(),
        created_at: z.string(),
        user: z.object({ handle: z.string().optional() }).optional(),
        client_meta: z.object({ node_id: z.string().optional() }).nullish(),
      })
      .safeParse(raw)
    if (!item.success) throw new FigmaApiError(502, 'Figma post comment returned unexpected data')
    return {
      id: item.data.id,
      message: item.data.message,
      author: item.data.user?.handle ?? 'Me',
      createdAt: item.data.created_at,
      ...(item.data.client_meta?.node_id ? { nodeId: item.data.client_meta.node_id } : {}),
    }
  }

  const fetchImageBytes = async (
    imageUrl: string,
  ): Promise<{ bytes: Uint8Array; mimeType: string } | undefined> => {
    const res = await send(imageUrl)
    if (!res.ok) return undefined
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength === 0 || buf.byteLength > MAX_PNG_BYTES) return undefined
    return {
      bytes: buf,
      mimeType: res.headers.get('content-type') ?? 'image/png',
    }
  }

  const getFileImageFills = async (
    fileKey: string,
    opts?: { refresh?: boolean },
  ): Promise<Record<string, string>> => {
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const cacheKey = `figma:image-fills:${fileKey}:${head.version}`
    if (!opts?.refresh) {
      const cached = await readCached(cache, cacheKey, cachedImageFillsSchema)
      if (cached) return cached
    }
    const raw = await request('GET', `/files/${encodeURIComponent(fileKey)}/images`)
    const parsed = fileImageFillsResponseSchema.safeParse(raw)
    if (!parsed.success) {
      throw new FigmaApiError(502, 'Figma image fills returned unexpected data')
    }
    const images = parsed.data.meta?.images ?? {}
    await setVersioned(fileKey, head.version, cacheKey, images, IMAGE_TTL_SECONDS)
    return images
  }

  const fetchOriginalImage = async (
    fileKey: string,
    imageRef: string,
    opts?: { refresh?: boolean },
  ): Promise<FigmaOriginalImageResult> => {
    const head = await getFileHead(fileKey, { refresh: opts?.refresh })
    const fills = await getFileImageFills(fileKey, opts)
    const imageUrl = fills[imageRef]
    if (!imageUrl) {
      throw new FigmaApiError(404, `Original image "${imageRef}" was not found in file ${fileKey}`)
    }
    const res = await send(imageUrl)
    if (!res.ok) {
      throw new FigmaApiError(res.status, `Failed to download original image "${imageRef}"`)
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_ORIGINAL_BYTES) {
      throw new FigmaApiError(
        413,
        `Original image "${imageRef}" exceeds ${Math.round(MAX_ORIGINAL_BYTES / (1024 * 1024))} MB limit.`,
      )
    }
    const mimeType =
      res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ||
      'application/octet-stream'
    const meta = await inspectRasterMetadata(bytes)
    const resolvedMime =
      mimeType === 'application/octet-stream' && meta.format ? `image/${meta.format}` : mimeType
    const extension =
      meta.format === 'jpeg' ? 'jpg' : (meta.format ?? extensionForMime(resolvedMime))
    return {
      fileKey,
      version: head.version,
      imageRef,
      bytes,
      mimeType: resolvedMime,
      extension,
      url: imageUrl,
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.hasAlpha !== undefined ? { hasAlpha: meta.hasAlpha } : {}),
    }
  }

  const renderRasterAsset = async (
    fileKey: string,
    target: { nodeId?: string; imageRef?: string; nodeBounds?: { width: number; height: number } },
    opts: {
      format: RasterFormat | 'original'
      source?: 'rendered' | 'original'
      size?: string
      scale?: number
      quality?: number
      refresh?: boolean
    },
  ): Promise<FigmaRasterAssetResult> => {
    const head = await getFileHead(fileKey, { refresh: opts.refresh })
    const parsedSize = parseExportSize(opts.size, opts.scale ?? 2)
    const source: 'rendered' | 'original' =
      opts.format === 'original'
        ? 'original'
        : (opts.source ?? (target.imageRef ? 'original' : 'rendered'))
    const targetId = source === 'original' ? target.imageRef : target.nodeId
    if (!targetId) {
      throw new FigmaApiError(
        400,
        source === 'original'
          ? 'An imageRef is required to export an original raster image.'
          : 'A nodeId is required to render a node image.',
      )
    }

    const qualityPart = opts.quality !== undefined ? `:q${opts.quality}` : ''
    const cacheKey = `figma:asset:${fileKey}:${head.version}:${source}:${targetId}:${opts.format}:${parsedSize.label}${qualityPart}`
    if (!opts.refresh) {
      const cached = await readCached(cache, cacheKey, cachedRasterAssetSchema)
      if (cached) {
        const bytes = new Uint8Array(Buffer.from(cached.base64, 'base64'))
        return {
          fileKey: cached.fileKey,
          version: cached.version,
          ...(cached.nodeId ? { nodeId: cached.nodeId } : {}),
          ...(cached.imageRef ? { imageRef: cached.imageRef } : {}),
          source: cached.source,
          format: cached.format,
          sizeLabel: cached.sizeLabel,
          mimeType: cached.mimeType,
          extension: cached.extension,
          bytes,
          ...(cached.width !== undefined ? { width: cached.width } : {}),
          ...(cached.height !== undefined ? { height: cached.height } : {}),
          ...(cached.hasAlpha !== undefined ? { hasAlpha: cached.hasAlpha } : {}),
          originalBytes: cached.originalBytes,
          outputBytes: cached.outputBytes,
          ...(cached.url ? { url: cached.url } : {}),
          cached: true,
        }
      }
    }

    let sourceBytes: Uint8Array
    let sourceUrl: string | undefined
    let origMeta: FigmaOriginalImageResult | undefined

    if (source === 'original') {
      origMeta = await fetchOriginalImage(fileKey, target.imageRef!, { refresh: opts.refresh })
      sourceBytes = origMeta.bytes
      sourceUrl = origMeta.url
    } else {
      const renderScale = optimalFigmaScale(parsedSize, target.nodeBounds)
      const exported = await exportImages(fileKey, [target.nodeId!], {
        format: 'png',
        scale: renderScale,
        refresh: opts.refresh,
      })
      const imgUrl = exported.images[0]?.url
      if (!imgUrl) {
        throw new FigmaApiError(404, `Node ${target.nodeId} could not be rendered as an image.`)
      }
      sourceUrl = imgUrl
      const res = await send(imgUrl)
      if (!res.ok) {
        throw new FigmaApiError(res.status, `Failed to download rendered PNG for ${target.nodeId}.`)
      }
      sourceBytes = new Uint8Array(await res.arrayBuffer())
      if (sourceBytes.byteLength === 0 || sourceBytes.byteLength > MAX_ORIGINAL_BYTES) {
        throw new FigmaApiError(413, `Rendered PNG for ${target.nodeId} is empty or too large.`)
      }
    }

    let result: FigmaRasterAssetResult
    if (opts.format === 'original' && origMeta) {
      result = {
        fileKey,
        version: head.version,
        ...(target.nodeId ? { nodeId: target.nodeId } : {}),
        imageRef: origMeta.imageRef,
        source: 'original',
        format: origMeta.extension,
        sizeLabel: 'original',
        mimeType: origMeta.mimeType,
        extension: origMeta.extension,
        bytes: origMeta.bytes,
        ...(origMeta.width !== undefined ? { width: origMeta.width } : {}),
        ...(origMeta.height !== undefined ? { height: origMeta.height } : {}),
        ...(origMeta.hasAlpha !== undefined ? { hasAlpha: origMeta.hasAlpha } : {}),
        originalBytes: origMeta.bytes.byteLength,
        outputBytes: origMeta.bytes.byteLength,
        url: origMeta.url,
        cached: false,
      }
    } else {
      const format: RasterFormat = opts.format === 'original' ? 'png' : opts.format
      const transformed = await transformRasterImage(sourceBytes, {
        format,
        size: parsedSize,
        ...(opts.quality !== undefined ? { quality: opts.quality } : {}),
      })
      result = {
        fileKey,
        version: head.version,
        ...(target.nodeId ? { nodeId: target.nodeId } : {}),
        ...(target.imageRef ? { imageRef: target.imageRef } : {}),
        source,
        format,
        sizeLabel: parsedSize.label,
        mimeType: transformed.mimeType,
        extension: transformed.extension,
        bytes: transformed.bytes,
        ...(transformed.width !== undefined ? { width: transformed.width } : {}),
        ...(transformed.height !== undefined ? { height: transformed.height } : {}),
        ...(transformed.hasAlpha !== undefined ? { hasAlpha: transformed.hasAlpha } : {}),
        originalBytes: transformed.originalBytes,
        outputBytes: transformed.outputBytes,
        ...(sourceUrl ? { url: sourceUrl } : {}),
        cached: false,
      }
    }

    if (result.outputBytes <= MAX_PNG_BYTES) {
      await setVersioned(fileKey, head.version, cacheKey, {
        fileKey: result.fileKey,
        version: result.version,
        ...(result.nodeId ? { nodeId: result.nodeId } : {}),
        ...(result.imageRef ? { imageRef: result.imageRef } : {}),
        source: result.source,
        format: result.format,
        sizeLabel: result.sizeLabel,
        mimeType: result.mimeType,
        extension: result.extension,
        base64: Buffer.from(result.bytes).toString('base64'),
        ...(result.width !== undefined ? { width: result.width } : {}),
        ...(result.height !== undefined ? { height: result.height } : {}),
        ...(result.hasAlpha !== undefined ? { hasAlpha: result.hasAlpha } : {}),
        originalBytes: result.originalBytes,
        outputBytes: result.outputBytes,
        ...(result.url ? { url: result.url } : {}),
      })
    }
    return result
  }

  return {
    me,
    listTeamProjects,
    listProjectFiles,
    getFileHead,
    getCachedFileIndex,
    getFileIndex,
    inspectNode,
    inspectComponent,
    resolvePublishedComponent,
    getTokens,
    getFileImageFills,
    fetchOriginalImage,
    renderRasterAsset,
    exportImages,
    exportSvgText,
    exportPngBase64,
    listComments,
    postComment,
    fetchImageBytes,
  }
}

export type FigmaClient = ReturnType<typeof createFigmaClient>
