import { describe, expect, test } from 'bun:test'

import {
  countRules,
  headingPathOf,
  lineOfSection,
  rulesBlockOf,
  rulesSummaryOf,
  sectionsOf,
} from './sections.ts'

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

describe('rulesSummaryOf', () => {
  test('counts bullets outside Paths and Ignore and lists the topics under the title', () => {
    const doc = [
      '# Widget rules',
      '## Naming',
      '- Widgets end in `Widget`.',
      '- Hooks start with `use`.',
      '## Error handling',
      '- Never swallow errors.',
      '## Paths',
      '- `src/**`: strict',
      '```',
      '- not a rule',
      '```',
    ].join('\n')
    expect(rulesSummaryOf(doc)).toEqual({ rules: 3, topics: ['naming', 'error handling'] })
  })

  test('falls back to headings without bullets', () => {
    expect(rulesSummaryOf('## One\ntext\n## Two\ntext')).toEqual({
      rules: 2,
      topics: ['one', 'two'],
    })
  })
})

describe('headingPathOf', () => {
  test('walks up to the topic below the title', () => {
    const doc = '# Rules\n## Images\n### First paint loads one row\n- x\n## Other'
    expect(headingPathOf(doc, 'First paint loads one row')).toEqual([
      'Images',
      'First paint loads one row',
    ])
    expect(headingPathOf(doc, 'Missing')).toBeUndefined()
  })
})

describe('rulesBlockOf', () => {
  test('finds the body of one source block', () => {
    const prompt =
      '<rules source="REVIEW.md">\n- a\n</rules>\n<rules source="AGENTS.md" applies-to="x">\nb\n</rules>'
    expect(rulesBlockOf(prompt, 'AGENTS.md')).toBe('b')
    expect(rulesBlockOf(prompt, 'missing')).toBeUndefined()
  })
})

test('countRules counts list items outside fences', () => {
  expect(countRules('- a\n  - b\n1. c\n* d\n+ e\n```\n- f\n```\n-not\n')).toBe(5)
})
