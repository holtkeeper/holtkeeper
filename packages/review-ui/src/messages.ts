import { createHash } from 'node:crypto'

/**
 * Every fixed text the review bot posts, in English, keyed by a stable id. `{name}` marks a
 * placeholder the caller fills with {@link format}. Keys never change meaning; a changed text
 * changes {@link CATALOG_VERSION}.
 */
export const MESSAGES = {
  'autoReviewOff.repository': 'Automatic review is off for this repository.',
  'autoReviewOff.personal': 'Automatic review is off for your merge requests (your preference).',
  'autoReviewOff.thisMr': 'Automatic review is off for this merge request.',
  'request.anyone': 'Anyone can start one:',
  'request.button': 'Press Start review above.',
  'request.mention': 'or write {command} in a comment',

  'review.started':
    'Review started at {time} from the button in this comment. Findings appear as threads on the diff.',
  'review.canceled':
    "Review canceled at {time}. New commits won't start a review here; Start review brings it back.",
  'review.statusAlt': 'Review status',

  'finding.dismissed': 'Dismissed via link.',
  'finding.suggestionWaiting': 'A suggestion to adjust {rule} is waiting for maintainers.',
  'finding.fixed': 'Fixed in {sha}.',
  'finding.suggestionsAbout':
    '{count} of them about {file}. The count is drawn when the page loads.',

  'noRules.title': 'No review rules for this repository',
  'noRules.body':
    'Holtkeeper reviewed with general practices and AGENTS.md only. Add a REVIEW.md to the repository, or write one in Holtkeeper without a commit.',

  'rules.heading': 'Rules used',
  'rules.virtual': 'virtual, edited in Holtkeeper',
  'rules.nested': 'nested, for touched files',
  'rules.context': 'context',
  'rules.linked': 'Linked:',
  'rules.linkedSource': 'from another repository',
  'rules.countOne': '1 rule',
  'rules.countMany': '{count} rules',

  'summary.timeToReview': '~{minutes} min to review',
  'summary.linesToRead': '{lines} lines to read in {files} files',
  'summary.linesLeftOut': '{lines} lines left out: {what}',
  'summary.areaTime': '{minutes} min · {files} files',
  'summary.whatItDoes': 'What this MR does',
  'summary.whereTimeGoes': 'Where the time goes',
  'summary.readOrder': 'Read in this order',
  'summary.worthHumanLook': 'Worth a human look',
  'summary.outsideCode': 'Changes outside code',
  'summary.howEstimate': 'How the estimate is made',
  'summary.howEstimateBody':
    'Lines a person has to read (generated files, lockfiles and snapshots left out), how many places they are spread over, new files versus edits, and how unusual the code is for this repository. Calibrated on how long reviews in this repository took. Bands: Quick under 10 min, Medium 10–30, Long 30–60, Split it over 60.',
  'band.quick': 'Quick',
  'band.medium': 'Medium',
  'band.long': 'Long',
  'band.split': 'Split it',
  'hint.lookClosely': 'look closely',
  'hint.newCode': 'new code',
  'hint.skim': 'skim',

  'mcp.statsTitle': 'This review asked Holtkeeper {count} times. Your coding agent can too.',
  'mcp.statsBody':
    'While reviewing, the agents used the same MCP tools you can connect to Claude Code, Cursor or Copilot:',
  'mcp.example': 'For example: {example}',
  'mcp.noStats':
    "Your coding agent can ask Holtkeeper too. Connect the MCP server and Claude Code, Cursor or Copilot get your organization's packages, their docs and usage, and vulnerability data while you write code.",
  'mcp.compact':
    'Holtkeeper can answer your coding agent too: packages, docs, usage, vulnerabilities.',
  'mcp.whyShown':
    'Shown because you have no Holtkeeper MCP token in use. Turn reviews off for your MRs in {preferences}.',

  'thread.dismissNote':
    "Want to explain why? Reply in this thread: Holtkeeper won't answer here, so the thread stays yours, but your words are used when it suggests REVIEW.md changes. Need the bot? Mention {bot}.",

  'button.editReviewMd': 'Edit REVIEW.md',
  'button.repoSettings': 'Repository settings',
  'button.myPreferences': 'My review preferences',
  'button.myPreferencesShort': 'My preferences',
  'button.changePreference': 'Change my preference',
  'button.liveProgress': 'Live progress',
  'button.noAutoReview': 'No auto-review for this MR',
  'button.cancelReview': 'Cancel review',
  'button.startReview': 'Start review',
  'button.dismiss': 'Not relevant, dismiss',
  'button.viewSuggestions': 'View suggestions',
  'button.waitingCount': '{count} waiting',
  'button.imageCheckSettings': 'Image check settings',
  'button.writeReviewMd': 'Write REVIEW.md in Holtkeeper',
  'button.howToWrite': 'How to write one',
  'button.connectMcp': 'Connect MCP',
  'button.setupMcp': 'Set up MCP in 2 minutes',

  'hint.cancelReview':
    "Stops the agents now; new commits won't start a review. Start review brings it back.",
  'hint.dismiss': 'Resolves the thread and suggests a REVIEW.md change to maintainers.',
  'hint.imageCheck': 'Size limits, formats, or turn the check off for this repository.',

  'action.reviewStarted': '✓ Review started',
  'action.dismissed': '✓ Dismissed',
  'action.autoReviewOff': '✓ Automatic review off for this MR',
  'action.failed': 'Something went wrong. Nothing was changed.',
  'action.back': 'Back to the merge request',
} as const

/** Stable id of one bot text. */
export type MessageKey = keyof typeof MESSAGES

/** A full set of bot texts in one language. */
export type Catalog = Readonly<Record<MessageKey, string>>

/** Translated texts by key, as a translation model returns and the server stores them. */
export type Translations = Record<MessageKey, string>

type PlaceholdersOf<S extends string> = S extends `${string}{${infer Name}}${infer Rest}`
  ? Name | PlaceholdersOf<Rest>
  : never

/** Placeholder names of the English text of `K`. */
export type MessageParams<K extends MessageKey> = Record<
  PlaceholdersOf<(typeof MESSAGES)[K]>,
  string | number
>

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g

const isMessageKey = (key: string): key is MessageKey => Object.hasOwn(MESSAGES, key)

const KEYS = Object.keys(MESSAGES).filter(isMessageKey)

/**
 * Hash of every English text and its key (12 hex characters). It changes whenever a text is added,
 * removed or reworded, so stored translations keyed by it go stale on their own.
 */
export const CATALOG_VERSION = createHash('sha256')
  .update(JSON.stringify(KEYS.map((key) => [key, MESSAGES[key]])))
  .digest('hex')
  .slice(0, 12)

/**
 * Text of `key` in `catalog` with each `{name}` replaced by `params[name]`. Placeholders without a
 * value stay as written; values are inserted once and never expanded again. Escapes nothing:
 * callers escape for markdown or SVG.
 */
export function format<K extends MessageKey>(
  catalog: Catalog,
  key: K,
  ...params: [PlaceholdersOf<(typeof MESSAGES)[K]>] extends [never] ? [] : [MessageParams<K>]
): string {
  const values: Readonly<Record<string, string | number>> = params[0] ?? {}
  return catalog[key].replace(PLACEHOLDER, (whole, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : whole,
  )
}

const placeholders = (text: string) => Array.from(text.matchAll(PLACEHOLDER), (m) => m[1] ?? '')

/** Result of {@link validateTranslation}. */
export type TranslationCheck =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'not-a-string' }
  | { ok: false; reason: 'placeholders'; missing: string[]; added: string[] }

/**
 * Accepts `translated` only when it is a non-empty string with exactly the placeholders of
 * `source`, each as many times: none lost, renamed or added. Order may differ.
 */
export function validateTranslation(source: string, translated: unknown): TranslationCheck {
  if (typeof translated !== 'string') return { ok: false, reason: 'not-a-string' }
  if (!translated.trim()) return { ok: false, reason: 'empty' }
  const want = placeholders(source)
  const got = placeholders(translated)
  const missing = [...want]
  const added: string[] = []
  for (const name of got) {
    const at = missing.indexOf(name)
    if (at === -1) added.push(name)
    else missing.splice(at, 1)
  }
  if (missing.length || added.length) return { ok: false, reason: 'placeholders', missing, added }
  return { ok: true }
}

const normalizeLang = (lang: string) => lang.trim().replace(/\s+/g, ' ').toLowerCase()

const isEnglish = (lang: string) => {
  const l = normalizeLang(lang)
  return l === '' || l === 'en' || l === 'english' || l.startsWith('en-') || l.startsWith('en_')
}

/**
 * Cache key for the stored translation of the catalog into `lang` (a language name or code, case
 * and spacing ignored). Includes {@link CATALOG_VERSION}, so any change to the English texts misses
 * the cache.
 */
export function translationCacheKey(lang: string): string {
  return `review-messages:${CATALOG_VERSION}:${encodeURIComponent(normalizeLang(lang))}`
}

/**
 * The full catalog for `lang`: the English texts for English (or an empty language), otherwise
 * each key from `stored` that passes {@link validateTranslation}, falling back to English for
 * missing, invalid or unknown-shaped entries. Unknown keys in `stored` are ignored.
 */
export function resolveMessages(
  lang: string,
  stored?: Partial<Translations> | Readonly<Record<string, unknown>>,
): Catalog {
  const catalog = { ...MESSAGES } as Record<MessageKey, string>
  if (isEnglish(lang) || !stored) return catalog
  const given = stored as Readonly<Record<string, unknown>>
  for (const key of KEYS) {
    if (!Object.hasOwn(given, key)) continue
    const value = given[key]
    if (typeof value === 'string' && validateTranslation(MESSAGES[key], value).ok) {
      catalog[key] = value
    }
  }
  return catalog
}

/**
 * Prompt for a fast model that translates the whole catalog into `lang`: instructions followed by
 * the English texts as a JSON object. The expected answer is one JSON object with the same keys;
 * run each value through {@link validateTranslation} (or {@link resolveMessages}) before use.
 */
export function translationPrompt(lang: string): string {
  return [
    `Translate the interface texts of Holtkeeper, a code review bot that comments on GitLab merge requests, into ${JSON.stringify(lang.trim())}.`,
    'Answer with one JSON object only: the same keys, each value translated. No commentary, no code fences.',
    'Keep every placeholder in curly braces, such as {count} or {time}, exactly as written: do not translate, rename, drop or add any.',
    'Keep product, tool and file names as they are: Holtkeeper, REVIEW.md, AGENTS.md, MCP, GitLab, Claude Code, Cursor, Copilot.',
    'Use a short, plain interface tone: button labels stay as brief as the English. Keep symbols such as ✓, ~, · and – as they are.',
    '',
    JSON.stringify(MESSAGES, null, 2),
  ].join('\n')
}
