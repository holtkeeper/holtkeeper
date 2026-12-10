import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/api'

import {
  actionLabels,
  actions,
  can,
  canCatalog,
  canGlobal,
  roleLabel,
  summarizeGrants,
  visibleSettingsSections,
} from './access.ts'
import { grantsForRole, roleNames, roleOf, rolePresetIds } from './roles.ts'

const principal = (grants: Principal['grants']): Principal => ({
  id: 'u',
  name: 'U',
  provider: 'users',
  grants,
})

describe('can', () => {
  test('is false without a principal', () => {
    expect(can(null, 'repos:read')).toBe(false)
    expect(can(undefined, 'repos:read')).toBe(false)
  })

  test('accepts the wildcard and listed actions regardless of scope', () => {
    expect(can(principal([{ scope: { all: true }, actions: ['*'] }]), 'users:write')).toBe(true)
    const scoped = principal([{ scope: { repos: ['work:games/**'] }, actions: ['audits:read'] }])
    expect(can(scoped, 'audits:read')).toBe(true)
    expect(can(scoped, 'audits:run')).toBe(false)
  })

  test('checks every grant', () => {
    const p = principal([
      { scope: { repos: ['a/**'] }, actions: ['repos:read'] },
      { scope: { repos: ['b/**'] }, actions: ['settings:write'] },
    ])
    expect(can(p, 'settings:write')).toBe(true)
    expect(can(p, 'credentials:read')).toBe(false)
  })
})

describe('summarizeGrants', () => {
  test('describes grants briefly', () => {
    expect(summarizeGrants([])).toBe('no access')
    expect(summarizeGrants([{ scope: { all: true }, actions: ['*'] }])).toBe('all actions')
    expect(
      summarizeGrants([
        { scope: { all: true }, actions: ['repos:read'] },
        { scope: { repos: ['x/**'] }, actions: ['repos:read', 'audits:read'] },
      ]),
    ).toBe('2 grants, 2 actions')
  })

  test('lists all seventeen actions', () => {
    expect(actions).toHaveLength(17)
  })
})

describe('canGlobal', () => {
  test('needs a grant over everything that allows the action', () => {
    expect(canGlobal(null, 'settings:read')).toBe(false)
    const scoped = principal([{ scope: { repos: ['games/**'] }, actions: ['settings:read'] }])
    expect(canGlobal(scoped, 'settings:read')).toBe(false)
    expect(canGlobal(principal([{ scope: { all: true }, actions: ['*'] }]), 'settings:read')).toBe(
      true,
    )
    const all = principal([{ scope: { all: true }, actions: ['settings:read'] }])
    expect(canGlobal(all, 'settings:read')).toBe(true)
    expect(canGlobal(all, 'settings:write')).toBe(false)
  })
})

const holder = (action: Principal['grants'][number]['actions'][number]): Principal => ({
  id: 'p',
  name: 'P',
  provider: 'users',
  grants: [{ scope: { repos: ['games/**'] }, actions: [action] }],
})

describe('canCatalog', () => {
  test('catalog and analyses grants reach the catalog under every level', () => {
    expect(canCatalog(holder('catalog:read'), 'off')).toBe(true)
    expect(canCatalog(holder('analyses:read'), 'off')).toBe(true)
  })

  test('a plain read grant reaches it only while catalog reach is on', () => {
    expect(canCatalog(holder('repos:read'), 'metadata')).toBe(true)
    expect(canCatalog(holder('repos:read'), 'off')).toBe(false)
    expect(canCatalog(holder('audits:read'), 'snippets')).toBe(false)
    expect(canCatalog(null, 'snippets')).toBe(false)
  })
})

describe('visibleSettingsSections', () => {
  test('a repository reader sees only the Audit log', () => {
    const reader = principal([{ scope: { repos: ['shop/**'] }, actions: ['repos:read'] }])
    expect(visibleSettingsSections(reader)).toEqual(['audit'])
  })

  test('People needs users:read or settings:read, System a global settings:read; Analyzers and Policies any settings:read', () => {
    expect(
      visibleSettingsSections(
        principal([{ scope: { repos: ['w:x/**'] }, actions: ['users:read'] }]),
      ),
    ).toEqual(['people'])
    expect(
      visibleSettingsSections(
        principal([{ scope: { repos: ['a/**'] }, actions: ['settings:read'] }]),
      ),
    ).toEqual(['people', 'ai', 'integrations', 'analyzers', 'policies'])
    expect(
      visibleSettingsSections(principal([{ scope: { all: true }, actions: ['settings:read'] }])),
    ).toEqual(['people', 'ai', 'integrations', 'analyzers', 'policies', 'system'])
    expect(
      visibleSettingsSections(principal([{ scope: { all: true }, actions: ['credentials:read'] }])),
    ).toEqual(['ai', 'integrations'])
  })

  test('the whole audit log needs a global audit:read', () => {
    expect(
      visibleSettingsSections(principal([{ scope: { all: true }, actions: ['audit:read'] }])),
    ).toEqual(['audit'])
    expect(
      visibleSettingsSections(principal([{ scope: { repos: ['a/**'] }, actions: ['audit:read'] }])),
    ).toEqual([])
  })

  test('admins see every section, nobody without a principal', () => {
    expect(visibleSettingsSections(principal([{ scope: { all: true }, actions: ['*'] }]))).toEqual([
      'people',
      'ai',
      'integrations',
      'analyzers',
      'policies',
      'system',
      'audit',
    ])
    expect(visibleSettingsSections(null)).toEqual([])
    expect(visibleSettingsSections(principal([]))).toEqual([])
  })
})

describe('roleLabel', () => {
  test('names the People preset, Custom or No access', () => {
    expect(roleLabel([])).toBe('No access')
    expect(roleLabel([{ scope: { all: true }, actions: ['*'] }])).toBe('Admin')
    expect(roleLabel([{ scope: { repos: ['a/**'] }, actions: ['*'] }])).toBe('Custom')
    expect(roleLabel(grantsForRole('developer', { repos: ['a/**'] }))).toBe('Developer')
    expect(roleLabel(grantsForRole('maintainer', { repos: ['a/**'] }))).toBe('Maintainer')
    expect(roleLabel(grantsForRole('viewer', { all: true }))).toBe('Viewer')
    expect(
      roleLabel([
        { scope: { repos: ['a/**'] }, actions: ['repos:read', 'analyses:read'] },
        { scope: { all: true }, actions: ['audit:read'] },
      ]),
    ).toBe('Custom')
  })

  test('says the same as People for every preset', () => {
    for (const id of rolePresetIds)
      expect(roleLabel(grantsForRole(id, { repos: ['a/**'] }))).toBe(
        roleNames[roleOf(grantsForRole(id, { repos: ['a/**'] })).role],
      )
  })
})

describe('actionLabels', () => {
  test('labels every action and nothing else', () => {
    expect(Object.keys(actionLabels).toSorted()).toEqual(actions.toSorted())
    expect(actions).not.toContain('audits:allowlist' as never)
    for (const action of actions) expect(actionLabels[action].length).toBeGreaterThan(0)
  })
})
