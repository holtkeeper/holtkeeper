import type {
  MergeRequestReviewMode,
  RepoReviewSettings,
  ReviewAssetsView,
  ReviewProposal,
  ReviewRulesConventions,
} from '@holtkeeper/api'

/** Areas of the hub's Rules tab, in display order; its `section` search parameter. */
export const rulesSections = [
  { id: 'page', label: 'Rules page' },
  { id: 'defaults', label: 'Holtkeeper defaults' },
  { id: 'effective', label: 'What the bot reads' },
  { id: 'assets', label: 'Image checks' },
  { id: 'commits', label: 'Commit conventions' },
  { id: 'review', label: 'Automatic review' },
  { id: 'approvals', label: 'Auto-approve' },
] as const

export type RulesSection = (typeof rulesSections)[number]['id']

/** `value` as a Rules section, the first one for anything else. */
export const pickRulesSection = (value: string | undefined): RulesSection =>
  rulesSections.find((section) => section.id === value)?.id ?? 'page'

/** How a `mergeRequests.review` mode reads in the panel; `offer: false` posts nothing unasked. */
export const reviewModeLabel = (mode: MergeRequestReviewMode, offer = true) =>
  mode === 'automatic' ? 'Automatic' : offer ? 'Offer on new MRs' : 'Only when asked'

/** The page text with `insert` on a new line after line `afterLine` (0: before the first line). */
export function insertAfterLine(text: string, afterLine: number, insert: string): string {
  const lines = text.split('\n')
  const trailing = lines.at(-1) === '' ? lines.pop() : undefined
  lines.splice(Math.min(Math.max(afterLine, 0), lines.length), 0, insert)
  return `${lines.join('\n')}${trailing === undefined ? '' : '\n'}`
}

/** Where a repository's review mode comes from, in one line. */
export function reviewSourceText(view: Pick<RepoReviewSettings, 'source' | 'pattern'>): string {
  if (view.source === 'repository') return 'Set for this repository'
  if (view.source === 'inherited')
    return view.pattern ? `Inherited from ${view.pattern}` : 'Inherited'
  return 'Default'
}

const origins: Record<ReviewProposal['origin'], string> = {
  dismissal: 'Dismissed finding',
  downvote: 'Down-voted finding',
  miner: 'Rule miner',
}

/** The label of a proposal's origin chip. */
export const proposalOriginLabel = (origin: ReviewProposal['origin']): string => origins[origin]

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
