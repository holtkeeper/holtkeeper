import { describe, expect, test } from 'bun:test'

import { memoryStore } from '@holtkeeper/store/memory'

import { liveReviews } from '../src/reviews-live.ts'

const NOW = new Date('2026-12-01T12:00:00.000Z')
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const shelf = { forge: 'work', path: 'toys/shelf' }
const box = { forge: 'work', path: 'toys/box' }

describe('liveReviews', () => {
  test('running with progress, queued oldest first, finished within the hour', async () => {
    const store = memoryStore()
    const running = await store.jobs.enqueue({
      analyzer: 'review',
      repo: shelf,
      options: { mergeRequest: 4 },
      trigger: 'webhook',
      createdAt: minutesAgo(10),
    })
    await store.jobs.claim('w1', minutesAgo(9))
    await store.jobs.progress(running.id, 'w1', {
      steps: [{ id: 'review', label: 'Review', status: 'running' }],
      subject: { title: 'Add widget', author: 'Alex' },
      updatedAt: minutesAgo(5),
    })
    await store.jobs.enqueue({
      analyzer: 'review',
      repo: shelf,
      options: { mergeRequest: 6, replies: true },
      trigger: 'webhook',
      createdAt: minutesAgo(2),
    })
    await store.jobs.enqueue({
      analyzer: 'review',
      repo: box,
      options: { mergeRequest: 5 },
      trigger: 'manual',
      createdAt: minutesAgo(3),
    })
    await store.jobs.enqueue({
      analyzer: 'depgraph',
      repo: shelf,
      trigger: 'manual',
      createdAt: minutesAgo(3),
    })

    const live = await liveReviews(store, { canRead: () => true }, NOW)
    expect(live.running).toHaveLength(1)
    expect(live.running[0]).toMatchObject({
      repo: shelf,
      mergeRequest: { iid: 4, title: 'Add widget', author: 'Alex' },
      kind: 'review',
      stale: true,
    })
    expect(live.queued.map((view) => [view.repo.path, view.mergeRequest.iid, view.kind])).toEqual([
      ['toys/box', 5, 'review'],
      ['toys/shelf', 6, 'reply'],
    ])
    expect(live.finished).toEqual([])

    const mine = await liveReviews(store, { canRead: () => true, authors: new Set(['alex']) }, NOW)
    expect(mine.running).toHaveLength(1)
    expect(mine.queued).toEqual([])

    const narrow = await liveReviews(store, { canRead: (repo) => repo.path === 'toys/box' }, NOW)
    expect(narrow.running).toEqual([])
    expect(narrow.queued.map((view) => view.repo.path)).toEqual(['toys/box'])
  })
})
