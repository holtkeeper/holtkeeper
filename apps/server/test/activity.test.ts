import { beforeEach, describe, expect, test } from 'bun:test'

import type { Grant } from '@holtkeeper/access'
import type { AiRunList, MyActivity, ReviewList, UserPreferences } from '@holtkeeper/api'
import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { GitForge, RepositoryActivity } from '@holtkeeper/forge'
import { type ReviewData, reviewMetrics } from '@holtkeeper/review'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { activityServiceFor, createActivityService } from '../src/activity.ts'
import { builtinAnalyses } from '../src/analyses.ts'
import { createApp } from '../src/app.ts'
import type { ServerDeps } from '../src/context.ts'
import { createEventDispatcher } from '../src/events.ts'

let store: Store
let clock: Date
let feeds: Record<string, RepositoryActivity[]>
let reads: { path: string; sinceDay: string }[]
let grants: Grant[]

const forge = {
  kind: 'gitlab',
  async *listRepositoryActivity(path: string, query: { sinceDay: string }) {
    reads.push({ path, sinceDay: query.sinceDay })
    for (const event of feeds[path] ?? []) if (event.at.slice(0, 10) >= query.sinceDay) yield event
  },
} as unknown as GitForge

const config = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => forge } },
  fleet: { work: { include: ['acme/*'], exclude: [] } },
})

const auth: AuthProvider = {
  name: 'header',
  authenticate: async () => ({ id: 'kim', name: 'Kim', provider: 'header', grants }),
  info: () => ({ provider: 'header', methods: [] }),
  signIn: { provider: 'gitlab', url: 'https://gitlab.test' },
}

const event = (
  path: string,
  at: string,
  kind: RepositoryActivity['kind'] = 'push',
  count = 1,
): RepositoryActivity => ({
  id: `${path}-${at}-${kind}`,
  at,
  kind,
  count,
  actor: { id: '7', username: 'kim' },
})

const deps = (): ServerDeps => {
  const vault = aesVault('v'.repeat(32))
  return {
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: builtinAnalyses,
    now: () => clock,
  }
}

const listFleet = (paths: string[]) =>
  store.kv?.set('poll-fleet:work', {
    repos: paths.map((path) => ({ forge: 'work', path })),
    listedAt: clock.toISOString(),
    attempts: [],
  })

const getActivity = async (query = '') => {
  const response = await createApp(deps()).request(`/api/me/activity${query}`)
  expect(response.status).toBe(200)
  return (await response.json()) as MyActivity
}

const reviewOf = (iid: number): ReviewData => ({
  mergeRequest: {
    id: iid,
    title: `Add gizmo ${iid}`,
    webUrl: `https://gitlab.test/acme/gizmo/-/merge_requests/${iid}`,
    sourceBranch: 'feature/gizmo',
    targetBranch: 'main',
    author: 'alex',
  },
  head: 'b'.repeat(40),
  mode: 'full',
  verdict: 'looks-good',
  summary: 'Fine.',
  comments: [],
  threads: [],
  skipped: [],
  stats: {
    files: 1,
    changedLines: 3,
    dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
  },
  approved: false,
  checks: [],
  usage: { turns: 1, costUsd: 0.1, inputTokens: 10, outputTokens: 10, model: 'model-a' },
  ruleSources: [],
  durationMs: 1000,
})

const link = () => store.users.putIdentity({ provider: 'gitlab', subject: '7', userId: 'kim' })

beforeEach(() => {
  store = memoryStore()
  clock = new Date('2026-11-30T12:00:00.000Z')
  feeds = {}
  reads = []
  grants = [{ scope: { repos: ['work:acme/*'] }, actions: ['repos:read', 'analyses:read'] }]
})

describe('activity refresh', () => {
  test('the first refresh reads 182 days back; later ones re-read from the day before, without double counting', async () => {
    const service = createActivityService(deps())
    const round = { forge: 'work', path: 'acme/round' }
    feeds['acme/round'] = [
      event('acme/round', '2026-11-29T10:00:00.000Z', 'push', 2),
      event('acme/round', '2026-11-30T09:00:00.000Z', 'mergeRequest'),
    ]
    await service.refresh(round)
    expect(reads).toEqual([{ path: 'acme/round', sinceDay: '2026-06-01' }])

    clock = new Date('2026-11-30T18:00:00.000Z')
    feeds['acme/round']?.push(event('acme/round', '2026-11-30T17:00:00.000Z', 'review'))
    await service.refresh(round)
    expect(reads.at(-1)).toEqual({ path: 'acme/round', sinceDay: '2026-11-29' })
    await service.refresh(round)

    const rows = await store.activity?.forUsers([{ forge: 'work', userId: '7' }], '2026-01-01')
    expect(
      rows?.map((row) => [row.day, row.commits, row.mergeRequests, row.reviews]).toSorted(),
    ).toEqual([
      ['2026-11-29', 2, 0, 0],
      ['2026-11-30', 0, 1, 1],
    ])
  })

  test('a tick refreshes dirty repositories first, at most 20 at a time', async () => {
    const service = createActivityService(deps())
    const paths = Array.from(
      { length: 25 },
      (_, index) => `acme/r${String(index).padStart(2, '0')}`,
    )
    await listFleet(paths)
    expect(await service.tick()).toBe(20)
    expect(reads).toHaveLength(20)

    clock = new Date(clock.getTime() + 20 * 60_000)
    await service.markDirty({ forge: 'work', path: 'acme/r03' })
    clock = new Date(clock.getTime() + 20 * 60_000)
    reads = []
    expect(await service.tick()).toBe(6)
    expect(reads[0]?.path).toBe('acme/r03')
    expect(reads.map((read) => read.path).toSorted()).toEqual(
      ['acme/r03', ...paths.slice(20)].toSorted(),
    )
  })

  test('a repository whose feed fails waits like a refreshed one instead of blocking the rest', async () => {
    const service = createActivityService(deps())
    feeds['acme/broken'] = [
      { ...event('acme/broken', '2026-11-29T10:00:00.000Z'), at: 'not a time' },
    ]
    await listFleet(['acme/broken', 'acme/fine'])
    expect(await service.tick()).toBe(1)
    expect(await store.kv?.get('activity:repo:work:acme/broken')).toEqual({
      failedAt: clock.toISOString(),
    })
    reads = []
    expect(await service.tick()).toBe(0)
    expect(reads).toEqual([])
    clock = new Date(clock.getTime() + 7 * 3_600_000)
    await service.tick()
    expect(reads.map((read) => read.path).toSorted()).toEqual(['acme/broken', 'acme/fine'])
  })

  test('push events mark their repository dirty', async () => {
    const background: Promise<unknown>[] = []
    const serverDeps = {
      ...deps(),
      onBackground: (work: Promise<unknown>) => background.push(work),
    }
    const dispatch = createEventDispatcher(serverDeps)
    await dispatch(
      {
        kind: 'push',
        repo: { forge: 'work', path: 'acme/round' },
        branch: 'main',
        sha: 'a'.repeat(40),
        actor: 'kim',
      },
      { actor: 'poll', via: 'poll' },
    )
    await Promise.all(background)
    expect(await store.kv?.get('activity:repo:work:acme/round')).toEqual({
      dirtyAt: clock.toISOString(),
    })
    expect(activityServiceFor(serverDeps)).toBe(activityServiceFor(serverDeps))
  })
})

describe('GET /api/me/activity', () => {
  test('an unlinked person gets no repositories', async () => {
    expect(await getActivity()).toEqual({
      period: '3m',
      since: '2026-09-01',
      linked: false,
      repos: [],
    })
  })

  test('ranks readable repositories of the period and drops the rest', async () => {
    await link()
    feeds['acme/round'] = [event('acme/round', '2026-11-28T10:00:00.000Z', 'mergeRequest')]
    feeds['acme/square'] = [event('acme/square', '2026-11-29T10:00:00.000Z')]
    feeds['acme/old'] = [event('acme/old', '2026-08-01T10:00:00.000Z', 'mergeRequest')]
    const service = createActivityService(deps())
    for (const path of ['acme/round', 'acme/square', 'acme/old'])
      // oxlint-disable-next-line no-await-in-loop -- one repository after another
      await service.refresh({ forge: 'work', path })
    grants = [
      { scope: { repos: ['work:acme/round', 'work:acme/old'] }, actions: ['repos:read'] },
      { scope: { repos: ['work:acme/square'] }, actions: ['analyses:read'] },
    ]
    const mine = await getActivity('?period=1m')
    expect(mine).toMatchObject({ period: '1m', since: '2026-11-01', linked: true })
    expect(mine.refreshedAt).toBe(clock.toISOString())
    expect(mine.repos.map((entry) => entry.repo)).toEqual(['work:acme/round'])
    expect((await getActivity('?period=6m')).repos.map((entry) => entry.repo)).toEqual([
      'work:acme/round',
      'work:acme/old',
    ])
    const bad = await createApp(deps()).request('/api/me/activity?period=2m')
    expect(bad.status).toBe(400)
  })
})

describe('activity filters', () => {
  test('the repository filter preference round-trips', async () => {
    const app = createApp(deps())
    const saved = await app.request('/api/me/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repoFilter: 'activity-6m' }),
    })
    expect(((await saved.json()) as UserPreferences).repoFilter).toBe('activity-6m')
    const read = (await (await app.request('/api/me/preferences')).json()) as UserPreferences
    expect(read).toEqual({ repoFilter: 'activity-6m', reviews: { automatic: true } })
  })

  test('scope=active narrows reviews to the repositories the person was active in', async () => {
    await link()
    feeds['acme/round'] = [event('acme/round', '2026-11-28T10:00:00.000Z')]
    await createActivityService(deps()).refresh({ forge: 'work', path: 'acme/round' })
    for (const [iid, path] of [
      [1, 'acme/round'],
      [2, 'acme/square'],
    ] as const) {
      const data = reviewOf(iid)
      // oxlint-disable-next-line no-await-in-loop -- one record after another
      await store.analyses.add({
        repo: { forge: 'work', path },
        kind: 'review',
        ref: `!${iid}`,
        createdAt: '2026-11-29T10:00:00.000Z',
        data,
        metrics: reviewMetrics(data),
      })
    }
    const app = createApp(deps())
    const list = async (query: string) =>
      ((await (await app.request(`/api/reviews${query}`)).json()) as ReviewList).reviews.map(
        (review) => review.repo.path,
      )
    expect((await list('')).toSorted()).toEqual(['acme/round', 'acme/square'])
    expect(await list('?scope=active&period=1m')).toEqual(['acme/round'])
    expect((await app.request('/api/reviews?scope=active&period=2m')).status).toBe(400)
  })

  test("activity= narrows AI runs to active repositories within the caller's scope", async () => {
    await link()
    feeds['acme/round'] = [event('acme/round', '2026-11-28T10:00:00.000Z')]
    feeds['acme/square'] = [event('acme/square', '2026-11-28T10:00:00.000Z')]
    const service = createActivityService(deps())
    await service.refresh({ forge: 'work', path: 'acme/round' })
    await service.refresh({ forge: 'work', path: 'acme/square' })
    for (const path of ['acme/round', 'acme/square', 'acme/idle'])
      // oxlint-disable-next-line no-await-in-loop -- one record after another
      await store.aiUsage.append({
        at: '2026-11-29T10:00:00.000Z',
        repo: { forge: 'work', path },
        taskKind: 'review',
        actor: 'system',
        provider: 'anthropic',
        model: 'model-a',
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 1,
        costSource: 'reported',
        durationMs: 10,
        turns: 1,
        outcome: 'ok',
      })
    grants = [
      { scope: { repos: ['work:acme/*'] }, actions: ['repos:read'] },
      { scope: { repos: ['work:acme/round', 'work:acme/idle'] }, actions: ['ai:read'] },
    ]
    const runs = async (query: string) =>
      ((await (await createApp(deps()).request(`/api/ai/runs${query}`)).json()) as AiRunList).runs
        .map((run) => run.repo?.path)
        .toSorted()
    expect(await runs('')).toEqual(['acme/idle', 'acme/round'])
    expect(await runs('?activity=1m')).toEqual(['acme/round'])
  })
})
