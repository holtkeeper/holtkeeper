import { randomBytes } from 'node:crypto'

import { z } from 'zod'

import type { ServerDeps } from '../context.ts'

const FALLBACK_BYTES_TTL_SECONDS = 2 * 3600
const ARTIFACT_OR_TICKET_TTL_SECONDS = 7 * 24 * 3600
const TOKEN_RE = /^[0-9a-f]{48}$/u
const MAX_FALLBACK_ENTRIES = 400
const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

const storedSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('bytes'),
    artifactId: z.string().optional(),
    base64: z.string().optional(),
    filename: z.string(),
    mimeType: z.string(),
    expiresAt: z.string(),
  }),
  z.object({
    kind: z.literal('jira'),
    principalId: z.string(),
    attachmentId: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    expiresAt: z.string(),
  }),
  z.object({
    kind: z.literal('confluence'),
    principalId: z.string(),
    pageId: z.string(),
    attachmentId: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    expiresAt: z.string(),
  }),
])

export type StoredAttachmentDownload = z.infer<typeof storedSchema>

export type StageAttachmentInput =
  | {
      kind: 'bytes'
      bytes: Uint8Array
      filename: string
      mimeType: string
      publicUrl?: string
    }
  | {
      kind: 'jira'
      principalId: string
      attachmentId: string
      filename: string
      mimeType: string
      publicUrl?: string
    }
  | {
      kind: 'confluence'
      principalId: string
      pageId: string
      attachmentId: string
      filename: string
      mimeType: string
      publicUrl?: string
    }

const fallbackStore = new Map<string, StoredAttachmentDownload>()

const sanitizeFilename = (raw: string): string => {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, '_')
    .replace(/\s+/gu, '-')
    .slice(0, 120)
  return cleaned || 'attachment'
}

export async function stageAttachmentDownload(
  deps: Pick<ServerDeps, 'artifacts' | 'store' | 'now'>,
  input: StageAttachmentInput,
): Promise<{ token: string; filename: string; previewUrl?: string; downloadUrl?: string }> {
  const token = randomBytes(24).toString('hex')
  const filename = sanitizeFilename(input.filename)
  const ttl =
    input.kind === 'bytes' && !deps.artifacts
      ? FALLBACK_BYTES_TTL_SECONDS
      : ARTIFACT_OR_TICKET_TTL_SECONDS
  const expiresAt = new Date(deps.now().getTime() + ttl * 1000).toISOString()

  let record: StoredAttachmentDownload
  if (input.kind === 'bytes') {
    if (deps.artifacts) {
      const put = await deps.artifacts.put(input.bytes, {
        contentType: input.mimeType,
        name: filename,
        tags: { kind: 'mcp-attachment' },
      })
      record = {
        kind: 'bytes',
        artifactId: put.id,
        filename,
        mimeType: input.mimeType,
        expiresAt,
      }
    } else {
      record = {
        kind: 'bytes',
        base64: Buffer.from(input.bytes).toString('base64'),
        filename,
        mimeType: input.mimeType,
        expiresAt,
      }
    }
  } else if (input.kind === 'jira') {
    record = {
      kind: 'jira',
      principalId: input.principalId,
      attachmentId: input.attachmentId,
      filename,
      mimeType: input.mimeType,
      expiresAt,
    }
  } else {
    record = {
      kind: 'confluence',
      principalId: input.principalId,
      pageId: input.pageId,
      attachmentId: input.attachmentId,
      filename,
      mimeType: input.mimeType,
      expiresAt,
    }
  }

  const kvKey = `mcp:attachment:${token}`
  if (deps.store.kv) {
    await deps.store.kv.set(kvKey, record, ttl)
  } else {
    if (fallbackStore.size >= MAX_FALLBACK_ENTRIES) {
      const oldest = fallbackStore.keys().next().value
      if (oldest) fallbackStore.delete(oldest)
    }
    fallbackStore.set(token, record)
  }

  const base = input.publicUrl?.replace(/\/+$/u, '')
  const cleanMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  const rawUrl = base ? `${base}/attachments/${token}/${encodeURIComponent(filename)}` : undefined
  const isInlineImage = SAFE_INLINE_IMAGE_MIMES.has(cleanMime)
  const previewUrl = rawUrl && isInlineImage ? rawUrl : undefined
  const downloadUrl = rawUrl ? (isInlineImage ? `${rawUrl}?download=1` : rawUrl) : undefined

  return {
    token,
    filename,
    ...(previewUrl ? { previewUrl } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
  }
}

export async function readAttachmentTicket(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  token: string,
): Promise<StoredAttachmentDownload | undefined> {
  if (!TOKEN_RE.test(token)) return undefined
  const raw = deps.store.kv
    ? await deps.store.kv.get(`mcp:attachment:${token}`)
    : fallbackStore.get(token)
  const parsed = storedSchema.safeParse(raw)
  if (!parsed.success) return undefined
  if (Date.parse(parsed.data.expiresAt) <= deps.now().getTime()) {
    fallbackStore.delete(token)
    return undefined
  }
  return parsed.data
}
