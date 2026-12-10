import { beforeEach, describe, expect, test } from 'bun:test'

import type { RepoReviewSettings } from '@holtkeeper/api'
import { testAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({}) as never } },
  fleet: { work: { include: ['shapes/*'], exclude: [] } },
})

const auth = testAuth({
  roles: {
    maintainer: [
      { scope: { repos: ['work:shapes/*'] }, actions: ['repos:read', 'settings:write'] },
    ],
    reader: [{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }],
    admin: [{ scope: { all: true }, actions: ['settings:read', 'settings:write'] }],
  },
})

let store: Store
const vault = aesVault('v'.repeat(32))

const app = () =>
  createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [],
    now: () => new Date('2026-12-10T10:00:00.000Z'),
  })

const send = (method: string, path: string, role: string, body?: unknown) =>
  app().request(path, {
    method,
    headers: {
      'x-forwarded-user': role,
      'x-forwarded-groups': role,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const call = (method: string, role: string, body?: unknown, repo = 'work:shapes/widget') =>
  send(method, `/api/repos/review?repo=${repo}`, role, body)

const view = async (response: Response | Promise<Response>, status = 200) => {
  const answer = await response
  expect(answer.status).toBe(status)
  return (await answer.json()) as RepoReviewSettings
}

beforeEach(() => {
  store = memoryStore()
})

describe('repository review mode', () => {
  test('reads the default, then an inherited entry with its pattern', async () => {
    expect(await view(call('GET', 'reader'))).toEqual({
      mode: 'automatic',
      source: 'default',
      canEdit: false,
    })
    await store.settings.put({
      id: 'group',
      key: 'mergeRequests.review',
      scope: { repos: ['work:shapes/*'] },
      value: { mode: 'requested', reason: 'Generated code' },
      secret: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(await view(call('GET', 'maintainer'))).toEqual({
      mode: 'requested',
      offer: true,
      reason: 'Generated code',
      source: 'inherited',
      pattern: 'work:shapes/*',
      canEdit: true,
    })
  })

  test('maintainers set and remove the repository entry and it is audited', async () => {
    expect(await view(call('PUT', 'maintainer', { mode: 'requested' }))).toMatchObject({
      mode: 'requested',
      source: 'repository',
    })
    const [entry] = await store.settings.list('mergeRequests.review')
    expect(entry).toMatchObject({
      scope: { repos: ['work:shapes/widget'] },
      value: { mode: 'requested' },
    })
    expect((await store.audit.list({ action: 'repo.review' })).events[0]?.changes).toContainEqual({
      field: 'mode',
      before: 'automatic',
      after: 'requested',
    })
    expect(await view(call('PUT', 'maintainer', { inherit: true }))).toMatchObject({
      mode: 'automatic',
      source: 'default',
    })
    expect(await store.settings.list('mergeRequests.review')).toEqual([])
  })

  test('refuses retired modes, readers and unknown repositories', async () => {
    expect((await call('PUT', 'maintainer', { mode: 'silent' })).status).toBe(400)
    expect((await call('PUT', 'reader', { mode: 'requested' })).status).toBe(403)
    expect((await call('GET', 'reader', undefined, 'other:x/y')).status).toBe(404)
  })

  test('sets requested without the offer and shows what removing it falls back to', async () => {
    await store.settings.put({
      id: 'group',
      key: 'mergeRequests.review',
      scope: { repos: ['work:shapes/*'] },
      value: { mode: 'automatic' },
      secret: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(
      await view(
        call('PUT', 'maintainer', { mode: 'requested', offer: false, reason: 'Vendored' }),
      ),
    ).toEqual({
      mode: 'requested',
      offer: false,
      reason: 'Vendored',
      source: 'repository',
      inherited: { mode: 'automatic', pattern: 'work:shapes/*' },
      canEdit: true,
    })
    expect((await store.audit.list({ action: 'repo.review' })).events[0]?.changes).toContainEqual({
      field: 'offer',
      after: false,
    })
  })

  test('only who manages a broader quiet scope makes one repository louder', async () => {
    await store.settings.put({
      id: 'everything',
      key: 'mergeRequests.review',
      scope: { all: true },
      value: { mode: 'requested', offer: false, reason: 'Ask first' },
      secret: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect((await call('PUT', 'maintainer', { mode: 'automatic' })).status).toBe(403)
    expect((await call('PUT', 'maintainer', { mode: 'requested' })).status).toBe(403)
    expect(
      await view(call('PUT', 'maintainer', { mode: 'requested', offer: false, reason: 'Ours' })),
    ).toMatchObject({ source: 'repository', offer: false })
    expect(await view(call('PUT', 'admin', { mode: 'automatic' }))).toMatchObject({
      mode: 'automatic',
    })
  })

  test('the generic settings API leaves review modes to admins', async () => {
    await store.settings.put({
      id: 'quiet',
      key: 'mergeRequests.review',
      scope: { repos: ['work:shapes/widget'] },
      value: { mode: 'silent' },
      secret: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    const put = { key: 'mergeRequests.review', scope: { repos: ['work:shapes/widget'] } }
    expect(
      (await send('PUT', '/api/settings', 'maintainer', { ...put, value: { mode: 'automatic' } }))
        .status,
    ).toBe(403)
    expect(
      (
        await send('POST', '/api/settings/draft', 'maintainer', {
          changes: [{ op: 'remove', id: 'quiet' }],
        })
      ).status,
    ).toBe(403)
    expect((await send('DELETE', '/api/settings/quiet', 'maintainer')).status).toBe(403)
    expect(await store.settings.list('mergeRequests.review')).toMatchObject([{ id: 'quiet' }])
    expect(
      (await send('PUT', '/api/settings', 'admin', { ...put, value: { mode: 'automatic' } }))
        .status,
    ).toBe(200)
    expect((await send('DELETE', '/api/settings/quiet', 'admin')).status).toBe(204)
  })
})
