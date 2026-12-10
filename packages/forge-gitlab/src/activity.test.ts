import { describe, expect, test } from 'bun:test'

import type { RepositoryActivity } from '@holtkeeper/forge'

import { dayBefore, toRepositoryActivity } from './activity.ts'
import { gitlab } from './gitlab.ts'

const event = (patch: Record<string, unknown>) => ({
  id: 7,
  action_name: 'pushed to',
  target_type: null,
  author_id: 42,
  author_username: 'ann',
  created_at: '2026-11-03T10:00:00.000+01:00',
  push_data: { commit_count: 3, ref_type: 'branch' },
  ...patch,
})

const kind = (action: string, target: string) =>
  toRepositoryActivity(event({ action_name: action, target_type: target, push_data: null }))

describe('toRepositoryActivity', () => {
  test('maps branch pushes with their commit counts', () => {
    expect(toRepositoryActivity(event({}))).toEqual({
      id: '7',
      at: '2026-11-03T09:00:00.000Z',
      actor: { id: '42', username: 'ann' },
      kind: 'push',
      count: 3,
    })
    expect(toRepositoryActivity(event({ action_name: 'pushed new' }))?.kind).toBe('push')
  })

  test('skips tag pushes and pushes without commits', () => {
    expect(toRepositoryActivity(event({ push_data: { commit_count: 1, ref_type: 'tag' } }))).toBe(
      undefined,
    )
    expect(
      toRepositoryActivity(event({ push_data: { commit_count: 0, ref_type: 'branch' } })),
    ).toBeUndefined()
  })

  test('maps merge requests, approvals, merges and comments', () => {
    expect(kind('opened', 'MergeRequest')).toMatchObject({ kind: 'mergeRequest', count: 1 })
    expect(kind('approved', 'MergeRequest')?.kind).toBe('review')
    expect(kind('accepted', 'MergeRequest')?.kind).toBe('review')
    expect(kind('commented on', 'DiffNote')?.kind).toBe('comment')
    expect(kind('commented on', 'DiscussionNote')?.kind).toBe('comment')
    expect(kind('commented on', 'Note')?.kind).toBe('comment')
  })

  test('skips everything else and unknown shapes', () => {
    const skipped = [
      event({ action_name: 'closed', target_type: 'MergeRequest' }),
      event({ action_name: 'opened', target_type: 'Issue' }),
      event({ action_name: 'joined', target_type: null }),
      event({ action_name: 'deleted', target_type: null }),
      event({ created_at: 'yesterday' }),
      { id: 'x' },
      null,
    ]
    expect(skipped.map(toRepositoryActivity)).toEqual(skipped.map(() => undefined))
  })

  test('dayBefore steps back one UTC day', () => {
    expect(dayBefore('2026-03-01')).toBe('2026-02-28')
    expect(dayBefore('2026-01-01')).toBe('2025-12-31')
  })
})

describe('listRepositoryActivity', () => {
  test('reads the project events after the day before, oldest first, from sinceDay on', async () => {
    const urls: string[] = []
    const fetch = (async (input: string | URL | Request) => {
      urls.push(input instanceof Request ? input.url : input.toString())
      return new Response(
        JSON.stringify([
          event({ id: 1, created_at: '2026-10-31T23:30:00Z' }),
          event({ id: 2, created_at: '2026-11-01T08:00:00Z' }),
          event({ id: 3, action_name: 'closed', target_type: 'MergeRequest' }),
        ]),
        { headers: { 'content-type': 'application/json' } },
      )
    }) as typeof globalThis.fetch
    const forge = gitlab({ url: 'https://forge.test', token: 'glpat-x', fetch }).create()
    const seen: RepositoryActivity[] = []
    for await (const activity of forge.listRepositoryActivity!('shapes/circle', {
      sinceDay: '2026-11-01',
    }))
      seen.push(activity)
    expect(seen.map((activity) => activity.id)).toEqual(['2'])
    const url = new URL(urls[0] ?? '')
    expect(url.pathname).toBe('/api/v4/projects/shapes%2Fcircle/events')
    expect(url.searchParams.get('after')).toBe('2026-10-31')
    expect(url.searchParams.get('sort')).toBe('asc')
  })
})
