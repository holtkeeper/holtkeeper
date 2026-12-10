import { createHash } from 'node:crypto'

/** One message of a catalog: its English text and what a translator needs to know about it. */
export interface MessageDefinition {
  /** The English source; `{name}` marks a placeholder filled in when the message is formatted. */
  text: string
  /** Where the message appears and what it means, for translators and the admin panel. */
  note?: string
  /**
   * `false` for interface labels that stay English in every language (button and badge labels,
   * table headers, headings): never sent to a translator, stored translations of it are ignored and
   * the panel does not offer to edit it.
   */
  translate?: false
}

/** Whether `definition` is translated at all; see `MessageDefinition.translate`. */
export const isTranslatable = (definition: MessageDefinition) => definition.translate !== false

/**
 * The fixed texts one module shows to people outside the panel (merge request notes, Slack
 * messages), in English. Translations are keyed by `id` and the message key, so both must stay
 * stable; changing a message's `text` makes its translations outdated.
 */
export interface MessageCatalog<Key extends string = string> {
  /** Stable id, e.g. `review`. */
  id: string
  /** Name shown in the admin panel. */
  title: string
  messages: Readonly<Record<Key, MessageDefinition>>
  /** Words this catalog's translations keep in English, on top of `DEFAULT_TERMS`. */
  terms?: readonly string[]
}

/** Declares a catalog; the identity function that keeps the key type. */
export const defineCatalog = <Key extends string>(
  catalog: MessageCatalog<Key>,
): MessageCatalog<Key> => catalog

/**
 * Terms every translation keeps in English, as written: product and forge words people know in
 * English and the labels the bot prints untranslated next to messages (severities, `Package`,
 * `Kind`).
 */
export const DEFAULT_TERMS: readonly string[] = [
  'Holtkeeper',
  'merge request',
  'MR',
  'Severity',
  'Critical',
  'Major',
  'Minor',
  'Info',
  'Package',
  'Kind',
]

const escapeRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `term` occurs in `text` as a whole word, ignoring case. */
const containsTerm = (text: string, term: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(term)}(?![\\p{L}\\p{N}_])`, 'iu').test(text)

/** The terms of `terms` that `text` uses, deduplicated and sorted. */
export const termsIn = (text: string, terms: readonly string[]): string[] =>
  [...new Set(terms.map((term) => term.trim()).filter(Boolean))]
    .filter((term) => containsTerm(text, term))
    .toSorted()

/**
 * The fingerprint a translation is stored with: changes when the English text changes or when the
 * terms it must keep in English change, and only then. A stored translation whose fingerprint
 * differs from the current one is outdated.
 */
export function sourceHash(text: string, terms: readonly string[]): string {
  return createHash('sha256')
    .update(text)
    .update('\u0000')
    .update(termsIn(text, terms).join('\u0000'))
    .digest('hex')
    .slice(0, 16)
}

const PLACEHOLDER = /\{([A-Za-z][\w]*)\}/g

/** One `{name, plural, one {…} other {…}}` block of a message, with its forms by category. */
export interface PluralBlock {
  name: string
  start: number
  end: number
  forms: Record<string, string>
}

const PLURAL_START = /\{([A-Za-z]\w*),\s*plural,/g

/** The text between the brace at `open` and its matching closing brace, or `undefined`. */
const balanced = (text: string, open: number): number | undefined => {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return undefined
}

/**
 * The plural blocks of `text` in order: ICU-style `{count, plural, one {# file} other {# files}}`,
 * where each form is a plural category of `Intl.PluralRules` (`zero`, `one`, `two`, `few`,
 * `many`, `other`) or an exact value such as `=0`, and `#` stands for the formatted number.
 */
export function pluralBlocksOf(text: string): PluralBlock[] {
  const blocks: PluralBlock[] = []
  for (const match of text.matchAll(PLURAL_START)) {
    const start = match.index
    if (blocks.some((block) => start > block.start && start < block.end)) continue
    const end = balanced(text, start)
    if (end === undefined) continue
    const forms: Record<string, string> = {}
    let index = start + match[0].length
    while (index < end) {
      const rest = text.slice(index, end)
      const head = /^\s*(=\d+|[a-z]+)\s*\{/.exec(rest)
      if (!head?.[1]) break
      const open = index + head[0].length - 1
      const close = balanced(text, open)
      if (close === undefined || close > end) break
      forms[head[1]] = text.slice(open + 1, close)
      index = close + 1
    }
    blocks.push({ name: match[1] ?? '', start, end: end + 1, forms })
  }
  return blocks
}

/** Placeholder names of `text` in order of appearance, repeats included; plural blocks count once. */
export const placeholdersOf = (text: string): string[] => {
  const blocks = pluralBlocksOf(text)
  let plain = text
  for (const block of blocks.toReversed())
    plain = `${plain.slice(0, block.start)}{${block.name}}${plain.slice(block.end)}`
  return [...plain.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '')
}

const pluralRules = new Map<string, Intl.PluralRules>()
const numberFormats = new Map<string, Intl.NumberFormat>()

const cached = <T>(map: Map<string, T>, locale: string, make: (locale: string) => T): T => {
  let value = map.get(locale)
  if (!value) {
    try {
      value = make(locale)
    } catch {
      value = make('en')
    }
    map.set(locale, value)
  }
  return value
}

/** `value` as `locale` writes numbers (`1,120` in English, `1 120` in Russian); strings stay. */
export const formatNumber = (value: string | number, locale = 'en'): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? cached(numberFormats, locale, (each) => new Intl.NumberFormat(each)).format(value)
    : String(value)

/** The plural category of `count` in `locale`, e.g. `few` for 3 in Russian. */
export const pluralCategory = (count: number, locale = 'en'): string =>
  cached(pluralRules, locale, (each) => new Intl.PluralRules(each)).select(count)

/** The plural categories `locale` distinguishes for whole numbers, e.g. `one, few, many, other`. */
export const pluralCategoriesOf = (locale: string): string[] => [
  ...cached(pluralRules, locale, (each) => new Intl.PluralRules(each)).resolvedOptions()
    .pluralCategories,
]

/**
 * `text` with every `{name}` that `params` has replaced by its value (numbers formatted for
 * `locale`) and every plural block resolved to the form `Intl.PluralRules(locale)` picks for the
 * number (an exact `=n` form first, `other` as the fallback), its `#` replaced by the number.
 * Unknown placeholders stay.
 */
export function formatMessage(
  text: string,
  params: Readonly<Record<string, string | number>> = {},
  locale = 'en',
): string {
  const blocks = pluralBlocksOf(text)
  let resolved = text
  for (const block of blocks.toReversed()) {
    const raw = Object.hasOwn(params, block.name) ? params[block.name] : undefined
    const count = typeof raw === 'number' ? raw : raw === undefined ? Number.NaN : Number(raw)
    if (!Number.isFinite(count)) continue
    const form =
      block.forms[`=${count}`] ?? block.forms[pluralCategory(count, locale)] ?? block.forms.other
    if (form === undefined) continue
    const filled = form.replaceAll('#', formatNumber(count, locale))
    resolved = `${resolved.slice(0, block.start)}${filled}${resolved.slice(block.end)}`
  }
  return resolved.replaceAll(PLACEHOLDER, (whole, name: string) =>
    Object.hasOwn(params, name) ? formatNumber(params[name] ?? '', locale) : whole,
  )
}
