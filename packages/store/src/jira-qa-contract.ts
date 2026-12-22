import { expect, test } from 'bun:test'

import type { JiraQaBoardRecord, JiraQaRoundRecord, Store } from './types.ts'

const at = (minute: number) => `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`

const board = (overrides: Partial<JiraQaBoardRecord> = {}): JiraQaBoardRecord => ({
  credentialId: 'cred-1',
  boardId: 12,
  name: 'Checkout Board',
  type: 'scrum',
  projectKey: 'ABC',
  projectName: 'Checkout',
  url: 'https://widgets.atlassian.net/boards/12',
  enabled: true,
  activatedAt: at(0),
  testingStatuses: ['3', '4'],
  language: 'Russian',
  keepEnglishTerms: true,
  onNoChanges: 'skip',
  readQaComments: true,
  instructions: 'Check cart discounts',
  columns: [
    { name: 'In Progress', statuses: [{ id: '2', name: 'Coding', category: 'doing' }] },
    { name: 'Testing', statuses: [{ id: '3', name: 'In QA', category: 'doing' }] },
  ],
  cursorAt: at(1),
  updatedAt: at(1),
  updatedBy: 'user-1',
  ...overrides,
})

const round = (overrides: Partial<JiraQaRoundRecord> = {}): JiraQaRoundRecord => ({
  credentialId: 'cred-1',
  issueKey: 'ABC-42',
  round: 1,
  boardId: 12,
  transitionId: 'tr-100',
  status: 'In QA',
  commentId: '9001',
  commentUrl: 'https://widgets.atlassian.net/browse/ABC-42?focusedCommentId=9001',
  snapshots: [{ identity: 'work:acme/checkout-web!42', head: 'aaa111' }],
  summary: { overview: 'Updated rounding' },
  model: 'claude-sonnet',
  costUsd: 0.03,
  createdAt: at(2),
  ...overrides,
})

/** Shared `JiraQaStore` contract tests. */
export function jiraQaStoreTests(store: () => Store): void {
  test('jiraQa: upserts and lists boards per credential', async () => {
    const jiraQa = store().jiraQa
    if (!jiraQa) return
    expect(await jiraQa.getBoard('cred-1', 12)).toBeUndefined()
    await jiraQa.putBoard(board())
    await jiraQa.putBoard(board({ boardId: 7, name: 'Alpha Board', credentialId: 'cred-1' }))
    await jiraQa.putBoard(board({ boardId: 99, name: 'Other Site', credentialId: 'cred-2' }))

    expect(await jiraQa.getBoard('cred-1', 12)).toEqual(board())
    const list = await jiraQa.listBoards('cred-1')
    expect(list.map((item) => item.boardId)).toEqual([7, 12])

    const updated = board({ enabled: false, lastError: 'timeout', updatedAt: at(5) })
    await jiraQa.putBoard(updated)
    expect(await jiraQa.getBoard('cred-1', 12)).toEqual(updated)
  })

  test('jiraQa: stores rounds in order and deduplicates round number and transitionId', async () => {
    const jiraQa = store().jiraQa
    if (!jiraQa) return
    expect(
      await jiraQa.addRound(round({ round: 2, transitionId: 'tr-200', createdAt: at(5) })),
    ).toBe(true)
    expect(
      await jiraQa.addRound(round({ round: 1, transitionId: 'tr-100', createdAt: at(2) })),
    ).toBe(true)
    expect(await jiraQa.addRound(round({ round: 1, transitionId: 'tr-300' }))).toBe(false)
    expect(await jiraQa.addRound(round({ round: 3, transitionId: 'tr-100' }))).toBe(false)

    const rounds = await jiraQa.listRounds('cred-1', 'ABC-42')
    expect(rounds.map((r) => r.round)).toEqual([1, 2])
    expect(rounds[0]).toEqual(round({ round: 1, transitionId: 'tr-100', createdAt: at(2) }))
  })

  test('jiraQa: deduplicates deliveries, claims due ones with leases and finishes them', async () => {
    const jiraQa = store().jiraQa
    if (!jiraQa) return
    const first = await jiraQa.enqueueDelivery({
      id: 'del-1',
      credentialId: 'cred-1',
      boardId: 12,
      issueKey: 'ABC-42',
      issueTitle: 'Fix tax',
      transitionId: 'tr-100',
      transitionStatus: 'In QA',
      transitionAt: at(1),
      via: 'poll',
      runAfter: at(2),
      repos: [],
      createdAt: at(1),
    })
    expect(first?.status).toBe('pending')
    expect(first?.attempts).toBe(0)

    const dup = await jiraQa.enqueueDelivery({
      credentialId: 'cred-1',
      boardId: 19,
      issueKey: 'ABC-42',
      transitionId: 'tr-100',
      transitionStatus: 'In QA',
      transitionAt: at(1),
      via: 'webhook',
      runAfter: at(1),
      repos: [],
      createdAt: at(1),
    })
    expect(dup).toBeUndefined()

    await jiraQa.enqueueDelivery({
      id: 'del-2',
      credentialId: 'cred-1',
      boardId: 12,
      issueKey: 'ABC-43',
      transitionId: 'tr-101',
      transitionStatus: 'In QA',
      transitionAt: at(5),
      via: 'poll',
      runAfter: at(10),
      repos: [],
      createdAt: at(5),
    })

    expect(await jiraQa.claimDeliveries('worker-a', at(1), at(4))).toEqual([])
    const claimed = await jiraQa.claimDeliveries('worker-a', at(2), at(4))
    expect(claimed.map((d) => [d.id, d.status, d.attempts, d.claimedBy])).toEqual([
      ['del-1', 'processing', 1, 'worker-a'],
    ])
    expect(await jiraQa.claimDeliveries('worker-b', at(3), at(6))).toEqual([])

    const reclaimed = await jiraQa.claimDeliveries('worker-b', at(4), at(7))
    expect(reclaimed.map((d) => [d.id, d.attempts, d.claimedBy])).toEqual([
      ['del-1', 2, 'worker-b'],
    ])

    const done = await jiraQa.finishDelivery('del-1', {
      status: 'posted',
      finishedAt: at(5),
      round: 1,
      repos: ['work:acme/checkout-web'],
      commentId: '9001',
      commentUrl: 'https://widgets.atlassian.net/browse/ABC-42?focusedCommentId=9001',
      model: 'claude-sonnet',
      costUsd: 0.03,
    })
    expect(done?.status).toBe('posted')
    expect(done?.claimedBy).toBeUndefined()
    expect(done?.repos).toEqual(['work:acme/checkout-web'])

    const posted = await jiraQa.listDeliveries({ status: 'posted' })
    expect(posted.map((d) => d.id)).toEqual(['del-1'])
    const all = await jiraQa.listDeliveries({ boardId: 12 })
    expect(all.map((d) => d.id)).toEqual(['del-2', 'del-1'])
  })
}
