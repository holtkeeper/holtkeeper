import { describe, expect, test } from 'bun:test'

import { bandFor, classifyFile, estimateReview, type ChangedFile } from './estimate.ts'

const file = (
  path: string,
  additions: number,
  deletions = 0,
  extra: Partial<ChangedFile> = {},
) => ({
  path,
  additions,
  deletions,
  isNew: false,
  isDeleted: false,
  isBinary: false,
  ...extra,
})

const kind = (path: string, isBinary = false) => classifyFile({ path, isBinary })

describe('classifyFile', () => {
  test('excludes lockfiles, snapshots, generated, minified, vendored and binary files', () => {
    for (const path of [
      'package-lock.json',
      'web/pnpm-lock.yaml',
      'yarn.lock',
      'bun.lock',
      'go.sum',
      'Cargo.lock',
      'src/__snapshots__/Widget.test.ts.snap',
      'src/api/generated/client.ts',
      'src/schema.gen.ts',
      'proto/shape.pb.go',
      'dist/index.js',
      'public/lib.min.js',
      'vendor/some-lib/a.go',
    ]) {
      expect(kind(path)).toBe('excluded')
    }
    expect(kind('assets/logo.png', true)).toBe('excluded')
  })

  test('sorts the rest into tests, config, styles, docs and code', () => {
    expect(kind('src/widget.test.ts')).toBe('tests')
    expect(kind('pkg/shape_test.go')).toBe('tests')
    expect(kind('src/__tests__/foo.ts')).toBe('tests')
    expect(kind('package.json')).toBe('config')
    expect(kind('go.mod')).toBe('config')
    expect(kind('.gitlab-ci.yml')).toBe('config')
    expect(kind('vite.config.ts')).toBe('config')
    expect(kind('src/widget.module.scss')).toBe('styles')
    expect(kind('README.md')).toBe('docs')
    expect(kind('src/widget.tsx')).toBe('code')
    expect(kind('cmd/main.go')).toBe('code')
  })
})

describe('bandFor', () => {
  test('uses the documented bands', () => {
    expect(bandFor(2)).toBe('quick')
    expect(bandFor(9)).toBe('quick')
    expect(bandFor(10)).toBe('medium')
    expect(bandFor(30)).toBe('medium')
    expect(bandFor(31)).toBe('long')
    expect(bandFor(60)).toBe('long')
    expect(bandFor(61)).toBe('split')
  })
})

describe('estimateReview', () => {
  const files = [
    file('web/shop/Gallery.tsx', 68, 41),
    file('web/shop/useColumns.ts', 54, 0, { isNew: true }),
    file('web/shop/Placeholder.tsx', 50, 6),
    file('web/shop/placeholder.css', 21),
    file('web/shop/Gallery.test.tsx', 30, 4),
    file('web/shop/useColumns.test.ts', 8, 2, { isNew: true }),
    file('package.json', 1, 1),
    file('bun.lock', 700, 400),
    file('web/shop/__snapshots__/Gallery.test.tsx.snap', 20),
    file('web/img/hero.png', 0, 0, { isBinary: true }),
  ]

  test('estimates a medium merge request and leaves noise out', () => {
    const estimate = estimateReview({ files })
    expect(estimate.readableLines).toBe(286)
    expect(estimate.excludedLines).toBe(1120)
    expect(estimate.files).toBe(7)
    expect(estimate.excludedFiles).toBe(3)
    expect(estimate.band).toBe('medium')
    expect(estimate.minutes).toBeGreaterThanOrEqual(10)
    expect(estimate.minutes).toBeLessThanOrEqual(30)
    expect(estimate.areas[0]?.kind).toBe('code')
    expect(estimate.areas.map((a) => a.files).reduce((a, b) => a + b, 0)).toBe(7)
  })

  test('orders code first, marks the riskiest edit and new code, ends with tests and config', () => {
    const { order } = estimateReview({ files })
    expect(order[0]).toMatchObject({
      path: 'web/shop/Gallery.tsx',
      why: 'look-closely',
      additions: 68,
      deletions: 41,
    })
    expect(order.find((s) => s.path === 'web/shop/useColumns.ts')?.why).toBe('new-code')
    expect(order.slice(-3).map((s) => s.path)).toEqual([
      'package.json',
      'web/shop/Gallery.test.tsx',
      'web/shop/useColumns.test.ts',
    ])
    expect(order.slice(-3).every((s) => s.why === 'skim')).toBe(true)
    expect(order.some((s) => s.path === 'bun.lock')).toBe(false)
  })

  test('is deterministic', () => {
    expect(estimateReview({ files })).toEqual(estimateReview({ files: [...files] }))
  })

  test('never goes below two minutes', () => {
    expect(estimateReview({ files: [] }).minutes).toBe(2)
    expect(estimateReview({ files: [file('README.md', 1)] }).minutes).toBe(2)
    expect(estimateReview({ files: [file('yarn.lock', 5000)] })).toMatchObject({
      minutes: 2,
      files: 0,
    })
  })

  test('reads code slower than tests, and new files slower than edits', () => {
    const code = estimateReview({ files: [file('src/a.ts', 300)] }).minutes
    const tests = estimateReview({ files: [file('src/a.test.ts', 300)] }).minutes
    const fresh = estimateReview({ files: [file('src/a.ts', 300, 0, { isNew: true })] }).minutes
    expect(code).toBeGreaterThan(tests)
    expect(fresh).toBeGreaterThan(code)
  })

  test('adds a penalty for spreading changes over files and directories', () => {
    const one = estimateReview({ files: [file('src/a.ts', 200)] }).minutes
    const spread = estimateReview({
      files: Array.from({ length: 10 }, (_, i) => file(`src/m${i}/a.ts`, 20)),
    }).minutes
    expect(spread).toBeGreaterThan(one)
  })

  test('scales toward the repository history', () => {
    const base = estimateReview({ files }).minutes
    const slow = estimateReview({ files, history: { medianMinutesPerReadableLine: 0.3 } }).minutes
    const fast = estimateReview({ files, history: { medianMinutesPerReadableLine: 0.01 } }).minutes
    expect(slow).toBeGreaterThan(base)
    expect(fast).toBeLessThan(base)
    expect(estimateReview({ files, history: {} }).minutes).toBe(base)
  })

  test('says split for a huge change', () => {
    const huge = estimateReview({
      files: Array.from({ length: 30 }, (_, i) => file(`src/area${i % 6}/f${i}.ts`, 120, 40)),
    })
    expect(huge.band).toBe('split')
  })
})
