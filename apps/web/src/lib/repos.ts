import type { HealthTone, RepoSummary } from '@holtkeeper/api'

import type { DotTone } from '../ui/Legend.tsx'
import { worstFirst } from './home.ts'
import { repoKey } from './repo.ts'
import { sheetCommand } from './sheet.ts'

/**
 * The repository list's search parameters: a text filter over `forge:path`, and `setup=missing`
 * to show only the repositories whose automatic review is not set up.
 */
export interface ReposSearch {
  q?: string
  setup?: 'missing'
}

/** `ReposSearch` from a URL; unknown and empty values are dropped. */
export function parseReposSearch(search: Record<string, unknown>): ReposSearch {
  const q = typeof search.q === 'string' ? search.q.trim() : ''
  return {
    ...(q ? { q } : {}),
    ...(search.setup === 'missing' ? { setup: 'missing' as const } : {}),
  }
}

/**
 * Whether a repository goes to the bottom group: automatic review incomplete, or turned off while
 * still offering reviews; reviewing only when asked with nothing offered is deliberate.
 */
export const needsSetup = (summary: Pick<RepoSummary, 'review'>): boolean =>
  summary.review.state === 'incomplete' ||
  (summary.review.state === 'off' && summary.review.offer !== false)

/** The two groups of the repository list. */
export interface RepoGroups {
  /** Repositories whose automatic review runs, or that review only when asked on purpose. */
  main: RepoSummary[]
  /** "Automatic review not set up": incomplete or off, in the same order. */
  setup: RepoSummary[]
}

/**
 * The repository cards in order: `ordered` (the repository filter's choice and order, or worst
 * first under `all`) narrowed by `search.q`, split into the main list and the bottom group of
 * repositories whose automatic review is not set up; `setup=missing` empties the main list.
 */
export function repoGroups(
  repos: readonly RepoSummary[],
  search: ReposSearch,
  order: (repos: readonly RepoSummary[]) => RepoSummary[] = worstFirst,
): RepoGroups {
  const needle = search.q?.toLowerCase()
  const kept = order(repos).filter(
    (summary) => !needle || repoKey(summary.repo).toLowerCase().includes(needle),
  )
  return {
    main: search.setup === 'missing' ? [] : kept.filter((summary) => !needsSetup(summary)),
    setup: kept.filter(needsSetup),
  }
}

/** The vulnerability widget of a card: critical and high counts and the bar of every severity. */
export function vulnWidget(audit: RepoSummary['latestAudit']) {
  if (!audit) return undefined
  const { critical, high, medium, low } = audit.severities
  return {
    critical,
    high,
    segments: [
      { value: critical, tone: 'danger' as const, label: 'critical' },
      { value: high, tone: 'danger' as const, label: 'high' },
      { value: medium, tone: 'warning' as const, label: 'medium' },
      { value: low, tone: 'info' as const, label: 'low' },
    ],
  }
}

/** The rules widget in words: whether the page is saved, the root REVIEW.md and suggestions waiting. */
export function rulesText(rules: RepoSummary['rules']): string | undefined {
  if (!rules) return undefined
  const source =
    rules.page === 'stored' ? 'Page saved' : rules.reviewMd ? 'REVIEW.md in repository' : 'None'
  return rules.proposals ? `${source} · ${rules.proposals} waiting` : source
}

/** Hidden words naming a cell's tone, since the dot alone carries no meaning. */
export const cellStatusWords: Record<HealthTone, string> = {
  ok: 'healthy',
  warn: 'warning',
  bad: 'failing',
  info: 'pending',
  none: 'no data',
}

/** How a repository learns about changes, in a few words, e.g. "Polling · 5m". */
export function updatesText(updates: RepoSummary['updates']): { text: string; tone: DotTone } {
  if (!updates) return { text: '—', tone: 'none' }
  if (updates.lastError) return { text: 'Poll failed', tone: 'danger' }
  if (updates.via === 'webhook') return { text: 'Webhook', tone: 'success' }
  if (updates.via === 'off') return { text: 'Not tracked', tone: 'none' }
  const minutes = updates.intervalMs ? Math.round(updates.intervalMs / 60_000) : undefined
  return {
    text: minutes
      ? `Polling · ${minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`}`
      : 'Polling',
    tone: 'none',
  }
}

/** The key next to `current` in `keys` after J (`next`) or K (`previous`), clamped to the ends. */
export function stepKey(
  keys: readonly string[],
  current: string | undefined,
  command: 'next' | 'previous',
): string | undefined {
  if (!keys.length) return undefined
  const index = current === undefined ? -1 : keys.indexOf(current)
  if (index < 0) return command === 'next' ? keys[0] : keys.at(-1)
  const next = command === 'next' ? Math.min(index + 1, keys.length - 1) : Math.max(index - 1, 0)
  return keys[next]
}

/**
 * What a key press does in a fleet table: J next row, K previous row, Enter opens the selected one.
 * Nothing while typing in a field, with a modifier, or inside a dialog.
 */
export function fleetKeyCommand(
  event: Parameters<typeof sheetCommand>[0] & { inDialog?: boolean },
): 'next' | 'previous' | 'open' | undefined {
  if (event.inDialog || event.editable || event.altKey || event.ctrlKey || event.metaKey)
    return undefined
  if (event.key === 'Enter') return 'open'
  const command = sheetCommand(event)
  return command === 'next' || command === 'previous' ? command : undefined
}
