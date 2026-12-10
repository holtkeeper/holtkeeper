import { describe, expect, test } from 'bun:test'

import {
  DEFAULT_MESSAGE_SETTINGS,
  isTranslatable,
  memoryMessageStore,
  resolveMessages,
  termsOf,
} from '@holtkeeper/messages'

import { isSummaryNote, offNote, summaryNote } from './format.ts'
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

const ruForms: Record<string, string> = {
  'human.linesToRead':
    '{lines, plural, one {# строка} few {# строки} many {# строк} other {# строки}} в {files, plural, one {# файле} few {# файлах} many {# файлах} other {# файла}}',
  'off.repository': 'Автоматическое ревью для этого репозитория выключено.',
}

const shape = (note: string) =>
  note.split('\n\n').map((block) => block.replace(/[^\s#*>![\]()`<>/:|~-].*/su, '…').slice(0, 6))

async function russian() {
  const store = memoryMessageStore()
  return resolveMessages({
    catalog: reviewMessageCatalog,
    locale: 'ru',
    store,
    translator: {
      translate: async ({ items }) =>
        Object.fromEntries(
          items.map((item) => [
            item.key,
            ruForms[item.key] ??
              `RU ${item.text.replace(/ other \{/g, ' few {#} many {#} other {')}`,
          ]),
        ),
    },
  })
}

describe('a Russian catalog', () => {
  test('translates prose with real plurals and keeps labels, titles and badges in English', async () => {
    const messages = await russian()
    expect(messages.t('human.linesToRead', { lines: 3, files: 1 })).toBe('3 строки в 1 файле')
    expect(messages.t('human.linesToRead', { lines: 1250, files: 5 })).toBe(
      '1\u00a0250 строк в 5 файлах',
    )
    expect(messages.t('title.findings', { count: 3 })).toBe('3 findings')
    expect(messages.t('label.mustFix')).toBe('Must fix')
    expect(messages.t('button.startReview')).toBe('Start review')
    expect(messages.t('title.review', { head: 'abc1234', counts: 'x' })).toBe(
      'Review of `abc1234`: x',
    )
  })

  test('the summary and the off note keep their structure in English and in Russian', async () => {
    const data = {
      head: 'b'.repeat(40),
      mode: 'full' as const,
      verdict: 'needs-changes' as const,
      summary: 'Widget shelf needs a guard.',
      comments: [],
      threads: [],
      skipped: [],
      stats: {
        files: 1,
        changedLines: 3,
        dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
      },
      checks: [],
    }
    const russianMessages = await russian()
    const english = summaryNote(data)
    const translated = summaryNote(data, russianMessages)
    expect(isSummaryNote(translated)).toBe(true)
    expect(shape(translated)).toEqual(shape(english))
    expect(translated).toStartWith('### Review of `bbbbbbb`: no findings')
    expect(translated).toContain('**Must fix** 0 · **Should fix** 0')
    const off = offNote({ level: 'repository', bot: 'shape-bot' }, russianMessages)
    expect(off).toStartWith('**Автоматическое ревью для этого репозитория выключено.**')
    expect(off).toContain('`@shape-bot review`')
    expect(off).not.toContain('(s)')
  })
})
