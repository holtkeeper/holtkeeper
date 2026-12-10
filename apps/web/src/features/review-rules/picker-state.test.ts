import { describe, expect, test } from 'bun:test'

import type { PickerFilesAnswer, PickerRepoRow, PickerReposAnswer } from '@holtkeeper/api'

import {
  type PickerState,
  initialPickerState,
  jumpOf,
  pickerFileSections,
  pickerJump,
  pickerKey,
  pickerSearchText,
  pickerRepoSections,
  repoRowDetail,
  typedDirective,
} from './picker-state.ts'

const row = (repo: string, extra: Partial<PickerRepoRow> = {}): PickerRepoRow => ({
  repo,
  name: repo.slice(repo.lastIndexOf('/') + 1),
  group: repo.slice(repo.indexOf(':') + 1, repo.lastIndexOf('/')),
  reviewMd: true,
  rules: 3,
  ...extra,
})

const answer: PickerReposAnswer = {
  query: 'pri',
  total: 128,
  matching: 4,
  unchecked: 0,
  this: row('work:shapes/storefront', { fileMatches: ['docs/prices.md'] }),
  usedByTeam: [row('work:shapes/price-lib', { includedIn: 6, rules: 5 })],
  other: [row('work:shapes/backend/price-engine', { rules: 12 })],
  groups: [{ id: 'shapes', count: 4 }],
}

const files: PickerFilesAnswer = {
  repo: 'work:shapes/price-lib',
  name: 'price-lib',
  rules: [
    { path: 'REVIEW.md', kind: 'review', rules: 5, directive: '@work:shapes/price-lib//REVIEW.md' },
    {
      path: 'src/money/REVIEW.md',
      kind: 'nested-review',
      rules: 2,
      appliesTo: 'src/money/**',
      directive: '@work:shapes/price-lib//src/money/REVIEW.md',
    },
    { path: 'AGENTS.md', kind: 'context', directive: '@work:shapes/price-lib//AGENTS.md' },
  ],
  docs: [
    {
      path: 'docs/rounding.md',
      kind: 'doc',
      directive: '@work:shapes/price-lib//docs/rounding.md',
    },
  ],
  page: { stored: true, rules: 4 },
  docsTotal: 1,
}

describe('picker sections', () => {
  test('repositories come in this, used by the team, other matches, then blocks', () => {
    const sections = pickerRepoSections([answer], 'pri', new Set())
    expect(sections.map((section) => [section.id, section.items.map((item) => item.id)])).toEqual([
      ['this', ['repo:work:shapes/storefront']],
      ['used', ['repo:work:shapes/price-lib']],
      ['other', ['repo:work:shapes/backend/price-engine']],
    ])
  })

  test('blocks show on an empty text or when named, marked when already on the page', () => {
    const empty = pickerRepoSections([], '', new Set(['@@defaults']))
    expect(empty.map((section) => section.id)).toEqual(['blocks'])
    expect(
      empty[0]?.items.map((item) => item.kind === 'block' && [item.block, item.onPage]),
    ).toEqual([
      ['defaults', true],
      ['image-checks', false],
    ])
    const named = pickerRepoSections([], '@image', new Set())
    expect(named[0]?.items.map((item) => item.id)).toEqual(['block:image-checks'])
  })

  test('loaded pages of other matches add up', () => {
    const more = { ...answer, this: undefined, usedByTeam: [], other: [row('work:shapes/z')] }
    const sections = pickerRepoSections([answer, more], 'pri', new Set())
    expect(sections.find((section) => section.id === 'other')?.items.length).toBe(2)
  })

  test('row details', () => {
    expect(repoRowDetail(row('work:a/b', { includedIn: 6, rules: 5 }))).toBe(
      'REVIEW.md · 5 rules · included in 6 repositories',
    )
    expect(repoRowDetail(row('work:a/b', { reviewMd: false, docs: 14 }))).toBe(
      'no REVIEW.md · 14 docs',
    )
    expect(repoRowDetail(row('work:a/b', { reviewMd: 'unknown' }))).toBe('checking…')
    expect(repoRowDetail(row('work:a/b', { fileMatches: ['a.md', 'b.md'] }))).toBe(
      '2 files match: a.md, b.md',
    )
  })

  test('files list rules first, then the rules page, then documents', () => {
    const sections = pickerFileSections(files, new Set(['@work:shapes/price-lib//AGENTS.md']))
    expect(sections.map((section) => section.label)).toEqual(['Rules in price-lib', 'Other files'])
    expect(sections[0]?.items.map((item) => [item.path, item.detail, item.onPage])).toEqual([
      ['REVIEW.md', '5 rules', false],
      ['src/money/REVIEW.md', '2 rules · for src/money/**', false],
      ['AGENTS.md', 'background', true],
      ['Rules page', '4 rules · kept in Holtkeeper', false],
    ])
    expect(sections[0]?.items.at(-1)?.directive).toBe('@work:shapes/price-lib')
  })
})

describe('picker keyboard', () => {
  const repos = pickerRepoSections([answer], 'pri', new Set()).flatMap((section) => section.items)
  const fileItems = pickerFileSections(
    files,
    new Set(['@work:shapes/price-lib//AGENTS.md']),
  ).flatMap((section) => section.items)
  const lists = { repos, files: fileItems }
  const press = (
    state: PickerState,
    key: string,
    extra: { shift?: boolean; caretAtEnd?: boolean } = {},
  ) => pickerKey(state, { key, ...extra }, lists)

  test('arrows move within the repositories column and stop at the ends', () => {
    let state = initialPickerState
    state = press(state, 'ArrowUp').state
    expect(state.repoIndex).toBe(0)
    state = press(press(press(state, 'ArrowDown').state, 'ArrowDown').state, 'ArrowDown').state
    expect(state.repoIndex).toBe(2)
  })

  test('→ at the end of the text or Tab opens a repository, ← and Esc go back', () => {
    const second = { ...initialPickerState, repoIndex: 1 }
    expect(press(second, 'ArrowRight').handled).toBe(false)
    const opened = press(second, 'ArrowRight', { caretAtEnd: true }).state
    expect(opened).toEqual({
      column: 'files',
      repoIndex: 1,
      fileIndex: 0,
      open: 'work:shapes/price-lib',
    })
    expect(press(second, 'Tab').state.open).toBe('work:shapes/price-lib')
    expect(press(opened, 'ArrowLeft').state).toEqual({
      column: 'repos',
      repoIndex: 1,
      fileIndex: 0,
    })
    expect(press(opened, 'Escape').state.column).toBe('repos')
  })

  test('a jump opens its repository once; Esc and another repository stick', () => {
    const jumped = pickerJump(initialPickerState, 'work:shapes/price-lib', undefined)
    expect(jumped.state).toMatchObject({ column: 'files', open: 'work:shapes/price-lib' })
    const back = press(jumped.state, 'Escape').state
    expect(pickerJump(back, 'work:shapes/price-lib', jumped.applied).state).toBe(back)
    const other = { ...back, column: 'files' as const, open: 'work:shapes/storefront' }
    expect(pickerJump(other, 'work:shapes/price-lib', jumped.applied).state).toBe(other)
    expect(pickerJump(back, undefined, jumped.applied).applied).toBeUndefined()
    expect(pickerSearchText('@price-lib/')).toBe('price-lib/')
  })

  test('Esc in the repositories column closes the picker', () => {
    expect(press(initialPickerState, 'Escape').effect).toEqual({ kind: 'close' })
  })

  test('Enter opens a repository, then includes the active file', () => {
    const opened = press({ ...initialPickerState, repoIndex: 1 }, 'Enter').state
    expect(opened.column).toBe('files')
    expect(press(opened, 'Enter').effect).toEqual({
      kind: 'include',
      directive: '@work:shapes/price-lib//REVIEW.md',
    })
    const nested = press(opened, 'ArrowDown').state
    expect(press(nested, 'Enter').effect).toEqual({
      kind: 'include',
      directive: '@work:shapes/price-lib//src/money/REVIEW.md',
    })
  })

  test('a file already on the page is not included again', () => {
    const onAgents = {
      column: 'files' as const,
      repoIndex: 1,
      fileIndex: 2,
      open: 'work:shapes/price-lib',
    }
    expect(press(onAgents, 'Enter')).toEqual({ state: onAgents, handled: true })
  })

  test('Shift+Enter includes the rules page of another repository, never this one', () => {
    expect(press({ ...initialPickerState, repoIndex: 1 }, 'Enter', { shift: true }).effect).toEqual(
      {
        kind: 'include',
        directive: '@work:shapes/price-lib',
      },
    )
    expect(press(initialPickerState, 'Enter', { shift: true }).effect).toBeUndefined()
  })

  test('Enter on a block includes it', () => {
    const blockLists = {
      repos: pickerRepoSections([], '', new Set()).flatMap((s) => s.items),
      files: [],
    }
    expect(pickerKey(initialPickerState, { key: 'Enter' }, blockLists).effect).toEqual({
      kind: 'include',
      directive: '@@defaults',
    })
  })

  test('other keys go to the search field', () => {
    expect(press(initialPickerState, 'a').handled).toBe(false)
  })
})

test('typing <repo>/ jumps into it and the rest filters its files', () => {
  expect(jumpOf('price-lib/round', 'work:shapes/price-lib')).toEqual({
    repo: 'work:shapes/price-lib',
    filter: 'round',
  })
  expect(jumpOf('price-lib', 'work:shapes/price-lib')).toBeUndefined()
  expect(jumpOf('price-lib/', undefined)).toBeUndefined()
})

test('an include line typed by hand is recognised', () => {
  expect(typedDirective('./docs/widgets.md')).toBe('@./docs/widgets.md')
  expect(typedDirective('work:shapes/widget-core//REVIEW.md')).toBe(
    '@work:shapes/widget-core//REVIEW.md',
  )
  expect(typedDirective('@defaults')).toBe('@@defaults')
  expect(typedDirective('price')).toBeUndefined()
})
