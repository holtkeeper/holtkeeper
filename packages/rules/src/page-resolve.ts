import {
  type IncludeTarget,
  type PageBlockId,
  type PageNode,
  printRulesPage,
  repoPathOf,
} from './page.ts'
import { filesMatch, folderOf, REVIEW_MD, type RepoRuleFile } from './repo-files.ts'
import { ignoredInReviewMd, type PathInstruction, pathInstructionsInReviewMd } from './review-md.ts'
import {
  cutText,
  DEFAULT_REVIEW_RULES_BUDGET,
  DEFAULTS_LABEL,
  IMAGE_CHECKS_LABEL,
  type IncludeStatus,
  PAGE_LABEL,
  type ResolvedReviewRules,
  REVIEW_RULES_HEADER,
  type ReviewRulesBudget,
  type RuleSourceRef,
} from './review-rules.ts'

/** Deepest chain of rules pages including each other. */
export const MAX_INCLUDE_DEPTH = 3

/** Most characters read from one included file. */
export const MAX_INCLUDE_CHARS = 40_000

/** What the host read for one directive of a page; `text` only with status `ok`. */
export interface ResolvedInclude {
  /** The directive's line in its page. */
  line: number
  target: IncludeTarget
  status: IncludeStatus
  /** The body, frontmatter removed. */
  text?: string
  /** Set when the file is a rules file (kind, activation, globs). */
  file?: RepoRuleFile
  /** For page targets: that page's own nodes and their includes, resolved one level down. */
  page?: { nodes: readonly PageNode[]; includes: readonly ResolvedInclude[] }
  /** The branch or commit it was read at. */
  ref?: string
  /** Cut to `MAX_INCLUDE_CHARS`. */
  cut?: true
  /** The merge request changed this file; the target-branch version was used. */
  targetBranch?: true
}

/** What `resolvePageRules` takes. */
export interface PageRulesInput {
  /** `forge:path` of the repository under review. */
  self: string
  /** The parsed page, stored or computed. */
  nodes: readonly PageNode[]
  /** The host's reads of the page's include directives, matched by `line`. */
  includes: readonly ResolvedInclude[]
  /** The repository's rules files (target-branch protected). */
  repoFiles: readonly RepoRuleFile[]
  /** Touched repository paths; absent: every nested and scoped file applies. */
  files?: readonly string[]
  /** The Holtkeeper blocks as the host rendered them; an absent block is left out. */
  blocks: Partial<Record<PageBlockId, string>>
  budget?: Partial<ReviewRulesBudget>
  page?: 'stored' | 'computed'
  defaultsOff?: readonly string[]
}

type Weight = 'review' | 'background' | 'block'

interface Candidate {
  ref: Omit<RuleSourceRef, 'chars'>
  weight: Weight
  body: string
  appliesTo?: readonly string[]
  folder?: string
  /** No block, listed only. */
  listed?: boolean
}

const attr = (value: string) => value.replaceAll('"', "'")
const MIN_PIECE = 200

const wrap = (candidate: Candidate, body: string) => {
  const appliesTo = candidate.appliesTo?.length
    ? ` applies-to="${attr(candidate.appliesTo.join(', '))}"`
    : ''
  const background = candidate.weight === 'background' ? ' background' : ''
  return `<rules source="${attr(candidate.ref.label)}"${appliesTo}${background}>\n${body}\n</rules>`
}

const STATUS_TEXT: Record<Exclude<IncludeStatus, 'ok'>, string> = {
  missing: 'was not found',
  unreadable: 'could not be read',
  forbidden: 'is in a repository you cannot read',
  'other-forge': 'is on another forge',
  'unknown-repo': 'is in a repository Holtkeeper does not know',
  cycle: 'is already included above (cycle)',
  'too-deep': 'is nested too deep or over the include limit',
}

/** The label a source read through an include gets, relative to the page's repository `owner`. */
export function includeLabel(target: IncludeTarget, owner: string, self: string): string {
  if (target.kind === 'page') return `${repoPathOf(target.repo)} › ${PAGE_LABEL}`
  const repo = target.kind === 'local' ? owner : target.repo
  return repo === self ? target.path : `${repoPathOf(repo)} › ${target.path}`
}

/**
 * The rules the review bot follows on one merge request, weakest first, as the page places them:
 * Holtkeeper blocks the page does not place, background files not on the page, then the page top
 * to bottom (text runs labelled `rules page`, each include as its own block, a rules page of
 * another repository expanded in place), then nested REVIEW.md files of touched folders that the
 * page does not place. The later block wins. Review sources get up to `budget.review` characters,
 * the strongest (latest) first; background files get what is left of `budget.total`; blocks are
 * not counted. An include that could not be read is listed with its status and a warning. Pure.
 */
export function resolvePageRules(input: PageRulesInput): ResolvedReviewRules {
  const budget = { ...DEFAULT_REVIEW_RULES_BUDGET, ...input.budget }
  const { self, files } = input
  const touched = (globs: readonly string[]) => files === undefined || filesMatch(globs, files)
  const warnings: string[] = []
  const sourceTexts: Record<string, string> = {}
  const pageText = printRulesPage(input.nodes)
  const placedLocal = new Set(
    input.nodes.flatMap((node) =>
      node.kind === 'include' && node.target.kind === 'local' ? [node.target.path] : [],
    ),
  )
  const placedBlocks = new Set(
    input.nodes.flatMap((node) => (node.kind === 'block' ? [node.id] : [])),
  )

  const before: Candidate[] = []
  const onPage: Candidate[] = []
  const after: Candidate[] = []

  const blockCandidate = (id: PageBlockId, line?: number): Candidate | undefined => {
    const body = input.blocks[id]?.trim()
    if (!body) return undefined
    const label = id === 'defaults' ? DEFAULTS_LABEL : IMAGE_CHECKS_LABEL
    sourceTexts[label] = body
    return {
      ref: { label, kind: id, ...(line ? { line } : { implicit: true as const }) },
      weight: 'block',
      body,
    }
  }
  for (const id of ['defaults', 'image-checks'] as const) {
    if (placedBlocks.has(id)) continue
    const candidate = blockCandidate(id)
    if (candidate) before.push(candidate)
  }

  const fileCandidate = (
    file: RepoRuleFile,
    extra: Partial<Omit<RuleSourceRef, 'chars'>>,
  ): Candidate => {
    const background = file.kind === 'context'
    const nested = file.kind === 'review' && file.path !== REVIEW_MD
    const scoped = file.activation === 'files'
    return {
      ref: {
        label: file.path,
        kind: background ? 'context' : nested ? 'nested-review' : 'review',
        path: file.path,
        ...(file.targetBranch && { targetBranch: true }),
        ...(background && { background: true as const }),
        ...extra,
      },
      weight: background ? 'background' : 'review',
      body: file.text.trim(),
      ...(scoped && { appliesTo: file.globs }),
      ...(nested && { folder: folderOf(file.path) }),
      ...(scoped && !touched(file.globs) && { listed: true }),
    }
  }

  const context = input.repoFiles.filter(
    (file) => file.kind === 'context' && !placedLocal.has(file.path),
  )
  for (const file of [
    ...context.filter((item) => item.activation === 'always'),
    ...context.filter((item) => item.activation === 'files' && touched(item.globs)),
  ]) {
    sourceTexts[file.path] = file.text
    before.push(fileCandidate(file, { implicit: true }))
  }

  const expand = (
    nodes: readonly PageNode[],
    includes: readonly ResolvedInclude[],
    owner: string,
    top: boolean,
  ) => {
    const byLine = new Map(includes.map((include) => [include.line, include]))
    const ownerText = top ? pageText : printRulesPage(nodes)
    const textLabel = owner === self ? PAGE_LABEL : `${repoPathOf(owner)} › ${PAGE_LABEL}`
    for (const node of nodes) {
      if (node.kind === 'text') {
        const body = node.text.trim()
        if (!body) continue
        sourceTexts[textLabel] = ownerText
        onPage.push({
          ref: {
            label: textLabel,
            kind: 'page',
            line: node.line,
            ...(owner !== self && { repo: owner, otherRepo: true as const }),
          },
          weight: 'review',
          body,
        })
        continue
      }
      if (node.kind === 'block') {
        if (!top) continue
        const candidate = blockCandidate(node.id, node.line)
        if (candidate) onPage.push(candidate)
        continue
      }
      const { target } = node
      const label = includeLabel(target, owner, self)
      const otherRepo = target.kind !== 'local' || owner !== self
      const repo = target.kind === 'local' ? owner : target.repo
      const base = {
        label,
        line: top ? node.line : undefined,
        ...(otherRepo && { repo, otherRepo: true as const }),
      }
      let include = byLine.get(node.line)
      if (!include && top && target.kind === 'local') {
        const file = input.repoFiles.find((item) => item.path === target.path)
        include = file
          ? {
              line: node.line,
              target,
              status: 'ok',
              text: file.text,
              file,
              ...(file.targetBranch && { targetBranch: true as const }),
            }
          : { line: node.line, target, status: 'missing' }
      }
      const status: IncludeStatus = include?.status ?? 'unreadable'
      const { line: baseLine, ...baseRest } = base
      const baseRef = { ...baseRest, ...(baseLine !== undefined && { line: baseLine }) }
      const ref = (
        extra: Partial<Omit<RuleSourceRef, 'chars'>> & Pick<RuleSourceRef, 'kind'>,
      ): Omit<RuleSourceRef, 'chars'> => ({ ...baseRef, ...extra })
      if (status !== 'ok' || !include) {
        const kind = target.kind === 'page' ? 'page' : 'include'
        onPage.push({
          ref: ref({ kind, status, ...(target.kind !== 'page' && { path: target.path }) }),
          weight: 'review',
          body: '',
          listed: true,
        })
        warnings.push(
          `${label} ${status === 'ok' ? 'could not be read' : STATUS_TEXT[status]}; skipped.`,
        )
        continue
      }
      if (include.cut)
        warnings.push(`${label} was cut to ${MAX_INCLUDE_CHARS.toLocaleString('en')} characters.`)
      if (target.kind === 'page') {
        expand(include.page?.nodes ?? [], include.page?.includes ?? [], target.repo, false)
        continue
      }
      const text = include.text ?? ''
      sourceTexts[label] = text
      if (include.file && !otherRepo) {
        const candidate = fileCandidate(include.file, { ...baseRef, status: 'ok' })
        candidate.ref = { ...candidate.ref, label }
        onPage.push(candidate)
        continue
      }
      const background = include.file?.kind === 'context'
      onPage.push({
        ref: ref({
          kind: background ? 'context' : 'include',
          path: target.path,
          status: 'ok',
          ...(background && { background: true as const }),
        }),
        weight: background ? 'background' : 'review',
        body: text.trim(),
      })
    }
  }
  expand(input.nodes, input.includes, self, true)

  for (const file of input.repoFiles) {
    if (file.kind !== 'review' || file.path === REVIEW_MD || placedLocal.has(file.path)) continue
    if (!touched(file.globs)) continue
    sourceTexts[file.path] = file.text
    after.push(fileCandidate(file, { implicit: true }))
  }

  const ordered = [
    ...before.map((candidate) => ({ candidate, position: 'before' as const })),
    ...onPage.map((candidate) => ({ candidate, position: 'page' as const })),
    ...after.map((candidate) => ({ candidate, position: 'after' as const })),
  ]

  const fit = (candidate: Candidate, room: number) => {
    const full = wrap(candidate, candidate.body)
    if (full.length <= room) return full
    const bodyRoom = room - (full.length - candidate.body.length)
    return bodyRoom >= MIN_PIECE ? wrap(candidate, cutText(candidate.body, bodyRoom)) : ''
  }
  const blocks = new Map<number, string>()
  let reviewUsed = 0
  for (let index = ordered.length - 1; index >= 0; index--) {
    const { candidate } = ordered[index] ?? {}
    if (!candidate || candidate.weight !== 'review' || candidate.listed || !candidate.body) continue
    const block = fit(candidate, Math.min(budget.review, budget.total) - reviewUsed)
    blocks.set(index, block)
    reviewUsed += block.length
  }
  let used = reviewUsed
  ordered.forEach(({ candidate }, index) => {
    if (candidate.weight === 'block') blocks.set(index, wrap(candidate, candidate.body))
    if (candidate.weight !== 'background' || candidate.listed || !candidate.body) return
    const block = fit(candidate, budget.total - used)
    blocks.set(index, block)
    used += block.length
  })

  const sources: RuleSourceRef[] = []
  const texts: string[] = []
  const pathInstructions: PathInstruction[] = []
  const ignore: string[] = []
  let hasRules = false
  ordered.forEach(({ candidate, position }, index) => {
    const block = blocks.get(index) ?? ''
    const full = candidate.listed || !candidate.body ? '' : wrap(candidate, candidate.body)
    const cut = block.length < full.length
    sources.push({
      ...candidate.ref,
      chars: block.length,
      position,
      ...(cut && { cut: true }),
      ...(candidate.listed &&
        (candidate.ref.status ?? 'ok') === 'ok' && { skipped: 'not-touched' as const }),
    })
    if (cut)
      warnings.push(
        `${candidate.ref.label} ${block ? 'was cut' : 'was left out'} to fit the ${budget.total.toLocaleString('en')}-character budget.`,
      )
    if (!block) return
    texts.push(block)
    if (candidate.weight !== 'review') return
    hasRules = true
    pathInstructions.push(...pathInstructionsInReviewMd(candidate.body, candidate.folder))
    ignore.push(...ignoredInReviewMd(candidate.body, candidate.folder))
  })

  const pageHasText = input.nodes.some((node) => node.kind === 'text' && node.text.trim())
  const rootRead = sources.some(
    (source) =>
      source.kind === 'review' &&
      source.path === REVIEW_MD &&
      !source.otherRepo &&
      source.chars > 0,
  )
  return {
    text: texts.length ? [REVIEW_RULES_HEADER, ...texts].join('\n\n') : '',
    sources,
    reviewMd: rootRead ? 'repo' : pageHasText ? 'virtual' : 'none',
    hasRules,
    pathInstructions,
    ignore: [...new Set(ignore)],
    warnings,
    defaultsOff: [...(input.defaultsOff ?? [])],
    sourceTexts,
    page: input.page ?? 'stored',
  }
}
