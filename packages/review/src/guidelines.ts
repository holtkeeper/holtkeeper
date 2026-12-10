import { join } from 'node:path'

import type { CommandRunner } from '@holtkeeper/exec'
import type { GitForge } from '@holtkeeper/forge'
import { ROOT_RULE_FILES, type RepoRuleFile, parseRuleFile, readRepoRules } from '@holtkeeper/rules'

async function checkoutPaths(
  runner: CommandRunner,
  dir: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const listed = await runner
    .run(['git', 'ls-files'], { cwd: dir, ...(signal && { signal }) })
    .catch(() => undefined)
  const tracked = listed?.exitCode === 0 ? listed.stdout.split('\n').filter(Boolean) : []
  const present = await Promise.all(
    ROOT_RULE_FILES.map(async (path) => ((await Bun.file(join(dir, path)).exists()) ? path : '')),
  )
  return [...new Set([...tracked, ...present.filter(Boolean)])]
}

/**
 * The rules files of a checkout (`readRepoRules`): those among the files `git ls-files` lists,
 * plus the root rules files present on disk (all a checkout git cannot list has).
 */
export async function readCheckoutRules(
  runner: CommandRunner,
  dir: string,
  signal?: AbortSignal,
): Promise<RepoRuleFile[]> {
  const paths = await checkoutPaths(runner, dir, signal)
  return readRepoRules({
    paths,
    read: async (path) => {
      const file = Bun.file(join(dir, path))
      return (await file.exists()) ? file.text() : undefined
    },
  })
}

/**
 * `files` with every REVIEW-kind file that `changed` touches replaced by its target-branch version
 * (marked `targetBranch`), so a merge request cannot weaken its own review. A file the target
 * branch lacks is dropped; when the forge read fails the checkout version stays.
 */
export async function withTargetBranchReviewFiles(
  files: readonly RepoRuleFile[],
  changed: readonly string[],
  read: Pick<GitForge, 'readFile'> & { repo: string; ref: string },
): Promise<RepoRuleFile[]> {
  const touched = new Set(changed)
  const out = await Promise.all(
    files.map(async (file): Promise<RepoRuleFile | undefined> => {
      if (file.kind !== 'review' || !touched.has(file.path)) return file
      const text = await read.readFile(read.repo, file.path, read.ref).then(
        (value) => value ?? '',
        () => undefined,
      )
      if (text === undefined) return file
      const parsed = text.trim() ? parseRuleFile(file.path, text) : undefined
      return parsed && { ...parsed, targetBranch: true }
    }),
  )
  return out.filter((file) => file !== undefined)
}
