import type { RepoReviewSetup, RepoUpdatesSummary, WebhookHealthView } from '@holtkeeper/api'
import type { ForgeRole, RepoRef } from '@holtkeeper/forge'
import { resolveMergeRequestReview } from '@holtkeeper/settings'
import type { KvStore, SettingEntry } from '@holtkeeper/store'

import { type ServerDeps, repoKey } from './context.ts'
import { listedRepos, repoUpdatesSummaries } from './updates.ts'
import { webhookHealthIndex } from './webhook-health.ts'

const CACHE_TTL_SECONDS = 24 * 3600
const REFRESH_PER_TICK = 50
const RECHECK_AFTER_MS = 20 * 3_600_000

const roles: readonly ForgeRole[] = ['guest', 'reporter', 'developer', 'maintainer', 'owner']

/** The bot's membership on one repository as last checked. */
export interface BotCheck {
  bot: RepoReviewSetup['bot']
  botRole?: ForgeRole
  botUsername?: string
  checkedAt: string
}

const cacheKey = (repo: RepoRef) => `review-setup:${repoKey(repo)}`

const isBotCheck = (value: unknown): value is BotCheck =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'bot') === 'string' &&
  typeof Reflect.get(value, 'checkedAt') === 'string'

async function storedCheck(kv: KvStore | undefined, repo: RepoRef) {
  const value = await kv?.get(cacheKey(repo))
  return isBotCheck(value) ? value : undefined
}

const webhookState = (
  updates: RepoUpdatesSummary | undefined,
  hooks: readonly WebhookHealthView[] | undefined,
): RepoReviewSetup['webhook'] => {
  if (updates?.via === 'webhook') return 'ok'
  if (!hooks) return 'unknown'
  if (hooks.some((hook) => hook.state === 'disabled' || hook.state === 'temporarily_disabled'))
    return 'failing'
  if (hooks.some((hook) => hook.state === 'enabled')) return 'ok'
  if (hooks.length && hooks.every((hook) => hook.state === 'unknown')) return 'unknown'
  return 'missing'
}

/**
 * A repository's review setup from its `mergeRequests.review` entry, the last bot check, how it
 * receives updates and the hooks reaching it, as `RepoReviewSetup` defines the states.
 */
export function reviewSetupOf(input: {
  review: ({ mode: 'automatic' } | { mode: 'requested'; offer: boolean }) & { reason?: string }
  check?: BotCheck
  updates?: RepoUpdatesSummary
  hooks?: readonly WebhookHealthView[]
}): RepoReviewSetup {
  const { review, check } = input
  const { reason } = review
  const automatic = review.mode === 'automatic'
  const bot = check?.bot ?? 'unknown'
  const webhook = webhookState(input.updates, input.hooks)
  const missing: RepoReviewSetup['missing'] = [
    ...(bot === 'missing' || bot === 'low-role' ? (['bot'] as const) : []),
    ...(webhook === 'missing' || webhook === 'failing' ? (['webhook'] as const) : []),
    ...(!automatic ? (['automatic'] as const) : []),
  ]
  const state: RepoReviewSetup['state'] = !automatic
    ? 'off'
    : missing.length
      ? 'incomplete'
      : 'ready'
  return {
    state,
    automatic,
    ...(review.mode === 'requested' && { offer: review.offer }),
    ...(!automatic && reason !== undefined && { offReason: reason }),
    bot,
    ...(check?.botRole && { botRole: check.botRole }),
    ...(check?.botUsername && { botUsername: check.botUsername }),
    webhook,
    ...(check && { checkedAt: check.checkedAt }),
    missing,
  }
}

/** Review setups of `repos` from stored data only: settings, cached bot checks, updates, hooks. */
export async function reviewSetups(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  repos: readonly RepoRef[],
  settings?: readonly SettingEntry[],
): Promise<Map<string, RepoReviewSetup>> {
  const { kv } = deps.store
  const entries = settings ?? (await deps.store.settings.list())
  const [checks, updates, hooksOf] = await Promise.all([
    Promise.all(repos.map((repo) => storedCheck(kv, repo))),
    kv ? repoUpdatesSummaries(kv, entries, repos, deps.now()) : undefined,
    kv
      ? webhookHealthIndex(
          kv,
          repos.map((repo) => repo.forge),
        )
      : undefined,
  ])
  return new Map(
    repos.map((repo, index) => {
      const check = checks[index]
      const updated = updates?.get(repoKey(repo))
      const hooks = hooksOf?.(repo)
      return [
        repoKey(repo),
        reviewSetupOf({
          review: resolveMergeRequestReview(entries, repo),
          ...(check && { check }),
          ...(updated && { updates: updated }),
          ...(hooks && { hooks }),
        }),
      ]
    }),
  )
}

const botUsers = new WeakMap<ServerDeps['config'], Map<string, Promise<BotUser | undefined>>>()

interface BotUser {
  id: string
  username: string
}

const statusOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined

/** The forge account Holtkeeper acts as on `forgeId`, remembered per server; failures are not. */
function botUserOf(deps: Pick<ServerDeps, 'config'>, forgeId: string) {
  let users = botUsers.get(deps.config)
  if (!users) {
    users = new Map()
    botUsers.set(deps.config, users)
  }
  const known = users.get(forgeId)
  if (known) return known
  const loading = (async (): Promise<BotUser | undefined> => {
    const user = await deps.config.forges[forgeId]?.create().getCurrentUser?.()
    return user?.id ? { id: user.id, username: user.username } : undefined
  })()
  users.set(forgeId, loading)
  loading.then(
    (user) => (user ? undefined : users.delete(forgeId)),
    () => users.delete(forgeId),
  )
  return loading
}

/**
 * Asks the forge whether the bot is a member of `repo` with at least Developer (it resolves
 * threads and publishes draft notes) and caches the answer for 24 hours. Members the token may
 * not read, forges without `memberAccess` and failed calls are `unknown`.
 */
export async function checkBotMembership(
  deps: Pick<ServerDeps, 'config' | 'store' | 'now'>,
  repo: RepoRef,
): Promise<BotCheck> {
  const checkedAt = deps.now().toISOString()
  const forge = deps.config.forges[repo.forge]?.create()
  let check: BotCheck = { bot: 'unknown', checkedAt }
  try {
    const user = forge?.memberAccess ? await botUserOf(deps, repo.forge) : undefined
    if (forge?.memberAccess && user) {
      const access = await forge.memberAccess(repo.path, user.id)
      const role = access?.role
      check = {
        bot: !role
          ? 'missing'
          : roles.indexOf(role) < roles.indexOf('developer')
            ? 'low-role'
            : 'member',
        ...(role && { botRole: role }),
        botUsername: user.username,
        checkedAt,
      }
    }
  } catch (error) {
    const status = statusOf(error)
    if (status !== 401 && status !== 403 && status !== 404) throw error
  }
  await deps.store.kv?.set(cacheKey(repo), check, CACHE_TTL_SECONDS)
  return check
}

/**
 * The leader's refresh of bot checks: at most 50 listed repositories per run whose check is
 * missing or older than 20 hours, oldest first. A repository that fails is logged and skipped.
 */
export async function refreshReviewSetups(
  deps: Pick<ServerDeps, 'config' | 'store' | 'now'>,
  log: (line: string) => void = () => {},
): Promise<number> {
  const { kv } = deps.store
  if (!kv) return 0
  const repos = await listedRepos(kv, deps.config)
  const checks = await Promise.all(repos.map((repo) => storedCheck(kv, repo)))
  const recheckBefore = new Date(deps.now().getTime() - RECHECK_AFTER_MS).toISOString()
  const due = repos
    .map((repo, index) => ({ repo, at: checks[index]?.checkedAt ?? '' }))
    .filter((entry) => entry.at < recheckBefore)
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .slice(0, REFRESH_PER_TICK)
  let refreshed = 0
  for (const { repo } of due) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one forge call at a time keeps within rate limits
      await checkBotMembership(deps, repo)
      refreshed++
    } catch (error) {
      log(
        `review setup: ${repoKey(repo)}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return refreshed
}
