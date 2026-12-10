import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { runInNewContext } from 'node:vm'

import {
  ACTION_MAX_AGE_MS,
  ACTION_PAGE_SCRIPT_HASH,
  ACTION_PAGE_STYLE_HASH,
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

const MR = 'https://gitlab.example/acme/widgets/-/merge_requests/12'

const scriptOf = (html: string) => {
  const match = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (!match?.[1]) throw new Error('no script')
  return match[1]
}

const dataOf = (html: string) => {
  const data: Record<string, string> = {}
  const main = /<main ([^>]*)>/.exec(html)?.[1] ?? ''
  for (const [, key, value] of main.matchAll(/data-([\w-]+)="([^"]*)"/g)) {
    if (key && value !== undefined)
      data[key.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] = value.replaceAll(
        '&amp;',
        '&',
      )
  }
  return data
}

type Answer = { ok: boolean; status: number; json?: () => Promise<unknown> }

const runPage = async (html: string, response: Promise<Answer>) => {
  const main = { dataset: dataOf(html), className: 'pending' }
  const title = { textContent: '', focused: 0, focus: () => title.focused++ }
  const detail = { textContent: '', hidden: true }
  const note = { textContent: '', hidden: true }
  const hint = { hidden: true }
  const back = { hidden: true }
  const calls: { fetch: [string, RequestInit][]; closed: number; replaced: string[] } = {
    fetch: [],
    closed: 0,
    replaced: [],
  }
  const timers: (() => void)[] = []
  const listeners: Record<string, (event: object) => void> = {}
  const elements: Record<string, object> = { act: main, title, detail, note, hint, back }
  runInNewContext(scriptOf(html), {
    URLSearchParams,
    document: {
      getElementById: (id: string) => elements[id],
      addEventListener: (type: string, listener: (event: object) => void) => {
        listeners[type] = listener
      },
    },
    fetch: (url: string, init: RequestInit) => {
      calls.fetch.push([url, init])
      return response
    },
    setTimeout: (fn: () => void) => timers.push(fn),
    window: {
      close: () => {
        calls.closed++
      },
    },
    location: { replace: (url: string) => calls.replaced.push(url) },
  })
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const click = (target: object = { tagName: 'MAIN', parentElement: null }) =>
    listeners.click?.({ target })
  const key = (value: string) => listeners.keydown?.({ key: value })
  return { main, title, detail, note, hint, back, calls, timers, click, key }
}

const answer = (body: unknown): Answer => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve(body),
})

describe('actionPage', () => {
  const base = {
    token: 'abc.def',
    postUrl: '/act',
    returnUrl: MR,
    note: 345,
    pending: 'Starting the review…',
    done: { title: 'Review started', detail: 'Findings appear as threads on the diff.' },
    already: { title: 'Already running' },
    failed: { title: 'Could not start', detail: 'Nothing was changed.' },
  }

  test('keeps a noscript form fallback and no external assets', () => {
    const html = actionPage(base)
    expect(html).toContain(
      '<noscript><form method="post" action="/act">\n<input type="hidden" name="token" value="abc.def">\n<button type="submit">Continue</button>\n</form></noscript>',
    )
    expect(html).not.toMatch(/src=|href="http(?!s:\/\/gitlab)/)
    expect(html).toContain(
      `<a id="back" href="${MR}#note_345" hidden>Back to the merge request</a>`,
    )
    expect(html).toContain(
      '<h1 id="title" tabindex="-1" role="status" aria-live="polite">Starting the review…</h1>',
    )
    expect(html).toContain('<p id="hint" hidden>Click anywhere to close this tab</p>')
  })

  test('posts with fetch and shows the done state with its detail and the hint', async () => {
    const page = await runPage(actionPage(base), Promise.resolve(answer({ result: 'done' })))
    const [url, init] = page.calls.fetch[0] ?? []
    expect(url).toBe('/act')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('omit')
    expect(init?.body instanceof URLSearchParams ? init.body.toString() : '').toBe('token=abc.def')
    expect(page.main.className).toBe('done')
    expect(page.title.textContent).toBe('Review started')
    expect(page.title.focused).toBe(1)
    expect(page.detail).toEqual({
      textContent: 'Findings appear as threads on the diff.',
      hidden: false,
    })
    expect(page.hint.hidden).toBe(false)
    expect(page.back.hidden).toBe(true)
    expect(page.calls.closed).toBe(0)
  })

  test('a click anywhere closes the tab, then falls back to the comment', async () => {
    const page = await runPage(actionPage(base), Promise.resolve(answer({ result: 'done' })))
    page.click({ tagName: 'SPAN', parentElement: { tagName: 'A', parentElement: null } })
    expect(page.calls.closed).toBe(0)
    page.click()
    expect(page.calls.closed).toBe(1)
    expect(page.calls.replaced).toEqual([])
    page.timers.shift()?.()
    expect(page.calls.replaced).toEqual([`${MR}#note_345`])
    page.key('Escape')
    expect(page.calls.closed).toBe(2)
  })

  test('ignores clicks while the action is still being sent', async () => {
    const page = await runPage(actionPage(base), new Promise<Answer>(() => {}))
    page.click()
    expect(page.main.className).toBe('pending')
    expect(page.calls.closed).toBe(0)
  })

  test('shows the already state when the server says it was done before', async () => {
    const page = await runPage(actionPage(base), Promise.resolve(answer({ result: 'already' })))
    expect(page.main.className).toBe('already')
    expect(page.title.textContent).toBe('Already running')
    expect(page.detail.hidden).toBe(true)
    expect(page.note.hidden).toBe(true)
    expect(page.hint.hidden).toBe(false)
  })

  test('shows the secondary note of a state under its detail', async () => {
    const reply = 'Want to say why? Reply in the thread.'
    const html = actionPage({
      ...base,
      done: { ...base.done, note: reply },
      already: { ...base.already, note: reply },
    })
    const pages = await Promise.all(
      ['done', 'already'].map((result) => runPage(html, Promise.resolve(answer({ result })))),
    )
    for (const page of pages) expect(page.note).toEqual({ textContent: reply, hidden: false })
    const plain = await runPage(actionPage(base), Promise.resolve(answer({ result: 'done' })))
    expect(plain.note.hidden).toBe(true)
  })

  test('shows the failed state and the link back when the request fails', async () => {
    for (const response of [
      () => Promise.resolve({ ok: false, status: 403 }),
      () => Promise.reject(new Error('offline')),
    ]) {
      const page = await runPage(actionPage(base), response())
      expect(page.main.className).toBe('failed')
      expect(page.title.textContent).toBe('Could not start')
      expect(page.detail.textContent).toBe('Nothing was changed.')
      expect(page.back.hidden).toBe(false)
      expect(page.timers).toEqual([])
      expect(page.calls.replaced).toEqual([])
    }
  })

  test('falls back to done when the answer is not JSON', async () => {
    const page = await runPage(
      actionPage(base),
      Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error('html')) }),
    )
    expect(page.main.className).toBe('done')
  })

  test('replaces an existing fragment and keeps the url without a note', () => {
    expect(actionPage({ ...base, returnUrl: `${MR}#old`, note: 7 })).toContain(
      `data-back="${MR}#note_7"`,
    )
    const { note: _note, ...withoutNote } = base
    expect(actionPage(withoutNote)).toContain(`data-back="${MR}"`)
  })

  test('escapes every value', () => {
    const html = actionPage({
      token: '"><script>x()</script>',
      postUrl: 'https://holtkeeper.example/act?a=1&b="2"',
      returnUrl: MR,
      label: '<b>Go</b>',
      done: { title: '<i>ok</i>' },
      failed: { title: '"bad"' },
      backLabel: '<u>back</u>',
      lang: 'r"u',
      nonce: 'n"1',
    })
    expect(html).not.toContain('<script>x()')
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;x()&lt;/script&gt;"')
    expect(html).toContain('data-token="&quot;&gt;&lt;script&gt;x()&lt;/script&gt;"')
    expect(html).toContain('action="https://holtkeeper.example/act?a=1&amp;b=&quot;2&quot;"')
    expect(html).toContain('&lt;b&gt;Go&lt;/b&gt;')
    expect(html).toContain('data-done-title="&lt;i&gt;ok&lt;/i&gt;"')
    expect(html).toContain('data-failed-title="&quot;bad&quot;"')
    expect(html).toContain('&lt;u&gt;back&lt;/u&gt;')
    expect(html).toContain('<html lang="r&quot;u">')
    expect(html).toContain('<script nonce="n&quot;1">')
    expect(html).toContain('<style nonce="n&quot;1">')
  })

  test('refuses unsafe post and return urls', () => {
    expect(() => actionPage({ ...base, postUrl: 'javascript:alert(1)' })).toThrow()
    expect(() => actionPage({ ...base, postUrl: '//evil.example/act' })).toThrow()
    expect(() => actionPage({ ...base, returnUrl: 'javascript:alert(1)' })).toThrow()
    expect(() => actionPage({ ...base, returnUrl: '/relative' })).toThrow()
    expect(() => actionPage({ ...base, returnUrl: 'data:text/html,x' })).toThrow()
    expect(() => actionPage({ ...base, note: -1 })).toThrow()
  })

  test('uses one script for every page and exposes its CSP hashes', () => {
    const a = actionPage(base)
    const b = actionPage({ ...base, token: 'x.y', done: { title: 'Dismissed' }, nonce: 'n' })
    expect(scriptOf(a)).toBe(scriptOf(b))
    expect(ACTION_PAGE_SCRIPT_HASH).toMatch(/^'sha256-[A-Za-z0-9+/]+=*'$/)
    expect(ACTION_PAGE_STYLE_HASH).toMatch(/^'sha256-[A-Za-z0-9+/]+=*'$/)
    const hash = new Bun.CryptoHasher('sha256').update(scriptOf(a)).digest('base64')
    expect(ACTION_PAGE_SCRIPT_HASH).toBe(`'sha256-${hash}'`)
  })
})
