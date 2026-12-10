import type {
  Action,
  AnalysisSummary,
  HealthTone,
  RepoCardKey,
  RepoCardSegment,
  RepoHealthCellKey,
  RepoOverview,
  RepoOverviewCard,
  RepoUpdatesView,
} from '@holtkeeper/api'

import { formatUsd } from './ai-usage.ts'
import { formatRelative, plural } from './format.ts'
import { type Freshness, compareFreshness, freshnessOf } from './freshness.ts'
import type { RepoHubSearch, RepoHubTab } from './repo.ts'
import { disabledHooks } from './webhook-health.ts'

/** A tab and the permissions that show it. */
export interface PageTab<Id extends string> {
  id: Id
  label: string
  /** Any of these shows the tab; none means everyone. */
  requires?: readonly Action[]
}

/** The repository hub's tabs in display order; also its `tab` search parameter. */
export const repoTabs = [
  { id: 'overview', label: 'Overview', requires: ['analyses:read'] },
  { id: 'security', label: 'Security', requires: ['analyses:read', 'audits:read'] },
  { id: 'libraries', label: 'Libraries', requires: ['analyses:read'] },
  { id: 'reviews', label: 'Reviews', requires: ['analyses:read'] },
  { id: 'rules', label: 'Rules', requires: ['repos:read'] },
  { id: 'releases', label: 'Releases', requires: ['releases:read'] },
  { id: 'settings', label: 'Settings', requires: ['settings:read'] },
] as const satisfies readonly PageTab<RepoHubTab>[]

/** Areas of the hub's Security tab, in display order; its `section` search parameter. */
export const securitySections = [
  { id: 'vulnerabilities', label: 'Vulnerabilities', requires: ['audits:read'] },
  { id: 'licenses', label: 'Licenses', requires: ['analyses:read'] },
] as const satisfies readonly PageTab<string>[]

/** Areas of the hub's Libraries tab, in display order; its `section` search parameter. */
export const librariesSections = [
  { id: 'libraries', label: 'Libraries', requires: ['analyses:read'] },
  { id: 'stack', label: 'Stack', requires: ['analyses:read'] },
  { id: 'public-api', label: 'Public API', requires: ['analyses:read'] },
] as const satisfies readonly PageTab<RepoCardKey>[]

/**
 * The hub search that opens `tab` (and `section` of it): the default tab and empty values are
 * left out, so the plain hub URL stays the Overview.
 */
export const hubSearch = (tab: RepoHubTab, section?: string): RepoHubSearch => ({
  ...(tab === 'overview' ? {} : { tab }),
  ...(section ? { section } : {}),
})

/** Where an Overview card opens: its area of the Security or Libraries tab, or the Overview's branches. */
export const cardTarget = (card: Pick<RepoOverviewCard, 'key' | 'section'>) =>
  hubSearch(card.section, card.key === 'security' ? 'vulnerabilities' : card.key)

/** The tabs `can` lets a person see, in display order. */
export const visibleTabs = <T extends PageTab<string>>(
  tabs: readonly T[],
  can: (action: Action) => boolean,
): T[] => tabs.filter((tab) => !tab.requires || tab.requires.some((action) => can(action)))

/** The requested tab when it is visible, else the first visible one. */
export const pickTab = <Id extends string>(
  tabs: readonly { id: Id }[],
  requested: string | undefined,
): Id | undefined => (tabs.find((tab) => tab.id === requested) ?? tabs[0])?.id

/** Records sorted for the freshness list: the most worrying first, then by label. */
export function freshnessRows(
  overview: Pick<RepoOverview, 'analyses' | 'head'>,
  now: Date = new Date(),
): { record: AnalysisSummary; freshness: Freshness }[] {
  return overview.analyses
    .map((record) => ({ record, freshness: freshnessOf(record, overview.head?.sha, now) }))
    .toSorted(
      (a, b) =>
        compareFreshness(a.freshness, b.freshness) || a.record.label.localeCompare(b.record.label),
    )
}

/** Names of the Overview cards. */
export const cardLabels: Record<RepoCardKey, string> = {
  security: 'Security',
  libraries: 'Libraries',
  licenses: 'Licenses',
  stack: 'Stack',
  'public-api': 'Public API',
  branches: 'Branches',
}

/** Health cells in the order of the hub's health strip, with their names. */
export const stripCells: readonly { key: RepoHealthCellKey; label: string }[] = [
  { key: 'security', label: 'Security' },
  { key: 'licenses', label: 'Licenses' },
  { key: 'review', label: 'Review' },
]

/** A card of the Overview's Reviews and Rules row. */
export interface DeliveryCard {
  key: 'reviews' | 'rules'
  label: string
  tone: HealthTone
  status: string
  value: string
  unit: string
  lines: string[]
  segments?: RepoCardSegment[]
}

const shareOf = (part: number, whole: number) => Math.round((part / whole) * 1000) / 1000

/**
 * The Reviews and Rules cards of an overview: AI reviews of 30 days (spend only when the overview
 * carries it) and Rules (when the overview carries `rulesSummary`).
 */
export function deliveryCards(
  overview: Pick<RepoOverview, 'reviews30d'> & Partial<Pick<RepoOverview, 'rulesSummary'>>,
): DeliveryCard[] {
  const cards: DeliveryCard[] = []
  const reviews = overview.reviews30d
  const reactions = reviews.up + reviews.down
  const helpful = approvalShare(reviews)
  cards.push({
    key: 'reviews',
    label: 'AI reviews',
    ...(helpful === undefined
      ? { tone: 'none' as const, status: reviews.reviews ? 'No reactions' : 'No reviews' }
      : {
          tone:
            helpful >= 0.7
              ? ('ok' as const)
              : helpful >= 0.4
                ? ('warn' as const)
                : ('bad' as const),
          status: `${Math.round(helpful * 100)}% helpful`,
        }),
    value: String(reviews.reviews),
    unit: 'reviews, 30 days',
    ...(reactions
      ? {
          segments: [
            { tone: 'ok' as const, share: shareOf(reviews.up, reactions) },
            { tone: 'bad' as const, share: shareOf(reviews.down, reactions) },
          ].filter((segment) => segment.share > 0),
        }
      : {}),
    lines: [
      `${plural(reviews.posted, 'comment')} posted · ${reviews.resolved} resolved`,
      `Spend ${formatUsd(reviews.costUsd)}`,
    ],
  })
  const rules = overview.rulesSummary
  if (rules)
    cards.push({
      key: 'rules',
      label: 'Rules',
      ...(rules.openProposals
        ? { tone: 'warn' as const, status: plural(rules.openProposals, 'suggestion') }
        : rules.reviewMd === 'none'
          ? { tone: 'none' as const, status: 'No REVIEW.md' }
          : { tone: 'ok' as const, status: 'In use' }),
      value: rules.reviewMd === 'repo' ? 'Repo' : rules.reviewMd === 'virtual' ? 'Virtual' : 'None',
      unit: 'REVIEW.md',
      lines: [`${plural(rules.links, 'linked file')} · ${rules.openProposals} waiting`],
    })
  return cards
}

/** The header's Updates tag: how the repository learns about forge changes, in a few words. */
export function updatesBadge(
  view: Pick<RepoUpdatesView, 'viaWebhook' | 'webhookSeenAt' | 'polling' | 'webhookHealth'>,
  now: Date = new Date(),
): { tone: HealthTone; text: string } {
  const { polling } = view
  if (polling.lastError) return { tone: 'bad', text: 'Poll failed' }
  if (disabledHooks(view.webhookHealth).length)
    return polling.enabled
      ? { tone: 'warn', text: 'Webhook disabled · polling' }
      : { tone: 'bad', text: 'Webhook disabled' }
  if (view.viaWebhook)
    return {
      tone: 'ok',
      text: view.webhookSeenAt
        ? `Webhook OK · ${formatRelative(view.webhookSeenAt, now)}`
        : 'Webhook OK',
    }
  if (polling.enabled)
    return {
      tone: 'info',
      text: polling.lastPolledAt
        ? `Polling · ${formatRelative(polling.lastPolledAt, now)}`
        : 'Polling',
    }
  return { tone: 'none', text: 'Off' }
}

/**
 * What the facts say about Holtkeeper's access to the repository; a lift of a broader freeze reads
 * "Writable here" with its reason.
 */
export const accessText = (access: RepoOverview['access']): string => {
  if (access.readOnly) return `Read-only${access.reason ? ` · ${access.reason}` : ''}`
  if (!access.lifted) return 'Read and write'
  return `Read and write · Writable here${access.reason ? `: ${access.reason}` : ''}`
}

/** Freshness rows tallied for the table's legend: failed and month-old records count as `bad`. */
export function freshnessTally(rows: readonly { freshness: Freshness }[]) {
  const tally = { current: 0, behind: 0, aging: 0, bad: 0 }
  for (const { freshness } of rows)
    if (freshness === 'failed' || freshness === 'stale') tally.bad++
    else if (freshness !== 'never') tally[freshness]++
  return tally
}

/** 👍 share of all reactions, `undefined` without any. */
export const approvalShare = (reactions: { up: number; down: number }): number | undefined =>
  reactions.up + reactions.down ? reactions.up / (reactions.up + reactions.down) : undefined
