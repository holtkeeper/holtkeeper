/** A Markdown heading of a rules file. */
export interface Section {
  heading: string
  /** 1-based line number. */
  line: number
  level: number
}

const normalize = (text: string) =>
  text.replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** The headings of `text` in order, skipping fenced code blocks. */
export function sectionsOf(text: string): Section[] {
  const sections: Section[] = []
  let fence = false
  text.split('\n').forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) return
    const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line.trim())
    if (match?.[1] && match[2]) {
      sections.push({ heading: match[2], line: index + 1, level: match[1].length })
    }
  })
  return sections
}

const plain = (text: string) => text.replace(/`/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

const bulletLine = (text: string, section: Section, item: string): number | undefined => {
  const lines = text.split('\n')
  const wanted = plain(item)
  for (let index = section.line; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const heading = /^(#{1,6})\s/.exec(line.trim())
    if (heading?.[1] && heading[1].length <= section.level) break
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
    if (bullet?.[1] && plain(bullet[1]).startsWith(wanted)) return index + 1
  }
  return undefined
}

/**
 * The 1-based line of the heading named `section` in `text`, compared without case, Markdown
 * emphasis or extra spaces; a heading that contains the name is the fallback. `Paths › glob`
 * (or `Paths > glob`) finds the bullet of that glob under the heading.
 */
export function lineOfSection(text: string, section: string): number | undefined {
  const [head = '', ...rest] = section.split(/\s*[›>]\s*/)
  const wanted = normalize(head)
  if (!wanted) return undefined
  const sections = sectionsOf(text)
  const found =
    sections.find((item) => normalize(item.heading) === wanted) ??
    sections.find((item) => normalize(item.heading).includes(wanted))
  if (!found) return undefined
  const item = rest.join(' › ').trim()
  return (item && bulletLine(text, found, item)) || found.line
}

/** The list items of `text` outside code fences, top-level and nested: what "N rules" counts. */
export function countRules(text: string): number {
  let fence = false
  let count = 0
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    if (/^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line)) count++
  }
  return count
}
