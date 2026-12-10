import { describe, expect, test } from 'bun:test'

import { can, grantsWithin, scopeCoversRepo, scopeSpecificity, scopeWithin } from './check.ts'
import { type Grant, type Principal, rootPrincipal } from './model.ts'

const repo = (path: string, forge = 'work') => ({ forge, path })
const principal = (grants: Grant[]): Principal => ({ id: 'u', name: 'u', provider: 'test', grants })

describe('scopeCoversRepo', () => {
  test('matches globs and forge prefixes', () => {
    expect(scopeCoversRepo({ repos: ['games/**'] }, repo('games/app/a'))).toBe(true)
    expect(scopeCoversRepo({ repos: ['work:games/*'] }, repo('games/a'))).toBe(true)
    expect(scopeCoversRepo({ repos: ['other:games/*'] }, repo('games/a'))).toBe(false)
    expect(scopeCoversRepo({ repos: ['acme/*/web'] }, repo('acme/round/web'))).toBe(true)
    expect(scopeCoversRepo({ repos: ['acme/*/web'] }, repo('acme/round/api'))).toBe(false)
    expect(scopeCoversRepo({}, repo('games/a'))).toBe(false)
  })

  test('combines entries with OR', () => {
    const scope = { repos: ['work:cli', 'acme/round/**'] }
    expect(scopeCoversRepo(scope, repo('cli'))).toBe(true)
    expect(scopeCoversRepo(scope, repo('acme/round/web'))).toBe(true)
    expect(scopeCoversRepo(scope, repo('acme/square/web'))).toBe(false)
  })
})

describe('scopeSpecificity', () => {
  test('ranks everything < glob < deeper glob < exact path', () => {
    const ranks = [
      { all: true },
      { repos: ['*/web'] },
      { repos: ['acme/**'] },
      { repos: ['acme/round/**'] },
      { repos: ['work:acme/round/web'] },
    ].map(scopeSpecificity)
    expect(ranks).toEqual(ranks.toSorted((a, b) => a - b))
    expect(new Set(ranks).size).toBe(ranks.length)
  })

  test('ranks a scope by its broadest entry', () => {
    expect(scopeSpecificity({ repos: ['acme/**', 'work:acme/a'] })).toBe(2.1)
    expect(scopeSpecificity({})).toBe(0)
  })
})

describe('scopeWithin', () => {
  test('accepts narrower path patterns', () => {
    expect(scopeWithin({ repos: ['games/app/**'] }, { repos: ['games/**'] })).toBe(true)
    expect(scopeWithin({ repos: ['games/app-x'] }, { repos: ['games/*'] })).toBe(true)
    expect(scopeWithin({ repos: ['acme/*/web'] }, { repos: ['acme/**'] })).toBe(true)
    expect(scopeWithin({ repos: ['acme/round/web'] }, { repos: ['acme/*/web'] })).toBe(true)
    expect(scopeWithin({ repos: ['work:acme/round/web'] }, { repos: ['acme/**'] })).toBe(true)
    expect(scopeWithin({ all: true }, { all: true })).toBe(true)
  })

  test('rejects wider or unprovable scopes', () => {
    expect(scopeWithin({ repos: ['games/**'] }, { repos: ['games/app/**'] })).toBe(false)
    expect(scopeWithin({ repos: ['acme/**'] }, { repos: ['acme/*/web'] })).toBe(false)
    expect(scopeWithin({ repos: ['acme/*/web'] }, { repos: ['acme/round/*'] })).toBe(false)
    expect(scopeWithin({ all: true }, { repos: ['acme/**'] })).toBe(false)
    expect(scopeWithin({ repos: ['acme/a'] }, {})).toBe(false)
    expect(scopeWithin({ repos: ['games/*-x'] }, { repos: ['games/*'] })).toBe(true)
    expect(scopeWithin({ repos: ['games/*'] }, { repos: ['games/*-x'] })).toBe(false)
    expect(scopeWithin({ repos: ['games/a'] }, { repos: ['other:games/**'] })).toBe(false)
    expect(scopeWithin({ repos: ['games/a/**'] }, { repos: ['games/*'] })).toBe(false)
  })
})

describe('can', () => {
  const gamesAdmin = principal([
    { scope: { repos: ['games/**'] }, actions: ['*'] },
    { scope: { repos: ['t/**'] }, actions: ['audits:read'] },
  ])

  test('checks repository targets', () => {
    expect(can(gamesAdmin, 'releases:run', { kind: 'repo', repo: repo('games/a') })).toBe(true)
    expect(can(gamesAdmin, 'audits:read', { kind: 'repo', repo: repo('t/a') })).toBe(true)
    expect(can(gamesAdmin, 'audits:run', { kind: 'repo', repo: repo('t/a') })).toBe(false)
  })

  test('checks scoped objects and global targets', () => {
    expect(
      can(gamesAdmin, 'credentials:write', { kind: 'scope', scope: { repos: ['games/app/**'] } }),
    ).toBe(true)
    expect(can(gamesAdmin, 'credentials:write', { kind: 'scope', scope: { all: true } })).toBe(
      false,
    )
    expect(can(gamesAdmin, 'users:write', { kind: 'global' })).toBe(false)
    expect(can(rootPrincipal('none'), 'users:write', { kind: 'global' })).toBe(true)
  })
})

describe('catalog:read', () => {
  const games = repo('games/a')
  const tools = repo('tools/a')

  test('analyses:read implies catalog:read on the same scope only', () => {
    const reader = principal([{ scope: { repos: ['games/**'] }, actions: ['analyses:read'] }])
    expect(can(reader, 'catalog:read', { kind: 'repo', repo: games })).toBe(true)
    expect(can(reader, 'catalog:read', { kind: 'repo', repo: tools })).toBe(false)
  })

  test('catalog:read implies nothing else', () => {
    const catalog = principal([{ scope: { all: true }, actions: ['catalog:read'] }])
    expect(can(catalog, 'catalog:read', { kind: 'repo', repo: tools })).toBe(true)
    for (const action of ['analyses:read', 'audits:read', 'releases:read', 'repos:read'] as const)
      expect(can(catalog, action, { kind: 'repo', repo: tools })).toBe(false)
  })

  test('the grant matrix', () => {
    const cases: [Grant['actions'], boolean][] = [
      [['*'], true],
      [['analyses:read'], true],
      [['catalog:read'], true],
      [['repos:read'], false],
      [['audits:read', 'releases:read', 'knowledge:read'], false],
    ]
    for (const [actions, expected] of cases)
      expect(
        can(principal([{ scope: { all: true }, actions }]), 'catalog:read', {
          kind: 'repo',
          repo: games,
        }),
      ).toBe(expected)
  })

  test('delegating catalog:read is covered by analyses:read', () => {
    const parent: Grant[] = [{ scope: { repos: ['games/**'] }, actions: ['analyses:read'] }]
    expect(
      grantsWithin([{ scope: { repos: ['games/**'] }, actions: ['catalog:read'] }], parent),
    ).toBe(true)
    expect(grantsWithin([{ scope: { all: true }, actions: ['catalog:read'] }], parent)).toBe(false)
  })
})

test('grantsWithin allows a subset of the parent and rejects wider scopes', () => {
  const parent: Grant[] = [{ scope: { repos: ['games/**'] }, actions: ['*'] }]
  expect(grantsWithin([{ scope: { repos: ['games/app/**'] }, actions: ['*'] }], parent)).toBe(true)
  expect(grantsWithin([{ scope: { all: true }, actions: ['audits:read'] }], parent)).toBe(false)
})
