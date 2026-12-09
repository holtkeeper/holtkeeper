import { describe, expect, test } from 'bun:test'

import { DEFAULT_RELEASE_BRANCHES, isReleaseMergeRequest, skipReason } from './skip.ts'

const mr = (sourceBranch: string, targetBranch: string) => ({ sourceBranch, targetBranch })
const defaults = { releaseBranches: DEFAULT_RELEASE_BRANCHES }

describe('isReleaseMergeRequest', () => {
  test('matches release candidates and back-merges, not feature branches', () => {
    expect(isReleaseMergeRequest(mr('develop', 'main'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('release/2.4', 'master'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('main', 'develop'), DEFAULT_RELEASE_BRANCHES)).toBe(true)
    expect(isReleaseMergeRequest(mr('feat/cart', 'main'), DEFAULT_RELEASE_BRANCHES)).toBe(false)
    expect(isReleaseMergeRequest(mr('feat/cart', 'develop'), DEFAULT_RELEASE_BRANCHES)).toBe(false)
    expect(isReleaseMergeRequest(mr('develop', 'main'), [])).toBe(false)
    expect(isReleaseMergeRequest(mr('develop', 'main'), ['develop', ':main'])).toBe(false)
  })
})

describe('skipReason', () => {
  test('release merge requests are skipped, others are not', () => {
    expect(skipReason(mr('develop', 'main'), defaults)).toBe('release merge request develop → main')
    expect(skipReason(mr('feat/a', 'main'), defaults)).toBeUndefined()
  })
})
