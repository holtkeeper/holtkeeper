import type {
  MergeRequestReviewMode,
  ReactionTotals,
  RepoReviewSettings,
  ReviewAssetsView,
  ReviewDraftState,
  ReviewLinkSource,
  ReviewProposal,
  ReviewRulesConventions,
  ReviewRulesView,
} from '@holtkeeper/api'

/** Areas of the hub's Rules tab, in display order; its `section` search parameter. */
export const rulesSections = [
  { id: 'review-md', label: 'REVIEW.md' },
  { id: 'sources', label: 'Other sources' },
  { id: 'links', label: 'Linked files' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'assets', label: 'Image checks' },
  { id: 'commits', label: 'Commit conventions' },
  { id: 'review', label: 'Automatic review' },
] as const

export type RulesSection = (typeof rulesSections)[number]['id']

/** `value` as a Rules section, the first one for anything else. */
export const pickRulesSection = (value: string | undefined): RulesSection =>
  rulesSections.find((section) => section.id === value)?.id ?? 'review-md'

/** How a `mergeRequests.review` mode reads in the panel. */
export const reviewModeLabel = (mode: MergeRequestReviewMode) =>
  mode === 'automatic' ? 'Automatic' : mode === 'requested' ? 'Only when requested' : 'Silent'

/** Where a repository's review mode comes from, in one line. */
export function reviewSourceText(view: Pick<RepoReviewSettings, 'source' | 'pattern'>): string {
  if (view.source === 'repository') return 'Set for this repository'
  if (view.source === 'inherited')
    return view.pattern ? `Inherited from ${view.pattern}` : 'Inherited'
  return 'Default'
}

/** How the root REVIEW.md the review bot reads is described, with a tone for its tag. */
export function reviewMdMode(view: Pick<ReviewRulesView, 'reviewMd' | 'realFile'>): {
  label: string
  tone: 'success' | 'info' | 'warning'
  detail: string
} {
  if (view.reviewMd === 'repo')
    return {
      label: 'Repository file',
      tone: 'success',
      detail: `The bot reads ${view.realFile?.path ?? 'REVIEW.md'} from the default branch.`,
    }
  if (view.reviewMd === 'virtual')
    return {
      label: 'Virtual file',
      tone: 'info',
      detail: view.realFile
        ? 'The bot reads the file kept in Holtkeeper instead of the repository file.'
        : 'The bot reads the file kept in Holtkeeper; the repository has none.',
    }
  return {
    label: 'None',
    tone: 'warning',
    detail: 'No REVIEW.md: the bot reviews with context files and linked files only.',
  }
}

/** How a linked file reads: `acme/base › docs/review.md`, `acme/base › virtual REVIEW.md`. */
export function linkSourceLabel(source: ReviewLinkSource): string {
  const path = source.repo.slice(source.repo.indexOf(':') + 1)
  return `${path} › ${source.kind === 'virtual' ? 'virtual REVIEW.md' : (source.path ?? 'REVIEW.md')}`
}

/** What a person picks in the add-link form: the source's REVIEW.md, its virtual file or a path. */
export type LinkChoice = 'review-md' | 'virtual' | 'path'

/** The link source of an add-link form; undefined while it is incomplete. */
export function linkSourceOf(
  repo: string | undefined,
  choice: LinkChoice,
  path: string,
): ReviewLinkSource | undefined {
  if (!repo) return undefined
  if (choice === 'virtual') return { repo, kind: 'virtual' }
  const file = choice === 'review-md' ? 'REVIEW.md' : path.trim().replace(/^\/+/, '')
  return file ? { repo, kind: 'file', path: file } : undefined
}

/** The source others link to share this repository's own file: its virtual file or REVIEW.md. */
export const ownSourceOf = (
  view: Pick<ReviewRulesView, 'repo' | 'reviewMd' | 'realFile'>,
): ReviewLinkSource | undefined =>
  view.reviewMd === 'virtual'
    ? { repo: view.repo, kind: 'virtual' }
    : view.reviewMd === 'repo'
      ? { repo: view.repo, kind: 'file', path: view.realFile?.path ?? 'REVIEW.md' }
      : undefined

const origins: Record<ReviewProposal['origin'], string> = {
  dismissal: 'Dismissed finding',
  downvote: 'Down-voted finding',
  miner: 'Rule miner',
}

const originOrder: readonly ReviewProposal['origin'][] = ['dismissal', 'downvote', 'miner']

/** The label of a proposal's origin chip. */
export const proposalOriginLabel = (origin: ReviewProposal['origin']): string => origins[origin]

/** Open proposals per origin, in chip order, leaving out origins with none. */
export function proposalCounts(
  proposals: readonly Pick<ReviewProposal, 'origin'>[],
): { origin: ReviewProposal['origin']; label: string; count: number }[] {
  return originOrder.flatMap((origin) => {
    const count = proposals.filter((proposal) => proposal.origin === origin).length
    return count ? [{ origin, label: origins[origin], count }] : []
  })
}

/** What the draft area shows for a draft state. */
export function draftStep(
  state: ReviewDraftState | undefined,
): 'idle' | 'running' | 'failed' | 'ready' {
  if (!state || state.status === 'none') return 'idle'
  if (state.status === 'done') return 'ready'
  return state.status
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

/** Share of 👍 among reactions, in percent; undefined without reactions. */
export const helpfulShare = (row: Pick<ReactionTotals, 'up' | 'down'>): number | undefined =>
  row.up + row.down ? Math.round((row.up / (row.up + row.down)) * 100) : undefined

/** Reaction totals summed over categories. */
export const reactionSum = (rows: readonly ReactionTotals[]) =>
  rows.reduce(
    (sum, row) => ({
      comments: sum.comments + row.comments,
      up: sum.up + row.up,
      down: sum.down + row.down,
    }),
    { comments: 0, up: 0, down: 0 },
  )
