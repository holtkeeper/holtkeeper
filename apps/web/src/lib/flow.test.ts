import { expect, test } from 'bun:test'

import { neighbours } from './flow.ts'

test('finds the neighbours of a node for J and K', () => {
  expect(neighbours(['a', 'b', 'c'], 'b')).toEqual({ index: 1, previous: 'a', next: 'c' })
  expect(neighbours(['a', 'b'], 'a')).toEqual({ index: 0, next: 'b' })
  expect(neighbours(['a'], 'x')).toEqual({ index: -1 })
  expect(neighbours(['a'], undefined)).toEqual({ index: -1 })
})
