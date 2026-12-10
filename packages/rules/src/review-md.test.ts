import { expect, test } from 'bun:test'

import { ignoredInReviewMd, pathInstructionsInReviewMd } from './review-md.ts'

test('ignoredInReviewMd reads globs under an Ignore heading', () => {
  const text = [
    '# Rules',
    '- be kind',
    '## Ignore',
    '- `src/generated/**`',
    '* legacy/*.js',
    '## Focus',
    '- security',
  ].join('\n')
  expect(ignoredInReviewMd(text)).toEqual(['src/generated/**', 'legacy/*.js'])
})

test('pathInstructionsInReviewMd reads glob rules under a Paths heading', () => {
  const text = [
    '## Ignore',
    '- `src/generated/**`',
    '## Paths',
    '- `migrations/**`: every migration must be reversible.',
    '- src/api/**: keep the public contract;',
    '  bump the version on breaking changes.',
    '- `docs/**`:',
    '## Focus',
    '- `x`: not a path rule',
  ].join('\n')
  expect(pathInstructionsInReviewMd(text)).toEqual([
    { glob: 'migrations/**', text: 'every migration must be reversible.' },
    { glob: 'src/api/**', text: 'keep the public contract; bump the version on breaking changes.' },
  ])
})

test('a nested REVIEW.md prefixes its globs with the folder', () => {
  const text = '## Ignore\n- `fixtures/**`\n## Paths\n- `/handlers/*.ts`: return typed errors.'
  expect(ignoredInReviewMd(text, 'src/api')).toEqual(['src/api/fixtures/**'])
  expect(pathInstructionsInReviewMd(text, 'src/api')).toEqual([
    { glob: 'src/api/handlers/*.ts', text: 'return typed errors.' },
  ])
})

test('headings inside code fences do not open a section', () => {
  const text = '## Rules\n```md\n## Ignore\n- `x/**`\n```\n- keep it'
  expect(ignoredInReviewMd(text)).toEqual([])
})
