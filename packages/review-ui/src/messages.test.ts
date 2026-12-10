import { describe, expect, test } from 'bun:test'

import {
  CATALOG_VERSION,
  MESSAGES,
  format,
  resolveMessages,
  translationCacheKey,
  translationPrompt,
  validateTranslation,
  type Translations,
} from './messages.ts'

const keys = Object.keys(MESSAGES) as (keyof typeof MESSAGES)[]

describe('MESSAGES', () => {
  test('every text is non-empty and uses well-formed placeholders', () => {
    for (const key of keys) {
      const text = MESSAGES[key]
      expect(text.trim()).not.toBe('')
      expect(text.replace(/\{[A-Za-z][A-Za-z0-9]*\}/g, '')).not.toMatch(/[{}]/)
    }
  })

  test('has a stable 12-hex version', () => {
    expect(CATALOG_VERSION).toMatch(/^[0-9a-f]{12}$/)
  })
})

describe('format', () => {
  test('fills placeholders', () => {
    expect(format(MESSAGES, 'review.started', { time: '14:02' })).toStartWith(
      'Review started at 14:02 ',
    )
    expect(format(MESSAGES, 'button.waitingCount', { count: 7 })).toBe('7 waiting')
    expect(format(MESSAGES, 'button.startReview')).toBe('Start review')
  })

  test('escapes nothing and never expands inserted values', () => {
    expect(format(MESSAGES, 'finding.fixed', { sha: '<b>{sha}</b>' })).toBe(
      'Fixed in <b>{sha}</b>.',
    )
  })

  test('leaves a placeholder without a value as written', () => {
    const catalog = { ...MESSAGES, 'button.waitingCount': '{count} waiting, {extra}' }
    expect(format(catalog, 'button.waitingCount', { count: 2 })).toBe('2 waiting, {extra}')
  })
})

describe('validateTranslation', () => {
  test('accepts the same placeholders in any order', () => {
    expect(validateTranslation('{a} of {b}', '{b}: {a}')).toEqual({ ok: true })
    expect(validateTranslation('Quick', 'Rápido')).toEqual({ ok: true })
  })

  test('rejects lost, renamed, added or repeated placeholders', () => {
    expect(validateTranslation('{count} waiting', 'waiting')).toEqual({
      ok: false,
      reason: 'placeholders',
      missing: ['count'],
      added: [],
    })
    expect(validateTranslation('{count} waiting', '{anzahl} warten')).toEqual({
      ok: false,
      reason: 'placeholders',
      missing: ['count'],
      added: ['anzahl'],
    })
    expect(validateTranslation('Quick', 'Quick {x}').ok).toBe(false)
    expect(validateTranslation('{count}', '{count} {count}').ok).toBe(false)
  })

  test('rejects empty and non-string values', () => {
    expect(validateTranslation('Quick', '  ')).toEqual({ ok: false, reason: 'empty' })
    expect(validateTranslation('Quick', 42)).toEqual({ ok: false, reason: 'not-a-string' })
  })
})

describe('translationCacheKey', () => {
  test('includes the catalog version and ignores case and spacing', () => {
    expect(translationCacheKey('Klingon')).toContain(CATALOG_VERSION)
    expect(translationCacheKey(' klingon ')).toBe(translationCacheKey('Klingon'))
    expect(translationCacheKey('Klingon')).not.toBe(translationCacheKey('Elvish'))
    expect(translationCacheKey('a/b c')).not.toContain('/')
  })
})

describe('resolveMessages', () => {
  test('returns English for English and without stored texts', () => {
    expect(resolveMessages('English', { 'band.quick': 'Schnell' })).toEqual(MESSAGES)
    expect(resolveMessages('en-GB')).toEqual(MESSAGES)
    expect(resolveMessages('Klingon')).toEqual(MESSAGES)
  })

  test('uses valid translations and falls back per key', () => {
    const stored: Partial<Translations> = {
      'band.quick': 'Schnell',
      'button.waitingCount': '{count} warten',
      'finding.fixed': 'Behoben.',
      'button.startReview': '',
    }
    const catalog = resolveMessages('German', { ...stored, 'unknown.key': 'x', 'band.long': 3 })
    expect(catalog['band.quick']).toBe('Schnell')
    expect(catalog['button.waitingCount']).toBe('{count} warten')
    expect(catalog['finding.fixed']).toBe(MESSAGES['finding.fixed'])
    expect(catalog['button.startReview']).toBe(MESSAGES['button.startReview'])
    expect(catalog['band.long']).toBe(MESSAGES['band.long'])
    expect(Object.keys(catalog).toSorted()).toEqual(keys.toSorted())
  })
})

describe('translationPrompt', () => {
  test('carries the instructions and every source text as JSON', () => {
    const prompt = translationPrompt('Klingon')
    expect(prompt).toContain('"Klingon"')
    expect(prompt).toContain('{count}')
    expect(prompt).toContain('Holtkeeper, REVIEW.md')
    const json = JSON.parse(prompt.slice(prompt.indexOf('{\n')))
    expect(json).toEqual(MESSAGES)
  })
})
