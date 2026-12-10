import { describe, expect, test } from 'bun:test'

import type { SettingEntry } from '@holtkeeper/store'

import { resolveMergeRequestReview } from './merge-request-review.ts'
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

  describe('keeps what each repository did before', () => {
    const shapes = { repos: ['acme:shapes/**'] }
    const widgetScope = { repos: ['acme:shapes/widget'] }
    const widgetRepo = { forge: 'acme', path: 'shapes/widget' }
    const gadgetRepo = { forge: 'acme', path: 'shapes/gadget' }
    const modeOf = (entries: readonly SettingEntry[], repo: typeof widgetRepo) => {
      const { entry: _, ...value } = resolveMergeRequestReview(entries, repo)
      return value
    }

    test('a narrower automatic entry under a freeze stays quiet', () => {
      const entries = [
        entry('f', 'repo.freeze', { frozen: true, reason: 'Freeze' }, shapes),
        entry('a', 'mergeRequests.review', { mode: 'automatic' }, widgetScope),
      ]
      const plan = planReviewModeMigration(entries, now)
      const after = apply(entries, plan)
      expect(modeOf(after, widgetRepo)).toEqual({
        mode: 'requested',
        offer: false,
        reason: 'Freeze',
      })
      expect(plan.notes).toContainEqual(expect.objectContaining({ id: 'a', action: 'tightened' }))
      expect(planReviewModeMigration(after, now, [widgetRepo])).toEqual({
        puts: [],
        removes: [],
        notes: [],
      })
    })

    test('a lift becomes the review value that applied under the freeze', () => {
      const entries = [
        entry('f', 'repo.freeze', { frozen: true, reason: 'Freeze' }, shapes),
        entry('r', 'mergeRequests.review', { mode: 'requested' }, shapes),
        entry('l', 'repo.freeze', { frozen: false }, widgetScope),
      ]
      const after = apply(entries, planReviewModeMigration(entries, now))
      expect(modeOf(after, widgetRepo)).toEqual({ mode: 'requested', offer: true })
      expect(modeOf(after, gadgetRepo)).toEqual({
        mode: 'requested',
        offer: false,
        reason: 'Freeze',
      })
    })

    test('a newer lift at the same scope beats an older freeze', () => {
      const entries = [
        entry('f', 'repo.freeze', { reason: 'Old' }, widgetScope, '2026-10-01T00:00:00.000Z'),
        entry('l', 'repo.freeze', { frozen: false }, widgetScope, '2026-11-01T00:00:00.000Z'),
      ]
      const plan = planReviewModeMigration(entries, now)
      expect(plan.notes).toContainEqual(
        expect.objectContaining({ id: 'f', action: 'dropped-overridden' }),
      )
      expect(modeOf(apply(entries, plan), widgetRepo)).toEqual({ mode: 'automatic' })
    })

    test('a listed repository that would get louder is pinned to its former value', () => {
      const entries = [
        entry('f', 'repo.freeze', { reason: 'Freeze' }, { repos: ['acme:shapes/*'] }),
        entry(
          'a',
          'mergeRequests.review',
          { mode: 'automatic' },
          {
            repos: ['acme:shapes/widget', 'acme:other/x'],
          },
        ),
      ]
      const plan = planReviewModeMigration(entries, now, [widgetRepo, gadgetRepo])
      const after = apply(entries, plan)
      expect(plan.puts).toContainEqual(
        expect.objectContaining({
          id: 'review-mode-migration:acme:shapes/widget',
          scope: { repos: ['acme:shapes/widget'] },
          value: { mode: 'requested', offer: false, reason: 'Freeze' },
        }),
      )
      expect(modeOf(after, widgetRepo).mode).toBe('requested')
      expect(modeOf(after, gadgetRepo).mode).toBe('requested')
      expect(modeOf(after, { forge: 'acme', path: 'other/x' })).toEqual({ mode: 'automatic' })
      const again = planReviewModeMigration(after, now, [widgetRepo, gadgetRepo])
      expect(again.puts).toEqual([])
    })
  })
})
