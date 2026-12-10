import { hasWildcard, patternMatches, splitPattern } from '@holtkeeper/access/paths'
import { type HoltkeeperConfig, fleetPatterns } from '@holtkeeper/core'
import { type RepoRef, forgeErrorStatus } from '@holtkeeper/forge'

/** Which fleet repositories a schedule, trigger or analyzer run targets. Absent = the whole fleet. */
export interface RepoSelection {
  /** Repositories matching one of these path patterns (forge prefix optional). */
  repos?: readonly string[]
}

/** Lists the fleet repositories a selection covers, sorted by forge and path. */
export type ResolveRepos = (selection?: RepoSelection) => Promise<RepoRef[]>

/** The namespace to list for an include glob: everything before its first wildcard segment. */
export function staticPrefix(pattern: string): string {
  const segments = pattern.split('/')
  const index = segments.findIndex((segment) => hasWildcard(segment))
  return (index === -1 ? segments : segments.slice(0, index)).join('/')
}

const globMatches = (globs: readonly string[], path: string) =>
  globs.some((glob) => new Bun.Glob(glob).match(path))

/**
 * Whether the selection covers the repository: a `repos` pattern matches it (forge prefix
 * optional). Everything when `repos` is absent or empty.
 */
export function selectionCovers(selection: RepoSelection | undefined, repo: RepoRef): boolean {
  const repos = selection?.repos ?? []
  return !repos.length || repos.some((pattern) => patternMatches(pattern, repo.forge, repo.path))
}

/** The globs (without forge prefix) worth listing on `forge` for a selection. */
function listedGlobs(
  forge: string,
  selection: RepoSelection | undefined,
  fleet: readonly string[],
): string[] {
  const repos = selection?.repos ?? []
  if (!repos.length) return [...fleet]
  const globs = new Set<string>()
  for (const pattern of repos) {
    const split = splitPattern(pattern)
    if (split.forge === undefined || split.forge === forge) globs.add(split.glob)
  }
  return [...globs]
}

/**
 * Lists the fleet of every configured forge (`fleetPatterns`: the forge's includes minus its
 * excludes), then keeps the repositories `selectionCovers`. Each
 * glob's static prefix is listed with `GitForge.listRepositories`; a pattern without wildcards is
 * one repository, read with `GitForge.getRepository` (one the forge does not know is skipped).
 * Only the patterns a selection can reach are listed. Archived repositories are skipped.
 */
export function fleetRepositories(config: HoltkeeperConfig): ResolveRepos {
  return async (selection) => {
    const found = new Map<string, RepoRef>()
    for (const [forgeId, definition] of Object.entries(config.forges)) {
      const fleet = fleetPatterns(config, forgeId)
      if (!fleet.include.length) continue
      const globs = listedGlobs(forgeId, selection, fleet.include)
      if (!globs.length) continue
      const forge = definition.create()
      const keep = (path: string) =>
        globMatches(fleet.include, path) &&
        !globMatches(fleet.exclude, path) &&
        selectionCovers(selection, { forge: forgeId, path })
      const add = (path: string) => found.set(`${forgeId}:${path}`, { forge: forgeId, path })

      for (const path of globs.filter((glob) => !hasWildcard(glob))) {
        if (!keep(path)) continue
        try {
          // oxlint-disable-next-line no-await-in-loop -- one repository after another keeps rate limits
          const repository = await forge.getRepository(path)
          if (!repository.archived) add(path)
        } catch (error) {
          // A bare pattern applies to every forge; a forge without that repository just lacks it.
          if (forgeErrorStatus(error) !== 404) throw error
        }
      }
      const namespaces = new Set(globs.filter((glob) => hasWildcard(glob)).map(staticPrefix))
      for (const namespace of namespaces) {
        // oxlint-disable-next-line no-await-in-loop -- one listing after another keeps rate limits
        for await (const repository of forge.listRepositories(namespace)) {
          if (!repository.archived && keep(repository.path)) add(repository.path)
        }
      }
    }
    return [...found.values()].toSorted(
      (a, b) => a.forge.localeCompare(b.forge) || a.path.localeCompare(b.path),
    )
  }
}

/** Whether `repo` matches a path pattern such as `work:acme/*` or `acme/*` (any forge). */
export const matchesRepoGlob = (pattern: string, repo: RepoRef): boolean =>
  patternMatches(pattern, repo.forge, repo.path)
