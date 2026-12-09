import type { Action, Principal, RepoTarget } from '@holtkeeper/access'
import { metricsOf } from '@holtkeeper/analyzer'
import { auditAnalysis } from '@holtkeeper/analyzers'
import type {
  HealthTone,
  ReleaseCard,
  RepoFreshness,
  RepoHealthCell,
  RepoHealthCellKey,
  RepoHealthCells,
  RepoHealthStatus,
  SecuritySummary,
} from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { licensesAnalysis } from '@holtkeeper/licenses'
import { repoAnalyzersKey, resolveRepoAnalyzers, settingCascades } from '@holtkeeper/settings'
import type { AnalysisHead, Job, SettingEntry } from '@holtkeeper/store'

import { latestHeadsWithMetrics } from './analyses.ts'
import { type ServerDeps, repoKey } from './context.ts'
import { OFF_FALLBACK } from './repo-analyzers.ts'
import { canSee } from './visibility.ts'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** A newest record older than this does not count as current. */
export const STALE_ANALYSIS_DAYS = 14
/** Jobs that ended this long ago or less count for the jobs cell. */
const JOBS_WINDOW_MS = DAY_MS

/** The permission each cell needs on the repository. */
const cellActions: Record<RepoHealthCellKey, Action> = {
  security: 'audits:read',
  jobs: 'analyses:read',
  licenses: 'analyses:read',
  release: 'releases:read',
}

/** The analyzer kind each cell judges, for cells that judge one analyzer's records. */
const cellAnalyzers: Partial<Record<RepoHealthCellKey, string>> = {
  security: 'audit',
  licenses: 'licenses',
}

const cellOrder: RepoHealthCellKey[] = ['security', 'jobs', 'licenses', 'release']

/** A repository's health over the cells the caller may read. */
export interface RepoHealth {
  health: RepoHealthStatus
  cells: RepoHealthCells
  /** Absent when the caller may not read analyses. */
  freshness?: RepoFreshness
  lastAnalysedAt?: string
}

/**
 * Everything health is classified from, read once per request: every setting entry, the newest
 * main-line record head per repository and kind (metrics filled in at read time for records stored
 * without), recent jobs newest first and the stored release cards.
 */
export interface HealthSources {
  now: Date
  settings: readonly SettingEntry[]
  heads: readonly AnalysisHead[]
  jobs: readonly Job[]
  releases: readonly ReleaseCard[]
}

/** Which of the cell permissions the caller holds on one repository. */
export type HealthAccess = (action: Action) => boolean

/** `HealthAccess` of `principal` on `repo`. */
export const principalHealthAccess =
  (principal: Principal, repo: RepoTarget): HealthAccess =>
  (action) =>
    canSee(principal, action, repo)

const cell = (value: string, sub: string, tone: HealthTone): RepoHealthCell => ({
  value,
  sub,
  tone,
})

const noRecord = () => cell('—', 'no record', 'none')

/** The neutral cell of an analyzer `repo.analyzers` turns off. */
const offCell = (reason: string | undefined) => cell('Off', reason ?? OFF_FALLBACK, 'none')

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

const shortAge = (from: string, now: Date) => {
  const hours = Math.max(0, now.getTime() - Date.parse(from)) / HOUR_MS
  if (hours < 1) return 'now'
  if (hours < 24) return `${Math.floor(hours)}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  if (days < 60) return `${Math.floor(days / 7)}w`
  if (days < 365) return `${Math.floor(days / 30)}mo`
  return `${Math.floor(days / 365)}y`
}

/** The newest analysis head older than `STALE_ANALYSIS_DAYS` at `now`. */
export const isStale = (head: Pick<AnalysisHead, 'createdAt'>, now: Date) =>
  now.getTime() - Date.parse(head.createdAt) > STALE_ANALYSIS_DAYS * DAY_MS

/**
 * The headline numbers of an `audit` head from its metrics; `undefined` without a head or when its
 * metrics carry no severity counts.
 */
export function securitySummary(head: AnalysisHead | undefined): SecuritySummary | undefined {
  const metrics = head && metricsOf(auditAnalysis, head)
  if (!head || !metrics?.severities) return undefined
  const { critical, high, medium, low, unknown } = metrics.severities
  return {
    analysisId: head.id,
    createdAt: head.createdAt,
    severities: { critical, high, medium, low, unknown },
    active: critical + high + medium + low + unknown,
    ignored: metrics.ignored ?? 0,
    expiredAllowlist: metrics.expired ?? 0,
  }
}

function securityCell(head: AnalysisHead | undefined): RepoHealthCell {
  const metrics = head && metricsOf(auditAnalysis, head)
  if (!metrics?.severities) return head ? cell('—', 'no counts', 'none') : noRecord()
  const { critical, high, medium, low, unknown } = metrics.severities
  const ignored = metrics.ignored ?? 0
  const allowlisted = ignored ? [`${ignored} allowlisted`] : []
  if (critical)
    return cell(
      `${critical} critical`,
      [...(high ? [`${high} high`] : []), ...allowlisted].join(' · '),
      'bad',
    )
  if (high) return cell(`${high} high`, allowlisted.join(' · '), 'bad')
  if (metrics.expired)
    return cell('Allowlist expired', plural(metrics.expired, 'entry', 'entries'), 'warn')
  if (medium) return cell(`${medium} medium`, low + unknown ? `${low + unknown} lower` : '', 'warn')
  if (low) return cell(`${low} low`, allowlisted.join(' · '), 'warn')
  if (unknown) return cell(`${unknown} unrated`, allowlisted.join(' · '), 'warn')
  return cell('None', ignored ? `${ignored} allowlisted` : '0 findings', 'ok')
}

function jobsCell(jobs: readonly Job[], now: Date): RepoHealthCell {
  if (!jobs.length) return cell('No jobs', '', 'none')
  const active = jobs.filter((job) => job.status === 'running' || job.status === 'queued')
  const latest = new Map<string, Job>()
  for (const job of jobs) {
    const ended = job.finishedAt ?? job.createdAt
    if (now.getTime() - Date.parse(ended) > JOBS_WINDOW_MS) continue
    if (!latest.has(job.analyzer)) latest.set(job.analyzer, job)
  }
  const ended = [...latest.values()]
  const failed = ended.filter((job) => job.status === 'failed').length
  if (failed) return cell(`${failed} failed`, 'last 24 hours', 'bad')
  const blocked = ended.filter((job) => job.status === 'blocked').length
  if (blocked) return cell(`${blocked} blocked`, 'AI budget', 'warn')
  if (active.some((job) => job.status === 'running'))
    return cell('Running', plural(active.length, 'job'), 'info')
  if (active.length) return cell('Queued', plural(active.length, 'job'), 'info')
  return cell('OK', '', 'ok')
}

function licensesCell(head: AnalysisHead | undefined): RepoHealthCell {
  if (!head) return noRecord()
  const metrics = metricsOf(licensesAnalysis, head)
  if (!metrics?.verdicts) return cell('—', 'no counts', 'none')
  const { denied, unknown, unlisted } = metrics.verdicts
  if (denied)
    return cell(`${denied} denied`, plural(metrics.violations ?? denied, 'violation'), 'bad')
  if (metrics.violations) return cell(plural(metrics.violations, 'violation'), '', 'bad')
  if (unknown + unlisted) return cell(`${unknown + unlisted} to review`, '', 'warn')
  if (metrics.missingProjectLicense) return cell('No license file', '', 'warn')
  return cell('OK', plural(metrics.packages ?? 0, 'package'), 'ok')
}

function releaseCell(card: ReleaseCard | undefined, now: Date): RepoHealthCell {
  if (!card) return cell('Off', 'not set up', 'none')
  if (card.error !== undefined) return cell('Unknown', 'reading failed', 'warn')
  const failed = card.deploy?.environments.find((env) => env.status === 'failed')
  if (failed && card.deploy)
    return cell('Deploy failed', `${card.deploy.tag} · ${failed.name}`, 'bad')
  if (card.stage === 'awaiting-version')
    return cell('Waiting', card.next ? `version ${card.next}` : 'for a version', 'warn')
  if (card.stage === 'proposed') return cell('Candidate', card.next ?? 'open', 'info')
  if (card.stage === 'candidate')
    return cell(
      'Unreleased',
      card.next
        ? [card.latest?.tag, card.next].filter(Boolean).join(' → ')
        : `${plural(card.unreleased, 'unreleased commit')}${card.unreleasedCapped ? '+' : ''}`,
      'info',
    )
  if (card.unreleased > 0)
    return cell(
      'Waiting',
      `${plural(card.unreleased, 'commit')}${card.unreleasedCapped ? '+' : ''} unreleased`,
      'warn',
    )
  const { latest } = card
  if (!latest) return cell('Released', '', 'ok')
  return cell(
    'Released',
    latest.date ? `${latest.tag} · ${shortAge(latest.date, now)}` : latest.tag,
    'ok',
  )
}

/** Overall state of `cells`, as `RepoHealthStatus` defines it. */
export function healthOf(cells: RepoHealthCells): RepoHealthStatus {
  const tones = Object.values(cells).map((entry) => entry.tone)
  if (tones.includes('bad')) return 'failing'
  if (tones.includes('warn')) return 'warnings'
  if (tones.every((tone) => tone === 'none')) return 'not-analysed'
  return 'healthy'
}

/** The analyzer options a repository's cells are judged by, from its settings cascade. */
function judgedBy(settings: readonly SettingEntry[], repo: RepoTarget) {
  const cascades = settingCascades(settings, repo)
  const analyzers = resolveRepoAnalyzers(cascades.get(repoAnalyzersKey) ?? [], repo)
  return {
    off: new Set(analyzers.off),
    ...(analyzers.reason !== undefined && { offReason: analyzers.reason }),
  }
}

/** Indexes sources by repository, so classifying many repositories reads each list once. */
export function indexSources(sources: HealthSources) {
  const heads = new Map<string, Map<string, AnalysisHead>>()
  for (const head of sources.heads) {
    const kinds = heads.get(repoKey(head.repo)) ?? new Map<string, AnalysisHead>()
    if (!kinds.has(head.kind)) kinds.set(head.kind, head)
    heads.set(repoKey(head.repo), kinds)
  }
  const jobs = new Map<string, Job[]>()
  for (const job of sources.jobs)
    if (job.group === undefined)
      jobs.set(repoKey(job.repo), [...(jobs.get(repoKey(job.repo)) ?? []), job])
  const releases = new Map(sources.releases.map((card) => [repoKey(card.repo), card]))
  return { sources, heads, jobs, releases }
}

/** Sources indexed by `indexSources`. */
type IndexedSources = ReturnType<typeof indexSources>

/**
 * Health of `repo`: the cells `access` allows (others are left out), the overall state over those
 * cells, and freshness and the last analysis time when `access` allows `analyses:read`. Thresholds
 * are this module's. A cell whose analyzer `repo.analyzers` turns off is a neutral `Off` with the
 * reason, and that analyzer's records are left out of freshness.
 */
export function repoHealth(
  indexed: IndexedSources,
  repo: RepoTarget,
  access: HealthAccess,
): RepoHealth {
  const { sources } = indexed
  const key = repoKey(repo)
  const heads = indexed.heads.get(key) ?? new Map<string, AnalysisHead>()
  let judged: ReturnType<typeof judgedBy> | undefined
  const options = () => (judged ??= judgedBy(sources.settings, repo))
  const build: Record<RepoHealthCellKey, () => RepoHealthCell> = {
    security: () => securityCell(heads.get('audit')),
    jobs: () => jobsCell(indexed.jobs.get(key) ?? [], sources.now),
    licenses: () => licensesCell(heads.get('licenses')),
    release: () => releaseCell(indexed.releases.get(key), sources.now),
  }
  const allowed = new Map<Action, boolean>()
  const may = (action: Action) => {
    if (!allowed.has(action)) allowed.set(action, access(action))
    return allowed.get(action) === true
  }
  const cells: RepoHealthCells = {}
  const off = (name: RepoHealthCellKey) => {
    const kind = cellAnalyzers[name]
    return kind !== undefined && options().off.has(kind)
  }
  for (const name of cellOrder)
    if (may(cellActions[name]))
      cells[name] = off(name) ? offCell(options().offReason) : build[name]()
  const health = healthOf(cells)
  if (!may('analyses:read')) return { health, cells }
  const list = [...heads.values()]
  const lastAnalysedAt = list
    .map((head) => head.createdAt)
    .toSorted()
    .at(-1)
  const tracked = list.filter((head) => !options().off.has(head.kind))
  return {
    health,
    cells,
    freshness: {
      current: tracked.filter((head) => !isStale(head, sources.now)).length,
      total: tracked.length,
    },
    ...(lastAnalysedAt && { lastAnalysedAt }),
  }
}

/** Jobs read for the jobs cell. */
const JOBS_READ = 500

/**
 * Reads `HealthSources` once per request: every setting entry, the newest main-line heads (of
 * `repo` when given) with read-time metrics, the newest jobs of `jobRepos` (none when it is an
 * empty list, all when absent) and the cards `releases` gives (none without it). Heads of kinds `known` rejects are left out.
 */
export async function readHealthSources(
  deps: Pick<ServerDeps, 'store' | 'analyses' | 'now'>,
  options: {
    /** Only heads of this repository. */
    repo?: RepoRef
    jobRepos?: RepoRef[]
    releases?: () => Promise<ReleaseCard[]>
    known?: (kind: string) => boolean
  } = {},
): Promise<HealthSources> {
  const { store } = deps
  const kinds = new Map(deps.analyses.map((kind) => [kind.kind, kind]))
  const [settings, heads, jobs, releases] = await Promise.all([
    store.settings.list(),
    latestHeadsWithMetrics(store.analyses, kinds, options.repo ? { repo: options.repo } : {}),
    options.jobRepos?.length === 0
      ? []
      : store.jobs.list({ ...(options.jobRepos && { repos: options.jobRepos }), limit: JOBS_READ }),
    options.releases ? options.releases() : [],
  ])
  const known = options.known ?? (() => true)
  return {
    now: deps.now(),
    settings,
    heads: heads.filter((head) => known(head.kind)),
    jobs,
    releases,
  }
}
