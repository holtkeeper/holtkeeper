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

import type { Db } from './tables.ts'

interface PointerRow {
  repo: string
  ref_key: string
  ref_kind: RepoRefKind
  ref_name: string
  sha: string
  version_tag: string | null
  deployed_at: Date | string | null
  updated_at: Date | string
}

interface SnapshotRow {
  repo: string
  sha: string
  packages_indexed: boolean
  files_indexed: boolean
  package_count: number
  file_count: number
  indexed_at: Date | string
}

interface PackageRow {
  repo: string
  sha: string
  ecosystem: 'npm' | 'Go'
  name: string
  version: string
  direct: boolean
  via: string | null
  importer: string | null
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : v)
const cleanText = (v: string): string => v.replaceAll('\u0000', '').toWellFormed()

const toPointer = (row: PointerRow): RepoRefPointerRecord => ({
  repo: row.repo,
  refKey: row.ref_key,
  refKind: row.ref_kind,
  refName: row.ref_name,
  sha: row.sha,
  ...(row.version_tag !== null ? { versionTag: row.version_tag } : {}),
  ...(row.deployed_at !== null ? { deployedAt: iso(row.deployed_at) } : {}),
  updatedAt: iso(row.updated_at),
})

const toSnapshot = (row: SnapshotRow): RepoSnapshotRecord => ({
  repo: row.repo,
  sha: row.sha,
  packagesIndexed: row.packages_indexed,
  filesIndexed: row.files_indexed,
  packageCount: row.package_count,
  fileCount: row.file_count,
  indexedAt: iso(row.indexed_at),
})

const toSimplePrefixTsQuery = (tokens: readonly string[]): string | undefined => {
  const safe = tokens
    .map((t) => t.replaceAll("'", '').replaceAll('\\', '').trim())
    .filter((t) => t.length >= 2)
  return safe.length ? safe.map((t) => `'${t}':*`).join(' | ') : undefined
}

export function postgresRepoSnapshots(db: () => Promise<Db>): RepoSnapshotStore {
  const loadFilteredPointers = async (filter: {
    repoTerms?: readonly string[]
    environment?: string
    branch?: string
  }): Promise<RepoRefPointerRecord[]> => {
    const { sql, t } = await db()
    const rows: PointerRow[] = await sql`
      SELECT * FROM ${t.repoRefPointers} ORDER BY repo, ref_key`
    const matching = rows.map(toPointer).filter(
      (p) =>
        repoSnapshotRepoMatches(p.repo, filter.repoTerms) &&
        repoPointerMatchesFilter(p, {
          ...(filter.environment !== undefined ? { environment: filter.environment } : {}),
          ...(filter.branch !== undefined ? { branch: filter.branch } : {}),
        }),
    )
    const byRepo = new Map<string, RepoRefPointerRecord[]>()
    for (const p of matching) {
      let list = byRepo.get(p.repo)
      if (!list) {
        list = []
        byRepo.set(p.repo, list)
      }
      list.push(p)
    }
    const out: RepoRefPointerRecord[] = []
    for (const list of byRepo.values()) out.push(...dedupeDisplayPointers(list))
    return out
  }

  return {
    async replaceRepoPointers(repo, pointers) {
      const { sql, t } = await db()
      const seen = new Map<string, Omit<RepoRefPointerRecord, 'repo'>>()
      for (const p of pointers) {
        if (!seen.has(p.refKey)) seen.set(p.refKey, p)
      }
      await sql.begin(async (tx) => {
        await tx`DELETE FROM ${t.repoRefPointers} WHERE repo = ${repo}`
        for (const p of seen.values()) {
          // oxlint-disable-next-line no-await-in-loop -- bounded pointer count per repo
          await tx`
            INSERT INTO ${t.repoRefPointers} (
              repo, ref_key, ref_kind, ref_name, sha, version_tag, deployed_at, updated_at
            ) VALUES (
              ${cleanText(repo)},
              ${cleanText(p.refKey)},
              ${p.refKind},
              ${cleanText(p.refName)},
              ${cleanText(p.sha)},
              ${p.versionTag ? cleanText(p.versionTag) : null},
              ${p.deployedAt ?? null},
              ${p.updatedAt}
            )`
        }
      })
    },

    async listPointers(query) {
      const { sql, t } = await db()
      const rows: PointerRow[] = query?.repos?.length
        ? await sql`
            SELECT * FROM ${t.repoRefPointers}
            WHERE repo = ANY(${[...query.repos]}::text[])
            ORDER BY repo, ref_key`
        : await sql`SELECT * FROM ${t.repoRefPointers} ORDER BY repo, ref_key`
      return rows
        .map(toPointer)
        .filter(
          (p) =>
            (!query?.refKind || p.refKind === query.refKind) &&
            (!query?.environment ||
              (p.refKind === 'env' && repoSnapshotEnvMatches(p.refName, query.environment))),
        )
    },

    async indexedRepos() {
      const { sql, t } = await db()
      const rows: { repo: string }[] = await sql`
        SELECT DISTINCT repo FROM ${t.repoRefPointers} ORDER BY repo`
      return rows.map((r) => r.repo)
    },

    async getSnapshot(repo, sha) {
      const { sql, t } = await db()
      const [row]: SnapshotRow[] = await sql`
        SELECT * FROM ${t.repoSnapshots} WHERE repo = ${repo} AND sha = ${sha}`
      return row ? toSnapshot(row) : undefined
    },

    async putSnapshotPackages({ repo, sha, packages, indexedAt }) {
      const { sql, t } = await db()
      const unique = new Map<string, RepoSnapshotPackageRecord>()
      for (const pkg of packages) {
        const k = `${pkg.ecosystem}\u0000${pkg.name}\u0000${pkg.version}`
        const prev = unique.get(k)
        if (!prev || (pkg.direct && !prev.direct)) unique.set(k, pkg)
      }
      const list = [...unique.values()]
      const cleanRepo = cleanText(repo)
      const cleanSha = cleanText(sha)

      await sql.begin(async (tx) => {
        await tx`DELETE FROM ${t.repoSnapshotPackages} WHERE repo = ${cleanRepo} AND sha = ${cleanSha}`
        if (list.length > 0) {
          const ecosystems = list.map((p) => p.ecosystem)
          const names = list.map((p) => cleanText(p.name))
          const namesLower = names.map((n) => n.toLowerCase())
          const versions = list.map((p) => cleanText(p.version))
          const directs = list.map((p) => p.direct)
          const vias = list.map((p) => (p.via ? cleanText(p.via) : null))
          const importers = list.map((p) => (p.importer ? cleanText(p.importer) : null))
          await tx`
            INSERT INTO ${t.repoSnapshotPackages} (
              repo, sha, ecosystem, name, name_lower, version, direct, via, importer
            )
            SELECT
              ${cleanRepo},
              ${cleanSha},
              u.ecosystem,
              u.name,
              u.name_lower,
              u.version,
              u.direct,
              u.via,
              u.importer
            FROM unnest(
              ${ecosystems}::text[],
              ${names}::text[],
              ${namesLower}::text[],
              ${versions}::text[],
              ${directs}::boolean[],
              ${vias}::text[],
              ${importers}::text[]
            ) AS u(ecosystem, name, name_lower, version, direct, via, importer)`
        }
        await tx`
          INSERT INTO ${t.repoSnapshots} (
            repo, sha, packages_indexed, files_indexed, package_count, file_count, indexed_at
          ) VALUES (
            ${cleanRepo}, ${cleanSha}, true, false, ${list.length}, 0, ${indexedAt}
          )
          ON CONFLICT (repo, sha) DO UPDATE SET
            packages_indexed = true,
            package_count = EXCLUDED.package_count,
            indexed_at = EXCLUDED.indexed_at`
      })
    },

    async hasCodeBlobs(blobShas) {
      if (!blobShas.length) return new Set()
      const { sql, t } = await db()
      const rows: { blob_sha: string }[] = await sql`
        SELECT blob_sha FROM ${t.repoCodeBlobs}
        WHERE blob_sha = ANY(${[...blobShas]}::text[])`
      return new Set(rows.map((r) => r.blob_sha))
    },

    async putCodeBlobs(blobs, updatedAt) {
      if (!blobs.length) return
      const { sql, t } = await db()
      const unique = new Map<string, string>()
      for (const b of blobs) unique.set(cleanText(b.blobSha), cleanText(b.content))
      const shas = [...unique.keys()]
      const contents = [...unique.values()]
      const sizes = contents.map((c) => Buffer.byteLength(c, 'utf8'))
      await sql`
        INSERT INTO ${t.repoCodeBlobs} (blob_sha, content, byte_size, updated_at)
        SELECT u.blob_sha, u.content, u.byte_size, ${updatedAt}::timestamptz
        FROM unnest(${shas}::text[], ${contents}::text[], ${sizes}::integer[])
          AS u(blob_sha, content, byte_size)
        ON CONFLICT (blob_sha) DO UPDATE SET updated_at = EXCLUDED.updated_at`
    },

    async putSnapshotFiles({ repo, sha, files, indexedAt }) {
      const { sql, t } = await db()
      const unique = new Map<string, string>()
      for (const f of files) unique.set(cleanText(f.path), cleanText(f.blobSha))
      const paths = [...unique.keys()]
      const blobShas = [...unique.values()]
      const cleanRepo = cleanText(repo)
      const cleanSha = cleanText(sha)

      await sql.begin(async (tx) => {
        await tx`DELETE FROM ${t.repoSnapshotFiles} WHERE repo = ${cleanRepo} AND sha = ${cleanSha}`
        if (paths.length > 0) {
          await tx`
            INSERT INTO ${t.repoSnapshotFiles} (repo, sha, path, blob_sha)
            SELECT ${cleanRepo}, ${cleanSha}, u.path, u.blob_sha
            FROM unnest(${paths}::text[], ${blobShas}::text[]) AS u(path, blob_sha)`
        }
        await tx`
          INSERT INTO ${t.repoSnapshots} (
            repo, sha, packages_indexed, files_indexed, package_count, file_count, indexed_at
          ) VALUES (
            ${cleanRepo}, ${cleanSha}, false, true, 0, ${paths.length}, ${indexedAt}
          )
          ON CONFLICT (repo, sha) DO UPDATE SET
            files_indexed = true,
            file_count = EXCLUDED.file_count,
            indexed_at = EXCLUDED.indexed_at`
      })
    },

    async queryPackageVersions(input: QueryRepoPackagesInput) {
      const includeTransitive = input.includeTransitive ?? true
      const limit = Math.max(1, input.limit ?? 500)
      const displayPointers = await loadFilteredPointers({
        ...(input.repoTerms ? { repoTerms: input.repoTerms } : {}),
        ...(input.environment !== undefined ? { environment: input.environment } : {}),
        ...(input.branch !== undefined ? { branch: input.branch } : {}),
      })
      if (!displayPointers.length) return []

      const { sql, t } = await db()
      const uniquePairs = new Map<string, { repo: string; sha: string }>()
      for (const p of displayPointers) {
        uniquePairs.set(`${p.repo}\u0000${p.sha}`, { repo: p.repo, sha: p.sha })
      }
      const pairRepos = [...uniquePairs.values()].map((x) => x.repo)
      const pairShas = [...uniquePairs.values()].map((x) => x.sha)
      const tokens = repoSnapshotPackageTokens(input.packageTerms)
      const tsQuery = toSimplePrefixTsQuery(tokens)

      const pkgRows: PackageRow[] = tsQuery
        ? await sql`
            SELECT k.repo, k.sha, k.ecosystem, k.name, k.version, k.direct, k.via, k.importer
            FROM ${t.repoSnapshotPackages} k
            JOIN unnest(${pairRepos}::text[], ${pairShas}::text[]) AS s(repo, sha)
              ON k.repo = s.repo AND k.sha = s.sha
            WHERE (${includeTransitive}::boolean OR k.direct = true)
              AND k.search @@ to_tsquery('simple', ${tsQuery}::text)`
        : await sql`
            SELECT k.repo, k.sha, k.ecosystem, k.name, k.version, k.direct, k.via, k.importer
            FROM ${t.repoSnapshotPackages} k
            JOIN unnest(${pairRepos}::text[], ${pairShas}::text[]) AS s(repo, sha)
              ON k.repo = s.repo AND k.sha = s.sha
            WHERE (${includeTransitive}::boolean OR k.direct = true)`

      const bySnap = new Map<string, PackageRow[]>()
      for (const row of pkgRows) {
        if (!repoSnapshotPackageMatches(row.name, input.packageTerms)) continue
        const key = `${row.repo}\u0000${row.sha}`
        let list = bySnap.get(key)
        if (!list) {
          list = []
          bySnap.set(key, list)
        }
        list.push(row)
      }

      const out: RepoPackageVersionHit[] = []
      for (const pointer of displayPointers) {
        const rows = bySnap.get(`${pointer.repo}\u0000${pointer.sha}`)
        if (!rows) continue
        for (const row of rows) {
          out.push({
            repo: pointer.repo,
            ecosystem: row.ecosystem,
            name: row.name,
            version: row.version,
            direct: row.direct,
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
      const displayPointers = await loadFilteredPointers({
        ...(input.repoTerms ? { repoTerms: input.repoTerms } : {}),
        ...(input.environment !== undefined ? { environment: input.environment } : {}),
        ...(input.branch !== undefined ? { branch: input.branch } : {}),
      })
      if (!displayPointers.length) return []

      const { sql, t } = await db()
      const uniquePairs = new Map<string, { repo: string; sha: string }>()
      for (const p of displayPointers) {
        uniquePairs.set(`${p.repo}\u0000${p.sha}`, { repo: p.repo, sha: p.sha })
      }
      const pairRepos = [...uniquePairs.values()].map((x) => x.repo)
      const pairShas = [...uniquePairs.values()].map((x) => x.sha)
      const tsQuery = toSimplePrefixTsQuery(tokens)

      const candidateBlobs = new Map<string, string>()
      if (tsQuery) {
        const blobRows: { blob_sha: string; content: string }[] = await sql`
          SELECT b.blob_sha, b.content
          FROM ${t.repoCodeBlobs} b
          WHERE b.search @@ to_tsquery('simple', ${t.knowledgeFold}(${tsQuery}::text))
            AND EXISTS (
              SELECT 1 FROM ${t.repoSnapshotFiles} f
              JOIN unnest(${pairRepos}::text[], ${pairShas}::text[]) AS s(repo, sha)
                ON f.repo = s.repo AND f.sha = s.sha
              WHERE f.blob_sha = b.blob_sha
            )
          LIMIT 1500`
        for (const r of blobRows) candidateBlobs.set(r.blob_sha, r.content)
      }

      const fileRows: { repo: string; sha: string; path: string; blob_sha: string }[] = await sql`
        SELECT f.repo, f.sha, f.path, f.blob_sha
        FROM ${t.repoSnapshotFiles} f
        JOIN unnest(${pairRepos}::text[], ${pairShas}::text[]) AS s(repo, sha)
          ON f.repo = s.repo AND f.sha = s.sha`

      const filesBySnap = new Map<string, { path: string; blob_sha: string }[]>()
      for (const row of fileRows) {
        const key = `${row.repo}\u0000${row.sha}`
        let list = filesBySnap.get(key)
        if (!list) {
          list = []
          filesBySnap.set(key, list)
        }
        list.push({ path: row.path, blob_sha: row.blob_sha })
      }

      const grouped = new Map<
        string,
        { repo: string; path: string; blobSha: string; refs: RepoCodeSearchRef[] }
      >()
      const missingShas = new Set<string>()

      for (const pointer of displayPointers) {
        const files = filesBySnap.get(`${pointer.repo}\u0000${pointer.sha}`) ?? []
        for (const file of files) {
          if (!repoPathMatchesFilter(file.path, input.pathFilter)) continue
          const pathMatch = tokens.some((tok) => file.path.toLowerCase().includes(tok))
          if (tsQuery && !candidateBlobs.has(file.blob_sha) && !pathMatch) continue
          const gKey = `${pointer.repo}\u0000${file.path}\u0000${file.blob_sha}`
          let entry = grouped.get(gKey)
          if (!entry) {
            entry = { repo: pointer.repo, path: file.path, blobSha: file.blob_sha, refs: [] }
            grouped.set(gKey, entry)
          }
          if (!candidateBlobs.has(file.blob_sha)) missingShas.add(file.blob_sha)
          entry.refs.push({
            refKind: pointer.refKind,
            refName: pointer.refName,
            sha: pointer.sha,
            ...(pointer.versionTag ? { versionTag: pointer.versionTag } : {}),
            ...(pointer.deployedAt ? { deployedAt: pointer.deployedAt } : {}),
          })
        }
      }

      if (missingShas.size > 0) {
        const extra: { blob_sha: string; content: string }[] = await sql`
          SELECT blob_sha, content FROM ${t.repoCodeBlobs}
          WHERE blob_sha = ANY(${[...missingShas]}::text[])`
        for (const r of extra) candidateBlobs.set(r.blob_sha, r.content)
      }

      const hits: RepoCodeSearchHit[] = []
      for (const entry of grouped.values()) {
        const content = candidateBlobs.get(entry.blobSha)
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
      const { sql, t } = await db()
      return sql.begin(async (tx) => {
        await tx`
          DELETE FROM ${t.repoSnapshotPackages} k
          WHERE NOT EXISTS (
            SELECT 1 FROM ${t.repoRefPointers} p
            WHERE p.repo = k.repo AND p.sha = k.sha
          )`
        await tx`
          DELETE FROM ${t.repoSnapshotFiles} f
          WHERE NOT EXISTS (
            SELECT 1 FROM ${t.repoRefPointers} p
            WHERE p.repo = f.repo AND p.sha = f.sha
          )`
        const snapRows: { repo: string }[] = await tx`
          DELETE FROM ${t.repoSnapshots} s
          WHERE NOT EXISTS (
            SELECT 1 FROM ${t.repoRefPointers} p
            WHERE p.repo = s.repo AND p.sha = s.sha
          )
          RETURNING repo`
        const blobRows: { blob_sha: string }[] = await tx`
          DELETE FROM ${t.repoCodeBlobs} b
          WHERE NOT EXISTS (
            SELECT 1 FROM ${t.repoSnapshotFiles} f
            WHERE f.blob_sha = b.blob_sha
          )
          RETURNING blob_sha`
        return { snapshotsDeleted: snapRows.length, blobsDeleted: blobRows.length }
      })
    },

    async removeRepo(repo) {
      const { sql, t } = await db()
      await sql.begin(async (tx) => {
        await tx`DELETE FROM ${t.repoRefPointers} WHERE repo = ${repo}`
        await tx`DELETE FROM ${t.repoSnapshotPackages} WHERE repo = ${repo}`
        await tx`DELETE FROM ${t.repoSnapshotFiles} WHERE repo = ${repo}`
        await tx`DELETE FROM ${t.repoSnapshots} WHERE repo = ${repo}`
      })
    },
  }
}
