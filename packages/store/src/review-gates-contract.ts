import { expect, test } from 'bun:test'

import type { ReviewGate, Store } from './types.ts'

const at = (minute: number) => `2026-11-02T09:${String(minute).padStart(2, '0')}:00.000Z`
const repo = { forge: 'work', path: 'widgets/shape-base' }

const gate = (overrides: Partial<ReviewGate> = {}): ReviewGate => ({
  repo,
  mergeRequest: 7,
  level: 'repository',
  requests: 0,
  createdAt: at(0),
  updatedAt: at(0),
  ...overrides,
})

/** Shared `ReviewGateStore` contract tests; `store` returns a fresh, empty store per test. */
export function reviewGateStoreTests(store: () => Store): void {
  test('review gates: one gate per merge request', async () => {
    const gates = store().reviewGates
    expect(await gates.get(repo, 7)).toBeUndefined()
    expect(await gates.create(gate())).toBe(true)
    expect(await gates.create(gate({ level: 'personal' }))).toBe(false)
    expect(await gates.create(gate({ mergeRequest: 8 }))).toBe(true)
    expect(await gates.get(repo, 7)).toEqual(gate())
    expect(await gates.get({ ...repo, forge: 'other' }, 7)).toBeUndefined()
  })

  test('review gates: updates only from the expected version and keep every field', async () => {
    const gates = store().reviewGates
    await gates.create(gate())
    const full = gate({
      level: 'merge-request',
      noteId: '501',
      optedOutAt: at(2),
      requestedAt: at(3),
      requestedBy: 'dev-one',
      requestedVia: 'button',
      requestedHead: 'abc123',
      requests: 2,
      requestsSince: at(1),
      closedAt: at(4),
      updatedAt: at(5),
    })
    expect(await gates.update(full, at(1))).toBe(false)
    expect(await gates.update(full, at(0))).toBe(true)
    expect(await gates.get(repo, 7)).toEqual(full)
    expect(await gates.update({ ...full, closedAt: undefined, updatedAt: at(6) }, at(0))).toBe(
      false,
    )
    const reopened = { ...full, updatedAt: at(6) }
    delete reopened.closedAt
    expect(await gates.update(reopened, at(5))).toBe(true)
    expect(await gates.get(repo, 7)).toEqual(reopened)
  })

  test('review gates: remove and prune closed gates', async () => {
    const gates = store().reviewGates
    await gates.create(gate({ mergeRequest: 1, closedAt: at(1) }))
    await gates.create(gate({ mergeRequest: 2, closedAt: at(10) }))
    await gates.create(gate({ mergeRequest: 3 }))
    expect(await gates.prune(at(5))).toBe(1)
    expect(await gates.get(repo, 1)).toBeUndefined()
    expect(await gates.get(repo, 2)).toBeDefined()
    await gates.remove(repo, 3)
    expect(await gates.get(repo, 3)).toBeUndefined()
  })
}
