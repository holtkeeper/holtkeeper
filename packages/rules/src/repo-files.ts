import { globMatches } from '@holtkeeper/access'

import { type FrontmatterValue, globList, parseFrontmatter } from './frontmatter.ts'

/** When a repository rules file reaches the review: `always`, or when a touched file matches its `globs` (`files`). */
export type RuleActivation = 'always' | 'files'

/** `review`: a REVIEW.md (root or nested); `context`: any other rules file (AGENTS.md, Cursor rules, ...). */
export type RepoRuleFileKind = 'review' | 'context'

/** A rules file of a repository, parsed. */
export interface RepoRuleFile {
  /** Repository-relative path. */
  path: string
  /** The Markdown body, frontmatter removed. */
  text: string
  kind: RepoRuleFileKind
  activation: RuleActivation
  /** Path globs for `files`; empty otherwise. */
  globs: string[]
  /** Set when the text is the merge request's target-branch version, not the head's. */
  targetBranch?: boolean
}

/** Rules files at the repository root that always apply, in the order the review reads them. */
export const ROOT_RULE_FILES = [
  'REVIEW.md',
  'AGENTS.md',
  'CLAUDE.md',
  '.github/copilot-instructions.md',
  'CONTRIBUTING.md',
] as const

/** The root REVIEW.md path. */
export const REVIEW_MD = 'REVIEW.md'

/** Most rules files read from one repository. */
export const MAX_RULE_FILES = 60

const NESTED = new Set(['AGENTS.md', 'CLAUDE.md', REVIEW_MD])
const SKIPPED_DIRS = /(?:^|\/)(?:node_modules|vendor|dist|build|\.git)\//

const DIRECTORY_RULES: { prefix: string; test: RegExp }[] = [
  { prefix: '.github/instructions/', test: /\.instructions\.md$/ },
  { prefix: '.cursor/rules/', test: /\.mdc?$/ },
  { prefix: '.agents/rules/', test: /\.mdc?$/ },
  { prefix: '.claude/rules/', test: /\.md$/ },
  { prefix: '.windsurf/rules/', test: /\.md$/ },
  { prefix: '.continue/rules/', test: /\.md$/ },
]

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** The folder of a repository-relative path; empty for root files. */
export const folderOf = (path: string): string =>
  path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''

const inRuleDirectory = (path: string) =>
  DIRECTORY_RULES.some((rule) => path.startsWith(rule.prefix))

/** Whether `path` is a REVIEW.md, at the root or nested. */
export const isReviewMdPath = (path: string): boolean =>
  baseName(path) === REVIEW_MD && !inRuleDirectory(path) && !SKIPPED_DIRS.test(path)

/** Whether `path` (repository-relative) is a rules file Holtkeeper reads. */
export function isRuleFilePath(path: string): boolean {
  if (SKIPPED_DIRS.test(path)) return false
  if ((ROOT_RULE_FILES as readonly string[]).includes(path)) return true
  if (NESTED.has(baseName(path)) && !inRuleDirectory(path)) return true
  return DIRECTORY_RULES.some((rule) => path.startsWith(rule.prefix) && rule.test.test(path))
}

const rank = (path: string) => {
  const index = (ROOT_RULE_FILES as readonly string[]).indexOf(path)
  if (index !== -1) return index
  return isReviewMdPath(path) ? ROOT_RULE_FILES.length : ROOT_RULE_FILES.length + 1
}

/**
 * The rules files among `paths` (a repository listing), at most `MAX_RULE_FILES`: root files in
 * `ROOT_RULE_FILES` order, then nested REVIEW.md files, then the other nested and directory files,
 * each group by path.
 */
export function ruleFilePaths(paths: readonly string[]): string[] {
  return paths
    .filter(isRuleFilePath)
    .toSorted((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_RULE_FILES)
}

/** Most document paths `docPaths` returns. */
export const MAX_DOC_PATHS = 200

const DOC_FILE = /\.(?:md|mdx|txt)$/i

const docRank = (path: string) => (!path.includes('/') ? 0 : path.startsWith('docs/') ? 1 : 2)

/**
 * The documents among `paths` that are not rules files (`.md`, `.mdx`, `.txt` outside vendored
 * and build folders): root files first, then `docs/**`, then the rest, each by path. `total`
 * counts all of them; `paths` holds at most `max` (default `MAX_DOC_PATHS`).
 */
export function docPaths(
  paths: readonly string[],
  max = MAX_DOC_PATHS,
): { paths: string[]; total: number } {
  const docs = paths.filter(
    (path) => DOC_FILE.test(path) && !SKIPPED_DIRS.test(path) && !isRuleFilePath(path),
  )
  return {
    paths: docs
      .toSorted((a, b) => docRank(a) - docRank(b) || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, max),
    total: docs.length,
  }
}

const ALL_FILES = new Set(['**', '**/*', '*'])

type Placement = { activation: RuleActivation; globs: string[] }

const filesOrAlways = (globs: string[], always: boolean): Placement | undefined => {
  if (globs.some((glob) => ALL_FILES.has(glob))) return { activation: 'always', globs: [] }
  if (globs.length) return { activation: 'files', globs }
  return always ? { activation: 'always', globs: [] } : undefined
}

const placementOf = (
  path: string,
  data: Record<string, FrontmatterValue>,
): Placement | undefined => {
  if ((ROOT_RULE_FILES as readonly string[]).includes(path))
    return { activation: 'always', globs: [] }
  if (NESTED.has(baseName(path)) && !inRuleDirectory(path))
    return { activation: 'files', globs: [`${folderOf(path)}/**`] }
  if (path.startsWith('.github/instructions/')) {
    if (data.excludeAgent === 'code-review') return undefined
    return filesOrAlways(globList(data.applyTo), false)
  }
  if (path.startsWith('.claude/rules/')) return filesOrAlways(globList(data.paths), true)
  if (path.startsWith('.windsurf/rules/')) {
    if (data.trigger === 'always_on') return { activation: 'always', globs: [] }
    if (data.trigger === 'glob') return filesOrAlways(globList(data.globs), false)
    return undefined
  }
  if (data.alwaysApply === true) return { activation: 'always', globs: [] }
  return filesOrAlways(globList(data.globs), false)
}

/**
 * Parses one rules file. Root files always apply; a nested `REVIEW.md`, `AGENTS.md` or
 * `CLAUDE.md` applies to files under its folder; `.github/instructions` files follow `applyTo`
 * (`excludeAgent: code-review` skips the file); Cursor, `.agents`, and Continue rules follow
 * `alwaysApply` and `globs`; Claude Code rules follow `paths`, otherwise always; Windsurf rules
 * follow `trigger`. A file that applies only on request or by hand, or whose body is blank,
 * returns `undefined`.
 */
export function parseRuleFile(path: string, text: string): RepoRuleFile | undefined {
  const { data, body } = parseFrontmatter(text)
  if (!body) return undefined
  const placement = placementOf(path, data)
  if (!placement) return undefined
  return { path, text: body, kind: isReviewMdPath(path) ? 'review' : 'context', ...placement }
}

/** Where `readRepoRules` gets a repository's files: a listing and a reader. */
export interface RuleFileSource {
  /** Every repository-relative file path, or at least every rules file. */
  paths: readonly string[]
  read(path: string): Promise<string | undefined>
}

/** Reads and parses the rules files of a repository, in `ruleFilePaths` order. */
export async function readRepoRules(source: RuleFileSource): Promise<RepoRuleFile[]> {
  const paths = ruleFilePaths(source.paths)
  const texts = await Promise.all(paths.map((path) => source.read(path)))
  return paths.flatMap((path, index) => {
    const text = texts[index]
    const parsed = text === undefined ? undefined : parseRuleFile(path, text)
    return parsed ? [parsed] : []
  })
}

/** Whether any of `files` matches any of `globs`. */
export const filesMatch = (globs: readonly string[], files: readonly string[]): boolean =>
  globs.some((glob) => files.some((file) => globMatches(glob, file)))
