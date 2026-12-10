import { describe, expect, test } from 'bun:test'

import type { SettingEntry } from '@holtkeeper/store'

import { mergeRequestReview } from './definitions.ts'
import { resolveMergeRequestReview } from './merge-request-review.ts'
import { isRetiredSetting } from './retired.ts'

const widget = { forge: 'acme', path: 'shapes/widget' }
const core = { forge: 'acme', path: 'shapes/widget-core' }

const entry = (
  id: string,
  scope: SettingEntry['scope'],
  value: unknown,
  secret = false,
): SettingEntry => ({
  id,
  key: 'mergeRequests.review',
  scope,
  value,
  secret,
  updatedAt: '2026-11-01T00:00:00.000Z',
})

describe('mergeRequests.review', () => {
  test('automatic without an entry', () => {
    expect(resolveMergeRequestReview([], widget)).toEqual({ mode: 'automatic' })
    expect(mergeRequestReview.default).toEqual({ mode: 'automatic' })
  })

  test('a repository entry beats a group entry', () => {
    const group = entry('g', { repos: ['shapes/**'] }, { mode: 'silent', reason: 'Quiet folder' })
    const own = entry('r', { repos: ['shapes/widget-core'] }, { mode: 'requested' })
    expect(resolveMergeRequestReview([group, own], widget)).toEqual({
      mode: 'silent',
      reason: 'Quiet folder',
      entry: group,
    })
    expect(resolveMergeRequestReview([group, own], core)).toEqual({ mode: 'requested', entry: own })
  })

  test('invalid and secret values count as the default', () => {
    expect(resolveMergeRequestReview([entry('a', { all: true }, { mode: 'off' })], widget)).toEqual(
      { mode: 'automatic' },
    )
    expect(
      resolveMergeRequestReview([entry('s', { all: true }, { mode: 'silent' }, true)], widget),
    ).toEqual({ mode: 'automatic' })
  })

  test('the old comments key is retired', () => {
    expect(isRetiredSetting('mergeRequests.comments')).toBe(true)
  })
})
