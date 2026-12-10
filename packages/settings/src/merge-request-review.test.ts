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
    const group = entry('g', { repos: ['shapes/**'] }, { mode: 'requested', reason: 'Ask first' })
    const own = entry('r', { repos: ['shapes/widget-core'] }, { mode: 'automatic' })
    expect(resolveMergeRequestReview([group, own], widget)).toEqual({
      mode: 'requested',
      offer: true,
      reason: 'Ask first',
      entry: group,
    })
    expect(resolveMergeRequestReview([group, own], core)).toEqual({ mode: 'automatic', entry: own })
  })

  test('a leftover silent value reads as requested without an offer', () => {
    const quiet = entry('q', { all: true }, { mode: 'silent', reason: 'Vendored' })
    expect(resolveMergeRequestReview([quiet], widget)).toEqual({
      mode: 'requested',
      offer: false,
      reason: 'Vendored',
      entry: quiet,
    })
    expect(mergeRequestReview.schema.parse({ mode: 'silent', reason: ' ' })).toEqual({
      mode: 'requested',
      offer: false,
    })
  })

  test('offer defaults on and is dropped for automatic', () => {
    expect(mergeRequestReview.schema.parse({ mode: 'requested' })).toEqual({
      mode: 'requested',
      offer: true,
    })
    expect(mergeRequestReview.schema.parse({ mode: 'automatic', offer: false })).toEqual({
      mode: 'automatic',
    })
  })

  test('invalid and secret values count as the default', () => {
    expect(resolveMergeRequestReview([entry('a', { all: true }, { mode: 'off' })], widget)).toEqual(
      { mode: 'automatic' },
    )
    expect(
      resolveMergeRequestReview([entry('s', { all: true }, { mode: 'requested' }, true)], widget),
    ).toEqual({ mode: 'automatic' })
  })

  test('the old comments and read-only keys are retired', () => {
    expect(isRetiredSetting('mergeRequests.comments')).toBe(true)
    expect(isRetiredSetting('repo.freeze')).toBe(true)
    expect(isRetiredSetting('repo.readOnly')).toBe(true)
  })
})
