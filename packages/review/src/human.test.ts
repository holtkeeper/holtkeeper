import { describe, expect, test } from 'bun:test'

import type { DiffFile } from '@holtkeeper/forge'

import { addedFile } from '../test/fakes.ts'
import { changedFilesOf, diffAnchor, humanEstimate, humanSummaryBlock } from './human.ts'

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

describe('humanSummaryBlock', () => {
  const estimate = humanEstimate([
    file('src/widget.ts', addedFile(lines(40)), 'added'),
    file('yarn.lock', addedFile(lines(10))),
  ])

  test('renders the numbers and the prose the agent wrote', () => {
    const block = humanSummaryBlock(
      estimate,
      {
        does: 'Adds a widget registry.',
        notes: [{ path: 'src/widget.ts', note: 'new registry' }],
        worthALook: ['Registry is global state.'],
        outsideCode: ['No new dependencies.'],
      },
      undefined,
      {
        timeBadge: 'https://hk.example/badge/time/4-quick.svg',
        mergeRequestUrl: 'https://forge.test/acme/widgets/-/merge_requests/7',
      },
    )
    expect(block).toStartWith(
      '<details><summary>Where the time goes, read in this order</summary>\n\n[![~4 min to review · Quick](https://hk.example/badge/time/4-quick.svg)](https://forge.test/acme/widgets/-/merge_requests/7/diffs)<br>\n40 lines to read in 1 file · 10 lines left out: lockfile',
    )
    expect(block).toEndWith('</details>\n\n</details>')
    expect(block).toContain('**What this MR does**\n\nAdds a widget registry.')
    expect(block).toContain('| # | File | Lines | How |')
    expect(block).toContain(
      `| 1 | [\`src/widget.ts\`](https://forge.test/acme/widgets/-/merge_requests/7/diffs#${diffAnchor('src/widget.ts')}) · new registry | {+ +40 +} | _new code_ |`,
    )
    expect(block).toContain('**Worth a human look**\n\n- Registry is global state.')
    expect(block).toContain('**Changes outside code**\n\n- No new dependencies.')
    expect(block).toContain('<details><summary>How the estimate is made</summary>')
    expect(block).not.toContain('(s)')
  })

  test('the time split and hint chips are linked images', () => {
    const split = humanEstimate([
      file('src/widget.ts', addedFile(lines(40)), 'added'),
      file('src/widget.test.ts', addedFile(lines(30)), 'added'),
    ])
    const block = humanSummaryBlock(split, undefined, undefined, {
      timeSplit: 'https://hk.example/badge/card/split/t.svg',
      hintChip: (hint) => `https://hk.example/badge/chip/en/${hint}.svg`,
      mergeRequestUrl: 'https://forge.test/acme/widgets/-/merge_requests/7',
    })
    expect(block).toMatch(
      /\*\*Where the time goes\*\*\n\n\[!\[[^\]]+\]\(https:\/\/hk\.example\/badge\/card\/split\/t\.svg\)\]\(https:\/\/forge\.test\/acme\/widgets\/-\/merge_requests\/7\/diffs\)/,
    )
    expect(block).toContain(
      `[![new code](https://hk.example/badge/chip/en/new-code.svg)](https://forge.test/acme/widgets/-/merge_requests/7/diffs#${diffAnchor('src/widget.ts')})`,
    )
  })

  test('the reading order groups files of one name and puts tests and config last', () => {
    const grouped = humanEstimate([
      file('src/Widget.tsx', addedFile(lines(30)), 'added'),
      file('src/widget.css', addedFile(lines(10)), 'added'),
      file('src/Widget.test.tsx', addedFile(lines(20)), 'added'),
      file('src/gadget.test.ts', addedFile(lines(20)), 'added'),
      file('package.json', addedFile(lines(2))),
    ])
    const block = humanSummaryBlock(grouped, undefined)
    expect(block).toContain('| 1 | `src/Widget.tsx`, `widget.css` · new | {+ +40 +} | _new code_ |')
    expect(block).toContain('| 2 | Tests (2 files) and `package.json` | {+ +42 +} | _skim_ |')
  })

  test('without prose only the deterministic parts are shown', () => {
    const block = humanSummaryBlock(estimate, undefined)
    expect(block).toContain('\n\n**~4 min to review** · Quick<br>\n40 lines to read')
    expect(block).not.toContain('What this MR does')
    expect(block).not.toContain('Worth a human look')
  })
})
