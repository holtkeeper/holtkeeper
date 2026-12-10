import { describe, expect, test } from 'bun:test'

import { mentionsBot } from './parse.ts'

describe('mentionsBot', () => {
  test('finds a mention anywhere, case-insensitively', () => {
    expect(mentionsBot('@shape-bot', 'shape-bot')).toBe(true)
    expect(mentionsBot('Could @Shape-Bot take a look?', 'shape-bot')).toBe(true)
    expect(mentionsBot('thanks,\n@shape-bot.', 'shape-bot')).toBe(true)
    expect(mentionsBot('(@shape-bot)', 'shape-bot')).toBe(true)
  })

  test('other accounts are not a mention', () => {
    expect(mentionsBot('@shape-bot-other please', 'shape-bot')).toBe(false)
    expect(mentionsBot('@shape-bot.dev', 'shape-bot')).toBe(false)
    expect(mentionsBot('mail me at dev@shape-bot', 'shape-bot')).toBe(false)
    expect(mentionsBot('no mention here', 'shape-bot')).toBe(false)
  })

  test('code and quotes do not count', () => {
    expect(mentionsBot('run `@shape-bot review` later', 'shape-bot')).toBe(false)
    expect(mentionsBot('```\n@shape-bot\n```', 'shape-bot')).toBe(false)
    expect(mentionsBot('> @shape-bot said so\nI agree', 'shape-bot')).toBe(false)
  })
})
