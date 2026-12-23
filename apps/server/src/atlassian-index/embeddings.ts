import { createHash } from 'node:crypto'

import { usageEntry } from '@holtkeeper/ai-usage'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'

const EMBED_TIMEOUT_MS = 15_000
const UNAVAILABLE_COOLDOWN_MS = 10 * 60_000
const TRANSIENT_COOLDOWN_MS = 15_000
const DEFAULT_EMBED_MODEL = 'openai/text-embedding-3-small'
const DEFAULT_WAIBEE_BASE = 'https://router.waibee.ai/v1'
const MAX_INPUT_CHARS = 8_000
const TEXT_EMBED_TTL_MS = 30 * 60_000
const MAX_TEXT_EMBED_CACHE = 1024

const embeddingResponseSchema = z.object({
  data: z.array(z.object({ embedding: z.array(z.number()), index: z.number().optional() })),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
})

const SUPPORTED_PACKAGES = new Set([
  '@holtkeeper/waibee-ai-provider',
  '@ai-sdk/openai',
  '@ai-sdk/openai-compatible',
])

const unavailableUntil = new WeakMap<ServerDeps, number>()
const QUERY_EMBED_TTL_MS = 10 * 60_000
const MAX_QUERY_EMBED_CACHE = 128
const queryEmbedCache = new WeakMap<ServerDeps, Map<string, { at: number; vec: Float32Array }>>()
const textEmbedCache = new WeakMap<ServerDeps, Map<string, { at: number; vec: Float32Array }>>()

const textDigest = (model: string, input: string): string =>
  createHash('sha256').update(model).update('\0').update(input).digest('hex')

const normalizeVector = (values: readonly number[]): Float32Array => {
  const vec = new Float32Array(values.length)
  let sumSq = 0
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!
    vec[i] = v
    sumSq += v * v
  }
  const norm = Math.sqrt(sumSq)
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) vec[i] = vec[i]! / norm
  }
  return vec
}

async function resolveEmbeddingEndpoint(
  deps: ServerDeps,
): Promise<{ url: string; apiKey: string; model: string; provider: string } | undefined> {
  if (deps.languageModel) return undefined
  const creds = await deps.store.credentials.list().catch(() => [])
  for (const cred of creds) {
    if (cred.kind !== 'ai-sdk') continue
    const pkg = typeof cred.options?.['package'] === 'string' ? cred.options['package'] : ''
    if (!SUPPORTED_PACKAGES.has(pkg)) continue
    const rawBase =
      (typeof cred.options?.['baseUrl'] === 'string' && cred.options['baseUrl']) ||
      (cred.url ? cred.url : '') ||
      (pkg === '@holtkeeper/waibee-ai-provider' ? DEFAULT_WAIBEE_BASE : 'https://api.openai.com/v1')
    const base = rawBase.replace(/\/+$/u, '')
    // oxlint-disable-next-line no-await-in-loop -- return first usable credential
    const apiKey = await deps.credentials.reveal(cred.id).catch(() => undefined)
    if (!apiKey) continue
    const model = pkg === '@ai-sdk/openai' ? 'text-embedding-3-small' : DEFAULT_EMBED_MODEL
    return { url: `${base}/embeddings`, apiKey, model, provider: cred.name }
  }
  return undefined
}

export async function hasEmbeddingProvider(deps: ServerDeps): Promise<boolean> {
  if (deps.languageModel) return false
  const creds = await deps.store.credentials.list().catch(() => [])
  return creds.some((cred) => {
    if (cred.kind !== 'ai-sdk') return false
    const pkg = typeof cred.options?.['package'] === 'string' ? cred.options['package'] : ''
    return SUPPORTED_PACKAGES.has(pkg)
  })
}

export async function embedTexts(
  deps: ServerDeps,
  texts: readonly string[],
): Promise<(Float32Array | undefined)[] | undefined> {
  if (!texts.length) return []
  const startedAt = deps.now()
  const blockedUntil = unavailableUntil.get(deps) ?? 0
  if (blockedUntil > startedAt.getTime()) return undefined

  const endpoint = await resolveEmbeddingEndpoint(deps)
  if (!endpoint) return undefined

  const input = texts.map((t) => t.slice(0, MAX_INPUT_CHARS).trim() || ' ')
  const out: (Float32Array | undefined)[] = Array.from({ length: input.length })
  const nowMs = startedAt.getTime()
  let cache = textEmbedCache.get(deps)
  const uncachedInputs: string[] = []
  const uncachedDigests: string[] = []
  const uncachedSlots = new Map<string, number[]>()

  for (let i = 0; i < input.length; i++) {
    const item = input[i]!
    const digest = textDigest(endpoint.model, item)
    const hit = cache?.get(digest)
    if (hit && nowMs - hit.at < TEXT_EMBED_TTL_MS) {
      cache!.delete(digest)
      cache!.set(digest, { at: nowMs, vec: hit.vec })
      out[i] = hit.vec
      continue
    }
    const existingSlots = uncachedSlots.get(digest)
    if (existingSlots) {
      existingSlots.push(i)
    } else {
      uncachedSlots.set(digest, [i])
      uncachedInputs.push(item)
      uncachedDigests.push(digest)
    }
  }

  if (uncachedInputs.length === 0) return out

  const fetchFn = deps.embedFetch ?? fetch
  try {
    const response = await fetchFn(endpoint.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${endpoint.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: endpoint.model, input: uncachedInputs }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    })
    if (!response.ok) {
      const permanent =
        response.status === 401 || response.status === 403 || response.status === 404
      unavailableUntil.set(
        deps,
        deps.now().getTime() + (permanent ? UNAVAILABLE_COOLDOWN_MS : TRANSIENT_COOLDOWN_MS),
      )
      return undefined
    }
    const parsed = embeddingResponseSchema.safeParse(await response.json().catch(() => undefined))
    if (!parsed.success || parsed.data.data.length !== uncachedInputs.length) {
      unavailableUntil.set(deps, deps.now().getTime() + TRANSIENT_COOLDOWN_MS)
      return undefined
    }
    if (!cache) {
      cache = new Map()
      textEmbedCache.set(deps, cache)
    }
    const completedMs = deps.now().getTime()
    for (let i = 0; i < parsed.data.data.length; i++) {
      const entry = parsed.data.data[i]!
      const slot = entry.index ?? i
      if (slot >= 0 && slot < uncachedDigests.length && entry.embedding.length > 0) {
        const vec = normalizeVector(entry.embedding)
        const digest = uncachedDigests[slot]!
        for (const targetIdx of uncachedSlots.get(digest) ?? []) {
          out[targetIdx] = vec
        }
        cache.delete(digest)
        while (cache.size >= MAX_TEXT_EMBED_CACHE) {
          const oldest = cache.keys().next().value
          if (oldest === undefined) break
          cache.delete(oldest)
        }
        cache.set(digest, { at: completedMs, vec })
      }
    }
    const estimatedTokens = Math.max(
      1,
      Math.ceil(uncachedInputs.reduce((sum, item) => sum + item.length, 0) / 4),
    )
    const inputTokens =
      parsed.data.usage?.prompt_tokens ?? parsed.data.usage?.total_tokens ?? estimatedTokens
    const record = usageEntry(
      {
        at: startedAt.toISOString(),
        repo: { forge: 'mcp', path: 'atlassian-index' },
        taskKind: 'atlassian-embedding',
        actor: 'agent:atlassian-index',
        provider: endpoint.provider,
        model: endpoint.model,
        interactive: false,
        subject: `${uncachedInputs.length} text${uncachedInputs.length === 1 ? '' : 's'}`,
        durationMs: Math.max(0, completedMs - startedAt.getTime()),
      },
      {
        result: {
          turns: 1,
          usage: {
            inputTokens,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
      },
    )
    await deps.store.aiUsage?.append(record).catch(() => {})
    return out
  } catch {
    unavailableUntil.set(deps, deps.now().getTime() + TRANSIENT_COOLDOWN_MS)
    return undefined
  }
}

export async function embedQuery(
  deps: ServerDeps,
  text: string,
): Promise<Float32Array | undefined> {
  const key = text.slice(0, MAX_INPUT_CHARS).trim()
  if (!key) return undefined
  const nowMs = deps.now().getTime()
  let cache = queryEmbedCache.get(deps)
  if (cache) {
    const hit = cache.get(key)
    if (hit && nowMs - hit.at < QUERY_EMBED_TTL_MS) return hit.vec
  }
  const batch = await embedTexts(deps, [key])
  const vec = batch?.[0]
  if (vec) {
    if (!cache) {
      cache = new Map()
      queryEmbedCache.set(deps, cache)
    }
    if (cache.size >= MAX_QUERY_EMBED_CACHE) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(key, { at: nowMs, vec })
  }
  return vec
}
