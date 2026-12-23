import { createHash } from 'node:crypto'

import { transformRasterImage } from '@holtkeeper/figma'

import type { ServerDeps } from '../context.ts'

const CACHE_TTL_SECONDS = 180 * 24 * 60 * 60
const DOWNSCALE_THRESHOLD_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 8000
const MAX_COST_USD = 0.05
const MAX_DESCRIPTION_CHARS = 2400

type VisualDescribeKind = 'jira-attachment' | 'figma-preview' | 'confluence-image'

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
    '- If the image depicts a state machine, flowchart, sequence/architecture diagram, or table, reproduce it as a fenced mermaid block (with all nodes, edges, conditions, and transitions) or Markdown table.',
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
  'confluence-image': [
    'You convert an image embedded in a Confluence page into text, for search indexing and for agents that cannot view images.',
    'Write plain Markdown without preamble. Start with one sentence naming what the image is (state machine, flowchart, sequence or architecture diagram, table, chart, screenshot, photo).',
    '- State machines, flowcharts, sequence and architecture diagrams: reproduce them as a fenced mermaid block (stateDiagram-v2, flowchart TD or sequenceDiagram) with every node, edge, condition and label copied verbatim, then list each transition as a bullet like `A -> B: label`.',
    '- Tables and forms: reproduce them as a Markdown table.',
    '- Charts: axes, series, units and key values.',
    '- Screenshots: name the screen and transcribe visible text, numbers, errors and states verbatim.',
    'Keep the original language of all visible text. Never invent anything that is not visible; mark unreadable parts as [unreadable].',
  ].join('\n'),
}

const MAX_CHARS: Record<VisualDescribeKind, number> = {
  'jira-attachment': MAX_DESCRIPTION_CHARS,
  'figma-preview': MAX_DESCRIPTION_CHARS,
  'confluence-image': 8000,
}

const PROMPT_LEADS: Record<VisualDescribeKind, string> = {
  'jira-attachment': 'Describe this Jira image attachment for a coding agent.',
  'figma-preview': 'Describe this Figma design preview for a coding agent.',
  'confluence-image': 'Convert this Confluence page image into text.',
}

const TASK_KINDS: Record<VisualDescribeKind, string> = {
  'jira-attachment': 'vision-jira',
  'figma-preview': 'vision-figma',
  'confluence-image': 'vision-confluence',
}

const TARGET_PATHS: Record<VisualDescribeKind, string> = {
  'jira-attachment': 'jira-vision',
  'figma-preview': 'figma-vision',
  'confluence-image': 'confluence-vision',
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

export function createVisualDescriber(
  deps: Pick<ServerDeps, 'agentFor' | 'automaticAgentFor' | 'askAgentFor' | 'store'>,
  options: { automatic?: boolean } = {},
) {
  const inflight = new Map<string, Promise<string | undefined>>()

  const describe = async (input: VisualDescribeInput): Promise<string | undefined> => {
    if (input.bytes.byteLength === 0) return undefined
    const key = digestKey(input.kind, input.bytes)
    const kv = deps.store.kv
    const cached = kv ? await kv.get(key).catch(() => undefined) : undefined
    if (typeof cached === 'string' && cached.trim()) return cached.trim()
    if (input.cacheOnly || (!deps.agentFor && !deps.automaticAgentFor && !deps.askAgentFor)) {
      return undefined
    }

    const existing = inflight.get(key)
    if (existing) return existing

    const work = (async (): Promise<string | undefined> => {
      try {
        const target = { forge: 'mcp', path: TARGET_PATHS[input.kind] }
        const subject = [input.context, input.label].filter(Boolean).join(' · ') || undefined
        const agent = deps.askAgentFor
          ? await deps.askAgentFor(target, {
              interactive: !options.automatic,
              ...(options.automatic && { actor: 'agent:vision' }),
              ...(subject && { subject }),
            })
          : options.automatic && deps.automaticAgentFor
            ? await deps.automaticAgentFor(target, 'agent:vision')
            : await deps.agentFor?.(target)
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
          PROMPT_LEADS[input.kind],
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
            taskKind: TASK_KINDS[input.kind],
            system: SYSTEM_PROMPTS[input.kind],
            prompt: promptParts.join('\n'),
            images: [{ bytes: imageBytes, mediaType }],
          }),
          timeoutMs,
        )
        const text = result?.text?.trim().slice(0, MAX_CHARS[input.kind])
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
