import type { IndexedAtlassianChunk } from '@holtkeeper/store'

const TARGET_CHARS = 1400
const MAX_CHARS = 2000
const MAX_EMBED_CHARS = 6000
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/u

export interface ChunkSource {
  title: string
  body: string
  preface?: string
  markdownHeadings: boolean
  maxChunks: number
}

interface Section {
  heading: string
  text: string
}

const splitSections = (body: string, markdownHeadings: boolean): Section[] => {
  if (!markdownHeadings) return [{ heading: '', text: body }]
  const sections: Section[] = []
  const path: string[] = []
  let current: Section = { heading: '', text: '' }
  for (const line of body.split('\n')) {
    const match = HEADING_RE.exec(line)
    if (match) {
      if (current.text.trim()) sections.push(current)
      const level = match[1]!.length
      path.length = Math.min(path.length, level - 1)
      path[level - 1] = match[2]!.trim()
      current = { heading: path.filter(Boolean).join(' / '), text: '' }
    } else {
      current.text += `${line}\n`
    }
  }
  if (current.text.trim()) sections.push(current)
  return sections
}

const hardSplit = (text: string): string[] => {
  const out: string[] = []
  let rest = text
  while (rest.length > MAX_CHARS) {
    const window = rest.slice(0, MAX_CHARS)
    const cut = Math.max(
      window.lastIndexOf('\n'),
      window.lastIndexOf('. '),
      window.lastIndexOf(' '),
      TARGET_CHARS,
    )
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut)
  }
  if (rest.trim()) out.push(rest.trim())
  return out
}

const packParagraphs = (text: string): string[] => {
  const paragraphs = text
    .split(/\n\s*\n/u)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => (p.length > MAX_CHARS ? hardSplit(p) : [p]))
  const out: string[] = []
  let buf = ''
  for (const paragraph of paragraphs) {
    if (buf && buf.length + paragraph.length + 2 > TARGET_CHARS) {
      out.push(buf)
      buf = paragraph
    } else {
      buf = buf ? `${buf}\n\n${paragraph}` : paragraph
    }
  }
  if (buf) out.push(buf)
  return out
}

export function chunkDocument(source: ChunkSource): IndexedAtlassianChunk[] {
  const chunks: IndexedAtlassianChunk[] = []
  for (const section of splitSections(source.body, source.markdownHeadings)) {
    for (const text of packParagraphs(section.text)) {
      chunks.push({ ...(section.heading ? { heading: section.heading } : {}), text })
      if (chunks.length >= source.maxChunks) return chunks
    }
  }
  if (!chunks.length) chunks.push({ text: source.preface?.trim() || source.title })
  return chunks
}

export function chunkEmbeddingText(
  source: Pick<ChunkSource, 'title' | 'preface'>,
  chunk: IndexedAtlassianChunk,
  index: number,
): string {
  const head = chunk.heading ? `${source.title} / ${chunk.heading}` : source.title
  const preface = index === 0 && source.preface ? `${source.preface}\n` : ''
  return `${head}\n${preface}${chunk.text}`.slice(0, MAX_EMBED_CHARS)
}
