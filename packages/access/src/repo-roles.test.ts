import { describe, expect, test } from 'bun:test'

import { can } from './check.ts'
import {
  MANAGE_ACTIONS,
  READ_ACTIONS,
  accessGrants,
  isManageRole,
  manageLevels,
  repoRoleOf,
} from './repo-roles.ts'

const repo = (path: string) => ({ kind: 'repo' as const, repo: { forge: 'work', path, teams: [] } })

describe('accessGrants', () => {
  test('splits levels into read and manage by the manage level', () => {
    const grants = accessGrants(
      [
        { forge: 'work', path: 'shapes/circle', level: 30 },
        { forge: 'work', path: 'shapes/square', level: 20 },
        { forge: 'work', path: 'shapes/line', level: 10 },
      ],
      manageLevels.developer,
    )
    expect(grants).toEqual([
      { scope: { repos: ['work:shapes/circle'] }, actions: [...MANAGE_ACTIONS] },
      { scope: { repos: ['work:shapes/line', 'work:shapes/square'] }, actions: [...READ_ACTIONS] },
    ])
  })

  test('a higher manage role turns developers into readers', () => {
    const grants = accessGrants(
      [{ forge: 'work', path: 'a/b', level: 30 }],
      manageLevels.maintainer,
    )
    expect(grants).toEqual([{ scope: { repos: ['work:a/b'] }, actions: [...READ_ACTIONS] }])
  })

  test('ignores minimal access and never grants a global scope', () => {
    expect(accessGrants([{ forge: 'work', path: 'a/b', level: 5 }], 30)).toEqual([])
    expect(accessGrants([], 30)).toEqual([])
    const grants = accessGrants([{ forge: 'work', path: 'a/b', level: 50 }], 30)
    expect(grants.every((grant) => !grant.scope.all)).toBe(true)
  })

  test('patterns are exact: a sibling repository is not covered', () => {
    const principal = {
      id: 'u',
      name: 'u',
      provider: 'users',
      grants: accessGrants([{ forge: 'work', path: 'a/b', level: 30 }], 30),
    }
    expect(can(principal, 'settings:write', repo('a/b'))).toBe(true)
    expect(can(principal, 'repos:read', repo('a/bc'))).toBe(false)
    expect(can(principal, 'repos:read', repo('a/b/c'))).toBe(false)
    expect(can(principal, 'repos:read', { kind: 'global' })).toBe(false)
  })
})

test('repoRoleOf', () => {
  expect(repoRoleOf(5, 30)).toBe('none')
  expect(repoRoleOf(15, 30)).toBe('read')
  expect(repoRoleOf(30, 30)).toBe('manage')
})

test('isManageRole accepts the four roles only, not inherited object keys', () => {
  expect(['reporter', 'developer', 'maintainer', 'owner'].every(isManageRole)).toBe(true)
  expect(isManageRole('guest')).toBe(false)
  expect(isManageRole('toString')).toBe(false)
  expect(isManageRole('constructor')).toBe(false)
})
