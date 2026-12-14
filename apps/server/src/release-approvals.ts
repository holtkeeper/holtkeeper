import type { GitForge, RepoRef } from '@holtkeeper/forge'
import { fleetRepositories } from '@holtkeeper/jobs'
import { DEFAULT_RELEASE_BRANCHES, isReleaseIntoStable } from '@holtkeeper/review'
import type { JobTrigger } from '@holtkeeper/store'

import { inFleet } from './access-sync.ts'
import { effectiveApprovals } from './approvals.ts'
import { type ServerDeps, repoKey } from './context.ts'
import { reviewAnalyzerOf } from './review-mode.ts'

const SWEEP_KEY = 'approvals:release-sweep:v1'
const SWEEP_TTL_SECONDS = 365 * 86_400

type ReleaseApprovalDeps = Pick<ServerDeps, 'config' | 'store' | 'now'>

const forgeOf = (deps: Pick<ServerDeps, 'config'>, repo: RepoRef): GitForge | undefined => {
  try {
    return deps.config.forges[repo.forge]?.create()
  } catch {
    return undefined
  }
}

/**
 * Queues a `releaseOnly` review job for `mr` at `mr.headSha` when `repo` is in the fleet with
 * release auto-approve enabled and `mr` is a release merge request into a stable target. Also runs
 * in quiet repositories because switching auto-approve on is an explicit opt-in. Skips duplicate
 * queued jobs for that merge request and commit. Returns the enqueued job ids.
 */
export async function queueReleaseCheck(
  deps: ReleaseApprovalDeps,
  repo: RepoRef,
  mr: { id: number; headSha?: string; sourceBranch: string; targetBranch: string },
  trigger: JobTrigger,
): Promise<string[]> {
  if (!mr.headSha) return []
  if (!inFleet(deps.config, repo.forge, repo.path)) return []
  const approvals = await effectiveApprovals(deps, repo)
  if (approvals.unreadable || !approvals.config.release.enabled) return []
  const forge = forgeOf(deps, repo)
  if (!forge) return []
  const repository = await forge.getRepository(repo.path)
  if (!isReleaseIntoStable(mr, repository.defaultBranch, DEFAULT_RELEASE_BRANCHES)) return []
  const analyzer = reviewAnalyzerOf(deps.config)
  const active = await deps.store.jobs.list({
    status: ['queued'],
    repo,
    analyzer,
    limit: 500,
  })
  if (active.some((job) => (job.ref ?? '') === mr.headSha && job.options.mergeRequest === mr.id))
    return []
  const job = await deps.store.jobs.enqueue({
    analyzer,
    repo,
    ref: mr.headSha,
    options: { mergeRequest: mr.id, releaseOnly: true },
    trigger,
    createdAt: deps.now().toISOString(),
  })
  return [job.id]
}

/**
 * Checks open merge requests across `repos` (or every fleet repository) and queues a
 * `releaseOnly` re-check for each open release MR of a repository with release auto-approve on.
 * Returns the number of queued jobs.
 */
export async function sweepReleaseApprovals(
  deps: ReleaseApprovalDeps,
  repos?: RepoRef[],
  log?: (line: string) => void,
): Promise<number> {
  const targets = repos ?? (await fleetRepositories(deps.config)())
  let queued = 0
  for (const repo of targets) {
    try {
      const approvals = await effectiveApprovals(deps, repo)
      if (approvals.unreadable || !approvals.config.release.enabled) continue
      const forge = forgeOf(deps, repo)
      if (!forge?.listMergeRequests) continue
      const open = await forge.listMergeRequests(repo.path, { state: 'open' })
      for (const mr of open) {
        const ids = await queueReleaseCheck(deps, repo, mr, 'schedule')
        queued += ids.length
      }
    } catch (error) {
      log?.(
        `release sweep: ${repoKey(repo)} failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return queued
}

/**
 * Leader duty that sweeps open release merge requests once per release version (tracked by KV key
 * `approvals:release-sweep:v1`) in the background without blocking startup.
 */
export function startReleaseSweep(
  deps: ReleaseApprovalDeps,
  log?: (line: string) => void,
): () => void {
  void (async () => {
    if (await deps.store.kv?.get(SWEEP_KEY)) return
    await sweepReleaseApprovals(deps, undefined, log)
    await deps.store.kv?.set(SWEEP_KEY, true, SWEEP_TTL_SECONDS)
  })().catch((error: unknown) => {
    log?.(`release sweep failed: ${error instanceof Error ? error.message : String(error)}`)
  })
  return () => {}
}
