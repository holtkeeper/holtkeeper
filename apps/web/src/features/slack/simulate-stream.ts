import type { SlackOpsProgressEvent, SlackOpsSimulateResult } from '@holtkeeper/api'

export interface SseFrame {
  event: string
  data: string
}

export function parseSseFrames(chunkBuffer: string): { events: SseFrame[]; rest: string } {
  const normalized = chunkBuffer.replaceAll('\r\n', '\n')
  const parts = normalized.split('\n\n')
  const rest = parts.pop() ?? ''
  const events: SseFrame[] = []
  for (const part of parts) {
    if (!part.trim()) continue
    let event = 'message'
    const dataLines: string[] = []
    for (const line of part.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length > 0) events.push({ event, data: dataLines.join('\n') })
  }
  return { events, rest }
}

export async function streamSimulateSlackOps(options: {
  channelId: string
  text: string
  signal?: AbortSignal
  onProgress: (event: SlackOpsProgressEvent) => void
}): Promise<SlackOpsSimulateResult> {
  const response = await fetch('/api/slack/ops/simulate/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      accept: 'text/event-stream',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ channelId: options.channelId, text: options.text }),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined)
    throw new Error(
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : response.statusText || `Simulation failed with ${response.status}`,
    )
  }
  if (!response.body) throw new Error('Simulation stream returned an empty response')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finalResult: SlackOpsSimulateResult | undefined

  const handleFrame = (frame: SseFrame) => {
    const payload: unknown = JSON.parse(frame.data)
    if (frame.event === 'progress') {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      options.onProgress(payload as SlackOpsProgressEvent)
    } else if (frame.event === 'error') {
      const msg =
        payload &&
        typeof payload === 'object' &&
        'error' in payload &&
        typeof payload.error === 'string'
          ? payload.error
          : 'Simulation failed'
      throw new Error(msg)
    } else if (frame.event === 'result') {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      finalResult = payload as SlackOpsSimulateResult
    }
  }

  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- sequential SSE stream reads
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parsed = parseSseFrames(buffer)
    buffer = parsed.rest
    for (const frame of parsed.events) handleFrame(frame)
  }
  buffer += decoder.decode()
  if (buffer.trim()) {
    for (const frame of parseSseFrames(`${buffer}\n\n`).events) handleFrame(frame)
  }
  if (!finalResult) throw new Error('Simulation stream ended without a result')
  return finalResult
}

export type MrkdwnInlineToken =
  | { kind: 'text' | 'bold' | 'italic' | 'code'; text: string }
  | { kind: 'link'; url: string; label: string }

const INLINE_PATTERN =
  /(`[^`\n]+`)|(<(https?:\/\/[^|>\s]+)(?:\|([^>]+))?>)|(\*[^*\n]+\*)|(_[^_\n]+_)/gu

export function tokenizeSlackInline(line: string): MrkdwnInlineToken[] {
  const tokens: MrkdwnInlineToken[] = []
  let lastIndex = 0
  for (const match of line.matchAll(INLINE_PATTERN)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) tokens.push({ kind: 'text', text: line.slice(lastIndex, idx) })
    const raw = match[0]
    if (match[1]) {
      tokens.push({ kind: 'code', text: raw.slice(1, -1) })
    } else if (match[2] && match[3]) {
      tokens.push({ kind: 'link', url: match[3], label: match[4] ?? match[3] })
    } else if (match[5]) {
      tokens.push({ kind: 'bold', text: raw.slice(1, -1) })
    } else if (match[6]) {
      tokens.push({ kind: 'italic', text: raw.slice(1, -1) })
    }
    lastIndex = idx + raw.length
  }
  if (lastIndex < line.length) tokens.push({ kind: 'text', text: line.slice(lastIndex) })
  return tokens
}
