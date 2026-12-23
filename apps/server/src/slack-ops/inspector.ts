import { type Scope, scopeCoversRepo } from '@holtkeeper/access'
import { globMatches, hasWildcard, splitPattern } from '@holtkeeper/access/paths'
import type { RepoRef } from '@holtkeeper/forge'
import {
  type VersionTag,
  buildEntries,
  collectFacts,
  detectRepositoryFlow,
  latestVersion as pickLatestVersion,
  nextVersion,
  releaseSettings,
  suggestBump,
  trimDivergedOriginCommits,
  versionTags,
} from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'
import type { SlackOpsMemoryRecord } from '@holtkeeper/store'
import { z } from 'zod'

import { type ServerDeps, repoKey } from '../context.ts'
import { knownRepos } from '../new-repos.ts'
import { bumpVersionBy } from './proposals.ts'

export const DEFAULT_NOTABLE_PATTERNS = ['*cloudflare*', '*cache*', '*purge*', '*migrat*']

export interface InspectedRepo {
  repo: string
  forge: string
  path: string
  shortName: string
  packages: string[]
  aliases: string[]
  conventions: string[]
  sourceBranch: string
  targetBranch: string
  tagFormat: string
  latestVersion?: string
  environments: { name: string; job: string }[]
  detectedJobs: string[]
  notableJobs: string[]
  aheadCount?: number
  unreleasedCount?: number
}

const depgraphPackagesSchema = z.object({
  packages: z.array(z.object({ name: z.string().optional() })).optional(),
})

export const matchesAnyGlob = (name: string, patterns: readonly string[]): boolean => {
  const lower = name.toLowerCase()
  return patterns.some((raw) => {
    const pattern = raw.trim().toLowerCase()
    if (!pattern) return false
    if (!pattern.includes('*') && !pattern.includes('?')) return lower.includes(pattern)
    return globMatches(pattern, lower)
  })
}

const KNOWN_REPOS_TTL_MS = 10 * 60_000
const knownReposCache = new WeakMap<object, { at: number; repos: Promise<RepoRef[]> }>()

const cachedKnownRepos = (deps: ServerDeps): Promise<RepoRef[]> => {
  const now = Date.now()
  const hit = knownReposCache.get(deps.config)
  if (hit && now - hit.at < KNOWN_REPOS_TTL_MS) return hit.repos
  const repos = (async (): Promise<RepoRef[]> => {
    const found = new Map<string, RepoRef>()
    const listed = await knownRepos(deps.config).catch(() => ({ repos: [] as RepoRef[] }))
    for (const ref of listed.repos) found.set(repoKey(ref), ref)
    await Promise.all(
      Object.entries(deps.config.forges).map(async ([forgeId, def]) => {
        const forge = def.create()
        const members = await forge.listMemberRepositories?.().catch(() => [])
        for (const repo of members ?? []) {
          if (repo.archived) continue
          const ref = { forge: forgeId, path: repo.path }
          found.set(repoKey(ref), ref)
        }
      }),
    )
    return [...found.values()]
  })().catch(() => {
    knownReposCache.delete(deps.config)
    return []
  })
  knownReposCache.set(deps.config, { at: now, repos })
  return repos
}

const exactScopeRepos = (deps: ServerDeps, scope: Scope): RepoRef[] | undefined => {
  if (scope.all || !scope.repos?.length) return undefined
  const forgeIds = Object.keys(deps.config.forges)
  const refs = new Map<string, RepoRef>()
  for (const pattern of scope.repos) {
    const split = splitPattern(pattern)
    if (hasWildcard(split.glob)) return undefined
    const forge = split.forge ?? (forgeIds.length === 1 ? forgeIds[0] : undefined)
    if (!forge || !(forge in deps.config.forges)) return undefined
    const ref = { forge, path: split.glob }
    refs.set(repoKey(ref), ref)
  }
  return [...refs.values()].toSorted((a, b) => repoKey(a).localeCompare(repoKey(b)))
}

async function listScopedRepos(deps: ServerDeps, scope: Scope): Promise<RepoRef[]> {
  if (!scope.all && (!scope.repos || scope.repos.length === 0)) return []
  const exact = exactScopeRepos(deps, scope)
  if (exact) return exact
  const candidates = new Map<string, RepoRef>()
  for (const ref of await cachedKnownRepos(deps)) candidates.set(repoKey(ref), ref)
  const heads = await deps.store.analyses.latestHeads().catch(() => [])
  for (const head of heads) {
    candidates.set(repoKey(head.repo), head.repo)
  }
  if (scope.repos?.length) {
    const listedNamespaces = new Set<string>()
    for (const pattern of scope.repos) {
      const split = splitPattern(pattern)
      const forgeIds = split.forge
        ? split.forge in deps.config.forges
          ? [split.forge]
          : []
        : Object.keys(deps.config.forges)
      for (const forgeId of forgeIds) {
        const forge = deps.config.forges[forgeId]?.create()
        if (!forge) continue
        if (!hasWildcard(split.glob)) {
          const key = `${forgeId}:${split.glob}`
          if (candidates.has(key)) continue
          try {
            // oxlint-disable-next-line no-await-in-loop
            const repo = await forge.getRepository(split.glob)
            if (!repo.archived)
              candidates.set(repoKey({ forge: forgeId, path: repo.path }), {
                forge: forgeId,
                path: repo.path,
              })
          } catch {
            // Ignore unreachable or unknown repositories.
          }
          continue
        }
        const segs = split.glob.split('/')
        const idx = segs.findIndex((seg) => hasWildcard(seg))
        const namespace = (idx === -1 ? segs : segs.slice(0, idx)).join('/')
        const nsKey = `${forgeId}\u0000${namespace}`
        if (listedNamespaces.has(nsKey)) continue
        listedNamespaces.add(nsKey)
        try {
          // oxlint-disable-next-line no-await-in-loop
          for await (const repo of forge.listRepositories(namespace)) {
            if (!repo.archived) {
              const ref = { forge: forgeId, path: repo.path }
              candidates.set(repoKey(ref), ref)
            }
          }
        } catch {
          // Ignore forge listing errors.
        }
      }
    }
  }
  return [...candidates.values()]
    .filter((ref) => scopeCoversRepo(scope, ref))
    .toSorted((a, b) => repoKey(a).localeCompare(repoKey(b)))
}

export async function inspectScopedRepos(
  deps: ServerDeps,
  options: {
    scope: Scope
    channelId?: string
    notablePatterns?: readonly string[]
    includeLiveForge?: boolean
    limit?: number
  },
): Promise<InspectedRepo[]> {
  const patterns = options.notablePatterns?.length
    ? options.notablePatterns
    : DEFAULT_NOTABLE_PATTERNS
  const repos = (await listScopedRepos(deps, options.scope)).slice(0, options.limit ?? 40)
  const [memories, depgraphs, releaseEntries] = await Promise.all([
    deps.store.slackOps?.listMemories({ channelId: options.channelId }) ?? Promise.resolve([]),
    deps.store.analyses.latest({ kind: 'depgraph' }).catch(() => []),
    deps.store.settings.list('releases').catch(() => []),
  ])

  const packagesByRepo = new Map<string, string[]>()
  for (const rec of depgraphs) {
    const parsed = depgraphPackagesSchema.safeParse(rec.data)
    if (!parsed.success) continue
    const names = (parsed.data.packages ?? []).flatMap((p) => (p.name ? [p.name] : []))
    if (names.length) packagesByRepo.set(repoKey(rec.repo), [...new Set(names)].slice(0, 12))
  }

  return Promise.all(
    repos.map(async (ref): Promise<InspectedRepo> => {
      const key = repoKey(ref)
      const shortName = ref.path.split('/').at(-1) ?? ref.path
      const repoMemories: SlackOpsMemoryRecord[] = memories.filter(
        (m) => !m.repo || m.repo === key || m.repo === ref.path,
      )
      const aliases = repoMemories
        .filter((m) => m.kind === 'alias' && m.value.includes(ref.path))
        .map((m) => m.key)
      const conventions = repoMemories
        .filter((m) => m.kind === 'convention' || m.kind === 'note')
        .map((m) => `${m.key}: ${m.value}`)

      const rawSettings = resolveSetting(releaseEntries, 'releases', ref)?.value
      const settings = releaseSettings(rawSettings)
      let sourceBranch = settings.flow.source
      let targetBranch = settings.flow.target ?? 'main'
      const tagFormat = settings.version.tagFormat
      let environments = settings.deploy.environments.map((e) => ({
        name: e.name,
        job: e.job ?? e.name,
      }))
      let latestVersion: string | undefined
      let detectedJobs: string[] = []
      let aheadCount: number | undefined
      let unreleasedCount: number | undefined

      if (options.includeLiveForge) {
        const forge = deps.config.forges[ref.forge]?.create()
        if (forge) {
          try {
            const [facts, detected] = await Promise.all([
              collectFacts({ forge, repo: ref, settings }).catch(() => undefined),
              detectRepositoryFlow(forge, ref).catch(() => undefined),
            ])
            if (facts) {
              targetBranch = facts.target.name
              latestVersion = facts.versions[0]?.version
              aheadCount = facts.ahead.length
              unreleasedCount = facts.unreleased.length
              const latestPipe = facts.pipelines.target ?? facts.pipelines.source
              if (latestPipe) {
                const jobs = await forge.listJobs(ref.path, latestPipe.id).catch(() => [])
                detectedJobs = [...new Set(jobs.map((j) => j.name))]
              }
            }
            if (detected) {
              const detectedSettings = releaseSettings(detected.settings)
              if (!settings.flow.target && detected.signals.targetBranch?.name) {
                targetBranch = detected.signals.targetBranch.name
              }
              if (detected.provenance['flow.source']) {
                sourceBranch = detectedSettings.flow.source
              }
              if (!environments.length && detectedSettings.deploy.environments.length) {
                environments = detectedSettings.deploy.environments.map((e) => ({
                  name: e.name,
                  job: e.job ?? e.name,
                }))
              }
            }
          } catch {
            // Keep static defaults when forge inspection fails.
          }
        }
      }

      const notableJobs = detectedJobs.filter((name) => matchesAnyGlob(name, patterns))
      return {
        repo: key,
        forge: ref.forge,
        path: ref.path,
        shortName,
        packages: packagesByRepo.get(key) ?? [],
        aliases,
        conventions,
        sourceBranch,
        targetBranch,
        tagFormat,
        ...(latestVersion ? { latestVersion } : {}),
        environments,
        detectedJobs,
        notableJobs,
        ...(aheadCount !== undefined ? { aheadCount } : {}),
        ...(unreleasedCount !== undefined ? { unreleasedCount } : {}),
      }
    }),
  )
}

export async function inspectReleaseCandidate(
  deps: ServerDeps,
  repo: RepoRef,
  overrides: {
    sourceBranch?: string
    targetBranch?: string
    bump?: 'major' | 'minor' | 'patch'
    tag?: string
  } = {},
) {
  const forge = deps.config.forges[repo.forge]?.create()
  if (!forge) return undefined
  const releaseEntries = await deps.store.settings.list('releases').catch(() => [])
  const rawSettings = resolveSetting(releaseEntries, 'releases', repo)?.value
  const baseSettings = releaseSettings(rawSettings)
  const settings = {
    ...baseSettings,
    flow: {
      ...baseSettings.flow,
      ...(overrides.sourceBranch ? { source: overrides.sourceBranch } : {}),
      ...(overrides.targetBranch ? { target: overrides.targetBranch } : {}),
    },
  }
  const [facts, deployments] = await Promise.all([
    collectFacts({ forge, repo, settings }),
    forge.listDeployments?.(repo.path, { status: 'success', limit: 30 }).catch(() => []) ??
      Promise.resolve([]),
  ])
  const commits = facts.ahead.length > 0 ? facts.ahead : facts.unreleased
  const entries = buildEntries(commits, settings.changelog)
  const latestVersion = facts.versions[0]
  const current = latestVersion?.version
  const suggested = suggestBump(entries, { current })
  const chosenBump: 'major' | 'minor' | 'patch' =
    overrides.bump ?? (suggested.bump === 'none' ? 'patch' : suggested.bump)
  const computedVersion =
    nextVersion(settings, current, chosenBump, facts.versions, deps.now()) ??
    bumpVersionBy(current, chosenBump)
  const tag = settings.version.tagFormat.replace('{version}', computedVersion)

  const targetVerIndex = overrides.tag
    ? facts.versions.findIndex((v) => v.tag === overrides.tag || v.version === overrides.tag)
    : commits.length === 0 && facts.versions.length > 0
      ? 0
      : -1
  const targetVer = targetVerIndex >= 0 ? facts.versions[targetVerIndex] : undefined
  const prevVer = targetVerIndex >= 0 ? facts.versions[targetVerIndex + 1] : undefined
  const rawTagCommits =
    targetVer && forge.listCommits
      ? await forge
          .listCommits(repo.path, {
            ref: targetVer.sha,
            ...(prevVer ? { since: prevVer.sha } : {}),
            limit: 80,
          })
          .catch(() => [])
      : []
  const mappedTagCommits = rawTagCommits.map((c) => {
    const nl = c.message.indexOf('\n')
    return {
      sha: c.sha,
      parents: c.parents,
      author: { name: c.authorName, email: c.authorEmail },
      date: c.authoredAt,
      subject: c.title,
      body: nl === -1 ? '' : c.message.slice(nl + 1).trim(),
    }
  })
  const tagCommits =
    prevVer && mappedTagCommits.length > 0 && rawTagCommits.length < 80
      ? await trimDivergedOriginCommits({
          forge,
          repo,
          from: prevVer.sha,
          commits: mappedTagCommits,
          capped: false,
        })
      : mappedTagCommits
  const tagEntries = tagCommits.length ? buildEntries(tagCommits, settings.changelog) : []

  const unreleasedKeys = [...new Set(entries.flatMap((entry) => entry.tickets))]
  const tagKeys = [...new Set(tagEntries.flatMap((entry) => entry.tickets))]
  const allKeys = [...new Set([...unreleasedKeys, ...tagKeys])]
  const tracker = await deps.issueTracker?.(repo).catch(() => undefined)
  const issues = tracker && allKeys.length ? await tracker.issues(allKeys).catch(() => []) : []
  const issueMap = new Map(issues.map((item) => [item.key, item]))
  const resolveTasks = (keys: readonly string[]) =>
    keys.slice(0, 20).map((key) => {
      const info = issueMap.get(key)
      return {
        key,
        ...(info?.title ? { title: info.title } : {}),
        ...(info?.status ? { status: info.status } : {}),
        ...(info?.url ? { url: info.url } : {}),
      }
    })

  const tasks = overrides.tag ? resolveTasks(tagKeys) : resolveTasks(unreleasedKeys)
  const commitCount = overrides.tag ? tagCommits.length : commits.length
  const changes = (overrides.tag ? tagCommits.map((c) => c.subject) : commits.map((c) => c.subject))
    .filter(Boolean)
    .slice(0, 15)
  const latestTagChanges =
    !overrides.tag && commits.length === 0 && targetVer
      ? {
          tag: targetVer.tag,
          ...(prevVer ? { previousTag: prevVer.tag } : {}),
          ...(targetVer.date ? { createdAt: targetVer.date } : {}),
          commitCount: tagCommits.length,
          tasks: resolveTasks(tagKeys),
          highlights: tagCommits
            .map((c) => c.subject)
            .filter(Boolean)
            .slice(0, 12),
        }
      : undefined

  const recentVersions = facts.versions.slice(0, 5).map((v) => ({
    tag: v.tag,
    version: v.version,
    ...(v.date ? { createdAt: v.date } : {}),
  }))
  const latestByEnv = matchDeployedEnvironments(facts.versions, deployments)

  return {
    repo: repoKey(repo),
    sourceBranch: settings.flow.source,
    targetBranch: facts.target.name,
    commitCount,
    ...(changes.length ? { changes } : {}),
    ...(current ? { currentVersion: current } : {}),
    ...(latestVersion?.date ? { currentVersionCreatedAt: latestVersion.date } : {}),
    ...(recentVersions.length ? { recentVersions } : {}),
    ...(latestByEnv.length ? { deployedEnvironments: latestByEnv } : {}),
    ...(latestTagChanges ? { latestTagChanges } : {}),
    bump: chosenBump,
    suggestedBump: suggested.bump,
    reasons: suggested.reasons,
    nextVersion: computedVersion,
    tag,
    tagFormat: settings.version.tagFormat,
    tasks,
    environments: settings.deploy.environments.map((e) => ({ name: e.name, job: e.job ?? e.name })),
  }
}

function matchDeployedEnvironments(
  versions: readonly VersionTag[],
  deployments: readonly {
    environment: string
    ref: string
    sha: string
    createdAt: string
    finishedAt?: string
  }[],
) {
  const versionByTag = new Map<string, VersionTag>()
  const versionBySha = new Map<string, VersionTag>()
  for (const v of versions) {
    if (!versionByTag.has(v.tag)) versionByTag.set(v.tag, v)
    if (!versionBySha.has(v.sha)) versionBySha.set(v.sha, v)
  }
  const latestByEnv = new Map<
    string,
    { environment: string; ref: string; version?: string; tag?: string; deployedAt: string }
  >()
  for (const dep of deployments) {
    if (latestByEnv.has(dep.environment)) continue
    const matched = versionByTag.get(dep.ref) ?? versionBySha.get(dep.sha)
    latestByEnv.set(dep.environment, {
      environment: dep.environment,
      ref: dep.ref,
      ...(matched ? { version: matched.version, tag: matched.tag } : {}),
      deployedAt: dep.finishedAt ?? dep.createdAt,
    })
  }
  return [...latestByEnv.values()]
}

export async function inspectDeployedVersions(deps: ServerDeps, repo: RepoRef) {
  const forge = deps.config.forges[repo.forge]?.create()
  if (!forge) return undefined
  const releaseEntries = await deps.store.settings.list('releases').catch(() => [])
  const settings = releaseSettings(resolveSetting(releaseEntries, 'releases', repo)?.value)
  const [tags, deployments] = await Promise.all([
    forge.listTags?.(repo.path, { limit: 100 }).catch(() => []) ?? Promise.resolve([]),
    forge.listDeployments?.(repo.path, { status: 'success', limit: 40 }).catch(() => []) ??
      Promise.resolve([]),
  ])
  const versions = versionTags(settings, tags)
  const latest = pickLatestVersion(settings, versions) ?? versions[0]
  const deployedEnvironments = matchDeployedEnvironments(versions, deployments)
  return {
    repo: repoKey(repo),
    ...(latest ? { currentVersion: latest.version } : {}),
    ...(latest?.date ? { currentVersionCreatedAt: latest.date } : {}),
    deployedEnvironments,
    environments: settings.deploy.environments.map((e) => ({ name: e.name, job: e.job ?? e.name })),
  }
}
