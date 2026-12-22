import { randomBytes } from 'node:crypto'

import { z } from 'zod'

import type { ServerDeps } from '../context.ts'

export const FIGMA_EXPORT_TTL_SECONDS = 7 * 24 * 3600
const FALLBACK_EXPORT_TTL_SECONDS = 2 * 3600

const TOKEN_RE = /^[0-9a-f]{48}$/
const MAX_FALLBACK_ENTRIES = 200
const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

const storedMetaSchema = z.object({
  artifactId: z.string().optional(),
  base64: z.string().optional(),
  mimeType: z.string(),
  filename: z.string(),
  bytes: z.number(),
  expiresAt: z.string(),
})

type StoredExportMeta = z.infer<typeof storedMetaSchema>

export interface StagedFigmaExport {
  token: string
  filename: string
  mimeType: string
  bytes: number
  expiresAt: string
  previewUrl?: string
  downloadUrl?: string
}

const fallbackStore = new Map<string, StoredExportMeta>()

function sanitizeExportFilename(raw: string, extension: string): string {
  const cleanExt = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin'
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.{2,}/g, '.')
    .slice(0, 64)
  const stem = base.replace(/\.[a-z0-9]+$/i, '') || 'figma-export'
  return `${stem}.${cleanExt}`
}

export async function stageFigmaExport(
  deps: Pick<ServerDeps, 'artifacts' | 'store' | 'now'>,
  input: {
    bytes: Uint8Array
    mimeType: string
    filename: string
    extension: string
    publicUrl?: string
  },
): Promise<StagedFigmaExport> {
  const token = randomBytes(24).toString('hex')
  const filename = sanitizeExportFilename(input.filename, input.extension)
  const ttl = deps.artifacts ? FIGMA_EXPORT_TTL_SECONDS : FALLBACK_EXPORT_TTL_SECONDS
  const expiresAt = new Date(deps.now().getTime() + ttl * 1000).toISOString()

  let meta: StoredExportMeta
  if (deps.artifacts) {
    const put = await deps.artifacts.put(input.bytes, {
      contentType: input.mimeType,
      name: filename,
      tags: { kind: 'figma-export' },
    })
    meta = {
      artifactId: put.id,
      mimeType: input.mimeType,
      filename,
      bytes: put.bytes,
      expiresAt,
    }
  } else {
    meta = {
      base64: Buffer.from(input.bytes).toString('base64'),
      mimeType: input.mimeType,
      filename,
      bytes: input.bytes.byteLength,
      expiresAt,
    }
  }

  const kvKey = `figma:export:${token}`
  if (deps.store.kv) {
    await deps.store.kv.set(kvKey, meta, ttl)
  } else {
    if (fallbackStore.size >= MAX_FALLBACK_ENTRIES) {
      const oldest = fallbackStore.keys().next().value
      if (oldest) fallbackStore.delete(oldest)
    }
    fallbackStore.set(token, meta)
  }

  const base = input.publicUrl?.replace(/\/+$/, '')
  const cleanMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  const rawUrl = base ? `${base}/figma/exports/${token}/${encodeURIComponent(filename)}` : undefined
  const isInlineImage = SAFE_INLINE_IMAGE_MIMES.has(cleanMime)
  const previewUrl = rawUrl && isInlineImage ? rawUrl : undefined
  const downloadUrl = rawUrl ? (isInlineImage ? `${rawUrl}?download=1` : rawUrl) : undefined

  return {
    token,
    filename,
    mimeType: input.mimeType,
    bytes: meta.bytes,
    expiresAt,
    ...(previewUrl ? { previewUrl } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
  }
}

export async function readStagedFigmaExport(
  deps: Pick<ServerDeps, 'artifacts' | 'store' | 'now'>,
  token: string,
): Promise<{ bytes: Uint8Array; mimeType: string; filename: string } | undefined> {
  if (!TOKEN_RE.test(token)) return undefined
  const raw = deps.store.kv
    ? await deps.store.kv.get(`figma:export:${token}`)
    : fallbackStore.get(token)
  const parsed = storedMetaSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const meta = parsed.data
  if (Date.parse(meta.expiresAt) <= deps.now().getTime()) {
    fallbackStore.delete(token)
    return undefined
  }
  if (meta.artifactId && deps.artifacts) {
    const artifact = await deps.artifacts.get(meta.artifactId)
    if (!artifact) return undefined
    return { bytes: artifact.data, mimeType: meta.mimeType, filename: meta.filename }
  }
  if (meta.base64) {
    return {
      bytes: new Uint8Array(Buffer.from(meta.base64, 'base64')),
      mimeType: meta.mimeType,
      filename: meta.filename,
    }
  }
  return undefined
}
