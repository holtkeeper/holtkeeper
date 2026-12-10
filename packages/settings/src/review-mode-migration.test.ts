import { describe, expect, test } from 'bun:test'

import type { SettingEntry } from '@holtkeeper/store'

import { planReviewModeMigration, type ReviewModeMigration } from './review-mode-migration.ts'

const now = new Date('2026-12-10T12:00:00.000Z')
const widget = { repos: ['shapes/widget'] }

const entry = (
  id: string,
  key: string,
  value: unknown,
  scope: SettingEntry['scope'] = widget,
  updatedAt = '2026-11-01T00:00:00.000Z',
): SettingEntry => ({ id, key, scope, value, secret: false, updatedAt, updatedBy: 'u1' })

const apply = (entries: readonly SettingEntry[], plan: ReviewModeMigration) => {
  const byId = new Map(entries.map((item) => [item.id, item]))
  for (const put of plan.puts) byId.set(put.id, put)
  for (const id of plan.removes) byId.delete(id)
  return [...byId.values()]
}

const valueOf = (plan: ReviewModeMigration, id: string) =>
  plan.puts.find((put) => put.id === id)?.value

describe('planReviewModeMigration', () => {
  test('silent becomes requested without an offer, with and without a reason', () => {
    const plan = planReviewModeMigration(
      [
        entry('a', 'mergeRequests.review', { mode: 'silent', reason: 'Vendored' }),
        entry('b', 'mergeRequests.review', { mode: 'silent' }, { all: true }),
      ],
      now,
    )
    expect(valueOf(plan, 'a')).toEqual({ mode: 'requested', offer: false, reason: 'Vendored' })
    expect(valueOf(plan, 'b')).toEqual({ mode: 'requested', offer: false })
    expect(plan.puts[0]).toMatchObject({
      key: 'mergeRequests.review',
      updatedBy: 'system:migration',
    })
    expect(plan.removes).toEqual([])
  })

  test('freeze converts in place; expired dropped; a future until is lost', () => {
    const plan = planReviewModeMigration(
      [
        entry('f', 'repo.freeze', { frozen: true, reason: 'Code freeze' }),
        entry(
          'x',
          'repo.freeze',
          { reason: 'Old', until: '2026-01-01T00:00:00.000Z' },
          { repos: ['shapes/old'] },
        ),
        entry(
          'u',
          'repo.freeze',
          { reason: 'Soon', until: '2027-01-01T00:00:00.000Z' },
          { repos: ['shapes/soon'] },
        ),
      ],
      now,
    )
    expect(plan.puts.find((put) => put.id === 'f')).toMatchObject({
      key: 'mergeRequests.review',
      value: { mode: 'requested', offer: false, reason: 'Code freeze' },
      updatedAt: '2026-11-01T00:00:00.000Z',
    })
    expect(plan.removes).toEqual(['x'])
    expect(valueOf(plan, 'u')).toEqual({ mode: 'requested', offer: false, reason: 'Soon' })
    expect(plan.notes.map((item) => [item.id, item.action])).toEqual(
      expect.arrayContaining([
        ['x', 'dropped-expired'],
        ['u', 'until-lost'],
      ]),
    )
  })

  test('readOnly true converts, false stays', () => {
    const plan = planReviewModeMigration(
      [
        entry('t', 'repo.readOnly', true),
        entry('n', 'repo.readOnly', false, { repos: ['shapes/x'] }),
      ],
      now,
    )
    expect(valueOf(plan, 't')).toEqual({ mode: 'requested', offer: false })
    expect(plan.puts).toHaveLength(1)
    expect(plan.removes).toEqual([])
  })

  test('a lift becomes automatic only without a review entry at its scope', () => {
    const alone = planReviewModeMigration(
      [entry('l', 'repo.freeze', { frozen: false, reason: 'Ours' })],
      now,
    )
    expect(valueOf(alone, 'l')).toEqual({ mode: 'automatic', reason: 'Ours' })
    const withEntry = planReviewModeMigration(
      [
        entry('l', 'repo.freeze', { frozen: false }),
        entry('e', 'mergeRequests.review', { mode: 'requested' }),
      ],
      now,
    )
    expect(withEntry.puts).toEqual([])
    expect(withEntry.removes).toEqual(['l'])
  })

  test('collisions keep the strictest value and the existing id', () => {
    const plan = planReviewModeMigration(
      [
        entry(
          'e',
          'mergeRequests.review',
          { mode: 'automatic', reason: 'Fast' },
          widget,
          '2026-10-01T00:00:00.000Z',
        ),
        entry('f', 'repo.freeze', { reason: 'Shared code' }, widget, '2026-11-05T00:00:00.000Z'),
      ],
      now,
    )
    expect(plan.puts).toEqual([
      {
        id: 'e',
        key: 'mergeRequests.review',
        scope: widget,
        value: { mode: 'requested', offer: false, reason: 'Shared code' },
        secret: false,
        updatedAt: '2026-11-05T00:00:00.000Z',
        updatedBy: 'system:migration',
      },
    ])
    expect(plan.removes).toEqual(['f'])

    const silent = planReviewModeMigration(
      [
        entry('s', 'mergeRequests.review', { mode: 'silent' }),
        entry('r', 'mergeRequests.review', { mode: 'requested', reason: 'Ask first' }),
      ],
      now,
    )
    expect(valueOf(silent, 'r')).toEqual({ mode: 'requested', offer: false, reason: 'Ask first' })
    expect(silent.removes).toEqual(['s'])
  })

  test('different scopes are not merged', () => {
    const plan = planReviewModeMigration(
      [
        entry('a', 'repo.freeze', { reason: 'A' }, { repos: ['shapes/a', 'shapes/b'] }),
        entry('b', 'repo.freeze', { reason: 'B' }, { repos: ['shapes/b', 'shapes/a'] }),
        entry('c', 'repo.freeze', { reason: 'C' }, { repos: ['shapes/c'] }),
      ],
      now,
    )
    expect(plan.puts.map((put) => put.id).toSorted()).toHaveLength(2)
    expect(plan.removes).toHaveLength(1)
  })

  test('secret entries are left alone and a second plan changes nothing', () => {
    const entries = [
      { ...entry('s', 'repo.freeze', 'sealed'), secret: true },
      entry('f', 'repo.freeze', { reason: 'Freeze' }),
      entry('m', 'mergeRequests.review', { mode: 'silent' }, { all: true }),
      entry('l', 'repo.freeze', { frozen: false }, { repos: ['shapes/l'] }),
    ]
    const plan = planReviewModeMigration(entries, now)
    expect(plan.notes.find((item) => item.id === 's')?.action).toBe('skipped-invalid')
    const again = planReviewModeMigration(apply(entries, plan), now)
    expect(again.puts).toEqual([])
    expect(again.removes).toEqual([])
  })
})
