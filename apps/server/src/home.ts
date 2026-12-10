import { isExactPattern, splitPattern } from '@holtkeeper/access/paths'
import { FLEET_PATH } from '@holtkeeper/analyzer'
import type {
  FindingGroup,
  HomeAttentionAction,
  HomeAttentionItem,
  HomeRepoRef,
  HomeSeverity,
  HomeView,
  HomeVulnRow,
  SecuritySummary,
} from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import type { Job, ReviewProposal, SettingEntry } from '@holtkeeper/store'
import { allowlistSchema, isExpired } from '@holtkeeper/vuln'
import { webPaths } from '@holtkeeper/web-paths'

import { failureSnoozeId } from './snoozes.ts'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** Failed and budget-blocked jobs count for Needs action this long after they ended. */
const ATTENTION_WINDOW_MS = DAY_MS

/** An allowlist entry shows up this long before it expires. */
const ALLOWLIST_NOTICE_DAYS = 7

const TOP_CRITICAL = 5

/** Everything Needs action is computed from, already narrowed to what the caller may act on. */
export interface HomeSources {
  now: Date
  /** Label of an analyzer kind for sentences. */
  analyzerLabel: (kind: string) => string
  /** Failed jobs, newest first. */
  failedJobs: readonly Job[]
  /** Budget-blocked jobs, newest first. */
  blockedJobs: readonly Job[]
  /** `audit.allowlist` setting entries the caller may write. */
  allowlists: readonly SettingEntry[]
  /** Open REVIEW.md suggestions of repositories whose settings the caller may change. */
  suggestions: readonly ReviewProposal[]
  /** Repositories (`forge:path`) the caller may configure whose automatic review is not set up. */
  setupMissing: readonly string[]
  /** Repositories (`forge:path`) the caller may configure with no saved rules page and no REVIEW.md. */
  rulesMissing?: readonly string[]
  /** Whether the caller may queue `analyzer` on the repository again; never when absent. */
  canRetry?: (repo: string, analyzer: string) => boolean
}

const severityRank: Record<HomeSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }

const keyOf = (repo: { forge: string; path: string }) => `${repo.forge}:${repo.path}`

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

const firstLine = (text: string, max = 160) => {
  const line = text.split('\n').find((part) => part.trim()) ?? text
  return line.length > max ? `${line.slice(0, max - 1)}…` : line.trim()
}

const open = (label: string, href: string): HomeAttentionAction => ({ type: 'open', label, href })

const repoRef = (repo: string): HomeRepoRef => ({ repo })

const endedAt = (job: Job) => job.finishedAt ?? job.createdAt

const recent = (jobs: readonly Job[], now: Date) =>
  jobs.filter((job) => now.getTime() - Date.parse(endedAt(job)) <= ATTENTION_WINDOW_MS)

const uniqueRepos = (refs: readonly HomeRepoRef[]) => [
  ...new Map(refs.map((ref) => [ref.repo, ref])).values(),
]

/**
 * Jobs that failed in the attention window, one item per analyzer and failure signature, or per
 * analyzer and repository for failures without a signature; ids are `failureSnoozeId`s.
 */
export function failureItems(sources: HomeSources): HomeAttentionItem[] {
  const byId = new Map<string, Job[]>()
  for (const job of recent(sources.failedJobs, sources.now)) {
    const id = failureSnoozeId({
      analyzer: job.analyzer,
      ...(job.errorSignature !== undefined && { signature: job.errorSignature }),
      repo: keyOf(job.repo),
    })
    byId.set(id, [...(byId.get(id) ?? []), job])
  }
  return [...byId.entries()].map(([id, jobs]) => {
    const last = jobs[0]!
    const repos = uniqueRepos(jobs.map((job) => repoRef(keyOf(job.repo))))
    const label = sources.analyzerLabel(last.analyzer)
    const href = webPaths.runs({
      status: 'failed',
      analyzer: last.analyzer,
      signature: last.errorSignature,
      ...(repos.length === 1 && { repo: repos[0]!.repo }),
    })
    const retry =
      sources.canRetry !== undefined &&
      jobs.every((job) => job.repo.path !== FLEET_PATH) &&
      repos.every((repo) => sources.canRetry!(repo.repo, last.analyzer))
    return {
      id,
      kind: 'job-failures',
      severity: jobs.length >= 3 || repos.length > 1 ? 'high' : 'medium',
      title:
        repos.length > 1
          ? `${label} failed ${plural(jobs.length, 'time')} in ${plural(repos.length, 'repository', 'repositories')}`
          : `${label} failed ${plural(jobs.length, 'time')}`,
      ...(last.error && { detail: firstLine(last.error) }),
      repos,
      count: jobs.length,
      at: endedAt(last),
      href,
      action: retry
        ? { type: 'retry', label: 'Retry', analyzer: last.analyzer }
        : open('View runs', href),
    }
  })
}

/** Jobs an AI budget stopped in the attention window, one item per reason. */
function blockedItems(sources: HomeSources): HomeAttentionItem[] {
  const byReason = new Map<string, Job[]>()
  for (const job of recent(sources.blockedJobs, sources.now)) {
    const reason = firstLine(job.error ?? 'AI budget reached')
    byReason.set(reason, [...(byReason.get(reason) ?? []), job])
  }
  return [...byReason.entries()].map(([reason, jobs]) => ({
    id: `budget-blocked:${reason}`,
    kind: 'budget-blocked',
    severity: 'high',
    title: `${plural(jobs.length, 'job')} stopped by the AI budget`,
    detail: reason,
    repos: uniqueRepos(jobs.map((job) => repoRef(keyOf(job.repo)))),
    count: jobs.length,
    at: endedAt(jobs[0]!),
    href: webPaths.runs({ status: 'blocked' }),
    action: open('View runs', webPaths.runs({ status: 'blocked' })),
  }))
}

const exactRepo = (pattern: string): RepoRef | undefined => {
  if (!isExactPattern(pattern)) return undefined
  const { forge, glob } = splitPattern(pattern)
  return forge === undefined ? undefined : { forge, path: glob }
}

/**
 * `audit.allowlist` entries that expired or expire within 7 days, one item per entry, id
 * `allowlist:<settingId>:<advisory>[:<package>]`; each opens the allowlist on Security.
 */
export function allowlistItems(sources: HomeSources): HomeAttentionItem[] {
  return sources.allowlists.flatMap((setting) => {
    const parsed = allowlistSchema.safeParse(setting.value)
    if (!parsed.success) return []
    const repos = (setting.scope.repos ?? []).flatMap((pattern) => {
      const repo = exactRepo(pattern)
      return repo ? [repoRef(keyOf(repo))] : []
    })
    return parsed.data.flatMap((entry): HomeAttentionItem[] => {
      if (entry.expires === undefined) return []
      const endsAt = Date.parse(`${entry.expires}T23:59:59.999Z`)
      if (endsAt - sources.now.getTime() > ALLOWLIST_NOTICE_DAYS * DAY_MS) return []
      const expired = isExpired(entry, sources.now)
      const href = webPaths.security({ view: 'allowlist' })
      return [
        {
          id: `allowlist:${setting.id}:${entry.id}${entry.package ? `:${entry.package}` : ''}`,
          kind: 'allowlist-expiring',
          severity: expired ? 'medium' : 'low',
          title: expired
            ? `Allowlist entry for ${entry.id} expired`
            : `Allowlist entry for ${entry.id} expires on ${entry.expires}`,
          detail: firstLine(entry.reason),
          repos,
          count: 1,
          at: new Date(endsAt - ALLOWLIST_NOTICE_DAYS * DAY_MS + 1).toISOString(),
          href,
          action: { type: 'renew', label: 'Renew', href },
        },
      ]
    })
  })
}

const newestUpdate = (list: readonly { updatedAt: string }[]) =>
  list
    .map((each) => each.updatedAt)
    .toSorted()
    .at(-1)!

/** Open REVIEW.md suggestions per repository; each opens the repository's suggestion queue. */
function suggestionItems(sources: HomeSources): HomeAttentionItem[] {
  const groups = new Map<string, ReviewProposal[]>()
  for (const proposal of sources.suggestions)
    groups.set(proposal.repo, [...(groups.get(proposal.repo) ?? []), proposal])
  return [...groups.entries()].map(([repo, proposals]): HomeAttentionItem => {
    const href = webPaths.repo(repo, { tab: 'rules', section: 'suggestions' })
    return {
      id: `review-suggestions:${repo}`,
      kind: 'review-suggestions',
      severity: 'low',
      title: `${plural(proposals.length, 'REVIEW.md suggestion')} ${proposals.length === 1 ? 'waits' : 'wait'} for review`,
      repos: [repoRef(repo)],
      count: proposals.length,
      at: newestUpdate(proposals),
      href,
      action: { type: 'review', label: 'Review', href },
    }
  })
}

/** One item for every repository the caller may configure whose automatic review is not set up. */
function setupItems(sources: HomeSources): HomeAttentionItem[] {
  const repos = [...new Set(sources.setupMissing)].toSorted()
  if (!repos.length) return []
  const href = webPaths.repos({ setup: 'missing' })
  return [
    {
      id: 'review-setup',
      kind: 'review-setup',
      severity: 'medium',
      title: `Automatic review is not set up in ${plural(repos.length, 'repository', 'repositories')}`,
      detail: 'Invite the bot and set up the webhook',
      repos: repos.map(repoRef),
      count: repos.length,
      at: sources.now.toISOString(),
      href,
      action: open('Set up', href),
    },
  ]
}

/**
 * One item for the repositories the caller may configure that have no review rules: it opens the
 * repository's Rules tab when there is one, else the repository list.
 */
function rulesItems(sources: HomeSources): HomeAttentionItem[] {
  const repos = [...new Set(sources.rulesMissing ?? [])].toSorted()
  if (!repos.length) return []
  const [only] = repos
  const href = repos.length === 1 && only ? webPaths.repo(only, { tab: 'rules' }) : webPaths.repos()
  return [
    {
      id: 'rules-missing',
      kind: 'rules-missing',
      severity: 'low',
      title:
        repos.length === 1
          ? 'No review rules yet'
          : `${plural(repos.length, 'repository', 'repositories')} have no review rules`,
      detail: 'Reviews follow Holtkeeper defaults only',
      repos: repos.map(repoRef),
      count: repos.length,
      at: sources.now.toISOString(),
      href,
      action: open(repos.length === 1 ? 'Write rules' : 'Open repositories', href),
    },
  ]
}

/** Every Needs-action item, most urgent first, then newest first. */
export function attentionItems(sources: HomeSources): HomeAttentionItem[] {
  return [
    ...failureItems(sources),
    ...blockedItems(sources),
    ...allowlistItems(sources),
    ...suggestionItems(sources),
    ...setupItems(sources),
    ...rulesItems(sources),
  ].toSorted(
    (a, b) =>
      severityRank[a.severity] - severityRank[b.severity] ||
      b.at.localeCompare(a.at) ||
      a.id.localeCompare(b.id),
  )
}

/** The newest audit of one repository and, when known, the one before it on the same line. */
export interface RepoAudits {
  repo: RepoRef
  latest: SecuritySummary
  previous?: SecuritySummary
}

/**
 * The two vulnerability summaries of Home from finding groups (open repositories only) and the
 * newest audits: critical (severity critical or judged urgent) with the top advisories by
 * repositories, and the rest by severity with the change of high findings since each
 * repository's audit before. `notScanned` counts `readable` repositories without an audit.
 */
export function vulnerabilitySummary(
  groups: readonly FindingGroup[],
  audits: readonly RepoAudits[],
  readable: number,
): NonNullable<HomeView['vulnerabilities']> {
  const critical = { findings: 0, repos: new Set<string>(), rows: [] as HomeVulnRow[] }
  const other = {
    severities: { high: 0, medium: 0, low: 0 },
    findings: 0,
    repos: new Set<string>(),
  }
  for (const group of groups) {
    const openRepos = group.repos.filter((repo) => repo.status === 'open')
    if (!openRepos.length) continue
    if (group.severity === 'critical' || group.urgency?.urgent) {
      critical.findings += openRepos.length
      for (const repo of openRepos) critical.repos.add(repo.repo)
      critical.rows.push({
        advisory: group.advisory,
        package: group.package,
        severity: 'critical',
        repos: openRepos.length,
        fixAvailable: group.fixedIn.length > 0,
        href: webPaths.security({
          ...(group.severity === 'critical' ? { severity: 'critical' } : { urgent: 'only' }),
          finding: `${group.advisory}:${group.package}`,
        }),
      })
      continue
    }
    if (group.severity === 'unknown') continue
    other.severities[group.severity] += openRepos.length
    other.findings += openRepos.length
    for (const repo of openRepos) other.repos.add(repo.repo)
  }
  const compared = audits.filter((audit) => audit.previous)
  const deltaHigh = compared.length
    ? compared.reduce(
        (sum, audit) => sum + audit.latest.severities.high - (audit.previous?.severities.high ?? 0),
        0,
      )
    : undefined
  return {
    critical: {
      findings: critical.findings,
      repos: critical.repos.size,
      top: critical.rows
        .toSorted((a, b) => b.repos - a.repos || a.advisory.localeCompare(b.advisory))
        .slice(0, TOP_CRITICAL),
    },
    other: {
      severities: other.severities,
      findings: other.findings,
      repos: other.repos.size,
      ...(deltaHigh !== undefined && { deltaHigh }),
    },
    scanned: audits.length,
    notScanned: Math.max(0, readable - audits.length),
  }
}
