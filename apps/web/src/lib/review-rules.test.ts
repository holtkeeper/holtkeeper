import { describe, expect, test } from 'bun:test'

import type { ReviewAssetsView } from '@holtkeeper/api'

import {
  assetsFormOf,
  assetsValueOf,
  includeStatusText,
  offerCommentOf,
  parseFiles,
  previewSlice,
  pushRulesLabel,
  reviewModeColumn,
  reviewModeColumns,
  reviewModeLabel,
  reviewModeTable,
  reviewSourceText,
  suggestionSourceText,
} from './review-rules.ts'

const assets: ReviewAssetsView = {
  enabled: true,
  ignore: ['fixtures/**'],
  oversized: { enabled: true, warnKb: 500, errorKb: 1000 },
  dimensions: { enabled: false, maxPx: 2560 },
  legacyFormat: { enabled: true, minSavingPct: 5, minBytes: 8192 },
  couldBeSvg: { enabled: true },
}

describe('review modes', () => {
  test('the review mode and its source read in plain words', () => {
    expect(reviewModeLabel({ mode: 'automatic' })).toBe('Automatic')
    expect(reviewModeLabel({ mode: 'requested' })).toBe('Only when asked · offer')
    expect(reviewModeLabel({ mode: 'requested', offer: true })).toBe('Only when asked · offer')
    expect(reviewModeLabel({ mode: 'requested', offer: false })).toBe('Only when asked')
    expect(reviewModeColumn({ mode: 'automatic', offer: false })).toBe('automatic')
    expect(reviewSourceText({ source: 'inherited', pattern: 'work:shapes/*' })).toBe(
      'Inherited from work:shapes/*',
    )
    expect(reviewSourceText({ source: 'repository' })).toBe('Set for this repository')
    expect(reviewSourceText({ source: 'default' })).toBe('Default')
  })

  test('what happens on a merge request per mode', () => {
    expect(reviewModeColumns.map((column) => column.label)).toEqual([
      'Automatic',
      'Ask + offer',
      'Ask only',
    ])
    expect(reviewModeTable.map((row) => [row.event].concat(Object.values(row.outcome)))).toEqual([
      ['New MR', 'Review', 'Offer', 'Nothing'],
      ['New push', 'Review', 'Nothing', 'Nothing'],
      ['Someone asks', 'Review', 'Review', 'Review'],
      ['Pushes after that', 'Review', 'Ask again', 'Ask again'],
    ])
  })

  test('the offer comment names the reason and the bot', () => {
    expect(offerCommentOf({ reason: ' Generated code ', bot: 'widget-bot' })).toBe(
      '**Automatic review is off for this repository.** Reason: Generated code\n\nAnyone can start one: press Start review, mention @widget-bot in a comment or write `/holtkeeper review`.',
    )
    expect(offerCommentOf({})).toContain('mention Holtkeeper in a comment')
  })
})

describe('rules page cards', () => {
  test('suggestions say where they come from without naming people', () => {
    expect(
      suggestionSourceText({ count: 3, origin: 'dismissal', mergeRequests: [471, 476, 480] }),
    ).toBe('from 3 dismissed findings in !471, !476, !480')
    expect(suggestionSourceText({ count: 1, origin: 'downvote', mergeRequests: [] })).toBe(
      'from 1 down-voted finding',
    )
    expect(suggestionSourceText({ count: 2, origin: 'miner', mergeRequests: [9] })).toBe(
      'from the rule miner in !9',
    )
  })

  test('include statuses read in words', () => {
    expect(includeStatusText('ok')).toBeUndefined()
    expect(includeStatusText('missing', 'main')).toBe('File not found on main')
    expect(includeStatusText('cycle')).toBe('Already included above (cycle)')
    expect(includeStatusText('forbidden')).toContain('the bot still does')
  })

  test('a preview shows the first lines and counts the rules left out', () => {
    const text = ['# Money', ...Array.from({ length: 45 }, (_, i) => `- Rule ${i + 1}.`)].join('\n')
    const slice = previewSlice(text)
    expect(slice.shown.split('\n')).toHaveLength(40)
    expect(slice.moreRules).toBe(6)
    expect(previewSlice('- One.')).toEqual({ shown: '- One.', moreRules: 0 })
  })
})

describe('commit conventions', () => {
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
