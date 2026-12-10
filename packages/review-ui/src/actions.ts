import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** Actions a signed link can trigger. */
export const ACTIONS = ['review', 'dismiss', 'cancel', 'unapprove'] as const

/** One of {@link ACTIONS}. */
export type Action = (typeof ACTIONS)[number]

/** What a signed action link carries. `issuedAt` is milliseconds since the epoch. */
export interface ActionPayload {
  forge: string
  repo: string
  mr: number
  note?: number
  action: Action
  finding?: string
  issuedAt: number
}

/** Why {@link verifyAction} refused a token. */
export type ActionError =
  | 'oversized'
  | 'malformed'
  | 'bad-signature'
  | 'unknown-action'
  | 'expired'
  | 'not-yet-valid'

/** Result of {@link verifyAction}: the payload, or why the token was refused. */
export type VerifyResult = { ok: true; payload: ActionPayload } | { ok: false; reason: ActionError }

/** Options of {@link verifyAction}. */
export interface VerifyOptions {
  /** How long a token stays valid after `issuedAt`. Default 30 days. */
  maxAgeMs?: number
  /** How far in the future `issuedAt` may lie to absorb clock drift. Default 5 minutes. */
  clockSkewMs?: number
}

/** Default lifetime of a signed action link: 30 days. */
export const ACTION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** Longest token {@link verifyAction} reads; longer ones are refused before any parsing. */
export const MAX_TOKEN_LENGTH = 2048

const DEFAULT_SKEW_MS = 5 * 60 * 1000
const TOKEN_PART = /^[A-Za-z0-9_-]+$/

const isAction = (value: unknown): value is Action =>
  typeof value === 'string' && (ACTIONS as readonly string[]).includes(value)

const canonical = (payload: ActionPayload): string =>
  JSON.stringify({
    forge: payload.forge,
    repo: payload.repo,
    mr: payload.mr,
    ...(payload.note === undefined ? {} : { note: payload.note }),
    action: payload.action,
    ...(payload.finding === undefined ? {} : { finding: payload.finding }),
    issuedAt: payload.issuedAt,
  })

const mac = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('base64url')

const requireSecret = (secret: string) => {
  if (!secret) throw new Error('action links need a non-empty secret')
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const shapeOf = (value: unknown): ActionPayload | 'malformed' | 'unknown-action' => {
  if (!isRecord(value)) return 'malformed'
  const v = value
  if (typeof v.forge !== 'string' || typeof v.repo !== 'string') return 'malformed'
  if (!isSafeInt(v.mr) || !isSafeInt(v.issuedAt)) return 'malformed'
  if (v.note !== undefined && !isSafeInt(v.note)) return 'malformed'
  if (v.finding !== undefined && typeof v.finding !== 'string') return 'malformed'
  if (!isAction(v.action)) return 'unknown-action'
  return {
    forge: v.forge,
    repo: v.repo,
    mr: v.mr,
    ...(v.note === undefined ? {} : { note: v.note }),
    action: v.action,
    ...(v.finding === undefined ? {} : { finding: v.finding }),
    issuedAt: v.issuedAt,
  }
}

/**
 * Signs an action as a URL-safe token: `base64url(canonical JSON) + '.' + base64url(HMAC-SHA256)`.
 * The same secret and payload always give the same token. Throws on an empty secret, an unknown
 * action or a payload that {@link verifyAction} would refuse as malformed or oversized.
 */
export function signAction(secret: string, payload: ActionPayload): string {
  requireSecret(secret)
  const shape = shapeOf(payload)
  if (shape === 'unknown-action') throw new Error(`unknown action: ${payload.action}`)
  if (shape === 'malformed') throw new Error('malformed action payload')
  const body = Buffer.from(canonical(shape)).toString('base64url')
  const token = `${body}.${mac(secret, body)}`
  if (token.length > MAX_TOKEN_LENGTH) throw new Error('action payload too large for a link')
  return token
}

/**
 * Checks a token from {@link signAction} at time `now` (milliseconds since the epoch). Returns the
 * payload only when the signature matches (compared in constant time), the JSON is canonical and
 * well-formed, the action is known and the token is younger than `maxAgeMs`.
 */
export function verifyAction(
  secret: string,
  token: string,
  now: number,
  options: VerifyOptions = {},
): VerifyResult {
  requireSecret(secret)
  if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'oversized' }
  const parts = token.split('.')
  const [body, signature] = parts
  if (parts.length !== 2 || !body || !signature) return { ok: false, reason: 'malformed' }
  if (!TOKEN_PART.test(body) || !TOKEN_PART.test(signature)) {
    return { ok: false, reason: 'malformed' }
  }
  const expected = Buffer.from(mac(secret, body))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: 'bad-signature' }
  }
  const json = Buffer.from(body, 'base64url').toString('utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  const payload = shapeOf(parsed)
  if (typeof payload === 'string') return { ok: false, reason: payload }
  if (canonical(payload) !== json) return { ok: false, reason: 'malformed' }
  const maxAge = options.maxAgeMs ?? ACTION_MAX_AGE_MS
  const skew = options.clockSkewMs ?? DEFAULT_SKEW_MS
  if (payload.issuedAt > now + skew) return { ok: false, reason: 'not-yet-valid' }
  if (now - payload.issuedAt > maxAge) return { ok: false, reason: 'expired' }
  return { ok: true, payload }
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c)

const SCRIPT =
  "(function(){var m=document.getElementById('act'),d=m.dataset,s=document.getElementById('status'),b=document.getElementById('back');" +
  "function fail(){s.textContent=d.failed;m.className='failed';b.hidden=false}" +
  "fetch(d.post,{method:'POST',credentials:'omit',body:new URLSearchParams({token:d.token})}).then(function(r){" +
  "if(!r.ok)throw new Error(String(r.status));s.textContent=d.done;m.className='done';" +
  'setTimeout(function(){window.close();setTimeout(function(){location.replace(d.back)},300)},600)}).catch(fail)})()'

const STYLE =
  'body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#fbfafd;color:#2b2b31}' +
  'main{text-align:center;padding:24px}.done p{color:#1f7a3d}.failed #status{color:#b42318}a{color:#2f6fb5}' +
  'button{font:inherit;padding:8px 18px;border-radius:7px;border:1px solid #e7c48a;background:#fdf3e3;color:#8a5300;cursor:pointer}' +
  '@media (prefers-color-scheme: dark){body{background:#111113;color:#ededef}.done p{color:#6fd08f}.failed #status{color:#f59a8f}a{color:#63a6e9}' +
  'button{background:#2a2318;border-color:#7a5a2a;color:#f5c27a}}'

const cspHash = (source: string) =>
  `'sha256-${createHash('sha256').update(source).digest('base64')}'`

/**
 * CSP source for the action page's one inline script (`'sha256-…'`), for a `script-src` directive
 * when no nonce is used. The script is the same for every page.
 */
export const ACTION_PAGE_SCRIPT_HASH = cspHash(SCRIPT)

/** CSP source for the action page's one inline style, for `style-src` when no nonce is used. */
export const ACTION_PAGE_STYLE_HASH = cspHash(STYLE)

/** Options of {@link actionPage}. */
export interface ActionPageOptions {
  /** Token from {@link signAction}, sent as the `token` form field. */
  token: string
  /** Where the action is posted: an absolute `http(s)` URL or a path starting with `/`. */
  postUrl: string
  /** Merge request URL to return to: absolute `http(s)` only. */
  returnUrl: string
  /** Comment to return to: replaces any fragment of `returnUrl` with `#note_<note>`. */
  note?: number
  /** Text while the action is sent, and the no-script button. Default "Continue". */
  label?: string
  /** Text after success, e.g. "✓ Review started". Default "✓ Done". */
  successText?: string
  /** Text when the request fails. Default "Something went wrong. Nothing was changed." */
  failedText?: string
  /** Text of the link back to the merge request. Default "Back to the merge request". */
  backLabel?: string
  /** `lang` of the page. Default `en`. */
  lang?: string
  /** CSP nonce for the inline script and style. */
  nonce?: string
}

const isSafePostUrl = (url: string) =>
  (url.startsWith('/') && !url.startsWith('//')) || /^https?:\/\//i.test(url)

const returnTarget = (url: string, note: number | undefined): string => {
  let parsed: URL | undefined
  try {
    parsed = new URL(url)
  } catch {
    parsed = undefined
  }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error('returnUrl must be an absolute http(s) URL')
  }
  if (note !== undefined) {
    if (!isSafeInt(note)) throw new Error('note must be a non-negative integer')
    parsed.hash = `note_${note}`
  }
  return parsed.href
}

/**
 * A self-contained HTML page for a signed action link that GitLab opened in a new tab. On load its
 * script sends `token` with `fetch(postUrl, { method: 'POST', credentials: 'omit' })` without
 * navigating, shows `successText`, then calls `window.close()`; if the tab is still open 300 ms
 * later it replaces itself with `returnUrl` (plus `#note_<note>`), so history keeps one entry. On a
 * failed or non-2xx request it shows `failedText` and a link back. Without JavaScript a
 * `<noscript>` form posts the same token. Fetching the page never performs the action, so link
 * scanners and unfurlers that only GET are harmless. No external assets; every value is
 * HTML-escaped. Throws when `postUrl` is neither an `http(s)` URL nor a same-origin path, or when
 * `returnUrl` is not an absolute `http(s)` URL.
 */
export function actionPage(options: ActionPageOptions): string {
  if (!isSafePostUrl(options.postUrl)) throw new Error('postUrl must be http(s) or a path')
  const back = escapeHtml(returnTarget(options.returnUrl, options.note))
  const post = escapeHtml(options.postUrl)
  const token = escapeHtml(options.token)
  const label = escapeHtml(options.label ?? 'Continue')
  const done = escapeHtml(options.successText ?? '✓ Done')
  const failed = escapeHtml(options.failedText ?? 'Something went wrong. Nothing was changed.')
  const backLabel = escapeHtml(options.backLabel ?? 'Back to the merge request')
  const lang = escapeHtml(options.lang ?? 'en')
  const nonce = options.nonce === undefined ? '' : ` nonce="${escapeHtml(options.nonce)}"`
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${label}</title>
<style${nonce}>${STYLE}</style>
</head>
<body>
<main id="act" data-post="${post}" data-token="${token}" data-back="${back}" data-done="${done}" data-failed="${failed}">
<p id="status" role="status" aria-live="polite">${label}…</p>
<p><a id="back" href="${back}" hidden>${backLabel}</a></p>
<noscript><form method="post" action="${post}">
<input type="hidden" name="token" value="${token}">
<button type="submit">${label}</button>
</form></noscript>
</main>
<script${nonce}>${SCRIPT}</script>
</body>
</html>
`
}
