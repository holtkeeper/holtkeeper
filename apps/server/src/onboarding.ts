import { manageLevels } from '@holtkeeper/access'
import { globMatches } from '@holtkeeper/access/paths'
import type {
  OnboardingAccess,
  OnboardingInvite,
  OnboardingPackageSource,
  OnboardingPackages,
  OnboardingRepository,
  OnboardingState,
} from '@holtkeeper/api'
import { fleetPatterns } from '@holtkeeper/core'
import {
  type ForgeDefinition,
  type ForgeFetch,
  type ForgeRole,
  type ForgeUser,
  type GitForge,
  type Repository,
  forgeErrorStatus,
  webhookEvents,
} from '@holtkeeper/forge'
import { resolveMergeRequestReview } from '@holtkeeper/settings'
import type { SettingEntry } from '@holtkeeper/store'

import { inFleet, signInForges } from './access-sync.ts'
import type { ServerDeps } from './context.ts'
import { forgeConnections } from './forge-connections.ts'
import { PACKAGE_FILES, packageSources } from './package-sources.ts'
import { repoHookPath, repoHooks } from './repo-hooks.ts'

const CONCURRENCY = 5
const MAX_PACKAGE_FILES = 10
const MAX_SOURCES = 100
const REQUEST_TIMEOUT_MS = 20_000

// The forge limits each person on their own, so these calls must not queue behind the bot's jobs.
const personalFetch: ForgeFetch = (input, init) =>
  fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) })

const bots = new WeakMap<ForgeDefinition, ForgeUser>()

async function botOf(definition: ForgeDefinition): Promise<ForgeUser | undefined> {
  const known = bots.get(definition)
  if (known) return known
  const bot = await definition.create().getCurrentUser?.()
  if (bot) bots.set(definition, bot)
  return bot
}

const roles: readonly ForgeRole[] = ['guest', 'reporter', 'developer', 'maintainer', 'owner']
const atLeast = (role: ForgeRole | undefined, wanted: ForgeRole) =>
  role !== undefined && roles.indexOf(role) >= roles.indexOf(wanted)

type Deps = Pick<ServerDeps, 'config' | 'auth' | 'store' | 'vault' | 'now'>

async function mapLimited<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  const queue = items.entries()
  const worker = async () => {
    for (const [index, item] of queue)
      // oxlint-disable-next-line no-await-in-loop -- a fixed number of workers share the list
      results[index] = await run(item)
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker))
  return results
}

const missing = (error: unknown) => {
  const status = forgeErrorStatus(error)
  return status === 403 || status === 404
}

const roleOn = async (forge: GitForge, path: string, account: string) => {
  try {
    return (await forge.memberAccess?.(path, account))?.role
  } catch (error) {
    if (missing(error)) return undefined
    throw error
  }
}

/** The forge whose accounts people sign in with and that takes their tokens. */
const onboardingForge = (deps: Pick<Deps, 'config' | 'auth'>) =>
  signInForges(deps).find((id) => deps.config.forges[id]?.withAccessToken)

/** Whether `userId` can add repositories with their own account, and whether it is connected. */
export async function onboardingState(deps: Deps, userId: string): Promise<OnboardingState> {
  const { signIn } = deps.auth
  if (!signIn?.connect || !deps.store.kv || !deps.store.config)
    return { available: false, reason: 'not-supported' }
  const id = onboardingForge(deps)
  const forge = id ? deps.config.forges[id] : undefined
  if (!id || !forge) return { available: false, reason: 'no-forge' }
  if (!(await subjectOf(deps, userId))) return { available: false, reason: 'no-account' }
  const bot = await botOf(forge)
  if (!bot) return { available: false, reason: 'not-supported' }
  const [connection, doc] = await Promise.all([
    forgeConnections(deps).read(userId),
    deps.store.config.get('forge', id),
  ])
  return {
    available: true,
    forge: id,
    forgeUrl: forge.url,
    bot: { username: bot.username, ...(bot.webUrl && { webUrl: bot.webUrl }) },
    connectUrl: signIn.connect.path,
    ...(connection && { connected: connection.access }),
    canInvite: signIn.connect.writeAccess,
    canWebhook: signIn.connect.writeAccess && !doc?.data.webhook?.registered?.length,
    manageRole: signIn.manageRole ?? 'developer',
  }
}

const subjectOf = async (deps: Pick<Deps, 'auth' | 'store'>, userId: string) =>
  (await deps.store.users.listIdentities(userId)).find(
    (each) => each.provider === deps.auth.signIn?.provider,
  )?.subject

/** One person adding repositories: the forge as them and as the bot. */
export interface OnboardingSession {
  forge: string
  access: OnboardingAccess
  /** Newest-first repositories they may add. */
  search(text: string): Promise<{ path: string; name: string; webUrl: string; added: boolean }[]>
  /** How they and the bot stand on each of `paths`, reading the forge now. */
  check(paths: readonly string[]): Promise<OnboardingRepository[]>
  /** The repositories whose private packages `paths` install, and the bot's access to them. */
  packages(paths: readonly string[]): Promise<OnboardingPackages>
  /** Invites the bot to `path` as the person. */
  invite(path: string, role: ForgeRole): Promise<void>
  /**
   * Creates the repository's own webhook as the person, below `publicUrl`. Leaves a webhook that
   * exists alone and keeps nothing when the forge refuses.
   */
  createWebhook(path: string, publicUrl: string): Promise<void>
  /** Their level on `path` as stored repository access counts it. */
  level(role: ForgeRole | undefined): number
}

/**
 * The session of `userId`, or `undefined` while their forge account is not connected. Everything
 * it reads about a repository beyond the bot's own access is read with the person's token, so it
 * never shows them more than the forge would.
 */
export async function onboardingSession(
  deps: Deps,
  userId: string,
): Promise<OnboardingSession | undefined> {
  const id = onboardingForge(deps)
  const definition = id ? deps.config.forges[id] : undefined
  const [connection, subject] = await Promise.all([
    forgeConnections(deps).read(userId),
    subjectOf(deps, userId),
  ])
  if (!id || !definition?.withAccessToken || !connection || !subject) return undefined
  const person = definition.withAccessToken(connection.token, personalFetch).create()
  const bot = definition.create()
  const botId = (await botOf(definition))?.id
  const manageRole = deps.auth.signIn?.manageRole ?? 'developer'

  const inviteOf = async (repository: Repository, needs: ForgeRole): Promise<OnboardingInvite> => {
    const [yourRole, botRole] = await Promise.all([
      roleOn(person, repository.path, subject),
      botId ? roleOn(person, repository.path, botId) : undefined,
    ])
    return {
      bot: !botId
        ? 'unknown'
        : atLeast(botRole, needs)
          ? 'ok'
          : botRole === undefined
            ? 'missing'
            : 'low-role',
      needs,
      ...(yourRole && { yourRole }),
      youCanInvite: atLeast(yourRole, 'maintainer'),
      membersUrl: `${repository.webUrl}/-/project_members`,
    }
  }

  const find = async (path: string) => {
    try {
      return await person.getRepository(path)
    } catch (error) {
      if (missing(error)) return undefined
      throw error
    }
  }

  const readable = async (path: string) => {
    try {
      await (bot.headCommit ? bot.headCommit(path) : bot.getRepository(path))
      return true
    } catch (error) {
      if (missing(error)) return false
      throw error
    }
  }

  const packageFiles = async (path: string) => {
    const tree = (await person.listFiles?.(path, { recursive: true })) ?? []
    const names = tree
      .filter(
        (entry) =>
          entry.type === 'file' &&
          PACKAGE_FILES.includes(entry.path.split('/').at(-1) ?? '') &&
          !/(^|\/)(node_modules|vendor|testdata)\//.test(entry.path),
      )
      .map((entry) => entry.path)
      .toSorted((a, b) => a.split('/').length - b.split('/').length)
      .slice(0, MAX_PACKAGE_FILES)
    const files = await mapLimited(names, async (name) => ({
      name,
      text: (await person.readFile(path, name)) ?? '',
    }))
    return packageSources(files, definition.url)
  }

  const moduleRepository = async (module: string) => {
    const parts = module.split('/')
    for (let length = parts.length; length >= 2; length--) {
      // oxlint-disable-next-line no-await-in-loop -- the longest path that is a repository wins
      const found = await find(parts.slice(0, length).join('/'))
      if (found) return found
    }
    return undefined
  }

  return {
    forge: id,
    access: connection.access,
    level: (role) => (role && role !== 'guest' ? manageLevels[role] : 10),

    async search(text) {
      const list =
        (await person.listMemberRepositories?.({
          ...(text && { search: text }),
          limit: 50,
          minRole: manageRole,
        })) ?? []
      return list.map(({ path, name, webUrl }) => ({
        path,
        name,
        webUrl,
        added: inFleet(deps.config, id, path),
      }))
    },

    async check(paths) {
      const entries = await deps.store.settings.list('mergeRequests.review')
      return mapLimited(paths, async (path): Promise<OnboardingRepository> => {
        const repository = await find(path)
        if (!repository)
          return {
            path,
            webUrl: '',
            added: false,
            blocked: 'not-found',
            bot: 'unknown',
            needs: 'developer',
            youCanInvite: false,
            membersUrl: '',
          }
        const invite = await inviteOf(repository, 'developer')
        const added = inFleet(deps.config, id, repository.path)
        const excluded = fleetPatterns(deps.config, id).exclude.some((pattern) =>
          globMatches(pattern, repository.path),
        )
        const blocked = repository.archived
          ? ('archived' as const)
          : !atLeast(invite.yourRole, manageRole)
            ? ('role' as const)
            : excluded
              ? ('excluded' as const)
              : undefined
        const locked = quietRuleOf(entries, { forge: id, path: repository.path })
        return {
          path: repository.path,
          webUrl: repository.webUrl,
          added,
          ...invite,
          ...(blocked && { blocked }),
          ...(locked && { reviewLocked: locked }),
        }
      })
    },

    async packages(paths) {
      const unread: string[] = []
      const unresolved = new Set<string>()
      const named = new Map<string, Set<string>>()
      const modules = new Set<string>()
      await mapLimited(paths, async (path) => {
        try {
          const found = await packageFiles(path)
          for (const [project, names] of found.npm)
            named.set(project, (named.get(project) ?? new Set()).union(names))
          for (const name of found.unresolved) unresolved.add(name)
          for (const module of found.go) modules.add(module)
        } catch {
          unread.push(path)
        }
      })
      const repositories = new Map<string, { repository: Repository; packages: Set<string> }>()
      const note = (repository: Repository | undefined, names: Iterable<string>) => {
        if (!repository) {
          for (const name of names) unresolved.add(name)
          return
        }
        const known = repositories.get(repository.path) ?? { repository, packages: new Set() }
        for (const name of names) known.packages.add(name)
        repositories.set(repository.path, known)
      }
      await mapLimited([...named], async ([project, names]) => note(await find(project), names))
      await mapLimited([...modules], async (module) =>
        note(await moduleRepository(module), [module]),
      )
      const picked = new Set(paths)
      const sources = await mapLimited(
        [...repositories.values()]
          .filter(({ repository }) => !picked.has(repository.path))
          .slice(0, MAX_SOURCES),
        async ({ repository, packages }): Promise<OnboardingPackageSource> => {
          const invite = await inviteOf(repository, 'reporter')
          const ok = invite.bot === 'ok' || (await readable(repository.path))
          return {
            path: repository.path,
            webUrl: repository.webUrl,
            packages: [...packages].toSorted(),
            ...invite,
            bot: ok ? 'ok' : invite.bot,
          }
        },
      )
      return {
        sources: sources.toSorted((a, b) => a.path.localeCompare(b.path)),
        unresolved: [...unresolved].toSorted(),
        unread: unread.toSorted(),
      }
    },

    async invite(path, role) {
      if (!person.grantAccess || !botId) throw new Error('the forge cannot invite members')
      await person.grantAccess(path, botId, role)
    },

    async createWebhook(path, publicUrl) {
      if (!person.ensureWebhook || !deps.store.kv)
        throw new Error('the forge cannot register webhooks')
      const hooks = repoHooks(deps.store.kv, deps.vault)
      const repo = { forge: id, path }
      if (await hooks.get(repo)) return
      const { token, hook } = await hooks.rotate(repo, deps.now().toISOString(), userId)
      const url = `${publicUrl}${repoHookPath(token)}`
      const events = [...webhookEvents]
      try {
        const made = await person.ensureWebhook({ project: path }, { url, secret: token, events })
        await hooks.save(repo, {
          ...hook,
          registered: made.hooks.map((each) => ({
            hookId: each.id,
            scope: each.scope,
            target: each.target,
            url,
            events,
          })),
        })
      } catch (error) {
        await hooks.remove(repo)
        throw error
      }
    },
  }
}

/** The broader entry that keeps a repository quiet (asked only, nothing offered), if one does. */
function quietRuleOf(
  entries: readonly SettingEntry[],
  repo: { forge: string; path: string },
): { pattern: string; reason?: string } | undefined {
  const own = `${repo.forge}:${repo.path}`
  const resolved = resolveMergeRequestReview(
    entries.filter(
      (entry) => entry.scope.all || entry.scope.repos?.length !== 1 || entry.scope.repos[0] !== own,
    ),
    repo,
  )
  if (!resolved.entry || resolved.mode !== 'requested' || resolved.offer) return undefined
  return {
    pattern: resolved.entry.scope.all
      ? 'everything'
      : (resolved.entry.scope.repos?.join(', ') ?? ''),
    ...(resolved.reason && { reason: resolved.reason }),
  }
}
