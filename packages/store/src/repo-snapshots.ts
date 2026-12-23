import type {
  QueryRepoPackagesInput,
  RepoCodeSearchHit,
  RepoCodeSearchRef,
  RepoCodeSnippet,
  RepoPackageVersionHit,
  RepoRefPointerRecord,
  RepoSnapshotFileInput,
  RepoSnapshotPackageRecord,
  RepoSnapshotRecord,
  RepoSnapshotStore,
} from './types.ts'

const MAX_SNIPPETS_PER_HIT = 3
const MAX_SNIPPET_LINE_CHARS = 240

const norm = (value: string) => value.trim().toLowerCase()

export function repoSnapshotEnvMatches(envName: string, query: string | undefined): boolean {
  if (!query) return true
  const q = norm(query)
  if (!q) return true
  const e = norm(envName)
  if (e === q) return true
  if ((q === 'production' && e === 'prod') || (q === 'prod' && e === 'production')) return true
  if (q === 'prod' && e.startsWith('prod-')) return true
  if (
    (q === 'pre-prod' || q === 'preprod' || q === 'pre') &&
    (e === 'preprod' || e === 'pre-prod' || e.startsWith('preprod-'))
  )
    return true
  if ((q === 'cert' || q === 'certification') && e.startsWith('cert')) return true
  if ((q === 'stage' || q === 'staging') && e.startsWith('stag')) return true
  if (q !== 'prod' && q !== 'production' && (e.startsWith(`${q}-`) || e.endsWith(`-${q}`)))
    return true
  return false
}

export function repoSnapshotBranchMatches(
  refKey: string,
  refName: string,
  query: string | undefined,
): boolean {
  if (!query) return true
  const q = norm(query)
  if (!q) return true
  const name = norm(refName)
  const key = norm(refKey)
  if (name === q || key === `branch:${q}`) return true
  if (
    (q === 'dev' || q === 'development') &&
    (key === 'branch:dev' || name === 'dev' || name === 'development')
  )
    return true
  if ((q === 'main' || q === 'master' || q === 'default') && key === 'branch:default') return true
  return name.includes(q)
}

export function repoPointerMatchesFilter(
  pointer: Pick<RepoRefPointerRecord, 'refKey' | 'refKind' | 'refName'>,
  filter: { environment?: string; branch?: string },
): boolean {
  const hasEnv = Boolean(filter.environment?.trim())
  const hasBranch = Boolean(filter.branch?.trim())
  if (hasEnv && hasBranch) {
    return (
      (pointer.refKind === 'env' && repoSnapshotEnvMatches(pointer.refName, filter.environment)) ||
      (pointer.refKind === 'branch' &&
        repoSnapshotBranchMatches(pointer.refKey, pointer.refName, filter.branch))
    )
  }
  if (hasEnv) {
    return pointer.refKind === 'env' && repoSnapshotEnvMatches(pointer.refName, filter.environment)
  }
  if (hasBranch) {
    return (
      pointer.refKind === 'branch' &&
      repoSnapshotBranchMatches(pointer.refKey, pointer.refName, filter.branch)
    )
  }
  return true
}

export function repoSnapshotRepoMatches(
  repo: string,
  repoTerms: readonly string[] | undefined,
): boolean {
  if (!repoTerms?.length) return true
  const lower = repo.toLowerCase()
  const colon = lower.indexOf(':')
  const pathOnly = colon >= 0 ? lower.slice(colon + 1) : lower
  const shortName = pathOnly.split('/').at(-1) ?? pathOnly
  return repoTerms.some((raw) => {
    const q = norm(raw)
    if (!q) return false
    return (
      lower === q || pathOnly === q || shortName === q || lower.includes(q) || pathOnly.includes(q)
    )
  })
}

export function repoSnapshotPackageMatches(
  pkgName: string,
  packageTerms: readonly string[],
): boolean {
  const lower = pkgName.toLowerCase()
  return packageTerms.some((raw) => {
    const q = norm(raw)
    if (!q) return false
    if (lower === q || lower.includes(q)) return true
    const parts = q.split(/[\s./@_-]+/u).filter((p) => p.length >= 2)
    return parts.length > 0 && parts.every((p) => lower.includes(p))
  })
}

export function repoSnapshotPackageTokens(packageTerms: readonly string[]): string[] {
  const tokens = new Set<string>()
  for (const raw of packageTerms) {
    for (const part of raw
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter((p) => p.length >= 2)) {
      tokens.add(part)
    }
  }
  return [...tokens].slice(0, 16)
}

export function repoCodeSearchTokens(queries: readonly string[]): string[] {
  const tokens = new Set<string>()
  for (const raw of queries) {
    for (const part of raw
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .split(/[^\p{L}\p{N}]+/gu)
      .filter((p) => p.length >= 2)) {
      tokens.add(part)
    }
  }
  return [...tokens].slice(0, 24)
}

export function repoPathMatchesFilter(path: string, pathFilter: string | undefined): boolean {
  if (!pathFilter?.trim()) return true
  const lower = path.toLowerCase()
  const terms = pathFilter
    .toLowerCase()
    .split(/[\s,]+/u)
    .map((t) => t.replace(/^\*+|\*+$/gu, ''))
    .filter(Boolean)
  if (!terms.length) return true
  return terms.some((t) => lower.includes(t))
}

export function scoreRepoCodeMatch(
  path: string,
  content: string,
  queries: readonly string[],
  tokens: readonly string[],
): { score: number; snippets: RepoCodeSnippet[] } {
  const lowerContent = content.toLowerCase()
  const lowerPath = path.toLowerCase()
  const normalizedQueries = queries.map((q) => q.trim().toLowerCase()).filter(Boolean)

  let score = 0
  for (const q of normalizedQueries) {
    if (lowerPath.includes(q)) score += 6
    if (lowerContent.includes(q)) score += 10
  }
  let matchedTokens = 0
  for (const token of tokens) {
    const inPath = lowerPath.includes(token)
    const inBody = lowerContent.includes(token)
    if (inPath) score += 2
    if (inBody) score += 1.5
    if (inPath || inBody) matchedTokens++
  }
  if (score === 0) return { score: 0, snippets: [] }
  if (tokens.length > 1 && matchedTokens === tokens.length) score += 4

  const lines = content.split('\n')
  const scoredLines: { index: number; lineScore: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    const lowerLine = lines[i]!.toLowerCase()
    let lineScore = 0
    for (const q of normalizedQueries) {
      if (lowerLine.includes(q)) lineScore += 8
    }
    for (const token of tokens) {
      if (lowerLine.includes(token)) lineScore += 1.5
    }
    if (lineScore > 0) scoredLines.push({ index: i, lineScore })
  }

  scoredLines.sort((a, b) => b.lineScore - a.lineScore || a.index - b.index)
  const chosen: number[] = []
  for (const candidate of scoredLines) {
    if (chosen.some((existing) => Math.abs(existing - candidate.index) <= 2)) continue
    chosen.push(candidate.index)
    if (chosen.length >= MAX_SNIPPETS_PER_HIT) break
  }
  chosen.sort((a, b) => a - b)

  const snippets: RepoCodeSnippet[] = chosen.map((idx) => {
    const start = Math.max(0, idx - 1)
    const end = Math.min(lines.length - 1, idx + 1)
    const chunk: string[] = []
    for (let lineIdx = start; lineIdx <= end; lineIdx++) {
      const rawLine = lines[lineIdx]!
      const clipped =
        rawLine.length > MAX_SNIPPET_LINE_CHARS
          ? `${rawLine.slice(0, MAX_SNIPPET_LINE_CHARS)}…`
          : rawLine
      chunk.push(`${lineIdx + 1}: ${clipped}`)
    }
    return { line: idx + 1, text: chunk.join('\n') }
  })

  return { score, snippets }
}

const pointerDisplayRank = (p: RepoRefPointerRecord): number => {
  if (p.refKind === 'env') return 0
  if (p.refKind === 'branch' && !p.refKey.endsWith(':default') && !p.refKey.endsWith(':dev'))
    return 1
  if (p.refKind === 'branch') return 2
  return 3
}

export function dedupeDisplayPointers(
  pointers: readonly RepoRefPointerRecord[],
): RepoRefPointerRecord[] {
  const byRepoKindName = new Set<string>()
  const out: RepoRefPointerRecord[] = []
  const ordered = [...pointers].toSorted(
    (a, b) => pointerDisplayRank(a) - pointerDisplayRank(b) || a.refName.localeCompare(b.refName),
  )
  for (const p of ordered) {
    if (p.refKind === 'tag') continue
    const k = `${p.repo}\u0000${p.refKind}\u0000${p.refName.toLowerCase()}`
    if (byRepoKindName.has(k)) continue
    byRepoKindName.add(k)
    out.push(p)
  }
  return out
}

const snapKey = (repo: string, sha: string) => `${repo}\u0000${sha}`

export function memoryRepoSnapshots(): RepoSnapshotStore {
  const pointersByRepo = new Map<string, RepoRefPointerRecord[]>()
  const snapshots = new Map<string, RepoSnapshotRecord>()
  const packagesBySnapshot = new Map<string, RepoSnapshotPackageRecord[]>()
  const filesBySnapshot = new Map<string, RepoSnapshotFileInput[]>()
  const blobs = new Map<string, { content: string; updatedAt: string }>()

  return {
    async replaceRepoPointers(repo, pointers) {
      const seen = new Map<string, RepoRefPointerRecord>()
      for (const p of pointers) {
        seen.set(p.refKey, {
          repo,
          refKey: p.refKey,
          refKind: p.refKind,
          refName: p.refName,
          sha: p.sha,
          ...(p.versionTag !== undefined ? { versionTag: p.versionTag } : {}),
          ...(p.deployedAt !== undefined ? { deployedAt: p.deployedAt } : {}),
          updatedAt: p.updatedAt,
        })
      }
      if (seen.size > 0) {
        pointersByRepo.set(
          repo,
          [...seen.values()].toSorted((a, b) => a.refKey.localeCompare(b.refKey)),
        )
      } else {
        pointersByRepo.delete(repo)
      }
    },

    async listPointers(query) {
      const repoFilter = query?.repos ? new Set(query.repos) : undefined
      const out: RepoRefPointerRecord[] = []
      for (const [repo, list] of pointersByRepo) {
        if (repoFilter && !repoFilter.has(repo)) continue
        for (const p of list) {
          if (query?.refKind && p.refKind !== query.refKind) continue
          if (
            query?.environment &&
            (p.refKind !== 'env' || !repoSnapshotEnvMatches(p.refName, query.environment))
          )
            continue
          out.push({ ...p })
        }
      }
      return out.toSorted(
        (a, b) => a.repo.localeCompare(b.repo) || a.refKey.localeCompare(b.refKey),
      )
    },

    async indexedRepos() {
      return [...pointersByRepo.keys()].toSorted()
    },

    async getSnapshot(repo, sha) {
      const found = snapshots.get(snapKey(repo, sha))
      return found ? { ...found } : undefined
    },

    async putSnapshotPackages({ repo, sha, packages, indexedAt }) {
      const key = snapKey(repo, sha)
      const unique = new Map<string, RepoSnapshotPackageRecord>()
      for (const pkg of packages) {
        const pkgKey = `${pkg.ecosystem}\u0000${pkg.name}\u0000${pkg.version}`
        const prev = unique.get(pkgKey)
        if (!prev || (pkg.direct && !prev.direct)) {
          unique.set(pkgKey, {
            ecosystem: pkg.ecosystem,
            name: pkg.name,
            version: pkg.version,
            direct: pkg.direct,
            ...(pkg.via ? { via: pkg.via } : {}),
            ...(pkg.importer ? { importer: pkg.importer } : {}),
          })
        }
      }
      const stored = [...unique.values()]
      packagesBySnapshot.set(key, stored)
      const prevSnap = snapshots.get(key)
      snapshots.set(key, {
        repo,
        sha,
        packagesIndexed: true,
        filesIndexed: prevSnap?.filesIndexed ?? false,
        packageCount: stored.length,
        fileCount: prevSnap?.fileCount ?? 0,
        indexedAt,
      })
    },

    async hasCodeBlobs(blobShas) {
      const found = new Set<string>()
      for (const sha of blobShas) {
        if (blobs.has(sha)) found.add(sha)
      }
      return found
    },

    async putCodeBlobs(inputs, updatedAt) {
      for (const item of inputs) {
        blobs.set(item.blobSha, { content: item.content, updatedAt })
      }
    },

    async putSnapshotFiles({ repo, sha, files, indexedAt }) {
      const key = snapKey(repo, sha)
      const unique = new Map<string, RepoSnapshotFileInput>()
      for (const f of files) {
        unique.set(f.path, { path: f.path, blobSha: f.blobSha })
      }
      const stored = [...unique.values()].toSorted((a, b) => a.path.localeCompare(b.path))
      filesBySnapshot.set(key, stored)
      const prevSnap = snapshots.get(key)
      snapshots.set(key, {
        repo,
        sha,
        packagesIndexed: prevSnap?.packagesIndexed ?? false,
        filesIndexed: true,
        packageCount: prevSnap?.packageCount ?? 0,
        fileCount: stored.length,
        indexedAt,
      })
    },

    async queryPackageVersions(input: QueryRepoPackagesInput) {
      const includeTransitive = input.includeTransitive ?? true
      const limit = Math.max(1, input.limit ?? 500)
      const allPointers: RepoRefPointerRecord[] = []
      for (const [repo, list] of pointersByRepo) {
        if (!repoSnapshotRepoMatches(repo, input.repoTerms)) continue
        const filtered = list.filter((p) =>
          repoPointerMatchesFilter(p, {
            ...(input.environment !== undefined ? { environment: input.environment } : {}),
            ...(input.branch !== undefined ? { branch: input.branch } : {}),
          }),
        )
        allPointers.push(...dedupeDisplayPointers(filtered))
      }

      const out: RepoPackageVersionHit[] = []
      for (const pointer of allPointers) {
        const pkgs = packagesBySnapshot.get(snapKey(pointer.repo, pointer.sha)) ?? []
        for (const pkg of pkgs) {
          if (!includeTransitive && !pkg.direct) continue
          if (!repoSnapshotPackageMatches(pkg.name, input.packageTerms)) continue
          out.push({
            repo: pointer.repo,
            ecosystem: pkg.ecosystem,
            name: pkg.name,
            version: pkg.version,
            direct: pkg.direct,
            ...(pkg.via ? { via: pkg.via } : {}),
            ...(pkg.importer ? { importer: pkg.importer } : {}),
            refKey: pointer.refKey,
            refKind: pointer.refKind,
            refName: pointer.refName,
            sha: pointer.sha,
            ...(pointer.versionTag ? { versionTag: pointer.versionTag } : {}),
            ...(pointer.deployedAt ? { deployedAt: pointer.deployedAt } : {}),
          })
          if (out.length >= limit) return out
        }
      }
      return out
    },

    async searchCode(input) {
      const limit = Math.max(1, input.limit ?? 20)
      const tokens = repoCodeSearchTokens(input.queries)
      const activePointers: RepoRefPointerRecord[] = []
      for (const [repo, list] of pointersByRepo) {
        if (!repoSnapshotRepoMatches(repo, input.repoTerms)) continue
        const filtered = list.filter((p) =>
          repoPointerMatchesFilter(p, {
            ...(input.environment !== undefined ? { environment: input.environment } : {}),
            ...(input.branch !== undefined ? { branch: input.branch } : {}),
          }),
        )
        activePointers.push(...dedupeDisplayPointers(filtered))
      }

      const grouped = new Map<
        string,
        { repo: string; path: string; blobSha: string; refs: RepoCodeSearchRef[] }
      >()
      for (const pointer of activePointers) {
        const files = filesBySnapshot.get(snapKey(pointer.repo, pointer.sha)) ?? []
        for (const file of files) {
          if (!repoPathMatchesFilter(file.path, input.pathFilter)) continue
          const gKey = `${pointer.repo}\u0000${file.path}\u0000${file.blobSha}`
          let entry = grouped.get(gKey)
          if (!entry) {
            entry = { repo: pointer.repo, path: file.path, blobSha: file.blobSha, refs: [] }
            grouped.set(gKey, entry)
          }
          entry.refs.push({
            refKind: pointer.refKind,
            refName: pointer.refName,
            sha: pointer.sha,
            ...(pointer.versionTag ? { versionTag: pointer.versionTag } : {}),
            ...(pointer.deployedAt ? { deployedAt: pointer.deployedAt } : {}),
          })
        }
      }

      const hits: RepoCodeSearchHit[] = []
      for (const entry of grouped.values()) {
        const blob = blobs.get(entry.blobSha)
        if (!blob) continue
        const { score, snippets } = scoreRepoCodeMatch(
          entry.path,
          blob.content,
          input.queries,
          tokens,
        )
        if (score <= 0) continue
        hits.push({
          repo: entry.repo,
          path: entry.path,
          blobSha: entry.blobSha,
          refs: entry.refs,
          snippets,
          score,
        })
      }

      return hits
        .toSorted(
          (a, b) =>
            b.score - a.score || a.repo.localeCompare(b.repo) || a.path.localeCompare(b.path),
        )
        .slice(0, limit)
    },

    async gcUnreferenced() {
      const liveSnapshots = new Set<string>()
      for (const [repo, list] of pointersByRepo) {
        for (const p of list) liveSnapshots.add(snapKey(repo, p.sha))
      }
      let snapshotsDeleted = 0
      for (const key of snapshots.keys()) {
        if (!liveSnapshots.has(key)) {
          snapshots.delete(key)
          packagesBySnapshot.delete(key)
          filesBySnapshot.delete(key)
          snapshotsDeleted++
        }
      }
      const liveBlobs = new Set<string>()
      for (const files of filesBySnapshot.values()) {
        for (const f of files) liveBlobs.add(f.blobSha)
      }
      let blobsDeleted = 0
      for (const sha of blobs.keys()) {
        if (!liveBlobs.has(sha)) {
          blobs.delete(sha)
          blobsDeleted++
        }
      }
      return { snapshotsDeleted, blobsDeleted }
    },

    async removeRepo(repo) {
      pointersByRepo.delete(repo)
      const prefix = `${repo}\u0000`
      for (const key of snapshots.keys()) {
        if (key.startsWith(prefix)) {
          snapshots.delete(key)
          packagesBySnapshot.delete(key)
          filesBySnapshot.delete(key)
        }
      }
    },
  }
}
