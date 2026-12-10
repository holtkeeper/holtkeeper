import { describe, expect, test } from 'bun:test'

import { createFakeRunner } from '@holtkeeper/exec/testing'
import type { JobProgress } from '@holtkeeper/store'

import { addedFile, fakeAgent, fakeForge } from '../test/fakes.ts'
import { createReviewAnalyzer, reviewOptionsSchema } from './analyzer.ts'
import { liveProgress, liveSteps } from './live.ts'

const statuses = (steps: ReturnType<typeof liveSteps>) =>
  steps.map((step) => `${step.id}:${step.status}${step.detail ? `(${step.detail})` : ''}`)

describe('liveSteps', () => {
  test('a single pass has no cross step', () => {
    expect(
      statuses(
        liveSteps(
          { stage: 'review', parts: 1, done: 0, deep: false },
          { verify: true, split: false },
        ),
      ),
    ).toEqual(['prepare:done', 'review:running', 'verify:pending', 'post:pending'])
  })

  test('a split review counts parts and adds the cross step', () => {
    expect(
      statuses(
        liveSteps(
          { stage: 'review', parts: 5, done: 3, deep: false },
          { verify: true, split: true },
        ),
      ),
    ).toEqual([
      'prepare:done',
      'review:running(3 of 5 parts)',
      'cross:pending',
      'verify:pending',
      'post:pending',
    ])
    expect(
      statuses(liveSteps({ stage: 'verify', findings: 7 }, { verify: true, split: true })),
    ).toEqual([
      'prepare:done',
      'review:done',
      'cross:done',
      'verify:running(7 findings)',
      'post:pending',
    ])
  })

  test('without verification there is no verify step', () => {
    expect(statuses(liveSteps('prepare', { verify: false, split: false }))).toEqual([
      'prepare:running',
      'review:pending',
      'post:pending',
    ])
    expect(statuses(liveSteps({ stage: 'post' }, { verify: false, split: false }))).toEqual([
      'prepare:done',
      'review:done',
      'post:running',
    ])
  })
})

describe('liveProgress', () => {
  test('remembers a split review and estimates minutes left after preparing', () => {
    const reports: Omit<JobProgress, 'updatedAt'>[] = []
    const track = liveProgress({
      report: (progress) => reports.push(progress),
      subject: { title: 'Add widget', author: 'sam' },
      verify: true,
      now: () => 0,
    })
    track('prepare')
    track({ stage: 'review', parts: 3, done: 0, deep: false })
    track({ stage: 'post' })
    expect(reports[0]?.minutesLeft).toBeUndefined()
    expect(reports[1]?.minutesLeft).toBeGreaterThan(0)
    expect(reports[2]?.steps.map((step) => step.id)).toContain('cross')
    expect(reports.every((report) => report.subject?.title === 'Add widget')).toBeTrue()
  })

  test('reports the agents at work and the findings being verified', () => {
    const reports: Omit<JobProgress, 'updatedAt'>[] = []
    const track = liveProgress({
      report: (progress) => reports.push(progress),
      subject: {},
      verify: true,
      now: () => 0,
    })
    track('prepare')
    track({ stage: 'review', parts: 4, done: 1, deep: false })
    track({ stage: 'verify', findings: 2 })
    track({ stage: 'post' })
    expect(reports.map((report) => report.agents)).toEqual([
      undefined,
      { running: 3, total: 4 },
      { running: 1, total: 4 },
      { running: 0, total: 4 },
    ])
    expect(reports.map((report) => report.findings)).toEqual([undefined, undefined, 2, 2])
  })
})

describe('review analyzer progress', () => {
  test('reports progress to the job without a progress note', async () => {
    const { forge } = fakeForge({
      files: [
        {
          oldPath: 'src/widget.ts',
          newPath: 'src/widget.ts',
          status: 'added',
          diff: addedFile(['export const widget = 1']),
        },
      ],
      discussions: [],
    })
    const { agent } = fakeAgent({})
    const reports: Omit<JobProgress, 'updatedAt'>[] = []
    await createReviewAnalyzer().run({
      repo: { forge: 'work', path: 'toys/shelf' },
      forge,
      runner: createFakeRunner().runner,
      agent,
      progress: (progress) => reports.push(progress),
      options: reviewOptionsSchema.parse({
        mergeRequest: 7,
        includeChecks: false,
        progressNote: 'never',
      }),
    })
    const running = reports.map((report) => report.steps.find((s) => s.status === 'running')?.id)
    expect(running[0]).toBe('prepare')
    expect(running.at(-1)).toBe('post')
    expect(reports[0]?.subject).toMatchObject({ author: expect.any(String) })
  })
})
