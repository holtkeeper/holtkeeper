import type {
  EffectiveSourceView,
  PageDirectiveView,
  PageSuggestionView,
  ReviewRulesEffective,
  ReviewRulesPageView,
  ReviewRulesPreview,
} from '@holtkeeper/api'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { GitForge, RepoRef } from '@holtkeeper/forge'
import {
  defaultsBlock,
  imageChecksBlock,
  imageChecksCount,
  isGoPath,
  isNpmPath,
  reviewDefaults,
} from '@holtkeeper/review'
import {
  type IncludeTarget,
  type PageNode,
  type RepoRuleFile,
  type ResolvedInclude,
  type ResolvedReviewRules,
  MAX_INCLUDE_CHARS,
  MAX_INCLUDE_DEPTH,
  MAX_PAGE_DIRECTIVES,
  REVIEW_MD,
  anchorSuggestion,
  computePage,
  countRules,
  cutText,
  directiveOf,
  folderOf,
  includeKey,
  includeLabel,
  isRuleFilePath,
  parseFrontmatter,
  parseRuleFile,
  parseRulesPage,
  printRulesPage,
  repoPathOf,
  resolvePageRules,
  sectionsOf,
} from '@holtkeeper/rules'
import type { KvStore, ReviewLinkSource, Store, VirtualReviewFile } from '@holtkeeper/store'
import { z } from 'zod'

import { repoKey } from './context.ts'
import {
  defaultsOffOf,
  readForgeRuleFiles,
  readRulesIndex,
  repoRefOf,
  reviewAssetsOf,
} from './review-rules.ts'

const FILE_TTL_SECONDS = 7 * 24 * 3600
const HEADLESS_TTL_SECONDS = 10 * 60
const PREVIEW_CHARS = 20_000
const MAX_READ_CHARS = MAX_INCLUDE_CHARS * 2
const cachedText = z.object({ text: z.string().optional(), cut: z.literal(true).optional() })

/** What `reviewPageService` needs. */
export interface ReviewPageDeps {
  store: Pick<Store, 'reviewRules' | 'settings'> & Partial<Pick<Store, 'kv'>>
  config: Pick<HoltkeeperConfig, 'forges'>
  now: () => Date
  /** Whether Holtkeeper lists `repo`; without it every repository of a configured forge counts. */
  knownRepo?: (repo: RepoRef) => Promise<boolean>
}

/** Who reads includes: the viewer's `repos:read`; without it (the bot) everything is readable. */
type CanRead = (repo: RepoRef) => boolean

/** What `resolveIncludes` reads with. */
interface IncludeContext {
  /** The repository's rules files (target-branch protected at review time). */
  repoFiles?: readonly RepoRuleFile[]
  /** The branch local files are read at; default the default branch. */
  targetBranch?: string
  canRead?: CanRead
  depth?: number
  seen?: Set<string>
  /** Repositories read in this resolution, shared across depths. */
  budget?: { repos: number }
  heads?: Map<string, Promise<string | undefined>>
}

const MAX_INCLUDED_REPOS = 30

/** A repository's rules page: the stored one, or the page computed from its files and links. */
interface RulesPage {
  text: string
  /** The stored page; absent while computed. */
  stored?: VirtualReviewFile
  computed: boolean
  /** Computed while the repository's files could not be read, so `@./REVIEW.md` may be missing. */
  incomplete?: true
}

/** The repository's own rules files and whether reading them failed. */
interface OwnFiles {
  files: RepoRuleFile[]
  failed: boolean
}

/** A file text cut to what an include can use, so a huge file is never kept whole. */
const capped = (text: string): { text: string; cut?: true } =>
  text.length > MAX_READ_CHARS ? { text: text.slice(0, MAX_READ_CHARS), cut: true } : { text }

/** Rules pages, include resolution and "What the bot reads" over the store and the forges. */
export interface ReviewPageService {
  /** The rules files of `repo`'s default branch; `[]` when unreadable. */
  repoFiles(repo: RepoRef): Promise<RepoRuleFile[]>
  /**
   * The stored page, or the computed one until the first save. Without `repoFiles` it reads them;
   * when that fails the rules index decides whether `@./REVIEW.md` is on the page, and without an
   * index entry the page is `incomplete`.
   */
  pageOf(repo: RepoRef, repoFiles?: readonly RepoRuleFile[]): Promise<RulesPage>
  /**
   * Reads every include of `nodes` (the page of `repo`): local files from `repoFiles` or the
   * forge at `targetBranch`, other repositories' files at their default branch, other pages
   * expanded up to `MAX_INCLUDE_DEPTH`. A failed read gets its status; nothing throws.
   */
  resolveIncludes(
    repo: RepoRef,
    nodes: readonly PageNode[],
    context?: IncludeContext,
  ): Promise<ResolvedInclude[]>
  /** What the review bot reads for a merge request touching `files`. */
  resolveForReview(
    repo: RepoRef,
    request: {
      repoFiles: readonly RepoRuleFile[]
      files?: readonly string[]
      targetBranch?: string
    },
  ): Promise<ResolvedReviewRules>
  /** "What the bot reads", sources the viewer cannot read listed as `forbidden`. */
  effective(
    repo: RepoRef,
    request: { files?: readonly string[]; canRead: CanRead },
  ): Promise<ReviewRulesEffective>
  /** The Rules tab's page view, without `canManage`. */
  view(repo: RepoRef, canRead: CanRead): Promise<Omit<ReviewRulesPageView, 'canManage'>>
  /**
   * The text the bot gets from the include on `line` of the stored or computed page, or from an
   * include line that is not saved yet (`include`, e.g. one the picker offers).
   */
  preview(
    repo: RepoRef,
    at: { line: number } | { include: string },
    canRead: CanRead,
  ): Promise<ReviewRulesPreview | undefined>
  /** Link sources of the page's includes of other repositories' files and pages. */
  includesOf(repo: RepoRef, nodes: readonly PageNode[]): ReviewLinkSource[]
}

/** The link source an include of another repository stands for; `undefined` for local files. */
function linkSourceOf(target: IncludeTarget): ReviewLinkSource | undefined {
  if (target.kind === 'local') return undefined
  return target.kind === 'page'
    ? { repo: target.repo, kind: 'virtual' }
    : { repo: target.repo, kind: 'file', path: target.path }
}

/** The notes "What the bot reads" always shows; the last one only without the defaults block. */
export function effectiveNotes(defaultsPlaced: boolean): string[] {
  return [
    'The bot reads from top to bottom; where two places disagree, the later one wins.',
    'Nested REVIEW.md files apply to their folders even when they are not on the page; placing one on the page only changes what wins over it.',
    'AGENTS.md and other agent files are background: they never override a review rule.',
    ...(defaultsPlaced ? [] : ['Holtkeeper defaults are read first.']),
  ]
}

const headOf = (context: IncludeContext, repo: RepoRef, forge: GitForge) => {
  const heads = (context.heads ??= new Map())
  const key = repoKey(repo)
  let head = heads.get(key)
  if (!head) {
    head = (forge.headCommit?.(repo.path) ?? Promise.resolve(undefined)).catch(() => undefined)
    heads.set(key, head)
  }
  return head
}

const asInclude = (
  line: number,
  target: IncludeTarget,
  path: string,
  read: { text?: string; ref?: string; failed?: true; cut?: true },
  otherRepo: boolean,
): ResolvedInclude => {
  if (read.failed) return { line, target, status: 'unreadable' }
  if (read.text === undefined) return { line, target, status: 'missing' }
  const parsed = isRuleFilePath(path) ? parseRuleFile(path, read.text) : undefined
  const body = parsed?.text ?? parseFrontmatter(read.text).body
  const cut = read.cut === true || body.length > MAX_INCLUDE_CHARS
  const text = cutText(body, MAX_INCLUDE_CHARS)
  const file =
    parsed && (otherRepo ? { ...parsed, activation: 'always' as const, globs: [] } : parsed)
  return {
    line,
    target,
    status: 'ok',
    text,
    ...(file && { file: { ...file, text } }),
    ...(read.ref && { ref: read.ref }),
    ...(cut && { cut: true as const }),
  }
}

const includesOf = (repo: RepoRef, nodes: readonly PageNode[]): ReviewLinkSource[] => {
  const self = repoKey(repo)
  const sources = new Map<string, ReviewLinkSource>()
  for (const node of nodes) {
    if (node.kind !== 'include') continue
    const source = linkSourceOf(node.target)
    if (source) sources.set(includeKey(node.target, self), source)
  }
  return [...sources.values()]
}

/** `reviewPageService` over the store, the forges and the KV cache. */
export function reviewPageService(deps: ReviewPageDeps): ReviewPageService {
  const { store, config } = deps
  const kv: KvStore | undefined = store.kv
  const forgeOf = (forgeId: string): GitForge | undefined => {
    try {
      return config.forges[forgeId]?.create()
    } catch {
      return undefined
    }
  }

  const readOwn = async (repo: RepoRef): Promise<OwnFiles> => {
    const forge = forgeOf(repo.forge)
    if (!forge) return { files: [], failed: true }
    return readForgeRuleFiles({
      forge,
      forgeId: repo.forge,
      repo: repo.path,
      ...(kv && { kv }),
      now: deps.now,
    }).then(
      (files) => ({ files, failed: false }),
      () => ({ files: [], failed: true }),
    )
  }

  const repoFiles = async (repo: RepoRef): Promise<RepoRuleFile[]> => (await readOwn(repo)).files

  const pageFrom = async (repo: RepoRef, own: OwnFiles): Promise<RulesPage> => {
    const key = repoKey(repo)
    const stored = await store.reviewRules.getFile(key)
    if (stored?.kind === 'page') return { text: stored.text, stored, computed: false }
    const [links, indexed] = await Promise.all([
      store.reviewRules.links(key),
      own.failed ? readRulesIndex(kv, key) : Promise.resolve(undefined),
    ])
    const paths = own.failed ? (indexed?.reviewMd ? [{ path: REVIEW_MD }] : []) : own.files
    return {
      text: computePage({
        self: key,
        repoFiles: paths,
        ...(stored && { virtual: { text: stored.text, useVirtual: stored.useVirtual } }),
        links: links.map((link) => ({ source: link.source, createdAt: link.createdAt })),
      }),
      computed: true,
      ...(own.failed && !indexed && { incomplete: true as const }),
    }
  }

  const pageOf: ReviewPageService['pageOf'] = async (repo, files) =>
    pageFrom(repo, files ? { files: [...files], failed: false } : await readOwn(repo))

  const readRemote = async (
    repo: RepoRef,
    path: string,
    context: IncludeContext,
  ): Promise<{ text?: string; ref?: string; failed?: true; cut?: true }> => {
    const forge = forgeOf(repo.forge)
    if (!forge) return { failed: true }
    const head = await headOf(context, repo, forge)
    const key = head
      ? `rules:file:${repoKey(repo)}:${head}:${path}`
      : `rules:file:${repoKey(repo)}:${path}`
    const cached = kv && cachedText.safeParse(await kv.get(key)).data
    if (cached)
      return {
        ...(cached.text !== undefined && { text: cached.text }),
        ...(cached.cut && { cut: true as const }),
        ...(head && { ref: head }),
      }
    try {
      const read = await forge.readFile(repo.path, path, head)
      const value = read === undefined ? {} : capped(read)
      await kv?.set(key, value, head ? FILE_TTL_SECONDS : HEADLESS_TTL_SECONDS)
      return { ...value, ...(head && { ref: head }) }
    } catch {
      return { failed: true }
    }
  }

  const readLocal = async (
    repo: RepoRef,
    path: string,
    ref: string | undefined,
  ): Promise<{ text?: string; failed?: true; cut?: true }> => {
    const forge = forgeOf(repo.forge)
    if (!forge) return { failed: true }
    try {
      const text = await forge.readFile(repo.path, path, ref)
      return text === undefined ? {} : capped(text)
    } catch {
      return { failed: true }
    }
  }

  const known = async (ref: RepoRef) =>
    ref.forge in config.forges && (deps.knownRepo ? await deps.knownRepo(ref) : true)

  const resolveIncludes: ReviewPageService['resolveIncludes'] = async (
    repo,
    nodes,
    context = {},
  ) => {
    const self = repoKey(repo)
    const depth = context.depth ?? 0
    const seen = context.seen ?? new Set([self])
    const budget = (context.budget ??= { repos: 0 })
    const results: ResolvedInclude[] = []
    for (const node of nodes) {
      if (node.kind !== 'include') continue
      const { target, line } = node
      if (target.kind === 'local') {
        if (depth === 0 && context.repoFiles?.some((file) => file.path === target.path)) continue
        // oxlint-disable-next-line no-await-in-loop -- one page, at most 30 directives
        const read = await readLocal(
          repo,
          target.path,
          depth === 0 ? context.targetBranch : undefined,
        )
        results.push(asInclude(line, target, target.path, read, depth > 0))
        continue
      }
      const ref = repoRefOf(target.repo)
      if (!ref || ref.forge !== repo.forge) {
        results.push({ line, target, status: 'other-forge' })
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- one page, at most 30 directives
      if (!(await known(ref))) {
        results.push({ line, target, status: 'unknown-repo' })
        continue
      }
      if (context.canRead && !context.canRead(ref)) {
        results.push({ line, target, status: 'forbidden' })
        continue
      }
      if (++budget.repos > MAX_INCLUDED_REPOS) {
        results.push({ line, target, status: 'too-deep' })
        continue
      }
      if (target.kind === 'remote') {
        // oxlint-disable-next-line no-await-in-loop -- one page, at most 30 directives
        const read = await readRemote(ref, target.path, context)
        results.push(asInclude(line, target, target.path, read, true))
        continue
      }
      if (depth + 1 > MAX_INCLUDE_DEPTH) {
        results.push({ line, target, status: 'too-deep' })
        continue
      }
      if (seen.has(target.repo)) {
        results.push({ line, target, status: 'cycle' })
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- one page, at most 30 directives
      const page = await pageOf(ref)
      const inner = parseRulesPage(page.text)
      // oxlint-disable-next-line no-await-in-loop -- one page, at most 30 directives
      const includes = await resolveIncludes(ref, inner, {
        ...context,
        depth: depth + 1,
        seen: new Set([...seen, target.repo]),
        budget,
      })
      results.push({ line, target, status: 'ok', page: { nodes: inner, includes } })
    }
    return results
  }

  const blocksFor = async (repo: RepoRef, files: readonly string[] | undefined) => {
    const [off, assets] = await Promise.all([
      defaultsOffOf(store, repo),
      reviewAssetsOf(store, repo),
    ])
    const offIds = off.filter((id) => reviewDefaults.some((item) => item.id === id))
    const go = files ? files.some(isGoPath) : true
    const npm = files ? files.some(isNpmPath) : true
    return {
      defaultsOff: offIds,
      blocks: {
        defaults: defaultsBlock(new Set(offIds), { go, npm }),
        'image-checks': imageChecksBlock(assets.assets),
      },
      assets: assets.assets,
      assetsInherited: assets.inherited,
      ...(assets.settingId && { assetsSettingId: assets.settingId }),
    }
  }

  const resolve = async (
    repo: RepoRef,
    request: {
      repoFiles: readonly RepoRuleFile[]
      filesFailed?: boolean
      files?: readonly string[]
      targetBranch?: string
      canRead?: CanRead
    },
  ) => {
    const page = await pageFrom(repo, {
      files: [...request.repoFiles],
      failed: request.filesFailed === true,
    })
    const nodes = parseRulesPage(page.text)
    const [includes, blocks] = await Promise.all([
      resolveIncludes(repo, nodes, {
        repoFiles: request.repoFiles,
        ...(request.targetBranch && { targetBranch: request.targetBranch }),
        ...(request.canRead && { canRead: request.canRead }),
      }),
      blocksFor(repo, request.files),
    ])
    const resolved = resolvePageRules({
      self: repoKey(repo),
      nodes,
      includes,
      repoFiles: request.repoFiles,
      ...(request.files && { files: request.files }),
      blocks: blocks.blocks,
      page: page.computed ? 'computed' : 'stored',
      defaultsOff: blocks.defaultsOff,
    })
    return { page, nodes, includes, resolved, blocks }
  }

  const resolveForReview: ReviewPageService['resolveForReview'] = async (repo, request) =>
    (await resolve(repo, request)).resolved

  const effective: ReviewPageService['effective'] = async (repo, request) => {
    const own = await readOwn(repo)
    const { nodes, resolved } = await resolve(repo, {
      repoFiles: own.files,
      filesFailed: own.failed,
      ...(request.files && { files: request.files }),
      canRead: request.canRead,
    })
    const order = resolved.sources.map((source): EffectiveSourceView => {
      const reason = source.background
        ? 'background: never overrides a review rule'
        : source.implicit && source.position === 'after'
          ? 'nested REVIEW.md of a touched folder, not on the page'
          : source.implicit && source.position === 'before'
            ? 'read first: not placed on the page'
            : source.skipped === 'not-touched'
              ? 'the merge request touches none of its folders'
              : undefined
      return { ...source, position: source.position ?? 'page', ...(reason && { reason }) }
    })
    const placed = nodes.some((node) => node.kind === 'block' && node.id === 'defaults')
    return {
      text: resolved.text,
      warnings: resolved.warnings,
      order,
      notes: effectiveNotes(placed),
    }
  }

  const directiveViews = (
    repo: RepoRef,
    nodes: readonly PageNode[],
    includes: readonly ResolvedInclude[],
    files: readonly RepoRuleFile[],
  ): PageDirectiveView[] => {
    const self = repoKey(repo)
    const byLine = new Map(includes.map((include) => [include.line, include]))
    const views: PageDirectiveView[] = []
    for (const node of nodes) {
      if (node.kind === 'text') continue
      if (node.kind === 'block') {
        views.push({
          line: node.line,
          raw: node.raw,
          target: { block: node.id },
          label: node.id === 'defaults' ? 'Holtkeeper defaults' : 'Image checks',
          status: 'ok',
          kind: 'block',
          otherRepo: false,
          canPreview: false,
        })
        continue
      }
      const { target } = node
      const local =
        target.kind === 'local' ? files.find((file) => file.path === target.path) : undefined
      const include: ResolvedInclude | undefined =
        byLine.get(node.line) ??
        (local
          ? { line: node.line, target, status: 'ok', text: local.text, file: local }
          : undefined)
      const status = include?.status ?? 'missing'
      const file = include?.file
      const owner = target.kind === 'local' ? repo : (repoRefOf(target.repo) ?? repo)
      const kind: PageDirectiveView['kind'] =
        target.kind === 'page'
          ? 'page'
          : file?.kind === 'context'
            ? 'context'
            : file?.kind === 'review'
              ? file.path === REVIEW_MD || target.kind !== 'local'
                ? 'review'
                : 'nested-review'
              : 'doc'
      const text = include?.page ? printRulesPage(include.page.nodes) : include?.text
      const url =
        target.kind === 'page'
          ? undefined
          : forgeOf(owner.forge)?.fileWebUrl?.(owner.path, target.path, include?.ref ?? 'HEAD')
      const appliesTo = kind === 'nested-review' && file ? `${folderOf(file.path)}/**` : undefined
      views.push({
        line: node.line,
        raw: node.raw,
        target,
        label: includeLabel(target, self, self),
        status,
        kind,
        otherRepo: target.kind !== 'local',
        ...(target.kind !== 'local' && {
          group: repoPathOf(target.repo).split('/').slice(0, -1).join('/'),
        }),
        ...(include?.ref && { ref: include.ref }),
        ...(status === 'ok' && text !== undefined && { rules: countRules(text) }),
        ...(appliesTo && { appliesTo }),
        ...(url && { url }),
        canPreview: status === 'ok',
      })
    }
    return views
  }

  const view: ReviewPageService['view'] = async (repo, canRead) => {
    const key = repoKey(repo)
    const own = await readOwn(repo)
    const files = own.files
    const [{ page, nodes, includes, blocks }, open] = await Promise.all([
      resolve(repo, { repoFiles: files, filesFailed: own.failed, canRead }),
      store.reviewRules.proposals({ repo: key, status: ['open'], limit: 200 }),
    ])
    const suggestions = open.map((proposal): PageSuggestionView => {
      const quoted = proposal.evidence.findLast((item) => item.excerpt)
      return {
        id: proposal.id,
        text: proposal.text,
        insert: `- ${proposal.text}`,
        anchor: anchorSuggestion(page.text, nodes, proposal, key),
        count: proposal.count,
        origin: proposal.origin,
        mergeRequests: [
          ...new Set(
            proposal.evidence.flatMap((item) => (item.mergeRequest ? [item.mergeRequest] : [])),
          ),
        ],
        ...(quoted?.excerpt && {
          quote: {
            excerpt: quoted.excerpt,
            ...(quoted.mergeRequest && { mergeRequest: quoted.mergeRequest }),
            ...(quoted.noteUrl && { noteUrl: quoted.noteUrl }),
          },
        }),
      }
    })
    const warnings: ReviewRulesPageView['warnings'] = []
    if (page.incomplete)
      warnings.push({
        message:
          "The repository's files could not be read, so this page may miss @./REVIEW.md. Saving waits until they can be read.",
      })
    if (!nodes.some((node) => node.kind === 'block' && node.id === 'defaults'))
      warnings.push({ message: 'Holtkeeper defaults are not on the page: they are read first.' })
    const directives = directiveViews(repo, nodes, includes, files)
    if (directives.length > MAX_PAGE_DIRECTIVES)
      warnings.push({ message: `A page holds at most ${MAX_PAGE_DIRECTIVES} includes and blocks.` })
    for (const directive of directives)
      if (directive.status !== 'ok' && directive.status !== 'forbidden')
        warnings.push({ line: directive.line, message: `${directive.label}: ${directive.status}` })
    const checks = imageChecksCount(blocks.assets)
    return {
      repo: key,
      text: page.text,
      stored: !page.computed,
      version: page.stored?.version ?? 0,
      ...(page.stored && { updatedAt: page.stored.updatedAt, updatedBy: page.stored.updatedBy }),
      directives,
      defaults: {
        on: reviewDefaults.length - blocks.defaultsOff.length,
        total: reviewDefaults.length,
      },
      imageChecks: { enabled: blocks.assets.enabled, ...checks },
      suggestions,
      warnings,
      assets: blocks.assets,
      assetsInherited: blocks.assetsInherited,
      ...(blocks.assetsSettingId && { assetsSettingId: blocks.assetsSettingId }),
    }
  }

  const preview: ReviewPageService['preview'] = async (repo, at, canRead) => {
    const self = repoKey(repo)
    const own = await readOwn(repo)
    const files = own.files
    const nodes =
      'include' in at
        ? parseRulesPage(at.include.trim())
        : parseRulesPage((await pageFrom(repo, own)).text)
    const node = nodes.find(
      (item) => item.kind === 'include' && ('include' in at || item.line === at.line),
    )
    if (node?.kind !== 'include') return undefined
    const { line } = node
    const { target } = node
    const local =
      target.kind === 'local' ? files.find((file) => file.path === target.path) : undefined
    const [include]: (ResolvedInclude | undefined)[] = local
      ? [{ line, target, status: 'ok', text: local.text }]
      : await resolveIncludes(repo, [node], { canRead })
    const label = includeLabel(node.target, self, self)
    if (!include || include.status !== 'ok')
      return { label, text: '', sections: [], rules: 0, status: include?.status ?? 'missing' }
    const raw = include.page
      ? printRulesPage(
          include.page.nodes.map((item) =>
            item.kind === 'text'
              ? item
              : {
                  kind: 'text' as const,
                  line: item.line,
                  text: `[${item.kind === 'block' ? directiveOf({ block: item.id }) : includeLabel(item.target, node.target.kind === 'page' ? node.target.repo : self, self)}]`,
                },
          ),
        )
      : (include.text ?? '')
    const text = cutText(raw, PREVIEW_CHARS)
    const owner = node.target.kind === 'local' ? repo : repoRefOf(node.target.repo)
    const url =
      node.target.kind !== 'page' && owner
        ? forgeOf(owner.forge)?.fileWebUrl?.(owner.path, node.target.path, include.ref ?? 'HEAD')
        : undefined
    return {
      label,
      text,
      sections: sectionsOf(raw).map((section) => section.heading),
      rules: countRules(raw),
      ...(url && { url }),
      ...(include.ref && { ref: include.ref }),
      status: 'ok',
    }
  }

  return {
    repoFiles,
    pageOf,
    resolveIncludes,
    resolveForReview,
    effective,
    view,
    preview,
    includesOf,
  }
}
