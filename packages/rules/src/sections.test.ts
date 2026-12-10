import { expect, test } from 'bun:test'

import { countRules, lineOfSection, sectionsOf } from './sections.ts'

const text = [
  '# Widget rules',
  '',
  '## Error handling',
  '- Wrap errors with context.',
  '```',
  '## Not a heading',
  '```',
  '## Paths',
  '- `src/api/**`: validate input.',
  '- `migrations/**`: keep them reversible.',
  '### Sizes ##',
].join('\n')

test('sectionsOf lists headings outside code fences', () => {
  expect(sectionsOf(text)).toEqual([
    { heading: 'Widget rules', line: 1, level: 1 },
    { heading: 'Error handling', line: 3, level: 2 },
    { heading: 'Paths', line: 8, level: 2 },
    { heading: 'Sizes', line: 11, level: 3 },
  ])
})

test('lineOfSection matches headings without case or spacing', () => {
  expect(lineOfSection(text, 'error  HANDLING')).toBe(3)
  expect(lineOfSection(text, 'sizes')).toBe(11)
  expect(lineOfSection(text, 'error')).toBe(3)
  expect(lineOfSection(text, 'Unknown')).toBeUndefined()
})

test('Paths › glob finds the bullet line', () => {
  expect(lineOfSection(text, 'Paths › migrations/**')).toBe(10)
  expect(lineOfSection(text, 'Paths > `src/api/**`')).toBe(9)
  expect(lineOfSection(text, 'Paths › other/**')).toBe(8)
})

test('countRules counts list items outside fences', () => {
  expect(countRules('- a\n  - b\n1. c\n* d\n+ e\n```\n- f\n```\n-not\n')).toBe(5)
})
