import type { ConfluenceAttachment } from '@holtkeeper/confluence'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import { createVisualDescriber } from '../vision/describe.ts'

const IMAGE_REF_RE = /!\[[^\]]*\]\(attachment:((?:[^()\n]|\([^()\n]*\))+)\)/gu
const ANNOTATION_RE = /\n\n> \[image text: [^\]\n]*\]\n(?:>[^\n]*(?:\n|$))*/gu
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MIN_IMAGE_BYTES = 2 * 1024
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const CACHE_TTL_SECONDS = 365 * 24 * 60 * 60
const SKIP_TTL_SECONDS = 14 * 24 * 60 * 60
const FAILED_TTL_SECONDS = 24 * 60 * 60
const DESCRIBE_CONCURRENCY = 3

const cachedSchema = z.object({
  text: z.string().optional(),
  skip: z.boolean().optional(),
  size: z.number().optional(),
  versionTag: z.string().optional(),
})

export interface ImageSource {
  listAttachments(pageId: string, limit?: number): Promise<ConfluenceAttachment[]>
  downloadAttachment(
    pageId: string,
    attachmentId: string,
    maxBytes?: number,
  ): Promise<{ filename: string; mimeType: string; size: number; bytes: Uint8Array }>
}

const cacheKey = (pageId: string, filename: string) =>
  `atlassian:image-text:v1:${pageId}:${filename}`

const cleanMime = (raw: string) => raw.split(';')[0]?.trim().toLowerCase() ?? ''

const versionTagOf = (att: Pick<ConfluenceAttachment, 'id' | 'size' | 'createdAt'>) =>
  `${att.id}:${att.size}:${att.createdAt ?? ''}`

const findAttachment = (
  attachments: readonly ConfluenceAttachment[],
  name: string,
): ConfluenceAttachment | undefined => {
  const exact = attachments.find((a) => a.filename === name)
  if (exact) return exact
  const withPng = attachments.find((a) => a.filename === `${name}.png`)
  if (withPng) return withPng
  const lower = name.toLowerCase()
  return attachments.find(
    (a) => a.filename.toLowerCase() === lower || a.filename.toLowerCase() === `${lower}.png`,
  )
}

export function stripImageText(markdown: string): string {
  return markdown.replaceAll(ANNOTATION_RE, '')
}

export function imageRefs(markdown: string): string[] {
  const out = new Set<string>()
  for (const match of stripImageText(markdown).matchAll(IMAGE_REF_RE)) {
    const name = match[1]?.trim()
    if (name) out.add(name)
  }
  return [...out]
}

export function pendingImageRefs(markdown: string): string[] {
  const annotated = new Set(
    [...markdown.matchAll(/> \[image text: ([^\]\n]*)\]/gu)].map((m) => m[1]!.trim()),
  )
  return imageRefs(markdown).filter((name) => !annotated.has(name))
}

export function annotateImages(markdown: string, texts: ReadonlyMap<string, string>): string {
  const clean = stripImageText(markdown)
  if (!texts.size) return clean
  const done = new Set<string>()
  return clean.replaceAll(IMAGE_REF_RE, (ref: string, rawName: string) => {
    const name = rawName.trim()
    const text = texts.get(name)
    if (!text || done.has(name)) return ref
    done.add(name)
    const quoted = text
      .split('\n')
      .map((line) => (line ? `> ${line}` : '>'))
      .join('\n')
    return `${ref}\n\n> [image text: ${name}]\n${quoted}\n`
  })
}

export function confluenceImageText(deps: ServerDeps, options: { automatic?: boolean } = {}) {
  const describer = createVisualDescriber(deps, options)

  const readCache = async (pageId: string, filename: string) => {
    const raw = await deps.store.kv?.get(cacheKey(pageId, filename)).catch(() => undefined)
    const parsed = cachedSchema.safeParse(raw)
    return parsed.success ? parsed.data : undefined
  }

  const cached = async (
    pageId: string,
    filenames: readonly string[],
    attachments?: readonly ConfluenceAttachment[],
  ) => {
    const out = new Map<string, string>()
    const skipped = new Set<string>()
    await Promise.all(
      filenames.map(async (name) => {
        const hit = await readCache(pageId, name)
        if (!hit) return
        if (attachments && hit.versionTag) {
          const att = findAttachment(attachments, name)
          if (att && versionTagOf(att) !== hit.versionTag) return
        }
        if (hit.text) out.set(name, hit.text)
        else if (hit.skip) skipped.add(name)
      }),
    )
    return { texts: out, skipped }
  }

  const describeBytes = async (input: {
    pageId: string
    title: string
    filename: string
    mimeType: string
    bytes: Uint8Array
    size: number
    versionTag?: string
    timeoutMs?: number
  }): Promise<string | undefined> => {
    const mime = cleanMime(input.mimeType)
    if (!IMAGE_MIMES.has(mime) || input.bytes.byteLength < MIN_IMAGE_BYTES) return undefined
    const hit = await readCache(input.pageId, input.filename)
    if (
      hit?.text &&
      (!input.versionTag || !hit.versionTag || hit.versionTag === input.versionTag)
    ) {
      return hit.text
    }
    const text = await describer.describe({
      kind: 'confluence-image',
      bytes: input.bytes,
      mimeType: mime,
      label: input.filename,
      context: `Confluence page "${input.title}"`,
      timeoutMs: input.timeoutMs ?? 20_000,
    })
    if (!text) return undefined
    await deps.store.kv
      ?.set(
        cacheKey(input.pageId, input.filename),
        {
          text,
          size: input.size,
          ...(input.versionTag ? { versionTag: input.versionTag } : {}),
        },
        CACHE_TTL_SECONDS,
      )
      .catch(() => {})
    return text
  }

  const describeMissing = async (input: {
    source: ImageSource
    pageId: string
    title: string
    filenames: readonly string[]
    attachments?: readonly ConfluenceAttachment[]
    budget: number
    timeoutMs: number
  }): Promise<{ texts: Map<string, string>; attempted: number }> => {
    const texts = new Map<string, string>()
    if (
      !input.filenames.length ||
      input.budget <= 0 ||
      (!deps.agentFor && !deps.automaticAgentFor && !deps.askAgentFor)
    ) {
      return { texts, attempted: 0 }
    }
    const queue = input.filenames.slice(0, input.budget)
    const attachments =
      input.attachments ??
      (await input.source.listAttachments(input.pageId, 100).catch(() => undefined))
    if (!attachments) {
      const kv = deps.store.kv
      if (kv) {
        await Promise.all(
          queue.map((name) =>
            kv
              .set(cacheKey(input.pageId, name), { skip: true }, FAILED_TTL_SECONDS)
              .catch(() => {}),
          ),
        )
      }
      return { texts, attempted: 0 }
    }
    let attempted = 0
    let next = 0
    const worker = async () => {
      while (next < queue.length) {
        const name = queue[next++]!
        const att = findAttachment(attachments, name)
        const mime = att ? cleanMime(att.mimeType) : ''
        const usable =
          att &&
          IMAGE_MIMES.has(mime) &&
          (att.size === 0 || (att.size >= MIN_IMAGE_BYTES && att.size <= MAX_IMAGE_BYTES))
        if (!usable) {
          // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
          await deps.store.kv
            ?.set(cacheKey(input.pageId, name), { skip: true }, SKIP_TTL_SECONDS)
            .catch(() => {})
          continue
        }
        attempted += 1
        // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
        const file = await input.source
          .downloadAttachment(input.pageId, att.id, MAX_IMAGE_BYTES)
          .catch(() => undefined)
        if (!file || file.bytes.byteLength < MIN_IMAGE_BYTES) {
          // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
          await deps.store.kv
            ?.set(cacheKey(input.pageId, name), { skip: true }, SKIP_TTL_SECONDS)
            .catch(() => {})
          continue
        }
        const vTag = versionTagOf(att)
        // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
        const text = await describer.describe({
          kind: 'confluence-image',
          bytes: file.bytes,
          mimeType: cleanMime(file.mimeType) || mime,
          label: name,
          context: `Confluence page "${input.title}"`,
          timeoutMs: input.timeoutMs,
        })
        if (!text) {
          // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
          await deps.store.kv
            ?.set(
              cacheKey(input.pageId, name),
              { skip: true, versionTag: vTag },
              FAILED_TTL_SECONDS,
            )
            .catch(() => {})
          continue
        }
        texts.set(name, text)
        // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
        await deps.store.kv
          ?.set(
            cacheKey(input.pageId, name),
            { text, size: file.size, versionTag: vTag },
            CACHE_TTL_SECONDS,
          )
          .catch(() => {})
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(DESCRIBE_CONCURRENCY, queue.length) }, () => worker()),
    )
    return { texts, attempted }
  }

  const enrich = async (input: {
    pageId: string
    title: string
    markdown: string
    source?: ImageSource
    attachments?: readonly ConfluenceAttachment[]
    budget?: number
    timeoutMs?: number
  }): Promise<{
    markdown: string
    texts: Map<string, string>
    pending: number
    attempted: number
  }> => {
    const names = imageRefs(input.markdown)
    if (!names.length) {
      return { markdown: input.markdown, texts: new Map(), pending: 0, attempted: 0 }
    }
    let attempted = 0
    const { texts, skipped } = await cached(input.pageId, names, input.attachments)
    const missing = names.filter((n) => !texts.has(n) && !skipped.has(n))
    if (missing.length && input.source && (input.budget ?? 0) > 0) {
      const fresh = await describeMissing({
        source: input.source,
        pageId: input.pageId,
        title: input.title,
        filenames: missing,
        ...(input.attachments ? { attachments: input.attachments } : {}),
        budget: input.budget ?? 0,
        timeoutMs: input.timeoutMs ?? 20_000,
      })
      for (const [name, text] of fresh.texts) texts.set(name, text)
      attempted = fresh.attempted
    }
    const { skipped: nowSkipped } = await cached(input.pageId, names, input.attachments)
    const pending = names.filter((n) => !texts.has(n) && !nowSkipped.has(n)).length
    return { markdown: annotateImages(input.markdown, texts), texts, pending, attempted }
  }

  return { enrich, describeBytes }
}
