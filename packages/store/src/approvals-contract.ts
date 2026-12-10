import { expect, test } from 'bun:test'

import { ApprovalsFileVersionConflictError } from './approvals.ts'
import type { ApprovalDecision, Store } from './types.ts'

const at = (minute: number) => `2026-11-02T09:${String(minute).padStart(2, '0')}:00.000Z`
const repo = 'work:widgets/shape-base'

const decision = (overrides: Partial<ApprovalDecision> = {}): ApprovalDecision => ({
  id: 'd1',
  repo,
  mergeRequest: 7,
  title: 'chore: bump some-lib',
  author: 'dev-one',
  head: 'abc123',
  kind: 'rule',
  outcome: 'declined',
  reason: 'The rules did not clearly match.',
  at: at(1),
  ...overrides,
})

/** Shared `ApprovalStore` contract tests; `store` returns a fresh, empty store per test. */
export function approvalStoreTests(store: () => Store): void {
  test('approvals: the virtual file grows a version and a revision per write', async () => {
    const approvals = store().approvals
    expect(await approvals.getFile(repo)).toBeUndefined()
    const first = await approvals.putFile({ repo, text: 'one', at: at(1), by: 'u1' }, 0)
    expect(first).toEqual({ repo, text: 'one', version: 1, updatedAt: at(1), updatedBy: 'u1' })
    await approvals.putFile({ repo, text: 'two', at: at(2), by: 'u2', note: 'reset' })
    expect(await approvals.getFile(repo)).toMatchObject({ text: 'two', version: 2 })
    expect(await approvals.history(repo)).toEqual([
      { repo, version: 2, text: 'two', author: 'u2', at: at(2), note: 'reset' },
      { repo, version: 1, text: 'one', author: 'u1', at: at(1) },
    ])
    expect(await approvals.history(repo, 1)).toHaveLength(1)
    expect(await approvals.getFile('work:other')).toBeUndefined()
  })

  test('approvals: a stale expected version writes nothing', async () => {
    const approvals = store().approvals
    await approvals.putFile({ repo, text: 'one', at: at(1), by: 'u1' })
    const error = await approvals
      .putFile({ repo, text: 'two', at: at(2), by: 'u2' }, 0)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApprovalsFileVersionConflictError)
    expect(error).toMatchObject({ stored: 1 })
    expect(await approvals.getFile(repo)).toMatchObject({ text: 'one', version: 1 })
    expect(await approvals.history(repo)).toHaveLength(1)
  })

  test('approvals: decisions keep every field and filter by repository, MR and time', async () => {
    const approvals = store().approvals
    const full = decision({
      id: 'd2',
      outcome: 'approved',
      kind: 'release',
      rule: 'Release MRs',
      webUrl: 'https://forge.example/widgets/shape-base/-/merge_requests/8',
      mergeRequest: 8,
      conditions: [
        { id: 'pipeline', ok: true },
        { id: 'paths', ok: true },
      ],
      at: at(3),
    })
    await approvals.record(decision())
    await approvals.record(full)
    await approvals.record(decision({ id: 'd3', repo: 'work:other', at: at(4) }))
    await approvals.record(decision({ id: 'd4', at: at(0) }))
    expect((await approvals.decisions({ repo })).map((d) => d.id)).toEqual(['d2', 'd1', 'd4'])
    expect(await approvals.decisions({ repo, mergeRequest: 8 })).toEqual([full])
    expect((await approvals.decisions({ repo, since: at(1) })).map((d) => d.id)).toEqual([
      'd2',
      'd1',
    ])
    expect((await approvals.decisions({ repo, limit: 1 })).map((d) => d.id)).toEqual(['d2'])
    await approvals.record(decision({ reason: 'Replaced.' }))
    expect((await approvals.decisions({ repo, mergeRequest: 7 })).map((d) => d.reason)).toEqual([
      'Replaced.',
      'The rules did not clearly match.',
    ])
  })
}
