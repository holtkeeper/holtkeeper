import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'

import {
  ACTION_MAX_AGE_MS,
  ACTION_PAGE_SCRIPT_HASH,
  MAX_TOKEN_LENGTH,
  actionPage,
  signAction,
  verifyAction,
  type ActionPayload,
} from './actions.ts'

const SECRET = 'test-secret'
const NOW = 1_800_000_000_000
const payload: ActionPayload = {
  forge: 'gitlab',
  repo: 'acme/widgets',
  mr: 12,
  note: 345,
  action: 'review',
  issuedAt: NOW,
}

const forge = (body: object) => {
  const encoded = Buffer.from(JSON.stringify(body)).toString('base64url')
  const sig = createHmac('sha256', SECRET).update(encoded).digest('base64url')
  return `${encoded}.${sig}`
}

describe('signAction', () => {
  test('is deterministic and url-safe', () => {
    const a = signAction(SECRET, payload)
    expect(signAction(SECRET, { ...payload })).toBe(a)
    expect(a).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  })

  test('does not depend on key order', () => {
    const reordered = {
      issuedAt: NOW,
      action: 'review',
      note: 345,
      mr: 12,
      repo: 'acme/widgets',
      forge: 'gitlab',
    } as const
    expect(signAction(SECRET, reordered)).toBe(signAction(SECRET, payload))
  })

  test('refuses an unknown action and an empty secret', () => {
    expect(() => signAction(SECRET, { ...payload, action: 'merge' as 'review' })).toThrow()
    expect(() => signAction('', payload)).toThrow()
  })
})

describe('verifyAction', () => {
  test('round-trips the payload', () => {
    const token = signAction(SECRET, { ...payload, action: 'dismiss', finding: 'f-1' })
    expect(verifyAction(SECRET, token, NOW + 1000)).toEqual({
      ok: true,
      payload: { ...payload, action: 'dismiss', finding: 'f-1' },
    })
  })

  test('round-trips without optional fields', () => {
    const { note: _note, ...bare } = payload
    const result = verifyAction(SECRET, signAction(SECRET, bare), NOW)
    expect(result).toEqual({ ok: true, payload: bare })
  })

  test('rejects a tampered payload or signature', () => {
    const token = signAction(SECRET, payload)
    const [body, sig] = token.split('.') as [string, string]
    const other = signAction(SECRET, { ...payload, mr: 13 }).split('.')[0]
    expect(verifyAction(SECRET, `${other}.${sig}`, NOW)).toEqual({
      ok: false,
      reason: 'bad-signature',
    })
    const flipped = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A')
    expect(verifyAction(SECRET, `${body}.${flipped}`, NOW).ok).toBe(false)
    expect(verifyAction('other-secret', token, NOW)).toEqual({
      ok: false,
      reason: 'bad-signature',
    })
  })

  test('rejects expired and future tokens', () => {
    const token = signAction(SECRET, payload)
    expect(verifyAction(SECRET, token, NOW + ACTION_MAX_AGE_MS).ok).toBe(true)
    expect(verifyAction(SECRET, token, NOW + ACTION_MAX_AGE_MS + 1)).toEqual({
      ok: false,
      reason: 'expired',
    })
    expect(verifyAction(SECRET, token, NOW + 2000, { maxAgeMs: 1000 })).toEqual({
      ok: false,
      reason: 'expired',
    })
    expect(verifyAction(SECRET, token, NOW - 10 * 60 * 1000)).toEqual({
      ok: false,
      reason: 'not-yet-valid',
    })
  })

  test('rejects a correctly signed unknown action', () => {
    const token = forge({ ...payload, action: 'merge' })
    expect(verifyAction(SECRET, token, NOW)).toEqual({ ok: false, reason: 'unknown-action' })
  })

  test('rejects non-canonical and malformed payloads even when signed', () => {
    const reordered = forge({
      repo: 'acme/widgets',
      forge: 'gitlab',
      mr: 12,
      action: 'review',
      issuedAt: NOW,
    })
    expect(verifyAction(SECRET, reordered, NOW)).toEqual({ ok: false, reason: 'malformed' })
    expect(verifyAction(SECRET, forge({ ...payload, mr: '12' }), NOW)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(verifyAction(SECRET, forge([1, 2]), NOW)).toEqual({ ok: false, reason: 'malformed' })
  })

  test('rejects garbage and oversized tokens', () => {
    for (const token of ['', 'abc', 'a.b.c', '.x', 'x.', 'a b.c', '%%.$$']) {
      expect(verifyAction(SECRET, token, NOW)).toEqual({ ok: false, reason: 'malformed' })
    }
    expect(verifyAction(SECRET, 'a'.repeat(MAX_TOKEN_LENGTH + 1), NOW)).toEqual({
      ok: false,
      reason: 'oversized',
    })
    expect(() => signAction(SECRET, { ...payload, finding: 'x'.repeat(3000) })).toThrow()
  })
})

describe('actionPage', () => {
  test('posts the token with a fallback button and noscript', () => {
    const html = actionPage({ token: 'abc.def', postUrl: '/act' })
    expect(html).toContain('<form id="act" method="post" action="/act">')
    expect(html).toContain('<input type="hidden" name="token" value="abc.def">')
    expect(html).toContain('<button type="submit">Continue</button>')
    expect(html).toContain('<noscript>')
    expect(html).toContain("document.getElementById('act').submit()")
    expect(html).not.toMatch(/(src|href)=/)
  })

  test('escapes every value', () => {
    const html = actionPage({
      token: '"><script>x()</script>',
      postUrl: 'https://holtkeeper.example/act?a=1&b="2"',
      label: '<b>Go</b>',
      nonce: 'n"1',
    })
    expect(html).not.toContain('<script>x()')
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;x()&lt;/script&gt;"')
    expect(html).toContain('action="https://holtkeeper.example/act?a=1&amp;b=&quot;2&quot;"')
    expect(html).toContain('&lt;b&gt;Go&lt;/b&gt;')
    expect(html).toContain('<script nonce="n&quot;1">')
  })

  test('refuses script and protocol-relative urls', () => {
    expect(() => actionPage({ token: 't', postUrl: 'javascript:alert(1)' })).toThrow()
    expect(() => actionPage({ token: 't', postUrl: '//evil.example/act' })).toThrow()
  })

  test('exposes the inline script hash for CSP', () => {
    expect(ACTION_PAGE_SCRIPT_HASH).toMatch(/^'sha256-[A-Za-z0-9+/]+=*'$/)
  })
})
