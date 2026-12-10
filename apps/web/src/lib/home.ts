import { type AiFeature, featureLabel, featureOf } from '@holtkeeper/ai-usage/features'
import type {
  HealthTone,
  HomeAttentionItem,
  HomeAttentionKind,
  HomeDayValue,
  HomeKpi,
  HomeMergeRequest,
  HomeRelease,
  HomeRepoRow,
  HomeSeverity,
  HomeSpend,
  HomeView,
  RepoHealthCellKey,
  RepoReviewSetup,
  RepoHealthStatus,
  RepoSummary,
} from '@holtkeeper/api'

import type { StatusTone } from '../ui/colors.ts'
import type { DotTone } from '../ui/Legend.tsx'
import { plural } from './format.ts'
import { repoKey } from './repo.ts'

/** Needs-attention rows in server order, snoozed ones moved after the rest. */
export const attentionRows = (items: readonly HomeAttentionItem[]): HomeAttentionItem[] => [
  ...items.filter((item) => !item.snoozed),
  ...items.filter((item) => item.snoozed),
]

/** Words per attention kind. */
export const attentionKindLabel: Record<HomeAttentionKind, string> = {
  'job-failures': 'Job failure',
  'budget-blocked': 'AI budget',
  'allowlist-expiring': 'Allowlist',
  'review-suggestions': 'Review suggestions',
  'review-setup': 'Review setup',
  'rules-missing': 'Review rules',
}

/** How Needs attention groups its rows. */
export type AttentionGrouping = 'severity' | 'kind' | 'repo'

/** One group of Needs attention rows. */
export interface AttentionGroup {
  key: string
  label: string
  items: HomeAttentionItem[]
}

const severityOrder: readonly HomeSeverity[] = ['critical', 'high', 'medium', 'low']

const rank = (key: string) => severityOrder.findIndex((severity) => severity === key)

/**
 * Needs-attention rows grouped by severity (worst first), kind or first repository (by path,
 * rows about no repository last). Rows keep `attentionRows` order inside a group; snoozed rows are
 * left out unless `snoozed` is set.
 */
export function groupAttention(
  items: readonly HomeAttentionItem[],
  by: AttentionGrouping,
  snoozed = false,
): AttentionGroup[] {
  const rows = attentionRows(items).filter((item) => snoozed || !item.snoozed)
  const groups = new Map<string, AttentionGroup>()
  for (const item of rows) {
    const first = item.repos[0]?.repo
    const [key, label] =
      by === 'severity'
        ? [item.severity, severityLabel[item.severity]]
        : by === 'kind'
          ? [attentionKindLabel[item.kind], attentionKindLabel[item.kind]]
          : first
            ? [first, first.slice(first.indexOf(':') + 1)]
            : ['', 'No repository']
    const group = groups.get(key) ?? { key, label, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  const list = [...groups.values()]
  if (by === 'severity') return list.toSorted((a, b) => rank(a.key) - rank(b.key))
  if (by === 'repo')
    return list.toSorted(
      (a, b) => Number(!a.key) - Number(!b.key) || a.label.localeCompare(b.label),
    )
  return list
}

/** Dot tone per severity: critical and high are danger, medium warning, low plain. */
export const severityTone: Record<HomeSeverity, StatusTone> = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  low: 'default',
}

/** Words per severity. */
export const severityLabel: Record<HomeSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

/** Dot tone of one health cell. */
export const cellTones: Record<HealthTone, DotTone> = {
  bad: 'danger',
  warn: 'warning',
  info: 'info',
  ok: 'success',
  none: 'none',
}

/** Tag tone of a health tone. */
export const healthTagTone: Record<HealthTone, StatusTone> = {
  ok: 'success',
  warn: 'warning',
  bad: 'danger',
  info: 'info',
  none: 'default',
}

/** Health cells in table order, with their column names. */
export const healthCells: readonly { key: RepoHealthCellKey; label: string }[] = [
  { key: 'security', label: 'Security' },
  { key: 'licenses', label: 'Licenses' },
  { key: 'review', label: 'Review' },
]

/** The review state tag of a repository card, with its tone. */
export const reviewStateTag: Record<RepoReviewSetup['state'], { label: string; tone: StatusTone }> =
  {
    ready: { label: 'Reviewing', tone: 'success' },
    off: { label: 'Review off', tone: 'default' },
    incomplete: { label: 'Not set up', tone: 'warning' },
  }

/** Health statuses worst first, the order of the ranking. */
const healthOrder: readonly RepoHealthStatus[] = ['failing', 'warnings', 'not-analysed', 'healthy']

/** A repository placed in the worst-first ranking. */
export interface RankedRepo {
  summary: RepoSummary
  /** `forge:path` */
  key: string
  /** 10 per `bad` cell plus 1 per `warn` cell; higher is worse. */
  score: number
}

const cellScore: Record<HealthTone, number> = { bad: 10, warn: 1, info: 0, ok: 0, none: 0 }

/**
 * Repositories worst first: by overall health (failing, with warnings, not analysed, healthy),
 * then by the score of their cells, then by `forge:path`.
 */
export function repoHealth(repos: readonly RepoSummary[]): RankedRepo[] {
  return repos
    .map((summary) => ({
      summary,
      key: repoKey(summary.repo),
      score: Object.values(summary.cells).reduce((sum, cell) => sum + cellScore[cell.tone], 0),
    }))
    .toSorted(
      (a, b) =>
        healthOrder.indexOf(a.summary.health) - healthOrder.indexOf(b.summary.health) ||
        b.score - a.score ||
        a.key.localeCompare(b.key),
    )
}

/** One feature on the spend meter, colored on a monochrome scale. */
export interface SpendSegment {
  label: string
  costUsd: number
  runs: number
  color: string
}

const spendShades = [88, 64, 44, 28] as const

const shade = (percent: number) => `color-mix(in oklab, var(--fg) ${percent}%, var(--raise))`

/**
 * The spend meter: spend summed per product feature (`featureOf`), the `top` largest (at most
 * four) darkest first, then the rest and spend no feature claims as one lightest Other segment.
 */
export function spendSegments(spend: Pick<HomeSpend, 'byFeature'>, top = 4): SpendSegment[] {
  const sums = new Map<AiFeature, { costUsd: number; runs: number }>()
  for (const entry of spend.byFeature) {
    const feature = featureOf(entry.feature)
    const sum = sums.get(feature) ?? { costUsd: 0, runs: 0 }
    sum.costUsd += entry.costUsd
    sum.runs += entry.runs
    sums.set(feature, sum)
  }
  const ranked = [...sums]
    .filter(([feature]) => feature !== 'other')
    .toSorted(([, a], [, b]) => b.costUsd - a.costUsd || b.runs - a.runs)
  const count = Math.min(top, spendShades.length)
  const head = ranked.slice(0, count).map(([feature, sum], index) => ({
    label: featureLabel[feature],
    costUsd: sum.costUsd,
    runs: sum.runs,
    color: shade(spendShades[index]!),
  }))
  const rest = [
    ...ranked.slice(count).map(([, sum]) => sum),
    ...(sums.has('other') ? [sums.get('other')!] : []),
  ]
  const restCost = rest.reduce((sum, entry) => sum + entry.costUsd, 0)
  if (restCost <= 0) return head
  return [
    ...head,
    {
      label: featureLabel.other,
      costUsd: restCost,
      runs: rest.reduce((sum, entry) => sum + entry.runs, 0),
      color: shade(14),
    },
  ]
}

/** The Other vulnerabilities bar: open high, medium and low findings. */
export const otherVulnSegments = (
  severities: NonNullable<HomeView['vulnerabilities']>['other']['severities'],
) => [
  { value: severities.high, tone: 'danger' as const, label: 'high' },
  { value: severities.medium, tone: 'warning' as const, label: 'medium' },
  { value: severities.low, tone: 'info' as const, label: 'low' },
]

/** "+2 high since the audits before", "-1 high …", or "No change …"; `undefined` without a delta. */
export function deltaHighText(delta: number | undefined): string | undefined {
  if (delta === undefined) return undefined
  if (delta === 0) return 'No change in high findings since the audits before'
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta)} high since the audits before`
}

/** Repositories worst first, the order before anyone sorts and the tie-break after. */
export const worstFirst = (repos: readonly RepoSummary[]): RepoSummary[] =>
  repoHealth(repos).map((ranked) => ranked.summary)

/** When a snooze made now ends: `days` later, one by default. */
export const snoozeUntil = (now: Date, days = 1): string =>
  new Date(now.getTime() + days * 86_400_000).toISOString()

/** "Good morning" before noon, "Good afternoon" until 18:00, "Good evening" after, in local time. */
export function greeting(at: Date): string {
  const hour = at.getHours()
  if (hour >= 5 && hour < 12) return 'Good morning'
  if (hour >= 12 && hour < 18) return 'Good afternoon'
  return 'Good evening'
}

/** The first word of a display name; `undefined` for a blank one. */
export const firstName = (name: string | undefined): string | undefined =>
  name?.trim().split(/\s+/)[0] || undefined

/** The line under the greeting: open actions, and the caller's merge requests reviewed lately. */
export function homeSummary(open: number, reviewedSinceYesterday?: number): string {
  const actions =
    open === 0
      ? 'Nothing needs you today'
      : `${plural(open, 'thing needs', 'things need')} you today`
  if (!reviewedSinceYesterday) return actions
  return `${actions} · ${reviewedSinceYesterday} of your merge requests ${reviewedSinceYesterday === 1 ? 'was' : 'were'} reviewed since yesterday`
}

/** A week-over-week change in words and the tone it deserves. */
export interface KpiDelta {
  text: string
  tone: StatusTone
}

const signed = (value: number, unit = '') =>
  value === 0 ? 'No change' : `${value > 0 ? '+' : '−'}${Math.abs(value)}${unit}`

/**
 * How `kpi` moved against `previous`: `percent` of the count before (the plain difference when
 * that was zero), `points` of a share, or the plain `count`. Green when it moved the way `better`
 * says, red when the other way; `undefined` without `previous`.
 */
export function kpiDelta(
  kpi: Pick<HomeKpi, 'value' | 'previous'>,
  kind: 'percent' | 'points' | 'count',
  better: 'up' | 'down',
): KpiDelta | undefined {
  if (kpi.previous === undefined) return undefined
  const diff = kpi.value - kpi.previous
  const text =
    kind === 'points'
      ? signed(Math.round(diff * 100), ' pts')
      : kind === 'percent' && kpi.previous > 0
        ? signed(Math.round((diff / kpi.previous) * 100), '%')
        : signed(diff)
  const tone: StatusTone =
    text === 'No change' || diff === 0
      ? 'default'
      : diff > 0 === (better === 'up')
        ? 'success'
        : 'danger'
  return { text, tone }
}

/** A day series as `Sparkline` points, each at noon UTC of its day. */
export const sparkPoints = (series: readonly HomeDayValue[]) =>
  series.map((point) => ({ at: `${point.day}T12:00:00.000Z`, value: point.value }))

const weekdays = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const

/** The weekday initial of a UTC day `YYYY-MM-DD`. */
export const weekdayInitial = (day: string): string =>
  weekdays[new Date(`${day}T00:00:00.000Z`).getUTCDay()]!

/** `6 min`, `1 h 20 min`, `under a minute`. */
export function minutesText(minutes: number): string {
  if (minutes < 1) return 'under a minute'
  const whole = Math.round(minutes)
  if (whole < 60) return `${whole} min`
  const rest = whole % 60
  return rest ? `${Math.floor(whole / 60)} h ${rest} min` : `${whole / 60} h`
}

/** The review mode of a repository row in words, with its tone. */
export function reviewModeTag(review: HomeRepoRow['review']): { label: string; tone: StatusTone } {
  if (review.mode === 'automatic') return { label: 'Automatic', tone: 'success' }
  return review.offer
    ? { label: 'When asked, with offer', tone: 'info' }
    : { label: 'When asked', tone: 'default' }
}

/** The review status tag of one of the caller's merge requests. */
export function mergeRequestTag(item: Pick<HomeMergeRequest, 'status' | 'findings'>): {
  label: string
  tone: StatusTone
} {
  if (item.status === 'reviewing') return { label: 'Reviewing', tone: 'info' }
  if (item.status === 'findings')
    return { label: plural(item.findings, 'finding'), tone: 'warning' }
  return { label: 'Clean', tone: 'success' }
}

/** Tag tone of a version bump: major is danger, minor accent, the rest plain. */
export const bumpTone = (bump: string | undefined): StatusTone =>
  bump === 'major' ? 'danger' : bump === 'minor' ? 'accent' : 'default'

/** "14 changes", "200+ changes", "Release MR open" without changes. */
export function releaseChanges(release: Pick<HomeRelease, 'changes' | 'capped'>): string {
  if (!release.changes) return 'Release MR open'
  return release.capped ? `${release.changes}+ changes` : plural(release.changes, 'change')
}

/** Open findings per severity for the vulnerabilities chart, worst first. */
export function severitySlices(vulns: NonNullable<HomeView['vulnerabilities']>) {
  return [
    { label: 'Critical', value: vulns.critical.findings, color: 'var(--sev-critical)' },
    { label: 'High', value: vulns.other.severities.high, color: 'var(--sev-high)' },
    { label: 'Medium', value: vulns.other.severities.medium, color: 'var(--sev-medium)' },
    { label: 'Low', value: vulns.other.severities.low, color: 'var(--sev-low)' },
  ]
}
