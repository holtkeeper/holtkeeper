import { bumpFor } from '@holtkeeper/commit-conventions'
import type { DiffFile, GitForge, MergeRequestRecord, RepoRef } from '@holtkeeper/forge'

import { findTickets, parseCommit } from './conventional.ts'
import { bumpSemver, compareVersions, parseSemver } from './version.ts'

/** How a release overview groups the merge requests inside a release. */
export type ChangeGroup = 'features' | 'fixes' | 'internal'

const FEATURE_TYPES = new Set(['feat'])
const FIX_TYPES = new Set(['fix', 'perf'])
const FEATURE_BRANCH = /^(?:feat|feature|features)[/-]/iu
const FIX_BRANCH = /^(?:fix|bugfix|hotfix)[/-]/iu

/**
 * The group of a merge request from its Conventional Commits title (`feat` → features, `fix` and
 * `perf` → fixes), else from its source branch prefix (`feature/`, `fix/`, `hotfix/`), else
 * internal; `breaking` for `type!:` titles and `BREAKING CHANGE:` footers in the description.
 */
export function changeGroupOf(mr: { title: string; description?: string; sourceBranch?: string }): {
  group: ChangeGroup
  breaking: boolean
} {
  const type = parseCommit(mr.title).type
  const breaking = bumpFor({ title: mr.title, body: mr.description ?? '' }) === 'major'
  if (type && FEATURE_TYPES.has(type)) return { group: 'features', breaking }
  if (type && FIX_TYPES.has(type)) return { group: 'fixes', breaking }
  if (!type && mr.sourceBranch && FEATURE_BRANCH.test(mr.sourceBranch))
    return { group: 'features', breaking }
  if (!type && mr.sourceBranch && FIX_BRANCH.test(mr.sourceBranch))
    return { group: 'fixes', breaking }
  return { group: 'internal', breaking }
}

/** A version the release could get, and why. The version stays a suggestion. */
export interface SuggestedVersion {
  version: string
  bump: 'major' | 'minor' | 'patch'
  features: number
  fixes: number
  breaking: number
  internal: number
}

/**
 * The next semantic version after `latest` (`0.1.0` without one): any breaking change bumps the
 * major version (the minor one while it is 0), any feature the minor one, anything else the patch.
 */
export function suggestVersion(
  latest: string | undefined,
  changes: readonly { group: ChangeGroup; breaking: boolean }[],
): SuggestedVersion {
  const count = (test: (change: (typeof changes)[number]) => boolean) => changes.filter(test).length
  const breaking = count((change) => change.breaking)
  const features = count((change) => change.group === 'features')
  const fixes = count((change) => change.group === 'fixes')
  const internal = count((change) => change.group === 'internal')
  const base = latest && parseSemver(latest) ? latest : undefined
  const zero = base?.startsWith('0.') ?? true
  const bump = breaking ? (zero ? 'minor' : 'major') : features ? 'minor' : 'patch'
  const version = base ? bumpSemver(base, bump) : '0.1.0'
  return { version, bump, features, fixes, breaking, internal }
}

const TAG = /^(.*?)(\d+\.\d+\.\d+)$/u

/**
 * How the repository names version tags: the most common prefix of its plain `x.y.z` tags (`v`,
 * `release-`, or none), and its newest version under that prefix. `v` when no tag names a version.
 */
export function tagStyleOf(tags: readonly { name: string; committedAt?: string }[]): {
  prefix: string
  latest?: { tag: string; version: string; at?: string }
} {
  const versions = tags.flatMap((tag) => {
    const match = TAG.exec(tag.name)
    return match?.[2] !== undefined
      ? [{ tag: tag.name, prefix: match[1] ?? '', version: match[2], at: tag.committedAt }]
      : []
  })
  if (!versions.length) return { prefix: 'v' }
  const counts = new Map<string, number>()
  for (const each of versions) counts.set(each.prefix, (counts.get(each.prefix) ?? 0) + 1)
  const prefix =
    [...counts].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'v'
  const newest = versions
    .filter((each) => each.prefix === prefix)
    .toSorted((a, b) => compareVersions(b.version, a.version))[0]
  return newest
    ? {
        prefix,
        latest: { tag: newest.tag, version: newest.version, ...(newest.at && { at: newest.at }) },
      }
    : { prefix }
}

/**
 * GitLab's new-tag form for `tag` on `ref`, both values URL-encoded:
 * `<project web url>/-/tags/new?ref=<ref>&tag_name=<tag>`.
 */
export const newTagUrl = (projectWebUrl: string, ref: string, tag: string) =>
  `${projectWebUrl.replace(/\/+$/u, '')}/-/tags/new?ref=${encodeURIComponent(ref)}&tag_name=${encodeURIComponent(tag)}`

/** A merge request that landed on the release's source branch and ships with the release. */
export interface ReleaseMergeRequest {
  id: number
  title: string
  description: string
  author: string
  webUrl: string
  sourceBranch: string
  mergedAt?: string
  tickets: string[]
  group: ChangeGroup
  breaking: boolean
}

/** Most commits `releaseMergeRequests` reads; past it the result is `capped`. */
export const RELEASE_COMMIT_CAP = 300
const MR_CAP = 200

/**
 * The merge requests a release brings: merged into `source` with a merge, squash or head commit
 * among the commits on `source` that `target` lacks (at most 300 commits), or named by those
 * commits' messages. Oldest merge first. Empty when the forge cannot list commits or merge requests.
 */
export async function releaseMergeRequests(
  forge: Pick<GitForge, 'listCommits' | 'listMergeRequests'>,
  repo: RepoRef,
  branches: { source: string; target: string },
): Promise<{ mergeRequests: ReleaseMergeRequest[]; commits: number; capped: boolean }> {
  if (!forge.listCommits || !forge.listMergeRequests)
    return { mergeRequests: [], commits: 0, capped: false }
  const commits = await forge.listCommits(repo.path, {
    ref: branches.source,
    since: branches.target,
    limit: RELEASE_COMMIT_CAP + 1,
  })
  const range = commits.slice(0, RELEASE_COMMIT_CAP)
  if (!range.length) return { mergeRequests: [], commits: 0, capped: false }
  const shas = new Set(range.map((commit) => commit.sha))
  const named = new Set(
    range.flatMap((commit) => {
      const newline = commit.message.indexOf('\n')
      return parseCommit(commit.title, newline < 0 ? '' : commit.message.slice(newline + 1))
        .mergeRequests
    }),
  )
  const oldest = range.at(-1)?.authoredAt
  const merged = await forge.listMergeRequests(repo.path, {
    state: 'merged',
    targetBranch: branches.source,
    ...(oldest && {
      updatedAfter: new Date(Date.parse(oldest) - 86_400_000).toISOString(),
    }),
    limit: MR_CAP,
  })
  const inside = (mr: MergeRequestRecord) =>
    [mr.mergeCommitSha, mr.squashCommitSha, mr.headSha].some((sha) => sha && shas.has(sha)) ||
    named.has(mr.id)
  const mergeRequests = merged
    .filter(inside)
    .toSorted((a, b) => (a.mergedAt ?? '').localeCompare(b.mergedAt ?? '') || a.id - b.id)
    .map((mr): ReleaseMergeRequest => ({
      id: mr.id,
      title: mr.title,
      description: mr.description,
      author: mr.author,
      webUrl: mr.webUrl,
      sourceBranch: mr.sourceBranch,
      ...(mr.mergedAt && { mergedAt: mr.mergedAt }),
      tickets: findTickets(`${mr.title}\n${mr.sourceBranch}`).filter((id) => !id.startsWith('#')),
      ...changeGroupOf(mr),
    }))
  return { mergeRequests, commits: range.length, capped: commits.length > RELEASE_COMMIT_CAP }
}

/** A dependency a release adds, removes or moves to another version. */
export interface DependencyChange {
  name: string
  change: 'added' | 'removed' | 'updated'
  from?: string
  to?: string
  file: string
}

/** What a release changes outside code, read from its diff. */
export interface OutsideCode {
  dependencies: DependencyChange[]
  /** Variables added to env example files, with the value written there. */
  envVars: { name: string; value: string; file: string }[]
  /** Added migration files. */
  migrations: string[]
  /** Tables each added migration file creates (`CREATE TABLE`), for those that create any. */
  migrationTables?: { path: string; tables: string[] }[]
}

const VERSION_VALUE = /^(?:[~^<>=]*\s*v?\d|workspace:|npm:|\*$|latest$|next$)/u
const JSON_DEP = /^([+-])\s*"((?:@[\w.-]+\/)?[\w.-]+)"\s*:\s*"([^"]+)"/u
const GO_DEP = /^([+-])\s*(?:require\s+)?([\w.-]+\.[\w.-]+(?:\/[\w.\-~]+)*)\s+(v[\w.\-+]+)/u
const ENV_FILE =
  /(?:^|\/)(?:\.env\.(?:example|sample|template|dist)|[\w.-]*\.env\.example|env\.example)$/iu
const ENV_LINE = /^\+\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/u
const CREATE_TABLE = /^\+\s*create\s+table\s+(?:if\s+not\s+exists\s+)?([\w."`]+)/iu
const MIGRATION = /(?:^|\/)(?:migrations?|migrate)\/[^/]+\.(?:sql|ts|js|go|py|rb|php|kt|java)$/iu
const NOT_DEPS = new Set(['version', 'name', 'node', 'npm', 'pnpm', 'yarn', 'bun'])

const diffLines = (file: DiffFile) =>
  file.diff.split('\n').filter((line) => /^[+-]/u.test(line) && !/^(?:\+\+\+|---)/u.test(line))

function dependencyChanges(file: DiffFile): DependencyChange[] {
  const path = file.newPath || file.oldPath
  const json = /(?:^|\/)package\.json$/u.test(path)
  const go = /(?:^|\/)go\.mod$/u.test(path)
  if (!json && !go) return []
  const removed = new Map<string, string>()
  const added = new Map<string, string>()
  for (const line of diffLines(file)) {
    const match = (json ? JSON_DEP : GO_DEP).exec(line)
    if (!match?.[2] || !match[3]) continue
    if (json && (NOT_DEPS.has(match[2]) || !VERSION_VALUE.test(match[3]))) continue
    ;(match[1] === '+' ? added : removed).set(match[2], match[3])
  }
  const names = [...new Set([...removed.keys(), ...added.keys()])].toSorted()
  return names.flatMap((name): DependencyChange[] => {
    const from = removed.get(name)
    const to = added.get(name)
    if (from === to) return []
    if (from && to) return [{ name, change: 'updated', from, to, file: path }]
    if (to) return [{ name, change: 'added', to, file: path }]
    return from ? [{ name, change: 'removed', from, file: path }] : []
  })
}

/**
 * Dependency changes of `package.json` and `go.mod` files (version ranges only, so scripts and
 * the package's own version stay out), variables added to env example files and added migration
 * files, from a release's diff.
 */
export function outsideCodeOf(files: readonly DiffFile[]): OutsideCode {
  const dependencies = files.flatMap(dependencyChanges)
  const envVars = files.flatMap((file) => {
    if (!ENV_FILE.test(file.newPath)) return []
    const removed = new Set(
      diffLines(file).flatMap((line) => {
        const match = /^-\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/u.exec(line)
        return match?.[1] ? [match[1]] : []
      }),
    )
    return diffLines(file).flatMap((line) => {
      const match = ENV_LINE.exec(line)
      return match?.[1] && !removed.has(match[1])
        ? [{ name: match[1], value: (match[2] ?? '').trim(), file: file.newPath }]
        : []
    })
  })
  const added = files.filter((file) => file.status === 'added' && MIGRATION.test(file.newPath))
  const migrations = added.map((file) => file.newPath)
  const migrationTables = added.flatMap((file) => {
    const tables = [
      ...new Set(
        diffLines(file).flatMap((line) => {
          const match = CREATE_TABLE.exec(line)
          return match?.[1] ? [match[1].replace(/["`]/g, '')] : []
        }),
      ),
    ]
    return tables.length ? [{ path: file.newPath, tables }] : []
  })
  return { dependencies, envVars, migrations, ...(migrationTables.length && { migrationTables }) }
}
