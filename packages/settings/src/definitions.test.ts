import { describe, expect, test } from 'bun:test'

import {
  builtinSettings,
  defaultReviewAssets,
  reviewAssets,
  reviewDefaultsSetting,
} from './definitions.ts'

describe('builtinSettings', () => {
  test.each(builtinSettings.map((definition) => [definition.key, definition] as const))(
    '%s has a default its schema accepts',
    (_, definition) => {
      expect('default' in definition).toBe(true)
      if (definition.default !== null)
        expect(definition.schema.safeParse(definition.default).success).toBe(true)
    },
  )
})

describe('review.assets', () => {
  test('fills every field from an empty value and checks thresholds', () => {
    expect(defaultReviewAssets).toEqual({
      enabled: true,
      ignore: [],
      oversized: { enabled: true, warnKb: 500, errorKb: 1000 },
      dimensions: { enabled: true, maxPx: 2560 },
      legacyFormat: { enabled: true, minSavingPct: 5, minBytes: 8192 },
      couldBeSvg: { enabled: true },
    })
    expect(reviewAssets.schema.parse({ dimensions: { maxPx: 4096 } }).dimensions).toEqual({
      enabled: true,
      maxPx: 4096,
    })
    expect(
      reviewAssets.schema.safeParse({ oversized: { warnKb: 900, errorKb: 100 } }).success,
    ).toBe(false)
  })
})

describe('review.defaults', () => {
  test('keeps who turned an item off, when and why', () => {
    const at = '2026-12-01T10:00:00.000Z'
    expect(reviewDefaultsSetting.schema.parse({})).toEqual({ off: [] })
    expect(
      reviewDefaultsSetting.schema.parse({
        off: [{ id: 'tickets', by: 'u1', byName: 'Ada', at, reason: ' No tracker ' }],
      }),
    ).toEqual({ off: [{ id: 'tickets', by: 'u1', byName: 'Ada', at, reason: 'No tracker' }] })
    expect(reviewDefaultsSetting.schema.safeParse({ off: [{ id: 'tickets' }] }).success).toBe(false)
  })
})
