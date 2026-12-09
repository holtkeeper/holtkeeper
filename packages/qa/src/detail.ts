import type { DiffFile, GitForge } from '@holtkeeper/forge'

import type { QaChange, QaChangeDetail, QaFileChange } from './model.ts'

/** At most this many files of a change are kept in its detail. */
const FILE_CAP = 300

type DiffForge = Pick<GitForge, 'compareCommits' | 'getMergeRequestDiff'>

/**
 * The diff of one change: the merge request's latest diff while it is open, else the commits
 * from `base` to `head`. Empty for a root commit or when the forge cannot diff.
 */
export async function changeDiff(forge: DiffForge, change: QaChange): Promise<DiffFile[]> {
  if (change.kind === 'open-merge-request' && change.mergeRequest) {
    if (!forge.getMergeRequestDiff) return []
    return (await forge.getMergeRequestDiff(change.repo.path, change.mergeRequest.id)).files
  }
  if (!change.base || !forge.compareCommits) return []
  return forge.compareCommits(change.repo.path, change.base, change.head)
}

const lines = (diff: string, sign: '+' | '-') =>
  diff
    .split('\n')
    .filter((line) => line.startsWith(sign) && !line.startsWith(`${sign}${sign}${sign} `))
    .map((line) => line.slice(1))

/** Added and deleted lines of a unified diff body. */
export function diffStat(diff: string): { additions: number; deletions: number } {
  return { additions: lines(diff, '+').length, deletions: lines(diff, '-').length }
}

/**
 * What a change's diff touches: files with their line counts. Kept small enough to store; the
 * diff itself is not.
 */
export function changeDetail(files: readonly DiffFile[]): QaChangeDetail {
  const kept = files.slice(0, FILE_CAP)
  const fileChanges: QaFileChange[] = kept.map((file) => ({
    path: file.newPath || file.oldPath,
    ...(file.status === 'renamed' && file.oldPath !== file.newPath
      ? { oldPath: file.oldPath }
      : {}),
    status: file.status,
    ...diffStat(file.diff),
    ...(file.binary ? { binary: true } : {}),
  }))
  const partial = files.length > FILE_CAP || files.some((file) => file.collapsed)
  return { files: fileChanges, ...(partial ? { partial: true } : {}) }
}

const skipped =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|go\.sum|Cargo\.lock|composer\.lock|poetry\.lock|uv\.lock|Gemfile\.lock)$|\.(?:min\.(?:js|css)|map|snap|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|zip)$|(?:^|\/)(?:dist|build|vendor|node_modules|__snapshots__|generated)\//u

/**
 * The parts of diffs an agent reads to describe a change, within `budget` characters: source
 * files first in the order given, each cut to `perFile` characters; lockfiles, generated,
 * binary and asset files only by name. Files that did not fit are listed by name at the end.
 */
export function diffExcerpt(
  files: readonly DiffFile[],
  options: { budget?: number; perFile?: number } = {},
): string {
  const budget = options.budget ?? 40_000
  const perFile = options.perFile ?? 6_000
  const parts: string[] = []
  const omitted: string[] = []
  let used = 0
  for (const file of files) {
    const path = file.newPath || file.oldPath
    if (file.binary || file.collapsed || !file.diff || skipped.test(path)) {
      omitted.push(path)
      continue
    }
    const body = file.diff.length > perFile ? `${file.diff.slice(0, perFile)}\n… (cut)` : file.diff
    const part = `--- ${file.status} ${path}\n${body}`
    if (used + part.length > budget) {
      omitted.push(path)
      continue
    }
    used += part.length
    parts.push(part)
  }
  if (omitted.length)
    parts.push(`Not shown: ${omitted.slice(0, 50).join(', ')}${omitted.length > 50 ? ', …' : ''}`)
  return parts.join('\n\n')
}
