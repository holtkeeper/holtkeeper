import { type Action, type Principal, type Scope, can } from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'
import {
  type CatalogReach as CatalogReachLevel,
  catalogReachLevels,
  defaultCatalogReach,
} from '@holtkeeper/settings'
import type { SettingEntry, SettingStore } from '@holtkeeper/store'

/** Whether a listed repository-bound item is visible; lists filter instead of failing. */
export const canSee = (principal: Principal, action: Action, repo: RepoRef) =>
  can(principal, action, { kind: 'repo', repo })

/** The `access.catalogReach` level of a settings list; `defaultCatalogReach` when unset or invalid. */
export function catalogReachOf(entries: readonly SettingEntry[]): CatalogReachLevel {
  const value = entries.find(
    (entry) => entry.key === 'access.catalogReach' && entry.scope.all === true,
  )?.value
  return catalogReachLevels.find((level) => level === value) ?? defaultCatalogReach
}

/** Reads the current `access.catalogReach` level. */
export const catalogReachPolicy = async (settings: Pick<SettingStore, 'list'>) =>
  catalogReachOf(await settings.list('access.catalogReach'))

/** Whether the principal may read some repository at all: the gate of catalog reach. */
const readsSomething = (principal: Principal): boolean =>
  principal.grants.some((grant) =>
    grant.actions.some(
      (action) =>
        action === '*' ||
        action === 'repos:read' ||
        action === 'analyses:read' ||
        action === 'catalog:read',
    ),
  )

/**
 * Whether the principal may read the catalog facts of `repo` (package inventory, public API,
 * usages, stack): its own `catalog:read` (implied by `analyses:read`), or any read
 * grant at all while `policy` is not `off`. Never covers findings, audits, jobs or releases.
 */
export const canSeeCatalog = (
  principal: Principal,
  repo: RepoRef,
  policy: CatalogReachLevel,
): boolean =>
  can(principal, 'catalog:read', { kind: 'repo', repo }) ||
  (policy !== 'off' && readsSomething(principal))

/**
 * Whether the principal may read code snippets of how `repo` uses packages: its own
 * `analyses:read`, or catalog reach under the `snippets` level.
 */
export const canSeeSnippets = (
  principal: Principal,
  repo: RepoRef,
  policy: CatalogReachLevel,
): boolean =>
  can(principal, 'analyses:read', { kind: 'repo', repo }) ||
  (policy === 'snippets' && readsSomething(principal))

/** What one principal may read of the catalog, with the policy it was decided under. */
export interface CatalogReach {
  policy: CatalogReachLevel
  /** Repositories whose catalog facts the principal may read (`canSeeCatalog`). */
  catalog: (repo: RepoRef) => boolean
  /** Repositories whose usage snippets the principal may read (`canSeeSnippets`). */
  snippets: (repo: RepoRef) => boolean
}

/** `CatalogReach` of a principal under `policy`. */
export const reachOf = (principal: Principal, policy: CatalogReachLevel): CatalogReach => ({
  policy,
  catalog: (repo) => canSeeCatalog(principal, repo, policy),
  snippets: (repo) => canSeeSnippets(principal, repo, policy),
})

/** Reads the policy once per call and returns the principal's `CatalogReach`. */
export const catalogReach =
  (settings: Pick<SettingStore, 'list'>) =>
  async (principal: Principal): Promise<CatalogReach> =>
    reachOf(principal, await catalogReachPolicy(settings))

/**
 * Whether the principal may read catalog facts shared across repositories for `scope`: `catalog:read`
 * over the scope, or any read grant while `policy` is not `off`.
 */
export const canReadShared = (
  principal: Principal,
  scope: Scope,
  policy: CatalogReachLevel,
): boolean =>
  can(principal, 'catalog:read', { kind: 'scope', scope }) ||
  (policy !== 'off' && readsSomething(principal))
