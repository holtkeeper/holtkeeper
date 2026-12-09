import type { RepoRef } from '@holtkeeper/forge'
import {
  type LatestVersions,
  isGoModuleName,
  majorsBehind,
  resolveLibrary,
  sameVersion,
} from '@holtkeeper/libraries'
import { evaluatePackages } from '@holtkeeper/licenses'
import type {
  AnalysisStore,
  LibraryEcosystem,
  LibraryStore,
  LibraryVersionRecord,
} from '@holtkeeper/store'

import type { ApiCatalog, RepoFilter } from '../api-surface/catalog.ts'
import type { UsageIndex } from '../api-surface/usages.ts'
import {
  advisoriesByLibrary,
  groupUses,
  libraryKeyOf,
  licenseSightings,
  licensesOf,
  newestAuditFindings,
} from '../dependencies.ts'
import { fleetLibraryUses } from '../libraries.ts'
import { type KnowledgeToolsContext, searchKnowledge } from './knowledge.ts'

/** What `evaluateDependency` reads, limited to what one caller may see. */
export interface DependencyContext {
  analyses: AnalysisStore
  catalog: ApiCatalog
  usages: UsageIndex
  canRead: RepoFilter
  /** Repositories whose analyzer results (licenses) the caller may read. */
  canReadAnalyses: RepoFilter
  /** Repositories whose audits the caller may read. */
  canReadAudits: RepoFilter
  /** Repositories whose audit `repo.analyzers` turns off; their audits are left out. */
  auditOff?: () => Promise<RepoFilter>
  knowledge: KnowledgeToolsContext
  libraries?: Pick<LibraryStore, 'getLibrary' | 'listVersions'>
  /** The owner teams of a repository, named on every user. */
  ownerOf?: (repo: RepoRef) => string[]
  /** Latest registry versions, the source of "behind". */
  latest?: Pick<LatestVersions, 'all'>
}

export interface DependencyQuery {
  package: string
  ecosystem?: LibraryEcosystem | undefined
  version?: string | undefined
  /** The repository the dependency would be added to or upgraded in, as `forge:path`. */
  repo?: string | undefined
}

interface Resolved {
  package: string
  ecosystem: LibraryEcosystem
  version: string
  repo: string
}

const repoKey = (repo: { forge: string; path: string }) => `${repo.forge}:${repo.path}`
const code = (value: string) => `\`${value}\``

const kb = (bytes: number) =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(2)} MB` : `${(bytes / 1000).toFixed(1)} kB`

async function fleetSection(context: DependencyContext, query: Resolved) {
  const lines: string[] = []
  const ref =
    query.ecosystem === 'Go' && context.libraries
      ? (await resolveLibrary(context.libraries, { package: query.package, ecosystem: 'Go' })).ref
      : { ecosystem: query.ecosystem, name: query.package }
  const key = libraryKeyOf(ref)
  const sameGoModule = (module: string | undefined) =>
    module !== undefined && libraryKeyOf({ ecosystem: 'Go', name: module }) === key
  const internal = (await context.catalog.packages(context.canRead, query.package)).filter((pkg) =>
    query.ecosystem === 'Go'
      ? pkg.ecosystem === 'Go' && (pkg.name === query.package || sameGoModule(pkg.module))
      : pkg.ecosystem !== 'Go' && pkg.name === query.package,
  )
  const published = new Map<string, (typeof internal)[number]>()
  for (const pkg of internal) {
    const at = `${repoKey(pkg.repo)}\u0000${pkg.module ?? pkg.name}`
    if (!published.has(at) || pkg.name === query.package) published.set(at, pkg)
  }
  for (const pkg of published.values())
    lines.push(
      `- Published by ${code(repoKey(pkg.repo))}${pkg.version ? ` at ${pkg.version}` : ''}: an internal ${pkg.ecosystem === 'Go' ? `Go ${pkg.name === query.package ? 'package' : `module (${pkg.module})`}` : 'package'}, see package_api.${pkg.removed ? ' **Removed** from its repository: do not add it.' : ''}`,
    )

  const [record, versions, fleet, latest] = await Promise.all([
    context.libraries?.getLibrary(ref),
    context.libraries?.listVersions(ref) ?? [],
    fleetLibraryUses(context.analyses, {
      accept: context.canRead,
      usages: context.usages,
      catalog: context.catalog,
    }),
    context.latest?.all(),
  ])
  const newest =
    (fleet.internal.has(key) ? fleet.defined.get(key) : latest?.get(key)?.latest) ?? record?.latest
  if (record || newest)
    lines.push(
      `- ${record?.description ? `${record.description}. ` : ''}Newest release ${newest ?? 'unknown'}${record?.homepage ? `, ${record.homepage}` : ''}.`,
    )
  const wanted = query.version
    ? versions.find((item) => sameVersion(item.version, query.version))
    : undefined
  if (wanted?.deprecated) lines.push(`- **${query.version} is deprecated:** ${wanted.deprecated}`)
  for (const item of versions.filter((entry) => entry.deprecated && entry !== wanted).slice(0, 3))
    lines.push(`- ${item.version} is deprecated: ${item.deprecated}`)

  const users = new Map<string, string[]>()
  for (const [origin, used] of groupUses(fleet.uses).get(key)?.repos ?? [])
    users.set(origin, [...used])
  const counts = new Map<string, string>()
  for (const entry of await context.usages.entries(context.canRead)) {
    const used = entry.data.packages.find(
      (pkg) =>
        !pkg.local &&
        (pkg.ecosystem ?? 'npm') === query.ecosystem &&
        (query.ecosystem === 'Go' ? sameGoModule(pkg.name) : pkg.name === query.package),
    )
    if (!used) continue
    counts.set(entry.origin, `${used.count} uses in ${used.files} files`)
    if (!users.has(entry.origin))
      users.set(entry.origin, used.versions.length ? used.versions : used.ranges)
  }
  if (users.size) {
    const teams = new Set<string>()
    const rows = [...users]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([origin, used]) => {
        const separator = origin.indexOf(':')
        const owner =
          context.ownerOf?.({
            forge: origin.slice(0, separator),
            path: origin.slice(separator + 1),
          }) ?? []
        for (const team of owner) teams.add(team)
        const behind = newest
          ? Math.max(0, ...used.map((version) => majorsBehind(version, newest)))
          : 0
        const details = [
          used.join(', ') || 'version unknown',
          ...(behind ? [`${behind} major${behind === 1 ? '' : 's'} behind`] : []),
          ...(counts.has(origin) ? [counts.get(origin) ?? ''] : []),
          ...(owner.length ? [`team ${owner.join(', ')}`] : []),
        ]
        return `  - ${code(origin)}${origin === query.repo ? ' (yours)' : ''}: ${details.join('; ')}`
      })
    lines.push(
      `- A direct dependency of ${users.size} repositor${users.size === 1 ? 'y' : 'ies'}${teams.size ? ` of ${teams.size} team${teams.size === 1 ? '' : 's'}` : ''} (the license section also counts repositories that get it through another package):`,
      ...rows.slice(0, 30),
      ...(rows.length > 30
        ? [`  - …and ${rows.length - 30} more; package_usage lists them by team.`]
        : []),
    )
  } else if (!internal.length)
    lines.push(
      '- No repository you can read depends on it directly (the license section below counts every version resolved, also through other packages).',
    )
  return lines
}

async function vulnerabilitySection(context: DependencyContext, query: Resolved) {
  const off = (await context.auditOff?.()) ?? (() => false)
  const findings = await newestAuditFindings(
    context.analyses,
    (repo) => context.canReadAudits(repo) && !off(repo),
  )
  const advisories =
    advisoriesByLibrary(findings).get(
      libraryKeyOf({ ecosystem: query.ecosystem, name: query.package }),
    ) ?? []
  if (!advisories.length)
    return [
      `- No advisory in the newest audits of ${findings.size} repositor${findings.size === 1 ? 'y' : 'ies'} you can read. Audits scan lockfiles, so versions no repository resolves were not checked.`,
    ]
  return advisories.map((advisory) => {
    const mark = advisory.versions.includes(query.version) ? ` **affects ${query.version}**,` : ''
    return `- ${advisory.severity} ${code(advisory.id)} ${advisory.summary} —${mark} seen at ${advisory.versions.join(', ')} in ${advisory.repos.map(code).join(', ')}; ${advisory.fixedVersions.length ? `fixed in ${advisory.fixedVersions.join(', ')}` : 'no fix yet'} (${advisory.url})`
  })
}

async function licenseSection(context: DependencyContext, query: Resolved) {
  const { libraries, policies } = await licenseSightings(context.analyses, context.canReadAnalyses)
  const seen =
    libraries.get(libraryKeyOf({ ecosystem: query.ecosystem, name: query.package })) ?? []
  if (!seen.length)
    return [
      '- No license scan of a repository you can read lists it; check the registry before adding it.',
    ]
  const lines = licensesOf(seen).map(
    (item) =>
      `- ${item.version}: ${item.licenses.join(' AND ') || 'unknown'} — ${item.verdicts.map(({ verdict, repos }) => `${verdict} in ${repos.map(code).join(', ')}`).join('; ')}`,
  )
  const inRepo = seen.some(({ origin }) => origin === query.repo)
  const policyOfRepo = policies.get(query.repo)
  const sample = seen.find(({ pkg }) => pkg.version === query.version) ?? seen[0]
  if (query.repo && !inRepo && policyOfRepo && sample) {
    const { name, version, ecosystem, licenses } = sample.pkg
    const [judged] = evaluatePackages(
      [{ name, version, ecosystem, licenses, sources: [] }],
      policyOfRepo,
    )
    if (judged)
      lines.push(
        `- Under the license policy of ${code(query.repo)}: ${judged.verdict}${judged.culprits?.length ? ` (${judged.culprits.join(', ')})` : ''}.`,
      )
  }
  return lines
}

const sizeLine = ({ version, size }: LibraryVersionRecord) =>
  size
    ? `- ${code(version)}: ${[
        ...(size.main === undefined ? [] : [`${kb(size.main)} gzip for the main entry`]),
        `${kb(size.gzip)} gzip of JS and CSS in ${size.entrypointsFound ?? size.entrypoints} entrypoint${(size.entrypointsFound ?? size.entrypoints) === 1 ? '' : 's'}`,
        `${kb(size.unpacked)} unpacked in ${size.files} file${size.files === 1 ? '' : 's'}`,
        `${size.dependencies} dependenc${size.dependencies === 1 ? 'y' : 'ies'}`,
      ].join(', ')}`
    : undefined

async function sizeSection(context: DependencyContext, query: Resolved) {
  if (query.ecosystem !== 'npm' || !context.libraries) return []
  const measured = (
    await context.libraries.listVersions({ ecosystem: 'npm', name: query.package })
  ).filter((item) => item.size)
  const wanted = query.version
    ? measured.find((item) => sameVersion(item.version, query.version))
    : undefined
  const used = measured.find((item) => item.roles.includes('used'))
  const picked = [...new Set([wanted ?? measured[0], used])]
  return picked.flatMap((item) => (item && sizeLine(item)) || [])
}

/**
 * What the organization knows about a dependency before it is added or upgraded, as Markdown:
 * who uses it at which versions, open advisories from the newest audits, licenses with the
 * verdicts of each repository's policy, what the published package weighs and the team rules
 * and learned rules that mention it. Only stored analyses and the library index are read; nothing
 * is fetched from registries.
 */
export async function evaluateDependency(
  context: DependencyContext,
  input: DependencyQuery,
): Promise<string> {
  const query: Resolved = {
    package: input.package,
    ecosystem: input.ecosystem ?? (isGoModuleName(input.package) ? 'Go' : 'npm'),
    version: input.version ?? '',
    repo: input.repo ?? '',
  }
  const [fleet, vulnerabilities, licenses, size, knowledge] = await Promise.all([
    fleetSection(context, query),
    vulnerabilitySection(context, query),
    licenseSection(context, query),
    sizeSection(context, query),
    searchKnowledge(context.knowledge, {
      query: query.package,
      limit: 5,
      ...(query.repo && context.knowledge.repoOf(query.repo) ? { repo: query.repo } : {}),
    }),
  ])
  return [
    `# ${query.package}${query.version ? `@${query.version}` : ''} (${query.ecosystem})`,
    ['## In the organization', ...fleet].join('\n'),
    ['## Vulnerabilities', ...vulnerabilities].join('\n'),
    [
      '## Licenses',
      'Every version a repository resolves, also through another package.',
      ...licenses,
    ].join('\n'),
    ...(size.length
      ? [
          [
            '## Package size',
            'Measured from the published archive: own code only, dependencies not included.',
            ...size,
          ].join('\n'),
        ]
      : []),
    `## Team rules\n\n${knowledge}`,
  ].join('\n\n')
}
