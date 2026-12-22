import { diffApi, renderDiff } from '@holtkeeper/api-surface'
import { diffDependencies } from '@holtkeeper/dep-diff'
import type { DiffFile, GitForge, RepoRef } from '@holtkeeper/forge'
import { libraryApi, libraryDocs, resolveLibrary } from '@holtkeeper/libraries'
import { type QaDependencyUpgrade, cleanTitle } from '@holtkeeper/qa'
import type { LibraryEcosystem } from '@holtkeeper/store'
import { narrowImpact, packageUsage, renderImpact, renderPackageUsage } from '@holtkeeper/usages'

import type { ApiCatalog } from '../api-surface/catalog.ts'
import {
  type UsageIndex,
  impactOf,
  impactOfChanges,
  impactOfGoChanges,
} from '../api-surface/usages.ts'
import { type ServerDeps, repoKey } from '../context.ts'

const MANIFEST_OR_LOCK =
  /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|go\.mod|go\.sum)$/u

const MAX_UPGRADES = 8
const TAG_SCAN_LIMIT = 200
const LIB_COMMIT_LIMIT = 25

/** One change diff whose dependency upgrades should be inspected. */
export interface ChangeWithRefs {
  repo: RepoRef
  baseSha?: string
  headSha: string
  files: readonly DiffFile[]
}

const cleanVersion = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/^[~^=<>v\s]+/u, '')
  return /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(trimmed) ? trimmed : undefined
}

function matchVersionTag(
  tags: readonly { name: string; sha: string }[],
  pkgName: string,
  version: string,
): { name: string; sha: string } | undefined {
  const shortName = pkgName.includes('/') ? (pkgName.split('/').at(-1) ?? pkgName) : pkgName
  const candidates = new Set([
    version,
    `v${version}`,
    `${pkgName}@${version}`,
    `${pkgName}@v${version}`,
    `${shortName}@${version}`,
    `${shortName}@v${version}`,
    `${shortName}-v${version}`,
  ])
  return tags.find((tag) => candidates.has(tag.name))
}

async function readInternalTagChanges(
  forge: GitForge | undefined,
  libRepo: RepoRef,
  pkgName: string,
  fromVersion: string,
  toVersion: string,
): Promise<string | undefined> {
  if (!forge?.listTags || !forge.listCommits) return undefined
  try {
    const tags = await forge.listTags(libRepo.path, { limit: TAG_SCAN_LIMIT })
    const fromTag = matchVersionTag(tags, pkgName, fromVersion)
    const toTag = matchVersionTag(tags, pkgName, toVersion)
    if (!fromTag || !toTag || fromTag.sha === toTag.sha) return undefined
    const commits = await forge.listCommits(libRepo.path, {
      ref: toTag.sha,
      since: fromTag.sha,
      limit: LIB_COMMIT_LIMIT,
    })
    if (!commits.length) return undefined
    return commits
      .filter((c) => !/^Merge (?:branch|remote-tracking)/u.test(c.title))
      .slice(0, 15)
      .map((c) => `- ${cleanTitle(c.title) || c.title}`)
      .join('\n')
  } catch {
    return undefined
  }
}

/**
 * Extracts direct dependency upgrades across `items` and enriches each with what changed inside
 * the library between versions, its public API diff and how the consuming repository uses it.
 */
export async function analyzeChangeDependencies(
  deps: Pick<ServerDeps, 'config' | 'store' | 'artifacts'>,
  shared: { catalog: ApiCatalog; usages: UsageIndex },
  items: readonly ChangeWithRefs[],
): Promise<QaDependencyUpgrade[]> {
  const forgeOf = (forgeId: string): GitForge | undefined => deps.config.forges[forgeId]?.create()
  const seen = new Map<
    string,
    {
      repo: RepoRef
      name: string
      ecosystem: LibraryEcosystem
      change: 'added' | 'updated' | 'removed'
      field: string
      from?: string
      to?: string
    }
  >()

  for (const item of items) {
    if (!item.baseSha || !item.files.length) continue
    const touchesDeps = item.files.some((f) => MANIFEST_OR_LOCK.test(f.newPath || f.oldPath))
    if (!touchesDeps) continue
    const forge = forgeOf(item.repo.forge)
    if (!forge) continue
    const baseSha = item.baseSha
    const headSha = item.headSha
    // oxlint-disable-next-line no-await-in-loop -- lockfile reads are bounded per change
    const depDiff = await diffDependencies({
      files: item.files,
      read: (path, side) =>
        forge
          .readFile(item.repo.path, path, side === 'from' ? baseSha : headSha)
          .catch(() => undefined),
      maxRoots: 6,
    })
    for (const root of depDiff.roots) {
      const ecosystem: LibraryEcosystem = root.ecosystem === 'go' ? 'Go' : 'npm'
      for (const direct of root.direct) {
        const from = direct.from?.version ?? cleanVersion(direct.from?.range)
        const to = direct.to?.version ?? cleanVersion(direct.to?.range)
        const key = `${repoKey(item.repo)}:${ecosystem}:${direct.name}`
        if (!seen.has(key)) {
          seen.set(key, {
            repo: item.repo,
            name: direct.name,
            ecosystem,
            change: direct.change,
            field: direct.field,
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
          })
        }
      }
    }
  }

  const candidates = [...seen.values()].slice(0, MAX_UPGRADES)
  if (!candidates.length) return []

  const libStore = deps.store.libraries
  const docs =
    libStore && deps.artifacts
      ? libraryDocs({ store: libStore, artifacts: deps.artifacts })
      : undefined
  const extApi =
    libStore && deps.artifacts
      ? libraryApi({ store: libStore, artifacts: deps.artifacts })
      : undefined

  const results: QaDependencyUpgrade[] = []
  for (const entry of candidates) {
    const consumerKey = repoKey(entry.repo)
    // oxlint-disable-next-line no-await-in-loop -- sequential enrichment keeps store & forge reads bounded
    const own = await shared.catalog.resolve(() => true, entry.name)
    // oxlint-disable-next-line no-await-in-loop
    const consumerUsageEntries = await shared.usages.entries((r) => repoKey(r) === consumerKey)
    const usageSummary = packageUsage(consumerUsageEntries, entry.name)
    const usedInProject =
      usageSummary.repos.length > 0
        ? renderPackageUsage(usageSummary, { originLabel: () => entry.repo.path })
        : undefined

    if (own) {
      const sourceRepo = own.record.repo
      let libraryChanges: string | undefined
      let apiDiff: string | undefined
      let projectImpact: string | undefined

      if (entry.from && entry.to && entry.from !== entry.to) {
        // oxlint-disable-next-line no-await-in-loop
        libraryChanges = await readInternalTagChanges(
          forgeOf(sourceRepo.forge),
          sourceRepo,
          entry.name,
          entry.from,
          entry.to,
        )
        // oxlint-disable-next-line no-await-in-loop
        const diffRes = await shared.catalog
          .diff(() => true, entry.name, {
            from: entry.from,
            to: entry.to,
            repo: repoKey(sourceRepo),
          })
          .catch(() => undefined)
        if (diffRes && diffRes.diff.changes.length > 0) {
          apiDiff = renderDiff(diffRes.diff)
          // oxlint-disable-next-line no-await-in-loop
          const fullImpact = await impactOf(shared.catalog, shared.usages, () => true, entry.name, {
            from: entry.from,
            to: entry.to,
            repo: repoKey(sourceRepo),
          }).catch(() => undefined)
          if (fullImpact && fullImpact.impact.items.length > 0) {
            const narrowed = narrowImpact(fullImpact.impact, (origin) => origin === consumerKey)
            if (narrowed.impact.items.length > 0) {
              projectImpact = renderImpact(narrowed.impact, () => entry.repo.path)
            }
          }
        }
      }

      results.push({
        repo: entry.repo,
        name: entry.name,
        ecosystem: entry.ecosystem,
        change: entry.change,
        field: entry.field,
        ...(entry.from ? { from: entry.from } : {}),
        ...(entry.to ? { to: entry.to } : {}),
        owner: 'organization',
        sourceRepo,
        ...(libraryChanges ? { libraryChanges } : {}),
        ...(apiDiff ? { apiDiff } : {}),
        ...(projectImpact ? { projectImpact } : {}),
        ...(usedInProject ? { usedInProject } : {}),
      })
      continue
    }

    let libraryChanges: string | undefined
    let apiDiff: string | undefined
    let projectImpact: string | undefined

    if (libStore && entry.from && entry.to && entry.from !== entry.to) {
      // oxlint-disable-next-line no-await-in-loop
      const resolved = await resolveLibrary(libStore, {
        package: entry.name,
        ecosystem: entry.ecosystem,
      }).catch(() => undefined)

      if (resolved?.library && docs) {
        // oxlint-disable-next-line no-await-in-loop
        libraryChanges = await docs
          .changes({
            package: entry.name,
            ecosystem: entry.ecosystem,
            from: entry.from,
            to: entry.to,
          })
          .catch(() => undefined)
      }

      if (resolved?.library && extApi) {
        // oxlint-disable-next-line no-await-in-loop
        const [beforePkgs, afterPkgs] = await Promise.all([
          extApi.get(resolved.ref, entry.from).catch(() => undefined),
          extApi.get(resolved.ref, entry.to).catch(() => undefined),
        ])
        if (beforePkgs && afterPkgs) {
          const diffs = diffApi(beforePkgs, afterPkgs)
          if (diffs.length > 0) {
            apiDiff = diffs.map((d) => renderDiff(d)).join('\n\n')
            // oxlint-disable-next-line no-await-in-loop
            const impact =
              resolved.ref.ecosystem === 'Go'
                ? await impactOfGoChanges(
                    shared.usages,
                    (r) => repoKey(r) === consumerKey,
                    entry.name,
                    {
                      packages: diffs.map((d) => ({
                        name: d.name,
                        before: beforePkgs.find((p) => p.name === d.name),
                        changes: d.changes,
                      })),
                      target: entry.to,
                    },
                  ).catch(() => undefined)
                : await impactOfChanges(
                    shared.usages,
                    (r) => repoKey(r) === consumerKey,
                    entry.name,
                    {
                      before: beforePkgs.find((p) => p.name === entry.name) ?? beforePkgs[0],
                      changes: diffs.flatMap((d) => d.changes),
                      target: entry.to,
                    },
                  ).catch(() => undefined)
            if (impact && impact.items.length > 0) {
              const narrowed = narrowImpact(impact, (origin) => origin === consumerKey)
              if (narrowed.impact.items.length > 0) {
                projectImpact = renderImpact(narrowed.impact, () => entry.repo.path)
              }
            }
          }
        }
      }
    }

    results.push({
      repo: entry.repo,
      name: entry.name,
      ecosystem: entry.ecosystem,
      change: entry.change,
      field: entry.field,
      ...(entry.from ? { from: entry.from } : {}),
      ...(entry.to ? { to: entry.to } : {}),
      owner: 'third-party',
      ...(libraryChanges ? { libraryChanges } : {}),
      ...(apiDiff ? { apiDiff } : {}),
      ...(projectImpact ? { projectImpact } : {}),
      ...(usedInProject ? { usedInProject } : {}),
    })
  }

  return results
}
