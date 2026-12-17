import { expect, test } from 'bun:test'

import {
  blockedText,
  connectHref,
  inviteRequest,
  missingSources,
  notReadyText,
  parseAddReposSearch,
  reviewInputOf,
  webhookable,
} from './onboarding.ts'

const invite = {
  needs: 'developer' as const,
  youCanInvite: true,
  membersUrl: 'https://forge.test/shapes/circle/-/project_members',
}
const repository = {
  ...invite,
  path: 'shapes/circle',
  webUrl: 'https://forge.test/shapes/circle',
  added: false,
  bot: 'ok' as const,
}

test('the search keeps known values only', () => {
  expect(
    parseAddReposSearch({ repos: ['a/b', 'a/b', 3, ''], review: 'offer', connect: 'denied' }),
  ).toEqual({ repos: ['a/b'], review: 'offer', connect: 'denied' })
  expect(parseAddReposSearch({ repos: 'a/b', review: 'automatic', connect: 'x' })).toEqual({})
})

test('connecting comes back to the same page', () => {
  expect(connectHref('/api/auth/gitlab/connect', '/repos/add?repos=x', 'write')).toBe(
    '/api/auth/gitlab/connect?returnTo=%2Frepos%2Fadd%3Frepos%3Dx&access=write',
  )
})

test('review choices become the setting', () => {
  expect(reviewInputOf('automatic')).toEqual({ mode: 'automatic' })
  expect(reviewInputOf('offer')).toEqual({ mode: 'requested', offer: true })
  expect(reviewInputOf('asked')).toEqual({ mode: 'requested', offer: false })
})

test('says what is left to do', () => {
  expect(notReadyText([], undefined)).toBe('Choose at least one repository.')
  expect(notReadyText(['a/b'], undefined)).toBe('Checking access…')
  expect(notReadyText(['a/b'], [{ ...repository, blocked: 'role' }])).toContain('Remove')
  expect(notReadyText(['a/b'], [{ ...repository, bot: 'missing' }])).toContain('one more')
  expect(notReadyText(['a/b'], [repository])).toBeUndefined()
  expect(blockedText({ blocked: 'role', yourRole: 'guest' }, 'developer')).toBe(
    'You need the developer role or higher there; you are guest.',
  )
})

test('asks others with the project links and puts fixable sources first', () => {
  expect(inviteRequest('hk-bot', [invite])).toContain(`- ${invite.membersUrl} (role: developer)`)
  const source = { ...repository, packages: ['@acme/widget'] }
  expect(
    missingSources([
      source,
      { ...source, path: 'b', bot: 'missing', youCanInvite: false },
      { ...source, path: 'c', bot: 'missing' },
    ]).map((each) => each.path),
  ).toEqual(['c', 'b'])
})

test('webhooks are offered for new repositories the viewer maintains', () => {
  expect(
    webhookable([
      repository,
      { ...repository, path: 'b', added: true },
      { ...repository, path: 'c', youCanInvite: false },
      { ...repository, path: 'd', blocked: 'archived' },
    ]).map((each) => each.path),
  ).toEqual(['shapes/circle'])
  expect(parseAddReposSearch({ webhook: false })).toEqual({ webhook: false })
  expect(parseAddReposSearch({ webhook: true })).toEqual({})
})
