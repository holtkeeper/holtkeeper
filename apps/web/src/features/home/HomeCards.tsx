import type {
  HomeMergeRequests,
  HomeRelease,
  HomeRepoRow,
  HomeReviewActivity,
  HomeSpend,
  HomeView,
} from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

import { budgetTone, formatUsd } from '../../lib/ai-usage.ts'
import { formatDayLabel, formatRelative, plural } from '../../lib/format.ts'
import {
  bumpTone,
  deltaHighText,
  mergeRequestTag,
  minutesText,
  releaseChanges,
  reviewModeTag,
  severitySlices,
  spendSegments,
  weekdayInitial,
} from '../../lib/home.ts'
import { parseRepoKey } from '../../lib/repo.ts'
import { Donut, Legend, LinkButton, Tag } from '../../ui/index.ts'
import { Sparkline } from '../../ui/Sparkline.tsx'
import { RepoAvatar } from '../repos/RepoAvatar.tsx'
import { HrefLink, RepoName, Section, percent, repoPath } from './parts.tsx'

/** The viewer's own merge requests with their review status. */
export function MergeRequestsCard({ data, now }: { data: HomeMergeRequests; now: Date }) {
  return (
    <Section
      title="Your merge requests"
      {...(data.total > data.items.length ? { count: data.total } : {})}
      actions={
        <LinkButton to="/reviews" search={{ scope: 'mine' }} variant="ghost" size="sm">
          All reviews
        </LinkButton>
      }
    >
      {data.items.length ? (
        <ul className="flex flex-col">
          {data.items.map((item) => {
            const tag = mergeRequestTag(item)
            const title = <span className="truncate font-medium">{item.title}</span>
            return (
              <li
                key={`${item.repo}!${item.iid}`}
                className="flex items-center gap-3 border-t border-line px-3.5 py-2 first:border-t-0"
              >
                <div className="flex min-w-0 flex-1 flex-col">
                  {item.url ? (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="min-w-0 truncate hover:underline"
                    >
                      {title}
                    </a>
                  ) : (
                    title
                  )}
                  <span className="truncate text-xs text-muted">
                    <span className="mono">
                      {repoPath(item.repo)} !{item.iid}
                    </span>{' '}
                    · {item.status === 'reviewing' ? 'queued' : 'reviewed'}{' '}
                    {formatRelative(item.at, now)}
                  </span>
                </div>
                <Tag tone={tag.tone} dot>
                  {tag.label}
                </Tag>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="px-3.5 py-3 text-xs text-muted">
          No reviews of your merge requests in the last 14 days.
        </p>
      )}
    </Section>
  )
}

/** Release merge requests and versions waiting. */
export function ReleasesCard({ items, total }: { items: HomeRelease[]; total: number }) {
  return (
    <Section
      title="Releases waiting"
      {...(total > items.length ? { count: total } : {})}
      actions={
        <LinkButton to="/releases" variant="ghost" size="sm">
          Releases
        </LinkButton>
      }
    >
      {items.length ? (
        <ul className="flex flex-col">
          {items.map((release) => (
            <li
              key={release.repo}
              className="flex items-center gap-3 border-t border-line px-3.5 py-2 first:border-t-0"
            >
              <HrefLink
                href={release.href}
                className="mono min-w-0 flex-1 truncate font-medium hover:underline"
                title={release.repo}
              >
                {repoPath(release.repo)}
              </HrefLink>
              <span className="shrink-0 text-xs text-muted">
                {release.request ? (
                  <a
                    href={release.request.url}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline"
                  >
                    !{release.request.iid}
                  </a>
                ) : null}
                {release.request ? ' · ' : ''}
                {releaseChanges(release)}
              </span>
              {release.next ? (
                <Tag tone={bumpTone(release.bump)} mono>
                  {release.next}
                  {release.bump ? ` · ${release.bump}` : ''}
                </Tag>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3.5 py-3 text-xs text-muted">No release waits for a version.</p>
      )}
    </Section>
  )
}

const activityLegend = [
  { label: 'Merge requests reviewed', color: 'var(--info)' },
  { label: 'Findings', color: 'color-mix(in oklab, var(--code) 55%, transparent)' },
] as const

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-[8px] bg-raise/60 px-3 py-2">
      <span className="text-[11px] text-dim">{label}</span>
      <span className="mono text-[17px] font-semibold tabular">{children}</span>
    </div>
  )
}

/** Reviews and findings per day over 14 days with the review speed numbers. */
export function ActivityCard({
  activity,
  reviews,
}: {
  activity: HomeReviewActivity
  reviews: HomeView['reviews']
}) {
  const data = activity.days
  const total = activity.days.reduce((sum, day) => sum + day.reviewed, 0)
  return (
    <Section
      title="Review activity · 14 days"
      caption={<Legend items={activityLegend} label="Review activity legend" />}
      actions={
        <LinkButton to="/reviews/stats" variant="ghost" size="sm">
          Statistics
        </LinkButton>
      }
    >
      <div className="flex flex-col gap-3 px-3.5 py-3">
        <div
          role="img"
          aria-label={`Reviews and findings per day over the last 14 days: ${total} merge requests reviewed`}
          className="h-44"
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barGap={2}>
              <XAxis
                dataKey="day"
                tickFormatter={weekdayInitial}
                tickLine={false}
                axisLine={false}
                interval={0}
                tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
              />
              <YAxis hide allowDecimals={false} />
              <Tooltip
                cursor={{ fill: 'var(--raise)' }}
                content={({ active, label }) => {
                  const row = data.find((day) => day.day === label)
                  if (!active || !row) return null
                  return (
                    <div className="rounded-lg border border-border bg-overlay px-2.5 py-1.5 text-xs shadow-overlay">
                      <div className="mb-0.5 font-medium">{formatDayLabel(row.day)}</div>
                      <div className="tabular">
                        {plural(row.reviewed, 'merge request')} reviewed
                      </div>
                      <div className="tabular text-muted">{plural(row.findings, 'finding')}</div>
                    </div>
                  )
                }}
              />
              <Bar
                dataKey="reviewed"
                fill={activityLegend[0].color}
                radius={[4, 4, 0, 0]}
                maxBarSize={14}
              />
              <Bar
                dataKey="findings"
                fill={activityLegend[1].color}
                radius={[4, 4, 0, 0]}
                maxBarSize={14}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Median time to review">
            {activity.medianMinutes === undefined ? '—' : minutesText(activity.medianMinutes)}
          </Stat>
          <Stat label="Findings dismissed">
            {activity.dismissedShare === undefined ? '—' : percent(activity.dismissedShare)}
          </Stat>
          <Stat label="Running now">
            {reviews ? (
              <Link to="/reviews" className="hover:underline">
                {reviews.running}
                <span className="ms-1.5 text-xs font-normal text-muted">
                  + {reviews.queued} queued
                </span>
              </Link>
            ) : (
              '—'
            )}
          </Stat>
        </div>
        {activity.partial ? (
          <span className="text-xs text-muted">
            Too many reviews to count them all; the oldest days may be short.
          </span>
        ) : null}
      </div>
    </Section>
  )
}

type Vulnerabilities = NonNullable<HomeView['vulnerabilities']>

/** Open vulnerabilities by severity and the top critical advisories. */
export function VulnerabilitiesCard({ data }: { data: Vulnerabilities }) {
  const slices = severitySlices(data)
  const delta = deltaHighText(data.other.deltaHigh)
  return (
    <Section
      title="Vulnerabilities"
      actions={
        <LinkButton to="/security" variant="ghost" size="sm">
          Security
        </LinkButton>
      }
    >
      <div className="flex flex-col gap-3 px-3.5 py-3">
        <div className="flex items-center gap-5">
          <Donut slices={slices} label="Open vulnerabilities by severity" caption="open" />
          <ul className="flex min-w-0 flex-1 flex-col gap-1.5 text-[12.5px]">
            {slices.map((slice) => (
              <li key={slice.label} className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-[2px]"
                  style={{ background: slice.color }}
                />
                <span className="text-muted">{slice.label}</span>
                <span className="mono ms-auto tabular">{slice.value}</span>
              </li>
            ))}
          </ul>
        </div>
        {data.critical.top.length ? (
          <ul className="flex flex-col">
            {data.critical.top.slice(0, 3).map((row) => (
              <li
                key={`${row.advisory}:${row.package}`}
                className="border-t border-line first:border-t-0"
              >
                <HrefLink
                  href={row.href}
                  className="flex items-center gap-2 py-1.5 text-[12px] text-foreground no-underline hover:bg-raise"
                >
                  <span className="mono truncate text-danger">{row.advisory}</span>
                  <span className="mono truncate text-muted">{row.package}</span>
                  <span className="mono ms-auto whitespace-nowrap text-dim">
                    {plural(row.repos, 'repo')}
                  </span>
                  {row.fixAvailable ? <Tag tone="success">fix</Tag> : null}
                </HrefLink>
              </li>
            ))}
          </ul>
        ) : data.critical.findings === 0 ? (
          <span className="flex items-center gap-2 text-xs">
            <ShieldCheck aria-hidden className="size-3.5 text-success" />
            No critical vulnerabilities
          </span>
        ) : null}
        <span className="text-xs text-muted">
          {plural(data.scanned, 'repository', 'repositories')} scanned
          {data.notScanned ? ` · ${data.notScanned} not scanned yet` : ''}
          {delta ? ` · ${delta}` : ''}
        </span>
      </div>
    </Section>
  )
}

const spendColors = [
  'var(--code)',
  'var(--info)',
  'var(--brand)',
  'var(--ok)',
  'var(--dim)',
] as const

/** This week's AI spend by feature against the weekly cap. */
export function SpendCard({ spend }: { spend: HomeSpend }) {
  const segments = spendSegments(spend).map((segment, index) =>
    Object.assign(segment, { color: spendColors[Math.min(index, spendColors.length - 1)]! }),
  )
  const share = (cost: number) =>
    spend.weeklyUsd > 0 ? Math.min(100, (cost / spend.weeklyUsd) * 100) : 0
  return (
    <Section
      title="AI spend this week"
      caption={
        <>
          <span className="mono text-foreground">{formatUsd(spend.spentUsd)}</span> of{' '}
          <span className="mono">{formatUsd(spend.weeklyUsd)}</span>
        </>
      }
      actions={
        <LinkButton to="/ops/spend" variant="ghost" size="sm">
          Details
        </LinkButton>
      }
    >
      <div className="flex flex-col gap-2.5 px-3.5 py-3">
        <div
          role="img"
          aria-label={`Spent ${formatUsd(spend.spentUsd)} of ${formatUsd(spend.weeklyUsd)}: ${segments.map((segment) => `${segment.label} ${formatUsd(segment.costUsd)}`).join(', ')}`}
          className="flex h-2 gap-px overflow-hidden rounded-[4px] bg-raise shadow-[inset_0_0_0_1px_var(--line)]"
        >
          {segments.map((segment) => (
            <span
              key={segment.label}
              className="block h-full"
              style={{ width: `${share(segment.costUsd)}%`, background: segment.color }}
            />
          ))}
        </div>
        <Legend
          label="Spend by feature"
          items={segments.map((segment) => ({
            color: segment.color,
            label: (
              <>
                {segment.label}{' '}
                <span className="mono text-foreground">{formatUsd(segment.costUsd)}</span>
              </>
            ),
          }))}
        />
        <span className="text-xs text-muted">
          <Tag tone={budgetTone(spend)}>On pace for {formatUsd(spend.forecastUsd)}</Tag>
        </span>
      </div>
    </Section>
  )
}

/** The busiest repositories of the filter. */
export function ReposCard({ rows, total }: { rows: HomeRepoRow[]; total: number }) {
  return (
    <Section
      title="Your repositories"
      caption={total > rows.length ? `busiest ${rows.length} of ${total}` : undefined}
      actions={
        <LinkButton to="/repos" variant="ghost" size="sm">
          All repositories
        </LinkButton>
      }
    >
      <div className="overflow-x-auto">
        <div
          role="table"
          aria-label="Your repositories"
          className="flex min-w-[40rem] flex-col px-3.5 pb-1"
        >
          <div
            role="row"
            className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1.2fr)_4.5rem_5rem_8rem] gap-3 py-2 text-[11px] font-medium tracking-wide text-dim uppercase"
          >
            <span role="columnheader">Repository</span>
            <span role="columnheader">Reviews</span>
            <span role="columnheader">Critical</span>
            <span role="columnheader">Findings</span>
            <span role="columnheader">Reviews · 4 weeks</span>
          </div>
          {rows.map((row) => {
            const mode = reviewModeTag(row.review)
            const ref = parseRepoKey(row.repo)
            return (
              <div
                role="row"
                key={row.repo}
                className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1.2fr)_4.5rem_5rem_8rem] items-center gap-3 border-t border-line py-2 text-[12.5px]"
              >
                <span role="cell" className="flex min-w-0 items-center gap-2">
                  {ref ? <RepoAvatar repo={ref} size="sm" /> : null}
                  <RepoName repo={row.repo} />
                </span>
                <span role="cell" className="min-w-0">
                  <Tag tone={mode.tone} dot>
                    {mode.label}
                  </Tag>
                </span>
                <span
                  role="cell"
                  className={`mono tabular ${row.critical ? 'font-semibold text-danger' : 'text-dim'}`}
                >
                  {row.critical === undefined || row.critical === 0 ? '—' : row.critical}
                </span>
                <span role="cell" className="mono tabular text-muted">
                  {row.findings === undefined ? '—' : row.findings}
                </span>
                <span role="cell">
                  {row.weeks ? (
                    <Sparkline
                      points={row.weeks.map((value, index) => ({
                        at: new Date(Date.now() - (3 - index) * 7 * 86_400_000).toISOString(),
                        value,
                      }))}
                      label={`Reviews per week in ${repoPath(row.repo)}`}
                      color="var(--info)"
                      height={24}
                      format={(value) => plural(value, 'merge request')}
                    />
                  ) : (
                    <span className="text-dim">—</span>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </Section>
  )
}
