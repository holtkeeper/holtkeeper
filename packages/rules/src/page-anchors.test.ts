import { expect, test } from 'bun:test'

import { anchorSuggestion } from './page-anchors.ts'
import { parseRulesPage } from './page.ts'

const self = 'gitlab:shapes/widget-shop'
const page = [
  '@@defaults',
  '',
  '## Errors',
  '- Wrap errors.',
  '- Log once.',
  '',
  '## Widgets',
  'Widgets render fast.',
  '- Keep widget trees shallow.',
  '',
  '@gitlab:shapes/widget-core//REVIEW.md',
  '',
].join('\n')
const nodes = parseRulesPage(page)

test('next to the cited rule', () => {
  expect(
    anchorSuggestion(
      page,
      nodes,
      { key: 'x', evidence: [{ rule: { source: 'rules page', section: 'Errors' } }] },
      self,
    ),
  ).toEqual({ afterLine: 5, heading: 'Errors', how: 'rule' })
  expect(
    anchorSuggestion(
      page,
      nodes,
      { key: 'x', evidence: [{ rule: { source: 'shapes/widget-core › REVIEW.md' } }] },
      self,
    ),
  ).toEqual({ afterLine: 11, how: 'rule' })
})

test('the closest heading, then the end', () => {
  expect(anchorSuggestion(page, nodes, { key: 'widget trees render', evidence: [] }, self)).toEqual(
    {
      afterLine: 9,
      heading: 'Widgets',
      how: 'heading',
    },
  )
  expect(anchorSuggestion(page, nodes, { key: 'database migrations', evidence: [] }, self)).toEqual(
    {
      afterLine: 11,
      how: 'end',
    },
  )
})
