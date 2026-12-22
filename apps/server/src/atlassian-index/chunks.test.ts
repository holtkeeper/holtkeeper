import { expect, test } from 'bun:test'

import { chunkDocument, chunkEmbeddingText } from './chunks.ts'

test('splits Markdown by heading path and packs paragraphs', () => {
  const body = [
    'Intro paragraph.',
    '',
    '# Environments',
    '',
    '## Dealer module',
    '',
    'prod https://dealer.example.com',
    '',
    '## Game client',
    '',
    'word '.repeat(500),
  ].join('\n')
  const chunks = chunkDocument({ title: 'Baccarat', body, markdownHeadings: true, maxChunks: 10 })
  expect(chunks[0]).toEqual({ text: 'Intro paragraph.' })
  expect(chunks[1]).toEqual({
    heading: 'Environments / Dealer module',
    text: 'prod https://dealer.example.com',
  })
  expect(chunks.slice(2).every((c) => c.heading === 'Environments / Game client')).toBe(true)
  expect(chunks.slice(2).every((c) => c.text.length <= 2000)).toBe(true)
  expect(chunkEmbeddingText({ title: 'Baccarat', preface: 'ENG' }, chunks[1]!, 1)).toBe(
    'Baccarat / Environments / Dealer module\nprod https://dealer.example.com',
  )
})

test('caps chunk count and falls back to the preface for empty bodies', () => {
  const body = Array.from({ length: 40 }, (_, i) => `${'x'.repeat(1300)} ${i}`).join('\n\n')
  expect(chunkDocument({ title: 'T', body, markdownHeadings: false, maxChunks: 5 })).toHaveLength(5)
  expect(
    chunkDocument({
      title: 'T',
      preface: 'ABC Bug',
      body: '  ',
      markdownHeadings: true,
      maxChunks: 5,
    }),
  ).toEqual([{ text: 'ABC Bug' }])
})
