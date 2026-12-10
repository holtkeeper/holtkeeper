import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { RepoRef } from '@holtkeeper/forge'
import type { KvStore } from '@holtkeeper/store'

import { repoKey } from './context.ts'
import {
  type RulesSummaryRow,
  readForgeRuleFiles,
  readRulesIndex,
  readRulesSummaries,
  writeRulesIndex,
} from './review-rules.ts'

const PARALLEL = 4
const STALE_MS = 24 * 3600_000
const REFRESH_BATCH = 50
const FORGOTTEN = new Date(0).toISOString()

/** Keeps the rules index (`readRulesIndex`, `readRulesSummaries`) filled for the include picker. */
export interface RulesIndex {
  /**
   * Indexes up to `max` (default 20) of `repos` that have no entry yet or whose entry was
   * forgotten or is older than a day, missing ones first, four at a time; a repository already
   * being indexed in this process is joined, not read twice. Resolves when they are done;
   * failures are skipped.
   */
  ensure(repos: readonly RepoRef[], options?: { max?: number }): Promise<void>
  /**
   * Indexes every one of `repos` without an entry, then re-indexes up to 50 whose entry was
   * forgotten or is older than a day; when the head did not move, only `checkedAt` changes.
   */
  refresh(repos: readonly RepoRef[]): Promise<void>
  /** Marks the entry of `repo` as out of date, so the next `ensure` or `refresh` reads it again. */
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

  const update = (repo: RepoRef): Promise<void> => {
    const key = repoKey(repo)
    let run = running.get(key)
    if (run) return run
    run = (async () => {
      const forge = deps.config.forges[repo.forge]?.create()
      if (!forge) return
      const entry = await readRulesIndex(deps.kv, key)
      const head = entry?.head && (await forge.headCommit?.(repo.path).catch(() => undefined))
      if (entry && head && head === entry.head) {
        await writeRulesIndex(deps.kv, repo, { ...entry, checkedAt: deps.now().toISOString() })
        return
      }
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

  const sorted = async (repos: readonly RepoRef[]) => {
    const rows = new Map<string, Map<string, RulesSummaryRow>>()
    for (const forge of new Set(repos.map((repo) => repo.forge)))
      // oxlint-disable-next-line no-await-in-loop -- one read per forge
      rows.set(forge, await readRulesSummaries(deps.kv, forge))
    const now = deps.now().getTime()
    const missing: RepoRef[] = []
    const due: RepoRef[] = []
    for (const repo of repos) {
      const row = rows.get(repo.forge)?.get(repo.path)
      if (!row) missing.push(repo)
      else if (now - Date.parse(row.checkedAt) > STALE_MS) due.push(repo)
    }
    return { missing, due }
  }

  return {
    async ensure(repos, options) {
      const { missing, due } = await sorted(repos)
      await inBatches([...missing, ...due].slice(0, options?.max ?? 20), update)
    },
    async refresh(repos) {
      const { missing, due } = await sorted(repos)
      await inBatches([...missing, ...due.slice(0, REFRESH_BATCH)], update)
    },
    async forget(repo) {
      const entry = await readRulesIndex(deps.kv, repoKey(repo))
      if (!entry) return
      const { head: _, ...rest } = entry
      await writeRulesIndex(deps.kv, repo, { ...rest, checkedAt: FORGOTTEN })
    },
  }
}
