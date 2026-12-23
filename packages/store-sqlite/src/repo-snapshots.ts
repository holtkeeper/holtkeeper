import type { Database } from 'bun:sqlite'

import {
  type QueryRepoPackagesInput,
  type RepoCodeSearchHit,
  type RepoCodeSearchRef,
  type RepoPackageVersionHit,
  type RepoRefKind,
  type RepoRefPointerRecord,
  type RepoSnapshotPackageRecord,
  type RepoSnapshotRecord,
  type RepoSnapshotStore,
  dedupeDisplayPointers,
  repoCodeSearchTokens,
  repoPathMatchesFilter,
  repoPointerMatchesFilter,
  repoSnapshotEnvMatches,
  repoSnapshotPackageMatches,
  repoSnapshotPackageTokens,
  repoSnapshotRepoMatches,
  scoreRepoCodeMatch,
} from '@holtkeeper/store'

interface PointerRow {
  repo: string
  ref_key: string
  ref_kind: RepoRefKind
  ref_name: string
  sha: string
  version_tag: string | null
  deployed_at: string | null
  updated_at: string
}

interface SnapshotRow {
  repo: string
  sha: string
  packages_indexed: number
  files_indexed: number
  package_count: number
  file_count: number
  indexed_at: string
}

interface PackageRow {
  repo: string
  sha: string
  ecosystem: 'npm' | 'Go'
  name: string
  version: string
  direct: number
  via: string | null
  importer: string | null
}

const toPointer = (row: PointerRow): RepoRefPointerRecord => ({
  repo: row.repo,
  refKey: row.ref_key,
  refKind: row.ref_kind,
  refName: row.ref_name,
  sha: row.sha,
  ...(row.version_tag !== null ? { versionTag: row.version_tag } : {}),
  ...(row.deployed_at !== null ? { deployedAt: row.deployed_at } : {}),
  updatedAt: row.updated_at,
})

const toSnapshot = (row: SnapshotRow): RepoSnapshotRecord => ({
  repo: row.repo,
  sha: row.sha,
  packagesIndexed: row.packages_indexed === 1,
  filesIndexed: row.files_indexed === 1,
  packageCount: row.package_count,
  fileCount: row.file_count,
  indexedAt: row.indexed_at,
})

const toFtsQuery = (tokens: readonly string[]): string | undefined =>
  tokens.length ? tokens.map((t) => `"${t.replaceAll('"', '""')}"*`).join(' OR ') : undefined

export function sqliteRepoSnapshots(db: Database): RepoSnapshotStore {
  const stmt = {
    clearPointers: db.prepare('DELETE FROM repo_ref_pointers WHERE repo = ?'),
    insertPointer: db.prepare(
      `INSERT INTO repo_ref_pointers (repo, ref_key, ref_kind, ref_name, sha, version_tag, deployed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    listAllPointers: db.query<PointerRow, []>(
      'SELECT * FROM repo_ref_pointers ORDER BY repo, ref_key',
    ),
    indexedRepos: db.query<{ repo: string }, []>(
      'SELECT DISTINCT repo FROM repo_ref_pointers ORDER BY repo',
    ),
    getSnapshot: db.query<SnapshotRow, [string, string]>(
      'SELECT * FROM repo_snapshots WHERE repo = ? AND sha = ?',
    ),
    upsertSnapshotPackagesMeta: db.prepare(
      `INSERT INTO repo_snapshots (repo, sha, packages_indexed, files_indexed, package_count, file_count, indexed_at)
       VALUES (?1, ?2, 1, 0, ?3, 0, ?4)
       ON CONFLICT (repo, sha) DO UPDATE SET
         packages_indexed = 1,
         package_count = excluded.package_count,
         indexed_at = excluded.indexed_at`,
    ),
    upsertSnapshotFilesMeta: db.prepare(
      `INSERT INTO repo_snapshots (repo, sha, packages_indexed, files_indexed, package_count, file_count, indexed_at)
       VALUES (?1, ?2, 0, 1, 0, ?3, ?4)
       ON CONFLICT (repo, sha) DO UPDATE SET
         files_indexed = 1,
         file_count = excluded.file_count,
         indexed_at = excluded.indexed_at`,
    ),
    clearSnapshotPackages: db.prepare(
      'DELETE FROM repo_snapshot_packages WHERE repo = ? AND sha = ?',
    ),
    insertSnapshotPackage: db.prepare(
      `INSERT INTO repo_snapshot_packages (repo, sha, ecosystem, name, name_lower, version, direct, via, importer)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    hasBlob: db.query<{ blob_sha: string }, [string]>(
      'SELECT blob_sha FROM repo_code_blobs WHERE blob_sha = ?',
    ),
    upsertBlob: db.prepare(
      `INSERT INTO repo_code_blobs (blob_sha, content, byte_size, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (blob_sha) DO UPDATE SET updated_at = excluded.updated_at`,
    ),
    clearSnapshotFiles: db.prepare('DELETE FROM repo_snapshot_files WHERE repo = ? AND sha = ?'),
    insertSnapshotFile: db.prepare(
      'INSERT INTO repo_snapshot_files (repo, sha, path, blob_sha) VALUES (?, ?, ?, ?)',
    ),
    packagesForSnapshot: db.query<PackageRow, [string, string]>(
      'SELECT repo, sha, ecosystem, name, version, direct, via, importer FROM repo_snapshot_packages WHERE repo = ? AND sha = ?',
    ),
    filesForSnapshot: db.query<{ path: string; blob_sha: string }, [string, string]>(
      'SELECT path, blob_sha FROM repo_snapshot_files WHERE repo = ? AND sha = ?',
    ),
    ftsCandidateBlobs: db.query<{ blob_sha: string; content: string }, [string, number]>(
      `SELECT b.blob_sha, b.content
       FROM repo_code_blobs_fts f
       JOIN repo_code_blobs b ON b.seq = f.rowid
       WHERE repo_code_blobs_fts MATCH ?1
       ORDER BY bm25(repo_code_blobs_fts)
       LIMIT ?2`,
    ),
    getBlobContent: db.query<{ content: string }, [string]>(
      'SELECT content FROM repo_code_blobs WHERE blob_sha = ?',
    ),
    deleteUnreferencedPackages: db.prepare(
      `DELETE FROM repo_snapshot_packages
       WHERE NOT EXISTS (
         SELECT 1 FROM repo_ref_pointers p
         WHERE p.repo = repo_snapshot_packages.repo AND p.sha = repo_snapshot_packages.sha
       )`,
    ),
    deleteUnreferencedFiles: db.prepare(
      `DELETE FROM repo_snapshot_files
       WHERE NOT EXISTS (
         SELECT 1 FROM repo_ref_pointers p
         WHERE p.repo = repo_snapshot_files.repo AND p.sha = repo_snapshot_files.sha
       )`,
    ),
    deleteUnreferencedSnapshots: db.prepare(
      `DELETE FROM repo_snapshots
       WHERE NOT EXISTS (
         SELECT 1 FROM repo_ref_pointers p
         WHERE p.repo = repo_snapshots.repo AND p.sha = repo_snapshots.sha
       )`,
    ),
    deleteUnreferencedBlobs: db.prepare(
      `DELETE FROM repo_code_blobs
       WHERE NOT EXISTS (
         SELECT 1 FROM repo_snapshot_files f
         WHERE f.blob_sha = repo_code_blobs.blob_sha
       )`,
    ),
    removeRepoPackages: db.prepare('DELETE FROM repo_snapshot_packages WHERE repo = ?'),
    removeRepoFiles: db.prepare('DELETE FROM repo_snapshot_files WHERE repo = ?'),
    removeRepoSnapshots: db.prepare('DELETE FROM repo_snapshots WHERE repo = ?'),
  }

  return {
    async replaceRepoPointers(repo, pointers) {
      db.transaction(() => {
        stmt.clearPointers.run(repo)
        const seen = new Set<string>()
        for (const p of pointers) {
          if (seen.has(p.refKey)) continue
          seen.add(p.refKey)
          stmt.insertPointer.run(
            repo,
            p.refKey,
            p.refKind,
            p.refName,
            p.sha,
            p.versionTag ?? null,
            p.deployedAt ?? null,
            p.updatedAt,
          )
        }
      })()
    },

    async listPointers(query) {
      const repoFilter = query?.repos ? new Set(query.repos) : undefined
      return stmt.listAllPointers
        .all()
        .map(toPointer)
        .filter(
          (p) =>
            (!repoFilter || repoFilter.has(p.repo)) &&
            (!query?.refKind || p.refKind === query.refKind) &&
            (!query?.environment ||
              (p.refKind === 'env' && repoSnapshotEnvMatches(p.refName, query.environment))),
        )
    },

    async indexedRepos() {
      return stmt.indexedRepos.all().map((r) => r.repo)
    },

    async getSnapshot(repo, sha) {
      const row = stmt.getSnapshot.get(repo, sha)
      return row ? toSnapshot(row) : undefined
    },

    async putSnapshotPackages({ repo, sha, packages, indexedAt }) {
      const unique = new Map<string, RepoSnapshotPackageRecord>()
      for (const pkg of packages) {
        const k = `${pkg.ecosystem}\u0000${pkg.name}\u0000${pkg.version}`
        const prev = unique.get(k)
        if (!prev || (pkg.direct && !prev.direct)) unique.set(k, pkg)
      }
      db.transaction(() => {
        stmt.clearSnapshotPackages.run(repo, sha)
        for (const pkg of unique.values()) {
          stmt.insertSnapshotPackage.run(
            repo,
            sha,
            pkg.ecosystem,
            pkg.name,
            pkg.name.toLowerCase(),
            pkg.version,
            pkg.direct ? 1 : 0,
            pkg.via ?? null,
            pkg.importer ?? null,
          )
        }
        stmt.upsertSnapshotPackagesMeta.run(repo, sha, unique.size, indexedAt)
      })()
    },

    async hasCodeBlobs(blobShas) {
      const found = new Set<string>()
      for (const sha of blobShas) {
        if (stmt.hasBlob.get(sha)) found.add(sha)
      }
      return found
    },

    async putCodeBlobs(blobs, updatedAt) {
      if (!blobs.length) return
      db.transaction(() => {
        for (const blob of blobs) {
          const clean = blob.content.replaceAll('\u0000', '')
          stmt.upsertBlob.run(blob.blobSha, clean, Buffer.byteLength(clean, 'utf8'), updatedAt)
        }
      })()
    },

    async putSnapshotFiles({ repo, sha, files, indexedAt }) {
      const unique = new Map<string, string>()
      for (const f of files) unique.set(f.path, f.blobSha)
      db.transaction(() => {
        stmt.clearSnapshotFiles.run(repo, sha)
        for (const [path, blobSha] of unique) {
          stmt.insertSnapshotFile.run(repo, sha, path, blobSha)
        }
        stmt.upsertSnapshotFilesMeta.run(repo, sha, unique.size, indexedAt)
      })()
    },

    async queryPackageVersions(input: QueryRepoPackagesInput) {
      const includeTransitive = input.includeTransitive ?? true
      const limit = Math.max(1, input.limit ?? 500)
      const pointers = stmt.listAllPointers
        .all()
        .map(toPointer)
        .filter(
          (p) =>
            repoSnapshotRepoMatches(p.repo, input.repoTerms) &&
            repoPointerMatchesFilter(p, {
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
              ...(input.branch !== undefined ? { branch: input.branch } : {}),
            }),
        )

      const byRepo = new Map<string, RepoRefPointerRecord[]>()
      for (const p of pointers) {
        let list = byRepo.get(p.repo)
        if (!list) {
          list = []
          byRepo.set(p.repo, list)
        }
        list.push(p)
      }
      const displayPointers: RepoRefPointerRecord[] = []
      for (const list of byRepo.values()) displayPointers.push(...dedupeDisplayPointers(list))

      const tokens = repoSnapshotPackageTokens(input.packageTerms)
      const snapCache = new Map<string, PackageRow[]>()
      const out: RepoPackageVersionHit[] = []
      for (const pointer of displayPointers) {
        const sKey = `${pointer.repo}\u0000${pointer.sha}`
        let pkgs = snapCache.get(sKey)
        if (!pkgs) {
          pkgs = stmt.packagesForSnapshot.all(pointer.repo, pointer.sha)
          if (tokens.length > 0) {
            pkgs = pkgs.filter((row) => {
              const lower = row.name.toLowerCase()
              return tokens.some((t) => lower.includes(t))
            })
          }
          snapCache.set(sKey, pkgs)
        }
        for (const row of pkgs) {
          const direct = row.direct === 1
          if (!includeTransitive && !direct) continue
          if (!repoSnapshotPackageMatches(row.name, input.packageTerms)) continue
          out.push({
            repo: pointer.repo,
            ecosystem: row.ecosystem,
            name: row.name,
            version: row.version,
            direct,
            ...(row.via !== null ? { via: row.via } : {}),
            ...(row.importer !== null ? { importer: row.importer } : {}),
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
      const pointers = stmt.listAllPointers
        .all()
        .map(toPointer)
        .filter(
          (p) =>
            repoSnapshotRepoMatches(p.repo, input.repoTerms) &&
            repoPointerMatchesFilter(p, {
              ...(input.environment !== undefined ? { environment: input.environment } : {}),
              ...(input.branch !== undefined ? { branch: input.branch } : {}),
            }),
        )

      const byRepo = new Map<string, RepoRefPointerRecord[]>()
      for (const p of pointers) {
        let list = byRepo.get(p.repo)
        if (!list) {
          list = []
          byRepo.set(p.repo, list)
        }
        list.push(p)
      }
      const displayPointers: RepoRefPointerRecord[] = []
      for (const list of byRepo.values()) displayPointers.push(...dedupeDisplayPointers(list))
      if (!displayPointers.length) return []

      const ftsQuery = toFtsQuery(tokens)
      const candidateBlobs = new Map<string, string>()
      if (ftsQuery) {
        for (const row of stmt.ftsCandidateBlobs.all(ftsQuery, 2000)) {
          candidateBlobs.set(row.blob_sha, row.content)
        }
      }

      const filesCache = new Map<string, { path: string; blob_sha: string }[]>()
      const grouped = new Map<
        string,
        { repo: string; path: string; blobSha: string; refs: RepoCodeSearchRef[] }
      >()

      for (const pointer of displayPointers) {
        const sKey = `${pointer.repo}\u0000${pointer.sha}`
        let files = filesCache.get(sKey)
        if (!files) {
          files = stmt.filesForSnapshot.all(pointer.repo, pointer.sha)
          filesCache.set(sKey, files)
        }
        for (const file of files) {
          if (!repoPathMatchesFilter(file.path, input.pathFilter)) continue
          const pathMatch = tokens.some((t) => file.path.toLowerCase().includes(t))
          if (ftsQuery && !candidateBlobs.has(file.blob_sha) && !pathMatch) continue
          const gKey = `${pointer.repo}\u0000${file.path}\u0000${file.blob_sha}`
          let entry = grouped.get(gKey)
          if (!entry) {
            entry = { repo: pointer.repo, path: file.path, blobSha: file.blob_sha, refs: [] }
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
        const content =
          candidateBlobs.get(entry.blobSha) ?? stmt.getBlobContent.get(entry.blobSha)?.content
        if (content === undefined) continue
        const { score, snippets } = scoreRepoCodeMatch(entry.path, content, input.queries, tokens)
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
      let snapshotsDeleted = 0
      let blobsDeleted = 0
      db.transaction(() => {
        stmt.deleteUnreferencedPackages.run()
        stmt.deleteUnreferencedFiles.run()
        snapshotsDeleted = stmt.deleteUnreferencedSnapshots.run().changes
        blobsDeleted = stmt.deleteUnreferencedBlobs.run().changes
      })()
      return { snapshotsDeleted, blobsDeleted }
    },

    async removeRepo(repo) {
      db.transaction(() => {
        stmt.clearPointers.run(repo)
        stmt.removeRepoPackages.run(repo)
        stmt.removeRepoFiles.run(repo)
        stmt.removeRepoSnapshots.run(repo)
      })()
    },
  }
}
