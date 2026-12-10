import { filesMatch, folderOf, REVIEW_MD, type RepoRuleFile } from './repo-files.ts'
import { ignoredInReviewMd, type PathInstruction, pathInstructionsInReviewMd } from './review-md.ts'

/** Character limits of the review rules block. */
export interface ReviewRulesBudget {
  /** Everything together. */
  total: number
  /** Reserved for REVIEW-kind sources (root, linked and nested REVIEW.md); context files get the rest. */
  review: number
}

export const DEFAULT_REVIEW_RULES_BUDGET: ReviewRulesBudget = { total: 16_000, review: 11_000 }

/** Whether a linked file could be read: `missing` when it does not exist, `unreadable` when access failed. */
export type LinkStatus = 'ok' | 'missing' | 'unreadable'

/** An extra REVIEW file an admin linked to a repository, read by the caller. */
export interface LinkedRuleFile {
  /** Source label; derived from `repo`, `kind` and `path` when absent. */
  label?: string
  /** `forge:path` of the repository the file lives in. */
  repo: string
  /** File path for `kind: 'file'`. */
  path?: string
  kind: 'file' | 'virtual'
  text?: string
  status: LinkStatus
}

export interface ReviewRulesInput {
  /** Changed repository-relative paths. Absent: every nested and scoped file applies. */
  files?: readonly string[]
  repoFiles: readonly RepoRuleFile[]
  virtual?: { text: string }
  /** Use the virtual REVIEW.md even when the repository has a root REVIEW.md. */
  useVirtual: boolean
  linked?: readonly LinkedRuleFile[]
  budget?: Partial<ReviewRulesBudget>
}

export type RuleSourceKind = 'review' | 'nested-review' | 'virtual' | 'linked' | 'context'

/** One source the review read, as listed in the review notice and records. */
export interface RuleSourceRef {
  /** Stable label the agent cites, e.g. `REVIEW.md` or `linked: gitlab:acme/shared REVIEW.md`. */
  label: string
  kind: RuleSourceKind
  /** Repository-relative path for repository and linked real files. */
  path?: string
  /** `forge:path` of the source repository of a linked file. */
  repo?: string
  /** For linked sources. */
  linkKind?: 'file' | 'virtual'
  /** Characters the prompt has of it. */
  chars: number
  /** Shortened or left out for room. */
  cut?: boolean
  /** For linked files that could not be read. */
  status?: LinkStatus
  /** The merge request changed this REVIEW.md; the target-branch version was used. */
  targetBranch?: boolean
}

/** What the review bot reads as rules for one merge request. */
export interface ResolvedReviewRules {
  /** The prompt block; empty when nothing applies. */
  text: string
  /** In prompt order, including sources left out for room or unreadable. */
  sources: RuleSourceRef[]
  /** Where the root REVIEW.md came from. */
  reviewMd: 'repo' | 'virtual' | 'none'
  /** `## Paths` rules of every REVIEW-kind source, nested globs prefixed with their folder. */
  pathInstructions: PathInstruction[]
  /** `## Ignore` globs of every REVIEW-kind source. */
  ignore: string[]
  /** Problems a person should see: unreadable links, cut blocks. */
  warnings: string[]
}

/** Opens every non-empty resolved block. */
export const REVIEW_RULES_HEADER = [
  '## Review rules',
  'Rules this repository follows, one <rules> block per source. REVIEW.md files and linked review files win over context files (AGENTS.md, CLAUDE.md, editor rules) when they disagree.',
  'When a finding applies a rule, cite it as `rule: { source, section }`: `source` is the exact `source` label of the block, `section` the heading text the rule sits under.',
].join('\n')

/** Label of the virtual REVIEW.md of the repository itself. */
export const VIRTUAL_LABEL = `virtual ${REVIEW_MD}`

/** The source label of a linked file. */
export const linkedLabel = (link: Pick<LinkedRuleFile, 'repo' | 'path' | 'kind'>): string =>
  `linked: ${link.repo} ${link.kind === 'virtual' ? VIRTUAL_LABEL : (link.path ?? REVIEW_MD)}`

const MARKER = '\n[… truncated]'
const MIN_PIECE = 200

/** `text` cut at a line break to at most `max` characters, ended with `marker`. */
export function cutText(text: string, max: number, marker = MARKER): string {
  if (text.length <= max) return text
  const room = max - marker.length
  if (room <= 0) return ''
  const cut = text.lastIndexOf('\n', room)
  return `${text.slice(0, cut > room / 2 ? cut : room)}${marker}`
}

const attr = (value: string) => value.replaceAll('"', "'")

interface Candidate {
  ref: Omit<RuleSourceRef, 'chars'>
  review: boolean
  skipped?: boolean
  appliesTo?: string[]
  body: string
}

const wrap = (candidate: Candidate, body: string) => {
  const appliesTo = candidate.appliesTo?.length
    ? ` applies-to="${attr(candidate.appliesTo.join(', '))}"`
    : ''
  return `<rules source="${attr(candidate.ref.label)}"${appliesTo}>\n${body}\n</rules>`
}

const contextCandidate = (file: RepoRuleFile): Candidate => ({
  ref: { label: file.path, kind: 'context', path: file.path },
  review: false,
  ...(file.activation === 'files' && { appliesTo: file.globs }),
  body: file.text.trim(),
})

/**
 * The rules the review bot follows on one merge request, strongest first: the effective root
 * REVIEW.md (the virtual one when `useVirtual`, or when the repository has none and the virtual
 * text is not blank), linked files, nested REVIEW.md files of touched folders, root context files,
 * then nested and scoped context files of touched paths. REVIEW-kind sources share up to
 * `budget.review` characters; context files fill what is left of `budget.total`. A block that
 * does not fit is cut at a line break, or left out with less than 200 characters of room, and
 * marked `cut`. Pure and deterministic.
 */
export function resolveReviewRules(input: ReviewRulesInput): ResolvedReviewRules {
  const budget = { ...DEFAULT_REVIEW_RULES_BUDGET, ...input.budget }
  const files = input.files
  const touched = (globs: readonly string[]) => files === undefined || filesMatch(globs, files)

  const realRoot = input.repoFiles.find((file) => file.path === REVIEW_MD)
  const virtualText = input.virtual?.text.trim() ?? ''
  const reviewMd: ResolvedReviewRules['reviewMd'] = input.useVirtual
    ? virtualText
      ? 'virtual'
      : 'none'
    : realRoot
      ? 'repo'
      : virtualText
        ? 'virtual'
        : 'none'

  const candidates: Candidate[] = []
  const warnings: string[] = []
  const pathInstructions: PathInstruction[] = []
  const ignore: string[] = []
  const reviewText = (text: string, folder?: string) => {
    pathInstructions.push(...pathInstructionsInReviewMd(text, folder))
    ignore.push(...ignoredInReviewMd(text, folder))
  }

  if (reviewMd === 'virtual') {
    reviewText(virtualText)
    candidates.push({
      ref: { label: VIRTUAL_LABEL, kind: 'virtual' },
      review: true,
      body: virtualText,
    })
  } else if (reviewMd === 'repo' && realRoot) {
    reviewText(realRoot.text)
    candidates.push({
      ref: {
        label: REVIEW_MD,
        kind: 'review',
        path: REVIEW_MD,
        ...(realRoot.targetBranch && { targetBranch: true }),
      },
      review: true,
      body: realRoot.text.trim(),
    })
  }

  for (const link of input.linked ?? []) {
    const label = link.label ?? linkedLabel(link)
    const ref = {
      label,
      kind: 'linked' as const,
      repo: link.repo,
      linkKind: link.kind,
      ...(link.path && { path: link.path }),
    }
    const text = link.text?.trim()
    if (link.status !== 'ok' || !text) {
      const status: LinkStatus = link.status === 'ok' ? 'missing' : link.status
      candidates.push({ ref: { ...ref, status }, review: true, skipped: true, body: '' })
      warnings.push(`${label} is ${status === 'missing' ? 'missing' : 'not readable'}; skipped.`)
      continue
    }
    reviewText(text)
    candidates.push({ ref: { ...ref, status: 'ok' }, review: true, body: text })
  }

  const nested = input.repoFiles.filter(
    (file) => file.kind === 'review' && file.path !== REVIEW_MD && touched(file.globs),
  )
  for (const file of nested) {
    reviewText(file.text, folderOf(file.path))
    candidates.push({
      ref: {
        label: file.path,
        kind: 'nested-review',
        path: file.path,
        ...(file.targetBranch && { targetBranch: true }),
      },
      review: true,
      appliesTo: file.globs,
      body: file.text.trim(),
    })
  }

  const context = input.repoFiles.filter((file) => file.kind === 'context')
  for (const file of context.filter((item) => item.activation === 'always'))
    candidates.push(contextCandidate(file))
  for (const file of context.filter((item) => item.activation === 'files' && touched(item.globs)))
    candidates.push(contextCandidate(file))

  let used = 0
  let reviewUsed = 0
  const blocks: string[] = []
  const sources: RuleSourceRef[] = []
  for (const candidate of candidates) {
    if (candidate.skipped) {
      sources.push({ ...candidate.ref, chars: 0 })
      continue
    }
    const room = candidate.review
      ? Math.min(budget.review - reviewUsed, budget.total - used)
      : budget.total - used
    const full = wrap(candidate, candidate.body)
    let block = full
    if (full.length > room) {
      const overhead = full.length - candidate.body.length
      const bodyRoom = room - overhead
      block = bodyRoom >= MIN_PIECE ? wrap(candidate, cutText(candidate.body, bodyRoom)) : ''
    }
    const cut = block.length < full.length
    if (block) blocks.push(block)
    used += block.length
    if (candidate.review) reviewUsed += block.length
    sources.push({ ...candidate.ref, chars: block.length, ...(cut && { cut: true }) })
    if (cut)
      warnings.push(
        `${candidate.ref.label} ${block ? 'was cut' : 'was left out'} to fit the ${budget.total.toLocaleString('en')}-character budget.`,
      )
  }

  return {
    text: blocks.length ? [REVIEW_RULES_HEADER, ...blocks].join('\n\n') : '',
    sources,
    reviewMd,
    pathInstructions,
    ignore: [...new Set(ignore)],
    warnings,
  }
}
