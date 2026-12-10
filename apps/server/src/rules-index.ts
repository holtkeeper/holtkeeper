import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { RepoRef } from '@holtkeeper/forge'
import type { KvStore } from '@holtkeeper/store'

import { repoKey } from './context.ts'
import { readForgeRuleFiles, readRulesIndex, rulesIndexKey } from './review-rules.ts'

const PARALLEL = 4
const STALE_MS = 24 * 3600_000
const REFRESH_BATCH = 50

/** Keeps the rules index (`readRulesIndex`) filled for the include picker. */
export interface RulesIndex {
  /**
   * Indexes up to `max` (default 20) of `repos` that have no entry yet, four at a time; a
   * repository already being indexed in this process is joined, not read twice. Resolves when
   * they are done; failures are skipped.
   */
  ensure(repos: readonly RepoRef[], options?: { max?: number }): Promise<void>
  /**
   * Re-indexes up to 50 of `repos` whose entry is missing or older than a day; when the head
   * did not move, only `checkedAt` changes.
   */
  refresh(repos: readonly RepoRef[]): Promise<void>
  /** Drops the stored head of `repo`, so the next `ensure` or `refresh` reads it again. */
  forget(repo: RepoRef): Promise<void>
}

const inBatches = async (repos: readonly RepoRef[], task: (repo: RepoRef) => Promise<void>) => {
  for (let start = 0; start < repos.length; start += PARALLEL)
    // oxlint-disable-next-line no-await-in-loop -- a few at a time, on purpose
    await Promise.all(repos.slice(start, start + PARALLEL).map(task))
}

/** `RulesIndex` over the KV store and the configured forges. */
export function rulesIndex(deps: {
  kv: KvStore
  config: Pick<HoltkeeperConfig, 'forges'>
  now: () => Date
}): RulesIndex {
  const running = new Map<string, Promise<void>>()

  const index = (repo: RepoRef): Promise<void> => {
    const key = repoKey(repo)
    let run = running.get(key)
    if (run) return run
    run = (async () => {
      const forge = deps.config.forges[repo.forge]?.create()
      if (!forge) return
      await readForgeRuleFiles({
        forge,
        forgeId: repo.forge,
        repo: repo.path,
        kv: deps.kv,
        now: deps.now,
      })
    })()
      .catch(() => undefined)
      .finally(() => running.delete(key))
    running.set(key, run)
    return run
  }

  return {
    async ensure(repos, options) {
      const missing: RepoRef[] = []
      for (const repo of repos) {
        if (missing.length >= (options?.max ?? 20)) break
        // oxlint-disable-next-line no-await-in-loop -- stops at the first `max` missing ones
        if (!(await readRulesIndex(deps.kv, repoKey(repo)))) missing.push(repo)
      }
      await inBatches(missing, index)
    },
    async refresh(repos) {
      const now = deps.now()
      const due: RepoRef[] = []
      for (const repo of repos) {
        if (due.length >= REFRESH_BATCH) break
        // oxlint-disable-next-line no-await-in-loop -- stops at the first batch due
        const entry = await readRulesIndex(deps.kv, repoKey(repo))
        if (!entry || now.getTime() - Date.parse(entry.checkedAt) > STALE_MS) due.push(repo)
      }
      await inBatches(due, async (repo) => {
        const entry = await readRulesIndex(deps.kv, repoKey(repo))
        const forge = deps.config.forges[repo.forge]?.create()
        const head = entry?.head && (await forge?.headCommit?.(repo.path).catch(() => undefined))
        if (entry && head && head === entry.head) {
          await deps.kv.set(
            rulesIndexKey(repoKey(repo)),
            { ...entry, checkedAt: now.toISOString() },
            30 * 24 * 3600,
          )
          return
        }
        await index(repo)
      })
    },
    async forget(repo) {
      const key = repoKey(repo)
      const entry = await readRulesIndex(deps.kv, key)
      if (!entry?.head) return
      const { head: _, ...rest } = entry
      await deps.kv.set(rulesIndexKey(key), rest, 30 * 24 * 3600)
    },
  }
}
