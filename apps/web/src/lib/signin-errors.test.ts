import { expect, test } from 'bun:test'

import { signInProblem, signInUrl, takeSignInProblem } from './signin-errors.ts'

test('known problems have a message; unknown values are ignored', () => {
  expect(signInProblem('no-access')?.body).toContain('not a member of any repository')
  expect(signInProblem('link-used')?.title).toBe('Login link already used')
  expect(signInProblem('timeout')?.title).toBe('GitLab took too long')
  expect(signInProblem('interrupted')?.title).toBe('Sign-in interrupted')
  expect(signInProblem('toString')).toBeUndefined()
  expect(signInProblem(null)).toBeUndefined()
})

test('takes the problem out of the URL and keeps the rest', () => {
  const taken = takeSignInProblem('https://keeper.test/repos?signin=expired&tab=a#top')
  expect(taken.problem?.title).toBe('Sign-in took too long')
  expect(taken.cleanUrl).toBe('/repos?tab=a#top')
  expect(takeSignInProblem('https://keeper.test/').problem).toBeUndefined()
})

test('sign-in URLs carry same-origin return paths only', () => {
  expect(signInUrl('/api/auth/gitlab/login', '/repos?x=1')).toBe(
    '/api/auth/gitlab/login?returnTo=%2Frepos%3Fx%3D1',
  )
  expect(signInUrl('/api/auth/gitlab/login', '/')).toBe('/api/auth/gitlab/login')
  expect(signInUrl('/api/auth/gitlab/login', '//evil.test')).toBe('/api/auth/gitlab/login')
  expect(signInUrl('/api/auth/gitlab/login', '/account/access', { sync: true })).toBe(
    '/api/auth/gitlab/login?returnTo=%2Faccount%2Faccess&sync=1',
  )
  expect(signInUrl('/api/auth/gitlab/login', '/', { sync: true })).toBe(
    '/api/auth/gitlab/login?sync=1',
  )
})
