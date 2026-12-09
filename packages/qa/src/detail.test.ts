import { describe, expect, test } from 'bun:test'

import type { DiffFile } from '@holtkeeper/forge'

import { changeDetail, diffExcerpt } from './detail.ts'

const file = (path: string, diff: string, extra: Partial<DiffFile> = {}): DiffFile => ({
  oldPath: path,
  newPath: path,
  status: 'modified',
  diff,
  ...extra,
})

describe('changeDetail', () => {
  test('counts lines per file', () => {
    const detail = changeDetail([
      file('src/Panel.tsx', '@@\n+<a data-testid="open">\n-old\n+new'),
      file('logo.png', '', { binary: true, status: 'added' }),
      file('src/New.tsx', '@@\n+x', { oldPath: 'src/Old.tsx', status: 'renamed' }),
    ])
    expect(detail.files).toEqual([
      { path: 'src/Panel.tsx', status: 'modified', additions: 2, deletions: 1 },
      { path: 'logo.png', status: 'added', additions: 0, deletions: 0, binary: true },
      {
        path: 'src/New.tsx',
        oldPath: 'src/Old.tsx',
        status: 'renamed',
        additions: 1,
        deletions: 0,
      },
    ])
    expect(detail.partial).toBeUndefined()
  })
})

describe('diffExcerpt', () => {
  test('keeps source diffs within the budget and names the rest', () => {
    const excerpt = diffExcerpt(
      [
        file('src/a.ts', '+a'.repeat(10)),
        file('bun.lock', '+lock'),
        file('src/b.ts', '+b'.repeat(500)),
        file('src/c.ts', '+c'),
      ],
      { budget: 200, perFile: 50 },
    )
    expect(excerpt).toContain('--- modified src/a.ts')
    expect(excerpt).toContain('(cut)')
    expect(excerpt).toContain('--- modified src/c.ts')
    expect(excerpt).toContain('Not shown: bun.lock')
  })
})
