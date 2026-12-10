import { describe, expect, test } from 'bun:test'

import { readReviewMode } from './review-mode.ts'

describe('readReviewMode', () => {
  test('reads requested, legacy silent and anything else', () => {
    expect(readReviewMode({ mode: 'requested', reason: 'Ask' })).toEqual({
      mode: 'requested',
      offer: true,
      reason: 'Ask',
    })
    expect(readReviewMode({ mode: 'requested', offer: false })).toMatchObject({ offer: false })
    expect(readReviewMode({ mode: 'silent', reason: 'Vendored' })).toEqual({
      mode: 'requested',
      offer: false,
      reason: 'Vendored',
    })
    expect(readReviewMode(undefined)).toEqual({ mode: 'automatic', offer: true, reason: '' })
  })
})
