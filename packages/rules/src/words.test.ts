import { describe, expect, test } from 'bun:test'

import { wordCoverage, wordOverlap } from './words.ts'

describe('wordOverlap', () => {
  test('counts shared words over the longer text', () => {
    expect(wordOverlap('a b c d', 'a b c d e')).toBe(0.8)
    expect(wordOverlap('', '')).toBe(0)
  })
})

describe('wordCoverage', () => {
  test('counts the words of the part found in the whole', () => {
    expect(wordCoverage('widget errors', 'every widget logs its errors and retries')).toBe(1)
    expect(wordCoverage('', 'anything')).toBe(0)
  })
})
