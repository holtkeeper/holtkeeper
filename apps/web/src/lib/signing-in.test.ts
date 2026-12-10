import { describe, expect, test } from 'bun:test'

import type { SignInProgress } from '@holtkeeper/api'

import {
  parseSigningInSearch,
  safeNext,
  signInGone,
  signInOutcome,
  signInSteps,
} from './signing-in.ts'

const running = (patch: Partial<SignInProgress> = {}): SignInProgress => ({
  state: 'running',
  provider: 'GitLab',
  username: 'jdoe',
  step: 'reading',
  read: 0,
  ...patch,
})

const summary = (progress: SignInProgress) =>
  signInSteps(progress).map(
    (step) => `${step.state}:${step.label}${step.detail ? ` (${step.detail})` : ''}`,
  )

describe('signInSteps', () => {
  test('reading shows a running count, with the total when known', () => {
    expect(summary(running())).toEqual([
      'done:Signed in to GitLab as @jdoe',
      'active:Reading your GitLab projects',
      'pending:Matching repositories tracked here',
      'pending:Setting up access',
    ])
    expect(signInSteps(running({ read: 240, total: 512 }))[1]?.detail).toBe('240 of 512 projects')
    expect(signInSteps(running({ read: 1 }))[1]?.detail).toBe('1 project so far')
  })

  test('matching tells how many are tracked; done marks every step done', () => {
    expect(summary(running({ step: 'access', read: 30, tracked: 4 })).slice(1)).toEqual([
      'done:Reading your GitLab projects (30 projects so far)',
      'done:Matching repositories tracked here (4 of them are tracked here)',
      'active:Setting up access',
    ])
    expect(signInSteps(running({ step: 'access', tracked: 1 }))[2]?.detail).toBe(
      '1 of them is tracked here',
    )
    expect(
      signInSteps(running({ state: 'done', step: 'access', tracked: 2 })).map((s) => s.state),
    ).toEqual(['done', 'done', 'done', 'done'])
  })

  test('a failure marks the step it happened in', () => {
    expect(
      signInSteps(running({ state: 'failed', failure: 'timeout', read: 900 })).map((s) => s.state),
    ).toEqual(['done', 'failed', 'pending', 'pending'])
    expect(
      signInSteps(
        running({ state: 'failed', step: 'access', failure: 'no-access', tracked: 0 }),
      ).map((s) => s.state),
    ).toEqual(['done', 'done', 'done', 'failed'])
  })
})

describe('signInOutcome', () => {
  test('waits while running or loading, goes to next when done', () => {
    expect(signInOutcome(undefined)).toEqual({ kind: 'wait' })
    expect(signInOutcome(running())).toEqual({ kind: 'wait' })
    expect(signInOutcome(running({ state: 'done', next: '/repos?tab=a' }))).toEqual({
      kind: 'go',
      to: '/repos?tab=a',
    })
    expect(signInOutcome(running({ state: 'done', next: '//evil.test' }))).toEqual({
      kind: 'go',
      to: '/',
    })
  })

  test('failures carry the matching message; a failed request reads as expired', () => {
    expect(signInOutcome(running({ state: 'failed', failure: 'no-access' }))).toMatchObject({
      kind: 'problem',
      title: 'No repositories yet',
    })
    expect(signInOutcome(running({ state: 'failed', failure: 'interrupted' }))).toMatchObject({
      title: 'Sign-in interrupted',
    })
    expect(signInOutcome(running({ state: 'failed' }))).toMatchObject({
      title: 'Sign-in failed',
    })
    expect(signInOutcome(undefined, 401)).toMatchObject({ title: 'Sign-in took too long' })
    expect(signInOutcome(running(), 404)).toMatchObject({ title: 'Sign-in took too long' })
  })

  test('a server or network failure keeps waiting on the last known progress', () => {
    expect(signInOutcome(running({ read: 40 }), 502)).toEqual({ kind: 'wait' })
    expect(signInOutcome(undefined, 503)).toEqual({ kind: 'wait' })
    expect(signInOutcome(running())).toEqual({ kind: 'wait' })
    expect(signInGone(undefined)).toBe(false)
    expect(signInGone(500)).toBe(false)
    expect(signInGone(401)).toBe(true)
    expect(signInGone(404)).toBe(true)
  })
})

test('next is a same-origin path or /', () => {
  expect(parseSigningInSearch({ next: '/account/access' })).toEqual({ next: '/account/access' })
  expect(parseSigningInSearch({})).toEqual({ next: '/' })
  expect(safeNext('https://evil.test/')).toBe('/')
  expect(safeNext('//evil.test')).toBe('/')
  expect(safeNext('/\\evil.test')).toBe('/')
  expect(safeNext(42)).toBe('/')
})
