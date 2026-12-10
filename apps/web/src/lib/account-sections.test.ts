import { describe, expect, test } from 'bun:test'

import { parseAccountSection, visibleAccountSections } from './account-sections.ts'

describe('account sections', () => {
  test('only known sections parse', () => {
    expect(parseAccountSection('agents')).toBe('agents')
    expect(parseAccountSection('reviews')).toBe('reviews')
    expect(parseAccountSection('sign-in')).toBeUndefined()
    expect(parseAccountSection('linked')).toBeUndefined()
    expect(parseAccountSection(undefined)).toBeUndefined()
  })

  test('every provider gets the same sections', () => {
    expect(visibleAccountSections()).toEqual([
      'profile',
      'access',
      'agents',
      'reviews',
      'preferences',
    ])
  })
})
