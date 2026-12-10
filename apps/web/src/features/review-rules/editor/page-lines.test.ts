import { describe, expect, test } from 'bun:test'

import {
  appliesToOf,
  directiveRanges,
  lineEndOffset,
  localKindOf,
  opensPicker,
  placeDirective,
  suggestionChange,
} from './page-lines.ts'

const apply = (text: string, change: { from: number; to?: number; insert: string }) =>
  text.slice(0, change.from) + change.insert + text.slice(change.to ?? change.from)

describe('directive ranges', () => {
  test('cover each include and block line without its line break', () => {
    const text =
      '@@defaults\n# Widgets\n\n- Round.\n@./REVIEW.md\n```\n@./ignored.md\n```\n@work:shapes/widget-core//REVIEW.md'
    const ranges = directiveRanges(text)
    expect(ranges.map((range) => [range.line, range.raw])).toEqual([
      [1, '@@defaults'],
      [5, '@./REVIEW.md'],
      [9, '@work:shapes/widget-core//REVIEW.md'],
    ])
    for (const range of ranges) expect(text.slice(range.from, range.to)).toBe(range.raw)
    expect(ranges[0]?.target).toEqual({ block: 'defaults' })
    expect(ranges[2]?.target).toEqual({
      kind: 'remote',
      repo: 'work:shapes/widget-core',
      path: 'REVIEW.md',
    })
  })

  test('leave a carriage return out of the card', () => {
    const text = '# Widgets\r\n@./REVIEW.md\r\n- Round.\r\n'
    const [range] = directiveRanges(text)
    expect(range?.raw).toBe('@./REVIEW.md')
    expect(text.slice(range?.from, range?.to)).toBe('@./REVIEW.md')
  })

  test('bare names and prose stay text', () => {
    expect(directiveRanges('@REVIEW.md\n@widget-bot review\n- @./x.md\n')).toEqual([])
  })
})

describe('placing an include', () => {
  test('replaces a lone @ on its own line and moves to the next line', () => {
    const text = '# Widgets\n@\n- Round.\n'
    const change = placeDirective(text, 10, 11, '@./REVIEW.md')
    const next = apply(text, change)
    expect(next).toBe('# Widgets\n@./REVIEW.md\n- Round.\n')
    expect(next.slice(change.cursor)).toBe('- Round.\n')
  })

  test('breaks the line before it when text precedes the @', () => {
    const text = 'Format prices the way @\n'
    const change = placeDirective(text, 22, 23, '@work:shapes/price-lib//REVIEW.md')
    expect(apply(text, change)).toBe('Format prices the way\n@work:shapes/price-lib//REVIEW.md\n')
  })

  test('breaks the line after it when text follows', () => {
    const text = '@ and more\n'
    const change = placeDirective(text, 0, 1, '@@defaults')
    const next = apply(text, change)
    expect(next).toBe('@@defaults\nand more\n')
    expect(next.slice(change.cursor)).toBe('and more\n')
  })

  test('adds a line at the end of the page', () => {
    const text = '- Round.\n  @'
    const change = placeDirective(text, 11, 12, '@./REVIEW.md')
    const next = apply(text, change)
    expect(next).toBe('- Round.\n@./REVIEW.md\n')
    expect(change.cursor).toBe(next.length)
  })
})

describe('suggestions and lines', () => {
  test('line ends', () => {
    const text = '# A\n- one\n\n- two'
    expect(lineEndOffset(text, 0)).toBe(0)
    expect(lineEndOffset(text, 1)).toBe(3)
    expect(lineEndOffset(text, 2)).toBe(9)
    expect(lineEndOffset(text, 4)).toBe(text.length)
    expect(lineEndOffset(text, 9)).toBe(text.length)
  })

  test('an accepted suggestion goes on its own line after the anchor', () => {
    const text = '# Widgets\n- Round.\n# Colors\n'
    expect(apply(text, suggestionChange(text, 2, '- Even.'))).toBe(
      '# Widgets\n- Round.\n- Even.\n# Colors\n',
    )
    expect(apply(text, suggestionChange(text, 0, '- First.'))).toBe(`- First.\n${text}`)
  })

  test('@ opens the picker at a line start or after a space only', () => {
    expect(opensPicker('')).toBe(true)
    expect(opensPicker('Format prices the way ')).toBe(true)
    expect(opensPicker('ada')).toBe(false)
  })
})

test('local include kinds come from the path', () => {
  expect(localKindOf('REVIEW.md')).toBe('review')
  expect(localKindOf('web/gallery/REVIEW.md')).toBe('nested-review')
  expect(localKindOf('AGENTS.md')).toBe('context')
  expect(localKindOf('docs/widgets.md')).toBe('doc')
  expect(appliesToOf('web/gallery/REVIEW.md')).toBe('web/gallery/**')
})
