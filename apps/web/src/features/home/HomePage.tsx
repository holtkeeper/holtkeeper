import type { HomeView } from '@holtkeeper/api'
import { Code, X } from 'lucide-react'
import type { ReactNode } from 'react'

import { useHideMcpBanner, useHome } from '../../api/queries.ts'
import { budgetTone, formatUsd } from '../../lib/ai-usage.ts'
import { plural } from '../../lib/format.ts'
import { firstName, greeting, homeSummary, kpiDelta, sparkPoints } from '../../lib/home.ts'
import {
  Button,
  ErrorState,
  KpiTile,
  LinkButton,
  Page,
  Placeholder,
  RepoFilterSwitch,
} from '../../ui/index.ts'
import { useRepoFilter } from '../shell/repo-filter.ts'
import { useSession } from '../shell/session.ts'
import {
  ActivityCard,
  MergeRequestsCard,
  ReleasesCard,
  ReposCard,
  SpendCard,
  VulnerabilitiesCard,
} from './HomeCards.tsx'
import { NeedsAction } from './NeedsAction.tsx'
import { dateLine, onError, percent } from './parts.tsx'

function Greeting({
  open,
  reviewed,
  repoFilter,
}: {
  open: number
  reviewed: number | undefined
  repoFilter: ReturnType<typeof useRepoFilter>
}) {
  const { principal } = useSession()
  const now = new Date()
  const name = firstName(principal?.name)
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted">{dateLine.format(now)}</span>
        <h2 className="text-[22px] leading-tight font-semibold tracking-tight">
          {greeting(now)}
          {name ? `, ${name}` : ''}
        </h2>
        <p className="text-[13px] text-muted">{homeSummary(open, reviewed)}</p>
      </div>
      <RepoFilterSwitch
        value={repoFilter.filter}
        onChange={repoFilter.setFilter}
        linked={repoFilter.linked}
      />
    </header>
  )
}

function McpBanner() {
  const hide = useHideMcpBanner()
  return (
    <aside
      aria-label="Set up MCP"
      className="flex flex-wrap items-center gap-3 rounded-[10px] border px-3.5 py-2.5"
      style={{
        borderColor: 'color-mix(in oklab, var(--code) 30%, var(--line))',
        background:
          'linear-gradient(100deg, color-mix(in oklab, var(--info) 10%, var(--sunk)), color-mix(in oklab, var(--code) 12%, var(--sunk)))',
      }}
    >
      <span
        aria-hidden
        className="grid size-8 shrink-0 place-items-center rounded-[8px] text-code"
        style={{ background: 'color-mix(in oklab, var(--code) 18%, transparent)' }}
      >
        <Code className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-[13px] font-semibold">Ask Holtkeeper from your editor</span>
        <span className="text-xs text-muted">
          Connect the MCP server to your agent: review a branch before you push, ask why a finding
          was raised, check a library before you add it.
        </span>
      </div>
      <LinkButton to="/account/$section" params={{ section: 'agents' }} variant="primary" size="sm">
        Set up MCP
      </LinkButton>
      <Button
        size="sm"
        variant="ghost"
        isIconOnly
        aria-label="Hide the MCP banner"
        isPending={hide.isPending}
        onPress={() => hide.mutate(undefined, { onError: onError('Not hidden') })}
      >
        <X className="size-3.5" />
      </Button>
    </aside>
  )
}

function Kpis({ data }: { data: HomeView }) {
  const { kpis, spend } = data
  const tiles: ReactNode[] = []
  if (kpis.reviews) {
    const delta = kpiDelta(kpis.reviews, 'percent', 'up')
    tiles.push(
      <KpiTile
        key="reviews"
        label="Reviews this week"
        value={kpis.reviews.value}
        unit="merge requests"
        tone="info"
        points={sparkPoints(kpis.reviews.series)}
        pointFormat={(value) => plural(value, 'merge request')}
        footer={<DeltaLine delta={delta} rest="vs last week" />}
      />,
    )
  }
  if (kpis.resolved) {
    const delta = kpiDelta(kpis.resolved, 'points', 'up')
    tiles.push(
      <KpiTile
        key="resolved"
        label="Findings resolved"
        value={Math.round(kpis.resolved.value * 100)}
        unit="%"
        tone="success"
        points={sparkPoints(kpis.resolved.series)}
        pointFormat={(value) => `${percent(value)} resolved`}
        footer={<DeltaLine delta={delta} rest="threads resolved in 7 days" />}
      />,
    )
  }
  if (kpis.critical) {
    const delta = kpiDelta(kpis.critical, 'count', 'down')
    tiles.push(
      <KpiTile
        key="critical"
        label="Critical vulnerabilities"
        value={kpis.critical.value}
        unit="open"
        tone={kpis.critical.value ? 'danger' : 'success'}
        points={sparkPoints(kpis.critical.series)}
        pointFormat={(value) => `${value} critical`}
        footer={<DeltaLine delta={delta} rest="since a week ago" />}
      />,
    )
  }
  if (kpis.spend && spend) {
    const tone = budgetTone(spend)
    tiles.push(
      <KpiTile
        key="spend"
        label="AI spend"
        value={spend.spentUsd}
        format={formatUsd}
        unit={`of ${formatUsd(spend.weeklyUsd)}`}
        tone="code"
        points={sparkPoints(kpis.spend.series)}
        pointFormat={formatUsd}
        footer={
          <>
            <span className={budgetText[tone]}>
              {spend.weeklyUsd > 0 ? percent(spend.spentUsd / spend.weeklyUsd) : '—'}
            </span>{' '}
            of the weekly cap,{' '}
            {tone === 'success' ? 'on track' : `on pace for ${formatUsd(spend.forecastUsd)}`}
          </>
        }
      />,
    )
  }
  if (!tiles.length) return null
  return <div className="grid gap-3 sm:grid-cols-2 min-[1100px]:grid-cols-4">{tiles}</div>
}

const deltaColor = { success: 'text-success', danger: 'text-danger' } as const

const budgetText = {
  success: 'text-foreground',
  warning: 'text-warning',
  danger: 'text-danger',
} as const

function DeltaLine({ delta, rest }: { delta: ReturnType<typeof kpiDelta>; rest: string }) {
  if (!delta) return <>{rest}</>
  const color = delta.tone === 'success' || delta.tone === 'danger' ? deltaColor[delta.tone] : ''
  return (
    <>
      <span className={`mono font-medium ${color}`}>{delta.text}</span> {rest}
    </>
  )
}

/** A wide main column and a narrower side column; one column when either is missing. */
function Columns({ main, side, hasSide }: { main: ReactNode; side: ReactNode; hasSide: boolean }) {
  if (!main || !hasSide)
    return main ?? <div className="grid items-start gap-3 min-[1100px]:grid-cols-2">{side}</div>
  return (
    <div className="grid items-start gap-3 min-[1100px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
      {main}
      <div className="flex min-w-0 flex-col gap-3">{side}</div>
    </div>
  )
}

const crumbs = [{ label: 'Overview' }] as const

/**
 * Overview (`/`): a greeting with the repository filter, the MCP banner, four headline tiles, what
 * needs the viewer's action next to their merge requests and releases waiting, review activity,
 * vulnerabilities, AI spend and the busiest repositories, all as the server let through.
 */
export function HomePage() {
  const repoFilter = useRepoFilter()
  const home = useHome(repoFilter.filter)
  const now = new Date()
  const data = home.data
  const open = data?.actions.filter((item) => !item.snoozed).length ?? 0

  return (
    <Page crumbs={crumbs} title="Overview">
      {home.isError ? (
        <ErrorState error={home.error} />
      ) : !data || !repoFilter.ready ? (
        <Placeholder className="h-72" />
      ) : (
        <>
          <Greeting
            open={open}
            reviewed={data.mergeRequests?.reviewedSinceYesterday}
            repoFilter={repoFilter}
          />
          {data.mcpBanner ? <McpBanner /> : null}
          <Kpis data={data} />
          <Columns
            main={<NeedsAction items={data.actions} now={now} />}
            side={
              <>
                {data.mergeRequests ? (
                  <MergeRequestsCard data={data.mergeRequests} now={now} />
                ) : null}
                {data.releases ? (
                  <ReleasesCard items={data.releases.items} total={data.releases.total} />
                ) : null}
              </>
            }
            hasSide={Boolean(data.mergeRequests || data.releases)}
          />
          {data.activity || data.vulnerabilities || data.spend ? (
            <Columns
              main={
                data.activity ? (
                  <ActivityCard activity={data.activity} reviews={data.reviews} />
                ) : null
              }
              side={
                <>
                  {data.vulnerabilities ? (
                    <VulnerabilitiesCard data={data.vulnerabilities} />
                  ) : null}
                  {data.spend ? <SpendCard spend={data.spend} /> : null}
                </>
              }
              hasSide={Boolean(data.vulnerabilities || data.spend)}
            />
          ) : null}
          {data.repos ? <ReposCard rows={data.repos.rows} total={data.repos.total} /> : null}
        </>
      )}
    </Page>
  )
}
