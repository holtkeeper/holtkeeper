import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Actions a signed link can trigger: start a review, dismiss a finding, turn automatic review off
 * for a merge request (`cancel`), cancel a running review and turn it off (`stop`), turn it back on
 * (`resume`), take back an auto-approval and hide the auto-approve banner of a repository.
 */
export const ACTIONS = [
  'review',
  'dismiss',
  'cancel',
  'stop',
  'resume',
  'unapprove',
  'hide-banner',
] as const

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
  "(function(){var m=document.getElementById('act'),d=m.dataset,t=document.getElementById('title'),e=document.getElementById('detail'),n=document.getElementById('note'),h=document.getElementById('hint'),b=document.getElementById('back'),ready=false;" +
  "function show(s){m.className=s;t.textContent=d[s+'Title'];e.textContent=d[s+'Detail']||'';e.hidden=!d[s+'Detail'];n.textContent=d[s+'Note']||'';n.hidden=!d[s+'Note'];h.hidden=false;b.hidden=s!=='failed';ready=true;t.focus()}" +
  'function close(){if(!ready)return;window.close();setTimeout(function(){location.replace(d.back)},250)}' +
  "document.addEventListener('click',function(v){var a=v.target;while(a&&a.tagName!=='A')a=a.parentElement;if(!a)close()});" +
  "document.addEventListener('keydown',function(v){if(v.key==='Escape'||v.key==='Enter')close()});" +
  "fetch(d.post,{method:'POST',credentials:'omit',body:new URLSearchParams({token:d.token})}).then(function(r){" +
  'if(!r.ok)throw new Error(String(r.status));return r.json().catch(function(){return{}})}).then(function(j){' +
  "show(j&&j.result==='already'?'already':'done')}).catch(function(){show('failed')})})()"

const STYLE =
  'html,body{height:100%}body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;display:grid;place-items:center;background:#f6f6f8;color:#2b2b31;cursor:default}' +
  'main{text-align:center;padding:32px 24px;max-width:440px}' +
  '.icon{display:none;width:64px;height:64px;margin:0 auto 18px}' +
  '.pending .i-pending,.done .i-done,.already .i-already,.failed .i-failed{display:block}' +
  '.i-pending circle{stroke:#d6d6dc}.i-pending path{stroke:#6b55e0;transform-origin:32px 32px;animation:spin 1s linear infinite}' +
  '@keyframes spin{to{transform:rotate(360deg)}}' +
  '.i-done circle{fill:#e3f5ec}.i-done path{stroke:#1f9d63}.i-already circle{fill:#e8effc}.i-already path{stroke:#2f6fe0}' +
  '.i-failed circle{fill:#fdeeed}.i-failed path{stroke:#d93a31}' +
  'h1{font-size:28px;line-height:1.2;font-weight:650;margin:0 0 8px;outline:none}' +
  '.done h1{color:#146c43}.already h1{color:#1d4fa8}.failed h1{color:#a32a22}' +
  '#detail{margin:0 0 14px;color:#45454d}#note{margin:-6px 0 14px;font-size:14px;color:#6b6b75}#hint{margin:22px 0 0;font-size:13px;color:#6b6b75}' +
  'a{color:#2f6fb5}button{font:inherit;padding:8px 18px;border-radius:7px;border:1px solid #e7c48a;background:#fdf3e3;color:#8a5300;cursor:pointer}' +
  '@media (prefers-reduced-motion: reduce){.i-pending path{animation:none}}' +
  '@media (prefers-color-scheme: dark){body{background:#111113;color:#ededef}' +
  '.i-pending circle{stroke:#3a3a42}.i-pending path{stroke:#b9adff}.i-done circle{fill:#16241d}.i-done path{stroke:#3ecf8e}' +
  '.i-already circle{fill:#17203a}.i-already path{stroke:#6aa2ff}.i-failed circle{fill:#2a1718}.i-failed path{stroke:#f2665f}' +
  '.done h1{color:#7fe0b2}.already h1{color:#a9c7ff}.failed h1{color:#f59e99}#detail{color:#c2c2c8}#note{color:#93939b}#hint{color:#93939b}a{color:#63a6e9}' +
  'button{background:#2a2318;border-color:#7a5a2a;color:#f5c27a}}'

const ICONS =
  '<svg class="icon i-pending" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="22" fill="none" stroke-width="5"/><path d="M32 10a22 22 0 0 1 22 22" fill="none" stroke-width="5" stroke-linecap="round"/></svg>' +
  '<svg class="icon i-done" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="32"/><path d="M20 33l8 8 16-17" fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
  '<svg class="icon i-already" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="32"/><path d="M32 29v15M32 20v.5" fill="none" stroke-width="5" stroke-linecap="round"/></svg>' +
  '<svg class="icon i-failed" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="32"/><path d="M32 18v17M32 44v.5" fill="none" stroke-width="5" stroke-linecap="round"/></svg>'

const cspHash = (source: string) =>
  `'sha256-${createHash('sha256').update(source).digest('base64')}'`

/**
 * CSP source for the action page's one inline script (`'sha256-…'`), for a `script-src` directive
 * when no nonce is used. The script is the same for every page.
 */
export const ACTION_PAGE_SCRIPT_HASH = cspHash(SCRIPT)

/** CSP source for the action page's one inline style, for `style-src` when no nonce is used. */
export const ACTION_PAGE_STYLE_HASH = cspHash(STYLE)

/**
 * A headline, an optional one-line detail and an optional smaller secondary `note` under it, of
 * one state of {@link actionPage}.
 */
export interface ActionPageText {
  title: string
  detail?: string
  note?: string
}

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
  /** The page title and the no-script button. Default "Continue". */
  label?: string
  /** Headline while the action is sent. Default "Working…". */
  pending?: string
  /** After success, e.g. "Review started". Default "Done". */
  done?: ActionPageText
  /** When the action had been done before, e.g. "Already dismissed". Default "Already done". */
  already?: ActionPageText
  /** When the request fails. Default "Something went wrong" / "Nothing was changed.". */
  failed?: ActionPageText
  /** Shown once the action finished. Default "Click anywhere to close this tab". */
  hint?: string
  /** Text of the link back to the merge request after a failure. Default "Back to the merge request". */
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

const stateData = (state: string, text: ActionPageText) =>
  `data-${state}-title="${escapeHtml(text.title)}"${text.detail ? ` data-${state}-detail="${escapeHtml(text.detail)}"` : ''}${text.note ? ` data-${state}-note="${escapeHtml(text.note)}"` : ''}`

/**
 * A self-contained HTML page for a signed action link that GitLab opened in a new tab. On load its
 * script sends `token` with `fetch(postUrl, { method: 'POST', credentials: 'omit' })` without
 * navigating, then shows the result in one layout: a large headline with its icon and color
 * (`done` green check, `already` blue info when the answer's `result` is `already`, `failed` red
 * alert with a link back), the optional detail line, the smaller secondary note and "Click
 * anywhere to close this tab". The headline is a `role="status"` live region and takes the focus. A click anywhere but a link, Enter
 * or Escape then calls `window.close()`; if the tab is still open 250 ms later it replaces itself
 * with `returnUrl` (plus `#note_<note>`), so history keeps one entry. Without JavaScript a
 * `<noscript>` form posts the same token. Fetching the page never performs the action, so link
 * scanners and unfurlers that only GET are harmless. Inline CSS and SVG only, light and dark
 * palettes; every value is HTML-escaped. Throws when `postUrl` is neither an `http(s)` URL nor a
 * same-origin path, or when `returnUrl` is not an absolute `http(s)` URL.
 */
export function actionPage(options: ActionPageOptions): string {
  if (!isSafePostUrl(options.postUrl)) throw new Error('postUrl must be http(s) or a path')
  const back = escapeHtml(returnTarget(options.returnUrl, options.note))
  const post = escapeHtml(options.postUrl)
  const token = escapeHtml(options.token)
  const label = escapeHtml(options.label ?? 'Continue')
  const pending = escapeHtml(options.pending ?? 'Working…')
  const done = options.done ?? { title: 'Done' }
  const already = options.already ?? { title: 'Already done' }
  const failed = options.failed ?? {
    title: 'Something went wrong',
    detail: 'Nothing was changed.',
  }
  const hint = escapeHtml(options.hint ?? 'Click anywhere to close this tab')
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
<main id="act" class="pending" data-post="${post}" data-token="${token}" data-back="${back}" ${stateData('done', done)} ${stateData('already', already)} ${stateData('failed', failed)}>
${ICONS}
<h1 id="title" tabindex="-1" role="status" aria-live="polite">${pending}</h1>
<p id="detail" hidden></p>
<p id="note" hidden></p>
<p><a id="back" href="${back}" hidden>${backLabel}</a></p>
<p id="hint" hidden>${hint}</p>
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
