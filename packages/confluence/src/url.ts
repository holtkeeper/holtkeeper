export type ConfluenceUrlKind = 'page' | 'blog' | 'tiny' | 'display' | 'space'

export interface ParsedConfluenceUrl {
  url: string
  host: string
  kind: ConfluenceUrlKind
  pageId?: string
  tinyCode?: string
  spaceKey?: string
  titleHint?: string
  anchor?: string
}

const decodeSegment = (raw: string): string => {
  const spaced = raw.replaceAll('+', ' ')
  try {
    return decodeURIComponent(spaced).trim()
  } catch {
    return spaced.trim()
  }
}

export function decodeTinyLinkPageId(code: string): string | undefined {
  const clean = code.trim()
  if (!/^[A-Za-z0-9_-]{2,24}$/u.test(clean)) return undefined
  let b64 = clean.replaceAll('-', '/').replaceAll('_', '+')
  while (b64.length % 4 !== 0) b64 += '='
  let bytes: Uint8Array
  try {
    bytes = Buffer.from(b64, 'base64')
  } catch {
    return undefined
  }
  if (!bytes.length || bytes.length > 8) return undefined
  let value = 0n
  for (let i = 0; i < bytes.length; i += 1) {
    value += BigInt(bytes[i]!) << BigInt(i * 8)
  }
  if (value <= 0n) return undefined
  return value.toString()
}

export function parseConfluenceUrl(
  raw: string,
  expectedHost?: string,
): ParsedConfluenceUrl | undefined {
  const trimmed = raw.trim()
  if (!trimmed || !URL.canParse(trimmed)) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  const host = parsed.host.toLowerCase()
  const path = parsed.pathname
  const looksConfluence =
    /\/wiki\//iu.test(path) ||
    /\/confluence\//iu.test(path) ||
    /\/pages\/viewpage\.action$/iu.test(path) ||
    /\/display\/[^/]+\/[^/]+/iu.test(path) ||
    /\/spaces\/[^/]+\/pages\/\d+/iu.test(path)

  if (expectedHost) {
    const cleanHost = expectedHost.toLowerCase()
    if (cleanHost !== 'api.atlassian.com' && host !== cleanHost) return undefined
    if (!looksConfluence && !/\/x\/[A-Za-z0-9_-]+$/u.test(path)) return undefined
  } else if (!looksConfluence) {
    return undefined
  }

  const anchor = parsed.hash ? decodeSegment(parsed.hash.slice(1)) : undefined
  const base = {
    url: parsed.href,
    host,
    ...(anchor ? { anchor } : {}),
  }

  const cloudPage = /\/spaces\/([^/?#]+)\/pages\/(?:edit-v2\/)?(\d+)(?:\/([^/?#]+))?/iu.exec(path)
  if (cloudPage) {
    const spaceKey = decodeSegment(cloudPage[1]!)
    const titleHint = cloudPage[3] ? decodeSegment(cloudPage[3]) : undefined
    return {
      ...base,
      kind: 'page',
      spaceKey,
      pageId: cloudPage[2]!,
      ...(titleHint ? { titleHint } : {}),
    }
  }

  const genericPage = /\/pages\/(?:[a-z][a-z0-9-]*\/)*(\d+)(?:\/([^/?#]+))?/iu.exec(path)
  if (genericPage) {
    const titleHint = genericPage[2] ? decodeSegment(genericPage[2]) : undefined
    return {
      ...base,
      kind: 'page',
      pageId: genericPage[1]!,
      ...(titleHint ? { titleHint } : {}),
    }
  }

  const blog = /\/spaces\/([^/?#]+)\/blog\/\d{4}\/\d{2}\/\d{2}\/(\d+)(?:\/([^/?#]+))?/iu.exec(path)
  if (blog) {
    const spaceKey = decodeSegment(blog[1]!)
    const titleHint = blog[3] ? decodeSegment(blog[3]) : undefined
    return {
      ...base,
      kind: 'blog',
      spaceKey,
      pageId: blog[2]!,
      ...(titleHint ? { titleHint } : {}),
    }
  }

  if (/\/pages\/viewpage\.action$/iu.test(path)) {
    const pageId = parsed.searchParams.get('pageId')
    if (pageId && /^\d+$/u.test(pageId)) {
      return { ...base, kind: 'page', pageId }
    }
    const spaceKey = parsed.searchParams.get('spaceKey')?.trim()
    const title = parsed.searchParams.get('title')?.trim()
    if (spaceKey && title) {
      return { ...base, kind: 'display', spaceKey, titleHint: decodeSegment(title) }
    }
  }

  const tiny = /\/(?:wiki\/|confluence\/)?x\/([A-Za-z0-9_-]{3,24})(?:\/|$)/u.exec(path)
  if (tiny) {
    return { ...base, kind: 'tiny', tinyCode: tiny[1]! }
  }

  const display = /\/(?:wiki\/|confluence\/)?display\/([^/?#]+)\/([^/?#]+)/iu.exec(path)
  if (display) {
    return {
      ...base,
      kind: 'display',
      spaceKey: decodeSegment(display[1]!),
      titleHint: decodeSegment(display[2]!),
    }
  }

  const space = /\/spaces\/([^/?#]+)(?:\/overview)?\/?$/iu.exec(path)
  if (space) {
    return { ...base, kind: 'space', spaceKey: decodeSegment(space[1]!) }
  }

  return undefined
}

const URL_MATCH = /https?:\/\/[^\s<>()"'\]]+/giu

export function extractConfluenceUrls(text: string, expectedHost?: string): ParsedConfluenceUrl[] {
  const seen = new Set<string>()
  const out: ParsedConfluenceUrl[] = []
  for (const match of text.matchAll(URL_MATCH)) {
    const raw = match[0].replace(/[.,;:!?]+$/u, '')
    const parsed = parseConfluenceUrl(raw, expectedHost)
    if (!parsed) continue
    const key = parsed.pageId
      ? `id:${parsed.pageId}:${parsed.anchor ?? ''}`
      : parsed.tinyCode
        ? `tiny:${parsed.tinyCode}:${parsed.anchor ?? ''}`
        : `url:${parsed.url}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(parsed)
  }
  return out
}
