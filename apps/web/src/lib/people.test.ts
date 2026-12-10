import { describe, expect, test } from 'bun:test'

import type { UserView } from '@holtkeeper/api'

import {
  accessLabel,
  accountLine,
  actorPersonOf,
  avatarOf,
  defaultPeopleFilter,
  initialsOf,
  lastSeenLabel,
  matchesPeople,
  personOf,
  reachLevels,
  scopeLabel,
  userStatusOf,
} from './people.ts'

const now = new Date('2026-11-02T12:00:00.000Z')

const user = (patch: Partial<UserView> = {}): UserView => ({
  id: 'u1',
  name: 'Widget Dev',
  email: 'widget.dev@acme.test',
  grants: [],
  disabled: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  gitlab: { id: '5', username: 'wdev' },
  role: 'member',
  access: { manage: 2, read: 3 },
  avatarUrl: '/api/avatars/u1.svg',
  ...patch,
})

describe('people', () => {
  test('initials', () => {
    expect(initialsOf('Ann Lee Smith')).toBe('AL')
    expect(initialsOf('kriakiku')).toBe('K')
    expect(initialsOf('  ')).toBe('?')
  })

  test('actor ids resolve to people or fall back to the id', () => {
    const people = { u1: { name: 'Ann', avatarUrl: '/api/avatars/fox.svg' } }
    expect(personOf(people, 'u1')).toEqual({
      name: 'Ann',
      avatarUrl: '/api/avatars/fox.svg',
      known: true,
    })
    expect(personOf(people, 'work:games/a')).toEqual({
      name: 'work:games/a',
      avatarUrl: avatarOf('work:games/a'),
      known: false,
    })
    expect(avatarOf('a b')).toBe('/api/avatars/a%20b.svg')
  })
})

describe('people table', () => {
  test('status, access and last seen', () => {
    expect(userStatusOf(user())).toBe('active')
    expect(userStatusOf(user({ disabled: true }))).toBe('disabled')
    expect(userStatusOf(user({ access: { manage: 0, read: 0 } }))).toBe('no-access')
    expect(userStatusOf(user({ role: 'agent', access: { manage: 0, read: 0 } }))).toBe('active')
    expect(accessLabel(user())).toBe('2 manage · 3 read')
    expect(accessLabel(user({ access: { manage: 0, read: 4 } }))).toBe('4 read')
    expect(accessLabel(user({ access: { manage: 0, read: 0 } }))).toBe('None')
    expect(accessLabel(user({ role: 'admin' }))).toBe('Everything')
    expect(accessLabel(user({ role: 'agent', access: { manage: 0, read: 0 } }))).toBe(
      'Reads everything',
    )
    expect(lastSeenLabel(user(), now)).toBe('Never')
    expect(lastSeenLabel(user({ lastSeenAt: '2026-11-02T09:00:00.000Z' }), now)).toBe('3 hours ago')
  })

  test('scope labels', () => {
    expect(scopeLabel({ all: true })).toBe('All repositories')
    expect(scopeLabel({ repos: ['acme/widget-kit'] })).toBe('acme/widget-kit')
    expect(scopeLabel({ repos: ['acme/*', 'tools/*', 'web/**'] })).toBe('acme/*, tools/* +1')
    expect(scopeLabel({})).toBe('Nothing')
  })

  test('filters by query, role and status', () => {
    const agent = user({
      id: 'u2',
      name: 'Gadget Bot',
      role: 'agent',
      access: { manage: 0, read: 0 },
    })
    const { gitlab: _, ...noGitLab } = agent
    const off = user({ id: 'u3', disabled: true })
    const people = [user(), noGitLab, off]
    const shown = (patch: Partial<typeof defaultPeopleFilter>) =>
      people.filter((p) => matchesPeople(p, { ...defaultPeopleFilter, ...patch })).map((p) => p.id)
    expect(shown({})).toEqual(['u1', 'u2'])
    expect(shown({ statuses: [] })).toEqual(['u1', 'u2', 'u3'])
    expect(shown({ query: 'GADGET' })).toEqual(['u2'])
    expect(shown({ query: 'wdev' })).toEqual(['u1'])
    expect(shown({ roles: ['agent'] })).toEqual(['u2'])
  })
})

test('reach levels cover every catalogReach level, narrowest first', () => {
  expect(reachLevels.map((level) => level.level)).toEqual(['off', 'metadata', 'snippets'])
})

describe('legacy and deleted accounts', () => {
  test('legacy accounts read as such and match the legacy role filter', () => {
    const { gitlab: _, ...rest } = user()
    const legacy: UserView = { ...rest, role: 'legacy', access: { manage: 0, read: 0 } }
    expect(accountLine(legacy)).toBe('Legacy account')
    expect(accountLine({ ...legacy, role: 'agent' })).toBe('Agent account')
    expect(accountLine(user())).toBe('@wdev')
    expect(accessLabel(legacy)).toBe('Cannot sign in')
    expect(matchesPeople(legacy, { ...defaultPeopleFilter, roles: ['legacy'] })).toBe(true)
    expect(matchesPeople(user(), { ...defaultPeopleFilter, roles: ['legacy'] })).toBe(false)
  })

  test('actors that are no longer users are marked deleted', () => {
    const people = { u1: { name: 'Widget Dev', avatarUrl: '/a.svg' } }
    expect(actorPersonOf(people, { id: 'u1', name: 'Old', provider: 'users' }).name).toBe(
      'Widget Dev',
    )
    expect(actorPersonOf(people, { id: 'u2', name: 'Gone', provider: 'users' })).toMatchObject({
      name: 'Gone (deleted)',
      known: false,
    })
    expect(actorPersonOf(people, { id: 'cli', name: 'cli', provider: 'system' }).name).toBe('cli')
  })
})
