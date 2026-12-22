import { createHash } from 'node:crypto'

import { transformRasterImage } from '@holtkeeper/figma'

import type { ServerDeps } from '../context.ts'

const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60
const DOWNSCALE_THRESHOLD_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 8000
const MAX_COST_USD = 0.05
const MAX_DESCRIPTION_CHARS = 2400

type VisualDescribeKind = 'jira-attachment' | 'figma-preview'

export interface VisualDescribeInput {
  kind: VisualDescribeKind
  bytes: Uint8Array
  mimeType: string
  label?: string
  context?: string
  cacheOnly?: boolean
  timeoutMs?: number
}

const SYSTEM_PROMPTS: Record<VisualDescribeKind, string> = {
  'jira-attachment': [
    'You describe a Jira screenshot or image attachment for a text-only coding agent that cannot view images.',
    'Produce 3 to 8 concise bullet lines in plain Markdown:',
    '- Transcribe visible UI text, labels, numbers, currencies, and error codes verbatim (keep original language).',
    '- Identify the screen, component, or state depicted.',
    '- Call out visible bugs, truncation, overlap, alignment issues, arrows, highlights, or annotations.',
    'Do not speculate beyond what is visibly present. No preamble.',
  ].join('\n'),
  'figma-preview': [
    'You describe a rendered Figma design preview for a text-only coding agent that cannot view images.',
    'Produce 4 to 8 concise bullet lines in plain Markdown:',
    '- Summarize overall layout, hierarchy, and visual composition.',
    '- Transcribe visible text strings, badges, states, numbers, and currencies verbatim (keep original language).',
    '- Note colors, gradients, glows, borders, icons, illustrations, and implementation-critical visual details.',
    'Do not speculate beyond what is visibly present. No preamble.',
  ].join('\n'),
}

const cleanMime = (raw: string): string => raw.split(';')[0]?.trim().toLowerCase() || 'image/png'

const digestKey = (kind: VisualDescribeKind, bytes: Uint8Array): string => {
  const hash = createHash('sha256').update(`v1:${kind}:`).update(bytes).digest('hex')
  return `vision:desc:${hash}`
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function createVisualDescriber(deps: Pick<ServerDeps, 'agentFor' | 'store'>) {
  const inflight = new Map<string, Promise<string | undefined>>()

  const describe = async (input: VisualDescribeInput): Promise<string | undefined> => {
    if (input.bytes.byteLength === 0) return undefined
    const key = digestKey(input.kind, input.bytes)
    const kv = deps.store.kv
    const cached = kv ? await kv.get(key).catch(() => undefined) : undefined
    if (typeof cached === 'string' && cached.trim()) return cached.trim()
    if (input.cacheOnly || !deps.agentFor) return undefined

    const existing = inflight.get(key)
    if (existing) return existing

    const work = (async (): Promise<string | undefined> => {
      try {
        const agent = await deps.agentFor!({ forge: 'mcp', path: 'vision' })
        if (!agent) return undefined

        let mediaType = cleanMime(input.mimeType)
        let imageBytes = input.bytes
        if (input.bytes.byteLength > DOWNSCALE_THRESHOLD_BYTES) {
          const resized = await transformRasterImage(input.bytes, {
            format: 'webp',
            size: { kind: 'box', width: 1280, height: 1280, label: '1280x1280' },
            quality: 82,
          }).catch(() => undefined)
          if (resized) {
            imageBytes = resized.bytes
            mediaType = resized.mimeType
          }
        }

        const promptParts = [
          input.kind === 'jira-attachment'
            ? 'Describe this Jira image attachment for a coding agent.'
            : 'Describe this Figma design preview for a coding agent.',
          ...(input.label ? [`Label: ${input.label}`] : []),
          ...(input.context ? [`Context: ${input.context}`] : []),
        ]
        const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
        const result = await withTimeout(
          agent.run({
            dir: process.cwd(),
            capabilities: [],
            tier: 'fast',
            maxTurns: 1,
            maxCostUsd: MAX_COST_USD,
            taskKind: 'vision-describe',
            system: SYSTEM_PROMPTS[input.kind],
            prompt: promptParts.join('\n'),
            images: [{ bytes: imageBytes, mediaType }],
          }),
          timeoutMs,
        )
        const text = result?.text?.trim().slice(0, MAX_DESCRIPTION_CHARS)
        if (!text) return undefined
        if (kv) await kv.set(key, text, CACHE_TTL_SECONDS).catch(() => {})
        return text
      } catch {
        return undefined
      }
    })().finally(() => {
      inflight.delete(key)
    })

    inflight.set(key, work)
    return work
  }

  return { describe }
}
