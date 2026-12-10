import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DiffFile } from '@holtkeeper/forge'

import {
  type ReviewAssetsConfig,
  assetsSection,
  changedImagePaths,
  imageChecksBlock,
  imageChecksCount,
  checkImages,
  judgeAssets,
} from './assets.ts'
import { assetSummaryLines } from './format.ts'

const file = (path: string, status: DiffFile['status'] = 'added'): DiffFile => ({
  oldPath: path,
  newPath: path,
  status,
  diff: '',
  binary: true,
})

const png = (width: number, height: number, size: number) => {
  const bytes = new Uint8Array(Math.max(size, 33))
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  bytes[24] = 8
  bytes[25] = 6
  return bytes
}

const config: ReviewAssetsConfig = { enabled: true, ignore: ['static/vendor/**'] }

let dir: string | undefined
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

describe('image checks', () => {
  test('selects added and modified images, minus deleted and ignored ones', () => {
    expect(
      changedImagePaths(
        [
          file('img/hero.png'),
          file('img/old.gif', 'deleted'),
          file('static/vendor/x.png'),
          file('src/a.ts'),
          file('img/logo.svg', 'modified'),
        ],
        ['static/vendor/**'],
      ),
    ).toEqual(['img/hero.png', 'img/logo.svg'])
  })

  test('checks sizes and dimensions from the checkout', async () => {
    dir = await mkdtemp(join(tmpdir(), 'review-assets-'))
    await mkdir(join(dir, 'img'))
    await writeFile(join(dir, 'img/hero.png'), png(4000, 3000, 1_200_000))
    const results = await checkImages({ dir, files: [file('img/hero.png')], ignore: [], config })
    expect(results.map((result) => [result.rule, result.severity])).toEqual(
      expect.arrayContaining([
        ['oversized', 'error'],
        ['dimensions', 'warning'],
      ]),
    )
    expect(assetsSection(results)).toContain('Image checks (deterministic)')
  })

  test('a symlinked image is not read', async () => {
    dir = await mkdtemp(join(tmpdir(), 'review-assets-'))
    await mkdir(join(dir, 'img'))
    await writeFile(join(dir, 'outside.png'), png(4000, 3000, 1_200_000))
    await symlink(join(dir, 'outside.png'), join(dir, 'img/hero.png'))
    expect(await checkImages({ dir, files: [file('img/hero.png')], ignore: [], config })).toEqual(
      [],
    )
  })

  test('the switch and per-rule settings turn checks off', async () => {
    dir = await mkdtemp(join(tmpdir(), 'review-assets-'))
    await writeFile(join(dir, 'big.png'), png(4000, 3000, 1_200_000))
    const off = await checkImages({
      dir,
      files: [file('big.png')],
      ignore: [],
      config: { ...config, enabled: false },
    })
    expect(off).toEqual([])
    const sizeOnly = await checkImages({
      dir,
      files: [file('big.png')],
      ignore: [],
      config: { ...config, dimensions: { enabled: false } },
    })
    expect(sizeOnly.some((result) => result.rule === 'dimensions')).toBe(false)
  })

  test('agent verdicts decide; without them errors and warnings are kept', () => {
    const results = [
      {
        path: 'a.png',
        rule: 'oversized' as const,
        severity: 'error' as const,
        message: 'Big.',
        bytes: 900_000,
        format: 'png',
      },
      {
        path: 'b.png',
        rule: 'could-be-svg' as const,
        severity: 'info' as const,
        message: 'SVG?',
        bytes: 3000,
        format: 'png',
      },
    ]
    expect(judgeAssets(results, undefined).map((item) => item.kept)).toEqual([true, false])
    const judged = judgeAssets(results, [
      { path: 'a.png', rule: 'oversized', keep: false },
      { path: 'b.png', rule: 'could-be-svg', keep: true, note: 'It is a logo.' },
    ])
    expect(judged.map((item) => item.kept)).toEqual([false, true])
    expect(judged[1]).toMatchObject({ bytes: 3000, format: 'png', note: 'It is a logo.' })
    expect(assetSummaryLines(judged.filter((item) => item.kept))).toContain('`b.png`')
  })
})

describe('imageChecksBlock', () => {
  test('describes the checks that are on, or nothing', () => {
    expect(imageChecksBlock({ enabled: true, ignore: [], dimensions: { enabled: false } })).toBe(
      'Image checks run on changed images: oversized above 500 KB (error 1000 KB); PNG, JPEG, GIF or BMP that would save at least 5% as WebP or AVIF; small palette images, icons and logos that could be SVG. Their results are listed before the diff.',
    )
    expect(imageChecksBlock({ enabled: false, ignore: [] })).toBe('')
    expect(imageChecksCount({ enabled: true, ignore: [], couldBeSvg: { enabled: false } })).toEqual(
      { on: 3, total: 4 },
    )
    expect(imageChecksCount({ enabled: false, ignore: [] })).toEqual({ on: 0, total: 4 })
  })
})
