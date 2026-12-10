import type { Principal } from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'

import { type ServerDeps } from './context.ts'
import { releaseServiceFor } from './releases.ts'
import type { ReleaseToolsAccess } from './tools/releases.ts'

/** Options of `releaseToolsAccess`. */
export interface ReleaseToolsAccessOptions {
  /** Who reads: an MCP caller. */
  principal: Principal
  /** Whether the caller may read the release state of a configured repository. */
  canRead: (repo: RepoRef) => boolean
}

/**
 * What the `releases` toolset reads for one caller, over the server's release service: settings,
 * status and changes of the repositories `canRead` lets it read. Read only.
 */
export function releaseToolsAccess(
  deps: ServerDeps,
  options: ReleaseToolsAccessOptions,
): ReleaseToolsAccess {
  const { config } = deps
  const releases = releaseServiceFor(deps)
  const { principal } = options

  const repoOf = (value: string): RepoRef | undefined => {
    const separator = value.indexOf(':')
    if (separator < 1 || separator === value.length - 1) return undefined
    const repo = { forge: value.slice(0, separator), path: value.slice(separator + 1) }
    if (!config.forges[repo.forge]) return undefined
    return options.canRead(repo) ? repo : undefined
  }

  return {
    repoOf,
    settings: (repo) => releases.settingsOf(repo),
    status: (repo) => releases.view(principal, repo),
    changes: (repo, range) => releases.changesWithDependencies(repo, range, { publicApi: true }),
  }
}
