import { describe, expect, test } from 'bun:test'

import { defaultsBlock, isReviewDefault, reviewDefaultGroups, reviewDefaults } from './defaults.ts'

describe('reviewDefaults', () => {
  test('ids are unique and every group has items', () => {
    const ids = reviewDefaults.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const group of reviewDefaultGroups)
      expect(reviewDefaults.some((item) => item.group === group.id)).toBe(true)
    expect(isReviewDefault('tickets')).toBe(true)
    expect(isReviewDefault('nope')).toBe(false)
  })

  test('the block with nothing off carries the moved guidance', () => {
    const block = defaultsBlock(new Set(), { go: false, npm: true })
    expect(block).toStartWith("Holtkeeper's default review practice for this repository")
    for (const text of [
      'Correctness:\n- Check error paths, retries and idempotency.',
      '- Check edge cases (empty, missing, boundary values).',
      '- Check concurrency and ordering.',
      'code.symbol with `references: true`',
      'Investigate every suspicious pattern',
      'Tests:\n- Before saying tests are missing',
      '- Missing tests for new logic are `minor` findings.',
      'Dependencies and public API:\n- A dependency version change',
      'call package_usage for the package',
      'find_packages for an organization package',
      'Language guides and tickets:\n- Lockfiles',
    ])
      expect(block).toContain(text)
    expect(block).not.toContain('Go: packages under `internal/`')
    expect(defaultsBlock(new Set(), { go: true, npm: false })).toContain(
      'Go: packages under `internal/`',
    )
  })

  test('off items and empty groups are left out', () => {
    const block = defaultsBlock(new Set(['tests-look', 'tests-new-logic', 'lockfiles']), {
      go: false,
      npm: true,
    })
    expect(block).not.toContain('Tests:')
    expect(block).not.toContain('Lockfiles')
    expect(block).toContain('Correctness:')
  })

  test('everything off says so', () => {
    expect(
      defaultsBlock(new Set(reviewDefaults.map((item) => item.id)), { go: true, npm: true }),
    ).toBe(
      "Holtkeeper's default review practice is turned off for this repository; follow the core rules and the repository's own rules.",
    )
  })
})
