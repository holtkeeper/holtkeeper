import {
  type IncludeTarget,
  type PageBlockId,
  folderOf,
  isReviewMdPath,
  isRuleFilePath,
  parseRulesPage,
} from '@holtkeeper/rules'

/** A directive line of the page text: its offsets (the line without its line break) and target. */
export interface DirectiveRange {
  from: number
  to: number
  /** 1-based. */
  line: number
  raw: string
  target: IncludeTarget | { block: PageBlockId }
}

/** Every include and block line of `text`, in order, with the offsets the editor decorates. */
export function directiveRanges(text: string): DirectiveRange[] {
  const ranges: DirectiveRange[] = []
  let offset = 0
  for (const node of parseRulesPage(text)) {
    if (node.kind === 'text') {
      offset += node.text.length
      continue
    }
    const raw = node.raw.endsWith('\r') ? node.raw.slice(0, -1) : node.raw
    ranges.push({
      from: offset,
      to: offset + raw.length,
      line: node.line,
      raw,
      target: node.kind === 'block' ? { block: node.id } : node.target,
    })
    offset += node.raw.length
  }
  return ranges
}

/** Offset of the end of 1-based `line` (its last character, before the line break); 0 for line 0. */
export function lineEndOffset(text: string, line: number): number {
  if (line <= 0) return 0
  let offset = 0
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', offset)
    if (next === -1) return text.length
    offset = next + 1
  }
  const end = text.indexOf('\n', offset)
  return end === -1 ? text.length : end
}

/** One text change: replace `from..to` with `insert`, then put the cursor at `cursor`. */
export interface PlacedChange {
  from: number
  to: number
  insert: string
  cursor: number
}

/**
 * The change that puts `directive` where `from..to` (the typed `@` and query) is: on its own line,
 * breaking the line before it when text precedes it and after it when text follows. The cursor
 * ends at the start of the next line, which is added at the end of the page.
 */
export function placeDirective(
  text: string,
  from: number,
  to: number,
  directive: string,
): PlacedChange {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1
  const newline = text.indexOf('\n', to)
  const lineEnd = newline === -1 ? text.length : newline
  const before = text.slice(lineStart, from)
  const after = text.slice(to, lineEnd)
  const prefix = before.trim() ? '\n' : ''
  const replaceFrom = lineStart + before.trimEnd().length
  if (after.trim()) {
    const end = to + (after.length - after.trimStart().length)
    const insert = `${prefix}${directive}\n`
    return { from: replaceFrom, to: end, insert, cursor: replaceFrom + insert.length }
  }
  const insert = `${prefix}${directive}${newline === -1 ? '\n' : ''}`
  return {
    from: replaceFrom,
    to: lineEnd,
    insert,
    cursor: replaceFrom + insert.length + (newline === -1 ? 0 : 1),
  }
}

/** Whether a typed `@` after `before` (the line's text up to it) opens the include picker. */
export const opensPicker = (before: string): boolean => before === '' || /\s$/.test(before)

/** The change that accepts a suggestion: `insert` on a new line after 1-based `afterLine`. */
export function suggestionChange(
  text: string,
  afterLine: number,
  insert: string,
): { from: number; insert: string } {
  if (afterLine <= 0) return { from: 0, insert: `${insert}\n` }
  return { from: lineEndOffset(text, afterLine), insert: `\n${insert}` }
}

/** What kind of file an include of this repository reads, from its path alone. */
export type LocalKind = 'review' | 'nested-review' | 'context' | 'doc'

/** The kind of a local include from its path: root or nested REVIEW.md, a context file, a doc. */
export function localKindOf(path: string): LocalKind {
  if (isReviewMdPath(path)) return path.includes('/') ? 'nested-review' : 'review'
  return isRuleFilePath(path) ? 'context' : 'doc'
}

/** The folder glob a nested REVIEW.md applies to, e.g. `web/gallery/**`. */
export const appliesToOf = (path: string): string => `${folderOf(path)}/**`
