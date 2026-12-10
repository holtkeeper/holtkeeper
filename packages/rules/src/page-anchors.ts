import { includeLabel } from './page-resolve.ts'
import { directiveOfLine, type PageNode } from './page.ts'
import { PAGE_LABEL } from './review-rules.ts'
import { lineOfSection, sectionsOf } from './sections.ts'
import { wordCoverage } from './words.ts'

/** Where a suggestion goes: after `afterLine` (1-based; 0 = before the first line). */
export interface SuggestionAnchor {
  afterLine: number
  heading?: string
  /** `rule`: next to the rule it came from; `heading`: the closest section; `end`: end of the page. */
  how: 'rule' | 'heading' | 'end'
}

/** What `anchorSuggestion` reads of a proposal. */
export interface AnchoredProposal {
  key: string
  evidence: readonly { rule?: { source: string; section?: string } }[]
}

const LEGACY_PAGE_LABELS = new Set([PAGE_LABEL, 'REVIEW.md', 'virtual REVIEW.md'])
const MIN_HEADING_OVERLAP = 0.25

const contentLines = (page: string) => {
  const lines = page.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

const sectionEnd = (lines: readonly string[], line: number, level: number) => {
  let last = line
  for (let index = line; index < lines.length; index++) {
    const heading = /^(#{1,6})\s/.exec((lines[index] ?? '').trim())
    if (heading?.[1] && heading[1].length <= level) break
    if (directiveOfLine(lines[index] ?? '')) break
    if ((lines[index] ?? '').trim()) last = index + 1
  }
  return last
}

const lastItem = (lines: readonly string[], line: number, level: number) => {
  let last = line
  for (let index = line; index < lines.length; index++) {
    const text = lines[index] ?? ''
    const heading = /^(#{1,6})\s/.exec(text.trim())
    if (heading?.[1] && heading[1].length <= level) break
    if (directiveOfLine(text)) break
    if (/^\s*(?:[-*+]|\d+[.)])\s+\S/.test(text)) last = index + 1
    else if (last > line && /^\s+\S/.test(text) && index + 1 === last + 1) last = index + 1
  }
  return last
}

/**
 * Where a suggestion belongs on a page (`self` is the page's `forge:path`): next to the rule its
 * evidence cites (the last item of the cited section, or the directive of the cited include),
 * else at the end of the section whose heading and text hold most of its words (at least a
 * quarter), else at the end of the page. Pure.
 */
export function anchorSuggestion(
  page: string,
  nodes: readonly PageNode[],
  proposal: AnchoredProposal,
  self: string,
): SuggestionAnchor {
  const lines = contentLines(page)
  const sections = sectionsOf(page)
  for (const { rule } of proposal.evidence) {
    if (!rule) continue
    if (LEGACY_PAGE_LABELS.has(rule.source) && rule.section) {
      const line = lineOfSection(page, rule.section)
      const section = line ? sections.find((item) => item.line === line) : undefined
      if (line && section)
        return {
          afterLine: lastItem(lines, line, section.level),
          heading: section.heading,
          how: 'rule',
        }
      if (line) return { afterLine: line, how: 'rule' }
    }
    const include = nodes.find(
      (node) => node.kind === 'include' && includeLabel(node.target, self, self) === rule.source,
    )
    if (include) return { afterLine: include.line, how: 'rule' }
  }
  let best: { score: number; line: number; level: number; heading: string } | undefined
  sections.forEach((section, index) => {
    const end = sections[index + 1]?.line ?? lines.length + 1
    const body = lines.slice(section.line - 1, end - 1).join(' ')
    const score = wordCoverage(proposal.key, body)
    if (score >= MIN_HEADING_OVERLAP && (!best || score > best.score))
      best = { score, line: section.line, level: section.level, heading: section.heading }
  })
  if (best)
    return {
      afterLine: sectionEnd(lines, best.line, best.level),
      heading: best.heading,
      how: 'heading',
    }
  return { afterLine: lines.length, how: 'end' }
}
