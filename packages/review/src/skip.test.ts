import { describe, expect, test } from 'bun:test'

import {
  DEFAULT_RELEASE_BRANCHES,
  isReleaseIntoStable,
  isReleaseMergeRequest,
  releaseTargets,
  skipReason,
} from './skip.ts'

const mr = (sourceBranch: string, targetBranch: string) => ({ sourceBranch, targetBranch })
const defaults = { releaseBranches: DEFAULT_RELEASE_BRANCHES }

describe('isReleaseMergeRequest', () => {
  test('matches release candidates and back-merges, not feature branches', () => {
    expect(isReleaseMergeRequest(mr('develop', 'main'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('development', 'master'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('release/2.4', 'master'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('main', 'develop'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('main', 'development'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('feat/cart', 'main'), DEFAULT_RELEASE_BRANCHES)).toBe(false)
    expect(isReleaseMergeRequest(mr('feat/cart', 'develop'), DEFAULT_RELEASE_BRANCHES)).toBe(false)
    expect(isReleaseMergeRequest(mr('develop', 'main'), [])).toBe(false)
    expect(isReleaseMergeRequest(mr('develop', 'main'), ['develop', ':main'])).toBe(false)
  })
})

describe('releaseTargets', () => {
  test('uses main and master when defaultBranch is an integration branch', () => {
    expect(releaseTargets('main')).toEqual(['main'])
    expect(releaseTargets('master')).toEqual(['master'])
    expect(releaseTargets('development')).toEqual(['main', 'master'])
    expect(releaseTargets('develop')).toEqual(['main', 'master'])
    expect(releaseTargets('staging')).toEqual(['main', 'master'])
  })
})

describe('isReleaseIntoStable', () => {
  test('recognizes releases into stable targets regardless of integration default branch', () => {
    expect(isReleaseIntoStable(mr('develop', 'main'), 'main', DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseIntoStable(mr('main', 'develop'), 'main', DEFAULT_RELEASE_BRANCHES)).toBe(false)
    expect(
      isReleaseIntoStable(mr('development', 'main'), 'development', DEFAULT_RELEASE_BRANCHES),
    ).toBe(true)
    expect(
      isReleaseIntoStable(mr('development', 'master'), 'development', DEFAULT_RELEASE_BRANCHES),
    ).toBe(true)
    expect(
      isReleaseIntoStable(mr('main', 'development'), 'development', DEFAULT_RELEASE_BRANCHES),
    ).toBe(false)
    expect(
      isReleaseIntoStable(mr('release/1.2', 'main'), 'development', DEFAULT_RELEASE_BRANCHES),
    ).toBe(true)
    expect(isReleaseIntoStable(mr('feat/x', 'main'), 'development', DEFAULT_RELEASE_BRANCHES)).toBe(
      false,
    )
  })
})

describe('skipReason', () => {
  test('release merge requests are skipped, others are not', () => {
    expect(skipReason(mr('develop', 'main'), defaults)).toBe('release merge request develop → main')
    expect(skipReason(mr('feat/a', 'main'), defaults)).toBeUndefined()
  })
})
