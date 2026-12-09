import type { Principal, RepoTarget } from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'

import { type ServerDeps, repoTarget } from './context.ts'
import { releaseServiceFor } from './releases.ts'
import { createRulesResolver } from './rules.ts'
import type { ReleaseToolsAccess } from './tools/releases.ts'
import { canSee } from './visibility.ts'

/** Options of `releaseToolsAccess`. */
export interface ReleaseToolsAccessOptions {
  /** Who reads: an MCP caller, or a pseudo principal for internal agents. */
  principal: Principal
  /** Whether the caller may read the release state of a configured repository. */
  canRead: (repo: RepoTarget) => boolean
}

/**
 * What the `releases` toolset reads for one caller, over the server's release service: settings,
 * the repository's rules for release notes, status and changes of the repositories `canRead` lets
 * it read. Read only.
 */
export function releaseToolsAccess(
  deps: ServerDeps,
  options: ReleaseToolsAccessOptions,
): ReleaseToolsAccess {
  const { config, store } = deps
  const releases = releaseServiceFor(deps)
  const resolveRules = createRulesResolver({ store, config, now: deps.now })
  const { principal } = options

  const repoOf = (value: string): RepoRef | undefined => {
    const separator = value.indexOf(':')
    if (separator < 1 || separator === value.length - 1) return undefined
    const repo = { forge: value.slice(0, separator), path: value.slice(separator + 1) }
    if (!config.forges[repo.forge]) return undefined
    return options.canRead(repoTarget(config, repo)) ? repo : undefined
  }

  return {
    repoOf,
    settings: (repo) => releases.settingsOf(repo),
    rules: async (repo) =>
      (await resolveRules({ repo: repoTarget(config, repo), agent: 'release' })).text.trim(),
    status: (repo) => releases.view(principal, repo),
    changes: (repo, range) => releases.changesWithDependencies(repo, range, { publicApi: true }),
  }
}

const agentPrincipal: Principal = { id: 'agent', name: 'agent', provider: 'agent', grants: [] }

/**
 * Release tools for an internal agent working on `repo`: the release state of that repository and
 * of repositories sharing an owner team with it, narrowed to what `requester` may `releases:read`
 * when a person asked.
 */
export function agentReleaseAccess(
  deps: ServerDeps,
  repo: RepoTarget,
  requester?: Principal,
): ReleaseToolsAccess {
  return releaseToolsAccess(deps, {
    principal: agentPrincipal,
    canRead: (other) =>
      ((other.forge === repo.forge && other.path === repo.path) ||
        other.teams.some((team) => repo.teams.includes(team))) &&
      (!requester || canSee(requester, 'releases:read', other)),
  })
}
