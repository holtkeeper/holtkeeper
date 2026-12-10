import type {
  MergeRequestReviewMode,
  PageDirectiveView,
  PageSuggestionView,
  RepoReviewSettings,
  ReviewAssetsView,
  ReviewRulesConventions,
} from '@holtkeeper/api'
import { countRules } from '@holtkeeper/rules'

import { plural } from './format.ts'

/** The review mode a form or a stored value describes; `offer` only matters with `requested`. */
export interface ReviewModeChoice {
  mode: MergeRequestReviewMode
  offer?: boolean | undefined
}

/** One of the three ways a repository can treat its merge requests. */
export type ReviewModeColumn = 'automatic' | 'offer' | 'asked'

/** The column of `choice`: `requested` without an offer is "Ask only". */
export const reviewModeColumn = (choice: ReviewModeChoice): ReviewModeColumn =>
  choice.mode === 'automatic' ? 'automatic' : choice.offer === false ? 'asked' : 'offer'

const modeLabels: Record<ReviewModeColumn, string> = {
  automatic: 'Automatic',
  offer: 'Only when asked · offer',
  asked: 'Only when asked',
}

/** How a `mergeRequests.review` mode reads in the panel. */
export const reviewModeLabel = (choice: ReviewModeChoice): string =>
  modeLabels[reviewModeColumn(choice)]

/** One row of "What happens on a merge request": the event and what each mode does. */
export interface ReviewModeRow {
  event: string
  outcome: Record<ReviewModeColumn, string>
}

/** The columns of the table, in display order, with their headings. */
export const reviewModeColumns: readonly { id: ReviewModeColumn; label: string }[] = [
  { id: 'automatic', label: 'Automatic' },
  { id: 'offer', label: 'Ask + offer' },
  { id: 'asked', label: 'Ask only' },
]

/** What each mode does on the events of a merge request, as the Automatic review tab shows it. */
export const reviewModeTable: readonly ReviewModeRow[] = [
  { event: 'New MR', outcome: { automatic: 'Review', offer: 'Offer', asked: 'Nothing' } },
  { event: 'New push', outcome: { automatic: 'Review', offer: 'Nothing', asked: 'Nothing' } },
  { event: 'Someone asks', outcome: { automatic: 'Review', offer: 'Review', asked: 'Review' } },
  {
    event: 'Pushes after that',
    outcome: { automatic: 'Review', offer: 'Ask again', asked: 'Ask again' },
  },
]

/**
 * The comment Holtkeeper posts on a new merge request when it only offers reviews, as Markdown in
 * the bot's own words; the Start review button follows it.
 */
export function offerCommentOf(input: { reason?: string; bot?: string }): string {
  const reason = input.reason?.trim()
  const bot = input.bot ? `@${input.bot}` : 'Holtkeeper'
  return [
    `**Automatic review is off for this repository.**${reason ? ` Reason: ${reason}` : ''}`,
    `Anyone can start one: press Start review, mention ${bot} in a comment or write \`/holtkeeper review\`.`,
  ].join('\n\n')
}

/** Where a repository's review mode comes from, in one line. */
export function reviewSourceText(view: Pick<RepoReviewSettings, 'source' | 'pattern'>): string {
  if (view.source === 'repository') return 'Set for this repository'
  if (view.source === 'inherited')
    return view.pattern ? `Inherited from ${view.pattern}` : 'Inherited'
  return 'Default'
}

/** Where a suggestion comes from: "from 3 dismissed findings in !471, !476"; never names people. */
export function suggestionSourceText(
  item: Pick<PageSuggestionView, 'count' | 'origin' | 'mergeRequests'>,
): string {
  const source =
    item.origin === 'dismissal'
      ? `from ${plural(item.count, 'dismissed finding')}`
      : item.origin === 'downvote'
        ? `from ${plural(item.count, 'down-voted finding')}`
        : 'from the rule miner'
  const refs = item.mergeRequests.map((id) => `!${id}`).join(', ')
  return refs ? `${source} in ${refs}` : source
}

const statusTexts: Record<Exclude<PageDirectiveView['status'], 'ok' | 'missing'>, string> = {
  unreadable: 'Could not be read; the bot skips it for now',
  forbidden: 'You cannot read this repository; the bot still does',
  'other-forge': 'Not on this forge',
  'unknown-repo': 'Repository unknown',
  cycle: 'Already included above (cycle)',
  'too-deep': 'Included too deep: pages nest 3 levels at most',
}

/** Why an include card is in the warning tone, in words; `undefined` for a readable include. */
export function includeStatusText(
  status: PageDirectiveView['status'],
  branch?: string,
): string | undefined {
  if (status === 'ok') return undefined
  if (status === 'missing') return branch ? `File not found on ${branch}` : 'File not found'
  return statusTexts[status]
}

/** The start of a previewed file (its first `lines` lines) and how many rules come after it. */
export function previewSlice(text: string, lines = 40): { shown: string; moreRules: number } {
  const all = text.split('\n')
  if (all.length <= lines) return { shown: text, moreRules: 0 }
  const shown = all.slice(0, lines).join('\n')
  return { shown, moreRules: Math.max(countRules(text) - countRules(shown), 0) }
}

/** Words for whether push rules fed the commit conventions. */
export function pushRulesLabel(status: ReviewRulesConventions['pushRules']): string {
  if (status === 'read') return 'Push rules read from the forge'
  if (status === 'none') return 'No push rules set'
  if (status === 'denied') return 'Token cannot read push rules: needs Maintainer'
  return 'Push rules not checked'
}

/** The editable fields of the image checks form; numbers stay text until saved. */
export interface AssetsForm {
  enabled: boolean
  ignore: string[]
  oversized: { enabled: boolean; warnKb: string; errorKb: string }
  dimensions: { enabled: boolean; maxPx: string }
  legacyFormat: { enabled: boolean; minSavingPct: string; minBytes: string }
  couldBeSvg: { enabled: boolean }
}

/** The form for a stored value. */
export const assetsFormOf = (value: ReviewAssetsView): AssetsForm => ({
  enabled: value.enabled,
  ignore: [...value.ignore],
  oversized: {
    enabled: value.oversized.enabled,
    warnKb: String(value.oversized.warnKb),
    errorKb: String(value.oversized.errorKb),
  },
  dimensions: { enabled: value.dimensions.enabled, maxPx: String(value.dimensions.maxPx) },
  legacyFormat: {
    enabled: value.legacyFormat.enabled,
    minSavingPct: String(value.legacyFormat.minSavingPct),
    minBytes: String(value.legacyFormat.minBytes),
  },
  couldBeSvg: { enabled: value.couldBeSvg.enabled },
})

const whole = (text: string, min: number, max: number): number | undefined => {
  const value = Number(text.trim())
  return text.trim() && Number.isInteger(value) && value >= min && value <= max ? value : undefined
}

/**
 * The `review.assets` value of a form, or the problems that keep it from saving, keyed by field
 * (`oversized.warnKb`), with the limits the setting enforces.
 */
export function assetsValueOf(
  form: AssetsForm,
): { value: ReviewAssetsView } | { problems: Record<string, string> } {
  const problems: Record<string, string> = {}
  const warnKb = whole(form.oversized.warnKb, 1, 100_000)
  const errorKb = whole(form.oversized.errorKb, 1, 100_000)
  const maxPx = whole(form.dimensions.maxPx, 16, 100_000)
  const pct = Number(form.legacyFormat.minSavingPct.trim())
  const minSavingPct =
    form.legacyFormat.minSavingPct.trim() && pct >= 0 && pct <= 100 ? pct : undefined
  const minBytes = whole(form.legacyFormat.minBytes, 0, 100_000_000)
  if (warnKb === undefined) problems['oversized.warnKb'] = 'A whole number from 1 to 100000'
  if (errorKb === undefined) problems['oversized.errorKb'] = 'A whole number from 1 to 100000'
  else if (warnKb !== undefined && errorKb < warnKb)
    problems['oversized.errorKb'] = 'Not below the warning size'
  if (maxPx === undefined) problems['dimensions.maxPx'] = 'A whole number from 16 to 100000'
  if (minSavingPct === undefined) problems['legacyFormat.minSavingPct'] = 'From 0 to 100'
  if (minBytes === undefined) problems['legacyFormat.minBytes'] = 'A whole number of bytes'
  if (
    warnKb === undefined ||
    errorKb === undefined ||
    maxPx === undefined ||
    minSavingPct === undefined ||
    minBytes === undefined ||
    Object.keys(problems).length
  )
    return { problems }
  return {
    value: {
      enabled: form.enabled,
      ignore: [...new Set(form.ignore.map((glob) => glob.trim()).filter(Boolean))],
      oversized: { enabled: form.oversized.enabled, warnKb, errorKb },
      dimensions: { enabled: form.dimensions.enabled, maxPx },
      legacyFormat: { enabled: form.legacyFormat.enabled, minSavingPct, minBytes },
      couldBeSvg: { enabled: form.couldBeSvg.enabled },
    },
  }
}

/** Changed paths from a free-text field: split on commas, spaces and new lines. */
export const parseFiles = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((each) => each.trim())
      .filter(Boolean),
  ),
]
