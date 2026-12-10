import type { ActivityPeriod, LiveReview, RepoRef, ReviewScope } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'

import { useReviewsLive } from '../../api/queries.ts'
import { plural } from '../../lib/format.ts'
import { repoSplat } from '../../lib/repo.ts'
import {
  type StepSegment,
  liveRowOf,
  stepSegments,
  verdictLabel,
  verdictTone,
} from '../../lib/reviews.ts'
import type { StatusTone } from '../../ui/colors.ts'
import { ErrorState, Panel, Placeholder, Tag, TickStrip } from '../../ui/index.ts'

const stepTone: Record<StepSegment['state'], StatusTone | 'skipped'> = {
  done: 'success',
  running: 'accent',
  pending: 'skipped',
}

function Steps({ review }: { review: LiveReview }) {
  const steps = stepSegments(review.progress)
  if (!steps.length) return null
  const running = steps.find((step) => step.state === 'running')
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <TickStrip
        aria-label={`Steps: ${steps.map((step) => `${step.label} ${step.state}`).join(', ')}`}
        ticks={steps.map((step) => ({ tone: stepTone[step.state], label: step.label }))}
        className="max-w-72"
      />
      {running ? (
        <span className="truncate text-[11px] text-muted">
          {running.label}
          {running.detail ? ` · ${running.detail}` : ''}
        </span>
      ) : null}
    </div>
  )
}

function LiveRowView({ review, showRepo }: { review: LiveReview; showRepo: boolean }) {
  const row = liveRowOf(review)
  const queued = review.status === 'queued'
  return (
    <li className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-line py-2.5 first:border-t-0">
      <div className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          {review.mergeRequest.url ? (
            <a
              href={review.mergeRequest.url}
              target="_blank"
              rel="noreferrer"
              className="truncate hover:underline"
            >
              {row.title}
            </a>
          ) : (
            <span className="truncate">{row.title}</span>
          )}
          <span className="mono text-[12px] text-dim">{row.iid}</span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-[11px] text-muted">
          {showRepo ? (
            <Link
              to="/repos/$"
              params={{ _splat: repoSplat(review.repo) }}
              search={{ tab: 'reviews' }}
              className="mono hover:underline"
            >
              {review.repo.path}
            </Link>
          ) : null}
          {row.author ? <span>{row.author}</span> : null}
          <Tag>{row.trigger}</Tag>
        </span>
      </div>
      {queued ? <span className="text-xs text-muted">Waiting</span> : <Steps review={review} />}
      <span className="flex flex-col items-end text-[11px] text-muted">
        <span className="mono">
          {queued ? `queued ${row.elapsed} min ago` : `${row.elapsed} min`}
        </span>
        {row.staleFor !== undefined ? (
          <Tag tone="warning">no update for {row.staleFor} min</Tag>
        ) : row.minutesLeft !== undefined ? (
          <span className="mono">~{row.minutesLeft} min left</span>
        ) : null}
      </span>
    </li>
  )
}

function FinishedRow({ review, showRepo }: { review: LiveReview; showRepo: boolean }) {
  const row = liveRowOf(review)
  return (
    <li className="flex items-center gap-3 border-t border-line py-2 text-xs first:border-t-0">
      {review.verdict ? (
        <Tag tone={verdictTone[review.verdict]} dot>
          {verdictLabel[review.verdict]}
        </Tag>
      ) : review.status === 'failed' ? (
        <Tag tone="danger" dot>
          Failed
        </Tag>
      ) : (
        <Tag>{review.status}</Tag>
      )}
      <span className="min-w-0 flex-1 truncate">
        {review.analysisId ? (
          <Link to="/analyses/$id" params={{ id: review.analysisId }} className="hover:underline">
            {row.title}
          </Link>
        ) : (
          row.title
        )}{' '}
        <span className="mono text-dim">{row.iid}</span>
        {showRepo ? <span className="mono text-dim"> · {review.repo.path}</span> : null}
      </span>
      {review.findings !== undefined ? (
        <span className="mono text-muted">{plural(review.findings, 'finding')}</span>
      ) : null}
    </li>
  )
}

/**
 * Review jobs running and queued now, with a step strip per running review, then the ones that
 * finished in the last hour; of one repository with `repo`, else narrowed by `scope`.
 */
export function LiveReviews({
  scope,
  period,
  repo,
}: {
  scope?: ReviewScope
  period?: ActivityPeriod
  repo?: RepoRef
}) {
  const live = useReviewsLive({
    ...(scope && { scope }),
    ...(scope === 'active' && period && { period }),
    ...(repo && { repo }),
  })
  if (live.isPending) return <Placeholder className="h-24" />
  if (live.isError) return <ErrorState error={live.error} />
  const { running, queued, finished } = live.data
  const showRepo = repo === undefined
  const now = [...running, ...queued]
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Panel
        variant="flush"
        title="Running"
        description={
          now.length
            ? `${running.length} running · ${queued.length} queued`
            : 'No review runs right now'
        }
      >
        {now.length ? (
          <ul className="flex flex-col">
            {now.map((review) => (
              <LiveRowView key={review.jobId} review={review} showRepo={showRepo} />
            ))}
          </ul>
        ) : null}
      </Panel>
      <Panel
        variant="flush"
        title="Recent"
        description={
          finished.length ? 'Finished in the last hour' : 'Nothing finished in the last hour'
        }
      >
        {finished.length ? (
          <ul className="flex flex-col">
            {finished.map((review) => (
              <FinishedRow key={review.jobId} review={review} showRepo={showRepo} />
            ))}
          </ul>
        ) : null}
      </Panel>
    </div>
  )
}
