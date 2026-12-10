import { type RegistryToolset, ToolError, defineTool } from '@holtkeeper/agent-tools'
import {
  type CommitConventions,
  type ConventionsForge,
  checkConventions,
  commitConventions,
  renderCommitConventions,
  renderProblems,
} from '@holtkeeper/commit-conventions'
import type { RepoRef } from '@holtkeeper/forge'
import { z } from 'zod'

import { REPO_FORMS, type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'

/** Commit conventions as `check_commit_message` reads them, for one caller. */
export interface CommitConventionsAccess {
  /** The conventions of `repo` (`forge:path`), or `undefined` when the caller may not read it. */
  conventions(repo: string, commits?: number): Promise<CommitConventions | undefined>
}

/** Inputs of `commitConventionsReader`. */
export interface CommitConventionsDeps {
  /** The forge client of a configured forge id; throws when the forge is unknown. */
  forgeOf: (forge: string) => ConventionsForge
  now: () => Date
  /** How long a result is reused. Default 10 minutes. */
  ttlMs?: number
}

const maxEntries = 500

/**
 * Commit conventions per repository, derived from history and push rules, reused for `ttlMs`.
 * Failed reads are not kept.
 */
export function commitConventionsReader(deps: CommitConventionsDeps) {
  const ttl = deps.ttlMs ?? 10 * 60_000
  const cache = new Map<string, { at: number; value: Promise<CommitConventions> }>()

  return async (repo: RepoRef, commits = 100): Promise<CommitConventions> => {
    const key = `${repo.forge}:${repo.path}:${commits}`
    const now = deps.now().getTime()
    const hit = cache.get(key)
    if (hit && now - hit.at < ttl) return hit.value

    const value = commitConventions({
      forge: deps.forgeOf(repo.forge),
      repo: repo.path,
      label: `${repo.forge}:${repo.path}`,
      commits,
    })
    cache.set(key, { at: now, value })
    void value.catch(() => cache.delete(key))
    for (const [old, cached] of cache)
      if (cache.size > maxEntries || now - cached.at >= ttl) cache.delete(old)
    return value
  }
}

const noRepo = (repo: string) =>
  new ToolError(`No readable repository ${repo}; pass its path, e.g. acme/app.`)

/**
 * The `commits` toolset: `check_commit_message` checks a commit message, branch name or merge
 * request title against the conventions of a repository; without `message` and `branch` it
 * answers the conventions themselves. Answers name repositories by `nameOf`.
 */
export function commitsToolset(
  access: CommitConventionsAccess,
  nameOf: RepoLabel = plainRepoLabel,
): RegistryToolset {
  const conventionsOf = async (repo: string) => {
    const found = await access.conventions(repo)
    if (!found) throw noRepo(plainRepoLabel(repo))
    return { ...found, repo: nameOf(repo) }
  }
  return {
    name: 'commits',
    instructions:
      'check_commit_message verifies commit messages, branch names and merge request titles.',
    tools: [
      defineTool({
        name: 'check_commit_message',
        description:
          'Checks commit messages, branch names and merge request titles against conventions derived from history and GitLab push rules; errors break push rules, warnings only differ from what recent history does. Without message and branch it returns the conventions with examples.',
        input: z.object({
          repo: z.string().min(1).describe(`The repository, ${REPO_FORMS}`),
          message: z
            .string()
            .min(1)
            .optional()
            .describe('The whole commit message or a merge request title'),
          branch: z.string().min(1).optional().describe('A branch name'),
        }),
        run: async ({ repo, message, branch }) => {
          const conventions = await conventionsOf(repo)
          if (!message && !branch) return renderCommitConventions(conventions)
          return renderProblems(
            checkConventions(conventions, {
              ...(message && { message }),
              ...(branch && { branch }),
            }).map(({ target, problems, unchecked }) => ({
              what: target === 'message' ? 'Message' : 'Branch',
              problems,
              unchecked,
            })),
          )
        },
        subject: ({ repo }) => repo,
      }),
    ],
  }
}
