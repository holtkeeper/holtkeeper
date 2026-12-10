import { beforeEach, describe, expect, test } from 'bun:test'

import type { StorageOverview } from '@holtkeeper/api'
import {
  type ArtifactStore,
  artifactId,
  artifactStorage,
  memoryArtifactStore,
  unzipArtifacts,
} from '@holtkeeper/artifacts'
import type { AuthProvider } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { defineAnalysis } from '@holtkeeper/report'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import { startArtifactRetention } from '../src/server.ts'

const bytesOf = (text: string) => new TextEncoder().encode(text)

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => ({ kind: 'fake' }) } },
  fleet: { work: { include: ['games/*'], exclude: [] } },
})

const imagesKind = defineAnalysis<{ files: number }>({
  kind: 'images',
  label: 'Images',
  schema: z.object({ files: z.number() }),
  summarize: () => [],
  toReport: (current) => ({
    kind: 'images',
    title: 'Images',
    generatedAt: current.createdAt,
    metrics: [],
    sections: [],
  }),
})

let store: Store
let artifacts: ArtifactStore
const setup = (auth: AuthProvider = noAuth(), extra: { artifacts?: ArtifactStore } = {}) => {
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
    analyses: [imagesKind],
    artifacts: extra.artifacts ?? artifacts,
    storage: [artifactStorage(extra.artifacts ?? artifacts)],
    now: () => new Date('2026-10-30T12:00:00.000Z'),
  })
}

const post = (
  app: ReturnType<typeof setup>,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  store = memoryStore()
  artifacts = memoryArtifactStore()
})

describe('artifacts', () => {
  test('downloads need a sign-in and come as attachments', async () => {
    const { id } = await artifacts.put(bytesOf('<svg/>'), {
      contentType: 'image/svg+xml',
      name: 'img/ünï.svg',
    })
    const anonymous = setup(headerAuth())
    expect((await anonymous.request(`/api/artifacts/${id}`)).status).toBe(401)
    const response = await setup().request(`/api/artifacts/${id}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/svg+xml')
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="_n_.svg"; filename*=UTF-8''%C3%BCn%C3%AF.svg`,
    )
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(await response.text()).toBe('<svg/>')
    expect((await setup().request(`/api/artifacts/${'0'.repeat(64)}`)).status).toBe(404)
    expect(
      (await setup(noAuth(), { artifacts: undefined as never }).request('/api/artifacts/x')).status,
    ).toBe(404)
  })

  test('redirects to a presigned URL when the store has one', async () => {
    const { id } = await artifacts.put(bytesOf('x'))
    const presigned: ArtifactStore = {
      ...artifacts,
      presign: async (key) => `https://bucket.test/${key}?sig=1`,
    }
    const response = await setup(noAuth(), { artifacts: presigned }).request(`/api/artifacts/${id}`)
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(`https://bucket.test/${id}?sig=1`)
  })

  test('zips several artifacts', async () => {
    const a = await artifacts.put(bytesOf('a'))
    const b = await artifacts.put(bytesOf('b'))
    const response = await post(setup(), '/api/artifacts/zip', {
      files: [
        { id: a.id, path: 'one/a.txt' },
        { id: b.id, path: 'b.txt' },
      ],
    })
    expect(response.headers.get('content-type')).toBe('application/zip')
    const files = unzipArtifacts(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(files).toSorted()).toEqual(['b.txt', 'one/a.txt'])
    expect(
      (await post(setup(), '/api/artifacts/zip', { files: [{ id: a.id, path: '../a' }] })).status,
    ).toBe(400)
  })
})

describe('analyses with artifacts', () => {
  test('ingests verified artifacts tagged with the analysis', async () => {
    const app = setup()
    const webp = bytesOf('webp!')
    const id = artifactId(webp)
    const wrong = await post(app, '/api/analyses', {
      repo: { forge: 'work', path: 'games/a' },
      kind: 'images',
      data: { files: 1 },
      artifacts: [{ id, base64: Buffer.from('other').toString('base64') }],
    })
    expect(wrong.status).toBe(400)

    const created = await post(app, '/api/analyses', {
      repo: { forge: 'work', path: 'games/a' },
      kind: 'images',
      data: { files: 1 },
      artifacts: [{ id, base64: Buffer.from(webp).toString('base64'), contentType: 'image/webp' }],
    })
    expect(created.status).toBe(201)
    const { id: analysis } = (await created.json()) as { id: string }
    expect((await artifacts.stat(id))?.tags).toEqual({
      repo: 'work:games/a',
      kind: 'images',
      analysis,
    })
  })
})

describe('storage', () => {
  test('reports usage per provider and clears with an audit event', async () => {
    await artifacts.put(bytesOf('abc'), {
      contentType: 'image/png',
      tags: { repo: 'work:games/a' },
    })
    const app = setup()
    const overview = (await (await app.request('/api/storage')).json()) as StorageOverview
    expect(overview.totalBytes).toBe(3)
    expect(overview.providers[0]).toMatchObject({
      id: 'artifacts',
      count: 1,
      clearable: true,
      available: true,
    })
    const cleared = await app.request('/api/storage/artifacts/clear', { method: 'POST' })
    expect(await cleared.json()).toEqual({ removed: 1, bytes: 3 })
    expect((await store.audit.list({ limit: 1 })).events[0]).toMatchObject({
      action: 'storage.clear',
      target: { type: 'storage', id: 'artifacts' },
    })
    expect((await app.request('/api/storage/nope/clear', { method: 'POST' })).status).toBe(404)
    expect((await setup(headerAuth()).request('/api/storage')).status).toBe(401)
  })
})

describe('artifact retention', () => {
  test('sweeps on start by age and size', async () => {
    let now = new Date('2026-10-01T00:00:00Z')
    const swept = memoryArtifactStore({ now: () => now, touchIntervalMs: 0 })
    await swept.put(bytesOf('old'))
    now = new Date('2026-10-29T00:00:00Z')
    await swept.put(bytesOf('new'))
    const lines: string[] = []
    const stop = startArtifactRetention(
      swept,
      { days: 7 },
      { now: () => now, log: (line) => lines.push(line) },
    )
    await Bun.sleep(5)
    stop()
    expect((await swept.usage()).count).toBe(1)
    expect(lines).toEqual(['artifacts: removed 1 (3 bytes)'])
    expect(startArtifactRetention(swept, undefined)).toBeFunction()
  })
})
