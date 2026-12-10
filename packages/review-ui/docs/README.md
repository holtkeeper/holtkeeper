# @holtkeeper/review-ui

Pure building blocks for the review bot's merge request comments: signed action links behind
comment buttons, the SVG images those buttons and status lines are drawn with, and the estimate of
how long a person needs to review a merge request, and the catalog of bot texts with its
translation helpers. No I/O, no store, no routes: the server wires
them up.

## Signed action links

GitLab strips forms and scripts from comments, so a button is an image inside a link to
`/act/<token>`. The token proves the link came from Holtkeeper without a sign-in.

| Export                                              | Guarantee                                                                                                                                                                                                                                                         |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signAction(secret, payload)`                       | URL-safe `base64url(canonical JSON).base64url(HMAC-SHA256)`. Same inputs, same token. Throws on an empty secret, unknown action or a payload too large for a link.                                                                                                |
| `verifyAction(secret, token, now, opts?)`           | `{ ok: true, payload }` or `{ ok: false, reason }` with `oversized`, `malformed`, `bad-signature`, `unknown-action`, `expired`, `not-yet-valid`. Constant-time signature compare; non-canonical JSON is refused. Lifetime 30 days (`maxAgeMs`), 5 min clock skew. |
| `actionPage(options)`                               | Self-contained HTML for the tab GitLab opens. See below. A GET never acts, so link scanners and unfurlers are harmless. All values escaped; `postUrl` must be `http(s)` or a `/path`, `returnUrl` an absolute `http(s)` URL.                                      |
| `ACTION_PAGE_SCRIPT_HASH`, `ACTION_PAGE_STYLE_HASH` | `'sha256-…'` of the page's inline script and style, for `script-src` / `style-src` when no nonce is used. The script is the same for every page; values travel in `data-` attributes.                                                                             |

`actionPage({ token, postUrl, returnUrl, note?, label?, pending?, done?, already?, failed?, hint?, backLabel?, lang?, nonce? })`
(`done`, `already` and `failed` are `ActionPageText { title, detail?, note? }`; `note` is a smaller
secondary line under the detail, such as the dismiss page's word on replying in the thread):
GitLab opens external links in a new tab, so the page does not navigate. It shows a large headline
with an icon (a spinner while `pending`) in an opaque card that follows the light or dark system
theme; the headline has `role="status"` and `aria-live="polite"` and takes the focus when the state
changes. Its script sends `fetch(postUrl, { method: 'POST', credentials: 'omit', body: token=<token> })`
and reads the JSON answer: `result: 'already'` shows the `already` state (for example "A review is
already running"), anything else the `done` state with its detail ("Review started" / "Findings appear
as threads on the diff."); a failed, non-2xx or non-JSON answer shows `failed` with a link back to the
merge request. Under the result `hint` says "Click anywhere to close this tab": a click anywhere but on
a link, Enter or Escape calls `window.close()`, and if the tab is still open 250 ms later it does
`location.replace(returnUrl#note_<note>)`, so history keeps one entry. Inline CSS and SVG only. Without
JavaScript a `<noscript>` form posts the same `token` field.

Payload: `{ forge, repo, mr, note?, action, finding?, issuedAt }` with `action` one of `ACTIONS`: `review`,
`dismiss`, `cancel` (No auto-review for this MR), `stop` (Cancel review), `resume` (the red Auto-review off for this MR button, which turns it back on),
`unapprove` and `hide-banner`;
`issuedAt` and `now` in milliseconds since the epoch. Making an action idempotent (once per head
commit) is the caller's job.

## SVG badges

Every renderer returns a standalone SVG document string with `role="img"`, `aria-label`, a
`<title>`, and light and dark palettes switched by `@media (prefers-color-scheme: dark)` in an
embedded `<style>` (GitLab shows external SVG as `<img>`, which keeps that style). All text is
XML-escaped; the same input gives the same string. Labels are always English; hints and card text are
whatever the caller passes (the server passes the review language for card text and English button
hints; the step panel of older notes and the live status are always English). Every box is opaque and bordered
in both palettes, so badges read on GitLab's light and dark comment backgrounds whatever the system
theme says (tests check the borders against `#ffffff` and `#1f1e24` and labels at 4.5:1).

Widths of Cyrillic text come from the Latin letter of the same shape (`textWidth`). `wrapText(text,
maxWidth, style)` and `wrapRuns(runs, maxWidth, size)` (`TextRun { text, weight?, mono? }`) break text
into lines for the badges that wrap; `PANEL_WIDTH` (640) is the width of panels and cards.

An SVG shown through `<img>` cannot load web fonts, so text is set in `BADGE_FONT`, the system UI
stack GitLab users have (`-apple-system`, `BlinkMacSystemFont`, `Segoe UI`, `Roboto`,
`Helvetica Neue`, `Arial`, `Noto Sans`), and monospaced text in `BADGE_MONO_FONT`. Widths come
from `textWidth`: per character and weight (400, 500, 600, 700) the wider advance of San Francisco
and Arial over 11–13 px, as CoreText measures them (Arial has no 500, so 500 is checked against its
400 and 600 against its bold). For Latin text that is never narrower than either font and only 2–3%
wider than the wider one, so boxes hug their labels without clipping; accented letters measure as
their base letter, other scripts get a generous estimate.

Every button (`buttonBadge`, `countButtonBadge`) shares `BUTTON_GEOMETRY`: 28 px tall, 7 px corner
radius, 11 px padding on both sides, a 14 px icon and a 7 px gap before the 12.5 px medium label.
`buttonWidth(label)` is the resulting width: padding + icon + gap + label + padding, rounded up.

The badges of a summary's three badge lines (`statusBadge`, `timeBadge`, `countChipBadge`) share
`ROW_GEOMETRY`: 30 px tall, 8 px corner radius, a 1 px border, a 4.5 px dot (the time badge's clock
is 5.5 px) centered 16 px from the left edge, the 600-weight 12.5 px label from 29 px on a 19.5 px
baseline and 12 px right padding. The time badge and count chips use one neutral box (light
`#ffffff`/`#c4c4cc`, dark `#26262c`/`#4a4a53`); the status badge keeps its state palette. Texts keep
4.5:1 against their box and borders at least 1.5:1 against `#ffffff` and `#1f1e24`.

| Export                                                                             | Draws                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buttonBadge({ label, icon, tone? })`                                              | 28 px pill button; `tone` `default`, `accent` (amber), `danger`, `soft` (calm blue tint, Dismiss), `violet` (MCP, auto-approve), `success` (green chip), `muted` (state chip) or `off` (soft red tint for a switch that is off and turns back on when clicked); icons in `BUTTON_ICONS`.                                                                                                                                                                               |
| `hintButtonBadge({ label, icon, tone?, hint, maxWidth? })`                         | The button with its hint as plain dim text beside it (no box), wrapped within `maxWidth` (default 420), as one image; the aria label is "label: hint". Kept for notes of older versions: new notes put the hint right after the button as text.                                                                                                                                                                                                                        |
| `chipBadge({ label, tone })`                                                       | A 22 px state or tag chip, drawn unlike a button: a pill with a colored dot and a 600-weight label, no icon; `ChipTone` `neutral`, `red`, `amber`, `green`, `violet`, `blue` or `off` (dashed border).                                                                                                                                                                                                                                                                 |
| `stepsBadge({ steps, left?, width?, words?, title? })`                             | The step panel of notes posted by older versions (new notes show the steps as a text line): five equal boxes (`StepState` `done` ✓, `running` ●, `pending` ○, `failed` ✕, `canceled` ■ in its own amber tint, `skipped` struck through); the running box adds its detail ("2 of 5 parts") and `left` ("~6 min left") as wrapped lines; every label sits on the same top line; `words` and `title` set the aria label ("Review steps: …"; the server keeps it English). |
| `cardBadge({ tone, icon, lead, title?, body?, chips?, note?, button?, width? })`   | A card (`CardTone` `violet` for the auto-approve banner and the MCP card with tool chips, `amber` for "no review rules"): bold lead (with `title` on a line of its own), wrapped body with `code` spans in mono, `name ×count` chips, a muted note and a button drawn inside in the card's tone on a row of its own at the left; the aria label is the whole text.                                                                                                     |
| `bannerBadge({ tone, icon, text, strong?, note?, action, width? })`                | A compact card with the action right-aligned ("Set up MCP ›"): the text (bold with `strong`) and an optional dim note cut to one line. The compact MCP banner of the started note, the progress note and the first summary.                                                                                                                                                                                                                                            |
| `splitBadge({ rows, width? })`                                                     | "Where the time goes" of summaries posted by older versions: a stacked bar with one colored segment per row (sized by minutes) and a legend in four columns (name, `12 min · 3 files`); the aria label lists the rows.                                                                                                                                                                                                                                                 |
| `countButtonBadge({ label, count, countLabel?, icon? })`                           | Button with an amber count pill ("View suggestions" + "7 waiting") 8 px after the label and 8 px before the edge. Pill padding `PILL_PADDING` on both sides; `countButtonLayout` gives its geometry.                                                                                                                                                                                                                                                                   |
| `statusBadge({ state, agentsRunning, agentsTotal, elapsedMs, findings, images? })` | Review status line: state dot (with a halo while running), agents, elapsed time, findings, chevron in a fixed slot at the end. Empty segments are left out. `starting` is the state before the job reports any progress.                                                                                                                                                                                                                                               |
| `timeBadge({ minutes, band })`                                                     | "~25 min to review" with a four-step meter filled up to the band and the band name, drawn with `ROW_GEOMETRY` like the live status above it, on its own line of the summary.                                                                                                                                                                                                                                                                                           |
| `countChipBadge({ label, count, tone })`                                           | A thin counter chip ("● Must fix 3", `CounterTone`, zeros `neutral`) drawn with `ROW_GEOMETRY` and sized to its text, for the summary's counter line under the time badge.                                                                                                                                                                                                                                                                                             |
| `releaseBadge({ label, version, counts, status, ok })`                             | 34 px release overview summary: a tag icon, "Suggested" and the version in mono, the counts muted and the review status in a pill (green when `ok`, amber otherwise).                                                                                                                                                                                                                                                                                                  |
| `countersBadge({ counters, width? })`                                              | Counter cards (`{ label, count, tone }`, `CounterTone` `red`, `amber`, `green`, `violet` or `neutral` for zeros; `count` may be a string such as `1.8 MB → ~200 kB`, drawn smaller when long), 46 px tall, the cards always sharing the full width; the aria label lists them. The image finding's Size / Dimensions / Format cards and the counters of summaries posted by older versions.                                                                            |

`formatElapsed` and `formatMinutes` give the texts the badges use; `escapeXml`, `textWidth` and the
font stacks are exported for callers that draw their own SVG.

## Review time estimate

`estimateReview({ files, history? })` returns `{ minutes, band, readableLines, excludedLines, files,
excludedFiles, areas, order }`. It is deterministic and never below 2 minutes.

`classifyFile` sorts each file into:

- **excluded** (not read): binary files, lockfiles (npm, pnpm, yarn, bun, Go, Cargo, Ruby, Python,
  ...), snapshots (`__snapshots__/`, `.snap`), generated code (`generated/`, `*.gen.*`, `*.pb.go`),
  `dist/`, minified files, `vendor/` and `node_modules/`;
- **tests**, **config** (manifests, CI, tool configs, dotfiles), **styles**, **docs**, and
  everything else as **code**.

The model:

1. Lines per file are additions plus deletions at 0.4 weight; additions in new files count 1.25×;
   deleted files count 0.1× per line.
2. Minutes per line by kind (`MINUTES_PER_LINE`): code 0.07, tests and config 0.03, styles 0.025,
   docs 0.02.
3. Spread: +0.5 min per readable file after the first, +1 min per directory after the first.
4. With `history.medianMinutesPerReadableLine`, the result is the mean of the model and
   `readableLines × median + spread`.
5. Rounded, at least 2 minutes. Bands (`bandFor`): Quick under 10, Medium 10–30, Long 30–60,
   Split over 60.

`areas` gives minutes and file count per readable kind, largest first; each is rounded on its own
(at least 1), so they need not add up to `minutes`. `order` lists readable files: code, then
styles, docs, config and tests, each by weighted size. Up to three of the largest edits to existing
code (a quarter of them, at least one, of 10+ weighted lines) are `look-closely`, other new code
files `new-code`, the rest `skim`. Each `ReadingStep` also carries its `kind`, its share of the review time in `minutes` (two decimals, scaled like the total) and `isNew` / `isDeleted`.

## Bot texts and translations

`MESSAGES` holds every fixed text the bot posts (notes, headings, summary labels, MCP banner,
button labels, action page states), in English, under stable keys such as `button.startReview` or
`review.started`. `{name}` marks a placeholder (`{count}`, `{time}`, `{sha}`, ...). This package
makes no AI calls. The server does not use this catalog: the texts it posts come from
`reviewMessageCatalog` of `@holtkeeper/review`, where buttons, badges, table headers and headings
are marked to stay English.

| Export                              | Guarantee                                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CATALOG_VERSION`                   | 12 hex characters hashed from every key and English text; changes when any text does.                                                                            |
| `format(catalog, key, params)`      | Text with placeholders filled; `params` is typed from the English text. Missing values leave the placeholder; inserted values are not expanded. Escapes nothing. |
| `translationPrompt(lang)`           | Instructions for a fast model plus the English texts as JSON: answer one JSON object, keep placeholders and product names, short UI tone.                        |
| `validateTranslation(source, text)` | `{ ok: true }` only for a non-empty string with exactly the source's placeholders (order free); otherwise `empty`, `not-a-string` or `placeholders` with lists.  |
| `translationCacheKey(lang)`         | Storage key for a translation; includes `CATALOG_VERSION`, so edited English texts miss the cache. Case and spacing of `lang` are ignored.                       |
| `resolveMessages(lang, stored?)`    | Full `Catalog`: English for English (`en`, `en-*`, `English`), otherwise each valid stored text with English for missing or invalid keys.                        |

Types: `MessageKey`, `Catalog` (all keys), `Translations` (`Record<MessageKey, string>`),
`MessageParams<K>`, `TranslationCheck`. Callers escape the result for markdown or SVG (`escapeXml`).
