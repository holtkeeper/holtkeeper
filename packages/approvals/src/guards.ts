import {
  APPROVALS_MD,
  type ApprovalsConfig,
  type ReleaseCondition,
  type WorkingHours,
} from './approvals-md.ts'

/** The changed paths matched by any of `globs`, each once, in input order. */
export function blockedHits(paths: readonly string[], globs: readonly string[]): string[] {
  const matchers = globs.map((glob) => new Bun.Glob(glob.replace(/^\/+/, '')))
  return [...new Set(paths)].filter((path) => matchers.some((glob) => glob.match(path)))
}

const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }

/** Whether `now` falls on an allowed day and inside the window, read in the window's time zone. */
export function withinHours(hours: WorkingHours, now: Date): boolean {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: hours.timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
  } catch {
    return false
  }
  const part = (type: string) => parts.find((each) => each.type === type)?.value ?? ''
  const day = WEEKDAY[part('weekday')] ?? 0
  if (hours.days === 'weekdays' && day > 5) return false
  const time = `${part('hour')}:${part('minute')}`
  return hours.from <= hours.to
    ? time >= hours.from && time < hours.to
    : time >= hours.from || time < hours.to
}

/** What the release conditions are checked against. */
export interface ReleaseFacts {
  pipelinePassed: boolean
  /** Merge requests inside the release, and how many of them Holtkeeper reviewed. */
  mergeRequests: number
  reviewed: number
  openFindings: number
  /** `undefined` when unknown, which fails the condition. */
  criticalVulnerabilities: number | undefined
  /** Changed paths the blocked list matches. */
  blockedPaths: readonly string[]
}

/** One checked condition: a release condition or `hours`. */
export interface CheckedCondition {
  id: ReleaseCondition | 'hours'
  ok: boolean
}

/**
 * The release conditions `config` asks for, each checked against `facts`, and the working hours
 * when set. `ok` only when every one holds.
 */
export function checkRelease(
  config: ApprovalsConfig['release'],
  facts: ReleaseFacts,
  now: Date,
): { ok: boolean; conditions: CheckedCondition[] } {
  const holds: Record<ReleaseCondition, boolean> = {
    pipeline: facts.pipelinePassed,
    reviewed: facts.mergeRequests > 0 && facts.reviewed === facts.mergeRequests,
    findings: facts.openFindings === 0,
    vulnerabilities: facts.criticalVulnerabilities === 0,
    paths: facts.blockedPaths.length === 0,
  }
  const conditions: CheckedCondition[] = config.conditions.map((id) => ({ id, ok: holds[id] }))
  if (config.hours) conditions.push({ id: 'hours', ok: withinHours(config.hours, now) })
  return { ok: conditions.every((condition) => condition.ok), conditions }
}

/** Built-in guards no APPROVALS.md can turn off. */
export type HardGuard =
  | 'bot-author'
  | 'asked-only'
  | 'approvals-file'
  | 'open-findings'
  | 'blocked-paths'

/** What the built-in guards look at. */
export interface GuardFacts {
  botAuthored: boolean
  /** The repository is reviewed only when someone asks, with nothing offered on its own. */
  askedOnly: boolean
  openFindings: number
  blockedPaths: readonly string[]
  /** Every changed path; one that is the root APPROVALS.md blocks, so no rule approves its own change. */
  paths: readonly string[]
}

/** The first built-in guard that blocks auto-approve, or `undefined` when none does. */
export function hardGuard(facts: GuardFacts): HardGuard | undefined {
  if (facts.askedOnly) return 'asked-only'
  if (facts.botAuthored) return 'bot-author'
  if (facts.paths.some((path) => path.replace(/^\/+/, '') === APPROVALS_MD)) return 'approvals-file'
  if (facts.blockedPaths.length) return 'blocked-paths'
  if (facts.openFindings > 0) return 'open-findings'
  return undefined
}

/** One sentence on why a guard blocked auto-approve. */
export function guardReason(
  guard: HardGuard,
  facts: Pick<GuardFacts, 'openFindings' | 'blockedPaths'>,
): string {
  switch (guard) {
    case 'asked-only':
      return 'The repository is reviewed only when someone asks, with nothing offered on its own.'
    case 'bot-author':
      return 'Merge requests opened by bots are never approved automatically.'
    case 'approvals-file':
      return `It changes ${APPROVALS_MD}, which auto-approve never approves.`
    case 'blocked-paths':
      return `It touches blocked paths: ${facts.blockedPaths.slice(0, 5).join(', ')}.`
    default:
      return `${facts.openFindings} review finding${facts.openFindings === 1 ? ' is' : 's are'} still open.`
  }
}
