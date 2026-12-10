import { expect, test } from 'bun:test'

import { DEFAULT_MESSAGE_SETTINGS, isTranslatable, termsOf } from '@holtkeeper/messages'

import { reviewMessageCatalog } from './messages.ts'

test('sentences that name a button keep its English label as a term', () => {
  const definitions = Object.entries(reviewMessageCatalog.messages)
  const labels = definitions
    .filter(([key, definition]) => key.startsWith('button.') && !isTranslatable(definition))
    .map(([, definition]) => definition.text)
  const terms = termsOf(reviewMessageCatalog, DEFAULT_MESSAGE_SETTINGS).map((term) =>
    term.toLowerCase(),
  )
  const named = labels.filter((label) =>
    definitions.some(
      ([, definition]) => isTranslatable(definition) && definition.text.includes(label),
    ),
  )
  expect(named.length).toBeGreaterThan(0)
  for (const label of named) expect(terms).toContain(label.toLowerCase())
})
