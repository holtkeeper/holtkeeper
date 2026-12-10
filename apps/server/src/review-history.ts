import type { Discussion, RepoRef } from '@holtkeeper/forge'
import type { ReviewHistory } from '@holtkeeper/review-ui'
import type { Store } from '@holtkeeper/store'
import { z } from 'zod'

import { repoKey } from './context.ts'
import { isBotAuthor } from './review-intro.ts'

/** Samples kept per repository, newest last. */
const KEEP = 30
/** Samples needed before the estimate is calibrated. */
const MIN_SAMPLES = 5
/** A review span longer than this counts as this long: people pause between notes. */
const MAX_SPAN_MINUTES = 120
/** Reading before the first note. */
const LEAD_MINUTES = 5

const sampleSchema = z.object({
  mergeRequest: z.number().int(),
  lines: z.number().int().positive(),
  minutes: z.number().positive(),
})

const samplesSchema = z.array(sampleSchema)

const keyOf = (repo: RepoRef) => `review-history:${repoKey(repo)}`

/**
 * Minutes people spent reviewing a merged merge request, read from its threads: from the first to
 * the last note by someone other than its author and bots (`isBotAuthor`, Holtkeeper's own notes),
 * plus 5 minutes of reading before the first, capped at 2 hours. `undefined` when nobody else
 * wrote.
 */
export function humanReviewMinutes(
  discussions: readonly Discussion[],
  author: string,
  bot?: string,
): number | undefined {
  const times = discussions
    .flatMap((discussion) => discussion.notes)
    .filter(
      (note) =>
        !note.system &&
        note.author.toLowerCase() !== author.toLowerCase() &&
        !isBotAuthor(note.author, bot) &&
        !note.body.includes('<!-- holtkeeper:'),
    )
    .map((note) => Date.parse(note.createdAt))
    .filter(Number.isFinite)
  if (!times.length) return undefined
  const span = (Math.max(...times) - Math.min(...times)) / 60_000
  return Math.min(MAX_SPAN_MINUTES, span + LEAD_MINUTES)
}

/**
 * Keeps how long people took to review merge request `mergeRequest` of `repo` for `lines`
 * readable changed lines (the last 30 per repository, one per merge request).
 */
export async function recordReviewSpan(
  store: Pick<Store, 'kv'>,
  repo: RepoRef,
  sample: { mergeRequest: number; lines: number; minutes: number },
): Promise<void> {
  const kv = store.kv
  if (!kv || sample.lines <= 0 || sample.minutes <= 0) return
  const current = samplesSchema.safeParse(await kv.get(keyOf(repo))).data ?? []
  const next = [...current.filter((each) => each.mergeRequest !== sample.mergeRequest), sample]
  await kv.set(keyOf(repo), next.slice(-KEEP))
}

/**
 * The past review speed of `repo` for `estimateReview`: the median minutes per readable line over
 * the kept samples, once there are at least 5. `undefined` before that or without a KV store.
 */
export async function reviewHistoryOf(
  store: Pick<Store, 'kv'>,
  repo: RepoRef,
): Promise<ReviewHistory | undefined> {
  const samples = samplesSchema.safeParse(await store.kv?.get(keyOf(repo))).data ?? []
  if (samples.length < MIN_SAMPLES) return undefined
  const rates = samples.map((each) => each.minutes / each.lines).toSorted((a, b) => a - b)
  const mid = Math.floor(rates.length / 2)
  const median =
    rates.length % 2 ? (rates[mid] ?? 0) : ((rates[mid - 1] ?? 0) + (rates[mid] ?? 0)) / 2
  return median > 0 ? { medianMinutesPerReadableLine: median } : undefined
}
