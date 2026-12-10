import { describe, expect, test } from 'bun:test'

import { memoryStore } from '@holtkeeper/store/memory'

import { migrateReviewModes, REVIEW_MODE_MIGRATION_MARKER } from './review-mode-migration.ts'

const now = () => new Date('2026-12-10T12:00:00.000Z')

const seed = async (store: ReturnType<typeof memoryStore>) => {
  await store.settings.put({
    id: 'freeze',
    key: 'repo.freeze',
    scope: { repos: ['shapes/widget'] },
    value: { frozen: true, reason: 'Vendored', until: '2027-01-01T00:00:00.000Z' },
    secret: false,
    updatedAt: '2026-11-01T00:00:00.000Z',
  })
  await store.settings.put({
    id: 'quiet',
    key: 'mergeRequests.review',
    scope: { all: true },
    value: { mode: 'silent' },
    secret: false,
    updatedAt: '2026-11-02T00:00:00.000Z',
  })
}

describe('migrateReviewModes', () => {
  test('converts entries, audits them, sets the marker and runs once', async () => {
    const store = memoryStore()
    await seed(store)
    const lines: string[] = []
    const result = await migrateReviewModes({ store, now, log: (line) => lines.push(line) })
    expect(result).toEqual({ status: 'done', converted: 2, removed: 0 })
    expect(await store.settings.list('repo.freeze')).toEqual([])
    expect(
      (await store.settings.list('mergeRequests.review')).map((entry) => [entry.id, entry.value]),
    ).toEqual(
      expect.arrayContaining([
        ['freeze', { mode: 'requested', offer: false, reason: 'Vendored' }],
        ['quiet', { mode: 'requested', offer: false }],
      ]),
    )
    const { events } = await store.audit.list({ action: 'settings.migrate' })
    expect(
      events.map((event) => event.target.id ?? '').toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['freeze', 'freeze', 'quiet'])
    expect(lines.some((line) => line.includes('ended at 2027-01-01T00:00:00.000Z'))).toBe(true)
    expect(await store.kv?.get(REVIEW_MODE_MIGRATION_MARKER)).toMatchObject({ converted: 2 })
    expect(await migrateReviewModes({ store, now })).toMatchObject({ status: 'already' })
  })

  test('a lease held by another process waits for its marker, or fails', async () => {
    const store = memoryStore()
    await seed(store)
    await store.kv?.acquireLease?.('migration:review-modes', 'other', 120, now())
    const waited = await migrateReviewModes({
      store,
      now,
      holder: 'me',
      sleep: async () => store.kv?.set(REVIEW_MODE_MIGRATION_MARKER, { at: now().toISOString() }),
    })
    expect(waited).toMatchObject({ status: 'already' })
    await store.kv?.delete(REVIEW_MODE_MIGRATION_MARKER)
    const failed = await migrateReviewModes({ store, now, holder: 'me', waitMs: 0 }).catch(
      (error: unknown) => String(error),
    )
    expect(failed).toContain('another process holds')
    expect(await store.settings.list('repo.freeze')).toHaveLength(1)
  })

  test('repositories that would get louder keep their former mode', async () => {
    const store = memoryStore()
    await store.settings.put({
      id: 'freeze',
      key: 'repo.freeze',
      scope: { repos: ['acme:shapes/*'] },
      value: { frozen: true, reason: 'Vendored' },
      secret: false,
      updatedAt: '2026-11-01T00:00:00.000Z',
    })
    await store.settings.put({
      id: 'fast',
      key: 'mergeRequests.review',
      scope: { repos: ['acme:shapes/widget', 'acme:other/tool'] },
      value: { mode: 'automatic' },
      secret: false,
      updatedAt: '2026-11-02T00:00:00.000Z',
    })
    const lines: string[] = []
    await migrateReviewModes({
      store,
      now,
      repos: async () => [{ forge: 'acme', path: 'shapes/widget' }],
      log: (line) => lines.push(line),
    })
    expect(
      (await store.settings.list('mergeRequests.review')).find(
        (entry) => entry.id === 'review-mode-migration:acme:shapes/widget',
      )?.value,
    ).toEqual({ mode: 'requested', offer: false, reason: 'Vendored' })
    expect(lines.some((line) => line.includes('pinned'))).toBe(true)
  })
})
