import { describe, expect, test } from 'bun:test'

import type { Discussion } from '@holtkeeper/forge'
import { memoryStore } from '@holtkeeper/store/memory'

import { humanReviewMinutes, recordReviewSpan, reviewHistoryOf } from './review-history.ts'

const repo = { forge: 'work', path: 'shapes/circle' }

const note = (author: string, createdAt: string) => ({
  id: createdAt,
  author,
  body: 'text',
  createdAt,
  system: false,
})

describe('humanReviewMinutes', () => {
  test('spans the notes of reviewers, not the author or the bot, plus reading time', () => {
    const discussions: Discussion[] = [
      {
        id: 'd1',
        resolvable: true,
        resolved: true,
        notes: [
          note('bot', '2026-12-01T09:00:00.000Z'),
          note('kim', '2026-12-01T10:00:00.000Z'),
          note('jane', '2026-12-01T10:30:00.000Z'),
          note('lee', '2026-12-01T10:20:00.000Z'),
          note('project_7_bot_abc', '2026-12-01T11:40:00.000Z'),
          {
            ...note('holtkeeper', '2026-12-01T11:50:00.000Z'),
            body: 'Answer <!-- holtkeeper:review -->',
          },
        ],
      },
    ]
    expect(humanReviewMinutes(discussions, 'jane', 'bot')).toBe(25)
    expect(humanReviewMinutes(discussions.slice(0, 0), 'jane', 'bot')).toBeUndefined()
  })
})

describe('reviewHistoryOf', () => {
  test('needs five merge requests, then gives the median minutes per line', async () => {
    const store = memoryStore()
    for (const [mergeRequest, minutes] of [
      [1, 10],
      [2, 20],
      [3, 30],
      [4, 40],
    ] as const)
      // oxlint-disable-next-line no-await-in-loop -- sequential writes of one key
      await recordReviewSpan(store, repo, { mergeRequest, lines: 100, minutes })
    expect(await reviewHistoryOf(store, repo)).toBeUndefined()
    await recordReviewSpan(store, repo, { mergeRequest: 5, lines: 100, minutes: 50 })
    await recordReviewSpan(store, repo, { mergeRequest: 5, lines: 100, minutes: 60 })
    expect(await reviewHistoryOf(store, repo)).toEqual({ medianMinutesPerReadableLine: 0.3 })
  })
})
