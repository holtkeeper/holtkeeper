import { type Principal, can } from '@holtkeeper/access'
import type { ActivityPeriod, ActivityRepo, MyActivity } from '@holtkeeper/api'
import type { RepoRef, RepositoryActivity } from '@holtkeeper/forge'
import type { RepoActivityDay } from '@holtkeeper/store'
import { HTTPException } from 'hono/http-exception'

import { signInForges } from './access-sync.ts'
import type { ServerDeps } from './context.ts'
import { signInProviderFor } from './forge-actors.ts'
import { listedRepos } from './updates.ts'

const DAY_MS = 86_400_000

const ACTIVITY_PERIOD_DAYS: Readonly<Record<ActivityPeriod, number>> = {
  '1m': 30,
  '3m': 91,
  '6m': 182,
}

/** The periods the activity filters offer, shortest first. */
export const ACTIVITY_PERIODS = ['1m', '3m', '6m'] as const satisfies readonly ActivityPeriod[]

const KEEP_DAYS = 190
const DIRTY_AFTER_MS = 15 * 60_000
const STALE_AFTER_MS = 6 * 3_600_000
const PER_TICK = 20
const PER_FORGE = 2

const dayOf = (time: Date | string) => new Date(time).toISOString().slice(0, 10)

const daysBefore = (now: Date, days: number) => dayOf(new Date(now.getTime() - days * DAY_MS))

/** The first UTC day (`YYYY-MM-DD`) a period covers at `now`. */
export const periodStart = (now: Date, period: ActivityPeriod): string =>
  daysBefore(now, ACTIVITY_PERIOD_DAYS[period] - 1)

const botName = /^(project|group)_\d+_bot/

/**
 * Folds feed events of one repository into one row per person and UTC day. Events of
 * `botUsernames` and of GitLab's project and group bot users are left out; a person's `username`
 * is the newest one seen for their id.
 */
export function aggregateActivity(
  repo: RepoRef,
  events: Iterable<RepositoryActivity>,
  botUsernames: readonly string[] = [],
): RepoActivityDay[] {
  const bots = new Set(botUsernames.map((name) => name.toLowerCase()))
  const rows = new Map<string, RepoActivityDay>()
  const names = new Map<string, { at: string; username: string }>()
  for (const event of events) {
    const username = event.actor.username
    if (bots.has(username.toLowerCase()) || botName.test(username)) continue
    const day = dayOf(event.at)
    const key = `${event.actor.id}\0${day}`
    const row = rows.get(key) ?? {
      forge: repo.forge,
      path: repo.path,
      userId: event.actor.id,
      username,
      day,
      commits: 0,
      mergeRequests: 0,
      reviews: 0,
      comments: 0,
      lastAt: event.at,
    }
    if (event.kind === 'push') row.commits += event.count
    else if (event.kind === 'mergeRequest') row.mergeRequests += event.count
    else if (event.kind === 'review') row.reviews += event.count
    else row.comments += event.count
    if (event.at > row.lastAt) row.lastAt = event.at
    rows.set(key, row)
    const seen = names.get(event.actor.id)
    if (!seen || event.at >= seen.at) names.set(event.actor.id, { at: event.at, username })
  }
  return [...rows.values()].map((row) => ({
    ...row,
    username: names.get(row.userId)?.username ?? row.username,
  }))
}

const dayScore = (row: RepoActivityDay) =>
  Math.min(row.commits, 10) + 3 * row.mergeRequests + 2 * row.reviews + Math.min(row.comments, 10)

/**
 * Ranks repositories by the rows of one period: each day weighs `min(commits, 10) + 3 · merge
 * requests + 2 · reviews + min(comments, 10)`, halved every 30 days of age. Highest score first,
 * then the most recent activity, then `forge:path`. Rows before the period and empty days are
 * ignored.
 */
export function rankActivity(
  rows: readonly RepoActivityDay[],
  now: Date,
  period: ActivityPeriod,
): ActivityRepo[] {
  const since = periodStart(now, period)
  const today = Date.parse(`${dayOf(now)}T00:00:00.000Z`)
  const repos = new Map<string, ActivityRepo>()
  for (const row of rows) {
    if (row.day < since) continue
    const weight = dayScore(row)
    if (weight <= 0) continue
    const key = `${row.forge}:${row.path}`
    const age = Math.max(0, (today - Date.parse(`${row.day}T00:00:00.000Z`)) / DAY_MS)
    const entry = repos.get(key) ?? {
      repo: key,
      lastAt: row.lastAt,
      score: 0,
      commits: 0,
      mergeRequests: 0,
      reviews: 0,
      comments: 0,
    }
    entry.score += weight * 0.5 ** (age / 30)
    entry.commits += row.commits
    entry.mergeRequests += row.mergeRequests
    entry.reviews += row.reviews
    entry.comments += row.comments
    if (row.lastAt > entry.lastAt) entry.lastAt = row.lastAt
    repos.set(key, entry)
  }
  return [...repos.values()]
    .map((entry) => ({ ...entry, score: Math.round(entry.score * 100) / 100 }))
    .toSorted(
      (a, b) =>
        b.score - a.score ||
        b.lastAt.localeCompare(a.lastAt) ||
        (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0),
    )
}

interface Cursor {
  refreshedAt?: string
  dirtyAt?: string
  failedAt?: string
}

const cursorKey = (repo: RepoRef) => `activity:repo:${repo.forge}:${repo.path}`

const asCursor = (value: unknown): Cursor => {
  if (typeof value !== 'object' || value === null) return {}
  const refreshedAt: unknown = Reflect.get(value, 'refreshedAt')
  const dirtyAt: unknown = Reflect.get(value, 'dirtyAt')
  const failedAt: unknown = Reflect.get(value, 'failedAt')
  return {
    ...(typeof refreshedAt === 'string' && { refreshedAt }),
    ...(typeof dirtyAt === 'string' && { dirtyAt }),
    ...(typeof failedAt === 'string' && { failedAt }),
  }
}

/** Keeps per-person repository activity current and answers "where was I active". */
export interface ActivityService {
  /** Re-reads one repository's feed from its cursor (or 182 days back) and stores whole days. */
  refresh(repo: RepoRef): Promise<void>
  /** Asks for an early refresh after an event on the repository; never throws. */
  markDirty(repo: RepoRef): Promise<void>
  /** Refreshes due repositories of the fleet: dirty ones first, then stale ones; returns how many. */
  tick(): Promise<number>
  /**
   * The principal's ranked repositories of one period, limited to those it may read; `linked` is
   * false when it has no account on a panel forge serving the sign-in provider.
   */
  forPrincipal(principal: Principal, period: ActivityPeriod): Promise<MyActivity>
  /** Deletes rows older than every period needs; returns how many. */
  prune(): Promise<number>
}

const triedAt = (cursor: Cursor) =>
  [cursor.refreshedAt, cursor.failedAt]
    .filter((at) => at !== undefined)
    .toSorted()
    .at(-1)

const oldestFirst = (a: Cursor, b: Cursor) => (triedAt(a) ?? '').localeCompare(triedAt(b) ?? '')

/** The activity service over the store's `activity` and `kv`; a no-op without them. */
export function createActivityService(
  deps: Pick<ServerDeps, 'config' | 'store' | 'auth' | 'now'> & {
    log?: (line: string) => void
  },
): ActivityService {
  const { config, store } = deps
  const log = deps.log ?? (() => {})

  const readCursor = async (repo: RepoRef) =>
    store.kv ? asCursor(await store.kv.get(cursorKey(repo))) : {}

  const refresh = async (repo: RepoRef) => {
    const activity = store.activity
    const forge = config.forges[repo.forge]?.create()
    if (!activity || !store.kv || !forge?.listRepositoryActivity) return
    const started = deps.now()
    const cursor = await readCursor(repo)
    const fromDay = cursor.refreshedAt
      ? daysBefore(new Date(cursor.refreshedAt), 1)
      : daysBefore(started, ACTIVITY_PERIOD_DAYS['6m'])
    const events: RepositoryActivity[] = []
    for await (const event of forge.listRepositoryActivity(repo.path, { sinceDay: fromDay }))
      events.push(event)
    const bot = config.jobs.botUsernames?.[repo.forge]
    await activity.replaceFrom(repo, fromDay, aggregateActivity(repo, events, bot ? [bot] : []))
    const latest = await readCursor(repo)
    const keepDirty = latest.dirtyAt !== undefined && latest.dirtyAt > started.toISOString()
    await store.kv.set(cursorKey(repo), {
      refreshedAt: started.toISOString(),
      ...(keepDirty && { dirtyAt: latest.dirtyAt }),
    })
  }

  const markDirty = async (repo: RepoRef) => {
    if (!store.kv || !store.activity) return
    try {
      const cursor = await readCursor(repo)
      await store.kv.set(cursorKey(repo), { ...cursor, dirtyAt: deps.now().toISOString() })
    } catch {
      return
    }
  }

  const markFailed = async (repo: RepoRef) => {
    try {
      const cursor = await readCursor(repo)
      await store.kv?.set(cursorKey(repo), { ...cursor, failedAt: deps.now().toISOString() })
    } catch {
      return
    }
  }

  const tick = async () => {
    if (!store.activity || !store.kv) return 0
    const now = deps.now().getTime()
    const repos = (await listedRepos(store.kv, config)).filter(
      (repo) => config.forges[repo.forge]?.create().listRepositoryActivity !== undefined,
    )
    const cursors = await Promise.all(
      repos.map(async (repo) => ({ repo, ...(await readCursor(repo)) })),
    )
    const age = (at?: string) => (at ? now - Date.parse(at) : Number.POSITIVE_INFINITY)
    const dirty = cursors
      .filter((c) => c.dirtyAt !== undefined && age(triedAt(c)) > DIRTY_AFTER_MS)
      .filter((c) => !c.refreshedAt || (c.dirtyAt ?? '') > c.refreshedAt)
    const stale = cursors.filter((c) => !dirty.includes(c) && age(triedAt(c)) > STALE_AFTER_MS)
    const due = [...dirty.toSorted(oldestFirst), ...stale.toSorted(oldestFirst)].slice(0, PER_TICK)
    const byForge = Map.groupBy(due, (c) => c.repo.forge)
    let refreshed = 0
    let failed = 0
    await Promise.all(
      [...byForge.values()].map(async (queue) => {
        const lanes = Array.from({ length: PER_FORGE }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            try {
              // oxlint-disable-next-line no-await-in-loop -- a lane reads one repository at a time
              await refresh(next.repo)
              refreshed++
            } catch (error) {
              failed++
              // oxlint-disable-next-line no-await-in-loop -- a failing repository waits like a fresh one
              await markFailed(next.repo)
              log(
                `activity: ${next.repo.forge}:${next.repo.path}: ${error instanceof Error ? error.message : String(error)}`,
              )
            }
          }
        })
        await Promise.all(lanes)
      }),
    )
    if (due.length) log(`activity: refreshed ${refreshed}, failed ${failed}, ${repos.length} known`)
    return refreshed
  }

  const forPrincipal = async (
    principal: Principal,
    period: ActivityPeriod,
  ): Promise<MyActivity> => {
    const now = deps.now()
    const since = periodStart(now, period)
    const empty = { period, since, linked: false, repos: [] }
    if (!store.activity) return empty
    const identities = await store.users.listIdentities(principal.id)
    const users = signInForges(deps).flatMap((forge) => {
      const provider = signInProviderFor(deps, forge)
      return identities
        .filter((identity) => identity.provider === provider)
        .map((identity) => ({ forge, userId: identity.subject }))
    })
    if (!users.length) return empty
    const rows = (await store.activity.forUsers(users, since)).filter((row) =>
      can(principal, 'repos:read', { kind: 'repo', repo: { forge: row.forge, path: row.path } }),
    )
    const repos = rankActivity(rows, now, period)
    const cursors = await Promise.all(
      repos.map((entry) => {
        const at = entry.repo.indexOf(':')
        return readCursor({ forge: entry.repo.slice(0, at), path: entry.repo.slice(at + 1) })
      }),
    )
    const refreshedAt = cursors
      .map((cursor) => cursor.refreshedAt)
      .filter((at) => at !== undefined)
      .toSorted()[0]
    return { period, since, linked: true, ...(refreshedAt && { refreshedAt }), repos }
  }

  const prune = async () =>
    store.activity ? store.activity.prune(daysBefore(deps.now(), KEEP_DAYS)) : 0

  return { refresh, markDirty, tick, forPrincipal, prune }
}

const services = new WeakMap<ServerDeps, ActivityService>()

/** The one activity service of a server, shared by its routes, events and leader duties. */
export function activityServiceFor(deps: ServerDeps): ActivityService {
  let service = services.get(deps)
  if (!service) {
    service = createActivityService({ ...deps, log: (line) => console.log(line) })
    services.set(deps, service)
  }
  return service
}

/** The `activity` query parameter: a period, or `undefined` when absent; 400 on anything else. */
export function activityParam(value: string | undefined): ActivityPeriod | undefined {
  if (value === undefined || value === '') return undefined
  const period = ACTIVITY_PERIODS.find((each) => each === value)
  if (!period)
    throw new HTTPException(400, { message: `activity is one of ${ACTIVITY_PERIODS.join(', ')}` })
  return period
}

/**
 * The repositories (`forge:path`) the principal was active in during `period`, or `undefined`
 * without a period: the filter behind the `activity=` query parameters.
 */
export async function activityRepos(
  deps: ServerDeps,
  principal: Principal,
  period: ActivityPeriod | undefined,
): Promise<Set<string> | undefined> {
  if (!period) return undefined
  const mine = await activityServiceFor(deps).forPrincipal(principal, period)
  return new Set(mine.repos.map((entry) => entry.repo))
}
