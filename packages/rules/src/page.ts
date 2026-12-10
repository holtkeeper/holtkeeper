import { REVIEW_MD, type RepoRuleFile } from './repo-files.ts'

/** Holtkeeper blocks a rules page can place: the defaults and the image checks. */
export type PageBlockId = 'defaults' | 'image-checks'

/** The block ids in the order a computed page places them. */
export const PAGE_BLOCK_IDS: readonly PageBlockId[] = ['defaults', 'image-checks']

/**
 * What an include directive points at: a file of this repository (`local`), a file of another
 * repository (`remote`) or another repository's rules page (`page`). `repo` is `forge:path`.
 */
export type IncludeTarget =
  | { kind: 'local'; path: string }
  | { kind: 'remote'; repo: string; path: string }
  | { kind: 'page'; repo: string }

/**
 * One piece of a rules page. A `text` node keeps every character of its run, line breaks
 * included; a directive node's `raw` is its line without the trailing line break. `line` is the
 * 1-based line the node starts on.
 */
export type PageNode =
  | { kind: 'text'; text: string; line: number }
  | { kind: 'include'; target: IncludeTarget; line: number; raw: string }
  | { kind: 'block'; id: PageBlockId; line: number; raw: string }

/** Most directives (includes and blocks) a page may hold. */
export const MAX_PAGE_DIRECTIVES = 30

/** Most characters of a stored rules page. */
export const MAX_PAGE_CHARS = 100_000

const FORGE = /^[A-Za-z0-9_-]+$/
const REPO = /^[^\s:/]+(?:\/[^\s:/]+)*$/

const validPath = (path: string) => path.length > 0 && !path.includes('\0')

/** The target of a directive line's text after `@`, or `undefined` when it is not canonical. */
function targetOf(body: string): IncludeTarget | { block: PageBlockId } | undefined {
  if (body.startsWith('@')) {
    const id = body.slice(1)
    return id === 'defaults' || id === 'image-checks' ? { block: id } : undefined
  }
  if (body.startsWith('./')) {
    const path = body.slice(2)
    return validPath(path) ? { kind: 'local', path } : undefined
  }
  const colon = body.indexOf(':')
  if (colon < 1) return undefined
  const forge = body.slice(0, colon)
  if (!FORGE.test(forge)) return undefined
  const rest = body.slice(colon + 1)
  const split = rest.indexOf('//')
  const repo = split === -1 ? rest : rest.slice(0, split)
  if (!REPO.test(repo)) return undefined
  if (split === -1) return { kind: 'page', repo: `${forge}:${repo}` }
  const path = rest.slice(split + 2)
  return validPath(path) ? { kind: 'remote', repo: `${forge}:${repo}`, path } : undefined
}

const DIRECTIVE = /^ {0,3}@(\S(?:.*\S)?)[ \t]*\r?$/

/** The directive a single line holds, or `undefined` for text. Ignores code fences. */
export function directiveOfLine(line: string): IncludeTarget | { block: PageBlockId } | undefined {
  const match = DIRECTIVE.exec(line)
  return match?.[1] ? targetOf(match[1]) : undefined
}

/**
 * Splits a rules page into text runs and directive lines. A directive is a whole line outside
 * fenced code blocks, with at most three leading spaces and nothing after the target but spaces;
 * everything else, bare `@name` lines included, is text. `printRulesPage` gives the input back
 * exactly, CRLF included.
 */
export function parseRulesPage(text: string): PageNode[] {
  const nodes: PageNode[] = []
  let fence: string | undefined
  let offset = 0
  let textStart = 0
  const lines = text.split('\n')
  const lineAt = (position: number) => {
    let line = 1
    for (let index = 0; index < position; index++) if (text[index] === '\n') line++
    return line
  }
  const pushText = (end: number) => {
    if (end <= textStart) return
    const run = text.slice(textStart, end)
    const startsAfterDirective = nodes.at(-1)?.kind !== 'text' && nodes.length > 0
    const line = lineAt(textStart) + (startsAfterDirective && run.startsWith('\n') ? 1 : 0)
    nodes.push({ kind: 'text', text: run, line })
  }
  lines.forEach((line, index) => {
    const start = offset
    offset += line.length + 1
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined
      return
    }
    if (marker) {
      fence = marker
      return
    }
    const target = directiveOfLine(line)
    if (!target) return
    pushText(start)
    const node: PageNode =
      'block' in target
        ? { kind: 'block', id: target.block, line: index + 1, raw: line }
        : { kind: 'include', target, line: index + 1, raw: line }
    nodes.push(node)
    textStart = start + line.length
  })
  pushText(text.length)
  return nodes
}

/** The page text of `nodes`; the exact inverse of `parseRulesPage`. */
export function printRulesPage(nodes: readonly PageNode[]): string {
  return nodes.map((node) => (node.kind === 'text' ? node.text : node.raw)).join('')
}

/** The canonical directive line of a target or block, without a line break. */
export function directiveOf(target: IncludeTarget | { block: PageBlockId }): string {
  if ('block' in target) return `@@${target.block}`
  if (target.kind === 'local') return `@./${target.path}`
  if (target.kind === 'remote') return `@${target.repo}//${target.path}`
  return `@${target.repo}`
}

/**
 * A stable key of what an include reads: `forge:path//file` for files (local paths resolved
 * against `self`, the page's own `forge:path`) and `forge:path` for rules pages.
 */
export function includeKey(target: IncludeTarget, self: string): string {
  if (target.kind === 'local') return `${self}//${target.path}`
  if (target.kind === 'remote') return `${target.repo}//${target.path}`
  return target.repo
}

/** The repository (`forge:path`) an include reads from; `self` for local files. */
export const includeRepo = (target: IncludeTarget, self: string): string =>
  target.kind === 'local' ? self : target.repo

/** The path of a `forge:path` repository key, without the forge. */
export const repoPathOf = (repo: string): string => repo.slice(repo.indexOf(':') + 1)

/** A problem `pageProblems` found, on a 1-based page line. */
export interface PageProblem {
  line: number
  message: string
}

/**
 * Problems that keep a page from being saved: a Holtkeeper block placed twice, more than
 * `MAX_PAGE_DIRECTIVES` directives, a local path with `..` or a leading `/`, another-repository
 * syntax for this repository (`self`), and the same include twice.
 */
export function pageProblems(nodes: readonly PageNode[], self: string): PageProblem[] {
  const problems: PageProblem[] = []
  const blocks = new Set<PageBlockId>()
  const includes = new Set<string>()
  let directives = 0
  for (const node of nodes) {
    if (node.kind === 'text') continue
    directives++
    if (directives === MAX_PAGE_DIRECTIVES + 1)
      problems.push({
        line: node.line,
        message: `A page holds at most ${MAX_PAGE_DIRECTIVES} includes and blocks.`,
      })
    if (node.kind === 'block') {
      if (blocks.has(node.id))
        problems.push({ line: node.line, message: `@@${node.id} is already on the page.` })
      blocks.add(node.id)
      continue
    }
    const { target } = node
    if (
      target.kind === 'local' &&
      (target.path.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(target.path))
    )
      problems.push({
        line: node.line,
        message: `${target.path} must be a path inside this repository.`,
      })
    if (target.kind !== 'local' && target.repo === self)
      problems.push({
        line: node.line,
        message:
          target.kind === 'page'
            ? 'A page cannot include itself.'
            : `Use @./${target.path} for a file of this repository.`,
      })
    const key = includeKey(target, self)
    if (includes.has(key))
      problems.push({ line: node.line, message: `${node.raw.trim()} is already included above.` })
    includes.add(key)
  }
  return problems
}

/** A rules link of the time before pages, as `computePage` reads it. */
export interface LegacyRuleLink {
  source: { repo: string; kind: 'file' | 'virtual'; path?: string }
  createdAt?: string
}

/** What `computePage` builds a page from. */
export interface ComputePageInput {
  /** `forge:path` of the repository. */
  self: string
  repoFiles: readonly Pick<RepoRuleFile, 'path'>[]
  /** The virtual REVIEW.md kept before pages, when any. */
  virtual?: { text: string; useVirtual: boolean }
  links: readonly LegacyRuleLink[]
}

const byAge = (a: LegacyRuleLink, b: LegacyRuleLink) =>
  (a.createdAt ?? '').localeCompare(b.createdAt ?? '')

/**
 * The page a repository has before anyone saves one: the defaults block, then `@./REVIEW.md`
 * when the repository has a root REVIEW.md that the virtual one did not replace, or else the
 * virtual REVIEW.md text, then the former links (files oldest first, then rules pages), then the
 * image checks block. Blank parts are left out. Pure.
 */
export function computePage(input: ComputePageInput): string {
  const virtualText = input.virtual?.text.trim() ?? ''
  const hasRoot = input.repoFiles.some((file) => file.path === REVIEW_MD)
  const replaced = Boolean(input.virtual?.useVirtual && virtualText)
  const links = input.links.filter((link) => link.source.repo !== input.self).toSorted(byAge)
  const linkLines = [
    ...links
      .filter((link) => link.source.kind === 'file' && link.source.path)
      .map((link) =>
        directiveOf({
          kind: 'remote',
          repo: link.source.repo,
          path: link.source.path ?? REVIEW_MD,
        }),
      ),
    ...links
      .filter((link) => link.source.kind === 'virtual')
      .map((link) => directiveOf({ kind: 'page', repo: link.source.repo })),
  ]
  const parts = [
    directiveOf({ block: 'defaults' }),
    hasRoot && !replaced ? directiveOf({ kind: 'local', path: REVIEW_MD }) : '',
    replaced || !hasRoot ? virtualText : '',
    [...new Set(linkLines)].join('\n'),
    directiveOf({ block: 'image-checks' }),
  ]
  return `${parts.filter((part) => part).join('\n\n')}\n`
}

/** Page text as the server stores it: LF line breaks and exactly one trailing line break. */
export function normalizePageText(text: string): string {
  const lf = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
  return lf ? `${lf}\n` : ''
}
