import type { HomeAttentionItem, HomeAttentionKind, HomeSpend, HomeView } from '@holtkeeper/api'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowUpRight,
  CircleCheck,
  CircleX,
  Clock,
  Lightbulb,
  type LucideIcon,
  ShieldCheck,
  Wallet,
  Wrench,
} from 'lucide-react'
import { type MouseEvent, type ReactNode, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useHome, useRetryAttention, useSnoozeMutations } from '../../api/queries.ts'
import { budgetTone, formatUsd } from '../../lib/ai-usage.ts'
import { formatRelative, plural } from '../../lib/format.ts'
import {
  type AttentionGrouping,
  attentionKindLabel,
  deltaHighText,
  groupAttention,
  otherVulnSegments,
  severityLabel,
  severityTone,
  snoozeUntil,
  spendSegments,
} from '../../lib/home.ts'
import {
  Button,
  Count,
  Dot,
  EmptyState,
  ErrorState,
  LinkButton,
  Page,
  Placeholder,
  SegmentBar,
  SegmentedTabs,
  Table,
  Tag,
  Td,
  Th,
  Tr,
  buttonClass,
  notify,
} from '../../ui/index.ts'
import { useRepoFilter } from '../shell/repo-filter.ts'

const attentionIcons: Record<HomeAttentionKind, LucideIcon> = {
  'job-failures': CircleX,
  'budget-blocked': Wallet,
  'allowlist-expiring': Clock,
  'review-suggestions': Lightbulb,
  'review-setup': Wrench,
}

const repoPath = (key: string) => key.slice(key.indexOf(':') + 1)

const onError = (title: string) => (error: Error) => notify.error(title, messageOf(error))

/** A link to a server-built panel path (query string included) that the router follows. */
function HrefLink({
  href,
  className,
  children,
  ...rest
}: {
  href: string
  className?: string
  children: ReactNode
  'aria-label'?: string
}) {
  const navigate = useNavigate()
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    event.preventDefault()
    void navigate({ href })
  }
  return (
    <a href={href} onClick={onClick} className={className} {...rest}>
      {children}
    </a>
  )
}

function Section({
  title,
  count,
  caption,
  actions,
  className = '',
  children,
}: {
  title: string
  count?: number
  caption?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section
      aria-label={title}
      className={`flex min-w-0 flex-col rounded-[10px] border border-line bg-sunk ${className}`}
    >
      <header className="flex min-h-[46px] flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {count === undefined ? null : <Count>{count}</Count>}
        {caption ? <span className="text-xs text-muted">{caption}</span> : null}
        {actions ? <div className="ms-auto flex items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </section>
  )
}

function AttentionTable({
  items,
  grouping,
  snoozed,
  now,
}: {
  items: HomeAttentionItem[]
  grouping: AttentionGrouping
  snoozed: boolean
  now: Date
}) {
  const retry = useRetryAttention()
  const { snooze, unsnooze } = useSnoozeMutations()
  return (
    <Table label="Needs action">
      <thead>
        <tr>
          <Th>Severity</Th>
          <Th>Item</Th>
          <Th>Where</Th>
          <Th>Age</Th>
          <Th>
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      {groupAttention(items, grouping, snoozed).map((group) => (
        <tbody key={group.key}>
          <tr>
            <th
              colSpan={5}
              scope="colgroup"
              className="border-b border-line bg-raise/40 px-3.5 py-1.5 text-left text-[11.5px] font-medium text-muted"
            >
              {group.label}
              <span className="mono ms-2 text-dim">{group.items.length}</span>
            </th>
          </tr>
          {group.items.map((item) => {
            const Icon = attentionIcons[item.kind]
            const repos = item.repos.map((ref) => repoPath(ref.repo))
            const { action } = item
            return (
              <Tr key={item.id}>
                <Td>
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Dot tone={severityTone[item.severity]} />
                    {severityLabel[item.severity]}
                  </span>
                </Td>
                <Td className="max-w-[28rem]">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted" />
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{item.title}</span>
                        {item.snoozed ? <Tag>Snoozed</Tag> : null}
                      </div>
                      <div className="truncate text-xs text-muted" title={item.detail}>
                        {attentionKindLabel[item.kind]}
                        {item.detail ? ` · ${item.detail}` : ''}
                      </div>
                    </div>
                  </div>
                </Td>
                <Td>
                  {repos.length ? (
                    <span className="mono text-xs whitespace-nowrap" title={repos.join(', ')}>
                      {repos[0]}
                      {repos.length > 1 ? (
                        <span className="text-dim"> +{repos.length - 1}</span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-dim">—</span>
                  )}
                </Td>
                <Td>
                  <time dateTime={item.at} className="mono text-xs whitespace-nowrap text-muted">
                    {formatRelative(item.at, now)}
                  </time>
                </Td>
                <Td>
                  <div className="flex items-center justify-end gap-1">
                    {action.type === 'retry' ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        isPending={retry.isPending && retry.variables?.analyzer === action.analyzer}
                        onPress={() =>
                          retry.mutate(
                            {
                              analyzer: action.analyzer,
                              repos: item.repos.map((ref) => ref.repo),
                            },
                            {
                              onSuccess: () => notify.success('Queued again', item.title),
                              onError: onError('Not queued'),
                            },
                          )
                        }
                      >
                        {action.label}
                      </Button>
                    ) : (
                      <HrefLink href={action.href} className={buttonClass('secondary', 'sm')}>
                        {action.label}
                      </HrefLink>
                    )}
                    {item.snoozed ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Unsnooze: ${item.title}`}
                        onPress={() =>
                          unsnooze.mutate(item.id, { onError: onError('Not unsnoozed') })
                        }
                      >
                        Unsnooze
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Snooze: ${item.title}`}
                        onPress={() =>
                          snooze.mutate(
                            { id: item.id, until: snoozeUntil(new Date()) },
                            { onError: onError('Not snoozed') },
                          )
                        }
                      >
                        Snooze
                      </Button>
                    )}
                    {action.type === 'retry' ? (
                      <HrefLink
                        href={item.href}
                        aria-label={`Open: ${item.title}`}
                        className="grid size-7 place-items-center rounded-[7px] text-muted hover:bg-raise hover:text-foreground"
                      >
                        <ArrowUpRight aria-hidden className="size-3.5" />
                      </HrefLink>
                    ) : null}
                  </div>
                </Td>
              </Tr>
            )
          })}
        </tbody>
      ))}
    </Table>
  )
}

type Vulnerabilities = NonNullable<HomeView['vulnerabilities']>

function BigCount({ value, tone }: { value: number; tone?: 'danger' | 'success' }) {
  const color = tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : ''
  return <span className={`mono text-3xl font-semibold tabular ${color}`}>{value}</span>
}

function CriticalCard({ data }: { data: Vulnerabilities }) {
  const { critical } = data
  return (
    <Section
      title="Critical vulnerabilities"
      actions={
        <LinkButton to="/security" search={{ severity: ['critical'] }} variant="ghost" size="sm">
          Open Security
        </LinkButton>
      }
    >
      <div className="flex flex-col gap-3 px-3.5 py-3">
        {critical.findings ? (
          <>
            <div className="flex items-baseline gap-2">
              <BigCount value={critical.findings} tone="danger" />
              <span className="text-muted">
                in {plural(critical.repos, 'repository', 'repositories')}
              </span>
            </div>
            <ul className="flex flex-col">
              {critical.top.map((row) => (
                <li
                  key={`${row.advisory}:${row.package}`}
                  className="border-t border-line first:border-t-0"
                >
                  <HrefLink
                    href={row.href}
                    className="flex items-center gap-2.5 py-1.5 text-[12.5px] text-foreground no-underline hover:bg-raise"
                  >
                    <span className="mono truncate">{row.advisory}</span>
                    <span className="mono truncate text-muted">{row.package}</span>
                    <span className="mono ms-auto whitespace-nowrap text-dim">
                      {plural(row.repos, 'repo')}
                    </span>
                    {row.fixAvailable ? <Tag tone="success">fix available</Tag> : null}
                  </HrefLink>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="flex items-center gap-2">
            <ShieldCheck aria-hidden className="size-4 text-success" />
            <span>No critical vulnerabilities</span>
          </div>
        )}
        <span className="text-xs text-muted">
          {plural(data.scanned, 'repository', 'repositories')} scanned
          {data.notScanned ? ` · ${data.notScanned} not scanned yet` : ''}
        </span>
      </div>
    </Section>
  )
}

function OtherCard({ data }: { data: Vulnerabilities }) {
  const { other } = data
  const delta = deltaHighText(other.deltaHigh)
  return (
    <Section
      title="Other vulnerabilities"
      actions={
        <LinkButton to="/security" variant="ghost" size="sm">
          Open Security
        </LinkButton>
      }
    >
      <div className="flex flex-col gap-3 px-3.5 py-3">
        <div className="flex items-baseline gap-2">
          <BigCount value={other.findings} />
          <span className="text-muted">
            open in {plural(other.repos, 'repository', 'repositories')}
          </span>
        </div>
        {other.findings ? <SegmentBar segments={otherVulnSegments(other.severities)} /> : null}
        <div className="flex flex-wrap gap-x-4 text-xs text-muted">
          <span>
            <span className="mono text-foreground">{other.severities.high}</span> high
          </span>
          <span>
            <span className="mono text-foreground">{other.severities.medium}</span> medium
          </span>
          <span>
            <span className="mono text-foreground">{other.severities.low}</span> low
          </span>
        </div>
        {delta ? <span className="text-xs text-muted">{delta}</span> : null}
      </div>
    </Section>
  )
}

function ReviewsCard({ data }: { data: NonNullable<HomeView['reviews']> }) {
  const now = data.running + data.queued
  return (
    <Section
      title="Reviews"
      actions={
        <LinkButton to="/reviews" variant="ghost" size="sm">
          Open Reviews
        </LinkButton>
      }
    >
      <div className="grid grid-cols-3 gap-3 px-3.5 py-3">
        <div className="flex flex-col">
          <small className="text-[11px] text-dim">Now</small>
          <Link to="/reviews" className="mono text-lg font-semibold hover:underline">
            {now}
          </Link>
          <span className="text-[11px] text-muted">
            {data.running} running · {data.queued} queued
          </span>
        </div>
        <div className="flex flex-col">
          <small className="text-[11px] text-dim">Last 7 days</small>
          <span className="mono text-lg font-semibold">{data.last7d}</span>
          <span className="text-[11px] text-muted">{plural(data.findings7d, 'finding')}</span>
        </div>
        <div className="flex flex-col">
          <small className="text-[11px] text-dim">Resolved</small>
          <span className="mono text-lg font-semibold">
            {data.resolvedShare === undefined ? '—' : `${Math.round(data.resolvedShare * 100)}%`}
          </span>
          <span className="text-[11px] text-muted">of the findings' threads</span>
        </div>
      </div>
    </Section>
  )
}

function SpendBar({ spend }: { spend: HomeSpend }) {
  const segments = spendSegments(spend)
  const share = (cost: number) =>
    spend.weeklyUsd > 0 ? Math.min(100, (cost / spend.weeklyUsd) * 100) : 0
  return (
    <Section
      title="AI spend this week"
      actions={
        <LinkButton to="/ops/spend" variant="ghost" size="sm">
          Details
        </LinkButton>
      }
    >
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <div className="flex flex-wrap items-baseline gap-1.5">
          <span className="mono text-lg font-semibold tabular">{formatUsd(spend.spentUsd)}</span>
          <span className="text-muted">
            of <span className="mono">{formatUsd(spend.weeklyUsd)}</span>
          </span>
          <Tag tone={budgetTone(spend)} className="ms-auto">
            On pace for {formatUsd(spend.forecastUsd)}
          </Tag>
        </div>
        <div
          role="img"
          aria-label={`Spent ${formatUsd(spend.spentUsd)} of ${formatUsd(spend.weeklyUsd)}: ${segments.map((segment) => `${segment.label} ${formatUsd(segment.costUsd)}`).join(', ')}`}
          className="flex h-2 gap-px rounded-[4px] bg-raise shadow-[inset_0_0_0_1px_var(--line)]"
        >
          {segments.map((segment, index) => (
            <span
              key={segment.label}
              className={`block h-full ${index === 0 ? 'rounded-s-[4px]' : ''}`}
              style={{ width: `${share(segment.costUsd)}%`, background: segment.color }}
            />
          ))}
        </div>
      </div>
    </Section>
  )
}

const crumbs = [{ label: 'Overview' }] as const

const groupings: readonly { id: AttentionGrouping; label: string }[] = [
  { id: 'severity', label: 'By severity' },
  { id: 'kind', label: 'By kind' },
  { id: 'repo', label: 'By repository' },
]

function NeedsAction({ items, now }: { items: HomeAttentionItem[]; now: Date }) {
  const [grouping, setGrouping] = useState<AttentionGrouping>('severity')
  const [showSnoozed, setShowSnoozed] = useState(false)
  const open = items.filter((item) => !item.snoozed).length
  const snoozed = items.length - open
  return (
    <Section
      title="Needs action"
      count={open}
      className="min-[1100px]:col-span-2"
      actions={
        <>
          <SegmentedTabs
            aria-label="Group needs action"
            items={groupings}
            selected={grouping}
            onSelect={(id) =>
              setGrouping(groupings.find((each) => each.id === id)?.id ?? 'severity')
            }
          />
          {snoozed ? (
            <button
              type="button"
              aria-pressed={showSnoozed}
              onClick={() => setShowSnoozed(!showSnoozed)}
              className={buttonClass(showSnoozed ? 'secondary' : 'ghost', 'sm')}
            >
              Snoozed <span className="mono opacity-70">{snoozed}</span>
            </button>
          ) : null}
        </>
      }
    >
      {open || showSnoozed ? (
        <AttentionTable items={items} grouping={grouping} snoozed={showSnoozed} now={now} />
      ) : (
        <EmptyState
          icon={<CircleCheck />}
          title="All clear"
          description={`Nothing else waits for you; ${plural(snoozed, 'item is', 'items are')} snoozed.`}
        />
      )}
    </Section>
  )
}

/**
 * Overview (`/`): critical and other vulnerabilities, reviews now and over the last 7 days, what
 * needs the viewer's action and AI spend, under the repository filter.
 */
export function HomePage() {
  const repoFilter = useRepoFilter()
  const home = useHome(repoFilter.filter)
  const now = new Date()
  const data = home.data

  return (
    <Page
      crumbs={crumbs}
      title="Overview"
      repoFilter={{
        value: repoFilter.filter,
        onChange: repoFilter.setFilter,
        linked: repoFilter.linked,
      }}
    >
      {home.isError ? (
        <ErrorState error={home.error} />
      ) : !data || !repoFilter.ready ? (
        <Placeholder className="h-72" />
      ) : (
        <div className="grid items-start gap-3 min-[1100px]:grid-cols-2">
          {data.vulnerabilities ? <CriticalCard data={data.vulnerabilities} /> : null}
          {data.vulnerabilities ? <OtherCard data={data.vulnerabilities} /> : null}
          {data.reviews ? <ReviewsCard data={data.reviews} /> : null}
          {data.spend ? <SpendBar spend={data.spend} /> : null}
          {data.actions.length ? <NeedsAction items={data.actions} now={now} /> : null}
        </div>
      )}
    </Page>
  )
}
