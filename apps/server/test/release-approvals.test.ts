import { beforeEach, describe, expect, test } from 'bun:test'

import { defaultApprovalsConfig, renderApprovalsMd } from '@holtkeeper/approvals'
import { parseConfig } from '@holtkeeper/core'
import type { GitForge, MergeRequestRecord } from '@holtkeeper/forge'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import { setBannerHidden } from '../src/approvals.ts'
import {
  queueReleaseCheck,
  startReleaseSweep,
  sweepReleaseApprovals,
} from '../src/release-approvals.ts'

const ref = { forge: 'work', path: 'shapes/circle' }
const repo = 'work:shapes/circle'

let store: Store
let defaultBranch = 'development'
let openMrs: MergeRequestRecord[] = []

const forge = {
  getRepository: async (path: string) => ({
    path,
    name: path,
    defaultBranch,
    webUrl: `https://forge.test/${path}`,
    cloneUrl: '',
    archived: false,
  }),
  readFile: async () => undefined,
  listMergeRequests: async () => openMrs,
} as unknown as GitForge

const config = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://forge.test', create: () => forge } },
  fleet: { work: { include: ['shapes/circle'], exclude: [] } },
})

const deps = () => ({
  config,
  store,
  now: () => new Date('2026-12-14T10:00:00.000Z'),
})

const enableRelease = async (enabled = true) => {
  const cfg = defaultApprovalsConfig()
  cfg.release.enabled = enabled
  await store.approvals.putFile({
    repo,
    text: renderApprovalsMd(cfg),
    at: '2026-12-14T09:00:00.000Z',
    by: 'maintainer',
  })
}

const makeMr = (id: number, sourceBranch: string, targetBranch: string): MergeRequestRecord => ({
  id,
  title: `MR ${id}`,
  description: '',
  sourceBranch,
  targetBranch,
  state: 'open',
  draft: false,
  labels: [],
  author: 'jane',
  webUrl: `https://forge.test/shapes/circle/-/merge_requests/${id}`,
  createdAt: '2026-12-14T08:00:00.000Z',
  updatedAt: '2026-12-14T09:00:00.000Z',
  headSha: `sha-${id}`,
})

beforeEach(() => {
  store = memoryStore()
  defaultBranch = 'development'
  openMrs = []
})

describe('queueReleaseCheck', () => {
  test('queues one releaseOnly job for development -> main when defaultBranch is development, and dedupes', async () => {
    await enableRelease(true)
    const mr = makeMr(14, 'development', 'main')
    expect(await queueReleaseCheck(deps(), ref, mr, 'webhook')).toHaveLength(1)
    expect(await queueReleaseCheck(deps(), ref, mr, 'webhook')).toEqual([])

    const jobs = await store.jobs.list({ repo: ref })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      analyzer: 'review',
      ref: 'sha-14',
      trigger: 'webhook',
      options: { mergeRequest: 14, releaseOnly: true },
    })
  })

  test('queues nothing for feature MRs or when release auto-approve is disabled', async () => {
    await enableRelease(true)
    expect(
      await queueReleaseCheck(deps(), ref, makeMr(12, 'feat/widget', 'development'), 'webhook'),
    ).toEqual([])
    expect(
      await queueReleaseCheck(deps(), ref, makeMr(13, 'main', 'development'), 'webhook'),
    ).toEqual([])

    await enableRelease(false)
    expect(
      await queueReleaseCheck(deps(), ref, makeMr(14, 'development', 'main'), 'webhook'),
    ).toEqual([])
    expect(await store.jobs.list()).toEqual([])
  })

  test('queues in quiet repositories when release auto-approve is on, and skips when off', async () => {
    await store.settings.put({
      id: 'quiet',
      key: 'mergeRequests.review',
      scope: { all: true },
      value: { mode: 'requested', offer: false },
      secret: false,
      updatedAt: '2026-12-14T09:00:00.000Z',
    })
    openMrs = [makeMr(15, 'development', 'main')]
    expect(await queueReleaseCheck(deps(), ref, openMrs[0]!, 'webhook')).toEqual([])
    expect(await sweepReleaseApprovals(deps())).toBe(0)

    await enableRelease(true)
    expect(await sweepReleaseApprovals(deps())).toBe(1)
    await store.jobs.cancel((await store.jobs.list())[0]!.id, '2026-12-14T09:30:00.000Z')
    expect(await queueReleaseCheck(deps(), ref, openMrs[0]!, 'webhook')).toHaveLength(1)
  })

  test('banner option queues unconfigured non-quiet repos once unless banner is hidden', async () => {
    const mr = makeMr(16, 'development', 'main')
    expect(await queueReleaseCheck(deps(), ref, mr, 'webhook')).toEqual([])
    expect(await queueReleaseCheck(deps(), ref, mr, 'webhook', { banner: true })).toHaveLength(1)
    await store.jobs.cancel((await store.jobs.list())[0]!.id, '2026-12-14T09:30:00.000Z')

    await store.settings.put({
      id: 'quiet',
      key: 'mergeRequests.review',
      scope: { all: true },
      value: { mode: 'requested', offer: false },
      secret: false,
      updatedAt: '2026-12-14T09:00:00.000Z',
    })
    expect(await queueReleaseCheck(deps(), ref, mr, 'webhook', { banner: true })).toEqual([])

    await store.settings.remove('quiet')
    await setBannerHidden(deps(), ref, true)
    expect(await queueReleaseCheck(deps(), ref, mr, 'webhook', { banner: true })).toEqual([])
  })

  test('skips draft and non-open merge requests', async () => {
    await enableRelease(true)
    const base = makeMr(17, 'development', 'main')
    expect(await queueReleaseCheck(deps(), ref, { ...base, draft: true }, 'webhook')).toEqual([])
    expect(await queueReleaseCheck(deps(), ref, { ...base, state: 'merged' }, 'webhook')).toEqual(
      [],
    )
    expect(await queueReleaseCheck(deps(), ref, { ...base, state: 'closed' }, 'webhook')).toEqual(
      [],
    )
    expect(await store.jobs.list()).toEqual([])
  })
})

describe('sweepReleaseApprovals and startReleaseSweep', () => {
  test('sweepReleaseApprovals queues only recent open release MRs and skips stale ones', async () => {
    await enableRelease(true)
    const stale = { ...makeMr(9, 'development', 'main'), updatedAt: '2026-11-01T00:00:00.000Z' }
    openMrs = [stale, makeMr(10, 'development', 'main'), makeMr(11, 'feat/box', 'development')]
    expect(await sweepReleaseApprovals(deps())).toBe(1)
    const jobs = await store.jobs.list()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      ref: 'sha-10',
      trigger: 'schedule',
      options: { mergeRequest: 10, releaseOnly: true },
    })
  })

  test('startReleaseSweep runs once per marker and skips on a second startup', async () => {
    await enableRelease(true)
    openMrs = [makeMr(20, 'development', 'main')]
    startReleaseSweep(deps())
    for (let i = 0; i < 50; i += 1) {
      if (await store.kv?.get('approvals:release-sweep:v1')) break
      // oxlint-disable-next-line no-await-in-loop -- wait for background sweep in test
      await Bun.sleep(5)
    }
    expect(await store.kv?.get('approvals:release-sweep:v1')).toBe(true)
    expect(await store.jobs.list()).toHaveLength(1)

    await store.jobs.cancel((await store.jobs.list())[0]!.id, '2026-12-14T10:01:00.000Z')
    startReleaseSweep(deps())
    await Bun.sleep(20)
    expect(await store.jobs.list()).toHaveLength(1)
  })
})
