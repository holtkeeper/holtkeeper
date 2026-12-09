import type {
  DeployAttempt,
  EnvironmentSummary,
  ReleaseRepoView,
  ReleaseVersion,
} from '@holtkeeper/api'

import type { StatusTone } from '../ui/colors.ts'
import type { DotTone } from '../ui/Legend.tsx'
import type { Tick } from '../ui/TickStrip.tsx'
import { formatDuration } from './format.ts'
import { exampleTag } from './release-flow.ts'

/** The header line of a repository's timeline: its flow, target branch and tag format. */
export function flowSummary(view: Pick<ReleaseRepoView, 'settings' | 'row'>): string {
  const { flow, version } = view.settings
  if (flow.mode === 'external') return 'Released by another tool'
  const target = view.row.target ?? flow.target ?? 'the default branch'
  const tags = exampleTag(version)
  return flow.mode === 'trunk'
    ? `Trunk flow · versions are tagged on ${target} as ${tags}`
    : `${flow.source} → ${target} through a release merge request · tagged as ${tags}`
}

const attemptLabels: Record<DeployAttempt['status'], string> = {
  created: 'Created',
  pending: 'Pending',
  running: 'Running',
  success: 'Deployed',
  failed: 'Failed',
  canceled: 'Canceled',
  skipped: 'Skipped',
  manual: 'Manual',
}

const attemptTones: Record<DeployAttempt['status'], StatusTone> = {
  created: 'default',
  pending: 'info',
  running: 'info',
  success: 'success',
  failed: 'danger',
  canceled: 'warning',
  skipped: 'default',
  manual: 'default',
}

/** One run of a deploy job in words. */
export interface AttemptLine {
  status: string
  tone: StatusTone
  duration?: string
}

/** A deploy attempt's status and how long it took. */
export function attemptLine(attempt: DeployAttempt): AttemptLine {
  return {
    status: attemptLabels[attempt.status],
    tone: attemptTones[attempt.status],
    ...(attempt.durationSeconds !== undefined
      ? { duration: formatDuration(attempt.durationSeconds * 1000) }
      : {}),
  }
}

/** Whether a version runs on one environment now. */
export interface DeployCell {
  label: 'Live' | 'Not live'
  tone: DotTone
}

/** Whether `version` is what `environment` runs now, in words. */
export function versionDeployCell(
  version: Pick<ReleaseVersion, 'tag'>,
  environment: Pick<EnvironmentSummary, 'tag'> | undefined,
): DeployCell {
  return environment?.tag === version.tag
    ? { label: 'Live', tone: 'success' }
    : { label: 'Not live', tone: 'none' }
}

/** One tick per environment for a version, labelled with whether it runs there now. */
export function versionTicks(
  version: Pick<ReleaseVersion, 'tag'>,
  environments: readonly EnvironmentSummary[],
): Tick[] {
  return environments.map((environment) => {
    const cell = versionDeployCell(version, environment)
    return {
      tone: cell.tone === 'none' ? 'skipped' : cell.tone,
      label: `${environment.name}: ${cell.label.toLowerCase()}`,
    }
  })
}

/** "4 commits · 2 tasks", "300+ commits · 0 tasks". */
export const changesText = (
  version: Pick<ReleaseVersion, 'commitCount' | 'capped' | 'tickets'>,
): string => {
  const commits = `${version.commitCount}${version.capped ? '+' : ''} ${version.commitCount === 1 && !version.capped ? 'commit' : 'commits'}`
  const tasks = version.tickets.length
  return `${commits} · ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`
}

/** What narrows the versions table. */
export interface VersionFilter {
  /** Matches a tag, version, commit prefix or task key, ignoring case. */
  query: string
  /** Bumps to keep; empty keeps all. */
  bumps: readonly string[]
  /** Keeps versions live on any of these environments; empty keeps all. */
  environments: readonly string[]
}

/** The loaded versions `filter` keeps, in their order; `live` says what each environment runs. */
export function filterVersions<T extends ReleaseVersion>(
  versions: readonly T[],
  filter: VersionFilter,
  live: readonly EnvironmentSummary[] = [],
): T[] {
  const query = filter.query.trim().toLowerCase()
  return versions.filter((version) => {
    if (filter.bumps.length && !filter.bumps.includes(version.bump)) return false
    if (
      filter.environments.length &&
      !filter.environments.some(
        (name) => live.find((environment) => environment.name === name)?.tag === version.tag,
      )
    )
      return false
    if (!query) return true
    return (
      version.tag.toLowerCase().includes(query) ||
      version.version.toLowerCase().includes(query) ||
      version.sha.toLowerCase().startsWith(query) ||
      version.tickets.some((ticket) => ticket.toLowerCase().includes(query))
    )
  })
}

/** Environments that run `tag` now, in their configured order. */
export const liveOn = (environments: readonly EnvironmentSummary[], tag: string): string[] =>
  environments.filter((environment) => environment.tag === tag).map((env) => env.name)
