import { redactText } from '@holtkeeper/agent'
import type { GitForge, RepoRef, TreeEntry } from '@holtkeeper/forge'
import {
  type VersionTag,
  latestVersion as pickLatestVersion,
  releaseSettings,
  versionTags,
} from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'
import type {
  RepoCodeBlobInput,
  RepoRefPointerRecord,
  RepoSnapshotFileInput,
  SettingEntry,
} from '@holtkeeper/store'
import { z } from 'zod'

import { type ServerDeps, repoKey } from '../context.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { knownRepos } from '../new-repos.ts'
import { listedRepos } from '../updates.ts'
import { candidateDependencyTreePaths, extractSnapshotPackagesFromFiles } from './packages.ts'

const SWEEP_INTERVAL_MS = 3 * 60_000
const FAST_SWEEP_INTERVAL_MS = 20_000
const POINTER_REFRESH_MS = 15 * 60_000
const GC_INTERVAL_MS = 6 * 3_600_000
const CURSOR_KEY = 'repo-snapshots:cursor'
const LAST_GC_KEY = 'repo-snapshots:last-gc'
const REPOS_PER_SWEEP = 20
const REPO_CONCURRENCY = 3
const FILE_READ_CONCURRENCY = 6
const MAX_TREE_ENTRIES = 10_000
const MAX_CODE_FILES_PER_SNAPSHOT = 1_200
const MAX_CODE_BLOB_CHARS = 128_000
const BLOB_BATCH_SIZE = 80

const DEV_BRANCH_CANDIDATES = ['dev', 'development', 'develop'] as const

const SKIPPED_PATH_SEGMENTS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.output',
  '__snapshots__',
  'storybook-static',
  'target',
])

const SKIPPED_EXACT_FILENAMES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
])

const ALLOWED_EXACT_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'caddyfile',
  'procfile',
  'justfile',
  'jenkinsfile',
  '.gitlab-ci.yml',
  '.gitlab-ci.yaml',
  '.npmrc',
  '.nvmrc',
  'go.mod',
  'go.work',
])

const ALLOWED_CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'vue',
  'svelte',
  'astro',
  'go',
  'py',
  'rs',
  'java',
  'kt',
  'kts',
  'cs',
  'rb',
  'php',
  'swift',
  'scala',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'proto',
  'graphql',
  'gql',
  'sql',
  'prisma',
  'sh',
  'bash',
  'zsh',
  'yaml',
  'yml',
  'toml',
  'json',
  'jsonc',
  'html',
  'css',
  'scss',
  'less',
  'md',
  'mdx',
  'tf',
  'hcl',
  'lua',
  'zig',
])

const cursorSchema = z.object({
  offset: z.number().int().nonnegative().default(0),
  backfillDone: z.boolean().default(false),
})

const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  if (items.length === 0) return []
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const idx = next++
      // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
      results[idx] = await fn(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const sanitizeBlobText = (raw: string): string =>
  redactText(raw.replaceAll('\u0000', '').toWellFormed())

const looksBinary = (text: string): boolean => text.includes('\u0000')

export function isIndexableCodePath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  const segments = lower.split('/')
  if (segments.length === 0) return false
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!
    if (SKIPPED_PATH_SEGMENTS.has(seg)) return false
    if (seg.startsWith('.') && seg !== '.github' && seg !== '.gitlab') return false
  }
  const fileName = segments.at(-1)!
  if (SKIPPED_EXACT_FILENAMES.has(fileName)) return false
  if (
    fileName.endsWith('.min.js') ||
    fileName.endsWith('.min.mjs') ||
    fileName.endsWith('.min.css') ||
    fileName.endsWith('.bundle.js') ||
    fileName.endsWith('.map') ||
    fileName.endsWith('.snap') ||
    fileName.endsWith('.lock') ||
    fileName.endsWith('.pb.go') ||
    fileName.endsWith('.gen.ts') ||
    fileName.endsWith('.generated.ts')
  ) {
    return false
  }
  if (ALLOWED_EXACT_FILENAMES.has(fileName) || fileName.startsWith('dockerfile.')) return true
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return false
  const ext = fileName.slice(dot + 1)
  return ALLOWED_CODE_EXTENSIONS.has(ext)
}

function rankCodePath(filePath: string): number {
  const lower = filePath.toLowerCase()
  if (
    lower.startsWith('src/') ||
    lower.includes('/src/') ||
    lower.startsWith('internal/') ||
    lower.startsWith('pkg/') ||
    lower.startsWith('cmd/') ||
    lower.startsWith('apps/') ||
    lower.startsWith('packages/')
  ) {
    return 0
  }
  if (
    lower.endsWith('.md') ||
    lower.endsWith('.mdx') ||
    lower.includes('/test/') ||
    lower.includes('/tests/') ||
    lower.includes('__tests__') ||
    lower.endsWith('.test.ts') ||
    lower.endsWith('.spec.ts') ||
    lower.endsWith('_test.go')
  ) {
    return 2
  }
  return 1
}

function resolvePointersFromForgeData(input: {
  defaultBranch?: string
  sourceBranch?: string
  branches: readonly { name: string; sha: string; default?: boolean }[]
  versions: readonly VersionTag[]
  latestVersion?: VersionTag
  deployments: readonly {
    environment: string
    ref: string
    sha: string
    createdAt: string
    finishedAt?: string
  }[]
  nowIso: string
}): Omit<RepoRefPointerRecord, 'repo'>[] {
  const pointers = new Map<string, Omit<RepoRefPointerRecord, 'repo'>>()
  const branchByName = new Map(input.branches.map((b) => [b.name, b]))
  const defaultBranchRecord =
    (input.defaultBranch ? branchByName.get(input.defaultBranch) : undefined) ??
    input.branches.find((b) => b.default)
  if (defaultBranchRecord?.sha) {
    pointers.set('branch:default', {
      refKey: 'branch:default',
      refKind: 'branch',
      refName: defaultBranchRecord.name,
      sha: defaultBranchRecord.sha,
      updatedAt: input.nowIso,
    })
    pointers.set(`branch:${defaultBranchRecord.name}`, {
      refKey: `branch:${defaultBranchRecord.name}`,
      refKind: 'branch',
      refName: defaultBranchRecord.name,
      sha: defaultBranchRecord.sha,
      updatedAt: input.nowIso,
    })
  }

  const devCandidates = [
    ...(input.sourceBranch ? [input.sourceBranch] : []),
    ...DEV_BRANCH_CANDIDATES,
  ]
  for (const candidate of devCandidates) {
    if (defaultBranchRecord && candidate === defaultBranchRecord.name) continue
    const found = branchByName.get(candidate)
    if (!found?.sha) continue
    if (!pointers.has('branch:dev')) {
      pointers.set('branch:dev', {
        refKey: 'branch:dev',
        refKind: 'branch',
        refName: found.name,
        sha: found.sha,
        updatedAt: input.nowIso,
      })
    }
    pointers.set(`branch:${found.name}`, {
      refKey: `branch:${found.name}`,
      refKind: 'branch',
      refName: found.name,
      sha: found.sha,
      updatedAt: input.nowIso,
    })
    break
  }

  const releaseBranch = branchByName.get('release')
  if (releaseBranch?.sha && releaseBranch.name !== defaultBranchRecord?.name) {
    pointers.set('branch:release', {
      refKey: 'branch:release',
      refKind: 'branch',
      refName: releaseBranch.name,
      sha: releaseBranch.sha,
      updatedAt: input.nowIso,
    })
  }

  if (input.latestVersion?.sha) {
    pointers.set('tag:latest', {
      refKey: 'tag:latest',
      refKind: 'tag',
      refName: input.latestVersion.tag,
      sha: input.latestVersion.sha,
      versionTag: input.latestVersion.version,
      ...(input.latestVersion.date ? { deployedAt: input.latestVersion.date } : {}),
      updatedAt: input.nowIso,
    })
  }

  const versionByTag = new Map<string, VersionTag>()
  const versionBySha = new Map<string, VersionTag>()
  for (const v of input.versions) {
    if (!versionByTag.has(v.tag)) versionByTag.set(v.tag, v)
    if (!versionBySha.has(v.sha)) versionBySha.set(v.sha, v)
  }

  const seenEnvs = new Set<string>()
  for (const dep of input.deployments) {
    const envNorm = dep.environment.trim()
    if (!envNorm || !dep.sha) continue
    const lowerEnv = envNorm.toLowerCase()
    if (seenEnvs.has(lowerEnv)) continue
    seenEnvs.add(lowerEnv)
    const matched = versionByTag.get(dep.ref) ?? versionBySha.get(dep.sha)
    const versionLabel = matched?.version ?? (dep.ref && dep.ref !== dep.sha ? dep.ref : undefined)
    pointers.set(`env:${lowerEnv}`, {
      refKey: `env:${lowerEnv}`,
      refKind: 'env',
      refName: envNorm,
      sha: dep.sha,
      ...(versionLabel ? { versionTag: versionLabel } : {}),
      deployedAt: dep.finishedAt ?? dep.createdAt,
      updatedAt: input.nowIso,
    })
  }

  return [...pointers.values()]
}

interface RepoSnapshotSyncOptions {
  indexFiles?: boolean
  forcePointers?: boolean
  releaseEntries?: readonly SettingEntry[]
}

export interface RepoSnapshotIndexer {
  syncRepo(repo: RepoRef, options?: RepoSnapshotSyncOptions): Promise<boolean>
  syncRepos(repos: readonly RepoRef[], options?: RepoSnapshotSyncOptions): Promise<number>
  sweep(): Promise<{ synced: number; total: number; backfillDone: boolean }>
  triggerRepoBackground(repo: RepoRef, options?: RepoSnapshotSyncOptions): void
}

const indexers = new WeakMap<ServerDeps, RepoSnapshotIndexer>()

export function repoSnapshotIndexerFor(deps: ServerDeps): RepoSnapshotIndexer {
  const existing = indexers.get(deps)
  if (existing) return existing
  const created = createRepoSnapshotIndexer(deps)
  indexers.set(deps, created)
  return created
}

function createRepoSnapshotIndexer(deps: ServerDeps): RepoSnapshotIndexer {
  const repoLocks = new Map<string, Promise<boolean>>()
  const depFileCache = new Map<string, string>()
  let sweepRunning: Promise<{ synced: number; total: number; backfillDone: boolean }> | undefined

  const rememberDepBlob = (blobSha: string | undefined, content: string) => {
    if (!blobSha) return
    if (depFileCache.size >= 512) {
      const oldest = depFileCache.keys().next().value
      if (oldest !== undefined) depFileCache.delete(oldest)
    }
    depFileCache.set(blobSha, content)
  }

  const readDepFiles = async (
    forge: GitForge,
    repoPath: string,
    sha: string,
    treeByPath: ReadonlyMap<string, TreeEntry>,
    wantedPaths: readonly string[],
  ): Promise<Map<string, string>> => {
    const out = new Map<string, string>()
    await mapLimit(wantedPaths, FILE_READ_CONCURRENCY, async (filePath) => {
      const entry = treeByPath.get(filePath)
      if (entry?.sha) {
        const cached = depFileCache.get(entry.sha)
        if (cached !== undefined) {
          out.set(filePath, cached)
          return
        }
      }
      const raw = await forge.readFile(repoPath, filePath, sha).catch(() => undefined)
      if (raw === undefined) return
      rememberDepBlob(entry?.sha, raw)
      out.set(filePath, raw)
    })
    return out
  }

  const indexSnapshotCommit = async (
    forge: GitForge,
    repo: RepoRef,
    sha: string,
    indexFiles: boolean,
  ): Promise<void> => {
    const store = deps.store.repoSnapshots
    if (!store || !forge.listFiles) return

    const fullRepo = repoKey(repo)
    const existing = await store.getSnapshot(fullRepo, sha)
    const needPackages = !existing?.packagesIndexed
    const needFiles = indexFiles && !existing?.filesIndexed
    if (!needPackages && !needFiles) return

    const tree = await forge
      .listFiles(repo.path, { ref: sha, recursive: true, limit: MAX_TREE_ENTRIES })
      .catch(() => undefined)
    if (!tree) return

    const filesOnly = tree.filter((e) => e.type === 'file')
    const treeByPath = new Map(filesOnly.map((e) => [e.path, e]))
    const nowIso = deps.now().toISOString()

    if (needPackages) {
      const depPaths = candidateDependencyTreePaths(filesOnly.map((f) => f.path))
      const depContents = depPaths.length
        ? await readDepFiles(forge, repo.path, sha, treeByPath, depPaths)
        : new Map<string, string>()
      const packages = depContents.size ? extractSnapshotPackagesFromFiles(depContents) : []
      await store.putSnapshotPackages({
        repo: fullRepo,
        sha,
        packages,
        indexedAt: nowIso,
      })
    }

    if (needFiles) {
      const codeEntries = filesOnly
        .filter(
          (entry): entry is TreeEntry & { sha: string } =>
            Boolean(entry.sha) && isIndexableCodePath(entry.path),
        )
        .toSorted(
          (a, b) => rankCodePath(a.path) - rankCodePath(b.path) || a.path.localeCompare(b.path),
        )
        .slice(0, MAX_CODE_FILES_PER_SNAPSHOT)

      const uniqueBlobShas = [...new Set(codeEntries.map((e) => e.sha))]
      const knownBlobs = await store.hasCodeBlobs(uniqueBlobShas)
      const missingRepresentative = new Map<string, string>()
      for (const entry of codeEntries) {
        if (!knownBlobs.has(entry.sha) && !missingRepresentative.has(entry.sha)) {
          missingRepresentative.set(entry.sha, entry.path)
        }
      }

      const missingItems = [...missingRepresentative.entries()]
      const skippedBinaryOrHuge = new Set<string>()
      const fetchedBlobs: RepoCodeBlobInput[] = []

      await mapLimit(missingItems, FILE_READ_CONCURRENCY, async ([blobSha, samplePath]) => {
        const raw = await forge.readFile(repo.path, samplePath, sha).catch(() => undefined)
        if (raw === undefined) {
          skippedBinaryOrHuge.add(blobSha)
          return
        }
        if (raw.length > MAX_CODE_BLOB_CHARS || looksBinary(raw)) {
          skippedBinaryOrHuge.add(blobSha)
          return
        }
        fetchedBlobs.push({
          blobSha,
          content: sanitizeBlobText(raw),
        })
      })

      for (let i = 0; i < fetchedBlobs.length; i += BLOB_BATCH_SIZE) {
        // oxlint-disable-next-line no-await-in-loop -- bounded batch writes
        await store.putCodeBlobs(fetchedBlobs.slice(i, i + BLOB_BATCH_SIZE), nowIso)
      }

      const validBlobShas = new Set<string>(knownBlobs)
      for (const b of fetchedBlobs) validBlobShas.add(b.blobSha)

      const snapshotFiles: RepoSnapshotFileInput[] = codeEntries
        .filter((e) => !skippedBinaryOrHuge.has(e.sha) && validBlobShas.has(e.sha))
        .map((e) => ({ path: e.path, blobSha: e.sha }))

      await store.putSnapshotFiles({
        repo: fullRepo,
        sha,
        files: snapshotFiles,
        indexedAt: nowIso,
      })
    }
  }

  const syncRepoUnlocked = async (
    repo: RepoRef,
    options: RepoSnapshotSyncOptions = {},
  ): Promise<boolean> => {
    const store = deps.store.repoSnapshots
    if (!store) return false
    const forge = deps.config.forges[repo.forge]?.create()
    if (!forge?.listFiles) return false

    const fullRepo = repoKey(repo)
    const indexFiles = options.indexFiles ?? true
    const nowMs = deps.now().getTime()
    const nowIso = new Date(nowMs).toISOString()

    let pointers = await store.listPointers({ repos: [fullRepo] })
    const freshestMs = pointers.reduce((acc, p) => {
      const parsed = Date.parse(p.updatedAt)
      return Number.isFinite(parsed) && parsed > acc ? parsed : acc
    }, 0)

    const shouldRefreshPointers =
      options.forcePointers === true ||
      pointers.length === 0 ||
      nowMs - freshestMs >= POINTER_REFRESH_MS

    if (shouldRefreshPointers) {
      const releaseEntries =
        options.releaseEntries ?? (await deps.store.settings.list('releases').catch(() => []))
      const settings = releaseSettings(resolveSetting(releaseEntries, 'releases', repo)?.value)

      const [repoMeta, branches, tags, deployments] = await Promise.all([
        forge.getRepository(repo.path).catch(() => undefined),
        forge.listBranches?.(repo.path, { limit: 100 }).catch(() => []) ?? Promise.resolve([]),
        forge.listTags?.(repo.path, { limit: 100 }).catch(() => []) ?? Promise.resolve([]),
        forge.listDeployments?.(repo.path, { status: 'success', limit: 40 }).catch(() => []) ??
          Promise.resolve([]),
      ])

      if (!repoMeta && branches.length === 0 && tags.length === 0 && deployments.length === 0) {
        return false
      }
      if (repoMeta?.archived) {
        await store.removeRepo(fullRepo)
        return false
      }

      const defaultBranch = repoMeta?.defaultBranch ?? settings.flow.target
      let effectiveBranches = [...branches]
      if (
        defaultBranch &&
        !effectiveBranches.some((b) => b.name === defaultBranch) &&
        forge.headCommit
      ) {
        const headSha = await forge.headCommit(repo.path).catch(() => undefined)
        if (headSha) {
          effectiveBranches = [
            ...effectiveBranches,
            {
              name: defaultBranch,
              sha: headSha,
              committedAt: nowIso,
              merged: true,
              protected: true,
              default: true,
            },
          ]
        }
      }

      const versions = versionTags(settings, tags)
      const latestVersion = pickLatestVersion(settings, versions) ?? versions[0]
      const nextPointers = resolvePointersFromForgeData({
        ...(defaultBranch ? { defaultBranch } : {}),
        ...(settings.flow.source ? { sourceBranch: settings.flow.source } : {}),
        branches: effectiveBranches,
        versions,
        ...(latestVersion ? { latestVersion } : {}),
        deployments,
        nowIso,
      })

      await store.replaceRepoPointers(fullRepo, nextPointers)
      pointers = nextPointers.map((p) => ({ ...p, repo: fullRepo }))
    }

    const uniqueShas = [...new Set(pointers.map((p) => p.sha).filter(Boolean))]
    for (const sha of uniqueShas) {
      // oxlint-disable-next-line no-await-in-loop -- sequential per commit within one repo reuses blob/dep caches
      await indexSnapshotCommit(forge, repo, sha, indexFiles)
    }
    return uniqueShas.length > 0
  }

  const syncRepo = (repo: RepoRef, options?: RepoSnapshotSyncOptions): Promise<boolean> => {
    const key = `${repoKey(repo)}\u0000${options?.indexFiles === false ? 'pkg' : 'full'}`
    const active = repoLocks.get(key)
    if (active) return active
    const work = syncRepoUnlocked(repo, options)
      .catch(() => false)
      .finally(() => {
        repoLocks.delete(key)
      })
    repoLocks.set(key, work)
    return work
  }

  const discoverFleetRepos = async (): Promise<RepoRef[]> => {
    const found = new Map<string, RepoRef>()
    const add = (ref: RepoRef) => found.set(repoKey(ref), ref)

    const [fromPoller, heads] = await Promise.all([
      listedRepos(deps.store.kv, deps.config).catch(() => []),
      deps.store.analyses.latestHeads().catch(() => []),
    ])
    for (const r of fromPoller) add(r)
    for (const h of heads) {
      if (h.repo.path !== '*') add(h.repo)
    }
    if (found.size === 0) {
      const live = await knownRepos(deps.config).catch(() => ({ repos: [] as RepoRef[] }))
      for (const r of live.repos) add(r)
    }
    await Promise.all(
      Object.entries(deps.config.forges).map(async ([forgeId, def]) => {
        const forge = def.create()
        const members = await forge.listMemberRepositories?.({ limit: 100 }).catch(() => [])
        for (const r of members ?? []) {
          if (!r.archived) add({ forge: forgeId, path: r.path })
        }
      }),
    )
    return [...found.values()].toSorted((a, b) => repoKey(a).localeCompare(repoKey(b)))
  }

  const maybeRunGc = async () => {
    const store = deps.store.repoSnapshots
    const kv = deps.store.kv
    if (!store) return
    const nowMs = deps.now().getTime()
    const rawLast = kv ? await kv.get(LAST_GC_KEY) : undefined
    const lastMs = typeof rawLast === 'string' ? Date.parse(rawLast) : 0
    if (Number.isFinite(lastMs) && lastMs > 0 && nowMs - lastMs < GC_INTERVAL_MS) return
    await store.gcUnreferenced().catch(() => undefined)
    if (kv) await kv.set(LAST_GC_KEY, new Date(nowMs).toISOString())
  }

  const runSweep = async (): Promise<{ synced: number; total: number; backfillDone: boolean }> => {
    const store = deps.store.repoSnapshots
    if (!store) return { synced: 0, total: 0, backfillDone: true }

    const allRepos = await discoverFleetRepos()
    if (allRepos.length === 0) return { synced: 0, total: 0, backfillDone: true }

    const indexedSet = new Set(await store.indexedRepos())
    const unindexed = allRepos.filter((r) => !indexedSet.has(repoKey(r)))
    const releaseEntries = await deps.store.settings.list('releases').catch(() => [])

    const rawCursor = deps.store.kv ? await deps.store.kv.get(CURSOR_KEY) : undefined
    const cursor = cursorSchema.safeParse(rawCursor).data ?? { offset: 0, backfillDone: false }

    let batch: RepoRef[]
    let nextOffset = cursor.offset
    let backfillDone = unindexed.length === 0

    if (unindexed.length > 0) {
      batch = unindexed.slice(0, REPOS_PER_SWEEP)
      backfillDone = unindexed.length <= REPOS_PER_SWEEP
    } else {
      const start = cursor.offset >= allRepos.length ? 0 : cursor.offset
      batch = allRepos.slice(start, start + REPOS_PER_SWEEP)
      nextOffset = start + batch.length >= allRepos.length ? 0 : start + batch.length
      backfillDone = true
    }

    const outcomes = await mapLimit(batch, REPO_CONCURRENCY, (repo) =>
      syncRepo(repo, { indexFiles: true, forcePointers: true, releaseEntries }),
    )
    const synced = outcomes.filter(Boolean).length

    if (deps.store.kv) {
      await deps.store.kv.set(CURSOR_KEY, { offset: nextOffset, backfillDone })
    }
    await maybeRunGc()

    return { synced, total: allRepos.length, backfillDone }
  }

  return {
    syncRepo,
    async syncRepos(repos, options) {
      const releaseEntries =
        options?.releaseEntries ?? (await deps.store.settings.list('releases').catch(() => []))
      const outcomes = await mapLimit(repos, REPO_CONCURRENCY, (repo) =>
        syncRepo(repo, { ...options, releaseEntries }),
      )
      return outcomes.filter(Boolean).length
    },
    sweep() {
      sweepRunning ??= runSweep().finally(() => {
        sweepRunning = undefined
      })
      return sweepRunning
    },
    triggerRepoBackground(repo, options) {
      if (!deps.store.repoSnapshots) return
      const work = syncRepo(repo, { ...options, forcePointers: options?.forcePointers ?? true })
        .then(() => undefined)
        .catch(() => undefined)
      deps.onBackground?.(work)
    },
  }
}

export function repoSnapshotIndexDuty(deps: ServerDeps, log?: (line: string) => void): LeaderDuty {
  let lastRunMs = 0
  let backfillComplete = false
  return periodicDuty(
    'repo snapshots',
    async () => {
      if (!deps.store.repoSnapshots) return
      const nowMs = deps.now().getTime()
      if (backfillComplete && lastRunMs > 0 && nowMs - lastRunMs < SWEEP_INTERVAL_MS) return
      const res = await repoSnapshotIndexerFor(deps).sweep()
      lastRunMs = deps.now().getTime()
      backfillComplete = res.backfillDone
    },
    {
      intervalMs: FAST_SWEEP_INTERVAL_MS,
      ...(log ? { log } : {}),
    },
  )
}
