import { describe, expect, test } from 'bun:test'

import type { ReviewAssetsView } from '@holtkeeper/api'

import {
  assetsFormOf,
  assetsValueOf,
  draftStep,
  helpfulShare,
  linkSourceLabel,
  linkSourceOf,
  ownSourceOf,
  parseFiles,
  pickRulesSection,
  reviewModeLabel,
  reviewSourceText,
  proposalCounts,
  pushRulesLabel,
  reactionSum,
  reviewMdMode,
} from './review-rules.ts'

const assets: ReviewAssetsView = {
  enabled: true,
  ignore: ['fixtures/**'],
  oversized: { enabled: true, warnKb: 500, errorKb: 1000 },
  dimensions: { enabled: false, maxPx: 2560 },
  legacyFormat: { enabled: true, minSavingPct: 5, minBytes: 8192 },
  couldBeSvg: { enabled: true },
}

describe('sections and modes', () => {
  test('an unknown section falls back to REVIEW.md', () => {
    expect(pickRulesSection('suggestions')).toBe('suggestions')
    expect(pickRulesSection('learnings')).toBe('review-md')
    expect(pickRulesSection(undefined)).toBe('review-md')
    expect(pickRulesSection('review')).toBe('review')
  })

  test('the review mode and its source read in plain words', () => {
    expect(reviewModeLabel('requested')).toBe('Only when requested')
    expect(reviewSourceText({ source: 'inherited', pattern: 'work:shapes/*' })).toBe(
      'Inherited from work:shapes/*',
    )
    expect(reviewSourceText({ source: 'repository' })).toBe('Set for this repository')
    expect(reviewSourceText({ source: 'default' })).toBe('Default')
  })

  test('the mode banner names where the root file comes from', () => {
    expect(
      reviewMdMode({ reviewMd: 'repo', realFile: { path: 'REVIEW.md', text: '' } }),
    ).toMatchObject({
      label: 'Repository file',
      tone: 'success',
    })
    expect(reviewMdMode({ reviewMd: 'virtual' }).detail).toContain('has none')
    expect(
      reviewMdMode({ reviewMd: 'virtual', realFile: { path: 'REVIEW.md', text: '' } }).detail,
    ).toContain('instead of the repository file')
    expect(reviewMdMode({ reviewMd: 'none' }).tone).toBe('warning')
  })
})

describe('links', () => {
  test('sources read with their repository path', () => {
    expect(linkSourceLabel({ repo: 'work:shapes/base', kind: 'virtual' })).toBe(
      'shapes/base › virtual REVIEW.md',
    )
    expect(linkSourceLabel({ repo: 'work:shapes/base', kind: 'file', path: 'docs/a.md' })).toBe(
      'shapes/base › docs/a.md',
    )
  })

  test('the add form builds a source only when complete', () => {
    expect(linkSourceOf(undefined, 'review-md', '')).toBeUndefined()
    expect(linkSourceOf('work:shapes/base', 'review-md', '')).toEqual({
      repo: 'work:shapes/base',
      kind: 'file',
      path: 'REVIEW.md',
    })
    expect(linkSourceOf('work:shapes/base', 'path', ' /docs/review.md ')).toMatchObject({
      path: 'docs/review.md',
    })
    expect(linkSourceOf('work:shapes/base', 'path', '  ')).toBeUndefined()
    expect(linkSourceOf('work:shapes/base', 'virtual', 'x')).toEqual({
      repo: 'work:shapes/base',
      kind: 'virtual',
    })
  })

  test('the own file others can link follows the mode', () => {
    const repo = 'work:shapes/circle'
    expect(ownSourceOf({ repo, reviewMd: 'virtual' })).toEqual({ repo, kind: 'virtual' })
    expect(ownSourceOf({ repo, reviewMd: 'repo' })).toEqual({
      repo,
      kind: 'file',
      path: 'REVIEW.md',
    })
    expect(ownSourceOf({ repo, reviewMd: 'none' })).toBeUndefined()
  })
})

describe('proposals and drafts', () => {
  test('counts per origin skip origins without proposals', () => {
    expect(
      proposalCounts([{ origin: 'miner' }, { origin: 'dismissal' }, { origin: 'miner' }]),
    ).toEqual([
      { origin: 'dismissal', label: 'Dismissed finding', count: 1 },
      { origin: 'miner', label: 'Rule miner', count: 2 },
    ])
  })

  test('draft steps', () => {
    expect(draftStep(undefined)).toBe('idle')
    expect(draftStep({ status: 'none' })).toBe('idle')
    expect(draftStep({ status: 'running', startedAt: '' })).toBe('running')
    expect(draftStep({ status: 'failed', error: 'x' })).toBe('failed')
    expect(
      draftStep({
        status: 'done',
        text: '',
        changes: [],
        proposalIds: [],
        base: { kind: 'repo' },
      }),
    ).toBe('ready')
  })

  test('push rule states', () => {
    expect(pushRulesLabel('denied')).toContain('Maintainer')
    expect(pushRulesLabel('none')).toBe('No push rules set')
  })
})

describe('image checks form', () => {
  test('round-trips a stored value and dedupes globs', () => {
    const form = assetsFormOf(assets)
    expect(assetsValueOf(form)).toEqual({ value: assets })
    expect(assetsValueOf({ ...form, ignore: [' a/** ', 'a/**', ''] })).toMatchObject({
      value: { ignore: ['a/**'] },
    })
  })

  test('refuses values the setting refuses', () => {
    const form = assetsFormOf(assets)
    expect(
      assetsValueOf({ ...form, oversized: { enabled: true, warnKb: '800', errorKb: '400' } }),
    ).toEqual({ problems: { 'oversized.errorKb': 'Not below the warning size' } })
    const broken = assetsValueOf({
      ...form,
      dimensions: { enabled: true, maxPx: '8' },
      legacyFormat: { enabled: true, minSavingPct: '120', minBytes: '1.5' },
    })
    expect('problems' in broken && Object.keys(broken.problems).toSorted()).toEqual([
      'dimensions.maxPx',
      'legacyFormat.minBytes',
      'legacyFormat.minSavingPct',
    ])
  })
})

test('changed paths split on commas, spaces and lines', () => {
  expect(parseFiles('src/a.ts, src/b.ts\nsrc/a.ts  docs/c.md')).toEqual([
    'src/a.ts',
    'src/b.ts',
    'docs/c.md',
  ])
})

test('reactions sum over categories with a helpful share', () => {
  expect(helpfulShare({ up: 3, down: 1 })).toBe(75)
  expect(helpfulShare({ up: 0, down: 0 })).toBeUndefined()
  expect(
    reactionSum([
      { category: 'bug', comments: 2, up: 3, down: 1 },
      { category: 'style', comments: 1, up: 0, down: 2 },
    ]),
  ).toEqual({ comments: 3, up: 3, down: 3 })
})
