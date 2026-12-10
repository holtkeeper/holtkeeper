import type { Action, Principal } from '@holtkeeper/access'
import { metricsOf } from '@holtkeeper/analyzer'
import { auditAnalysis } from '@holtkeeper/analyzers'
import type {
  HealthTone,
  RepoHealthCell,
  RepoHealthCellKey,
  RepoHealthCells,
  RepoHealthStatus,
  RepoReviewSetup,
  SecuritySummary,
} from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { licensesAnalysis } from '@holtkeeper/licenses'
import { repoAnalyzersKey, resolveRepoAnalyzers, settingCascades } from '@holtkeeper/settings'
import type { AnalysisHead, SettingEntry } from '@holtkeeper/store'

import { latestHeadsWithMetrics } from './analyses.ts'
import { type ServerDeps, repoKey } from './context.ts'
import { OFF_FALLBACK } from './repo-analyzers.ts'
import { canSee } from './visibility.ts'

/** The permission each cell needs on the repository; `review` needs none beyond listing it. */
const cellActions: Record<RepoHealthCellKey, Action | undefined> = {
  security: 'audits:read',
  licenses: 'analyses:read',
  review: undefined,
}

/** The analyzer kind each cell judges, for cells that judge one analyzer's records. */
const cellAnalyzers: Partial<Record<RepoHealthCellKey, string>> = {
  security: 'audit',
  licenses: 'licenses',
}

const cellOrder: RepoHealthCellKey[] = ['security', 'licenses', 'review']

/** A repository's health over the cells the caller may read. */
export interface RepoHealth {
  health: RepoHealthStatus
  cells: RepoHealthCells
  /** Absent when the caller may not read analyses. */
  lastAnalysedAt?: string
}

/**
 * Everything health is classified from, read once per request: every setting entry and the
 * newest main-line record head per repository and kind (metrics filled in at read time for records
 * stored without).
 */
export interface HealthSources {
  now: Date
  settings: readonly SettingEntry[]
  heads: readonly AnalysisHead[]
}

/** Which of the cell permissions the caller holds on one repository. */
export type HealthAccess = (action: Action) => boolean

/** `HealthAccess` of `principal` on `repo`. */
export const principalHealthAccess =
  (principal: Principal, repo: RepoRef): HealthAccess =>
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

const reviewCells: Record<RepoReviewSetup['state'], RepoHealthCell> = {
  ready: cell('Reviewing', 'automatic', 'ok'),
  off: cell('Review off', 'offered on new MRs', 'none'),
  incomplete: cell('Not set up', '', 'warn'),
}

const missingText: Record<RepoReviewSetup['missing'][number], string> = {
  bot: 'bot not a member',
  webhook: 'no webhook',
  automatic: 'automatic review off',
}

function reviewCell(setup: RepoReviewSetup | undefined): RepoHealthCell {
  if (!setup) return cell('—', 'not checked', 'none')
  const base = reviewCells[setup.state]
  if (setup.state === 'off' && setup.offer === false) return { ...base, sub: 'only when asked' }
  return setup.state === 'incomplete'
    ? { ...base, sub: setup.missing.map((part) => missingText[part]).join(' · ') }
    : base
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
function judgedBy(settings: readonly SettingEntry[], repo: RepoRef) {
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
  return { sources, heads }
}

/** Sources indexed by `indexSources`. */
type IndexedSources = ReturnType<typeof indexSources>

/**
 * Health of `repo`: the cells `access` allows (others are left out; the review cell from `review`
 * is always there and only an incomplete setup moves the overall state, to `warnings`), the
 * overall state over those cells, and the last analysis time when `access`
 * allows `analyses:read`. Thresholds are this module's. A cell whose analyzer `repo.analyzers`
 * turns off is a neutral `Off` with the reason.
 */
export function repoHealth(
  indexed: IndexedSources,
  repo: RepoRef,
  access: HealthAccess,
  review?: RepoReviewSetup,
): RepoHealth {
  const { sources } = indexed
  const key = repoKey(repo)
  const heads = indexed.heads.get(key) ?? new Map<string, AnalysisHead>()
  let judged: ReturnType<typeof judgedBy> | undefined
  const options = () => (judged ??= judgedBy(sources.settings, repo))
  const build: Record<RepoHealthCellKey, () => RepoHealthCell> = {
    security: () => securityCell(heads.get('audit')),
    licenses: () => licensesCell(heads.get('licenses')),
    review: () => reviewCell(review),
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
  for (const name of cellOrder) {
    const action = cellActions[name]
    if (action === undefined || may(action))
      cells[name] = off(name) ? offCell(options().offReason) : build[name]()
  }
  const { review: reviewed, ...analysed } = cells
  const base = healthOf(analysed)
  const health = reviewed?.tone === 'warn' && base !== 'failing' ? 'warnings' : base
  if (!may('analyses:read')) return { health, cells }
  const lastAnalysedAt = [...heads.values()]
    .map((head) => head.createdAt)
    .toSorted()
    .at(-1)
  return { health, cells, ...(lastAnalysedAt && { lastAnalysedAt }) }
}

/**
 * Reads `HealthSources` once per request: every setting entry and the newest main-line heads (of
 * `repo` when given) with read-time metrics. Heads of kinds `known` rejects are left out.
 */
export async function readHealthSources(
  deps: Pick<ServerDeps, 'store' | 'analyses' | 'now'>,
  options: {
    /** Only heads of this repository. */
    repo?: RepoRef
    known?: (kind: string) => boolean
  } = {},
): Promise<HealthSources> {
  const { store } = deps
  const kinds = new Map(deps.analyses.map((kind) => [kind.kind, kind]))
  const [settings, heads] = await Promise.all([
    store.settings.list(),
    latestHeadsWithMetrics(store.analyses, kinds, options.repo ? { repo: options.repo } : {}),
  ])
  const known = options.known ?? (() => true)
  return { now: deps.now(), settings, heads: heads.filter((head) => known(head.kind)) }
}
