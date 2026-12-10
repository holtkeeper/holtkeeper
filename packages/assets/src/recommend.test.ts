import { describe, expect, test } from 'bun:test'

import { recommendImageOptimizations } from './recommend.ts'

describe('recommendImageOptimizations', () => {
  test('a small modern image gets nothing', () => {
    expect(
      recommendImageOptimizations([{ path: 'img/badge.webp', bytes: 20_000, width: 64 }]),
    ).toEqual([])
  })

  test('size limits: warning above 500 kB, error above 1 MB', () => {
    const [warn] = recommendImageOptimizations([{ path: 'a.webp', bytes: 600_000 }])
    expect(warn).toMatchObject({ rule: 'oversized', severity: 'warning' })
    expect(warn?.message).toBe('600 kB is above 500 kB.')
    const [error] = recommendImageOptimizations([{ path: 'a.avif', bytes: 1_500_000 }])
    expect(error).toMatchObject({ rule: 'oversized', severity: 'error' })
    expect(error?.message).toBe('1.5 MB is above 1.0 MB.')
  })

  test('raster images over 2560 px are flagged, SVGs never', () => {
    expect(
      recommendImageOptimizations([
        { path: 'a.webp', bytes: 2000, width: 4000, height: 1000 },
        { path: 'b.svg', bytes: 2000, width: 9000, height: 9000 },
      ]).map((r) => [r.path, r.rule]),
    ).toEqual([['a.webp', 'dimensions']])
  })

  test('legacy formats get a WebP estimate by rule of thumb', () => {
    const [png] = recommendImageOptimizations([{ path: 'img/hero.PNG', bytes: 100_000 }])
    expect(png).toMatchObject({
      rule: 'legacy-format',
      severity: 'info',
      suggestedFormat: 'webp',
      estimatedSaving: 26_000,
    })
    expect(png?.message).toBe('PNG as WebP would save about 26 kB.')
    const [gif] = recommendImageOptimizations([{ path: 'x', format: 'GIF', bytes: 50_000 }])
    expect(gif?.estimatedSaving).toBe(32_000)
  })

  test('tiny legacy files and savings below 1 kB are left alone', () => {
    expect(recommendImageOptimizations([{ path: 'dot.png', bytes: 4000 }])).toEqual([])
  })

  test('flat raster artwork could be SVG; existing SVGs are not', () => {
    const out = recommendImageOptimizations([
      { path: 'icons/star.png', bytes: 3000, vectorLike: true },
      { path: 'icons/moon.svg', bytes: 3000, vectorLike: true },
    ])
    expect(out).toEqual([
      {
        path: 'icons/star.png',
        rule: 'could-be-svg',
        severity: 'info',
        message: 'Flat artwork usually draws sharper and smaller as SVG.',
        suggestedFormat: 'svg',
        bytes: 3000,
        format: 'png',
      },
    ])
  })

  test('results keep input order, then rule order', () => {
    const out = recommendImageOptimizations([
      { path: 'b.jpg', bytes: 1_200_000, width: 5000, height: 3000, vectorLike: true },
      { path: 'a.webp', bytes: 700_000 },
    ])
    expect(out.map((r) => [r.path, r.rule])).toEqual([
      ['b.jpg', 'oversized'],
      ['b.jpg', 'dimensions'],
      ['b.jpg', 'legacy-format'],
      ['b.jpg', 'could-be-svg'],
      ['a.webp', 'oversized'],
    ])
  })

  test('config changes limits and turns rules off', () => {
    const image = {
      path: 'icons/big.png',
      bytes: 300_000,
      width: 3000,
      height: 100,
      vectorLike: true,
    }
    expect(recommendImageOptimizations([image]).map((r) => r.rule)).toEqual([
      'dimensions',
      'legacy-format',
      'could-be-svg',
    ])
    expect(
      recommendImageOptimizations([image], {
        oversized: { warnKb: 200, errorKb: 250 },
        dimensions: { maxPx: 4000 },
        legacyFormat: { enabled: false },
        couldBeSvg: { enabled: false },
      }),
    ).toEqual([
      {
        path: 'icons/big.png',
        rule: 'oversized',
        severity: 'error',
        message: '300 kB is above 250 kB.',
        bytes: 300_000,
        format: 'png',
        width: 3000,
        height: 100,
        limit: 250_000,
      },
    ])
    expect(
      recommendImageOptimizations([{ path: 'a.png', bytes: 100_000 }], {
        legacyFormat: { minSavingPct: 30 },
      }),
    ).toEqual([])
  })
})
