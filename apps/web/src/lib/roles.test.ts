import { describe, expect, test } from 'bun:test'

import type { Grant } from '@holtkeeper/api'

import {
  agentPresetOf,
  callerRoleOf,
  forgeLevelLabel,
  grantsForRole,
  repoRoleLabel,
  roleOf,
  rolePresets,
} from './roles.ts'

const developer = [...rolePresets.developer.actions]

describe('roleOf', () => {
  test('reads presets with the scope they apply to', () => {
    expect(roleOf([])).toEqual({ role: 'none' })
    expect(roleOf([{ scope: { all: true }, actions: ['*'] }])).toEqual({
      role: 'admin',
      scope: { all: true },
    })
    expect(roleOf(grantsForRole('viewer', { repos: ['w:widgets/**'] }))).toEqual({
      role: 'viewer',
      scope: { repos: ['w:widgets/**'] },
    })
  })

  test('ignores action order and merges the scopes of several preset grants', () => {
    const grants: Grant[] = [
      { scope: { repos: ['w:widgets/**'] }, actions: developer.toReversed() },
      { scope: { repos: ['acme/widget-kit'] }, actions: developer },
    ]
    expect(roleOf(grants)).toEqual({
      role: 'developer',
      scope: { repos: ['w:widgets/**', 'acme/widget-kit'] },
    })
  })

  test('grants matching no preset stay custom', () => {
    expect(roleOf([{ scope: { repos: ['w:widgets/**'] }, actions: ['repos:read'] }])).toEqual({
      role: 'custom',
    })
    expect(
      roleOf([{ scope: { repos: ['w:widgets/**'] }, actions: [...developer, 'credentials:read'] }]),
    ).toEqual({ role: 'custom' })
    expect(roleOf([{ scope: { repos: ['w:widgets/**'] }, actions: ['*'] }])).toEqual({
      role: 'custom',
    })
    expect(
      roleOf([
        { scope: { all: true }, actions: ['*'] },
        { scope: { repos: ['w:widgets/**'] }, actions: ['repos:read'] },
      ]),
    ).toEqual({ role: 'admin', scope: { all: true } })
    expect(
      roleOf([
        { scope: { repos: ['w:widgets/**'] }, actions: developer },
        { scope: { repos: ['w:gadgets/**'] }, actions: [...rolePresets.viewer.actions] },
      ]),
    ).toEqual({ role: 'custom' })
  })
})

describe('grantsForRole', () => {
  test('admin always covers everything; other presets keep the scope', () => {
    expect(grantsForRole('admin', { repos: ['w:widgets/**'] })).toEqual([
      { scope: { all: true }, actions: ['*'] },
    ])
    expect(grantsForRole('maintainer', { repos: ['w:widgets/**', 'w:widgets/**'] })).toEqual([
      { scope: { repos: ['w:widgets/**'] }, actions: [...rolePresets.maintainer.actions] },
    ])
  })

  test('presets nest: each allows everything the narrower one does', () => {
    const { viewer, developer: dev, maintainer } = rolePresets
    expect(viewer.actions.every((action) => dev.actions.includes(action))).toBe(true)
    expect(dev.actions.every((action) => maintainer.actions.includes(action))).toBe(true)
  })
})

describe('People roles', () => {
  test('GitLab levels and repository roles read as words', () => {
    expect(forgeLevelLabel(30)).toBe('Developer')
    expect(forgeLevelLabel(50)).toBe('Owner')
    expect(forgeLevelLabel(7)).toBe('Level 7')
    expect(repoRoleLabel('manage')).toBe('Manage')
    expect(repoRoleLabel('read')).toBe('Read')
  })

  test('agent presets come from their grants', () => {
    expect(agentPresetOf(grantsForRole('admin', { all: true }))).toBe('admin')
    expect(agentPresetOf(grantsForRole('viewer', { all: true }))).toBe('viewer')
  })
  test('the caller role follows config, grants and the sign-in account', () => {
    const admin = grantsForRole('admin', { all: true })
    const users = { provider: 'users' }
    const signIn = { provider: 'gitlab', username: 'wdev' }
    expect(
      callerRoleOf({ auth: users, principal: { grants: admin }, superAdmin: true, signIn }),
    ).toBe('super-admin')
    expect(callerRoleOf({ auth: users, principal: { grants: admin }, signIn })).toBe('admin')
    expect(callerRoleOf({ auth: users, principal: { grants: [] }, signIn })).toBe('member')
    expect(callerRoleOf({ auth: users, principal: { grants: admin } })).toBe('agent')
    expect(
      callerRoleOf({ auth: { provider: 'none' }, principal: { grants: admin } }),
    ).toBeUndefined()
  })
})
