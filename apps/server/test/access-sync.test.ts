import { beforeEach, describe, expect, test } from 'bun:test'

import type { AuthProvider } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { parseConfig } from '@holtkeeper/core'
import type { ForgeMember, GitForge, RepoRef } from '@holtkeeper/forge'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import {
  ACCESS_SYNC_STATUS_KEY,
  runAccessSync,
  sweepRepoAccess,
  trackedForSignIn,
} from '../src/access-sync.ts'

let members: Record<string, ForgeMember[] | Error>
let calls: string[]
const statusError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status })

const forge = {
  async listRepositoryMembers(path: string) {
    calls.push(path)
    const answer = members[path]
    if (answer instanceof Error) throw answer
    return answer ?? []
  },
} as unknown as GitForge

const config = parseConfig({
  forges: {
    work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => forge },
    other: { kind: 'gitlab', url: 'https://elsewhere.test', create: () => forge },
  },
  fleet: { work: { include: ['shapes/*'], exclude: ['shapes/secret'] } },
  teams: {},
})

const auth: AuthProvider = {
  ...noAuth(),
  signIn: { provider: 'gitlab', url: 'https://gitlab.test/' },
}

const member = (id: string, level: number): ForgeMember => ({
  id,
  username: `user${id}`,
  name: `User ${id}`,
  level,
  state: 'active',
})

let store: Store
const now = () => new Date('2026-11-02T09:00:00.000Z')
const repos: RepoRef[] = [
  { forge: 'work', path: 'shapes/circle' },
  { forge: 'work', path: 'shapes/square' },
]
const listRepos = async () => ({ repos, failed: [] })
const deps = () => ({ config, auth, store, now })

async function person(id: string, subject: string) {
  await store.users.putUser({
    id,
    name: id,
    grants: [],
    disabled: false,
    sessionVersion: 1,
    createdAt: '2026-10-01T00:00:00.000Z',
  })
  await store.users.putIdentity({ provider: 'gitlab', subject, userId: id })
}

const levels = async (userId: string) =>
  (await store.users.listRepoAccess(userId)).map((row) => `${row.path}:${row.level}:${row.source}`)

beforeEach(async () => {
  store = memoryStore()
  calls = []
  members = {}
  await person('ann', '1')
  await person('bob', '2')
})

describe('sweepRepoAccess', () => {
  test('adds and removes rows from member lists; unknown members are ignored', async () => {
    await store.users.replaceRepoAccess('bob', [
      {
        userId: 'bob',
        forge: 'work',
        path: 'shapes/square',
        level: 10,
        source: 'sign-in',
        syncedAt: 'x',
      },
    ])
    members = {
      'shapes/circle': [member('1', 30), member('99', 50)],
      'shapes/square': [member('1', 20)],
    }
    const status = await sweepRepoAccess(deps(), { listRepos })
    expect(await levels('ann')).toEqual(['shapes/circle:30:sweep', 'shapes/square:20:sweep'])
    expect(await levels('bob')).toEqual([])
    expect(status).toMatchObject({
      repos: 2,
      users: 2,
      added: 2,
      removed: 1,
      failed: [],
      forgeMatched: true,
    })
    expect(await store.kv!.get(ACCESS_SYNC_STATUS_KEY)).toEqual(status)
    const audited = (await store.audit.list()).events.find(
      (event) => event.action === 'access.synced',
    )
    expect(audited?.details).toMatchObject({ added: 2, removed: 1 })
  })

  test('a transient failure keeps the rows; 404 removes them', async () => {
    const keep = {
      userId: 'ann',
      forge: 'work',
      path: 'shapes/circle',
      level: 30,
      source: 'sweep' as const,
      syncedAt: 'x',
    }
    const gone = { ...keep, path: 'shapes/square' }
    await store.users.replaceRepoAccess('ann', [keep, gone])
    members = { 'shapes/circle': statusError(502), 'shapes/square': statusError(404) }
    const status = await sweepRepoAccess(deps(), { listRepos })
    expect(await levels('ann')).toEqual(['shapes/circle:30:sweep'])
    expect(status.failed).toEqual([{ repo: 'work:shapes/circle', error: 'HTTP 502' }])
    expect(status.removed).toBe(1)
  })

  test('repositories no longer tracked and forges no longer serving sign-in lose their rows', async () => {
    const row = {
      userId: 'ann',
      forge: 'work',
      path: 'shapes/circle',
      level: 30,
      source: 'sweep' as const,
      syncedAt: 'x',
    }
    await store.users.replaceRepoAccess('ann', [
      row,
      { ...row, path: 'shapes/archived' },
      { ...row, forge: 'other', path: 'gizmos/x' },
    ])
    members = { 'shapes/circle': [member('1', 30)] }
    const status = await sweepRepoAccess(deps(), { listRepos })
    expect(await levels('ann')).toEqual(['shapes/circle:30:sweep'])
    expect(status.removed).toBe(2)
  })

  test('a forge that cannot be listed keeps every row on it', async () => {
    await store.users.replaceRepoAccess('ann', [
      {
        userId: 'ann',
        forge: 'work',
        path: 'shapes/circle',
        level: 30,
        source: 'sweep',
        syncedAt: 'x',
      },
    ])
    const status = await sweepRepoAccess(deps(), {
      listRepos: async () => ({ repos: [], failed: ['work: HTTP 503'] }),
    })
    expect(await levels('ann')).toEqual(['shapes/circle:30:sweep'])
    expect(status.failed).toEqual([{ repo: 'work', error: 'work: HTTP 503' }])
  })

  test('without a forge serving the sign-in GitLab nothing is removed', async () => {
    await store.users.replaceRepoAccess('ann', [
      {
        userId: 'ann',
        forge: 'work',
        path: 'shapes/circle',
        level: 30,
        source: 'sweep',
        syncedAt: 'x',
      },
    ])
    const elsewhere = { ...noAuth(), signIn: { provider: 'gitlab', url: 'https://nowhere.test' } }
    const status = await sweepRepoAccess({ ...deps(), auth: elsewhere }, { listRepos })
    expect(status).toMatchObject({ forgeMatched: false, repos: 0 })
    expect(calls).toEqual([])
    expect(await levels('ann')).toEqual(['shapes/circle:30:sweep'])
  })

  test('the duty runs one sweep at a time', async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>()
    members = { 'shapes/circle': [member('1', 30)] }
    const slow = {
      ...config,
      forges: {
        work: {
          ...config.forges.work!,
          create: () =>
            ({
              async listRepositoryMembers(path: string) {
                calls.push(path)
                await gate
                return members[path] ?? []
              },
            }) as unknown as GitForge,
        },
      },
    }
    const shared = { config: slow, auth, store, now }
    const first = runAccessSync(shared)
    const second = runAccessSync(shared)
    expect(second).toBe(first)
    release()
    await first
  })
})

describe('trackedForSignIn', () => {
  test('matches paths against the fleet of forges serving the sign-in GitLab only', () => {
    const tracked = trackedForSignIn({ config, auth }, [
      'shapes/circle',
      'shapes/secret',
      'gizmos/x',
    ])
    expect([...tracked]).toEqual([['shapes/circle', [{ forge: 'work', path: 'shapes/circle' }]]])
  })
})
