import type { DeployStatus, PipelineState, ReleaseBoardRow, ReleaseCard } from '@holtkeeper/api'

import type { StatusTone } from '../ui/colors.ts'
import type { DotTone } from '../ui/Legend.tsx'
import type { Tick } from '../ui/TickStrip.tsx'
import type { SortValue } from './table-sort.ts'

/**
 * Where a repository stands on the Releases overview, one word per row: what went wrong first,
 * then what waits or runs, then what rests.
 */
export type OverviewState =
  | 'unread'
  | 'deploy-failed'
  | 'awaiting-version'
  | 'proposed'
  | 'candidate'
  | 'deploy-ready'
  | 'deploying'
  | 'released'
  | 'idle'
  | 'external'

/** Every `OverviewState`, most urgent first. */
export const overviewStateOrder: readonly OverviewState[] = [
  'unread',
  'deploy-failed',
  'awaiting-version',
  'proposed',
  'candidate',
  'deploy-ready',
  'deploying',
  'released',
  'idle',
  'external',
]

/** The words and status tone of each `OverviewState`. */
export const overviewStates: Record<OverviewState, { label: string; tone: DotTone }> = {
  unread: { label: 'Could not read the forge', tone: 'danger' },
  'deploy-failed': { label: 'Deploy failed', tone: 'danger' },
  'awaiting-version': { label: 'Waiting for a version', tone: 'warning' },
  proposed: { label: 'Release MR open', tone: 'info' },
  candidate: { label: 'Unreleased changes', tone: 'info' },
  'deploy-ready': { label: 'Manual deploy ready', tone: 'warning' },
  deploying: { label: 'Deploying', tone: 'info' },
  released: { label: 'Released', tone: 'success' },
  idle: { label: 'Nothing to release', tone: 'none' },
  external: { label: 'Released elsewhere', tone: 'none' },
}

const envWith = (row: ReleaseBoardRow, statuses: readonly DeployStatus[]) =>
  row.environments.find((env) => statuses.includes(env.status))

/**
 * The state of a row: a forge error, then a failed deploy, then where its changes wait, then a
 * deploy that is ready or running, else the stage.
 */
export function overviewState(row: ReleaseBoardRow): OverviewState {
  if (row.error) return 'unread'
  if (envWith(row, ['failed'])) return 'deploy-failed'
  if (row.stage === 'awaiting-version') return 'awaiting-version'
  if (row.stage === 'proposed') return 'proposed'
  if (row.stage === 'candidate') return 'candidate'
  if (envWith(row, ['ready'])) return 'deploy-ready'
  if (envWith(row, ['running', 'pending'])) return 'deploying'
  return row.stage
}

/** The state of a row in words, naming the environment of a deploy, e.g. "Deploying to prod". */
export function overviewStateText(row: ReleaseBoardRow): string {
  const state = overviewState(row)
  if (state === 'deploy-failed') return `Deploy to ${envWith(row, ['failed'])?.name} failed`
  if (state === 'deploying') return `Deploying to ${envWith(row, ['running', 'pending'])?.name}`
  return overviewStates[state].label
}

/** The state tag of a row: its words and a `Tag` tone. */
export function overviewTag(row: ReleaseBoardRow): { label: string; tone: StatusTone } {
  const tone = overviewStates[overviewState(row)].tone
  return { label: overviewStateText(row), tone: tone === 'none' ? 'default' : tone }
}

const rank = (row: ReleaseBoardRow) => overviewStateOrder.indexOf(overviewState(row))

/** Default order of the overview: by state, most urgent first, then by path. */
export const byState = <T extends ReleaseCard>(rows: readonly T[]): T[] =>
  rows.toSorted((a, b) => rank(a) - rank(b) || a.repo.path.localeCompare(b.repo.path))

/** Columns of the overview table that sort. */
const overviewSortKeys = ['repo', 'stage', 'latest', 'next', 'unreleased', 'ci'] as const

export type OverviewSortKey = (typeof overviewSortKeys)[number]

const pipelineRank: Record<PipelineState['status'], number> = {
  failed: 0,
  canceled: 1,
  running: 2,
  pending: 3,
  manual: 4,
  skipped: 5,
  success: 6,
}

const sortValues: Record<OverviewSortKey, (row: ReleaseCard) => SortValue> = {
  repo: (row) => row.repo.path,
  stage: (row) => rank(row),
  latest: (row) => (row.latest?.date ? new Date(row.latest.date) : row.latest?.version),
  next: (row) => row.next,
  unreleased: (row) => row.unreleased,
  ci: (row) => {
    const status = row.pipelines.target?.status
    return status ? pipelineRank[status] : undefined
  },
}

/** The value a row sorts by in the column `key`, for `sortRows`. */
export const overviewSortValue = (row: ReleaseCard, key: OverviewSortKey): SortValue =>
  sortValues[key](row)

/** Rows whose path, latest or next version contains `query` (any case); all rows when it is empty. */
export function filterOverview<T extends ReleaseBoardRow>(rows: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...rows]
  return rows.filter((row) =>
    [row.repo.path, row.latest?.tag, row.latest?.version, row.next].some((text) =>
      text?.toLowerCase().includes(needle),
    ),
  )
}

/** Figures of the overview strip over the rows in scope. */
export interface OverviewCounts {
  repos: number
  awaitingVersion: number
  proposed: number
  deploying: number
  deployFailed: number
  unread: number
  unreleased: number
  /** Some row counted at most what the forge returned, so `unreleased` is a lower bound. */
  unreleasedCapped: boolean
}

/** Counts by state and unreleased commits on the targets. */
export function overviewCounts(rows: readonly ReleaseCard[]): OverviewCounts {
  const states = rows.map(overviewState)
  const count = (state: OverviewState) => states.filter((candidate) => candidate === state).length
  return {
    repos: rows.length,
    awaitingVersion: count('awaiting-version'),
    proposed: count('proposed'),
    deploying: count('deploying'),
    deployFailed: count('deploy-failed'),
    unread: count('unread'),
    unreleased: rows.reduce((sum, row) => sum + row.unreleased, 0),
    unreleasedCapped: rows.some((row) => row.unreleasedCapped),
  }
}

/** Above this many environments the table shows them as one `TickStrip` column. */
const maxEnvironmentColumns = 3

/** Environment columns of the overview table. */
export interface EnvironmentColumns {
  /** Every environment name across the rows, in the order they first appear. */
  names: string[]
  /** More than three names: one tick strip column instead of a column per environment. */
  ticks: boolean
}

/** The union of environment names across `rows` and whether they collapse to a tick strip. */
export function environmentColumns(rows: readonly ReleaseBoardRow[]): EnvironmentColumns {
  const names = [...new Set(rows.flatMap((row) => row.environments.map((env) => env.name)))]
  return { names, ticks: names.length > maxEnvironmentColumns }
}

/** The words and tone of a deploy status in an environment cell. */
export const environmentStatus: Record<DeployStatus, { label: string; tone: DotTone }> = {
  'no-pipeline': { label: 'No pipeline', tone: 'none' },
  missing: { label: 'No job', tone: 'none' },
  ready: { label: 'Ready', tone: 'warning' },
  pending: { label: 'Pending', tone: 'info' },
  running: { label: 'Running', tone: 'info' },
  success: { label: 'Deployed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  canceled: { label: 'Canceled', tone: 'warning' },
  skipped: { label: 'Skipped', tone: 'none' },
}

/** Rows that deploy to any of `names`, in their order; all rows when `names` is empty. */
export function withEnvironments<T extends ReleaseBoardRow>(
  rows: readonly T[],
  names: readonly string[],
): T[] {
  if (!names.length) return [...rows]
  return rows.filter((row) => row.environments.some((env) => names.includes(env.name)))
}

/** A deploy status as a `Tag`: its words and tone. */
export function environmentTag(status: DeployStatus): { label: string; tone: StatusTone } {
  const { label, tone } = environmentStatus[status]
  return { label, tone: tone === 'none' ? 'default' : tone }
}

/**
 * One tick per name of `names` for a row: its deploy status there with the version that runs,
 * a neutral tick where the row has no such environment.
 */
export function environmentTicks(row: ReleaseBoardRow, names: readonly string[]): Tick[] {
  return names.map((name) => {
    const env = row.environments.find((candidate) => candidate.name === name)
    if (!env) return { tone: 'skipped', label: `${name}: not configured` }
    const { label, tone } = environmentStatus[env.status]
    const version = env.version ? ` · ${env.version}` : ''
    return { tone: tone === 'none' ? 'skipped' : tone, label: `${name}: ${label}${version}` }
  })
}

const pipelineWords: Record<PipelineState['status'], { label: string; tone: DotTone }> = {
  pending: { label: 'Pending', tone: 'info' },
  running: { label: 'Running', tone: 'info' },
  success: { label: 'Passed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  canceled: { label: 'Canceled', tone: 'warning' },
  skipped: { label: 'Skipped', tone: 'none' },
  manual: { label: 'Manual', tone: 'none' },
}

/** The target branch pipeline in a word, "Not read" without one. */
export function targetPipeline(row: ReleaseBoardRow): { label: string; tone: DotTone } {
  const status = row.pipelines.target?.status
  return status ? pipelineWords[status] : { label: 'Not read', tone: 'none' }
}
