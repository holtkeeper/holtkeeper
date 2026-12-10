import type {
  HomeDayValue,
  HomeKpi,
  HomeMergeRequest,
  HomeMergeRequests,
  HomeRelease,
  HomeReviewActivity,
  ReleaseCard,
} from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import type { AnalysisStore, Job } from '@holtkeeper/store'
import { webPaths } from '@holtkeeper/web-paths'

import { reviewRowOf } from './reviews.ts'

const DAY_MS = 86_400_000

/** Review heads one Home build reads at most. */
const HOME_REVIEW_SCAN = 4000

const SCAN_PAGE = 500

const MERGE_REQUESTS_SHOWN = 5

const RELEASES_SHOWN = 5

const keyOf = (repo: RepoRef) => `${repo.forge}:${repo.path}`

const dayOf = (time: string | Date) => new Date(time).toISOString().slice(0, 10)

/** The last `count` UTC days (`YYYY-MM-DD`) up to and including the day of `now`, oldest first. */
export function utcDays(now: Date, count: number): string[] {
  const today = Date.parse(`${dayOf(now)}T00:00:00.000Z`)
  return Array.from({ length: count }, (_, index) =>
    dayOf(new Date(today - (count - 1 - index) * DAY_MS)),
  )
}

/** Start of the UTC day `count - 1` days before the day of `now`, as an ISO timestamp. */
export const windowStart = (now: Date, count: number) => `${utcDays(now, count)[0]}T00:00:00.000Z`

/** One stored review run as Home reads it. */
export interface HomeReviewRun {
  /** `forge:path`. */
  repo: string
  iid: number
  title: string
  url?: string
  author?: string
  createdAt: string
  mode: 'full' | 'incremental' | 'reply' | 'skipped'
  findings: number
  resolved: number
}

/** Whether a run reviewed code: full and incremental runs, not replies or skipped ones. */
const reviewed = (run: HomeReviewRun) => run.mode === 'full' || run.mode === 'incremental'

/**
 * Review runs stored at or after `since` that `keep` allows, newest first, from stored metrics,
 * reading at most `HOME_REVIEW_SCAN` heads; `partial` when it stopped there.
 */
export async function scanReviewRuns(
  analyses: Pick<AnalysisStore, 'heads'>,
  keep: (repo: RepoRef) => boolean,
  since: string,
): Promise<{ runs: HomeReviewRun[]; partial: boolean }> {
  const runs: HomeReviewRun[] = []
  let cursor: string | undefined
  let scanned = 0
  while (scanned < HOME_REVIEW_SCAN) {
    const take = Math.min(SCAN_PAGE, HOME_REVIEW_SCAN - scanned)
    // oxlint-disable-next-line no-await-in-loop -- each page starts where the previous one ended
    const heads = await analyses.heads({
      kind: 'review',
      since,
      ...(cursor ? { before: cursor } : {}),
      limit: take,
    })
    scanned += heads.length
    for (const head of heads) {
      if (!keep(head.repo)) continue
      const row = reviewRowOf(head)
      if (!row) continue
      runs.push({
        repo: keyOf(head.repo),
        iid: row.mergeRequest.iid,
        title: row.mergeRequest.title,
        ...(row.mergeRequest.url && { url: row.mergeRequest.url }),
        ...(row.mergeRequest.author && { author: row.mergeRequest.author }),
        createdAt: head.createdAt,
        mode: row.mode,
        findings: row.findings,
        resolved: row.resolved,
      })
    }
    cursor = heads.at(-1)?.createdAt ?? cursor
    if (heads.length < take) return { runs, partial: false }
  }
  return { runs, partial: true }
}

const distinctMergeRequests = (runs: readonly HomeReviewRun[]) =>
  new Set(runs.filter(reviewed).map((run) => `${run.repo}!${run.iid}`)).size

const between = (runs: readonly HomeReviewRun[], from: string, to: string) =>
  runs.filter((run) => run.createdAt >= from && run.createdAt < to)

const dayBounds = (day: string) => {
  const from = `${day}T00:00:00.000Z`
  return { from, to: new Date(Date.parse(from) + DAY_MS).toISOString() }
}

const resolvedShare = (runs: readonly HomeReviewRun[]) => {
  const findings = runs.reduce((sum, run) => sum + run.findings, 0)
  if (!findings) return undefined
  return Math.min(1, runs.reduce((sum, run) => sum + run.resolved, 0) / findings)
}

/**
 * The review tiles from runs of at least the last 14 days: distinct merge requests reviewed per
 * day and over 7 days against the 7 before, and the resolved share of findings over 7 days (each
 * series point over the 7 days ending that day), absent without findings in the last 7 days.
 */
export function reviewKpis(
  runs: readonly HomeReviewRun[],
  now: Date,
): { reviews: HomeKpi; resolved?: HomeKpi } {
  const days = utcDays(now, 14)
  const end = dayBounds(days.at(-1)!).to
  const weekStart = `${days[7]}T00:00:00.000Z`
  const lastWeek = between(runs, weekStart, end)
  const weekBefore = between(runs, `${days[0]}T00:00:00.000Z`, weekStart)
  const shown = days.slice(7)
  const reviews: HomeKpi = {
    value: distinctMergeRequests(lastWeek),
    previous: distinctMergeRequests(weekBefore),
    series: shown.map((day) => {
      const { from, to } = dayBounds(day)
      return { day, value: distinctMergeRequests(between(runs, from, to)) }
    }),
  }
  const share = resolvedShare(lastWeek)
  if (share === undefined) return { reviews }
  const before = resolvedShare(weekBefore)
  const series = shown.map((day, index): HomeDayValue => {
    const from = `${days[index + 1]}T00:00:00.000Z`
    return { day, value: resolvedShare(between(runs, from, dayBounds(day).to)) ?? 0 }
  })
  return {
    reviews,
    resolved: { value: share, ...(before !== undefined && { previous: before }), series },
  }
}

/** The middle value of `values` (the mean of the two middle ones for an even count). */
export function median(values: readonly number[]): number | undefined {
  if (!values.length) return undefined
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/**
 * Review activity of the last 14 days from runs of at least that window: distinct merge requests
 * reviewed and findings posted per day, the median queue-to-finish minutes of `succeeded` review
 * jobs that finished in the window, and `dismissed` findings over the window's findings.
 */
export function reviewActivity(input: {
  runs: readonly HomeReviewRun[]
  now: Date
  succeeded: readonly Pick<Job, 'createdAt' | 'finishedAt'>[]
  dismissed?: number
  partial?: boolean
}): HomeReviewActivity {
  const days = utcDays(input.now, 14)
  const start = `${days[0]}T00:00:00.000Z`
  const inWindow = input.runs.filter((run) => run.createdAt >= start)
  const findings = inWindow.reduce((sum, run) => sum + run.findings, 0)
  const minutes = median(
    input.succeeded
      .filter((job) => job.finishedAt !== undefined && job.finishedAt >= start)
      .map((job) => (Date.parse(job.finishedAt!) - Date.parse(job.createdAt)) / 60_000),
  )
  return {
    days: days.map((day) => {
      const { from, to } = dayBounds(day)
      const runs = between(inWindow, from, to)
      return {
        day,
        reviewed: distinctMergeRequests(runs),
        findings: runs.reduce((sum, run) => sum + run.findings, 0),
      }
    }),
    ...(minutes !== undefined && { medianMinutes: Math.round(minutes * 10) / 10 }),
    ...(input.dismissed !== undefined &&
      findings > 0 && { dismissedShare: Math.min(1, input.dismissed / findings) }),
    ...(input.partial && { partial: true as const }),
  }
}

/**
 * Merge requests reviewed per week over the last 4 weeks (oldest first, the last week ending
 * today) and the findings posted, per repository (`forge:path`).
 */
export function repoWeeks(
  runs: readonly HomeReviewRun[],
  now: Date,
): Map<string, { weeks: number[]; findings: number }> {
  const days = utcDays(now, 28)
  const starts = [0, 7, 14, 21].map((offset) => `${days[offset]}T00:00:00.000Z`)
  const byRepo = Map.groupBy(
    runs.filter((run) => run.createdAt >= starts[0]!),
    (run) => run.repo,
  )
  return new Map(
    [...byRepo].map(([repo, list]) => [
      repo,
      {
        weeks: starts.map((from, index) =>
          distinctMergeRequests(
            list.filter(
              (run) => run.createdAt >= from && (starts[index + 1] ?? '~') > run.createdAt,
            ),
          ),
        ),
        findings: list.reduce((sum, run) => sum + run.findings, 0),
      },
    ]),
  )
}

/** A review job that has not finished: its repository, merge request and what it reports. */
export type PendingReview = Pick<Job, 'repo' | 'options' | 'createdAt' | 'progress'>

/**
 * The merge requests of `authors` (lowercased usernames): those with runs in `runs` and those a
 * pending review job works on (by the run's merge request or the job's reported subject author).
 * A merge request with a pending job is `reviewing`; otherwise its newest full or incremental run
 * says `findings` or `clean`. Newest first, at most 5.
 */
export function myMergeRequests(input: {
  runs: readonly HomeReviewRun[]
  pending: readonly PendingReview[]
  authors: ReadonlySet<string>
  now: Date
}): HomeMergeRequests {
  const mine = input.runs.filter((run) => input.authors.has(run.author?.toLowerCase() ?? ''))
  const entries = new Map<string, HomeMergeRequest>()
  const reviewedAt = new Map<string, string>()
  for (const run of mine) {
    const id = `${run.repo}!${run.iid}`
    const entry = entries.get(id)
    if (!entry) {
      entries.set(id, {
        repo: run.repo,
        iid: run.iid,
        title: run.title,
        ...(run.url && { url: run.url }),
        status: 'clean',
        findings: 0,
        at: run.createdAt,
      })
    }
    const current = entries.get(id)!
    if (reviewed(run) && !reviewedAt.has(id)) {
      reviewedAt.set(id, run.createdAt)
      current.findings = run.findings
      current.status = run.findings ? 'findings' : 'clean'
    }
  }
  for (const job of input.pending) {
    const iid = Number(job.options.mergeRequest)
    if (!Number.isInteger(iid)) continue
    const id = `${keyOf(job.repo)}!${iid}`
    const entry = entries.get(id)
    if (entry) {
      entry.status = 'reviewing'
      if (job.createdAt > entry.at) entry.at = job.createdAt
      continue
    }
    const subject = job.progress?.subject
    if (!subject?.author || !input.authors.has(subject.author.toLowerCase())) continue
    entries.set(id, {
      repo: keyOf(job.repo),
      iid,
      title: subject.title ?? `!${iid}`,
      ...(subject.url && { url: subject.url }),
      status: 'reviewing',
      findings: 0,
      at: job.createdAt,
    })
  }
  const since = new Date(input.now.getTime() - DAY_MS).toISOString()
  const list = [...entries.values()].toSorted(
    (a, b) => b.at.localeCompare(a.at) || a.repo.localeCompare(b.repo) || b.iid - a.iid,
  )
  return {
    items: list.slice(0, MERGE_REQUESTS_SHOWN),
    total: list.length,
    reviewedSinceYesterday: [...reviewedAt.values()].filter((at) => at >= since).length,
  }
}

/**
 * Release cards whose next version waits: a release merge request is open (`proposed`) or the
 * target branch holds changes no version has (`awaiting-version`) with a suggested version.
 * Proposed first, then those waiting longest; at most 5.
 */
export function releasesWaiting(cards: readonly ReleaseCard[]): {
  items: HomeRelease[]
  total: number
} {
  const waiting = cards
    .filter(
      (card) =>
        card.stage === 'proposed' ||
        (card.stage === 'awaiting-version' && card.next !== undefined && card.unreleased > 0),
    )
    .toSorted(
      (a, b) =>
        Number(b.stage === 'proposed') - Number(a.stage === 'proposed') ||
        (a.waitingSince ?? '~').localeCompare(b.waitingSince ?? '~') ||
        keyOf(a.repo).localeCompare(keyOf(b.repo)),
    )
  return {
    items: waiting.slice(0, RELEASES_SHOWN).map((card): HomeRelease => {
      const proposed = card.stage === 'proposed'
      const repo = keyOf(card.repo)
      return {
        repo,
        stage: proposed ? 'proposed' : 'awaiting-version',
        ...(card.next && { next: card.next }),
        ...(card.bump && { bump: card.bump }),
        changes: proposed ? card.ahead : card.unreleased,
        capped: proposed ? card.aheadCapped : card.unreleasedCapped,
        ...(card.request && {
          request: { iid: card.request.id, title: card.request.title, url: card.request.webUrl },
        }),
        href: webPaths.releases({ repo }),
      }
    }),
    total: waiting.length,
  }
}

/** One audit of a repository as the critical series reads it. */
export interface CriticalPoint {
  at: string
  critical: number
}

/**
 * Critical findings summed over repositories at the end of each of `days`: per repository the
 * newest point stored by then, none before its first point.
 */
export function criticalByDay(
  days: readonly string[],
  repos: readonly (readonly CriticalPoint[])[],
): number[] {
  const sorted = repos.map((points) => points.toSorted((a, b) => a.at.localeCompare(b.at)))
  return days.map((day) => {
    const end = dayBounds(day).to
    return sorted.reduce((sum, points) => {
      const current = points.findLast((point) => point.at < end)
      return sum + (current?.critical ?? 0)
    }, 0)
  })
}

/**
 * The critical tile: `value` now, `previous` that number minus the change the audits show over
 * the last 7 days, `series` the audits' critical findings at the end of each of the last 7 days
 * (`byDay` holds 8 values, the first for the day before the series).
 */
export function criticalKpi(
  value: number,
  days: readonly string[],
  byDay: readonly number[],
): HomeKpi {
  const change = (byDay.at(-1) ?? 0) - (byDay[0] ?? 0)
  return {
    value,
    previous: Math.max(0, value - change),
    series: days.slice(1).map((day, index) => ({ day, value: byDay[index + 1] ?? 0 })),
  }
}

/** The spend tile from daily cost buckets (`day` → USD) over the last 14 days. */
export function spendKpi(costByDay: ReadonlyMap<string, number>, now: Date): HomeKpi {
  const days = utcDays(now, 14)
  const sum = (list: readonly string[]) =>
    list.reduce((total, day) => total + (costByDay.get(day) ?? 0), 0)
  return {
    value: sum(days.slice(7)),
    previous: sum(days.slice(0, 7)),
    series: days.slice(7).map((day) => ({ day, value: costByDay.get(day) ?? 0 })),
  }
}
