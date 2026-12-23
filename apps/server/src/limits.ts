import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { ForgeFetch, RepoRef } from '@holtkeeper/forge'
import {
  type LimitedCredential,
  type Limiter,
  createLimiter,
  limitFetch,
  limitJobs,
  resolveLimitPolicy,
} from '@holtkeeper/limits'
import type { Job, SettingEntry, Store } from '@holtkeeper/store'

import { findProviderCredential, providerReference } from './agent.ts'
import { globalLimits } from './atlassian-limits.ts'

export { globalLimits }

/** Limiter key of a forge that has no stored credential. */
export const forgeLimitKey = (forgeId: string) => `forge:${forgeId}`

/**
 * A `fetch` for one forge credential that draws from the shared limiter. The policy is resolved
 * now (kind defaults plus the global `limits.credentials` entry).
 */
export function limitedFetch(
  limiter: Limiter,
  credential: LimitedCredential,
  entries: readonly SettingEntry[],
  base: ForgeFetch = fetch,
): ForgeFetch {
  const policy = resolveLimitPolicy(credential, globalLimits(entries))
  return limitFetch(base, limiter, credential.id, policy)
}

export interface JobKeysOptions {
  config: HoltkeeperConfig
  store: Store
  limiter?: Limiter
  /** Credential id of a panel forge, by forge id. */
  forgeCredential: (forgeId: string) => string | undefined
  /** Whether the analyzer of a job uses an agent. */
  needsAgent: (analyzer: string) => boolean
}

/**
 * Limiter keys a job uses: its forge's credential (or `forge:<id>` without one) and, for
 * analyzers that use an agent, the AI provider credential the global `llm.provider` names when its
 * scope covers the repository.
 */
export function jobLimitKeys(options: JobKeysOptions) {
  return async (job: Job): Promise<string[]> => {
    const [entries, credentials] = await Promise.all([
      options.store.settings.list(),
      options.store.credentials.list(),
    ])
    const configured = globalLimits(entries)
    const forgeCredId = options.forgeCredential(job.repo.forge)
    const forgeKey = forgeCredId ?? forgeLimitKey(job.repo.forge)
    const forgeCred = forgeCredId ? credentials.find((item) => item.id === forgeCredId) : undefined
    if (forgeCred) options.limiter?.configure(forgeKey, resolveLimitPolicy(forgeCred, configured))
    else if (configured?.[forgeKey]) options.limiter?.configure(forgeKey, configured[forgeKey])
    const keys = [forgeKey]
    if (!options.needsAgent(job.analyzer)) return keys
    const repo: RepoRef = job.repo
    const target = repo
    const reference = providerReference(entries)
    if (!reference) return keys
    const credential = findProviderCredential(credentials, reference, target)
    if (!credential) return keys
    options.limiter?.configure(credential.id, resolveLimitPolicy(credential, configured))
    return [...keys, credential.id]
  }
}

/** The server's shared limiter and the job admission hook built on it. */
export function serverLimits(options: JobKeysOptions) {
  const limiter = options.limiter ?? createLimiter()
  return {
    limiter,
    admission: limitJobs<Job>({ limiter, keysFor: jobLimitKeys({ ...options, limiter }) }),
  }
}
