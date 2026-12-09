import { can, type Principal } from '@holtkeeper/access'
import type {
  ReleaseBoardRow,
  ReleaseCard,
  ReleaseCompareApi,
  ReleaseCompareRefs,
  ReleaseCompareSummary,
  ReleaseCompareSummaryState,
  ReleaseCompareVersion,
  ReleaseCompareView,
  ReleaseDetectView,
  ReleaseOverview,
  ReleaseRepoView,
  ReleaseTimelineView,
} from '@holtkeeper/api'
import { type DependencyDiff, diffDependencies, renderDependencyDiff } from '@holtkeeper/dep-diff'
import type { DiffFile, ForgeEvent, GitForge, RepoRef } from '@holtkeeper/forge'
import { type Issue, issuesByKey } from '@holtkeeper/issues'
import {
  type DeployState,
  type ReleaseFacts,
  type RangeChanges,
  type ReleaseSettings,
  type VersionTag,
  boardRow,
  collectFacts,
  detectRepositoryFlow,
  planRelease,
  rangeChanges,
  rangeCodeDiff,
  environmentSummaries,
  readDeployState,
  readStored,
  releaseLinks,
  releaseSettings,
  releaseSettingsKey,
  timelineVersions,
  versionDetail,
  versionTags,
  versionTimeline,
  withIssues,
  writeRangeSummary,
  forgeLinks,
  isValidVersion,
  versionOfTag,
} from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'
import { type KvStore, canonicalJson } from '@holtkeeper/store'
import { z } from 'zod'

import { aiLanguageOf } from './ai-language.ts'
import { type ServerDeps, repoTarget } from './context.ts'
import { issueTrackerFor } from './issues.ts'
import { knownRepos } from './new-repos.ts'
import {
  type ApiRangeEnd,
  type PublicApiBetweenInput,
  backfillRefs,
  publicApiBetween,
} from './release-api.ts'
import { summaryTasks } from './summary-tasks.ts'

const BOARD_CONCURRENCY = 4
const BOARD_REFRESH_MS = 30 * 60_000
const BOARD_REFRESHING_SECONDS = 15 * 60
const REFRESH_DELAY_MS = 30_000
const TAG_PAGE = 100
const TAG_MAX = 3200
const TAGS_TTL_SECONDS = 30 * 60
const TIMELINE_LIMIT = 30
const COMPARE_FILE_CAP = 1000
const COMPARE_CACHE_SECONDS = 30 * 24 * 3600
const PARTIAL_SUMMARY_SECONDS = 3600
const HEAD_CACHE_MS = 20_000

const BOARD_INDEX = 'release:board:index'
const BOARD_REFRESHING = 'release:board:refreshing'

/** The changes between two refs of a repository, as `release_changes` shows them. */
export interface ReleaseChanges extends RangeChanges {
  repo: RepoRef
  /** Exclusive start: a version tag, or absent for the whole history. */
  from?: string
  /** The end: a version tag, or the target branch for the next release. */
  to: string
  /** `to` is the target branch: these changes wait for the next version. */
  unreleased: boolean
  compareUrl?: string
}

/**
 * `ReleaseChanges` with the npm and Go dependency changes of the range, when they could be read,
 * and, when asked for, how the public API of the repository's own packages changed.
 */
export type ReleaseChangesWithDependencies = ReleaseChanges &
  Pick<ReleaseCompareView, 'dependencies' | 'dependenciesUnavailable'> & {
    publicApi?: Omit<ReleaseCompareApi, 'backfill'>
  }

const repoKeyOf = (repo: RepoRef) => `${repo.forge}:${repo.path}`

/** Forge environments read for compare pickers when the release settings name none. */
const DEPLOYED_ENVIRONMENTS = 60
/** Environments whose newest deployment is read at once. */
const DEPLOYED_CONCURRENCY = 8
/** How long the environments read from the forge are kept. */
const DEPLOYED_SECONDS = 5 * 60

const deployedSchema = z.array(z.object({ environment: z.string(), ref: z.string() }))

const fixedSha = /^[0-9a-f]{40}$/u

const fixedRange = (from: string | undefined, to: string): from is string =>
  from !== undefined && fixedSha.test(from) && fixedSha.test(to)

const compareSummaryKey = (
  repo: string,
  from: string | undefined,
  to: string,
  code: boolean,
  language: string,
) =>
  `release:compare-summary:${repo}:${from}:${to}:${code ? 'code' : 'log'}:${language.toLowerCase()}`

const summaryTaskKey = (
  repo: string,
  from: string | undefined,
  to: string,
  code: boolean,
  language: string,
) =>
  `release:compare-summary-task:${repo}:${from ?? ''}:${to}:${code ? 'code' : 'log'}:${language.toLowerCase()}`

const refTaskKey = (
  repo: string,
  input: { from?: string; to?: string },
  code: boolean,
  language: string,
) =>
  `release:compare-summary-ref:${repo}:${input.from ?? ''}:${input.to ?? ''}:${code ? 'code' : 'log'}:${language.toLowerCase()}`

const apiEnd = (ref: string, sha: string | undefined): ApiRangeEnd => ({
  ref,
  ...(sha && fixedSha.test(sha) ? { sha } : {}),
})

const dependencySideSchema = z.object({
  range: z.string().optional(),
  version: z.string().optional(),
})

const changeKindSchema = z.enum(['added', 'removed', 'updated'])

const dependencyDiffSchema: z.ZodType<DependencyDiff> = z.object({
  roots: z.array(
    z.object({
      path: z.string(),
      ecosystem: z.enum(['npm', 'go']),
      manager: z.string().optional(),
      lockfile: z.string().optional(),
      direct: z.array(
        z.object({
          name: z.string(),
          change: changeKindSchema,
          field: z.enum(['prod', 'dev', 'optional', 'peer', 'require', 'indirect']),
          workspace: z.string(),
          from: dependencySideSchema.optional(),
          to: dependencySideSchema.optional(),
        }),
      ),
      transitive: z.array(
        z.object({
          name: z.string(),
          change: changeKindSchema,
          from: z.array(z.string()).optional(),
          to: z.array(z.string()).optional(),
        }),
      ),
      transitiveCapped: z.boolean().optional(),
      counts: z.object({
        added: z.number(),
        removed: z.number(),
        updated: z.number(),
        transitiveAdded: z.number(),
        transitiveRemoved: z.number(),
        transitiveUpdated: z.number(),
      }),
      errors: z.array(z.string()),
    }),
  ),
  skipped: z.number(),
  partial: z.boolean(),
})

const storedSummarySchema = z.object({ markdown: z.string(), code: z.boolean().optional() })

const compareFiles = async (forge: GitForge, repo: RepoRef, from: string, to: string) => {
  if (!forge.compareCommits) throw new Error('the forge cannot compare commits')
  return forge.compareCommits(repo.path, from, to)
}

const compareVersion = (tag: VersionTag): ReleaseCompareVersion => {
  const version: ReleaseCompareVersion = { tag: tag.tag, version: tag.version, sha: tag.sha }
  if (tag.date) version.date = tag.date
  if (tag.version.includes('-')) version.prerelease = true
  return version
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** In-memory stand-in for `Store.kv` on servers without one, honoring TTLs. */
function memoryKv(): Pick<KvStore, 'get' | 'set' | 'delete' | 'compareAndSet'> {
  const values = new Map<string, { value: unknown; expiresAt?: number }>()
  const live = (key: string) => {
    const entry = values.get(key)
    if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) values.delete(key)
    return values.get(key)?.value
  }
  const put = (key: string, value: unknown, ttlSeconds?: number) =>
    void values.set(key, {
      value,
      ...(ttlSeconds !== undefined ? { expiresAt: Date.now() + ttlSeconds * 1000 } : {}),
    })
  return {
    get: async (key) => live(key),
    set: async (key, value, ttlSeconds) => put(key, value, ttlSeconds),
    delete: async (key) => void values.delete(key),
    compareAndSet: async (key, expected, value, ttlSeconds) => {
      const current = live(key)
      const same =
        current === undefined
          ? expected === undefined
          : expected !== undefined && canonicalJson(current) === canonicalJson(expected)
      if (!same) return false
      put(key, value, ttlSeconds)
      return true
    },
  }
}

async function mapLimited<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>) {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      // oxlint-disable-next-line no-await-in-loop -- a bounded pool of workers
      results[index] = await map(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const key = (kind: string, repo: RepoRef) => `release:${kind}:${repoKeyOf(repo)}`

const repoSchema = z.object({ forge: z.string(), path: z.string() })

/** Whether a stored row was read under another flow mode than `settings`. */
const staleFor = (stored: BoardRead, settings: ReleaseSettings) =>
  stored.row.error === undefined && stored.row.mode !== settings.flow.mode
const boardIndexSchema = z.object({ repos: z.array(repoSchema), readAt: z.string() })
const storedRowSchema = z.object({
  readAt: z.string(),
  row: z.custom<ReleaseBoardRow>(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      'repo' in value &&
      'stage' in value &&
      'environments' in value,
  ),
})
type BoardRead = { row: ReleaseBoardRow }
const tagsSchema = z.object({
  tags: z.array(
    z.object({
      name: z.string(),
      sha: z.string(),
      committedAt: z.string().optional(),
      createdAt: z.string().optional(),
    }),
  ),
  complete: z.boolean(),
})

type StoredTags = z.infer<typeof tagsSchema>

/**
 * Whether `before` is dated no later than `tag`. Tags are read newest commit first, so a partial
 * list whose version before `tag` is also older by date is unlikely to still miss one between
 * them; a maintenance tag dated after `tag` is not proof.
 */
const datedBefore = (before: VersionTag, tag: VersionTag) =>
  !before.date || !tag.date || Date.parse(before.date) <= Date.parse(tag.date)

/** Whether `versions` hold `ref` (a version tag or version) and the shown version before it. */
const knowsBefore = (settings: ReleaseSettings, versions: readonly VersionTag[], ref: string) => {
  const at = versions.findIndex((tag) => tag.tag === ref || tag.version === ref.replace(/^v/u, ''))
  if (at === -1) return false
  const before = timelineVersions(settings, versions).find((tag) => versions.indexOf(tag) > at)
  return before !== undefined && datedBefore(before, versions[at]!)
}

/** Whether `versions` hold the timeline page and the version before each version on it. */
const knowsPage = (
  settings: ReleaseSettings,
  versions: readonly VersionTag[],
  offset: number,
  limit: number,
) => {
  const shown = timelineVersions(settings, versions)
  if (shown.length <= offset + limit + 1) return false
  return shown
    .slice(offset, offset + limit)
    .every((tag, at) => datedBefore(shown[offset + at + 1]!, tag))
}

/** Whether `ref` reads as a version tag or version under the settings' tag format. */
const looksLikeVersion = (settings: ReleaseSettings, ref: string) =>
  versionOfTag(settings.version.tagFormat, ref) !== undefined ||
  isValidVersion(settings, ref.replace(/^v/u, ''))

const linksOf = (forge: GitForge, facts: ReleaseFacts, settings: ReleaseSettings) =>
  forgeLinks({
    kind: forge.kind === 'github' ? 'github' : 'gitlab',
    webUrl: facts.webUrl,
    ...(settings.changelog.ticketUrl ? { ticketUrl: settings.changelog.ticketUrl } : {}),
  })

const linksFor = (forge: GitForge, webUrl: string, settings: ReleaseSettings) =>
  forgeLinks({
    kind: forge.kind === 'github' ? 'github' : 'gitlab',
    webUrl,
    ...(settings.changelog.ticketUrl ? { ticketUrl: settings.changelog.ticketUrl } : {}),
  })

const latestDeploy = async (
  forge: GitForge,
  repo: RepoRef,
  settings: ReleaseSettings,
  facts: ReleaseFacts,
): Promise<DeployState | undefined> => {
  if (!facts.latest || settings.deploy.environments.length === 0) return undefined
  return readDeployState(forge, repo, settings, facts.latest.tag).catch(() => undefined)
}

/**
 * Releases on the server, read only: reads release state from the forges with the `releases`
 * setting of each repository (only repositories that turned releases on), keeps an overview
 * snapshot in the store's key-value part and rereads a repository shortly after its forge events;
 * tag events drop the cached tag list. Ranges between two version tags are cached in kv for good.
 * Nothing is ever written to a forge.
 */
function createReleaseService(deps: ServerDeps) {
  const { config, store } = deps
  const kv = store.kv ?? memoryKv()
  const refreshDelayMs = deps.releaseRefreshDelayMs ?? REFRESH_DELAY_MS
  const scheduled = new Set<string>()
  let refreshing: Promise<void> | undefined

  const forgeOf = (repo: RepoRef): GitForge => {
    const definition = config.forges[repo.forge]
    if (!definition) throw new Error(`forge ${repo.forge} is not configured`)
    return definition.create()
  }

  const entriesOf = (settingKey: string) => store.settings.list(settingKey)

  const settingsOf = async (repo: RepoRef): Promise<ReleaseSettings> => {
    const entry = resolveSetting(
      await entriesOf(releaseSettingsKey),
      releaseSettingsKey,
      repoTarget(config, repo),
    )
    return releaseSettings(entry?.value)
  }

  /** Whether a setting names the repository or one of its owner teams, not only everything. */
  const configuredFor = async (repo: RepoRef) => {
    const entry = resolveSetting(
      await entriesOf(releaseSettingsKey),
      releaseSettingsKey,
      repoTarget(config, repo),
    )
    return entry !== undefined && entry.scope.all !== true
  }

  const load = async (repo: RepoRef) => {
    const settings = await settingsOf(repo)
    const forge = forgeOf(repo)
    const facts = await collectFacts({ forge, repo, settings })
    return { settings, forge, facts }
  }

  const planFor = (step: 'propose' | 'version', loaded: Awaited<ReturnType<typeof load>>) =>
    planRelease({
      step,
      facts: loaded.facts,
      settings: loaded.settings,
      links: linksOf(loaded.forge, loaded.facts, loaded.settings),
      now: deps.now(),
    })

  const trackerOf = deps.issueTracker ?? issueTrackerFor(deps)

  /** Tracker issues of `keys`; empty without a tracker or when it fails. */
  const issuesOf = async (repo: RepoRef, keys: readonly string[]): Promise<Record<string, Issue>> =>
    keys.length === 0
      ? {}
      : issuesByKey(await trackerOf(repo).catch(() => undefined), keys, (error) =>
          console.error(
            `releases: reading issues of ${repoKeyOf(repo)} failed: ${messageOf(error)}`,
          ),
        )

  // Reads

  /** The board row of loaded facts with the deploy state of the latest version. */
  const rowOf = async (
    repo: RepoRef,
    loaded: Awaited<ReturnType<typeof load>>,
    known?: { deploy?: DeployState },
  ) => {
    const deployState = known
      ? known.deploy
      : await latestDeploy(loaded.forge, repo, loaded.settings, loaded.facts)
    return boardRow(
      loaded.settings,
      loaded.facts,
      deps.now(),
      deployState ? { deploy: deployState } : {},
    )
  }

  const row = async (repo: RepoRef): Promise<BoardRead | undefined> => {
    try {
      if (!(await settingsOf(repo)).enabled) return undefined
      return { row: await rowOf(repo, await load(repo)) }
    } catch (error) {
      const value: ReleaseBoardRow = {
        repo,
        stage: 'idle' as const,
        mode: 'merge-request' as const,
        ahead: 0,
        aheadCapped: false,
        unreleased: 0,
        unreleasedCapped: false,
        tickets: [],
        pipelines: {},
        reasons: [],
        leftOut: 0,
        tasks: 0,
        environments: [],
        error: messageOf(error),
      }
      return { row: value }
    }
  }

  /** The fleet, listed forge by forge; a forge that cannot be listed is logged and left out. */
  const repositories = async () => {
    const { repos, failed } = await knownRepos(config)
    for (const failure of failed) console.error(`releases: listing the fleet failed: ${failure}`)
    return repos
  }

  // Overview: a snapshot in the key-value store, refreshed on forge events and every half hour

  const saveRow = async (repo: RepoRef, value: BoardRead | undefined) => {
    if (value) await kv.set(key('board:row', repo), { readAt: deps.now().toISOString(), ...value })
    else await kv.delete(key('board:row', repo))
    const index = readStored(boardIndexSchema, await kv.get(BOARD_INDEX))
    if (!index) return
    const listed = index.repos.some((entry) => repoKeyOf(entry) === repoKeyOf(repo))
    if (value && !listed) await kv.set(BOARD_INDEX, { ...index, repos: [...index.repos, repo] })
    if (!value && listed)
      await kv.set(BOARD_INDEX, {
        ...index,
        repos: index.repos.filter((entry) => repoKeyOf(entry) !== repoKeyOf(repo)),
      })
  }

  const storedRow = async (repo: RepoRef) =>
    readStored(storedRowSchema, await kv.get(key('board:row', repo)))

  const refreshRow = async (repo: RepoRef) => saveRow(repo, await row(repo))

  /** Rereads one repository once events stop arriving for `refreshDelayMs`; bursts collapse. */
  const refreshSoon = (repo: RepoRef) => {
    const id = repoKeyOf(repo)
    if (scheduled.has(id)) return
    scheduled.add(id)
    const work = sleep(refreshDelayMs)
      .then(() => {
        scheduled.delete(id)
        return refreshRow(repo)
      })
      .catch((error: unknown) => {
        scheduled.delete(id)
        console.error(`releases: refreshing ${id} failed: ${messageOf(error)}`)
      })
    deps.onBackground?.(work)
  }

  /**
   * Rereads every repository of the fleet that turned releases on; others cost one
   * settings read and no forge call. One run at a time here.
   */
  const refreshBoard = () => {
    refreshing ??= (async () => {
      try {
        await kv.set(BOARD_REFRESHING, deps.now().toISOString(), BOARD_REFRESHING_SECONDS)
        const repos = await repositories()
        const rows = await mapLimited(repos, BOARD_CONCURRENCY, async (repo) => {
          const value = await row(repo)
          await saveRow(repo, value)
          return value
        })
        await kv.set(BOARD_INDEX, {
          repos: repos.filter((_, at) => rows[at] !== undefined),
          readAt: deps.now().toISOString(),
        })
      } catch (error) {
        console.error(`releases: refreshing the overview failed: ${messageOf(error)}`)
      } finally {
        await kv.delete(BOARD_REFRESHING).catch(() => {})
        refreshing = undefined
      }
    })()
    return refreshing
  }

  const refreshBoardLater = () => {
    const work = refreshBoard()
    deps.onBackground?.(work)
  }

  /** Refreshes the overview now when it is older than the interval, then every interval. */
  const startBoardRefresh = (intervalMs = BOARD_REFRESH_MS) => {
    void (async () => {
      const index = readStored(boardIndexSchema, await kv.get(BOARD_INDEX))
      if (!index || deps.now().getTime() - Date.parse(index.readAt) >= intervalMs)
        await refreshBoard()
    })()
    const timer = setInterval(() => void refreshBoard(), intervalMs)
    return () => clearInterval(timer)
  }

  /** One card per readable repository with releases on. */
  const overview = async (
    principal: Principal,
    filter: { team?: string; refresh?: boolean },
  ): Promise<ReleaseOverview> => {
    let index = readStored(boardIndexSchema, await kv.get(BOARD_INDEX))
    if (!index) {
      await refreshBoard()
      index = readStored(boardIndexSchema, await kv.get(BOARD_INDEX)) ?? {
        repos: [],
        readAt: deps.now().toISOString(),
      }
    } else if (
      filter.refresh ||
      deps.now().getTime() - Date.parse(index.readAt) >= 2 * BOARD_REFRESH_MS
    ) {
      if ((await kv.get(BOARD_REFRESHING)) === undefined) refreshBoardLater()
    }
    const repos = index.repos.filter(
      (repo) => !filter.team || repoTarget(config, repo).teams.includes(filter.team),
    )
    const cards = (await cardsOf(repos, principal)).toSorted((a, b) =>
      repoKeyOf(a.repo).localeCompare(repoKeyOf(b.repo)),
    )
    return {
      cards,
      readAt: index.readAt,
      refreshing: refreshing !== undefined || (await kv.get(BOARD_REFRESHING)) !== undefined,
    }
  }

  /**
   * Cards of `repos` that `principal` may read, or of all when no principal is given. A row read
   * under another flow mode is reread soon.
   */
  const cardsOf = async (repos: readonly RepoRef[], principal?: Principal) => {
    const readable = repos.filter(
      (repo) =>
        !principal ||
        can(principal, 'releases:read', { kind: 'repo', repo: repoTarget(config, repo) }),
    )
    const entries = await entriesOf(releaseSettingsKey)
    const cards = await Promise.all(
      readable.map(async (repo) => {
        const stored = await storedRow(repo)
        if (!stored) return undefined
        const settings = releaseSettings(
          resolveSetting(entries, releaseSettingsKey, repoTarget(config, repo))?.value,
        )
        if (staleFor(stored, settings)) refreshSoon(repo)
        return stored.row
      }),
    )
    return cards.filter((card) => card !== undefined)
  }

  /**
   * The stored cards as last read, never reading a forge: of those `principal` may read, or of
   * every repository when no principal is given.
   */
  const snapshot = async (principal?: Principal): Promise<ReleaseCard[]> => {
    const index = readStored(boardIndexSchema, await kv.get(BOARD_INDEX))
    return index ? cardsOf(index.repos, principal) : []
  }

  // Timeline: past versions from tags, ranges between two tags cached for good

  /**
   * Tags newest first, read in growing pages until `enough` holds for their version tags, every
   * tag is read or `TAG_MAX` is reached; the list read so far is cached for `TAGS_TTL_SECONDS`.
   */
  const tagsOf = async (
    forge: GitForge,
    repo: RepoRef,
    settings: ReleaseSettings,
    enough: (versions: readonly VersionTag[]) => boolean,
  ): Promise<StoredTags> => {
    let stored = readStored(tagsSchema, await kv.get(key('tags', repo)))
    for (;;) {
      if (!forge.listTags) return { tags: [], complete: true }
      if (
        stored &&
        (stored.complete ||
          stored.tags.length >= TAG_MAX ||
          enough(versionTags(settings, stored.tags)))
      )
        return stored
      const limit = stored ? Math.min(TAG_MAX, stored.tags.length * 2) : TAG_PAGE
      // oxlint-disable-next-line no-await-in-loop -- each page size depends on the previous read
      const read = await forge.listTags(repo.path, { limit })
      stored = {
        tags: read.map((tag) => ({
          name: tag.name,
          sha: tag.sha,
          ...(tag.committedAt ? { committedAt: tag.committedAt } : {}),
          ...(tag.createdAt ? { createdAt: tag.createdAt } : {}),
        })),
        complete: read.length < limit,
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      await kv.set(key('tags', repo), stored, TAGS_TTL_SECONDS)
    }
  }

  const versionSource = async (
    repo: RepoRef,
    enough: (settings: ReleaseSettings, versions: readonly VersionTag[]) => boolean,
  ) => {
    const settings = await settingsOf(repo)
    const forge = forgeOf(repo)
    const [repository, tags] = await Promise.all([
      forge.getRepository(repo.path),
      tagsOf(forge, repo, settings, (versions) => enough(settings, versions)),
    ])
    return {
      forge,
      repo,
      settings,
      versions: versionTags(settings, tags.tags),
      complete: tags.complete,
      cache: kv,
      links: linksFor(forge, repository.webUrl, settings),
      defaultBranch: repository.defaultBranch,
    }
  }

  /**
   * One page of the version timeline, newest first. The first page also carries the next,
   * unreleased version from the overview snapshot (read now when there is none yet).
   */
  const timeline = async (
    repo: RepoRef,
    page: { offset?: number; limit?: number } = {},
  ): Promise<ReleaseTimelineView> => {
    const offset = page.offset ?? 0
    const limit = Math.min(TIMELINE_LIMIT, Math.max(1, page.limit ?? 10))
    const source = await versionSource(repo, (settings, versions) =>
      knowsPage(settings, versions, offset, limit),
    )
    const [result, next] = await Promise.all([
      versionTimeline({ ...source, offset, limit }),
      offset === 0 && source.settings.enabled
        ? storedRow(repo).then(async (stored) => {
            if (stored) return stored.row
            await refreshRow(repo)
            return (await storedRow(repo))?.row
          })
        : undefined,
    ])
    return {
      repo,
      enabled: source.settings.enabled,
      ...(next ? { next } : {}),
      versions: result.versions,
      total: result.total,
      ...(result.nextOffset !== undefined ? { nextOffset: result.nextOffset } : {}),
    }
  }

  /** One version in full, with the live deploy state when environments are set. */
  const versionOf = async (repo: RepoRef, tag: string) => {
    const source = await versionSource(
      repo,
      (settings, versions) =>
        !looksLikeVersion(settings, tag) || knowsBefore(settings, versions, tag),
    )
    const found = await versionDetail({ ...source, tag })
    if (!found) return undefined
    const issues = await issuesOf(
      repo,
      found.tasks.map((task) => task.key),
    )
    const detail = { ...found, tasks: withIssues(found.tasks, issues) }
    const live =
      source.settings.deploy.environments.length > 0
        ? await readDeployState(source.forge, repo, source.settings, tag).catch(() => undefined)
        : undefined
    return { ...detail, ...(live ? { deploy: live } : {}) }
  }

  /**
   * The ends of a range as `changes` resolves them, without reading the changes: the labels shown
   * (`from`, `to`), the commits or refs to read between (`fromRef`, `toRef`) and the matched tags.
   */
  const resolveEnds = async (repo: RepoRef, range: { from?: string; to?: string } = {}) => {
    const source = await versionSource(repo, (settings, versions) => {
      const wanted = (ref: string | undefined) =>
        ref === undefined ||
        !looksLikeVersion(settings, ref) ||
        versions.some((tag) => tag.tag === ref || tag.version === ref.replace(/^v/u, ''))
      if (!wanted(range.from)) return false
      if (range.to === undefined)
        return range.from !== undefined || timelineVersions(settings, versions).length > 0
      if (!wanted(range.to)) return false
      return (
        range.from !== undefined ||
        !looksLikeVersion(settings, range.to) ||
        knowsBefore(settings, versions, range.to)
      )
    })
    const shown = timelineVersions(source.settings, source.versions)
    const find = (ref: string) =>
      source.versions.find((tag) => tag.tag === ref || tag.version === ref.replace(/^v/u, ''))
    const target = range.to ? find(range.to) : undefined
    const targetBranch = source.settings.flow.target ?? source.defaultBranch
    const branch =
      range.to === undefined || (target === undefined && range.to === targetBranch)
        ? targetBranch
        : undefined
    const start = range.from
      ? find(range.from)
      : target
        ? shown.find(
            (tag) =>
              tag !== target && source.versions.indexOf(tag) > source.versions.indexOf(target),
          )
        : shown[0]
    const from = start?.tag ?? range.from
    const to = target?.tag ?? range.to ?? branch!
    return {
      source,
      start,
      target,
      branch,
      from,
      to,
      fromRef: start?.sha ?? range.from,
      toRef: target?.sha ?? to,
    }
  }

  /** `changes` with the forge and the commits or refs the range was read between. */
  const resolvedChanges = async (repo: RepoRef, range: { from?: string; to?: string } = {}) => {
    const { source, start, target, branch, from, to, fromRef, toRef } = await resolveEnds(
      repo,
      range,
    )
    const found = await rangeChanges({
      forge: source.forge,
      repo,
      settings: source.settings,
      ...(start
        ? { from: start.sha, current: start.version }
        : range.from
          ? { from: range.from }
          : {}),
      to: target?.sha ?? to,
      cache: kv,
      links: source.links,
    })
    const releaseRange =
      target !== undefined || branch !== undefined || range.to === source.settings.flow.source
    const issues = releaseRange
      ? await issuesOf(
          repo,
          found.tasks.map((task) => task.key),
        )
      : {}
    const compareUrl = from ? source.links.compare(from, to) : undefined
    const changes: ReleaseChanges = {
      repo,
      ...found,
      tasks: withIssues(found.tasks, issues),
      ...(from ? { from } : {}),
      to,
      unreleased: branch !== undefined,
      ...(compareUrl ? { compareUrl } : {}),
    }
    return { changes, forge: source.forge, fromRef, toRef }
  }

  /**
   * Changes between two refs: `from` and `to` name version tags (or versions) or other refs.
   * Without `to`, the target branch (the next release); without `from`, the version before `to`
   * (the latest version for the target branch). Tasks carry tracker issues when one answers and
   * the range ends at a version or the configured target or source branch, so an arbitrary branch
   * cannot pull issue titles through the repository's tracker credential.
   */
  const changes = async (
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
  ): Promise<ReleaseChanges> => (await resolvedChanges(repo, range)).changes

  /**
   * Dependency changes between two refs, kept for `COMPARE_CACHE_SECONDS` (`final`) when both are
   * fixed commits and every file read succeeded; `null` with the reason when there is no start, the forge cannot compare commits or
   * the comparison failed. `files` saves a second comparison when the caller has one.
   */
  const dependenciesBetween = async (
    forge: GitForge,
    repo: RepoRef,
    from: string | undefined,
    to: string,
    files?: readonly DiffFile[],
  ): Promise<{ dependencies: DependencyDiff | null; reason?: string; final?: boolean }> => {
    if (from === undefined)
      return { dependencies: null, reason: 'the range starts at the first commit' }
    if (!forge.compareCommits)
      return { dependencies: null, reason: 'the forge cannot compare commits' }
    const fixed = fixedRange(from, to)
    const cacheKey = `release:dependencies:${repoKeyOf(repo)}:${from}:${to}`
    if (fixed) {
      const stored = readStored(dependencyDiffSchema, await kv.get(cacheKey).catch(() => undefined))
      if (stored) return { dependencies: stored, final: true }
    }
    try {
      const changed = files ?? (await compareFiles(forge, repo, from, to))
      let readFailed = false
      const dependencies = await diffDependencies({
        files: changed,
        read: (path, side) =>
          forge.readFile(repo.path, path, side === 'from' ? from : to).catch((error: unknown) => {
            readFailed = true
            throw error
          }),
        partial: changed.length >= COMPARE_FILE_CAP,
      })
      const final = fixed && !readFailed
      if (final) await kv.set(cacheKey, dependencies, COMPARE_CACHE_SECONDS).catch(() => {})
      return { dependencies, final }
    } catch (error) {
      return { dependencies: null, reason: `comparing the commits failed: ${messageOf(error)}` }
    }
  }

  const agentOf = async (repo: RepoRef) =>
    deps.agentFor ? deps.agentFor(repo).catch(() => undefined) : undefined

  /** The two ends of a resolved range as `publicApiBetween` reads them. */
  const apiEnds = (resolved: Awaited<ReturnType<typeof resolvedChanges>>) => {
    const { changes: found, fromRef, toRef } = resolved
    return {
      ...(found.from ? { from: apiEnd(found.from, fromRef) } : {}),
      to: found.unreleased ? { ref: found.to, head: true } : apiEnd(found.to, toRef),
    }
  }

  /**
   * `changes` with the dependency changes of the range and, with `publicApi`, how the public API
   * of the repository's own packages changed (left out when reading the records fails).
   */
  const changesWithDependencies = async (
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
    options: { publicApi?: boolean } = {},
  ): Promise<ReleaseChangesWithDependencies> => {
    const resolved = await resolvedChanges(repo, range)
    const [found, publicApi] = await Promise.all([
      dependenciesBetween(resolved.forge, repo, resolved.fromRef, resolved.toRef),
      options.publicApi
        ? publicApiBetween({ analyses: store.analyses, repo, ...apiEnds(resolved) }).catch(
            () => undefined,
          )
        : undefined,
    ])
    return {
      ...resolved.changes,
      dependencies: found.dependencies,
      ...(found.reason ? { dependenciesUnavailable: found.reason } : {}),
      ...(publicApi ? { publicApi } : {}),
    }
  }

  /**
   * How the public API of the repository's own packages changed between two refs, resolved as
   * `changes`, from stored `api-surface` records (`ReleaseCompareApi` without `backfill`); with
   * `impact`, each package carries the uses in other repositories its changes touch. `refs` are the
   * ends to snapshot so the comparison can run (`backfillRefs`); `branch` is the target branch
   * when it is an end that lacks a record (its default-branch run records it).
   */
  const compareApi = async (
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
    impact?: PublicApiBetweenInput['impact'],
  ): Promise<{ api: Omit<ReleaseCompareApi, 'backfill'>; refs: string[]; branch?: string }> => {
    const ends = apiEnds(await resolvedChanges(repo, range))
    const api = await publicApiBetween({
      analyses: store.analyses,
      repo,
      ...ends,
      ...(impact ? { impact } : {}),
    })
    const branchLacks =
      ends.to.head === true && (!api.recorded || api.missing.some((item) => item.side !== 'from'))
    return { api, refs: backfillRefs(ends, api), ...(branchLacks ? { branch: ends.to.ref } : {}) }
  }

  const heads = new Map<string, { sha: string; at: number }>()

  /**
   * The ends of a range (`resolveEnds`) and the commits they resolve to; a branch end is its head
   * now, or with `recent` its head read within the last `HEAD_CACHE_MS`.
   */
  const rangeShas = async (
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
    options: { recent?: boolean } = {},
  ) => {
    const ends = await resolveEnds(repo, range)
    const { forge } = ends.source
    const shaOf = async (ref: string) => {
      if (fixedSha.test(ref)) return ref
      const cacheKey = `${repoKeyOf(repo)}:${ref}`
      const cached = heads.get(cacheKey)
      if (options.recent && cached && deps.now().getTime() - cached.at < HEAD_CACHE_MS)
        return cached.sha
      const [head] = forge.listCommits
        ? await forge.listCommits(repo.path, { ref, limit: 1 }).catch(() => [])
        : []
      if (!head) throw new Error(`cannot find ${ref} in ${repo.path}`)
      heads.set(cacheKey, { sha: head.sha, at: deps.now().getTime() })
      return head.sha
    }
    const [fromSha, toSha] = await Promise.all([
      ends.fromRef === undefined ? undefined : shaOf(ends.fromRef),
      shaOf(ends.toRef),
    ])
    return { ends, fromSha, toSha }
  }

  /**
   * The commits two refs resolve to, as `changes` resolves them, with the label the comparison
   * shows for each end (the version tag, the branch or the ref as given). A branch end is its head
   * commit now. Reads no commits, entries or issues of the range, so it is cheap to poll. Rejects
   * when the range has no start or an end cannot be found on the forge.
   */
  const compareRange = async (
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
  ): Promise<{ from: CompareRangeEnd; to: CompareRangeEnd }> => {
    const { ends, fromSha, toSha } = await rangeShas(repo, range)
    if (!ends.from || fromSha === undefined) throw new Error('the range has no start to compare')
    return {
      from: { sha: fromSha, label: ends.from },
      to: { sha: toSha, label: ends.to },
    }
  }

  /**
   * The comparison page of two refs, resolved as `changes`, with dependency changes and whether
   * `principal` may have the AI agent describe them (`releases:run` and an agent for the
   * repository).
   */
  const compare = async (
    principal: Principal,
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
  ): Promise<ReleaseCompareView> => {
    const runs = can(principal, 'releases:run', { kind: 'repo', repo: repoTarget(config, repo) })
    const [found, agent] = await Promise.all([
      changesWithDependencies(repo, range),
      runs ? agentOf(repo) : undefined,
    ])
    return { ...found, summaryAvailable: agent !== undefined }
  }

  /**
   * Every version tag newest first, the target branch and, in the merge request flow, the source
   * branch: what a comparison can start or end at.
   */
  /**
   * The deploy environments each ref (a version tag or a branch) runs on now. With
   * `releases.deploy.environments` in configured order: what the forge reports deployed there
   * (read through the newest version's pipeline). Without configured environments, every environment the forge lists that is not
   * stopped (at most `DEPLOYED_ENVIRONMENTS`, by name) with the ref of its newest successful
   * deployment; that answer is kept `DEPLOYED_SECONDS`. Read failures leave refs unmarked.
   */
  const deployedRefs = async (
    repo: RepoRef,
    forge: GitForge,
    settings: ReleaseSettings,
    newest: string | undefined,
  ): Promise<Map<string, string[]>> => {
    const deployed = new Map<string, string[]>()
    const mark = (ref: string, environment: string) =>
      deployed.set(ref, [...(deployed.get(ref) ?? []), environment])
    if (settings.deploy.environments.length > 0) {
      const state = newest
        ? await readDeployState(forge, repo, settings, newest).catch(() => undefined)
        : undefined
      for (const summary of environmentSummaries(settings, state))
        if (summary.tag) mark(summary.tag, summary.name)
      return deployed
    }
    const cacheKey = key('deployed', repo)
    const cached = readStored(deployedSchema, await kv.get(cacheKey).catch(() => undefined))
    const found =
      cached ??
      (await (async () => {
        if (!forge.listEnvironments || !forge.listDeployments) return []
        const environments = await forge
          .listEnvironments(repo.path, { limit: DEPLOYED_ENVIRONMENTS })
          .catch(() => [])
        const names = environments
          .filter((environment) => environment.state === 'available')
          .map((environment) => environment.name)
          .toSorted((a, b) => a.localeCompare(b))
        const rows: { environment: string; ref: string }[] = []
        for (let index = 0; index < names.length; index += DEPLOYED_CONCURRENCY) {
          // oxlint-disable-next-line no-await-in-loop -- a few environments at a time
          const batch = await Promise.all(
            names.slice(index, index + DEPLOYED_CONCURRENCY).map(async (environment) => {
              const [latest] = await forge.listDeployments!(repo.path, {
                environment,
                status: 'success',
                limit: 1,
              }).catch(() => [])
              return latest ? { environment, ref: latest.ref } : undefined
            }),
          )
          rows.push(...batch.filter((read) => read !== undefined))
        }
        await kv.set(cacheKey, rows, DEPLOYED_SECONDS).catch(() => {})
        return rows
      })())
    for (const entry of found) mark(entry.ref, entry.environment)
    return deployed
  }

  const refs = async (repo: RepoRef): Promise<ReleaseCompareRefs> => {
    const source = await versionSource(repo, () => false)
    const target = source.settings.flow.target ?? source.defaultBranch
    const sourceBranch =
      source.settings.flow.mode === 'merge-request' && source.settings.flow.source !== target
        ? source.settings.flow.source
        : undefined
    const deployed = await deployedRefs(
      repo,
      source.forge,
      source.settings,
      source.versions[0]?.tag,
    )
    return {
      repo,
      versions: source.versions.map((tag) => {
        const environments = deployed.get(tag.tag)
        return { ...compareVersion(tag), ...(environments && { environments }) }
      }),
      branches: [
        { name: target, role: 'target' as const },
        ...(sourceBranch ? [{ name: sourceBranch, role: 'source' as const }] : []),
      ].map((branch) => {
        const environments = deployed.get(branch.name)
        return { ...branch, ...(environments && { environments }) }
      }),
    }
  }

  const agentFor = async (repo: RepoRef) => {
    const agent = await deps.agentFor?.(repo)
    if (!agent) throw new Error('no AI agent is configured for this repository')
    return agent
  }

  const describeRange = async (
    repo: RepoRef,
    input: { from?: string; to?: string; code?: boolean },
    agent: Awaited<ReturnType<typeof agentFor>>,
    language: string,
  ): Promise<{ summary: ReleaseCompareSummary; final: boolean }> => {
    const resolved = await resolvedChanges(repo, {
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
    })
    const { fromRef, toRef, forge } = resolved
    const fixed = fixedRange(fromRef, toRef)
    const keyOf = (code: boolean) =>
      compareSummaryKey(repoKeyOf(repo), fromRef, toRef, code, language)
    const wantsCode = input.code === true && fromRef !== undefined
    if (fixed) {
      const stored = readStored(
        storedSummarySchema,
        await kv.get(keyOf(wantsCode)).catch(() => undefined),
      )
      if (stored)
        return {
          summary: { markdown: stored.markdown, code: stored.code ?? wantsCode, cached: true },
          final: true,
        }
    }
    const files =
      wantsCode && fromRef !== undefined
        ? await compareFiles(forge, repo, fromRef, toRef).catch(() => undefined)
        : undefined
    const code = files ? rangeCodeDiff(files) : undefined
    const withCode = code !== undefined && code.files.length > 0
    const found = await dependenciesBetween(forge, repo, fromRef, toRef, files)
    const dependencies = found.dependencies ? renderDependencyDiff(found.dependencies) : ''
    const markdown = await writeRangeSummary(agent, {
      entries: resolved.changes.entries,
      ...(resolved.changes.from ? { from: resolved.changes.from } : {}),
      to: resolved.changes.to,
      ...(withCode ? { code } : {}),
      ...(dependencies ? { dependencies } : {}),
      language,
    })
    const final = found.final === true && (!wantsCode || files !== undefined)
    if (final && fixed)
      await kv
        .set(keyOf(wantsCode), { markdown, code: withCode }, COMPARE_CACHE_SECONDS)
        .catch(() => {})
    return { summary: { markdown, code: withCode, cached: false }, final }
  }

  const tasks = summaryTasks({
    kv,
    now: deps.now,
    ...(deps.onBackground ? { onBackground: deps.onBackground } : {}),
  })

  type SummaryShas = { fromSha: string | undefined; toSha: string }

  /**
   * The task of one `code` flag: the one of the commits the ends resolve to, else the description
   * kept between fixed commits, else with `follow` the task last started for the same refs (a
   * branch end that moved since keeps showing it).
   */
  const summaryTaskState = async (
    repo: RepoRef,
    input: { from?: string; to?: string },
    shas: SummaryShas,
    code: boolean,
    language: string,
    follow: boolean,
  ): Promise<ReleaseCompareSummaryState> => {
    const wantsCode = code && shas.fromSha !== undefined
    const withCode = (state: ReleaseCompareSummaryState): ReleaseCompareSummaryState =>
      state.status === 'done' || state.status === 'none' ? state : { ...state, code }
    const taskKey = summaryTaskKey(repoKeyOf(repo), shas.fromSha, shas.toSha, wantsCode, language)
    const state = await tasks.read(taskKey)
    if (state.status === 'running' || state.status === 'done') return withCode(state)
    if (fixedRange(shas.fromSha, shas.toSha)) {
      const stored = readStored(
        storedSummarySchema,
        await kv
          .get(compareSummaryKey(repoKeyOf(repo), shas.fromSha, shas.toSha, wantsCode, language))
          .catch(() => undefined),
      )
      if (stored)
        return {
          status: 'done',
          markdown: stored.markdown,
          code: stored.code ?? wantsCode,
          cached: true,
        }
    }
    if (state.status === 'failed' || !follow) return withCode(state)
    const pointer = z
      .string()
      .safeParse(
        await kv
          .get(refTaskKey(repoKeyOf(repo), input, wantsCode, language))
          .catch(() => undefined),
      )
    if (!pointer.success || pointer.data === taskKey) return state
    return withCode(await tasks.read(pointer.data))
  }

  /** The task key and run of the AI description of a range, as `startCompareSummary` starts it. */
  const summaryTask = async (
    repo: RepoRef,
    input: { from?: string; to?: string; code?: boolean },
  ) => {
    const agent = await agentFor(repo)
    const [shas, language] = await Promise.all([rangeShas(repo, input), aiLanguageOf(deps, repo)])
    const code = input.code === true
    const wantsCode = code && shas.fromSha !== undefined
    const taskKey = summaryTaskKey(repoKeyOf(repo), shas.fromSha, shas.toSha, wantsCode, language)
    const run = async () => {
      const { summary, final } = await describeRange(repo, input, agent, language)
      return { summary, keepSeconds: final ? COMPARE_CACHE_SECONDS : PARTIAL_SUMMARY_SECONDS }
    }
    const current = await summaryTaskState(repo, input, shas, code, language, false)
    const remember = () =>
      kv
        .set(
          refTaskKey(repoKeyOf(repo), input, wantsCode, language),
          taskKey,
          PARTIAL_SUMMARY_SECONDS,
        )
        .catch(() => {})
    return { code, taskKey, run, current, remember }
  }

  /**
   * Where the AI description of a range stands (`ReleaseCompareSummaryState`), per pair of commits
   * the ends resolve to (a branch head read within the last `HEAD_CACHE_MS`), `code` flag and AI
   * language; a task started for the same refs before a branch end moved still answers. Without
   * `code` it is the running task of either flag, else the finished one with code, else the one
   * without. Starts nothing.
   */
  const compareSummaryState = async (
    repo: RepoRef,
    input: { from?: string; to?: string; code?: boolean },
  ): Promise<ReleaseCompareSummaryState> => {
    const [shas, language] = await Promise.all([
      rangeShas(repo, input, { recent: true }),
      aiLanguageOf(deps, repo),
    ])
    if (input.code !== undefined)
      return summaryTaskState(repo, input, shas, input.code, language, true)
    const states = await Promise.all([
      summaryTaskState(repo, input, shas, true, language, true),
      summaryTaskState(repo, input, shas, false, language, true),
    ])
    const first = (status: ReleaseCompareSummaryState['status']) =>
      states.find((state) => state.status === status)
    return first('running') ?? first('done') ?? first('failed') ?? { status: 'none' }
  }

  /**
   * Starts the AI description of a range in the background and
   * answers its state: `running`, or `done` (with `cached`) when one of the same commits, `code`
   * flag and AI language exists. Joins a description that is already running; starts a failed one
   * again. Non-final descriptions (dependencies partly read) are kept for an hour. Rejects without
   * an agent.
   */
  const startCompareSummary = async (
    repo: RepoRef,
    input: { from?: string; to?: string; code?: boolean },
  ): Promise<ReleaseCompareSummaryState> => {
    const task = await summaryTask(repo, input)
    if (task.current.status === 'done') return { ...task.current, cached: true }
    if (task.current.status === 'running') return task.current
    const state = await tasks.start(task.taskKey, task.run)
    if (state.status === 'running') await task.remember()
    return state.status === 'done' ? { ...state, cached: true } : { ...state, code: task.code }
  }

  const view = async (principal: Principal, repo: RepoRef): Promise<ReleaseRepoView> => {
    const loaded = await load(repo)
    const { settings, facts, forge } = loaded
    const proposal =
      settings.flow.mode === 'merge-request' && facts.source && facts.ahead.length > 0
        ? planFor('propose', loaded)
        : undefined
    const versionPlan =
      settings.flow.mode !== 'external' && facts.unreleased.length > 0
        ? planFor('version', loaded)
        : undefined
    const deployState = await latestDeploy(forge, repo, settings, facts)
    const rowValue = await rowOf(repo, loaded, deployState ? { deploy: deployState } : {})
    const links = releaseLinks(forge.kind === 'github' ? 'github' : 'gitlab', facts, deployState)
    await saveRow(repo, settings.enabled ? { row: rowValue } : undefined)
    const issues = await issuesOf(repo, [
      ...new Set(
        [...(proposal?.entries ?? []), ...(versionPlan?.entries ?? [])].flatMap(
          (entry) => entry.tickets,
        ),
      ),
    ])
    return {
      repo,
      row: rowValue,
      settings,
      ...(proposal ? { proposal } : {}),
      ...(versionPlan ? { version: versionPlan } : {}),
      versions: facts.versions.slice(0, 20),
      ...(deployState ? { deploy: deployState } : {}),
      links,
      can: {
        configure: can(principal, 'settings:write', {
          kind: 'repo',
          repo: repoTarget(config, repo),
        }),
      },
      ...(Object.keys(issues).length > 0 ? { issues } : {}),
    }
  }

  /**
   * The flow suggested for a repository from what it already does, read from the forge on each
   * call, and whether a setting already names the repository or one of its owner teams.
   */
  const detect = async (repo: RepoRef): Promise<ReleaseDetectView> => {
    const [detection, configured] = await Promise.all([
      detectRepositoryFlow(forgeOf(repo), repo),
      configuredFor(repo),
    ])
    return { repo, detection, configured }
  }

  const deployOf = async (repo: RepoRef, tag: string) =>
    readDeployState(forgeOf(repo), repo, await settingsOf(repo), tag)

  // Forge events

  const onEvent = async (forgeEvent: ForgeEvent): Promise<void> => {
    if (forgeEvent.kind === 'note') return
    const repo = forgeEvent.repo
    if (!(await settingsOf(repo)).enabled) return
    if (forgeEvent.kind === 'tag') await kv.delete(key('tags', repo))
    refreshSoon(repo)
  }

  return {
    settingsOf,
    overview,
    snapshot,
    startBoardRefresh,
    timeline,
    versionOf,
    changes,
    changesWithDependencies,
    compare,
    compareApi,
    compareRange,
    refs,
    compareSummaryState,
    startCompareSummary,
    view,
    detect,
    deployOf,
    onEvent,
  }
}

/** One end of a comparison: the commit it resolved to and the label the comparison shows. */
export interface CompareRangeEnd {
  sha: string
  label: string
}

export type ReleaseService = ReturnType<typeof createReleaseService>

const services = new WeakMap<ServerDeps, ReleaseService>()

/** The one release service of a server, shared by routes and the event dispatcher. */
export function releaseServiceFor(deps: ServerDeps): ReleaseService {
  let service = services.get(deps)
  if (!service) {
    service = createReleaseService(deps)
    services.set(deps, service)
  }
  return service
}
