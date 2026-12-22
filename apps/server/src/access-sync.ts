import { globMatches } from '@holtkeeper/access/paths'
import type { AccessSyncStatus } from '@holtkeeper/api'
import type { AuthHost } from '@holtkeeper/auth'
import { type HoltkeeperConfig, fleetPatterns } from '@holtkeeper/core'
import { type RepoRef, forgeErrorStatus } from '@holtkeeper/forge'
import { type RepoAccess, SYSTEM_ACTOR } from '@holtkeeper/store'

import { appendAudit } from './audit.ts'
import type { ServerDeps } from './context.ts'
import { signInProviderFor } from './forge-actors.ts'
import { forgeConnections } from './forge-connections.ts'
import { forgetUser } from './forget-user.ts'
import { periodicDuty } from './leader.ts'
import { knownRepos } from './new-repos.ts'
import { userForgeTokens } from './user-forge-token.ts'

type Deps = Pick<ServerDeps, 'config' | 'auth' | 'store' | 'now'>

/** Where the last sweep's outcome is kept. */
export const ACCESS_SYNC_STATUS_KEY = 'access:sync:status'

const SWEEP_CONCURRENCY = 4

/** Panel forges whose accounts are the sign-in provider's accounts. */
export const signInForges = (deps: Pick<Deps, 'config' | 'auth'>): string[] =>
  Object.keys(deps.config.forges).filter((forge) => signInProviderFor(deps, forge) !== undefined)

/** Whether `path` on `forge` is in the fleet: an include pattern matches and no exclude does. */
export function inFleet(config: HoltkeeperConfig, forge: string, path: string): boolean {
  const { include, exclude } = fleetPatterns(config, forge)
  return (
    include.some((pattern) => globMatches(pattern, path)) &&
    !exclude.some((pattern) => globMatches(pattern, path))
  )
}

/**
 * Which of `paths` on the sign-in provider Holtkeeper tracks: matched against the fleet patterns
 * of every panel forge serving the sign-in provider, without listing any forge.
 */
export function trackedForSignIn(
  deps: Pick<Deps, 'config' | 'auth'>,
  paths: readonly string[],
): Map<string, RepoRef[]> {
  const forges = signInForges(deps)
  const tracked = new Map<string, RepoRef[]>()
  for (const path of paths) {
    const refs = forges
      .filter((forge) => inFleet(deps.config, forge, path))
      .map((forge) => ({ forge, path }))
    if (refs.length) tracked.set(path, refs)
  }
  return tracked
}

/**
 * What the server answers the auth provider: tracked repositories, forge matches, and the cleanup
 * of deleted users.
 */
export function authHostFor(
  deps: Pick<Deps, 'config' | 'auth' | 'store'> & Pick<ServerDeps, 'vault' | 'now'>,
): AuthHost {
  return {
    keepConnection: (userId, connection) =>
      connection.purpose === 'acting'
        ? userForgeTokens(deps).keepFromOAuth(userId, connection)
        : forgeConnections(deps).keep(userId, connection),
    trackedRepos: async (_signIn, paths) => trackedForSignIn(deps, paths),
    forgeMatches: async () => signInForges(deps).length > 0,
    forgetUser: (userId) => forgetUser(deps.store, userId),
  }
}

const key = (row: Pick<RepoAccess, 'forge' | 'path'>) => `${row.forge}:${row.path}`

async function eachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0
  const worker = async () => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) {
      // oxlint-disable-next-line no-await-in-loop -- a fixed number of workers share the list
      await run(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Refreshes every signed-in person's repository access from the forge's member lists, with the
 * bot token. Authoritative for removals: a repository answering 404 or no longer tracked loses its
 * rows, and so do rows of forges that no longer serve the sign-in provider; a repository whose
 * member list fails otherwise (5xx, 429, network) keeps the previous rows, and so do the
 * repositories of a forge that could not be listed. Without a forge serving the sign-in provider
 * nothing changes.
 */
export async function sweepRepoAccess(
  deps: Deps,
  options: {
    log?: (line: string) => void
    listRepos?: (config: HoltkeeperConfig) => Promise<{ repos: RepoRef[]; failed: string[] }>
  } = {},
): Promise<AccessSyncStatus> {
  const at = deps.now().toISOString()
  const forges = signInForges(deps)
  const provider = deps.auth.signIn?.provider
  const write = async (status: AccessSyncStatus) => {
    await deps.store.kv?.set(ACCESS_SYNC_STATUS_KEY, status)
    return status
  }
  const empty = { at, repos: 0, users: 0, added: 0, removed: 0, failed: [] }
  if (!provider || forges.length === 0) return write({ ...empty, forgeMatched: false })

  const config = {
    ...deps.config,
    forges: Object.fromEntries(forges.map((id) => [id, deps.config.forges[id]!])),
  }
  const listing = await (options.listRepos ?? knownRepos)(config)
  const failed = listing.failed.map((line) => ({ repo: line.split(':')[0] ?? line, error: line }))
  const unlisted = new Set(failed.map((entry) => entry.repo))
  const listed = new Set(listing.repos.map(key))

  const identities = await deps.store.users.listIdentitiesByProvider(provider)
  const userOf = new Map(identities.map((identity) => [identity.subject, identity.userId]))
  const fresh = new Map<string, RepoAccess[]>()
  const settled = new Set<string>()

  await eachLimited(listing.repos, SWEEP_CONCURRENCY, async (repo) => {
    const forge = deps.config.forges[repo.forge]?.create()
    const label = key(repo)
    if (!forge?.listRepositoryMembers) {
      failed.push({ repo: label, error: 'the forge cannot list members' })
      return
    }
    try {
      const members = await forge.listRepositoryMembers(repo.path)
      settled.add(label)
      let known = 0
      for (const member of members) {
        const userId = userOf.get(member.id)
        if (!userId || member.state !== 'active') continue
        known++
        const rows = fresh.get(userId) ?? []
        rows.push({
          userId,
          forge: repo.forge,
          path: repo.path,
          level: member.level,
          source: 'sweep',
          syncedAt: at,
        })
        fresh.set(userId, rows)
      }
      options.log?.(`access sync: ${label}: ${members.length} members, ${known} Holtkeeper users`)
    } catch (error) {
      if (forgeErrorStatus(error) === 404) {
        settled.add(label)
        return
      }
      failed.push({ repo: label, error: messageOf(error) })
    }
  })

  let added = 0
  let removed = 0
  let changedUsers = 0
  for (const userId of new Set(userOf.values())) {
    // oxlint-disable-next-line no-await-in-loop -- one user after another keeps the store calm
    const previous = await deps.store.users.listRepoAccess(userId)
    const kept = previous.filter(
      (row) =>
        forges.includes(row.forge) &&
        (unlisted.has(row.forge) || (listed.has(key(row)) && !settled.has(key(row)))),
    )
    const keptKeys = new Set(kept.map(key))
    const next = [...kept, ...(fresh.get(userId) ?? []).filter((row) => !keptKeys.has(key(row)))]
    const before = new Map(previous.map((row) => [key(row), row.level]))
    const after = new Map(next.map((row) => [key(row), row.level]))
    const add = [...after].filter(([k, level]) => before.get(k) !== level).length
    const remove = [...before.keys()].filter((k) => !after.has(k)).length
    if (!add && !remove) continue
    added += add
    removed += remove
    changedUsers++
    // oxlint-disable-next-line no-await-in-loop -- see above
    await deps.store.users.replaceRepoAccess(userId, next)
  }

  const status: AccessSyncStatus = {
    at,
    repos: listing.repos.length,
    users: changedUsers,
    added,
    removed,
    failed,
    forgeMatched: true,
  }
  if (added || removed)
    await appendAudit(deps.store, {
      at,
      actor: SYSTEM_ACTOR,
      via: 'system',
      action: 'access.synced',
      target: { type: 'access' },
      outcome: 'ok',
      details: { repos: status.repos, users: changedUsers, added, removed, failed: failed.length },
    })
  if (failed.length)
    options.log?.(`access sync: ${failed.length} failed: ${failed.map((f) => f.repo).join(', ')}`)
  return write(status)
}

const running = new WeakMap<object, Promise<AccessSyncStatus>>()

/** Runs the sweep, or joins the one already running for these deps. */
export function runAccessSync(deps: Deps, log?: (line: string) => void): Promise<AccessSyncStatus> {
  const current = running.get(deps)
  if (current) return current
  const started = sweepRepoAccess(deps, { ...(log && { log }) }).finally(() => running.delete(deps))
  running.set(deps, started)
  return started
}

/** The leader duty that sweeps repository access every six hours. */
export const accessSyncDuty = (deps: Deps, log: (line: string) => void) =>
  periodicDuty('access sync', () => runAccessSync(deps, log), { intervalMs: 6 * 3_600_000, log })
