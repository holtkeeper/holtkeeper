import { beforeEach, describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import type {
  OnboardingAddResult,
  OnboardingCheck,
  OnboardingPackages,
  OnboardingRepositoryList,
  OnboardingState,
} from '@holtkeeper/api'
import type { AuthProvider } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { parseConfigFile } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { ForgeRole, GitForge } from '@holtkeeper/forge'
import { createConfigSource, liveConfig } from '@holtkeeper/managed-config'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'
import { forgeConnections } from '../src/forge-connections.ts'

const at = '2026-12-01T12:00:00.000Z'
const BOT = '7'
const ANN = '1'

const statusError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status })

interface Project {
  id: string
  archived?: boolean
  hooksRefused?: boolean
  members: Record<string, ForgeRole>
  files?: Record<string, string>
}

let projects: Record<string, Project>
let expired: boolean
let botQueued: boolean
let registered: [string, string, string][]

const tarball = (id: string, name: string) =>
  `"resolved": "https://forge.test/api/v4/projects/${id}/packages/npm/${name}/-/${name}-1.0.0.tgz"`

const seen = (as: string, key: string) => {
  if (expired && as === ANN) throw statusError(401)
  const found = Object.entries(projects).find(([path, each]) => path === key || each.id === key)
  if (!found?.[1].members[as]) throw statusError(404)
  return found
}

const repositoryOf = (path: string) => ({
  path,
  name: path.split('/').at(-1) ?? path,
  defaultBranch: 'main',
  webUrl: `https://forge.test/${path}`,
  cloneUrl: '',
  archived: projects[path]?.archived ?? false,
})

const forgeAs = (as: string) =>
  ({
    kind: 'gitlab',
    getCurrentUser: async () => {
      if (as === BOT && botQueued) await new Promise(() => {})
      return { id: as, username: as === BOT ? 'hk-bot' : 'ann', name: as }
    },
    getRepository: async (key: string) => repositoryOf(seen(as, key)[0]),
    headCommit: async (key: string) => {
      if (as === BOT && botQueued) await new Promise(() => {})
      return { sha: seen(as, key)[0] }
    },
    memberAccess: async (key: string, user: string) => {
      const role = seen(as, key)[1].members[user]
      return role && { role }
    },
    listMemberRepositories: async () => {
      if (expired && as === ANN) throw statusError(401)
      return Object.keys(projects)
        .filter((path) => projects[path]?.members[as])
        .map(repositoryOf)
    },
    listFiles: async (key: string) =>
      Object.keys(seen(as, key)[1].files ?? {}).map((path) => ({ path, type: 'file' })),
    readFile: async (key: string, file: string) => seen(as, key)[1].files?.[file],
    grantAccess: async (key: string, user: string, role: ForgeRole) => {
      const [, project] = seen(as, key)
      if (project.members[as] !== 'maintainer') throw statusError(403)
      project.members[user] = role
    },
    ensureWebhook: async (target: { project: string }, hook: { url: string }) => {
      const [path, project] = seen(as, target.project)
      if (project.members[as] !== 'maintainer' || project.hooksRefused) throw statusError(403)
      registered.push([as, path, hook.url])
      return { id: '5', hooks: [{ id: '5', scope: 'project', target: path }] }
    },
  }) as unknown as GitForge

const ann: Principal = { id: 'ann', name: 'Ann', provider: 'gitlab', grants: [] }

async function setup({ writeAccess = true, exclude = [] as string[] } = {}) {
  const store = memoryStore()
  const vault = aesVault('v'.repeat(32))
  const credentials = createCredentialService({ credentials: store.credentials, vault })
  const credentialId = (
    await credentials.create({
      name: 'work',
      kind: 'gitlab',
      url: 'https://forge.test',
      scope: { all: true },
      secret: 'bot-token',
    })
  ).id
  await store.config?.put({
    type: 'forge',
    id: 'work',
    updatedAt: at,
    data: {
      kind: 'gitlab',
      url: 'https://forge.test',
      credentialId,
      include: ['shapes/old'],
      exclude,
    },
  })
  if (!store.config) throw new Error('memory store has config')
  const source = await createConfigSource({
    file: parseConfigFile({}, { warn: () => {} }),
    store: store.config,
    forgeFactories: {
      gitlab: (doc) => ({
        kind: 'gitlab',
        url: doc.data.url,
        create: () => forgeAs(BOT),
        withAccessToken: () => ({
          kind: 'gitlab',
          url: doc.data.url,
          create: () => forgeAs(ANN),
        }),
      }),
    },
    revealToken: (id) => credentials.reveal(id),
    openSecret: (sealed) => vault.open(sealed),
  })
  await store.users.putUser({
    id: 'ann',
    name: 'Ann',
    grants: [],
    disabled: false,
    sessionVersion: 1,
    createdAt: at,
  })
  await store.users.putIdentity({ provider: 'gitlab', subject: ANN, userId: 'ann' })
  const revoked: string[] = []
  const changed: string[] = []
  const auth: AuthProvider = {
    ...noAuth(),
    authenticate: async () => ann,
    signIn: {
      provider: 'gitlab',
      url: 'https://forge.test',
      manageRole: 'developer',
      connect: {
        path: '/api/auth/gitlab/connect',
        writeAccess,
        revoke: async (token) => {
          revoked.push(token)
        },
      },
    },
    accessChanged: (id) => {
      changed.push(id)
    },
  }
  const app = createApp({
    config: liveConfig(source),
    configSource: source,
    auth,
    store,
    vault,
    credentials,
    settings: builtinSettings,
    analyses: [],
    analyzers: [],
    now: () => new Date(at),
  })
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`/api/onboarding${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  const connect = (access: 'read' | 'write' = 'read') =>
    forgeConnections({ auth, store, vault }).keep('ann', { token: `ann-${access}`, access })
  const include = async () => (await store.config?.get('forge', 'work'))?.data.include
  return { store, call, connect, include, revoked, changed }
}

const json = async <T>(response: Response) => (await response.json()) as T

beforeEach(() => {
  expired = false
  botQueued = false
  registered = []
  projects = {
    'shapes/old': { id: '10', members: { [ANN]: 'developer', [BOT]: 'developer' } },
    'shapes/circle': {
      id: '11',
      members: { [ANN]: 'maintainer', [BOT]: 'developer' },
      files: {
        'package-lock.json': `${tarball('20', 'widget')}, ${tarball('21', 'gadget')}, ${tarball('99', 'lost')}`,
        'node_modules/x/package-lock.json': tarball('10', 'never'),
      },
    },
    'shapes/square': { id: '12', members: { [ANN]: 'maintainer' } },
    'shapes/guest': { id: '13', members: { [ANN]: 'reporter', [BOT]: 'developer' } },
    'shapes/attic': { id: '14', archived: true, members: { [ANN]: 'owner', [BOT]: 'developer' } },
    'kit/widget': { id: '20', members: { [ANN]: 'maintainer' } },
    'kit/gadget': { id: '21', members: { [ANN]: 'reporter', [BOT]: 'reporter' } },
    'secret/lab': { id: '30', members: { [BOT]: 'developer' } },
  }
})

describe('onboarding', () => {
  test('the state tells the bot and whether the account is connected, never the token', async () => {
    const { call, connect, store } = await setup({ writeAccess: false })
    const state = await json<OnboardingState>(await call('GET', ''))
    expect(state).toMatchObject({
      available: true,
      forge: 'work',
      bot: { username: 'hk-bot' },
      canInvite: false,
      canWebhook: false,
      manageRole: 'developer',
    })
    expect(state).not.toHaveProperty('connected')
    expect((await call('GET', '/repositories')).status).toBe(409)
    await connect()
    const text = await (await call('GET', '')).text()
    expect(text).toContain('"connected":"read"')
    expect(text).not.toContain('ann-read')
    expect(JSON.stringify(await store.kv?.get('onboarding:connection:ann'))).not.toContain(
      'ann-read',
    )
  })

  test('lists what the person sees and marks what is already added', async () => {
    const { call, connect } = await setup()
    await connect()
    const { entries } = await json<OnboardingRepositoryList>(await call('GET', '/repositories'))
    expect(entries.find((each) => each.path === 'shapes/old')?.added).toBe(true)
    expect(entries.find((each) => each.path === 'shapes/circle')?.added).toBe(false)
    expect(entries.map((each) => each.path)).not.toContain('secret/lab')
  })

  test('check says why a repository cannot be added and how the bot stands', async () => {
    const { call, connect } = await setup({ exclude: ['shapes/square'] })
    await connect()
    const { repositories } = await json<OnboardingCheck>(
      await call('POST', '/check', {
        paths: ['shapes/circle', 'shapes/square', 'shapes/guest', 'shapes/attic', 'secret/lab'],
      }),
    )
    expect(repositories.map((each) => [each.path, each.blocked, each.bot])).toEqual([
      ['shapes/circle', undefined, 'ok'],
      ['shapes/square', 'excluded', 'missing'],
      ['shapes/guest', 'role', 'ok'],
      ['shapes/attic', 'archived', 'ok'],
      ['secret/lab', 'not-found', 'unknown'],
    ])
  })

  test('checks do not wait for requests of the bot', async () => {
    const { call, connect } = await setup()
    await connect()
    await call('GET', '')
    botQueued = true
    const response = await call('POST', '/check', { paths: ['shapes/circle'] })
    expect((await json<OnboardingCheck>(response)).repositories[0]?.bot).toBe('ok')
  })

  test('packages name the repositories the bot cannot read', async () => {
    const { call, connect } = await setup()
    await connect()
    const found = await json<OnboardingPackages>(
      await call('POST', '/packages', { paths: ['shapes/circle'] }),
    )
    expect(found.sources.map((each) => [each.path, each.packages, each.bot])).toEqual([
      ['kit/gadget', ['gadget'], 'ok'],
      ['kit/widget', ['widget'], 'missing'],
    ])
    expect(found.unresolved).toEqual(['lost'])
    expect(found.unread).toEqual([])
  })

  test('invites the bot as the person, only with write access', async () => {
    const { call, connect, store } = await setup()
    await connect('read')
    const input = { path: 'shapes/square', purpose: 'review' }
    expect((await call('POST', '/invite', input)).status).toBe(409)
    expect(projects['shapes/square']?.members[BOT]).toBeUndefined()
    await connect('write')
    expect((await call('POST', '/invite', input)).status).toBe(204)
    expect(projects['shapes/square']?.members[BOT]).toBe('developer')
    await call('POST', '/invite', { path: 'kit/widget', purpose: 'packages' })
    expect(projects['kit/widget']?.members[BOT]).toBe('reporter')
    expect((await call('POST', '/invite', { ...input, path: 'kit/gadget' })).status).toBe(409)
    expect((await store.audit.list()).events.map((event) => event.action)).toContain(
      'repo.invite_bot',
    )
  })

  test('adds repositories with their review mode and gives the token back', async () => {
    const { call, connect, include, store, revoked, changed } = await setup()
    await connect()
    const response = await call('POST', '/repositories', {
      paths: ['shapes/circle', 'shapes/old'],
      review: { mode: 'requested', offer: true },
    })
    expect(response.status).toBe(200)
    expect(await json<OnboardingAddResult>(response)).toEqual({
      added: [{ forge: 'work', path: 'shapes/circle' }],
      reviewKept: [],
      webhookFailed: [],
    })
    expect(registered).toEqual([])
    expect(await include()).toEqual(['shapes/circle', 'shapes/old'])
    const reviews = await store.settings.list('mergeRequests.review')
    expect(reviews.map((each) => [each.scope, each.value])).toEqual([
      [{ repos: ['work:shapes/circle'] }, { mode: 'requested', offer: true }],
    ])
    expect((await store.users.listRepoAccess('ann')).map((row) => [row.path, row.level])).toEqual([
      ['shapes/circle', 40],
      ['shapes/old', 30],
    ])
    expect(changed).toEqual(['ann'])
    expect(revoked).toEqual(['ann-read'])
    expect((await call('GET', '/repositories')).status).toBe(409)
  })

  test.each([['shapes/square'], ['shapes/guest'], ['shapes/attic'], ['secret/lab']])(
    'refuses to add %s and changes nothing',
    async (path) => {
      const { call, connect, include, store } = await setup()
      await connect()
      const response = await call('POST', '/repositories', {
        paths: ['shapes/circle', path],
        review: { mode: 'automatic' },
      })
      expect(response.status).toBe(409)
      expect(await include()).toEqual(['shapes/old'])
      expect(await store.settings.list('mergeRequests.review')).toEqual([])
      expect(await store.users.listRepoAccess('ann')).toEqual([])
    },
  )

  test('creates webhooks as the person where they are a maintainer', async () => {
    projects['shapes/line'] = { id: '15', members: { [ANN]: 'developer', [BOT]: 'developer' } }
    projects['shapes/arc'] = {
      id: '16',
      hooksRefused: true,
      members: { [ANN]: 'maintainer', [BOT]: 'developer' },
    }
    const { call, connect, store } = await setup()
    const input = {
      paths: ['shapes/circle', 'shapes/line', 'shapes/arc'],
      review: { mode: 'automatic' },
      webhook: true,
    }
    await connect('read')
    expect((await call('POST', '/repositories', input)).status).toBe(409)
    await connect('write')
    const result = await json<OnboardingAddResult>(await call('POST', '/repositories', input))
    expect(result.added).toHaveLength(3)
    expect(result.webhookFailed).toEqual([{ path: 'shapes/arc', error: 'HTTP 403' }])
    expect(registered).toEqual([
      [ANN, 'shapes/circle', expect.stringContaining('/api/webhooks/r/')],
    ])
    expect(await store.kv?.get('repo-hook:work:shapes/circle')).toMatchObject({
      createdBy: 'ann',
      registered: [{ hookId: '5', scope: 'project', target: 'shapes/circle' }],
    })
    expect(await store.kv?.get('repo-hook:work:shapes/arc')).toBeUndefined()
  })

  test('a broader quiet rule wins over the chosen mode', async () => {
    const { call, connect, store } = await setup()
    await store.settings.put({
      id: 'quiet',
      key: 'mergeRequests.review',
      scope: { repos: ['work:shapes/**'] },
      value: { mode: 'requested', offer: false },
      secret: false,
      updatedAt: at,
    })
    await connect()
    const response = await call('POST', '/repositories', {
      paths: ['shapes/circle'],
      review: { mode: 'automatic' },
    })
    expect((await json<OnboardingAddResult>(response)).reviewKept).toEqual(['shapes/circle'])
    expect(await store.settings.list('mergeRequests.review')).toHaveLength(1)
  })

  test('disconnecting revokes; a token GitLab no longer takes asks to connect again', async () => {
    const { call, connect, revoked } = await setup()
    await connect()
    expired = true
    const response = await call('GET', '/repositories')
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('connect again')
    expect((await call('DELETE', '/connection')).status).toBe(204)
    expect(revoked).toEqual(['ann-read'])
  })
})
