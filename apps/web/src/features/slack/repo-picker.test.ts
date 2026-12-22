import { describe, expect, test } from 'bun:test'

import {
  buildSlackRepoCandidates,
  displaySelectedRepo,
  selectVisibleCandidates,
  toggleSlackRepoCandidate,
  wildcardDraftOf,
} from './repo-picker.ts'

describe('slack repo-picker helpers', () => {
  test('merges tracked and forge entries without duplicates and keeps tracked flag', () => {
    const result = buildSlackRepoCandidates({
      tracked: [
        { forge: 'work', path: 'acme/web' },
        { forge: 'other', path: 'ext/tool' },
      ],
      forgeId: 'work',
      forgeEntries: [{ path: 'acme/web' }, { path: 'acme/api' }],
      search: '',
    })
    expect(result).toEqual([
      { key: 'work:acme/api', forge: 'work', path: 'acme/api', tracked: false },
      { key: 'work:acme/web', forge: 'work', path: 'acme/web', tracked: true },
    ])
  })

  test('filters by substring and glob pattern', () => {
    const tracked = [
      { forge: 'work', path: 'acme/storefront' },
      { forge: 'work', path: 'acme/checkout-api' },
      { forge: 'work', path: 'platform/infra' },
    ]
    expect(
      buildSlackRepoCandidates({ tracked, forgeId: 'work', search: 'store' }).map((r) => r.path),
    ).toEqual(['acme/storefront'])
    expect(
      buildSlackRepoCandidates({ tracked, forgeId: 'work', search: 'acme/*' }).map((r) => r.path),
    ).toEqual(['acme/checkout-api', 'acme/storefront'])
  })

  test('toggles selection including legacy unprefixed paths on single forge', () => {
    const candidate = { key: 'work:acme/api', forge: 'work', path: 'acme/api', tracked: true }
    expect(toggleSlackRepoCandidate(['acme/api'], candidate, true)).toEqual([])
    expect(toggleSlackRepoCandidate(['acme/api'], candidate, false)).toEqual([
      'acme/api',
      'work:acme/api',
    ])
    expect(toggleSlackRepoCandidate([], candidate, true)).toEqual(['work:acme/api'])
  })

  test('selectVisibleCandidates appends only unselected items without duplicates', () => {
    const visible = [
      { key: 'work:acme/api', forge: 'work', path: 'acme/api', tracked: true },
      { key: 'work:acme/web', forge: 'work', path: 'acme/web', tracked: false },
    ]
    expect(selectVisibleCandidates(['acme/api'], visible, true)).toEqual([
      'acme/api',
      'work:acme/web',
    ])
    expect(selectVisibleCandidates(['work:acme/api'], visible, false)).toEqual([
      'work:acme/api',
      'work:acme/web',
    ])
  })

  test('wildcardDraftOf proposes valid prefixed patterns only', () => {
    const selected = new Set(['work:existing/*'])
    expect(wildcardDraftOf('acme/*', 'work', selected)).toBe('work:acme/*')
    expect(wildcardDraftOf('other:acme/**', 'work', selected)).toBe('other:acme/**')
    expect(wildcardDraftOf('acme/web', 'work', selected)).toBeUndefined()
    expect(wildcardDraftOf('acme/bad pattern*', 'work', selected)).toBeUndefined()
    expect(wildcardDraftOf('existing/*', 'work', selected)).toBeUndefined()
  })

  test('displaySelectedRepo strips prefix only when singleForgeId matches', () => {
    expect(displaySelectedRepo('work:acme/api', 'work')).toBe('acme/api')
    expect(displaySelectedRepo('other:acme/api', 'work')).toBe('other:acme/api')
    expect(displaySelectedRepo('work:acme/api', undefined)).toBe('work:acme/api')
  })
})
