import { describe, expect, test } from 'bun:test'

import { createFakeRunner } from '@holtkeeper/exec/testing'
import { memoryStore } from '@holtkeeper/store/memory'

import { HEAD, addedFile, fakeAgent, fakeForge, guideOf } from '../test/fakes.ts'
import { reviewAnalysis, reviewMetrics, reviewMetricsSchema } from './analysis.ts'
import { createReviewAnalyzer, reviewOptionsSchema } from './analyzer.ts'
import { requireReviewForge } from './pipeline.ts'
import { type ReviewData, reviewDataSchema } from './schema.ts'

const repo = { forge: 'work', path: 'games/a' }

const data = (extra: Partial<ReviewData> = {}): ReviewData => ({
  mergeRequest: {
    id: 7,
    title: 'Add pricing',
    webUrl: 'https://x/7',
    sourceBranch: 'f',
    targetBranch: 'main',
    author: 'jane',
  },
  head: HEAD,
  mode: 'full',
  verdict: 'needs-changes',
  summary: 'Summary text.',
  comments: [
    {
      id: 'a',
      path: 'src/p.ts',
      line: 3,
      startLine: 2,
      severity: 'major',
      category: 'bug',
      title: 'Rounding',
      body: 'Round money.',
      source: 'agent',
      suggestion: { replacement: 'x\ny', original: 'a\nb' },
      posted: true,
    },
    {
      id: 'b',
      path: 'src/p.ts',
      line: 9,
      severity: 'minor',
      category: 'style',
      title: 'Rejected',
      body: 'b',
      source: 'oxlint',
      posted: false,
      error: 'bad line',
    },
  ],
  threads: [{ discussionId: 'd', action: 'resolved', path: 'src/p.ts', line: 1, reason: 'fixed' }],
  skipped: [{ path: 'bun.lock', reason: 'ignored' }],
  stats: {
    files: 1,
    changedLines: 10,
    dropped: { belowSeverity: 2, overLimit: 0, duplicates: 1, invalid: 0 },
  },
  approved: false,
  checks: [{ name: 'lint', ok: false, error: 'boom' }],
  usage: { turns: 4, costUsd: 0.12 },
  ...extra,
})

const record = (d: ReviewData, createdAt = '2026-10-30T00:00:00Z') => ({
  id: createdAt,
  repo,
  kind: 'review',
  ref: '!7',
  createdAt,
  data: d,
})

const reviewWith = async (
  change: { sourceBranch?: string; targetBranch?: string; author?: string },
  options: Record<string, unknown> = {},
) => {
  const { forge, submissions } = fakeForge({
    files: [{ oldPath: 'a.ts', newPath: 'a.ts', status: 'added', diff: addedFile(['x']) }],
    discussions: [],
  })
  const review = requireReviewForge(forge)
  const changed = {
    ...review,
    getMergeRequest: async (path: string, id: number) => ({
      ...(await review.getMergeRequest(path, id)),
      ...change,
    }),
  }
  const { agent, tasks } = fakeAgent({
    review: [{ comments: [], summary: 'Fine.', verdict: 'looks-good' }],
  })
  const { runner, calls } = createFakeRunner(() => ({ stdout: `${HEAD}\n` }))
  const result = await createReviewAnalyzer({ botUsername: 'holtkeeper' }).run({
    repo,
    dir: '/nonexistent',
    forge: changed,
    agent,
    runner,
    options: reviewOptionsSchema.parse({ mergeRequest: 7, ...options }),
  })
  return { data: result.data, submissions, tasks, calls }
}

const declineThread = (id: string) => ({
  id,
  resolvable: true,
  resolved: false,
  notes: [
    {
      id: 1,
      author: 'bot',
      body: 'x <!-- holtkeeper:review id=f -->',
      createdAt: '',
      system: false,
    },
    { id: 2, author: 'jane', body: 'Floats are fine in charts.', createdAt: '', system: false },
  ],
})

describe('reviewAnalysis', () => {
  test('validates its data', () => {
    expect(reviewAnalysis.schema.safeParse(data()).success).toBe(true)
  })

  test('report has the sections, non-applicable suggestions and comparisons', () => {
    const previous = data({ comments: [{ ...data().comments[0]!, id: 'old', title: 'Old' }] })
    const report = reviewAnalysis.toReport(record(data()), record(previous, '2026-10-29T00:00:00Z'))
    expect(report.sections.map((s) => s.id)).toEqual([
      'summary',
      'findings',
      'suggestions',
      'threads',
      'not-reviewed',
    ])
    const changes = report.sections[2]?.blocks[0]
    expect(changes?.type === 'changes' && changes.applicable).toBe(false)
    expect(changes?.type === 'changes' && changes.items[0]?.diff[0]?.hunks[0]?.newStart).toBe(2)
    const issues = report.sections[1]?.blocks.find(
      (b) => b.type === 'issues' && b.title === 'Comments',
    )
    expect(issues?.type === 'issues' && issues.items.map((i) => i.tags)).toEqual([
      ['major', 'bug', 'agent', 'suggestion', 'new'],
      ['minor', 'style', 'oxlint', 'rejected'],
    ])
    const gone = report.sections[1]?.blocks.find(
      (b) => b.type === 'issues' && b.title === 'No longer reported',
    )
    expect(gone?.type === 'issues' && gone.items.map((i) => i.id)).toEqual(['old'])
    const notReviewed = report.sections[4]?.blocks[0]
    expect(notReviewed?.type === 'table' && notReviewed.rows.length).toBe(4)
    expect(report.metrics.find((m) => m.id === 'comments')).toMatchObject({ value: 1, delta: 0 })
    expect(report.metrics.find((m) => m.id === 'cost')?.value).toBe('$0.12')
  })

  test('does not compare with another merge request', () => {
    const other = data({ mergeRequest: { ...data().mergeRequest, id: 8 } })
    const report = reviewAnalysis.toReport(record(data()), record(other))
    expect(report.subject?.compareTo).toBeUndefined()
    expect(report.metrics.find((m) => m.id === 'comments')?.delta).toBeUndefined()
  })
})

describe('review analyzer', () => {
  test('options: defaults and string forms from commands', () => {
    const parsed = reviewOptionsSchema.parse({
      mergeRequest: '7',
      includeChecks: 'secrets',
    })
    expect(parsed).toMatchObject({
      mergeRequest: 7,
      mode: 'auto',
      maxComments: 15,
      minSeverity: 'minor',
      approve: 'never',
      includeChecks: ['secrets'],
    })
    expect(parsed.ignore).toContain('**/*.lock')
    expect(
      reviewOptionsSchema.parse({ mergeRequest: 1, includeChecks: 'true' }).includeChecks,
    ).toBe(true)
    expect(reviewOptionsSchema.safeParse({}).success).toBe(false)
  })

  test('runs the review and stores it under !<iid>', async () => {
    const store = memoryStore()
    const { forge, submissions } = fakeForge({
      files: [{ oldPath: 'a.ts', newPath: 'a.ts', status: 'added', diff: addedFile(['x']) }],
      discussions: [],
    })
    const asked: unknown[] = []
    const analyzer = createReviewAnalyzer({
      guideFor: async (target, request) => {
        asked.push({ target, request })
        return guideOf('# Repository rules\n\nFolder rule.')
      },
    })
    const { agent, tasks } = fakeAgent({
      review: [{ comments: [], summary: 'Fine.', verdict: 'looks-good' }],
    })
    const result = await analyzer.run({
      repo,
      dir: '/nonexistent',
      forge,
      agent,
      runner: createFakeRunner(() => ({ stdout: `${HEAD}\n` })).runner,
      history: { analyses: store.analyses },
      options: reviewOptionsSchema.parse({ mergeRequest: 7 }),
    })
    expect(result.ref).toBe('!7')
    expect(result.data.verdict).toBe('looks-good')
    expect(tasks[0]?.context).toContain('Folder rule.')
    expect(asked).toEqual([
      {
        target: repo,
        request: { repoFiles: [], files: ['a.ts'], targetBranch: 'main' },
      },
    ])
    expect(submissions).toHaveLength(1)
  })

  test('a release merge request into the default branch gets the overview and auto-approve', async () => {
    const { forge, notes } = fakeForge({ files: [], discussions: [] })
    const review = requireReviewForge(forge)
    const release = {
      ...review,
      getMergeRequest: async (path: string, id: number) => ({
        ...(await review.getMergeRequest(path, id)),
        sourceBranch: 'develop',
        targetBranch: 'main',
      }),
      getRepository: async () => ({
        path: repo.path,
        defaultBranch: 'main',
        webUrl: 'https://gitlab.test/games/a',
      }),
      listCommits: async () => [],
      listMergeRequests: async () => [],
      listPipelines: async () => [],
      postMergeRequestNote: async (_repo: string, _id: number, body: string) => {
        notes.push(body)
        return { noteId: 1 }
      },
    }
    const handed: string[] = []
    const { agent } = fakeAgent({})
    const result = await createReviewAnalyzer({
      botUsername: 'holtkeeper',
      release: { blockedPaths: async () => [] },
      autoApprove: async (input) => void handed.push(input.kind),
    }).run({
      repo,
      dir: '/nonexistent',
      forge: release as never,
      agent,
      runner: createFakeRunner(() => ({ stdout: `${HEAD}\n` })).runner,
      options: reviewOptionsSchema.parse({ mergeRequest: 7 }),
    })
    expect(result.data).toMatchObject({
      mode: 'skipped',
      release: { version: '0.1.0', tag: 'v0.1.0' },
    })
    expect(notes[0]).toContain('<!-- holtkeeper:release -->')
    expect(notes[0]).toContain('/-/tags/new?ref=main&tag_name=v0.1.0')
    expect(handed).toEqual(['release'])
  })

  test('a release merge request from an integration default branch into main gets the overview and auto-approve', async () => {
    const { forge, notes } = fakeForge({ files: [], discussions: [] })
    const review = requireReviewForge(forge)
    const release = {
      ...review,
      getMergeRequest: async (path: string, id: number) => ({
        ...(await review.getMergeRequest(path, id)),
        sourceBranch: 'development',
        targetBranch: 'main',
      }),
      getRepository: async () => ({
        path: repo.path,
        defaultBranch: 'development',
        webUrl: 'https://gitlab.test/games/a',
      }),
      listCommits: async () => [],
      listMergeRequests: async () => [],
      listPipelines: async () => [],
      postMergeRequestNote: async (_repo: string, _id: number, body: string) => {
        notes.push(body)
        return { noteId: 1 }
      },
    }
    const handed: string[] = []
    const { agent } = fakeAgent({})
    const result = await createReviewAnalyzer({
      botUsername: 'holtkeeper',
      release: { blockedPaths: async () => [] },
      autoApprove: async (input) => void handed.push(input.kind),
    }).run({
      repo,
      dir: '/nonexistent',
      forge: release as never,
      agent,
      runner: createFakeRunner(() => ({ stdout: `${HEAD}\n` })).runner,
      options: reviewOptionsSchema.parse({ mergeRequest: 7 }),
    })
    expect(result.data).toMatchObject({
      mode: 'skipped',
      release: { version: '0.1.0', tag: 'v0.1.0' },
    })
    expect(notes[0]).toContain('<!-- holtkeeper:release -->')
    expect(notes[0]).toContain('/-/tags/new?ref=main&tag_name=v0.1.0')
    expect(handed).toEqual(['release'])
  })

  test('releaseOnly leaves non-release merge requests untouched without reviewing', async () => {
    const { forge, notes } = fakeForge({ files: [], discussions: [] })
    const { agent, tasks } = fakeAgent({})
    const handed: string[] = []
    const result = await createReviewAnalyzer({
      botUsername: 'holtkeeper',
      release: { blockedPaths: async () => [] },
      autoApprove: async (input) => void handed.push(input.kind),
    }).run({
      repo,
      dir: '/nonexistent',
      forge: requireReviewForge(forge),
      agent,
      runner: createFakeRunner(() => ({ stdout: `${HEAD}\n` })).runner,
      options: reviewOptionsSchema.parse({ mergeRequest: 7, releaseOnly: true }),
    })
    expect(result.data).toMatchObject({ mode: 'skipped', verdict: 'skipped' })
    expect(notes).toEqual([])
    expect(tasks).toEqual([])
    expect(handed).toEqual([])
  })

  test('draft and merged release merge requests get no release overview or auto-approve', async () => {
    for (const override of [{ draft: true }, { state: 'merged' as const }]) {
      const { forge, notes } = fakeForge({
        files: [],
        discussions: [],
        mergeRequest: { sourceBranch: 'develop', targetBranch: 'main', ...override },
      })
      const review = requireReviewForge(forge)
      const handed: string[] = []
      const { agent } = fakeAgent({})
      await createReviewAnalyzer({
        botUsername: 'holtkeeper',
        release: { blockedPaths: async () => [] },
        autoApprove: async (input) => void handed.push(input.kind),
      }).run({
        repo,
        dir: '/nonexistent',
        forge: {
          ...review,
          getRepository: async () => ({
            path: repo.path,
            defaultBranch: 'main',
            webUrl: 'https://gitlab.test/games/a',
          }),
        } as never,
        agent,
        runner: createFakeRunner(() => ({ stdout: `${HEAD}\n` })).runner,
        options: reviewOptionsSchema.parse({ mergeRequest: 7 }),
      })
      expect(notes).toEqual([])
      expect(handed).toEqual([])
    }
  })

  test('release merge requests are not reviewed unless forced', async () => {
    const release = await reviewWith({ sourceBranch: 'develop', targetBranch: 'main' })
    expect(release.data).toMatchObject({ mode: 'skipped', verdict: 'skipped' })
    expect(release.data.summary).toContain('release merge request develop → main')
    expect([release.submissions, release.tasks, release.calls]).toEqual([[], [], []])

    const own = await reviewWith({ author: 'holtkeeper' })
    expect(own.data.mode).not.toBe('skipped')

    const forced = await reviewWith(
      { sourceBranch: 'develop', targetBranch: 'main' },
      { force: 'true' },
    )
    expect(forced.data.verdict).toBe('looks-good')
    expect(forced.submissions).toHaveLength(1)

    const configured = await reviewWith(
      { sourceBranch: 'develop', targetBranch: 'main' },
      { releaseBranches: 'release/*:main' },
    )
    expect(configured.data.verdict).toBe('looks-good')
  })

  test('replies answers the threads instead of reviewing', async () => {
    const { forge, replies, submissions } = fakeForge({
      files: [],
      discussions: [
        {
          id: 'd1',
          resolvable: true,
          resolved: false,
          notes: [
            {
              id: 1,
              author: 'bot',
              body: 'x <!-- holtkeeper:review id=f -->',
              createdAt: '',
              system: false,
            },
            { id: 2, author: 'jane', body: 'why?', createdAt: '', system: false },
          ],
        },
      ],
    })
    const { agent } = fakeAgent({
      review: [{ action: 'explain', body: 'Because.', resolve: false }],
    })
    const result = await createReviewAnalyzer().run({
      repo,
      forge,
      agent,
      runner: createFakeRunner().runner,
      options: reviewOptionsSchema.parse({ mergeRequest: 7, replies: true }),
    })
    expect(result.data.mode).toBe('reply')
    expect(result.data.threads).toEqual([
      { discussionId: 'd1', action: 'replied', reason: 'explain' },
    ])
    expect(replies).toHaveLength(1)
    expect(submissions).toEqual([])
  })

  test('an accepted decline with a reason becomes a REVIEW.md suggestion; a first pushback does not', async () => {
    const { forge } = fakeForge({
      files: [],
      discussions: [declineThread('d1'), declineThread('d2')],
    })
    const { agent } = fakeAgent({
      review: [
        {
          answers: [
            {
              id: 'd1',
              action: 'explain',
              body: 'Left to you.',
              resolve: true,
              proposal: 'Allow floats in chart scaling code.',
            },
            {
              id: 'd2',
              action: 'explain',
              body: 'The risk is rounding drift.',
              resolve: false,
              proposal: 'Ignore rounding.',
            },
          ],
        },
      ],
    })
    const added: unknown[] = []
    const analyzer = createReviewAnalyzer({
      proposals: { add: async (target, proposal) => added.push({ target, proposal }) },
    })
    await analyzer.run({
      repo,
      forge,
      agent,
      runner: createFakeRunner().runner,
      options: reviewOptionsSchema.parse({ mergeRequest: 7, replies: true }),
    })
    expect(added).toEqual([
      {
        target: repo,
        proposal: expect.objectContaining({
          origin: 'dismissal',
          text: 'Allow floats in chart scaling code.',
          evidence: expect.objectContaining({
            mergeRequest: 7,
            noteUrl: expect.stringMatching(/#note_1$/),
          }),
        }),
      },
    ])
  })

  test('replies are answered with the Guide as context', async () => {
    const { forge } = fakeForge({
      files: [],
      discussions: [
        {
          id: 'd1',
          resolvable: true,
          resolved: false,
          notes: [
            {
              id: 1,
              author: 'bot',
              body: 'x <!-- holtkeeper:review id=f -->',
              createdAt: '',
              system: false,
            },
            { id: 2, author: 'jane', body: 'We use cents.', createdAt: '', system: false },
          ],
        },
      ],
    })
    const { agent, tasks } = fakeAgent({
      review: [{ action: 'concede', body: 'Right.', resolve: false }],
    })
    const analyzer = createReviewAnalyzer({
      guideFor: async () => guideOf('Prices are integer cents.', ['REVIEW.md', 'AGENTS.md']),
    })
    const result = await analyzer.run({
      repo,
      forge,
      agent,
      runner: createFakeRunner().runner,
      options: reviewOptionsSchema.parse({ mergeRequest: 7, replies: true }),
    })
    expect(tasks.at(-1)?.context).toBe('Prices are integer cents.')
    expect(result.data.summary).toBe('Replies in 1 thread: 1 answered.')
    expect(result.data.ruleSources?.map((source) => source.label)).toEqual([
      'REVIEW.md',
      'AGENTS.md',
    ])
    expect(result.data.usage?.model).toBe('fake-main')
    expect(result.data.durationMs).toBeGreaterThanOrEqual(0)
  })
})

test('review metrics count posted comments per severity', () => {
  expect(reviewMetrics(data())).toEqual({
    mergeRequest: 7,
    title: 'Add pricing',
    url: 'https://x/7',
    author: 'jane',
    verdict: 'needs-changes',
    mode: 'full',
    comments: 1,
    severities: { info: 0, minor: 0, major: 1, critical: 0 },
    suggestions: 1,
    rejected: 1,
    resolved: 1,
    approved: false,
    costUsd: 0.12,
  })
})

test('review metrics carry the model, wall time and Guide scopes of newer runs', () => {
  const metrics = reviewMetrics(
    data({
      usage: { turns: 2, model: 'model-a' },
      durationMs: 4200,
      ruleSources: [{ label: 'REVIEW.md' }, { label: 'AGENTS.md' }],
    }),
  )
  expect(metrics).toMatchObject({
    model: 'model-a',
    durationMs: 4200,
    ruleSources: [{ label: 'REVIEW.md' }, { label: 'AGENTS.md' }],
  })
  expect(reviewMetricsSchema.parse(metrics)).toEqual(metrics)
})

test('stored records with plain rule source labels still parse', () => {
  const parsed = reviewDataSchema.parse({ ...data(), ruleSources: ['All repositories'] })
  expect(parsed.ruleSources).toEqual([{ label: 'All repositories' }])
})

test('review metrics carry refuted findings and how a reply answered', () => {
  const refuted = data()
  refuted.stats.dropped.refuted = 2
  expect(reviewMetrics(refuted).refuted).toBe(2)
  expect(reviewMetrics(refuted).replies).toBeUndefined()
  const reply = data({
    mode: 'reply',
    threads: [
      { discussionId: 'd1', action: 'resolved', reason: 'concede' },
      { discussionId: 'd2', action: 'replied', reason: 'concede' },
      { discussionId: 'd3', action: 'resolved', reason: 'fixed' },
      { discussionId: 'd4', action: 'kept', reason: 'ack' },
    ],
  })
  expect(reviewMetrics(reply).replies).toEqual({ concede: 2, fixed: 1 })
  expect(reviewMetrics(data({ mode: 'reply', threads: [] })).replies).toBeUndefined()
})

test('records stored before the model, wall time and Guide scopes existed still parse', () => {
  const old = data()
  expect(reviewDataSchema.safeParse(old).success).toBe(true)
  const metrics = reviewMetricsSchema.parse({
    mergeRequest: 7,
    verdict: 'looks-good',
    mode: 'full',
    comments: 0,
    severities: { info: 0, minor: 0, major: 0, critical: 0 },
    suggestions: 0,
    rejected: 0,
    resolved: 0,
    approved: false,
  })
  expect(metrics.title).toBeUndefined()
  expect(metrics.model).toBeUndefined()
  expect(metrics.ruleSources).toBeUndefined()
})
