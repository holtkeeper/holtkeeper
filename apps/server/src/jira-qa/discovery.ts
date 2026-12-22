import type { JiraRepoScope } from '@holtkeeper/api'
import { ticketKeys } from '@holtkeeper/commit-conventions'
import type { DiffFile, FoundCommit, FoundMergeRequest, GitForge, RepoRef } from '@holtkeeper/forge'
import {
  type QaChange,
  type QaChangeDetail,
  type QaDownstreamImpact,
  type QaRepoHistory,
  type QaSettings,
  type QaUnmergedBranch,
  catchAllMatcher,
  changeDetail,
  changeIdentity,
  changesOf,
  cleanTitle,
  qaRepoHistorySchema,
  qaSettingKey,
  qaSettings,
  readRepoHistory,
} from '@holtkeeper/qa'
import { readStored, releaseSettings, releaseSettingsKey } from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'

import type { ApiCatalog } from '../api-surface/catalog.ts'
import type { UsageIndex } from '../api-surface/usages.ts'
import { type ServerDeps, repoKey } from '../context.ts'
import { listedRepos } from '../updates.ts'

const DAY_MS = 24 * 60 * 60_000
const LOOKBACK_DAYS = 90
const MEMBER_CACHE_MS = 5 * 60_000
const HISTORY_FRESH_MS = 15 * 60_000
const HISTORY_TTL_SECONDS = 30 * 24 * 60 * 60
const READ_CONCURRENCY = 8
const FAST_DIRECT_REFRESH_CAP = 4
const FAST_ACTIVE_BRANCH_CAP = 6
const FAST_BRANCH_CANDIDATE_CAP = 10

const historyKey = (repo: RepoRef) => `qa:history:${repoKey(repo)}`

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const idx = next++
      // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
      results[idx] = await run(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export interface DiscoveredIssueChanges {
  changes: QaChange[]
  repos: { repo: RepoRef; tracked: boolean; changes: number }[]
  unmergedBranches: QaUnmergedBranch[]
  downstreamConsumers: QaDownstreamImpact[]
}

export interface LoadedChangeDiff {
  change: QaChange
  files: DiffFile[]
  detail: QaChangeDetail
  baseSha?: string
  headSha: string
}

/** Loads the diff files and base/head refs of `change` from its forge. */
export async function loadChangeDiff(forge: GitForge, change: QaChange): Promise<LoadedChangeDiff> {
  if (change.kind === 'open-merge-request' && change.mergeRequest) {
    if (!forge.getMergeRequestDiff) {
      return { change, files: [], detail: { files: [] }, headSha: change.head }
    }
    const diff = await forge.getMergeRequestDiff(change.repo.path, change.mergeRequest.id)
    return {
      change,
      files: diff.files,
      detail: changeDetail(diff.files),
      baseSha: diff.refs.baseSha,
      headSha: diff.refs.headSha || change.head,
    }
  }
  if (!change.base || !forge.compareCommits) {
    return {
      change,
      files: [],
      detail: { files: [] },
      ...(change.base ? { baseSha: change.base } : {}),
      headSha: change.head,
    }
  }
  const files = await forge.compareCommits(change.repo.path, change.base, change.head)
  return {
    change,
    files,
    detail: changeDetail(files),
    baseSha: change.base,
    headSha: change.head,
  }
}

function fallbackChangeFromMr(forgeId: string, mr: FoundMergeRequest): QaChange | undefined {
  if (mr.state !== 'open' && mr.state !== 'merged') return undefined
  const head = mr.mergeCommitSha ?? mr.squashCommitSha ?? mr.headSha
  if (!head) return undefined
  const keys = [...new Set([...ticketKeys(mr.title), ...ticketKeys(mr.sourceBranch)])]
  return {
    repo: { forge: forgeId, path: mr.repo },
    kind: mr.state === 'merged' ? 'merge-request' : 'open-merge-request',
    id: `!${mr.id}`,
    branch: mr.targetBranch,
    title: cleanTitle(mr.title) || mr.title,
    at: mr.mergedAt ?? mr.updatedAt,
    authors: mr.author ? [mr.author] : [],
    keys,
    commits: [head],
    head,
    url: mr.webUrl,
    mergeRequest: {
      id: mr.id,
      title: mr.title,
      description: (mr.description ?? '').slice(0, 4000),
      sourceBranch: mr.sourceBranch,
      author: mr.author,
      url: mr.webUrl,
      draft: mr.draft,
    },
  }
}

function fallbackChangeFromCommit(forgeId: string, commit: FoundCommit): QaChange | undefined {
  if (!commit.sha) return undefined
  const keys = ticketKeys(commit.message)
  return {
    repo: { forge: forgeId, path: commit.repo },
    kind: 'commit',
    id: commit.sha.slice(0, 8),
    branch: 'HEAD',
    title: cleanTitle(commit.title) || commit.title,
    at: commit.authoredAt,
    authors: commit.authorName ? [commit.authorName] : [],
    keys,
    commits: [commit.sha],
    ...(commit.parents[0] ? { base: commit.parents[0] } : {}),
    head: commit.sha,
    ...(commit.webUrl ? { url: commit.webUrl } : {}),
  }
}

/**
 * Stateful discovery helper that finds all changes naming a Jira issue key across every
 * configured forge — including repositories without webhooks/polling and untracked repositories
 * accessible to the bot account.
 */
export function createIssueChangeDiscovery(
  deps: Pick<ServerDeps, 'config' | 'store' | 'now'>,
  shared: { catalog: ApiCatalog; usages: UsageIndex },
) {
  const memberCache = new Map<
    string,
    { at: number; repos: { path: string; lastActivityAt?: string }[] }
  >()

  const accessibleRepos = async (
    forgeId: string,
    forge: GitForge,
    sinceIso: string,
  ): Promise<{ repos: { path: string; lastActivityAt?: string }[]; loaded: boolean }> => {
    if (!forge.listMemberRepositories) return { repos: [], loaded: false }
    const now = deps.now().getTime()
    const cached = memberCache.get(forgeId)
    if (cached && now - cached.at < MEMBER_CACHE_MS) return { repos: cached.repos, loaded: true }
    try {
      const listed = await forge.listMemberRepositories({
        lastActivityAfter: sinceIso,
        limit: 100,
      })
      const repos = listed.map((item) => ({
        path: item.path,
        ...(item.lastActivityAt ? { lastActivityAt: item.lastActivityAt } : {}),
      }))
      memberCache.set(forgeId, { at: now, repos })
      return { repos, loaded: true }
    } catch {
      return { repos: cached?.repos ?? [], loaded: Boolean(cached) }
    }
  }

  const branchesOf = async (
    repo: RepoRef,
    settings: QaSettings,
    defaultBranch: string,
    releaseEntries: Awaited<ReturnType<typeof deps.store.settings.list>>,
  ): Promise<string[]> => {
    if (settings.branches?.length) return settings.branches
    const release = releaseSettings(resolveSetting(releaseEntries, releaseSettingsKey, repo)?.value)
    if (!release.enabled || release.flow.mode === 'external') return [defaultBranch]
    const target = release.flow.target ?? defaultBranch
    return release.flow.mode === 'merge-request' ? [release.flow.source, target] : [target]
  }

  return async function discoverIssueChanges(
    issueKey: string,
    options: { repoScope: JiraRepoScope; issueCreatedAt?: string; fast?: boolean },
  ): Promise<DiscoveredIssueChanges> {
    const now = deps.now()
    const maxSince = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS)
    const createdMs = options.issueCreatedAt ? Date.parse(options.issueCreatedAt) : Number.NaN
    const windowDate = Number.isFinite(createdMs)
      ? new Date(Math.max(maxSince.getTime(), createdMs - 14 * DAY_MS))
      : maxSince
    const windowSince = windowDate.toISOString()

    const trackedFleet = await listedRepos(deps.store.kv, deps.config)
    const trackedKeys = new Set(trackedFleet.map(repoKey))
    const [qaEntries, releaseEntries] = await Promise.all([
      deps.store.settings.list(qaSettingKey),
      deps.store.settings.list(releaseSettingsKey),
    ])

    const candidateMap = new Map<
      string,
      { repo: RepoRef; directHit: boolean; lastActivityAt?: string }
    >()
    const addCandidate = (
      repo: RepoRef,
      info: { directHit?: boolean; lastActivityAt?: string } = {},
    ) => {
      const id = repoKey(repo)
      const existing = candidateMap.get(id)
      candidateMap.set(id, {
        repo,
        directHit: Boolean(existing?.directHit || info.directHit),
        ...((info.lastActivityAt ?? existing?.lastActivityAt)
          ? { lastActivityAt: info.lastActivityAt ?? existing?.lastActivityAt }
          : {}),
      })
    }

    for (const repo of trackedFleet) addCandidate(repo)

    const fallbackMrs: QaChange[] = []
    const fallbackCommits: QaChange[] = []
    const activeMemberKeys = new Set<string>()
    let completeActiveWindow = options.repoScope === 'all-accessible'

    await Promise.all(
      Object.entries(deps.config.forges).map(async ([forgeId, definition]) => {
        const forge = definition.create()
        const [foundMrs, foundCommits, memberResult] = await Promise.all([
          forge.searchMergeRequests
            ? forge.searchMergeRequests({ search: issueKey, limit: 50 }).catch(() => [])
            : Promise.resolve([]),
          forge.searchCommits
            ? forge.searchCommits({ search: issueKey, limit: 50 }).catch(() => [])
            : Promise.resolve([]),
          options.repoScope === 'all-accessible'
            ? accessibleRepos(forgeId, forge, windowSince)
            : Promise.resolve({ repos: [], loaded: false }),
        ])

        if (
          options.repoScope === 'all-accessible' &&
          (!forge.listMemberRepositories ||
            !memberResult.loaded ||
            memberResult.repos.length >= 100)
        ) {
          completeActiveWindow = false
        }

        for (const member of memberResult.repos) {
          const memberRepo = { forge: forgeId, path: member.path }
          activeMemberKeys.add(repoKey(memberRepo))
          addCandidate(
            memberRepo,
            member.lastActivityAt ? { lastActivityAt: member.lastActivityAt } : {},
          )
        }

        for (const mr of foundMrs) {
          const candidateRepo = { forge: forgeId, path: mr.repo }
          if (options.repoScope === 'fleet' && !trackedKeys.has(repoKey(candidateRepo))) continue
          addCandidate(candidateRepo, { directHit: true, lastActivityAt: mr.updatedAt })
          const fallback = fallbackChangeFromMr(forgeId, mr)
          if (fallback && fallback.keys.includes(issueKey)) fallbackMrs.push(fallback)
        }

        for (const commit of foundCommits) {
          const candidateRepo = { forge: forgeId, path: commit.repo }
          if (options.repoScope === 'fleet' && !trackedKeys.has(repoKey(candidateRepo))) continue
          addCandidate(candidateRepo, { directHit: true, lastActivityAt: commit.authoredAt })
          const fallback = fallbackChangeFromCommit(forgeId, commit)
          if (fallback && fallback.keys.includes(issueKey)) fallbackCommits.push(fallback)
        }
      }),
    )

    const kv = deps.store.kv
    const allChanges = new Map<string, QaChange>()
    const branchCandidates: RepoRef[] = []
    const matchedHistoryKeys = new Set<string>()
    let directRefreshes = 0

    await mapLimited([...candidateMap.values()], READ_CONCURRENCY, async (entry) => {
      const { repo, directHit, lastActivityAt } = entry
      const id = repoKey(repo)
      const definition = deps.config.forges[repo.forge]
      if (!definition) return
      const forge = definition.create()
      const settings = qaSettings(resolveSetting(qaEntries, qaSettingKey, repo)?.value)
      const isCatchAll = catchAllMatcher(settings.catchAllKeys)

      let history: QaRepoHistory | undefined = kv
        ? readStored(qaRepoHistorySchema, await kv.get(historyKey(repo)))
        : undefined

      let needsRefresh = false
      if (options.fast) {
        if (directHit && directRefreshes < FAST_DIRECT_REFRESH_CAP) {
          needsRefresh =
            !history ||
            (lastActivityAt !== undefined
              ? Date.parse(lastActivityAt) > Date.parse(history.readAt)
              : true)
          if (needsRefresh) directRefreshes += 1
        }
      } else if (
        history &&
        !directHit &&
        lastActivityAt === undefined &&
        completeActiveWindow &&
        !activeMemberKeys.has(id)
      ) {
        needsRefresh = false
      } else {
        needsRefresh =
          !history ||
          directHit ||
          (lastActivityAt !== undefined
            ? Date.parse(lastActivityAt) > Date.parse(history.readAt)
            : now.getTime() - Date.parse(history.readAt) >= HISTORY_FRESH_MS)
      }

      if (needsRefresh && forge.listCommits) {
        try {
          const defaultBranch =
            history?.defaultBranch || (await forge.getRepository(repo.path)).defaultBranch
          if (defaultBranch) {
            history = await readRepoHistory({
              forge,
              repo,
              defaultBranch,
              branches: await branchesOf(repo, settings, defaultBranch, releaseEntries),
              since: maxSince.toISOString(),
              now,
              ...(history ? { previous: history } : {}),
            })
            if (kv) await kv.set(historyKey(repo), history, HISTORY_TTL_SECONDS)
          }
        } catch {
          // Keep stored history if a transient forge read fails.
        }
      }

      if (history) {
        for (const change of changesOf(history)) {
          const realKeys = change.keys.filter((k) => !isCatchAll(k))
          if (realKeys.includes(issueKey)) {
            allChanges.set(changeIdentity(change), change)
            matchedHistoryKeys.add(id)
          }
        }
      }

      if (!options.fast) {
        const recentEnough =
          directHit ||
          (lastActivityAt !== undefined &&
            now.getTime() - Date.parse(lastActivityAt) <= 14 * DAY_MS)
        if (recentEnough && forge.listBranches) {
          branchCandidates.push(repo)
        }
      }
    })

    if (options.fast) {
      const seenBranchKeys = new Set<string>()
      const addBranchRepo = (repo: RepoRef) => {
        const key = repoKey(repo)
        if (seenBranchKeys.has(key) || branchCandidates.length >= FAST_BRANCH_CANDIDATE_CAP) return
        if (!deps.config.forges[repo.forge]?.create().listBranches) return
        seenBranchKeys.add(key)
        branchCandidates.push(repo)
      }
      for (const entry of candidateMap.values()) {
        if (entry.directHit || matchedHistoryKeys.has(repoKey(entry.repo))) {
          addBranchRepo(entry.repo)
        }
      }
      const recentActive = [...candidateMap.values()]
        .filter(
          (entry) =>
            !entry.directHit &&
            !matchedHistoryKeys.has(repoKey(entry.repo)) &&
            entry.lastActivityAt !== undefined &&
            now.getTime() - Date.parse(entry.lastActivityAt) <= 7 * DAY_MS,
        )
        .toSorted((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''))
        .slice(0, FAST_ACTIVE_BRANCH_CAP)
      for (const entry of recentActive) addBranchRepo(entry.repo)
    }

    for (const fallback of fallbackMrs) {
      const id = changeIdentity(fallback)
      if (!allChanges.has(id)) allChanges.set(id, fallback)
    }
    const coveredShas = new Set<string>()
    for (const existing of allChanges.values()) {
      for (const sha of existing.commits) coveredShas.add(sha)
    }
    for (const fallback of fallbackCommits) {
      if (coveredShas.has(fallback.head)) continue
      const id = changeIdentity(fallback)
      if (!allChanges.has(id)) {
        allChanges.set(id, fallback)
        coveredShas.add(fallback.head)
      }
    }

    const changes = [...allChanges.values()].toSorted((a, b) => b.at.localeCompare(a.at))

    const mrBranchesByRepo = new Map<string, Set<string>>()
    for (const change of changes) {
      if (change.mergeRequest?.sourceBranch) {
        const key = repoKey(change.repo)
        const set = mrBranchesByRepo.get(key) ?? new Set<string>()
        set.add(change.mergeRequest.sourceBranch)
        mrBranchesByRepo.set(key, set)
      }
    }

    const unmergedBranches: QaUnmergedBranch[] = []
    await mapLimited(branchCandidates.slice(0, 30), READ_CONCURRENCY, async (repo) => {
      const forge = deps.config.forges[repo.forge]?.create()
      if (!forge?.listBranches) return
      try {
        const branches = await forge.listBranches(repo.path, { search: issueKey, limit: 20 })
        const covered = mrBranchesByRepo.get(repoKey(repo))
        for (const b of branches) {
          if (b.default || b.merged) continue
          if (covered?.has(b.name)) continue
          if (!ticketKeys(b.name).includes(issueKey)) continue
          unmergedBranches.push({
            repo,
            branch: b.name,
            sha: b.sha,
            ...(b.authorName ? { author: b.authorName } : {}),
            ...(b.committedAt ? { committedAt: b.committedAt } : {}),
            ...(b.webUrl ? { url: b.webUrl } : {}),
          })
        }
      } catch {
        // Ignore repositories where branch listing is denied.
      }
    })

    const changedRepoKeys = new Set(changes.map((c) => repoKey(c.repo)))
    const downstreamConsumers: QaDownstreamImpact[] = []
    if (changedRepoKeys.size > 0) {
      try {
        const usageRecords = await shared.usages.records(() => true)
        const allSummaries = await shared.catalog.packages(() => true)
        for (const pkg of allSummaries) {
          const pkgRepo = pkg.repo
          if (!pkgRepo || !changedRepoKeys.has(repoKey(pkgRepo))) continue
          const consumers = usageRecords
            .filter(
              (rec) =>
                repoKey(rec.repo) !== repoKey(pkgRepo) &&
                rec.data.packages.some((u) => u.name === pkg.name),
            )
            .map((rec) => rec.repo.path)
          if (consumers.length > 0) {
            downstreamConsumers.push({
              package: pkg.name,
              repo: pkgRepo.path,
              consumers,
            })
          }
        }
      } catch {
        // Downstream lookup is best-effort enrichment.
      }
    }

    const repoCounts = new Map<string, { repo: RepoRef; count: number }>()
    for (const change of changes) {
      const id = repoKey(change.repo)
      const current = repoCounts.get(id) ?? { repo: change.repo, count: 0 }
      current.count += 1
      repoCounts.set(id, current)
    }
    for (const branch of unmergedBranches) {
      const id = repoKey(branch.repo)
      if (!repoCounts.has(id)) repoCounts.set(id, { repo: branch.repo, count: 0 })
    }

    return {
      changes,
      repos: [...repoCounts.values()].map(({ repo, count }) => ({
        repo,
        tracked: trackedKeys.has(repoKey(repo)),
        changes: count,
      })),
      unmergedBranches,
      downstreamConsumers,
    }
  }
}
