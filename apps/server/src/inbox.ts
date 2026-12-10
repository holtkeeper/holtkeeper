import { type Action, type Principal, type Scope, can } from '@holtkeeper/access'
import { isExactPattern, splitPattern } from '@holtkeeper/access/paths'
import { budgetKey, budgetStatuses } from '@holtkeeper/ai-usage'
import type { AiBudgetStatus, HomeRepoRef, InboxCount, InboxFeed, InboxItem } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import type { Learning, SettingEntry } from '@holtkeeper/store'
import { type AllowlistEntry, allowlistSchema, isExpired } from '@holtkeeper/vuln'
import { webPaths } from '@holtkeeper/web-paths'

import type { ServerDeps } from './context.ts'
import { canReadAiScope } from './routes/ai.ts'
import { peopleOf } from './routes/avatars.ts'
import { liveLearnings } from './rules.ts'
import { snoozedIds } from './snoozes.ts'

/** How long the raw Inbox sources are reused between requests. */
const INBOX_CACHE_MS = 30_000

/** An allowlist entry shows up this long before it expires. */
const ALLOWLIST_NOTICE_DAYS = 7

const DAY_MS = 86_400_000

const budgetSeenKey = (budget: string, week: string) => `inbox:budget:${budget}:${week}`

/** Everything Inbox items come from, before any permission check; shared by every caller. */
interface InboxSources {
  /** Learnings still pending once settled to now. */
  learnings: Learning[]
  /** `audit.allowlist` setting entries. */
  allowlists: SettingEntry[]
  /** Budgets whose spend this week reached their `warnPercent`, with when that was first seen. */
  budgets: { status: AiBudgetStatus; since: string }[]
}

const keyOf = (repo: RepoRef) => `${repo.forge}:${repo.path}`

const firstLine = (text: string, max = 160) => {
  const line =
    text
      .split('\n')
      .find((part) => part.trim())
      ?.trim() ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** A scope as people read it: `All repositories`, a repository path, or a path pattern. */
function scopeText(scope: Scope): string {
  if (scope.all) return 'All repositories'
  const parts = (scope.repos ?? []).map((pattern) => exactRepo(pattern)?.path ?? pattern)
  return parts.join(', ') || 'Nothing'
}

const exactRepo = (pattern: string): RepoRef | undefined => {
  if (!isExactPattern(pattern)) return undefined
  const { forge, glob } = splitPattern(pattern)
  return forge === undefined ? undefined : { forge, path: glob }
}

/** An `audit.allowlist` entry that expires within 7 days or has expired. */
export interface AllowlistNotice {
  /** The Inbox item id: `allowlist:<settingId>:<advisory>[:<package>]`. */
  id: string
  entry: AllowlistEntry
  /** Last day the entry applies, `YYYY-MM-DD`. */
  expires: string
  /** End of `expires` (UTC), epoch milliseconds. */
  endsAt: number
  /** When it started waiting: 7 days before `endsAt`. */
  since: string
  expired: boolean
  /** Exact repositories (`forge:path`) of the setting's scope. */
  repos: string[]
}

/**
 * The entries of an `audit.allowlist` setting entry that expire within 7 days or have expired, in
 * stored order; none when the value does not validate.
 */
export function allowlistNotices(setting: SettingEntry, now: Date): AllowlistNotice[] {
  const parsed = allowlistSchema.safeParse(setting.value)
  if (!parsed.success) return []
  const repos = (setting.scope.repos ?? []).flatMap((pattern) => {
    const repo = exactRepo(pattern)
    return repo ? [keyOf(repo)] : []
  })
  return parsed.data.flatMap((entry) => {
    if (entry.expires === undefined) return []
    const endsAt = Date.parse(`${entry.expires}T23:59:59.999Z`)
    if (endsAt - now.getTime() > ALLOWLIST_NOTICE_DAYS * DAY_MS) return []
    return [
      {
        id: `allowlist:${setting.id}:${entry.id}${entry.package ? `:${entry.package}` : ''}`,
        entry,
        expires: entry.expires,
        endsAt,
        since: new Date(endsAt - ALLOWLIST_NOTICE_DAYS * DAY_MS + 1).toISOString(),
        expired: isExpired(entry, now),
        repos,
      },
    ]
  })
}

/**
 * Budgets at or over their `warnPercent` this week. The first time one is seen over it in a week
 * is kept in kv, so its item keeps that date and appears at most once per budget and week.
 */
async function warnedBudgets(deps: ServerDeps): Promise<InboxSources['budgets']> {
  const { store } = deps
  const at = deps.now()
  const statuses = await budgetStatuses(await store.settings.list(budgetKey), store.aiUsage, at, {
    includeDefault: true,
  })
  const over = statuses.filter(
    (status) =>
      status.weeklyUsd > 0 && status.spentUsd >= (status.weeklyUsd * status.warnPercent) / 100,
  )
  return Promise.all(
    over.map(async (status) => {
      const key = budgetSeenKey(status.id, status.week.key)
      const seen = await store.kv?.get(key)
      if (typeof seen === 'string') return { status, since: seen }
      const since = at.toISOString()
      await store.kv?.set(key, since, 8 * 86_400)
      return { status, since }
    }),
  )
}

async function loadSources(deps: ServerDeps): Promise<InboxSources> {
  const { store } = deps
  const [live, allowlists, budgets] = await Promise.all([
    liveLearnings({ store, config: deps.config, now: deps.now }),
    store.settings.list('audit.allowlist'),
    warnedBudgets(deps),
  ])

  return {
    learnings: live.filter((learning) => learning.status === 'pending'),
    allowlists,
    budgets,
  }
}

/** An allowlist notice in a sentence. */
export const allowlistTitle = (notice: AllowlistNotice) =>
  notice.expired
    ? `Allowlist entry for ${notice.entry.id} expired`
    : `Allowlist entry for ${notice.entry.id} expires on ${notice.expires}`

const usd = (value: number) => `$${value.toFixed(2)}`

const ref = (key: string): HomeRepoRef => ({ repo: key })

const scopeRepos = (scope: Scope) =>
  (scope.repos ?? []).flatMap((pattern) => {
    const repo = exactRepo(pattern)
    return repo ? [ref(keyOf(repo))] : []
  })

/**
 * The Inbox items `principal` may decide, from shared sources: pending learnings it may read and decide (`knowledge:read` and
 * `knowledge:write` over their scope), allowlist entries expiring within `ALLOWLIST_NOTICE_DAYS` (or expired) whose
 * setting it may read and write (`settings:read` and `settings:write`), and budgets at or over their
 * `warnPercent` this week whose scope it may read AI usage in and change settings of (`ai:read`
 * and `settings:write`).
 */
function inboxItems(principal: Principal, sources: InboxSources, now: Date): InboxItem[] {
  const mayEditScope = (read: Action, write: Action, scope: Scope) =>
    can(principal, read, { kind: 'scope', scope }) &&
    can(principal, write, { kind: 'scope', scope })
  const placed: InboxItem[] = []

  for (const learning of sources.learnings) {
    if (!mayEditScope('knowledge:read', 'knowledge:write', learning.scope)) continue
    const proposer =
      learning.origin === 'agent' || learning.origin === 'person'
        ? learning.sources[0]?.author
        : undefined
    placed.push({
      id: `learning:${learning.id}`,
      kind: 'learning',
      title: learning.text,
      scope: scopeText(learning.scope),
      repos: scopeRepos(learning.scope),
      ...(learning.reason && { detail: firstLine(learning.reason) }),
      href: webPaths.knowledge('learnings', { learning: learning.id }),
      createdAt: learning.createdAt,
      ...(proposer && { proposedBy: proposer }),
      snoozed: false,
      dueAt: learning.activeAt,
      learningId: learning.id,
      origin: learning.origin,
      activeAt: learning.activeAt,
    })
  }

  for (const setting of sources.allowlists) {
    if (!mayEditScope('settings:read', 'settings:write', setting.scope)) continue
    for (const notice of allowlistNotices(setting, now)) {
      const { entry, expired } = notice
      placed.push({
        id: notice.id,
        kind: 'allowlist',
        title: allowlistTitle(notice),
        scope: scopeText(setting.scope),
        repos: notice.repos.map(ref),
        detail: firstLine(entry.reason),
        href: webPaths.security(),
        createdAt: notice.since,
        snoozed: false,
        dueAt: new Date(notice.endsAt).toISOString(),
        settingId: setting.id,
        settingScope: setting.scope,
        entry,
        expires: notice.expires,
        expired,
      })
    }
  }

  for (const { status, since } of sources.budgets) {
    if (!canReadAiScope(principal, status.scope)) continue
    if (!can(principal, 'settings:write', { kind: 'scope', scope: status.scope })) continue
    placed.push({
      id: `budget:${status.id}:${status.week.key}`,
      kind: 'budget',
      title: `AI spend reached ${Math.floor(status.percent)}% of the ${usd(status.weeklyUsd)} weekly budget`,
      scope: scopeText(status.scope),
      repos: scopeRepos(status.scope),
      detail:
        status.action === 'block'
          ? `${usd(status.spentUsd)} spent; automatic work stops at ${usd(status.weeklyUsd - status.reserveUsd)}, everything at ${usd(status.weeklyUsd)}`
          : `${usd(status.spentUsd)} spent; this budget only warns, nothing stops`,
      href: webPaths.settings('ai'),
      createdAt: since,
      snoozed: false,
      dueAt: status.week.to,
      week: status.week.key,
      spentUsd: status.spentUsd,
      weeklyUsd: status.weeklyUsd,
      warnPercent: status.warnPercent,
      ...(status.id !== 'default' && { settingId: status.id }),
    })
  }
  return placed
}

const oldestFirst = (a: InboxItem, b: InboxItem) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

const awake = (items: readonly InboxItem[]) => items.filter((item) => !item.snoozed).length

/** Items oldest first, marked when the caller snoozed them. */
function markedItems(items: readonly InboxItem[], snoozed: ReadonlySet<string>): InboxItem[] {
  return items.map((item) => ({ ...item, snoozed: snoozed.has(item.id) })).toSorted(oldestFirst)
}

/** The Inbox of a server: raw sources cached for `INBOX_CACHE_MS`, filtered per caller. */
function createInboxService(deps: ServerDeps) {
  let cached: { expires: number; sources: Promise<InboxSources> } | undefined

  const sources = () => {
    const at = deps.now().getTime()
    if (cached && cached.expires > at) return cached.sources
    const loading = loadSources(deps)
    const entry = { expires: at + INBOX_CACHE_MS, sources: loading }
    cached = entry
    loading.catch(() => {
      if (cached === entry) cached = undefined
    })
    return loading
  }

  const listed = async (principal: Principal) => {
    const now = deps.now()
    const [raw, snoozed] = await Promise.all([
      sources(),
      snoozedIds(deps.store.kv, principal.id, now),
    ])
    return markedItems(inboxItems(principal, raw, now), snoozed)
  }

  /** `GET /api/inbox` for `principal`. */
  const feed = async (principal: Principal): Promise<InboxFeed> => {
    const items = await listed(principal)
    const proposers = items.flatMap((item) => (item.proposedBy ? [item.proposedBy] : []))
    return { items, people: await peopleOf(deps, proposers) }
  }

  /** `GET /api/inbox/count` for `principal`: items without snoozed ones. */
  const count = async (principal: Principal): Promise<InboxCount> => ({
    total: awake(await listed(principal)),
  })

  /** Drops the cached sources, so the next read sees a decision just made. */
  const invalidate = () => {
    cached = undefined
  }

  return { feed, count, invalidate }
}

type InboxService = ReturnType<typeof createInboxService>

const services = new WeakMap<ServerDeps, InboxService>()

/** The one Inbox service of a server, shared by its routes and the invalidating middleware. */
export function inboxServiceFor(deps: ServerDeps): InboxService {
  let service = services.get(deps)
  if (!service) {
    service = createInboxService(deps)
    services.set(deps, service)
  }
  return service
}
