import { describe, expect, test } from 'bun:test'

import {
  computePage,
  directiveOf,
  includeKey,
  normalizePageText,
  type IncludeTarget,
  pageProblems,
  parseRulesPage,
  printRulesPage,
} from './page.ts'

const self = 'gitlab:shapes/widget-shop'

const fixtures = [
  '',
  '\n',
  '@@defaults',
  '@@defaults\n',
  '@@defaults\n@./REVIEW.md\n',
  '# Rules\n\n@@defaults\n\n- Keep widgets small.\n@gitlab:shapes/widget-core//REVIEW.md\n',
  '```\n@./inside-fence.md\n```\n@./after.md',
  '~~~md\n@@defaults\n~~~\n',
  '@@defaults\r\n@./REVIEW.md\r\ntext\r\n',
  '    @./indented-code.md\n',
  '- @./list-item.md\n> @./quote.md\n',
  '\\@./escaped.md\n@REVIEW.md\n@ada\n@holtkeeper-bot review\n',
  '@./docs/my guide: part 1.md\n@gitlab:shapes/widget-core//docs/ünïcode file.md\n',
  '@gitlab:shapes/widget-core\n\n\n@@image-checks   \n',
]

describe('parseRulesPage', () => {
  test('print(parse(t)) === t on fixtures', () => {
    for (const text of fixtures) expect(printRulesPage(parseRulesPage(text))).toBe(text)
  })

  test('print(parse(t)) === t on random pages', () => {
    const pieces = [
      '@@defaults',
      '@./a.md',
      '```',
      '~~~',
      'text',
      '',
      '  @@image-checks',
      '\r',
      '@x:y/z',
      '    @./b',
    ]
    let seed = 7
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      return seed / 2 ** 31
    }
    for (let round = 0; round < 300; round++) {
      const lines = Array.from(
        { length: Math.floor(random() * 12) },
        () => pieces[Math.floor(random() * pieces.length)],
      )
      const text = lines.join(random() > 0.5 ? '\n' : '\r\n') + (random() > 0.5 ? '\n' : '')
      expect(printRulesPage(parseRulesPage(text))).toBe(text)
    }
  })

  test('recognises directives only as whole lines outside fences', () => {
    const nodes = parseRulesPage(fixtures[5] ?? '')
    expect(nodes.map((node) => node.kind)).toEqual(['text', 'block', 'text', 'include', 'text'])
    expect(nodes[1]).toMatchObject({ kind: 'block', id: 'defaults', line: 3 })
    expect(nodes[3]).toMatchObject({
      kind: 'include',
      line: 6,
      target: { kind: 'remote', repo: 'gitlab:shapes/widget-core', path: 'REVIEW.md' },
    })
    for (const index of [6, 7, 9, 10, 11])
      expect(
        parseRulesPage(fixtures[index] ?? '')
          .filter((node) => node.kind !== 'text')
          .flatMap((node) => ('raw' in node ? [node.raw] : [])),
      ).toEqual(index === 6 ? ['@./after.md'] : [])
  })

  test('text after a directive starts on the next line', () => {
    const nodes = parseRulesPage('@@defaults\n- one\n')
    expect(nodes[1]).toEqual({ kind: 'text', text: '\n- one\n', line: 2 })
  })

  test('directiveOf round-trips every target', () => {
    const targets: (IncludeTarget | { block: 'defaults' | 'image-checks' })[] = [
      { block: 'defaults' },
      { block: 'image-checks' },
      { kind: 'local', path: 'REVIEW.md' },
      { kind: 'local', path: 'docs/a b: c.md' },
      { kind: 'remote', repo: 'gitlab:shapes/widget-core', path: 'web/ünï/REVIEW.md' },
      { kind: 'page', repo: 'gitlab:shapes/widget-core' },
    ]
    for (const target of targets) {
      const node = parseRulesPage(directiveOf(target)).at(0)
      if ('block' in target) expect(node).toMatchObject({ kind: 'block', id: target.block })
      else expect(node).toMatchObject({ kind: 'include', target })
    }
  })
})

describe('includeKey and pageProblems', () => {
  test('keys resolve local paths against the page repository', () => {
    expect(includeKey({ kind: 'local', path: 'REVIEW.md' }, self)).toBe(`${self}//REVIEW.md`)
    expect(includeKey({ kind: 'page', repo: 'gitlab:shapes/widget-core' }, self)).toBe(
      'gitlab:shapes/widget-core',
    )
  })

  test('reports duplicates, bad paths and self references', () => {
    const page = [
      '@@defaults',
      '@@defaults',
      '@./../outside.md',
      '@.//abs.md',
      `@${self}//REVIEW.md`,
      `@${self}`,
      '@./REVIEW.md',
      '@./REVIEW.md',
    ].join('\n')
    expect(pageProblems(parseRulesPage(page), self).map((problem) => problem.line)).toEqual([
      2, 3, 4, 5, 6, 7, 8,
    ])
  })

  test('limits directives', () => {
    const page = Array.from({ length: 31 }, (_, index) => `@./f${index}.md`).join('\n')
    expect(pageProblems(parseRulesPage(page), self)).toEqual([
      { line: 31, message: 'A page holds at most 30 includes and blocks.' },
    ])
  })
})

describe('computePage', () => {
  const links = [
    {
      source: { repo: 'gitlab:shapes/widget-core', kind: 'virtual' as const },
      createdAt: '2026-01-01',
    },
    {
      source: { repo: 'gitlab:shapes/widget-core', kind: 'file' as const, path: 'docs/b.md' },
      createdAt: '2026-03-01',
    },
    {
      source: { repo: 'gitlab:shapes/widget-base', kind: 'file' as const, path: 'REVIEW.md' },
      createdAt: '2026-02-01',
    },
  ]

  test('root REVIEW.md, links at the end', () => {
    expect(computePage({ self, repoFiles: [{ path: 'REVIEW.md' }], links })).toBe(
      [
        '@@defaults',
        '',
        '@./REVIEW.md',
        '',
        '@gitlab:shapes/widget-base//REVIEW.md',
        '@gitlab:shapes/widget-core//docs/b.md',
        '@gitlab:shapes/widget-core',
        '',
        '@@image-checks',
        '',
      ].join('\n'),
    )
  })

  test('virtual text when it replaced the root or there is no root', () => {
    const virtual = { text: '\n- Keep widgets small.\n', useVirtual: true }
    expect(computePage({ self, repoFiles: [{ path: 'REVIEW.md' }], virtual, links: [] })).toBe(
      '@@defaults\n\n- Keep widgets small.\n\n@@image-checks\n',
    )
    expect(
      computePage({ self, repoFiles: [], virtual: { ...virtual, useVirtual: false }, links: [] }),
    ).toBe('@@defaults\n\n- Keep widgets small.\n\n@@image-checks\n')
  })

  test('an unused virtual text is not copied', () => {
    const virtual = { text: '- Old.', useVirtual: false }
    expect(computePage({ self, repoFiles: [{ path: 'REVIEW.md' }], virtual, links: [] })).toBe(
      '@@defaults\n\n@./REVIEW.md\n\n@@image-checks\n',
    )
  })

  test('nothing at all', () => {
    expect(computePage({ self, repoFiles: [], links: [] })).toBe('@@defaults\n\n@@image-checks\n')
  })
})

test('normalizePageText', () => {
  expect(normalizePageText('a\r\nb\n\n\n')).toBe('a\nb\n')
  expect(normalizePageText('  \n')).toBe('')
})
