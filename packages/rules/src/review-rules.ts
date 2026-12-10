import type { PathInstruction } from './review-md.ts'

/** Character limits of the review rules block. */
export interface ReviewRulesBudget {
  /** Everything together, Holtkeeper blocks not counted. */
  total: number
  /** Reserved for review sources (page text, review files, documents); background files get the rest. */
  review: number
}

export const DEFAULT_REVIEW_RULES_BUDGET: ReviewRulesBudget = { total: 16_000, review: 12_000 }

/**
 * How an include read went: `ok`; `missing` (no such file); `unreadable` (the read failed);
 * `forbidden` (the viewer cannot read the repository; the bot still does); `other-forge`;
 * `unknown-repo`; `cycle` (already included above); `too-deep` (nesting or include limit).
 */
export type IncludeStatus =
  | 'ok'
  | 'missing'
  | 'unreadable'
  | 'forbidden'
  | 'other-forge'
  | 'unknown-repo'
  | 'cycle'
  | 'too-deep'

/** @deprecated The read status of a former link; kept for stored records. */
export type LinkStatus = 'ok' | 'missing' | 'unreadable'

/**
 * Kind of a rules source. `page` is rules page text, `include` a file read through an include
 * that is not a REVIEW.md of this repository, `defaults` and `image-checks` the Holtkeeper
 * blocks. `virtual` and `linked` only appear in records written before rules pages.
 */
export type RuleSourceKind =
  | 'review'
  | 'nested-review'
  | 'context'
  | 'page'
  | 'include'
  | 'defaults'
  | 'image-checks'
  | 'virtual'
  | 'linked'

/** One source the review read, as listed in the review notice and records. */
export interface RuleSourceRef {
  /** Stable label the agent cites, e.g. `REVIEW.md`, `rules page` or `shapes/widget-core › REVIEW.md`. */
  label: string
  kind: RuleSourceKind
  /** Repository-relative path of a real file. */
  path?: string
  /** `forge:path` of the repository a source of another repository comes from. */
  repo?: string
  /** For records written before rules pages. */
  linkKind?: 'file' | 'virtual'
  /** Characters the prompt has of it. */
  chars: number
  /** Shortened or left out for room. */
  cut?: boolean
  /** Read status of an include; absent for repository files read from the checkout. */
  status?: IncludeStatus
  /** The merge request changed this REVIEW.md; the target-branch version was used. */
  targetBranch?: boolean
  /** 1-based page line of the directive or text run it comes from. */
  line?: number
  /** Read without being placed on the page. */
  implicit?: true
  /** Context, never a review rule. */
  background?: true
  /** Comes from another repository. */
  otherRepo?: true
  /** Listed without a block: a rules file scoped to folders the merge request does not touch. */
  skipped?: 'not-touched'
  /** Where it sits relative to the page: read before it, on it, or after it. */
  position?: 'before' | 'page' | 'after'
}

/** What the review bot reads as rules for one merge request. */
export interface ResolvedReviewRules {
  /** The prompt block; empty when nothing applies. */
  text: string
  /** In prompt order, including sources left out for room, skipped or unreadable. */
  sources: RuleSourceRef[]
  /**
   * `repo` when the page includes `@./REVIEW.md` and it was read, `virtual` when the page has its
   * own text, `none` otherwise. Kept for older readers; prefer `hasRules`.
   */
  reviewMd: 'repo' | 'virtual' | 'none'
  /** Whether any review rule reached the prompt: page text or an included review file. */
  hasRules: boolean
  /** `## Paths` rules of every review source, nested globs prefixed with their folder. */
  pathInstructions: PathInstruction[]
  /** `## Ignore` globs of every review source. */
  ignore: string[]
  /** Problems a person should see: unreadable includes, cut blocks. */
  warnings: string[]
  /** Holtkeeper default items turned off for the repository. */
  defaultsOff: string[]
  /** Full text of each source label, for finding cited sections. */
  sourceTexts: Record<string, string>
  /** Whether the page was saved or computed from the repository. */
  page: 'stored' | 'computed'
}

/** Opens every non-empty resolved block. */
export const REVIEW_RULES_HEADER = [
  '## Review rules',
  "Blocks follow the repository's rules page from top to bottom. When two blocks disagree, the later one wins.",
  'Blocks marked `background` (AGENTS.md, CLAUDE.md, editor rules) are context, not review rules, and never override a review rule. A block with `applies-to` counts only for files matching its globs.',
  'When a finding applies a rule, cite it as `rule: { source, section }`: `source` is the exact `source` attribute of its <rules> block, `section` the heading text the rule sits under.',
].join('\n')

/** Label of the rules page text. */
export const PAGE_LABEL = 'rules page'
/** Label of the Holtkeeper defaults block. */
export const DEFAULTS_LABEL = 'Holtkeeper defaults'
/** Label of the image checks block. */
export const IMAGE_CHECKS_LABEL = 'Image checks'

const MARKER = '\n[… truncated]'

/** `text` cut at a line break to at most `max` characters, ended with `marker`. */
export function cutText(text: string, max: number, marker = MARKER): string {
  if (text.length <= max) return text
  const room = max - marker.length
  if (room <= 0) return ''
  const cut = text.lastIndexOf('\n', room)
  return `${text.slice(0, cut > room / 2 ? cut : room)}${marker}`
}
