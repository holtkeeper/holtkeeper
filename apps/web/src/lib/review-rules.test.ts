import { describe, expect, test } from 'bun:test'

import type { ReviewAssetsView } from '@holtkeeper/api'

import {
  assetsFormOf,
  assetsValueOf,
  insertAfterLine,
  parseFiles,
  pickRulesSection,
  reviewModeLabel,
  reviewSourceText,
  pushRulesLabel,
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
  test('an unknown section falls back to the rules page', () => {
    expect(pickRulesSection('defaults')).toBe('defaults')
    expect(pickRulesSection('suggestions')).toBe('page')
    expect(pickRulesSection(undefined)).toBe('page')
    expect(pickRulesSection('review')).toBe('review')
  })

  test('the review mode and its source read in plain words', () => {
    expect(reviewModeLabel('requested')).toBe('Offer on new MRs')
    expect(reviewModeLabel('requested', false)).toBe('Only when asked')
    expect(reviewSourceText({ source: 'inherited', pattern: 'work:shapes/*' })).toBe(
      'Inherited from work:shapes/*',
    )
    expect(reviewSourceText({ source: 'repository' })).toBe('Set for this repository')
    expect(reviewSourceText({ source: 'default' })).toBe('Default')
  })
})

describe('suggestions', () => {
  test('an accepted suggestion goes on its own line after the anchor', () => {
    expect(insertAfterLine('# Widgets\n- Round.\n', 2, '- Even.')).toBe(
      '# Widgets\n- Round.\n- Even.\n',
    )
    expect(insertAfterLine('- Round.', 0, '- First.')).toBe('- First.\n- Round.')
    expect(insertAfterLine('- Round.\n', 9, '- Last.')).toBe('- Round.\n- Last.\n')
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
