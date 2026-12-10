import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeRunner } from '@holtkeeper/exec/testing'
import type { DiffFile, Discussion } from '@holtkeeper/forge'
import type { QualityCheck } from '@holtkeeper/quality'
import {
  type ButtonIcon,
  bannerBadge,
  buttonBadge,
  countChipBadge,
  statusBadge,
  timeBadge,
} from '@holtkeeper/review-ui'
import { memoryStore } from '@holtkeeper/store/memory'

import { HEAD, addedFile, fakeAgent, fakeForge, guideOf } from '../test/fakes.ts'
import { type OpenThread, findingMarker, openThreads } from './dedupe.ts'
import { summaryMarker } from './format.ts'
import {
  type ReviewOptions,
  type ReviewRun,
  requireReviewForge,
  reviewMergeRequest,
  summaryThreads,
  threadsToRecheck,
} from './pipeline.ts'
import type { AgentReview, ReviewData } from './schema.ts'
import { DEFAULT_IGNORE } from './scope.ts'

const repo = { forge: 'work', path: 'games/a' }
const options: ReviewOptions = {
  mergeRequest: 7,
  mode: 'auto',
  maxComments: 15,
  minSeverity: 'minor',
  includeChecks: false,
  approve: 'never',
  ignore: [...DEFAULT_IGNORE],
  maxDiffLines: 3000,
}

const priceLines = [
  'export function price(a, b) {',
  '  return a * b',
  '}',
  'export const tax = 0.2',
]
const files = [
  {
    oldPath: 'src/price.ts',
    newPath: 'src/price.ts',
    status: 'added' as const,
    diff: addedFile(priceLines),
  },
  { oldPath: 'bun.lock', newPath: 'bun.lock', status: 'modified' as const, diff: addedFile(['x']) },
]

const review = (
  comments: AgentReview['comments'],
  verdict: AgentReview['verdict'] = 'needs-changes',
): AgentReview => ({
  comments,
  summary: 'Pricing looks mostly fine.',
  verdict,
})

const citedFinding = (line: number, severity: 'major' | 'minor', title: string) => ({
  path: 'src/price.ts',
  line,
  severity,
  category: 'bug' as const,
  title,
  body: 'b',
  evidence: [{ path: 'src/missing.ts', line: 3, note: 'made up' }],
})

const depManifest = (deps: Record<string, string>) =>
  JSON.stringify({ name: 'shapes-app', dependencies: deps })
const depLock = (deps: Record<string, string>, versions: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'shapes-app', dependencies: deps },
      ...Object.fromEntries(
        Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }]),
      ),
    },
  })

const button = (name: string, label: string, icon: ButtonIcon) => ({
  label,
  href: `https://hk.example/${name}`,
  image: `https://hk.example/badge/button/${name}.svg`,
  svg: buttonBadge({ label, icon }),
})

/** About twenty text lines of a GitLab note column: what the summary may show before its first collapsed block. */
const SUMMARY_PIXEL_BUDGET = 420
const TEXT_LINE = 21
const CHARS_PER_LINE = 110
const BLOCK_GAP = 12
const COLUMN_WIDTH = 860
const IMAGE_GAP = 8

/**
 * Rendered height of the markdown `visible` in a note column: images at the size their SVG
 * declares (a row of them wraps when wider than the column), text at about 21 px per wrapped
 * line, a gap between blocks, a heading as one line.
 */
function visibleHeight(visible: string, images: ReadonlyMap<string, string>): number {
  const sizeOf = (url: string) => {
    const svg = images.get(url.replace(/\?v=\w+$/, ''))
    if (!svg) throw new Error(`no SVG for ${url}`)
    return {
      width: Number(/ width="([\d.]+)"/.exec(svg)?.[1]),
      height: Number(/ height="([\d.]+)"/.exec(svg)?.[1]),
    }
  }
  const imageRows = (urls: readonly string[]) => {
    const rows: { width: number; height: number }[] = []
    for (const size of urls.map(sizeOf)) {
      const row = rows.at(-1)
      if (row && row.width + IMAGE_GAP + size.width <= COLUMN_WIDTH) {
        row.width += IMAGE_GAP + size.width
        row.height = Math.max(row.height, size.height)
      } else rows.push({ ...size })
    }
    return rows.reduce((sum, row) => sum + row.height, 0) + IMAGE_GAP * (rows.length - 1)
  }
  const blocks = visible
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block && !/^<!--.*-->$/s.test(block))
  const lineHeight = (line: string) => {
    const urls = [...line.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1] ?? '')
    if (urls.length) return imageRows(urls)
    const plain = line.replace(/^#+ /, '').replace(/[*_`]/g, '')
    return Math.max(1, Math.ceil(plain.length / CHARS_PER_LINE)) * TEXT_LINE
  }
  const heights = blocks.map((block) =>
    block
      .split(/<br>\n?|\n/)
      .filter(Boolean)
      .reduce((sum, line) => sum + lineHeight(line), 0),
  )
  return heights.reduce((sum, height) => sum + height, 0) + BLOCK_GAP * (heights.length - 1)
}

const runOf = (extra: Partial<ReviewRun> & Pick<ReviewRun, 'forge'>): ReviewRun => ({
  repo,
  runner: createFakeRunner().runner,
  options,
  dir: '/nonexistent-checkout',
  ...extra,
})

describe('reviewMergeRequest', () => {
  test('costLimitUsd gives the review and its verification their shares as soft limits', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({
      review: [
        review([
          {
            path: 'src/price.ts',
            line: 2,
            severity: 'minor',
            category: 'bug',
            title: 'Rounding missing',
            body: 'Money must be rounded to cents.',
          },
        ]),
      ],
    })
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        options: { ...options, costLimitUsd: 2 },
      }),
    )
    expect(tasks.map((task) => [task.taskKind, task.answerAtCostUsd])).toEqual([
      ['review', 2 * 0.6],
      ['review-verify', 2 * 0.25],
    ])
  })

  test('posts validated, ranked comments with a summary', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({
      review: [
        review([
          {
            path: 'src/price.ts',
            line: 2,
            severity: 'major',
            category: 'bug',
            title: 'Rounding missing',
            body: 'Money must be rounded to cents.',
            suggestion: { replacement: '  return Math.round(a * b * 100) / 100' },
          },
          {
            path: 'src/price.ts',
            line: 40,
            severity: 'minor',
            category: 'style',
            title: 'Far away',
            body: 'x',
          },
          {
            path: 'src/price.ts',
            line: 4,
            severity: 'info',
            category: 'docs',
            title: 'Doc',
            body: 'Document tax.',
          },
          {
            path: 'bun.lock',
            line: 1,
            severity: 'major',
            category: 'bug',
            title: 'Lock',
            body: 'x',
          },
        ]),
      ],
    })
    const stages: unknown[] = []
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        guide: async (repoFiles) =>
          guideOf(`Rules with ${repoFiles.length} files. Check money.`, ['REVIEW.md', 'AGENTS.md']),
        onProgress: (stage) => stages.push(stage),
      }),
    )
    expect(stages).toEqual([
      { stage: 'review', parts: 1, done: 0, deep: false },
      { stage: 'verify', findings: 1 },
      { stage: 'post' },
    ])

    expect(tasks[0]?.taskKind).toBe('review')
    expect(tasks[0]?.phase).toBe('initial')
    expect(tasks[0]?.tier).toBe('main')
    expect(tasks[0]?.context).toContain('Check money.')
    expect(tasks[0]?.prompt).toContain('2 +   return a * b')
    expect(tasks[0]?.prompt).not.toContain('bun.lock')

    expect(data.mode).toBe('full')
    expect(data.verdict).toBe('needs-changes')
    expect(data.comments.map((c) => [c.line, c.severity])).toEqual([[2, 'major']])
    expect(data.comments[0]?.suggestion).toEqual({
      replacement: '  return Math.round(a * b * 100) / 100',
      original: '  return a * b',
    })
    expect(data.stats.dropped).toEqual({
      belowSeverity: 1,
      overLimit: 0,
      duplicates: 0,
      invalid: 2,
    })
    expect(data.skipped).toEqual([{ path: 'bun.lock', reason: 'ignored' }])
    // The review and the verification of its one major finding, which answered nothing.
    expect(tasks[1]).toMatchObject({ taskKind: 'review-verify', tier: 'deep' })
    expect(tasks[1]?.prompt).toContain('Rounding missing')
    expect(data.usage).toMatchObject({ turns: 4, inputTokens: 200, model: 'fake-main' })
    expect(data.ruleSources?.map((source) => source.label)).toEqual(['REVIEW.md', 'AGENTS.md'])
    expect(data.durationMs).toBeGreaterThanOrEqual(0)

    const [submission] = submissions
    expect(submission?.event).toBe('comment')
    expect(submission?.comments).toHaveLength(1)
    expect(submission?.comments[0]).toMatchObject({ path: 'src/price.ts', line: 2, side: 'new' })
    expect(submission?.comments[0]?.body).toContain(
      findingMarker(data.comments[0]?.id ?? '', {
        severity: 'major',
        category: 'bug',
        source: 'agent',
      }),
    )
    expect(submission?.comments[0]?.body).toStartWith('**Must fix**<br>\n**Rounding missing.**')
    expect(submission?.summary).toStartWith('### Review of `')
    expect(submission?.summary).toContain('**Must fix** 1 · **Should fix** 0 · **Suggestions** 0')
    expect(submission?.summary).not.toContain('bun.lock')
    expect(submission?.summary).not.toContain('The review took')
  })

  test('findings cite REVIEW.md sections with a link; unknown sources are dropped', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'review-cite-'))
    try {
      await writeFile(join(dir, 'REVIEW.md'), '# Rules\n\n## Money\n\nPrices are integer cents.\n')
      const { forge, submissions } = fakeForge({ files, discussions: [] })
      const linking = requireReviewForge({
        ...forge,
        fileWebUrl: (repoPath: string, path: string, ref: string, line?: number) =>
          `https://git.example/${repoPath}/-/blob/${ref}/${path}#L${line}`,
      })
      const { agent } = fakeAgent({
        review: [
          review([
            {
              ...citedFinding(2, 'major', 'Rounding missing'),
              evidence: [],
              rule: { source: 'REVIEW.md', section: 'Money' },
            },
            {
              ...citedFinding(1, 'major', 'Invented'),
              evidence: [],
              rule: { source: 'team handbook' },
            },
          ]),
        ],
      })
      const data = await reviewMergeRequest(runOf({ forge: linking, agent, dir }))
      const cited = data.comments.find((c) => c.title === 'Rounding missing')
      expect(cited?.rule).toEqual({
        source: 'REVIEW.md',
        section: 'Money',
        line: 3,
        href: `https://git.example/games/a/-/blob/${HEAD}/REVIEW.md#L3`,
      })
      expect(data.comments.find((c) => c.title === 'Invented')?.rule).toBeUndefined()
      expect(submissions[0]?.comments.map((c) => c.body).join('\n')).toContain(
        `Rule: [\`REVIEW.md › Money\`](https://git.example/games/a/-/blob/${HEAD}/REVIEW.md#L3)`,
      )
      expect(submissions[0]?.summary).toContain(
        '<details><summary>Rules used: REVIEW.md</summary>\n\n- [`REVIEW.md`](',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('a REVIEW.md the merge request changes is read from the target branch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'review-target-'))
    try {
      await writeFile(join(dir, 'REVIEW.md'), '# Rules\n\nAnything goes.\n')
      const changed = [
        ...files,
        { oldPath: 'REVIEW.md', newPath: 'REVIEW.md', status: 'modified' as const, diff: '' },
      ]
      const { forge } = fakeForge({
        files: changed,
        discussions: [],
        contents: { 'REVIEW.md': '# Rules\n\nPrices are integer cents.\n' },
      })
      const { agent, tasks } = fakeAgent({ review: [review([])] })
      const data = await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent, dir }))
      expect(tasks[0]?.context).toContain('Prices are integer cents.')
      expect(tasks[0]?.context).not.toContain('Anything goes.')
      expect(data.ruleSources?.find((source) => source.label === 'REVIEW.md')).toMatchObject({
        targetBranch: true,
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('the first review warns in a callout when there are no review rules', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const { agent } = fakeAgent({ review: [review([])] })
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        rulesPageUrl: (target) => `https://hk.example/repos/${target.path}?tab=rules`,
      }),
    )
    expect(submissions[0]?.summary).toContain('> ⚠️ **No review rules for this repository**')
  })

  test('applies REVIEW.md path rules and posts the walkthrough and effort', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'review-paths-'))
    try {
      await writeFile(
        join(dir, 'REVIEW.md'),
        '## Paths\n\n- `src/**`: money is integer cents.\n- `migrations/**`: reversible only.\n',
      )
      const { forge, submissions } = fakeForge({ files, discussions: [] })
      const { agent, tasks } = fakeAgent({
        review: [
          {
            ...review([], 'looks-good'),
            walkthrough: [{ files: ['src/price.ts'], change: 'Adds price | tax helpers.' }],
            effort: 2,
          },
        ],
      })
      const data = await reviewMergeRequest(
        runOf({
          forge: requireReviewForge(forge),
          agent,
          dir,
        }),
      )
      expect(tasks[0]?.context).toContain('<rules source="REVIEW.md"')
      expect(data.ruleSources?.map((source) => source.label)).toEqual([
        'Holtkeeper defaults',
        'REVIEW.md',
      ])
      expect(tasks[0]?.context).toContain('Correctness:')

      expect(tasks[0]?.prompt).toContain('- `src/**` (src/price.ts): money is integer cents.')
      expect(tasks[0]?.prompt).not.toContain('reversible only')
      expect(data.walkthrough).toEqual([
        { files: ['src/price.ts'], change: 'Adds price | tax helpers.' },
      ])
      expect(data.effort).toBe(2)
      expect(submissions[0]?.summary).not.toContain('| Files | Change |')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('the prompt sends dependency questions to the package tools, not node_modules', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({ review: [review([])] })
    await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent }))
    expect(tasks[0]?.system).toContain('node_modules or the module cache may be missing')
    expect(tasks[0]?.system).toContain('Packages defined in this checkout: read their source here')
    expect(tasks[0]?.system).toContain('find_packages by export name')
  })

  describe('modern Go guidelines', () => {
    const goFiles = [
      {
        oldPath: 'cmd/shapes/main.go',
        newPath: 'cmd/shapes/main.go',
        status: 'added' as const,
        diff: addedFile(['package main', '', 'func main() {}']),
      },
    ]
    const goSet = {
      tag: 'v9.9.9',
      source: 'github' as const,
      guidelines: [
        {
          id: 'shape_range',
          since_version: '1.22',
          guideline: 'Range over an integer count.',
          details: 'Shorter.',
          examples: [{ before: ['for i := 0; i < n; i++ {}'], after: ['for i := range n {}'] }],
        },
        {
          id: 'shape_future',
          since_version: '1.40',
          guideline: 'Use the future form.',
          details: 'Newer.',
          examples: [{ before: ['old()'], after: ['fresh()'] }],
        },
      ],
    }

    const runGo = async (
      diffFiles: typeof files,
      goGuidelines: ReviewOptions['goGuidelines'] = { enabled: true },
    ) => {
      const dir = await mkdtemp(join(tmpdir(), 'review-go-'))
      try {
        await writeFile(join(dir, 'go.mod'), 'module example.com/acme/shapes\n\ngo 1.23\n')
        const { forge } = fakeForge({ files: diffFiles, discussions: [] })
        const { agent, tasks } = fakeAgent({ review: [review([])] })
        const pins: (string | undefined)[] = []
        await reviewMergeRequest(
          runOf({
            forge: requireReviewForge(forge),
            agent,
            dir,
            options: { ...options, goGuidelines },
            goGuidelines: async (tag) => {
              pins.push(tag)
              return goSet
            },
          }),
        )
        return { task: tasks[0], pins }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    test('adds the guidelines for the module go version when Go files change', async () => {
      const { task, pins } = await runGo(goFiles, { enabled: true, tag: 'v9.9.9' })
      expect(pins).toEqual(['v9.9.9'])
      expect(task?.prompt).toContain('Modern Go guidelines: third-party reference data')
      expect(task?.prompt).toContain('`.` go 1.23 (1 changed file)')
      expect(task?.prompt).toContain('[Go 1.22+] shape_range')
      expect(task?.prompt).not.toContain('shape_future')
      expect(task?.system).toContain('the go.mod of the module owning the file')
      expect(task?.system).not.toContain('package.json')
    })

    test('leaves the prompt unchanged without Go files or when turned off', async () => {
      const npm = await runGo(files)
      expect(npm.pins).toEqual([])
      expect(npm.task?.prompt).not.toContain('Modern Go guidelines')
      expect(npm.task?.system).toContain('from package.json, lockfiles.resolve)')

      const off = await runGo(goFiles, { enabled: false })
      expect(off.pins).toEqual([])
      expect(off.task?.prompt).not.toContain('Modern Go guidelines')
    })
  })

  test('computes the dependency section from base and head when the lockfile diff is binary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'review-deps-'))
    try {
      await writeFile(join(dir, 'package.json'), depManifest({ 'color-kit': '^2.0.0' }))
      await writeFile(
        join(dir, 'package-lock.json'),
        depLock({ 'color-kit': '^2.0.0' }, { 'color-kit': '2.3.0' }),
      )
      const { forge } = fakeForge({
        files: [
          {
            oldPath: 'package.json',
            newPath: 'package.json',
            status: 'modified',
            diff: '@@ -1 +1 @@\n-{}\n+{"dependencies":{"color-kit":"^2.0.0"}}\n',
          },
          {
            oldPath: 'package-lock.json',
            newPath: 'package-lock.json',
            status: 'modified',
            diff: '',
            binary: true,
          },
        ],
        discussions: [],
        contents: { 'package.json': depManifest({}), 'package-lock.json': depLock({}, {}) },
      })
      const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
      await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent, dir }))
      const prompt = tasks[0]?.prompt ?? ''
      expect(prompt).toContain('## Dependency changes (computed from the lockfiles)')
      expect(prompt).toContain('added dependencies `color-kit` ^2.0.0, lockfile resolves 2.3.0')
      expect(prompt).toContain('Consistency: OK.')
      expect(prompt.indexOf('Consistency: OK.')).toBeLessThan(prompt.indexOf('Diff:'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('a deep review runs on the deep model tier', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        options: { ...options, depth: 'deep' },
      }),
    )
    expect(tasks[0]?.tier).toBe('deep')
  })

  test('drops findings the verification refutes and lets the rest decide the verdict', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({
      review: [
        review(
          [
            citedFinding(2, 'major', 'Flag never reset'),
            citedFinding(3, 'minor', 'Tax not documented'),
          ],
          'needs-changes',
        ),
      ],
      'review-verify': [
        { findings: [{ id: 0, verdict: 'refuted', reason: 'Reset in src/price.ts:9.' }] },
        { findings: [{ id: 1, verdict: 'confirmed', reason: 'Holds.' }] },
      ],
      triage: [{ summary: 'Pricing is fine; the tax rule lacks docs.' }],
    })
    const data = await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent }))
    expect(tasks.filter((t) => t.taskKind === 'review-verify').map((t) => t.tier)).toEqual([
      'deep',
      'main',
    ])
    expect(data.comments.map((c) => c.title)).toEqual(['Tax not documented'])
    // The cited file does not exist in the checkout, so the citation is dropped.
    expect(data.comments[0]?.evidence).toBeUndefined()
    expect(data.refuted).toEqual([
      {
        path: 'src/price.ts',
        line: 2,
        severity: 'major',
        title: 'Flag never reset',
        reason: 'Reset in src/price.ts:9.',
      },
    ])
    expect(data.stats.dropped.refuted).toBe(1)
    expect(data.verdict).toBe('looks-good')
    const revision = tasks.find((t) => t.taskKind === 'triage')
    expect(revision?.prompt).toContain('Flag never reset')
    expect(revision?.prompt).not.toContain('Tax not documented')
    expect(data.summary).toBe('Pricing is fine; the tax rule lacks docs.')
  })

  test('findings over the comment limit fill the places of refuted ones', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent } = fakeAgent({
      review: [
        review([
          citedFinding(1, 'major', 'Wrong total'),
          citedFinding(2, 'minor', 'Rounding off'),
          citedFinding(3, 'minor', 'Tax skipped'),
        ]),
      ],
      'review-verify': [
        { findings: [{ id: 0, verdict: 'refuted', reason: 'Checked in src/price.ts:9.' }] },
        {
          findings: [
            { id: 1, verdict: 'confirmed', reason: 'Holds.' },
            { id: 2, verdict: 'confirmed', reason: 'Holds.' },
          ],
        },
      ],
    })
    const data = await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), agent, options: { ...options, maxComments: 1 } }),
    )
    expect(data.comments.map((c) => c.title)).toEqual(['Rounding off'])
    expect(data.stats.dropped).toMatchObject({ refuted: 1, overLimit: 1 })
  })

  test('verify: false posts the findings unchecked', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({
      review: [
        review([
          {
            path: 'src/price.ts',
            line: 2,
            severity: 'major',
            category: 'bug',
            title: 't',
            body: 'b',
          },
        ]),
      ],
    })
    const data = await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), agent, options: { ...options, verify: false } }),
    )
    expect(tasks.map((t) => t.taskKind)).toEqual(['review'])
    expect(data.comments).toHaveLength(1)
  })

  test('puts the computed public API changes before the diff', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
    const asked: { baseSha: string; files: readonly string[] }[] = []
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        apiChanges: async ({ baseSha, files: changed }) => {
          asked.push({ baseSha, files: changed })
          return '## Public API changes (computed: base → head)\n\n- removed `makeWidget`'
        },
      }),
    )
    expect(asked).toEqual([{ baseSha: 'b'.repeat(40), files: ['src/price.ts'] }])
    const prompt = tasks[0]?.prompt ?? ''
    expect(prompt.indexOf('removed `makeWidget`')).toBeGreaterThan(-1)
    expect(prompt.indexOf('removed `makeWidget`')).toBeLessThan(prompt.indexOf('Diff:'))
  })

  test('the tickets the merge request names go into the prompt when they can be read', async () => {
    const { forge } = fakeForge({
      files,
      discussions: [],
      mergeRequest: {
        title: 'ABC-1: add pricing',
        sourceBranch: 'feature/def-2-pricing',
        description: 'See also XYZ-3.',
      },
    })
    const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
    const asked: string[][] = []
    const lines: string[] = []
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        tickets: async (keys) => {
          asked.push([...keys])
          return [{ key: 'DEF-2', title: 'Price widgets', description: 'Prices in cents.' }]
        },
        log: (line) => lines.push(line),
      }),
    )
    expect(asked).toEqual([['ABC-1', 'DEF-2']])
    expect(tasks[0]?.prompt).toContain('### DEF-2: Price widgets\n\nPrices in cents.')
    expect(lines).toContain('ticket context: DEF-2')
  })

  test('no readable ticket, no hook or a failing one leave tickets out of the prompt', async () => {
    const { forge } = fakeForge({ files, discussions: [], mergeRequest: { title: 'ABC-1: x' } })
    for (const tickets of [
      async () => [],
      async () => {
        throw new Error('tracker down')
      },
      undefined,
    ]) {
      const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
      const lines: string[] = []
      // oxlint-disable-next-line no-await-in-loop -- one case after another
      await reviewMergeRequest(
        runOf({
          forge: requireReviewForge(forge),
          agent,
          ...(tickets && { tickets }),
          log: (line) => lines.push(line),
        }),
      )
      expect(tasks[0]?.prompt).not.toContain('issue tracker')
      expect(lines.some((line) => line.startsWith('ticket context'))).toBe(tickets !== undefined)
    }
  })

  test('without verification, unverified suspicions are dropped', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent } = fakeAgent({
      review: [
        review([
          {
            path: 'src/price.ts',
            line: 1,
            severity: 'major',
            category: 'bug',
            title: 'Maybe broken',
            body: 'b',
            unverified: true,
          },
        ]),
      ],
    })
    const data = await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), agent, options: { ...options, verify: false } }),
    )
    expect(data.comments).toEqual([])
    expect(data.refuted?.[0]?.reason).toBe('Not confirmed: the review ran no verification.')
  })

  test('a failing API changes hook leaves the section out', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        apiChanges: async () => {
          throw new Error('worktree failed')
        },
      }),
    )
    expect(tasks[0]?.prompt).not.toContain('Public API changes')
    expect(data.verdict).toBe('looks-good')
  })

  test('auto depth reviews a small change on main and a large one on deep', async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const small = fakeAgent({ review: [review([], 'looks-good')] })
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent: small.agent,
        options: { ...options, depth: 'auto' },
      }),
    )
    expect(small.tasks[0]?.tier).toBe('main')
    const large = fakeAgent({ review: [review([], 'looks-good')] })
    await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent: large.agent,
        options: { ...options, depth: 'auto', deepFromMinutes: 1 },
      }),
    )
    expect(large.tasks[0]?.tier).toBe('deep')
  })

  test('marks comments the forge rejected', async () => {
    const { forge } = fakeForge({ files, discussions: [], reject: () => 'line outside the diff' })
    const { agent } = fakeAgent({
      review: [
        review([
          {
            path: 'src/price.ts',
            line: 1,
            severity: 'minor',
            category: 'bug',
            title: 't',
            body: 'b',
          },
        ]),
      ],
    })
    const data = await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent }))
    expect(data.comments[0]).toMatchObject({ posted: false, error: 'line outside the diff' })
  })

  test('without an agent posts deterministic findings and approves when clean', async () => {
    const secrets: QualityCheck = {
      name: 'secrets',
      detect: async () => true,
      run: async () => ({
        issues: [
          {
            id: 'i',
            tool: 'gitleaks',
            rule: 'generic-api-key',
            category: 'lint',
            severity: 'info',
            message: 'console',
            file: 'src/price.ts',
            range: { start: { line: 4, column: 1 }, end: { line: 4, column: 5 } },
          },
        ],
      }),
    }
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        checks: { secrets },
        options: {
          ...options,
          includeChecks: ['secrets'],
          minSeverity: 'info',
          approve: 'when-clean',
        },
      }),
    )
    expect(data.comments.map((c) => c.source)).toEqual(['gitleaks'])
    expect(data.checks).toEqual([{ name: 'secrets', ok: true }])
    expect(data.approved).toBe(true)
    expect(submissions[0]?.event).toBe('approve')
  })

  test('skips merge requests over maxDiffLines once', async () => {
    const store = memoryStore()
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const run = runOf({
      forge: requireReviewForge(forge),
      analyses: store.analyses,
      options: { ...options, maxDiffLines: 2 },
    })
    const data = await reviewMergeRequest(run)
    expect(data.mode).toBe('skipped')
    expect(data.skipped).toContainEqual({ path: 'src/price.ts', reason: 'too-large' })
    expect(submissions[0]?.summary).toContain('more than the limit of 2')
    await store.analyses.add({
      repo,
      kind: 'review',
      ref: '!7',
      createdAt: '2026-10-30T00:00:00Z',
      data,
    })
    await reviewMergeRequest(run)
    expect(submissions).toHaveLength(1)
  })

  test('incremental: reviews new lines only, resolves fixed threads and replies to repeats', async () => {
    const store = memoryStore()
    const previousHead = 'p'.repeat(40)
    const previous: ReviewData = {
      mergeRequest: {
        id: 7,
        title: 't',
        webUrl: 'https://forge.example.com/acme/widget/-/merge_requests/7',
        sourceBranch: 's',
        targetBranch: 'main',
        author: 'jane',
      },
      head: previousHead,
      mode: 'full',
      verdict: 'needs-changes',
      summary: '',
      comments: [],
      threads: [],
      skipped: [],
      stats: {
        files: 1,
        changedLines: 4,
        dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
      },
      approved: false,
      checks: [],
    }
    await store.analyses.add({
      repo,
      kind: 'review',
      ref: '!7',
      createdAt: '2026-10-29T00:00:00Z',
      data: previous,
    })
    const thread = (id: string, path: string, line: number, body: string): Discussion => ({
      id,
      resolvable: true,
      resolved: false,
      notes: [
        {
          id,
          author: 'bot',
          body: `${body}\n\n${findingMarker(id)}`,
          createdAt: '',
          system: false,
        },
      ],
      position: { path, line, side: 'new', headSha: previousHead },
    })
    const discussions = [
      thread('fixed', 'src/price.ts', 2, 'Rounding missing: money must be rounded to cents.'),
      thread(
        'repeat',
        'src/price.ts',
        4,
        'Tax rate is hard-coded; read it from the config instead.',
      ),
      thread('gone', 'src/removed.ts', 1, 'Old problem'),
    ]
    const replied = (id: string, body: string, reply: string): Discussion => {
      const base = thread(id, 'src/price.ts', 1, body)
      return {
        ...base,
        notes: [
          ...base.notes,
          { id: `${id}-reply`, author: 'jane', body: reply, createdAt: '', system: false },
        ],
      }
    }
    discussions[0]!.notes[0]!.id = 501
    discussions.push(
      replied('claimed', 'Export is never imported anywhere.', 'Already used.'),
      replied('asked', 'Name shadows a global.', 'Which global do you mean?'),
    )
    const { forge, submissions, replies, resolved, compared, marksOn } = fakeForge({
      files,
      discussions,
      compare: [
        {
          oldPath: 'src/price.ts',
          newPath: 'src/price.ts',
          status: 'modified',
          diff: '@@ -3,1 +3,2 @@\n }\n+export const tax = 0.2\n',
        },
      ],
    })
    const { agent, tasks } = fakeAgent({
      review: [
        review(
          [
            {
              path: 'src/price.ts',
              line: 4,
              severity: 'minor',
              category: 'maintainability',
              title: 'Hard-coded tax rate',
              body: 'Tax rate is hard-coded; read it from the config.',
            },
            {
              path: 'src/price.ts',
              line: 2,
              severity: 'major',
              category: 'bug',
              title: 'Outside scope',
              body: 'x',
            },
          ],
          'looks-good',
        ),
      ],
      triage: [
        {
          threads: [
            { id: 'fixed', status: 'fixed', note: 'Rounding was added.' },
            { id: 'repeat', status: 'still-relevant', note: 'The rate is still a literal.' },
            { id: 'claimed', status: 'still-relevant', note: 'No import of it yet.' },
            {
              id: 'asked',
              status: 'still-relevant',
              note: 'Still shadowed.',
              needsAnswer: true,
            },
          ],
        },
      ],
    })
    const edits: [number, string][] = []
    forge.updateMergeRequestNote = async (_repo, _id, noteId, body) => {
      edits.push([noteId, body])
    }
    await forge.addNoteMark?.(repo.path, 7, 'claimed-reply', 'seen')
    await forge.addNoteMark?.(repo.path, 7, 'asked-reply', 'seen')
    const runner = createFakeRunner(() => ({ exitCode: 0 })).runner
    const data = await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), agent, runner, analyses: store.analyses }),
    )

    expect(compared).toEqual([[previousHead, HEAD]])
    expect(data.mode).toBe('incremental')
    expect(data.previousHead).toBe(previousHead)
    expect(tasks[0]?.prompt).toContain('4 + export const tax = 0.2')
    expect(tasks[0]?.prompt).toContain('2 ~   return a * b')
    expect(tasks[0]?.phase).toBe('update')
    expect(tasks[1]?.taskKind).toBe('triage')
    expect(tasks[1]?.phase).toBe('recheck')
    expect(tasks[1]?.tier).toBe('fast')
    expect(data.threads.map((t) => [t.discussionId, t.action])).toEqual([
      ['fixed', 'resolved'],
      ['repeat', 'replied'],
      ['gone', 'resolved'],
      ['claimed', 'kept'],
      ['asked', 'kept'],
    ])
    expect(resolved).toEqual(['fixed', 'gone'])
    expect(edits.map(([noteId]) => noteId)).toEqual([501])
    expect(edits[0]?.[1]).toContain(`_Fixed in \`${HEAD.slice(0, 8)}\`_`)
    expect(edits[0]?.[1]).toContain(findingMarker('fixed'))
    // A waiting reply the code does not settle is left to the replies run, whatever it says.
    expect(tasks[1]?.prompt).toContain('Reply of jane:\nWhich global do you mean?')
    expect(replies.some((r) => r.discussionId === 'claimed')).toBe(false)
    expect(replies.some((r) => r.discussionId === 'asked')).toBe(false)
    expect(marksOn('claimed-reply')).toEqual(['seen'])
    expect(marksOn('asked-reply')).toEqual(['seen'])
    expect(replies.find((r) => r.discussionId === 'repeat')?.body).toContain('Still applies')
    // The repeat is answered in its thread; line 2 was reviewed before.
    expect(data.comments).toEqual([])
    expect(data.stats.dropped).toMatchObject({ duplicates: 1, invalid: 1 })
    expect(submissions[0]?.summary).toContain('2 resolved, 3 still open')
  })

  test('falls back to a full review after a force push', async () => {
    const store = memoryStore()
    await store.analyses.add({
      repo,
      kind: 'review',
      ref: '!7',
      createdAt: '2026-10-29T00:00:00Z',
      data: {
        ...(await reviewMergeRequest(
          runOf({ forge: requireReviewForge(fakeForge({ files, discussions: [] }).forge) }),
        )),
        head: 'old',
      },
    })
    const { forge, compared } = fakeForge({ files, discussions: [] })
    const runner = createFakeRunner(() => ({ exitCode: 1 })).runner
    const data = await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), runner, analyses: store.analyses }),
    )
    expect(data.mode).toBe('full')
    expect(compared).toEqual([])
  })

  test('reviews only the changes since an amended head on the same base', async () => {
    const store = memoryStore()
    await store.analyses.add({
      repo,
      kind: 'review',
      ref: '!7',
      createdAt: '2026-10-29T00:00:00Z',
      data: {
        ...(await reviewMergeRequest(
          runOf({ forge: requireReviewForge(fakeForge({ files, discussions: [] }).forge) }),
        )),
        head: 'old',
      },
    })
    const { forge, compared } = fakeForge({ files, discussions: [], compare: files })
    // `old` is no ancestor of the head, but the merge request's base is an ancestor of `old`.
    const runner = createFakeRunner((command) => ({
      exitCode: command.at(-1) === 'old' ? 0 : 1,
    })).runner
    const data = await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), runner, analyses: store.analyses }),
    )
    expect(data.mode).toBe('incremental')
    expect(data.previousHead).toBe('old')
    expect(compared).toEqual([['old', HEAD]])
  })

  test('replaced steps are used', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        steps: {
          deterministic: async () => ({
            candidates: [
              {
                path: 'src/price.ts',
                line: 1,
                severity: 'critical',
                category: 'security',
                title: 'Custom',
                body: 'b',
                source: 'custom',
              },
            ],
            checks: [],
          }),
        },
      }),
    )
    expect(data.comments.map((c) => c.source)).toEqual(['custom'])
    expect(data.verdict).toBe('needs-changes')
    expect(submissions).toHaveLength(1)
  })

  test('requireReviewForge names missing methods', () => {
    expect(() => requireReviewForge({ kind: 'x' } as never)).toThrow('getMergeRequest')
  })
})

const summaryThread = (id: string, author: string, extra: Partial<Discussion> = {}) => ({
  id,
  resolvable: true,
  resolved: false,
  notes: [
    {
      id,
      author,
      body: `### Holtkeeper review: Needs changes\n\nOlder run.\n\n${summaryMarker('o'.repeat(40))}`,
      createdAt: '',
      system: false,
    },
  ],
  ...extra,
})
const earlier = (): Discussion[] => [
  summaryThread('old-summary', 'holtkeeper'),
  summaryThread('done-summary', 'holtkeeper', { resolved: true }),
  summaryThread('quoted-summary', 'jane'),
  summaryThread('inline-summary', 'holtkeeper', {
    position: { path: 'src/price.ts', line: 2, side: 'new', headSha: HEAD },
  }),
  {
    id: 'finding',
    resolvable: true,
    resolved: false,
    notes: [
      {
        id: 'finding',
        author: 'holtkeeper',
        body: `Widget leaks.\n\n${findingMarker('f-1')}`,
        createdAt: '',
        system: false,
      },
    ],
    position: { path: 'src/price.ts', line: 2, side: 'new', headSha: HEAD },
  },
]

const setup = (
  verdict?: AgentReview['verdict'],
  resolveSummary?: ReviewOptions['resolveSummary'],
) => {
  const fake = fakeForge({ files, discussions: earlier(), summaryAuthor: 'holtkeeper' })
  const lines: string[] = []
  const run = runOf({
    forge: requireReviewForge(fake.forge),
    botUsername: 'holtkeeper',
    log: (line) => lines.push(line),
    ...(verdict ? { agent: fakeAgent({ review: [review([], verdict)] }).agent } : {}),
    ...(resolveSummary ? { options: { ...options, resolveSummary } } : {}),
  })
  return { ...fake, run, lines }
}

describe('summary threads', () => {
  test('a clean run resolves its own summary and earlier ones of our account', async () => {
    const { run, resolved, submissions } = setup('looks-good')
    const data = await reviewMergeRequest(run)
    expect(data.verdict).toBe('looks-good')
    expect(submissions).toHaveLength(1)
    expect(resolved).toEqual(['old-summary', 'summary-1'])
  })

  test('summary threads are not finding threads', () => {
    expect(openThreads(earlier(), 'holtkeeper').map((t) => t.discussionId)).toEqual([
      'inline-summary',
      'finding',
    ])
    expect(summaryThreads(earlier(), 'holtkeeper')).toEqual(['old-summary'])
    expect(summaryThreads(earlier(), 'jane')).toEqual(['quoted-summary'])
  })

  test('a needs-changes run resolves nothing', async () => {
    const { run, resolved } = setup('needs-changes')
    expect((await reviewMergeRequest(run)).verdict).toBe('needs-changes')
    expect(resolved).toEqual([])
  })

  test('never resolves nothing, always resolves after needs-changes too', async () => {
    const never = setup('looks-good', 'never')
    await reviewMergeRequest(never.run)
    expect(never.resolved).toEqual([])

    const always = setup('needs-changes', 'always')
    await reviewMergeRequest(always.run)
    expect(always.resolved).toEqual(['old-summary', 'summary-1'])
  })

  test('a forge without resolveDiscussion skips quietly', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: earlier() })
    const listed: number[] = []
    const bare = {
      ...forge,
      resolveDiscussion: undefined,
      listDiscussions: async () => {
        listed.push(1)
        return earlier()
      },
    }
    const data = await reviewMergeRequest(runOf({ forge: requireReviewForge(bare) }))
    expect(data.verdict).toBe('looks-good')
    expect(submissions).toHaveLength(1)
    expect(listed).toEqual([1])
  })

  test('a failing resolve does not fail the review', async () => {
    const { run, lines } = setup()
    const failing = {
      ...run.forge,
      resolveDiscussion: async (_repo: string, _id: number, discussionId: string) => {
        if (discussionId === 'old-summary') throw new Error('comments are off')
      },
    }
    const data = await reviewMergeRequest({ ...run, forge: failing })
    expect(data.verdict).toBe('looks-good')
    expect(lines).toContain('resolving summary thread old-summary failed: comments are off')
    expect(lines).toContain('resolved summary thread summary-1')
  })

  test('without any known account nothing is resolved', async () => {
    const { forge, resolved } = fakeForge({
      files,
      discussions: earlier(),
      summaryAuthor: 'holtkeeper',
    })
    const lines: string[] = []
    await reviewMergeRequest(
      runOf({ forge: requireReviewForge(forge), log: (line) => lines.push(line) }),
    )
    expect(resolved).toEqual([])
    expect(lines).toContain('resolving summary threads skipped: the forge account is unknown')
  })

  test('the token account wins over a stale bot username', async () => {
    const { forge, resolved } = fakeForge({
      files,
      discussions: earlier(),
      summaryAuthor: 'holtkeeper',
    })
    const withUser = {
      ...forge,
      getCurrentUser: async () => ({ username: 'holtkeeper', name: 'H' }),
    }
    await reviewMergeRequest(runOf({ forge: requireReviewForge(withUser), botUsername: 'jane' }))
    expect(resolved).toEqual(['old-summary', 'summary-1'])
  })

  test('without a bot username the token account decides what is ours', async () => {
    const { forge, resolved } = fakeForge({
      files,
      discussions: earlier(),
      summaryAuthor: 'holtkeeper',
    })
    const withUser = {
      ...forge,
      getCurrentUser: async () => ({ username: 'HoltKeeper', name: 'H' }),
    }
    await reviewMergeRequest(runOf({ forge: requireReviewForge(withUser) }))
    expect(resolved).toEqual(['old-summary', 'summary-1'])
  })
})

const splitAnswer = (texts: Record<string, string | undefined>) => ({
  splittable: true,
  reason: '',
  direction: 'Merge prices first, then gadgets.',
  texts,
})

describe('review size', () => {
  const twoFiles = [
    ...files,
    {
      oldPath: 'src/gadget.ts',
      newPath: 'src/gadget.ts',
      status: 'added' as const,
      diff: addedFile(['export const gadget = 1']),
    },
  ]
  const strict = { enabled: true, largeMinutes: 5, tooLargeMinutes: 5 }

  test('a small merge request gets the estimated time only, lockfiles left out', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const { agent, tasks } = fakeAgent({ review: [review([], 'looks-good')] })
    const data = await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent }))
    expect(data.size).toEqual({
      minutes: 11,
      level: 'ok',
      files: 1,
      lines: 4,
      groups: 0,
      model: 'agent',
    })
    expect(data.human).toMatchObject({
      minutes: 2,
      band: 'quick',
      readableLines: 4,
      excludedLines: 1,
      leftOut: ['lockfile'],
    })
    const summary = submissions[0]?.summary ?? ''
    expect(summary.split('\n\n')[1]).toStartWith(
      '**~2 min to review** · Quick<br>\n**Must fix** 0 · **Should fix** 0',
    )
    expect(summary).not.toContain('lines to read')
    expect(tasks.map((task) => task.taskKind)).not.toContain('review-split')
  })

  test('the first message shows the live status image right under its heading', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const { agent } = fakeAgent({ review: [review([], 'looks-good')] })
    await reviewMergeRequest({
      ...runOf({ forge: requireReviewForge(forge), agent }),
      intro: { liveStatus: 'https://hk.example/badge/review/abc.svg' },
    })
    const lines = (submissions[0]?.summary ?? '').split('\n\n')
    expect(lines[1]).toMatch(
      /^!\[Live status: done, no findings\]\(https:\/\/hk\.example\/badge\/review\/abc\.svg\?v=\w+\)<br>\n\*\*~2 min to review\*\* · Quick<br>\n\*\*Must fix\*\* 0/,
    )
  })

  test('the visible part of a full summary fits the pixel budget', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const { agent } = fakeAgent({
      review: [
        {
          ...review([
            {
              path: 'src/price.ts',
              line: 2,
              severity: 'major',
              category: 'bug',
              title: 'Rounding missing',
              body: 'Money must be rounded to cents.',
            },
          ]),
          summary:
            'Not ready: the price total drops fractions of a cent, so carts with many items are off by a few cents. Round to cents once at the end of the sum. The rest of the change holds up.\n\nNot reviewed, a review pass failed on these files: `src/cart.ts`, `src/tax.ts`.',
          brief: {
            does: 'Moves the price total of the cart into a shared helper and adds a quantity limit. Checkout and the cart page now call the same function.',
          },
        },
      ],
    })
    const buttons = [
      button('edit-review', 'Edit REVIEW.md', 'edit-file'),
      button('repo-settings', 'Repository settings', 'settings'),
      button('no-auto-review', 'No auto-review for this MR', 'eye-off'),
      button('my-preferences', 'My review preferences', 'user'),
      button('auto-approve-rules', 'Auto-approve rules', 'shield-check'),
    ]
    const counts: [string, string, number, 'red' | 'amber' | 'violet' | 'green'][] = [
      ['must', 'Must fix', 8, 'red'],
      ['should', 'Should fix', 4, 'amber'],
      ['suggestions', 'Suggestions', 3, 'violet'],
      ['images', 'Images checked', 3, 'green'],
    ]
    const images = new Map<string, string>([
      [
        'https://hk.example/badge/review/abc.svg',
        statusBadge({
          state: 'done',
          agentsRunning: 0,
          agentsTotal: 4,
          elapsedMs: 312_000,
          findings: 12,
          images: 3,
        }),
      ],
      ['https://hk.example/badge/time.svg', timeBadge({ minutes: 80, band: 'split' })],
      ...counts.map(
        ([kind, label, count, tone]) =>
          [
            `https://hk.example/badge/count/${kind}.svg`,
            countChipBadge({ label, count, tone }),
          ] as [string, string],
      ),
      [
        'https://hk.example/badge/card/en/mcp-compact.svg',
        bannerBadge({
          tone: 'violet',
          icon: 'link',
          text: 'Holtkeeper can answer your coding agent too: packages, docs, usage, vulnerabilities.',
          action: 'Connect MCP ›',
        }),
      ],
      ...buttons.map((each) => [each.image, each.svg] as [string, string]),
    ])
    await reviewMergeRequest({
      ...runOf({
        forge: requireReviewForge(forge),
        agent,
        guide: async () => ({ ...guideOf('Check money.', ['REVIEW.md']), reviewMd: 'repo' }),
      }),
      intro: {
        liveStatus: 'https://hk.example/badge/review/abc.svg',
        liveProgress: 'https://hk.example/reviews',
        timeBadge: () => 'https://hk.example/badge/time.svg',
        countChip: (kind) => `https://hk.example/badge/count/${kind}.svg`,
        editReview: buttons[0]!,
        buttons: buttons.slice(1),
        mcpPromo: {
          url: 'https://hk.example/agents',
          banner: 'https://hk.example/badge/card/en/mcp-compact.svg',
        },
      },
    })
    const summary = submissions[0]?.summary ?? ''
    const visible = summary.slice(0, summary.indexOf('<details>'))
    expect(summary.split('\n\n')[1]).toMatch(/badge\/time\.svg\)\]\([^)]+\)<br>\n\[!\[Must fix/)
    expect(visible).toContain('badge/card/en/mcp-compact.svg')
    expect(visible).toContain('my-preferences')
    expect(visible).toContain('auto-approve-rules')
    expect(visible).toContain('**What this MR does**')
    expect(visible).toContain('**Is it ready to merge**<br>\nNot ready: the price total')
    expect(visible).toContain('Round to cents once at the end of the sum.\n\n')
    expect(visible).not.toContain('holds up')
    expect(visible).not.toContain('Not reviewed')
    expect(visibleHeight(visible, images)).toBeLessThanOrEqual(SUMMARY_PIXEL_BUDGET)
  })

  test("the agent's own estimate is used within the bounds and kept by incremental runs", async () => {
    const { forge } = fakeForge({ files, discussions: [] })
    const { agent } = fakeAgent({ review: [{ ...review([], 'looks-good'), reviewMinutes: 15 }] })
    const data = await reviewMergeRequest(runOf({ forge: requireReviewForge(forge), agent }))
    expect(data.size).toMatchObject({ minutes: 15, agentMinutes: 15, model: 'agent' })
    const greedy = fakeAgent({ review: [{ ...review([], 'looks-good'), reviewMinutes: 600 }] })
    const capped = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(fakeForge({ files, discussions: [] }).forge),
        agent: greedy.agent,
      }),
    )
    expect(capped.size).toMatchObject({ minutes: 22, agentMinutes: 600 })
  })

  test('a too-large merge request gets the advice to split, no plan, and the note for AI agents', async () => {
    const { forge, submissions } = fakeForge({ files: twoFiles, discussions: [] })
    const { agent, tasks } = fakeAgent({
      review: [
        {
          ...review([], 'looks-good'),
          walkthrough: [{ files: ['src/price.ts'], change: 'Adds prices.' }],
          effort: 3,
        },
      ],
      'review-split': [
        splitAnswer({
          estimate: 'Translated estimate.',
          limit: 'Translated limit.',
          split: 'Translated split.',
          ai: 'Translated AI note.',
        }),
      ],
    })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        agent,
        options: { ...options, sizeAdvice: strict, language: 'German' },
      }),
    )
    expect(data.size?.level).toBe('too-large')
    expect(data.size?.advice?.direction).toBeUndefined()
    expect(data.size?.advice?.parts).toBeUndefined()
    const split = tasks.find((task) => task.taskKind === 'review-split')
    expect(split?.prompt).toContain('Adds prices.')
    expect(split?.prompt).not.toContain('bun.lock')
    expect(split?.system).toContain('in German')
    const summary = submissions[0]?.summary ?? ''
    expect(data.size?.advice?.texts.split).toBe('Translated split.')
    expect(summary).not.toContain('Translated')
    expect(summary).not.toContain('Merge prices first')
    expect(data.usage?.turns).toBe(4)
  })

  test('without an agent the advice is in English, with no plan', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        options: {
          ...options,
          sizeAdvice: { enabled: true, largeMinutes: 5, tooLargeMinutes: 60 },
        },
      }),
    )
    expect(data.size?.level).toBe('large')
    expect(data.size?.advice?.texts.limit).toBeUndefined()
    expect(data.size?.advice?.texts.split).toContain('Consider splitting it')
    expect(submissions[0]?.summary).not.toContain('Consider splitting it')
    expect(submissions[0]?.summary).not.toContain('AI agent')
  })

  test('sizeAdvice off leaves the size out', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        options: { ...options, sizeAdvice: { enabled: false } },
      }),
    )
    expect(data.size).toBeUndefined()
    expect(submissions[0]?.summary).not.toContain('review time')
  })

  test('incremental runs repeat the advice only when the level gets worse', async () => {
    const previousHead = 'p'.repeat(40)
    const reviewOnTopOf = async (level: 'large' | 'too-large') => {
      const store = memoryStore()
      const previous: ReviewData = {
        ...(await reviewMergeRequest(
          runOf({ forge: requireReviewForge(fakeForge({ files, discussions: [] }).forge) }),
        )),
        head: previousHead,
      }
      previous.size = { minutes: 5, level, files: 1, lines: 4, groups: 1, agentMinutes: 8 }
      await store.analyses.add({
        repo,
        kind: 'review',
        ref: '!7',
        createdAt: '2026-10-29T00:00:00Z',
        data: previous,
      })
      const { forge } = fakeForge({
        files,
        discussions: [],
        compare: [
          {
            oldPath: 'src/price.ts',
            newPath: 'src/price.ts',
            status: 'modified',
            diff: '@@ -3,1 +3,2 @@\n }\n+export const tax = 0.2\n',
          },
        ],
      })
      const { agent, tasks } = fakeAgent({
        review: [{ ...review([], 'looks-good'), reviewMinutes: 300 }],
        'review-split': [],
      })
      const data = await reviewMergeRequest(
        runOf({
          forge: requireReviewForge(forge),
          agent,
          runner: createFakeRunner(() => ({ exitCode: 0 })).runner,
          analyses: store.analyses,
          options: { ...options, sizeAdvice: strict },
        }),
      )
      return { data, tasks }
    }
    const same = await reviewOnTopOf('too-large')
    expect(same.data.mode).toBe('incremental')
    expect(same.data.size).toMatchObject({
      level: 'too-large',
      lines: 4,
      groups: 1,
      agentMinutes: 8,
      minutes: 8,
    })
    expect(same.data.size?.advice).toBeUndefined()
    expect(same.tasks.map((task) => task.taskKind)).not.toContain('review-split')

    const worse = await reviewOnTopOf('large')
    expect(worse.data.size?.advice?.texts.limit).toContain('more than a person can review')
  })

  test('a merge request over maxDiffLines gets the advice in its skip note', async () => {
    const { forge, submissions } = fakeForge({ files, discussions: [] })
    const data = await reviewMergeRequest(
      runOf({
        forge: requireReviewForge(forge),
        options: { ...options, maxDiffLines: 2, sizeAdvice: strict },
      }),
    )
    expect(data.mode).toBe('skipped')
    expect(data.size?.level).toBe('too-large')
    expect(submissions[0]?.summary).toContain('more than the limit of 2')
    expect(data.size?.advice?.texts.limit).toContain('more than a person can review thoroughly')
  })
})

const file = (path: string, status: DiffFile['status'] = 'modified'): DiffFile => ({
  oldPath: path,
  newPath: path,
  status,
  diff: '',
})

const open = (discussionId: string, path: string): OpenThread => ({
  discussionId,
  path,
  line: 1,
  text: 'x',
  ours: true,
})

describe('threadsToRecheck', () => {
  const diff = {
    refs: { baseSha: 'b', startSha: 's', headSha: 'h' },
    files: [file('src/widget.ts'), file('src/widget.test.ts')],
  }
  const threads = [
    open('untouched', 'src/widget.ts'),
    open('touched', 'src/widget.test.ts'),
    open('left', 'src/gone.ts'),
    { ...open('theirs', 'src/widget.ts'), ours: false },
  ]

  test('after new commits rechecks every open thread, the changed files first', () => {
    const result = threadsToRecheck({ diff, threads }, { since: [file('src/widget.test.ts')] })
    expect(result.recheck.map((t) => t.discussionId)).toEqual(['touched', 'untouched'])
    expect(result.gone.map((t) => t.discussionId)).toEqual(['left'])
    expect(result.changed).toEqual(['src/widget.test.ts'])
  })

  test('threads a person replied in come first', () => {
    const replied = {
      ...open('replied', 'src/widget.ts'),
      reply: { noteId: 5, author: 'jane', text: 'Fixed' },
    }
    const result = threadsToRecheck(
      { diff, threads: [...threads, replied] },
      { since: [file('src/widget.test.ts')] },
    )
    expect(result.recheck.map((t) => t.discussionId)).toEqual(['replied', 'touched', 'untouched'])
  })

  test('rechecks nothing when no file changed since the last review', () => {
    expect(threadsToRecheck({ diff, threads }, { since: [] }).recheck).toEqual([])
  })
})
