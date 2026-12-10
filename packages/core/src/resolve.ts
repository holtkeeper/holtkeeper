import type { RepoRef } from '@holtkeeper/forge'

import type { HoltkeeperConfig } from './config.ts'

/** Facts about a repository from the config's `repos`, such as `{ ssr: false }`. */
export type Traits = Record<string, string | number | boolean>

export interface ResolvedRepo {
  repo: RepoRef
  traits: Traits
}

/** What applies to a repository: its merged traits. */
export function resolveRepo(config: Pick<HoltkeeperConfig, 'repos'>, repo: RepoRef): ResolvedRepo {
  const traits: Traits = {}
  for (const [pattern, entry] of Object.entries(config.repos)) {
    if ((!entry.forge || entry.forge === repo.forge) && new Bun.Glob(pattern).match(repo.path)) {
      Object.assign(traits, entry.traits)
    }
  }
  return { repo, traits }
}
