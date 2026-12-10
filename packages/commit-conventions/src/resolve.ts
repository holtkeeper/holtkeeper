import type { GitForge, PushRules } from '@holtkeeper/forge'

import { checkBranchName, checkCommitMessage } from './check.ts'
import {
  type HistoryBranch,
  type HistoryCommit,
  commitTemplate,
  inferBranchRules,
  inferCommitRules,
} from './infer.ts'
import type {
  BranchRules,
  CommitConventions,
  CommitRules,
  Consulted,
  PatternRule,
} from './types.ts'

/** The forge reads conventions need; every optional one is skipped when missing. */
export type ConventionsForge = Pick<
  GitForge,
  'getRepository' | 'listCommits' | 'listBranches' | 'getPushRules'
>

/** Inputs of `commitConventions`. */
export interface CommitConventionsInput {
  forge: ConventionsForge
  /** Path of the repository on the forge. */
  repo: string
  /** How `repo` is named in the result; default `repo`. */
  label?: string
  /** How many commits of the default branch to analyze. Default 100. */
  commits?: number
}

const settled = async <T>(work: Promise<T> | undefined): Promise<T | undefined> => {
  try {
    return await work
  } catch {
    return undefined
  }
}

function pushPatterns(rules: PushRules | undefined) {
  const commit: PatternRule[] = []
  const branch: PatternRule[] = []
  if (rules?.commitMessage) commit.push({ source: 'push-rules', pattern: rules.commitMessage })
  if (rules?.commitMessageNegative)
    commit.push({ source: 'push-rules', pattern: rules.commitMessageNegative, negative: true })
  if (rules?.branchName) branch.push({ source: 'push-rules', pattern: rules.branchName })
  return { commit, branch }
}

const clean = (examples: Iterable<string>, limit: number) => [...new Set(examples)].slice(0, limit)

const sourcesOf = (rules: object) =>
  Object.fromEntries(
    Object.entries(rules)
      .filter(([, value]) => value !== undefined)
      .map(([field]) => [field, 'history' as const]),
  )

/**
 * The commit and branch conventions of a repository: the forge's push rule patterns plus rules
 * inferred from the recent commits and branches of the default branch. Sources the forge cannot
 * read are skipped, so the result may be empty; `pushRules` says whether push rules were read,
 * absent or not readable with the token. Examples are real titles and branch names that break no
 * rule, newest first.
 */
export async function commitConventions(input: CommitConventionsInput): Promise<CommitConventions> {
  const { forge, repo } = input
  const limit = input.commits ?? 100
  const repository = await forge.getRepository(repo)
  const ref = repository.defaultBranch

  const [pushRules, commits, branches] = await Promise.all([
    forge.getPushRules ? settled(forge.getPushRules(repo)) : undefined,
    settled(forge.listCommits?.(repo, { ref, limit })),
    settled(forge.listBranches?.(repo)),
  ])

  const consulted: Consulted[] = []
  const read = pushRules?.status === 'read' ? pushRules.rules : undefined
  const push = pushPatterns(read)
  if (read) consulted.push({ source: 'push-rules', detail: 'push rules of the forge' })

  const inferredCommits = inferCommitRules((commits ?? []) satisfies HistoryCommit[])
  const inferredBranches = inferBranchRules((branches ?? []) satisfies HistoryBranch[])
  if (commits)
    consulted.push({ source: 'history', detail: `last ${commits.length} commits on ${ref}` })
  if (branches)
    consulted.push({ source: 'history', detail: `${inferredBranches.analyzed} branches` })

  const commitRules: CommitRules = { ...inferredCommits.rules }
  delete commitRules.template
  if (commitRules.conventional || commitRules.ticket)
    commitRules.template = commitTemplate(commitRules)
  const commit = {
    rules: commitRules,
    sources: sourcesOf(commitRules),
    patterns: push.commit,
    examples: [] as string[],
  }
  const branchRules: BranchRules = { ...inferredBranches.rules }
  const branch = {
    rules: branchRules,
    sources: sourcesOf(branchRules),
    patterns: push.branch,
    examples: [] as string[],
  }

  commit.examples = clean(
    (commits ?? [])
      .filter((record) => record.parents.length < 2)
      .filter((record) => checkCommitMessage(commit, record.message).length === 0)
      .map((record) => record.title),
    8,
  )
  branch.examples = clean(
    (branches ?? [])
      .filter((record) => !record.default && !record.protected)
      .toSorted((a, b) => b.committedAt.localeCompare(a.committedAt))
      .filter((record) => checkBranchName(branch, record.name).length === 0)
      .map((record) => record.name),
    5,
  )

  return {
    repo: input.label ?? repo,
    commit,
    branch,
    ...(commits
      ? {
          history: {
            ref,
            commits: commits.length,
            analyzed: inferredCommits.analyzed,
            conventionalShare: inferredCommits.conventionalShare,
            ticketShare: inferredCommits.ticketShare,
            types: inferredCommits.types,
            scopes: inferredCommits.scopes,
            branches: inferredBranches.analyzed,
          },
        }
      : {}),
    pushRules: forge.getPushRules ? (pushRules?.status ?? 'unknown') : 'unknown',
    consulted,
  }
}
