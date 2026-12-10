import type { LiveReview, LiveReviews, ReviewRow } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import type { AnalysisHead, AnalysisStore, Job, JobStore } from '@holtkeeper/store'

import { reviewRowOf } from './reviews.ts'

const FINISHED_WINDOW_MS = 60 * 60_000
const FINISHED_MAX = 20
const STALE_MS = 2 * 60_000
const HEADS_PER_REPO = 100

const repoKey = (repo: RepoRef) => `${repo.forge}:${repo.path}`

/** What a Live view keeps: readable repositories, and optionally only some authors (lowercased). */
export interface LiveFilter {
  canRead: (repo: RepoRef) => boolean
  repos?: ReadonlySet<string>
  repo?: RepoRef
  authors?: ReadonlySet<string>
}

const iidOf = (job: Job) => {
  const value = Number(job.options.mergeRequest)
  return Number.isInteger(value) && value > 0 ? value : undefined
}

const triggerOf = (job: Job) => {
  const request = job.options.request
  const via =
    typeof request === 'object' && request !== null ? Reflect.get(request, 'via') : undefined
  return typeof via === 'string' ? via : job.trigger
}

const isReply = (job: Job) => job.options.replies === true || job.options.replies === 'true'

/**
 * `LiveReviews` from the job queue and the review records: running and queued review jobs, and
 * those that finished within the last hour (at most 20, newest first). A merge request's title
 * and author come from the job's progress, else from the newest review record of it. Progress of
 * a running job older than 2 minutes is flagged `stale`.
 */
export async function liveReviews(
  source: { jobs: Pick<JobStore, 'list'>; analyses: Pick<AnalysisStore, 'heads'> },
  filter: LiveFilter,
  now: Date,
): Promise<LiveReviews> {
  const base = { analyzer: 'review', ...(filter.repo && { repo: filter.repo }) }
  const [running, queued, ended] = await Promise.all([
    source.jobs.list({ ...base, status: 'running', limit: 200 }),
    source.jobs.list({ ...base, status: 'queued', limit: 200 }),
    source.jobs.list({
      ...base,
      status: ['succeeded', 'failed', 'blocked', 'canceled'],
      limit: 100,
    }),
  ])
  const visible = (job: Job) =>
    iidOf(job) !== undefined &&
    filter.canRead(job.repo) &&
    (!filter.repos || filter.repos.has(repoKey(job.repo)))
  const since = now.getTime() - FINISHED_WINDOW_MS
  const finished = ended.filter(
    (job) => visible(job) && Date.parse(job.finishedAt ?? job.createdAt) >= since,
  )
  const jobs = [...running.filter(visible), ...queued.filter(visible), ...finished]

  const heads = new Map<string, Promise<AnalysisHead[]>>()
  const headsOf = (repo: RepoRef) => {
    const key = repoKey(repo)
    let read = heads.get(key)
    if (!read) {
      read = source.analyses.heads({ kind: 'review', repo, limit: HEADS_PER_REPO })
      heads.set(key, read)
    }
    return read
  }
  const rowOf = async (job: Job, iid: number): Promise<ReviewRow | undefined> => {
    const list = await headsOf(job.repo)
    const own = job.analysisId ? list.find((head) => head.id === job.analysisId) : undefined
    if (own) return reviewRowOf(own)
    for (const head of list) {
      const row = reviewRowOf(head)
      if (row?.mergeRequest.iid === iid) return row
    }
    return undefined
  }

  const views = await Promise.all(
    jobs.map(async (job): Promise<LiveReview> => {
      const iid = iidOf(job)!
      const row = await rowOf(job, iid)
      const subject = job.progress?.subject
      const title = subject?.title ?? row?.mergeRequest.title
      const author = subject?.author ?? row?.mergeRequest.author
      const url = subject?.url ?? (row?.mergeRequest.url || undefined)
      const own = job.analysisId !== undefined && row?.analysisId === job.analysisId
      const stale =
        job.status === 'running' &&
        job.progress !== undefined &&
        now.getTime() - Date.parse(job.progress.updatedAt) > STALE_MS
      return {
        jobId: job.id,
        repo: { forge: job.repo.forge, path: job.repo.path },
        mergeRequest: {
          iid,
          ...(title && { title }),
          ...(author && { author }),
          ...(url && { url }),
        },
        kind: isReply(job) ? 'reply' : 'review',
        trigger: triggerOf(job),
        status: job.status,
        createdAt: job.createdAt,
        ...(job.startedAt && { startedAt: job.startedAt }),
        ...(job.finishedAt && { finishedAt: job.finishedAt }),
        ...(job.progress && { progress: job.progress }),
        ...(stale && { stale: true as const }),
        ...(job.analysisId && { analysisId: job.analysisId }),
        ...(own && row && { verdict: row.verdict, findings: row.findings }),
        ...(job.status !== 'succeeded' && job.error && { error: job.error }),
      }
    }),
  )
  const mine = (view: LiveReview) =>
    !filter.authors || filter.authors.has(view.mergeRequest.author?.toLowerCase() ?? '')
  const kept = views.filter(mine)
  return {
    running: kept.filter((view) => view.status === 'running'),
    queued: kept
      .filter((view) => view.status === 'queued')
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
    finished: kept
      .filter((view) => view.status !== 'running' && view.status !== 'queued')
      .toSorted((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
      .slice(0, FINISHED_MAX),
  }
}
