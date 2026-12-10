import { expect, test } from 'bun:test'

import type { Store } from './types.ts'

const at = (minute: number) => `2026-11-02T09:${String(minute).padStart(2, '0')}:00.000Z`

/** Shared `ReviewSignalStore` contract tests; `store` returns a fresh, empty store per test. */
export function reviewSignalStoreTests(store: () => Store): void {
  test('review signals: a source is claimed once until released', async () => {
    const signals = store().reviewSignals
    expect(await signals.claim('work:games/arcade!7#41', at(0))).toBe(true)
    expect(await signals.claim('work:games/arcade!7#41', at(1))).toBe(false)
    await signals.release('work:games/arcade!7#41')
    expect(await signals.claim('work:games/arcade!7#41', at(2))).toBe(true)
  })

  test('review signals: reaction counts replace per comment and sum per category', async () => {
    const signals = store().reviewSignals
    const signal = {
      repo: 'work:games/arcade',
      mergeRequest: 7,
      noteId: '50',
      category: 'style',
      up: 0,
      down: 1,
      updatedAt: at(0),
    }
    await signals.putReactions(signal)
    await signals.putReactions({ ...signal, down: 2, updatedAt: at(1) })
    await signals.putReactions({ ...signal, noteId: '51', category: 'bug', up: 3, down: 0 })
    await signals.putReactions({ ...signal, repo: 'work:games/puzzle', noteId: '9', up: 1 })

    expect(await signals.reactionTotals()).toEqual([
      { category: 'bug', comments: 1, up: 3, down: 0 },
      { category: 'style', comments: 2, up: 1, down: 3 },
    ])
    expect(await signals.reactionTotals({ repos: ['work:games/arcade'] })).toEqual([
      { category: 'bug', comments: 1, up: 3, down: 0 },
      { category: 'style', comments: 1, up: 0, down: 2 },
    ])
    await signals.putReactions({ ...signal, mergeRequest: 8, noteId: '60', up: 2, down: 0 })
    expect(
      (await signals.reactions({ repo: 'work:games/arcade' })).map((s) => [
        s.mergeRequest,
        s.noteId,
        s.up,
        s.down,
      ]),
    ).toEqual([
      [7, '50', 0, 2],
      [7, '51', 3, 0],
      [8, '60', 2, 0],
    ])
    expect(
      (await signals.reactions({ repo: 'work:games/arcade', mergeRequests: [8] })).map(
        (s) => s.noteId,
      ),
    ).toEqual(['60'])
  })

  test('review signals: signals keep what became of a comment and list across repositories', async () => {
    const signals = store().reviewSignals
    const signal = {
      repo: 'work:games/arcade',
      mergeRequest: 7,
      noteId: '50',
      category: 'bug',
      up: 0,
      down: 0,
      updatedAt: at(0),
    }
    await signals.putReactions(signal)
    await signals.putReactions({
      ...signal,
      outcome: 'fixed',
      mergeRequestState: 'merged',
      severity: 'major',
      source: 'agent',
      model: 'fast-model',
      promptVersion: 'p-1',
      humanReplies: 2,
      updatedAt: at(1),
    })
    await signals.putReactions({ ...signal, repo: 'work:games/puzzle', noteId: '9' })

    expect(await signals.reactions({ repo: 'work:games/arcade' })).toEqual([
      {
        ...signal,
        outcome: 'fixed',
        mergeRequestState: 'merged',
        severity: 'major',
        source: 'agent',
        model: 'fast-model',
        promptVersion: 'p-1',
        humanReplies: 2,
        updatedAt: at(1),
      },
    ])
    expect((await signals.reactions()).map((s) => [s.repo, s.noteId])).toEqual([
      ['work:games/arcade', '50'],
      ['work:games/puzzle', '9'],
    ])
  })
}
