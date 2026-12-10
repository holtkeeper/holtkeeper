import { beforeEach, describe, expect, test } from 'bun:test'

import type { ScheduleRunList, ScheduleRunStarted } from '@holtkeeper/api'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'

const config = parseConfig({
  forges: {
    work: {
      kind: 'gitlab',
      url: 'https://gitlab.test',
      create: () => ({ getRepository: () => createRepo() }) as never,
    },
  },
  fleet: { work: { include: ['games/a', 'games/b'], exclude: [] } },
  jobs: {
    schedules: [{ name: 'nightly', cron: '0 3 * * *', analyzers: ['licenses'] }],
  },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['analyses:read', 'analyses:run'] }],
    reader: [{ scope: { all: true }, actions: ['analyses:read'] }],
  },
})
const asAdmin = { 'x-forwarded-user': 'jane', 'x-forwarded-groups': 'admin' }
const asReader = { 'x-forwarded-user': 'bob', 'x-forwarded-groups': 'reader' }

let store: Store
let background: Promise<unknown>[]
let createRepo: () => Promise<{ archived: boolean }>
const setup = () => {
  const vault = aesVault('v'.repeat(32))
  return createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({
      credentials: store.credentials,
      vault,
    }),
    settings: builtinSettings,
    analyses: [],
    analyzers: [{ kind: 'licenses', scope: 'repo', options: z.object({}) }],
    now: () => new Date('2026-10-30T12:00:00.000Z'),
    onBackground: (work) => {
      background.push(work)
    },
  })
}

const settled = () => Promise.all(background.splice(0))
const runs = async () => (await store.audit.list({ action: 'schedule.run_result' })).events

const send = (path: string, method: string, headers: Record<string, string>) =>
  setup().request(path, { method, headers })

beforeEach(() => {
  store = memoryStore()
  background = []
  createRepo = async () => ({ archived: false })
})

describe('schedule routes', () => {
  test('runs a schedule by hand and lists its runs', async () => {
    const run = await send('/api/schedules/nightly/run', 'POST', asAdmin)
    expect(run.status).toBe(202)
    expect((await run.json()) as ScheduleRunStarted).toEqual({
      id: 'nightly',
      startedAt: '2026-10-30T12:00:00.000Z',
    })
    await settled()
    await send('/api/schedules/nightly/run', 'POST', asAdmin)
    await settled()
    const details = (await runs()).map((entry) => entry.details)
    expect(details).toHaveLength(2)
    expect(details).toEqual(
      expect.arrayContaining([
        { queued: 2, skipped: 0 },
        { queued: 0, skipped: 2 },
      ]),
    )

    const jobs = await store.jobs.list({ schedule: 'nightly' })
    expect(jobs.map((job) => [job.repo.path, job.actor, job.trigger])).toEqual([
      ['games/b', 'header:jane', 'schedule'],
      ['games/a', 'header:jane', 'schedule'],
    ])

    const list = await send('/api/schedules/runs', 'GET', asReader)
    const body = (await list.json()) as ScheduleRunList
    expect(body.schedules).toHaveLength(1)
    expect(body.schedules[0]?.runs[0]).toMatchObject({
      at: '2026-10-30T12:00:00.000Z',
      actor: 'header:jane',
      jobs: 2,
      queued: 2,
      analyzers: ['licenses'],
    })
    const next = body.schedules[0]?.next ?? []
    expect(next).toHaveLength(5)
    expect(next.toSorted()).toEqual(next)
    expect(next.every((at) => at > '2026-10-30T12:00:00.000Z' && at.endsWith(':00:00.000Z'))).toBe(
      true,
    )
  })

  test('running a schedule by hand leaves out analyzers repo.analyzers turns off', async () => {
    await store.settings.put({
      id: 'off',
      key: 'repo.analyzers',
      scope: { repos: ['work:games/a'] },
      value: { off: ['licenses'] },
      secret: false,
      updatedAt: '2026-10-01T00:00:00.000Z',
    })
    await send('/api/schedules/nightly/run', 'POST', asAdmin)
    await settled()
    expect((await runs()).map((entry) => entry.details)).toEqual([{ queued: 1, skipped: 0 }])
    const jobs = await store.jobs.list({ schedule: 'nightly' })
    expect(jobs.map((job) => job.repo.path)).toEqual(['games/b'])
  })

  test('lists whole runs when a run queues more jobs than one read covers', async () => {
    for (let run = 0; run < 12; run++) {
      const createdAt = new Date(Date.UTC(2026, 9, 1 + run, 3)).toISOString()
      for (let index = 0; index < 60; index++)
        await store.jobs.enqueue({
          analyzer: 'licenses',
          repo: { forge: 'work', path: `games/r${index}` },
          trigger: 'schedule',
          schedule: 'nightly',
          createdAt,
        })
    }
    const list = await send('/api/schedules/runs?limit=12', 'GET', asReader)
    const body = (await list.json()) as ScheduleRunList
    const listed = body.schedules[0]?.runs ?? []
    expect(listed).toHaveLength(12)
    expect(listed.every((run) => run.jobs === 60 && run.queued === 60)).toBe(true)
    expect(listed[0]?.at).toBe('2026-10-12T03:00:00.000Z')
  })

  test('answers before the forge does and logs a failed run', async () => {
    const forge = Promise.withResolvers<{ archived: boolean }>()
    createRepo = () => forge.promise
    const run = await send('/api/schedules/nightly/run', 'POST', asAdmin)
    expect(run.status).toBe(202)
    forge.reject(new Error('gitlab is down'))
    await settled()
    expect((await runs()).map((entry) => entry.details)).toEqual([
      { queued: 0, skipped: 0, error: 'gitlab is down' },
    ])
    expect(await store.jobs.list({ schedule: 'nightly' })).toEqual([])
  })

  test('running needs analyses:run, unknown schedules are 404', async () => {
    expect((await send('/api/schedules/nightly/run', 'POST', asReader)).status).toBe(403)
    expect((await send('/api/schedules/missing/run', 'POST', asAdmin)).status).toBe(404)
  })
})
