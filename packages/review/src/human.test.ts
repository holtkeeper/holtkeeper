import { describe, expect, test } from 'bun:test'

import type { DiffFile } from '@holtkeeper/forge'

import { addedFile } from '../test/fakes.ts'
import {
  changedFilesOf,
  humanEstimate,
  humanTimeTexts,
  timeAreaDetail,
  timeAreaRows,
} from './human.ts'

const file = (
  newPath: string,
  diff: string,
  status: DiffFile['status'] = 'modified',
): DiffFile => ({
  oldPath: newPath,
  newPath,
  status,
  diff,
})

const lines = (count: number, prefix = 'line') =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index}`)

const edit = '@@ -1,3 +1,3 @@\n context\n-const a = 1\n+const a = 2\n context\n'

describe('humanEstimate', () => {
  const files = [
    file('src/widget.ts', addedFile(lines(40)), 'added'),
    file('src/shape.ts', edit),
    file('bun.lock', addedFile(lines(300))),
    file('src/__snapshots__/widget.test.ts.snap', addedFile(lines(80))),
    file('logo.png', '', 'added'),
  ]
  files[4] = { ...files[4]!, binary: true }

  test('counts added and removed lines per file', () => {
    expect(changedFilesOf([file('src/shape.ts', edit)])).toEqual([
      {
        path: 'src/shape.ts',
        additions: 1,
        deletions: 1,
        isNew: false,
        isDeleted: false,
        isBinary: false,
      },
    ])
  })

  test('leaves lockfiles, snapshots and binaries out and names them', () => {
    const estimate = humanEstimate(files)
    expect(estimate).toMatchObject({
      readableLines: 42,
      excludedLines: 380,
      files: 2,
      excludedFiles: 3,
      leftOut: ['lockfile', 'snapshots', 'binary'],
    })
    expect(estimate.order.map((step) => step.path)).toEqual(['src/widget.ts', 'src/shape.ts'])
    expect(estimate.calibrated).toBeUndefined()
  })

  test('the same diff always gives the same estimate; history scales it', () => {
    expect(humanEstimate(files)).toEqual(humanEstimate(files))
    const slow = humanEstimate(files, { medianMinutesPerReadableLine: 1 })
    expect(slow.minutes).toBeGreaterThan(humanEstimate(files).minutes)
    expect(slow.calibrated).toBe(true)
  })
})

describe('human review time', () => {
  const estimate = humanEstimate([
    file('src/widget.ts', addedFile(lines(40)), 'added'),
    file('src/widget.test.ts', addedFile(lines(30)), 'added'),
    file('yarn.lock', addedFile(lines(10))),
  ])

  test('the badge texts name the minutes and the band', () => {
    expect(humanTimeTexts(estimate)).toEqual({
      headline: `~${estimate.minutes} min to review`,
      band: 'Quick',
    })
  })

  test('the time split lists the kinds of files, most minutes first', () => {
    const rows = timeAreaRows(estimate, undefined)
    expect(rows.map((row) => row.name)).toEqual(['Code', 'Tests'])
    expect(timeAreaDetail(rows[0]!)).toMatch(/^\d+ min · 1 file$/)
  })
})
