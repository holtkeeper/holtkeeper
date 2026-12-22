export interface ParsedFigmaUrl {
  url: string
  fileKey: string
  nodeId?: string
  kind: 'design' | 'file' | 'proto' | 'board' | 'slides' | 'unknown'
  branchKey?: string
  title?: string
}

export interface FigmaScopeRef {
  kind: 'team' | 'project'
  id: string
}

const FIGMA_HOSTS = new Set(['figma.com', 'www.figma.com'])
const URL_IN_TEXT = /https?:\/\/(?:www\.)?figma\.com\/[^\s<>"'`)\]]+/gi

function isFigmaUrlKind(value: string): value is ParsedFigmaUrl['kind'] {
  return (
    value === 'design' ||
    value === 'file' ||
    value === 'proto' ||
    value === 'board' ||
    value === 'slides'
  )
}

export function normalizeNodeId(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  const decoded = (() => {
    try {
      return decodeURIComponent(trimmed)
    } catch {
      return trimmed
    }
  })()
  if (!decoded) return undefined
  if (decoded.includes(':')) return decoded
  return decoded.replace(/-/g, ':')
}

export function formatNodeIdForUrl(nodeId: string): string {
  return nodeId.replace(/:/g, '-')
}

export function figmaNodeUrl(fileKey: string, nodeId?: string, title?: string): string {
  const slug = title
    ? `/${encodeURIComponent(
        title
          .trim()
          .replace(/\s+/g, '-')
          .replace(/[^a-zA-Z0-9._-]/g, '')
          .slice(0, 80) || 'Design',
      )}`
    : ''
  const base = `https://www.figma.com/design/${encodeURIComponent(fileKey)}${slug}`
  return nodeId ? `${base}?node-id=${encodeURIComponent(formatNodeIdForUrl(nodeId))}` : base
}

export function parseFigmaTeamId(input: string): string | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) return trimmed
  if (/^team:\d+$/i.test(trimmed)) return trimmed.slice(5)
  try {
    const parsed = new URL(trimmed)
    if (!FIGMA_HOSTS.has(parsed.hostname.toLowerCase())) return undefined
    const segments = parsed.pathname.split('/').filter(Boolean)
    const teamIdx = segments.indexOf('team')
    const candidate = teamIdx >= 0 ? segments[teamIdx + 1] : undefined
    if (candidate && /^\d+$/.test(candidate)) return candidate
  } catch {
    return undefined
  }
  return undefined
}

export function parseFigmaProjectId(input: string): string | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  if (/^project:\d+$/i.test(trimmed)) return trimmed.slice(8)
  try {
    const parsed = new URL(trimmed)
    if (!FIGMA_HOSTS.has(parsed.hostname.toLowerCase())) return undefined
    const segments = parsed.pathname.split('/').filter(Boolean)
    const projIdx = segments.indexOf('project')
    const candidate = projIdx >= 0 ? segments[projIdx + 1] : undefined
    if (candidate && /^\d+$/.test(candidate)) return candidate
  } catch {
    return undefined
  }
  return undefined
}

export function parseFigmaScopeRef(input: string): FigmaScopeRef | undefined {
  const projectId = parseFigmaProjectId(input)
  if (projectId) return { kind: 'project', id: projectId }
  const teamId = parseFigmaTeamId(input)
  if (teamId) return { kind: 'team', id: teamId }
  return undefined
}

export function parseFigmaUrl(input: string): ParsedFigmaUrl | undefined {
  const trimmed = input.trim().replace(/[.,;:!?]+$/, '')
  if (!trimmed) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (!FIGMA_HOSTS.has(parsed.hostname.toLowerCase())) return undefined
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return undefined

  const head = segments[0]!.toLowerCase()
  if (!isFigmaUrlKind(head)) return undefined

  let fileKey = segments[1]!
  let branchKey: string | undefined
  let titleSegment: string | undefined

  if (segments[2]?.toLowerCase() === 'branch' && segments[3]) {
    branchKey = segments[3]
    fileKey = branchKey
    titleSegment = segments[4]
  } else {
    titleSegment = segments[2]
  }

  if (!fileKey || !/^[a-zA-Z0-9_-]{4,64}$/.test(fileKey)) return undefined

  const nodeId = normalizeNodeId(
    parsed.searchParams.get('node-id') ?? parsed.searchParams.get('node_id') ?? undefined,
  )
  const title = titleSegment
    ? (() => {
        try {
          return decodeURIComponent(titleSegment).replace(/-/g, ' ').trim() || undefined
        } catch {
          return titleSegment.replace(/-/g, ' ').trim() || undefined
        }
      })()
    : undefined

  return {
    url: parsed.href,
    fileKey,
    ...(nodeId ? { nodeId } : {}),
    kind: head,
    ...(branchKey ? { branchKey } : {}),
    ...(title ? { title } : {}),
  }
}

export function extractFigmaUrls(text: string): ParsedFigmaUrl[] {
  if (!text) return []
  const matches = text.match(URL_IN_TEXT) ?? []
  const seen = new Set<string>()
  const out: ParsedFigmaUrl[] = []
  for (const raw of matches) {
    const parsed = parseFigmaUrl(raw)
    if (!parsed) continue
    const dedupKey = `${parsed.fileKey}::${parsed.nodeId ?? ''}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    out.push(parsed)
  }
  return out
}
