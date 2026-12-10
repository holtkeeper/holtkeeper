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

const SPECIAL_SECTIONS = new Set(['paths', 'ignore'])

/**
 * What a rules file holds, for a short line about it: `rules` counts its bullet items (outside
 * fenced code and the `Paths` and `Ignore` sections), or its headings when it has no bullets;
 * `topics` are up to 4 headings of its top topic level (the first level below a single title),
 * lowercased, `Paths` and `Ignore` left out.
 */
export function rulesSummaryOf(text: string): { rules: number; topics: string[] } {
  const sections = sectionsOf(text)
  const lines = text.split('\n')
  let fence = false
  let special = false
  let bullets = 0
  lines.forEach((line) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) return
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line.trim())
    if (heading?.[2]) {
      special = SPECIAL_SECTIONS.has(normalize(heading[2]))
      return
    }
    if (!special && /^[-*+]\s+\S/.test(line)) bullets += 1
  })
  const levels = sections.map((section) => section.level)
  const top = Math.min(...levels)
  const titled = levels.filter((level) => level === top).length === 1 && levels.some((l) => l > top)
  const topicLevel = titled ? Math.min(...levels.filter((level) => level > top)) : top
  const topics = sections
    .filter((section) => section.level === topicLevel)
    .map((section) => section.heading.replace(/[`*_]/g, '').trim())
    .filter((heading) => heading && !SPECIAL_SECTIONS.has(heading.toLowerCase()))
  const counted = sections.filter((section) => !SPECIAL_SECTIONS.has(normalize(section.heading)))
  return {
    rules: bullets || counted.length,
    topics: topics.slice(0, 4).map((topic) => topic.toLowerCase()),
  }
}

/**
 * The heading path of the section named `section` in `text`, from its top-level parent down to it
 * (`["Images", "First paint loads at most one row"]`), matched like `lineOfSection`; a title
 * heading above every other one is left out. `undefined` when no heading matches.
 */
export function headingPathOf(text: string, section: string): string[] | undefined {
  const wanted = normalize(section.split(/\s*[›>]\s*/).at(-1) ?? '')
  if (!wanted) return undefined
  const sections = sectionsOf(text)
  const exact = sections.findIndex((item) => normalize(item.heading) === wanted)
  const index =
    exact >= 0 ? exact : sections.findIndex((item) => normalize(item.heading).includes(wanted))
  const found = sections[index]
  if (!found) return undefined
  const top = Math.min(...sections.map((item) => item.level))
  const titled = sections.filter((item) => item.level === top).length === 1
  const path = [found.heading]
  let level = found.level
  for (let at = index - 1; at >= 0; at -= 1) {
    const item = sections[at]
    if (!item || item.level >= level) continue
    if (titled && item.level === top) break
    path.unshift(item.heading)
    level = item.level
  }
  return path.map((heading) => heading.replace(/[`*_]/g, '').trim())
}

/** The body of the `<rules source="label">` block of a resolved rules prompt, or `undefined`. */
export function rulesBlockOf(prompt: string, label: string): string | undefined {
  const attr = label.replaceAll('"', "'")
  const open = prompt.indexOf(`<rules source="${attr}"`)
  if (open < 0) return undefined
  const start = prompt.indexOf('>\n', open)
  const end = prompt.indexOf('\n</rules>', start)
  return start < 0 || end < 0 ? undefined : prompt.slice(start + 2, end)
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
