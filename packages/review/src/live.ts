import type { JobProgress, JobProgressStep } from '@holtkeeper/store'

import { englishReviewMessages } from './messages.ts'
import { formatDuration } from './size.ts'
import { type ReviewStage, minutesLeft } from './stages.ts'

const order = ['prepare', 'review', 'cross', 'verify', 'post'] as const

const labels: Record<(typeof order)[number], string> = {
  prepare: englishReviewMessages.t('step.prepare'),
  review: englishReviewMessages.t('step.review'),
  cross: englishReviewMessages.t('step.cross'),
  verify: englishReviewMessages.t('step.verify'),
  post: englishReviewMessages.t('step.post'),
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * Steps as one text row, the way review notes show them: `✓ Prepare · **● Review** · Cross-check ·
 * Verify · Post`, done steps checked, the running one bold with its detail in parentheses.
 */
export function stepRow(
  steps: readonly Pick<JobProgressStep, 'label' | 'status' | 'detail'>[],
): string {
  return steps
    .map((step) =>
      step.status === 'done'
        ? `✓ ${step.label}`
        : step.status === 'running'
          ? `**● ${step.label}**${step.detail ? ` (${step.detail})` : ''}`
          : step.label,
    )
    .join(' · ')
}

/**
 * The steps a review job shows in live views at `stage`, with stable ids `prepare` (checkout,
 * rules, plan), `review`, `cross` (only when `split`), `verify` (only when `verify`) and `post`.
 * Steps before `stage` are done, later ones pending.
 */
export function liveSteps(
  stage: ReviewStage | 'prepare',
  options: { verify: boolean; split: boolean },
): JobProgressStep[] {
  const current = stage === 'prepare' ? 'prepare' : stage.stage
  const at = order.indexOf(current)
  return order
    .filter((id) => (id !== 'cross' || options.split) && (id !== 'verify' || options.verify))
    .map((id) => {
      const index = order.indexOf(id)
      const status = index < at ? 'done' : index === at ? 'running' : 'pending'
      const detail =
        stage !== 'prepare' && id === 'review' && stage.stage === 'review' && stage.parts > 1
          ? `${stage.done} of ${stage.parts} parts`
          : stage !== 'prepare' && id === 'verify' && stage.stage === 'verify'
            ? plural(stage.findings, 'finding')
            : undefined
      return { id, label: labels[id], status, ...(detail && { detail }) }
    })
}

/** State of one box of the step panel (`boxSteps`). */
export type BoxState = 'done' | 'running' | 'pending' | 'failed' | 'canceled' | 'skipped'

/** One box of the step panel: a step of `liveSteps` with its state. */
export interface BoxStep {
  id: (typeof order)[number]
  label: string
  state: BoxState
  detail?: string
}

/**
 * The five boxes the step panel draws for `steps` (as `liveSteps` gives them), always Prepare,
 * Review, Cross-check, Verify and Post so the row never jumps: a step `liveSteps` left out is
 * `pending` while it may still come (Cross-check before the review knows its parts) and `skipped`
 * once it will not; without steps every box is `pending`. `end` marks how the review ended: the
 * running step (else the first one not done) becomes `failed` or `canceled` and the steps after it
 * were never reached, so none of them is `skipped`; `done` checks every step but skipped ones.
 */
export function boxSteps(
  steps: readonly Pick<JobProgressStep, 'id' | 'status' | 'detail'>[],
  end?: 'done' | 'failed' | 'canceled',
): BoxStep[] {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const reviewStarted = (byId.get('review')?.status ?? 'pending') !== 'pending'
  const boxes = order.map((id): BoxStep => {
    const step = byId.get(id)
    const state: BoxState = step
      ? step.status
      : steps.length === 0 || (id === 'cross' && !reviewStarted)
        ? 'pending'
        : 'skipped'
    return { id, label: labels[id], state, ...(step?.detail && { detail: step.detail }) }
  })
  if (!end) return boxes
  if (end === 'done')
    return boxes.map(({ detail: _detail, ...box }) =>
      box.state === 'skipped' ? box : { ...box, state: 'done' },
    )
  const running = boxes.findIndex((box) => box.state === 'running')
  const at = Math.max(0, running >= 0 ? running : boxes.findIndex((box) => box.state !== 'done'))
  return boxes.map((box, index) =>
    index === at
      ? { ...box, state: end }
      : index > at && box.state === 'skipped'
        ? { ...box, state: 'pending' }
        : box,
  )
}

const english = englishReviewMessages

/** A step detail as `liveSteps` writes it ("2 of 5 parts", "3 findings"), as the step panel says it. */
export function stepDetailText(detail: string): string {
  const parts = /^(\d+) of (\d+) parts$/.exec(detail)
  if (parts) return english.t('steps.parts', { done: Number(parts[1]), parts: Number(parts[2]) })
  const found = /^(\d+) findings?$/.exec(detail)
  if (found) return english.t('steps.findings', { count: Number(found[1]) })
  return detail
}

/**
 * The step panel's boxes (`boxSteps`) with labels and details as the panel draws them; the panel
 * is English in every review language.
 */
export function localBoxes(
  steps: readonly Pick<JobProgressStep, 'id' | 'status' | 'detail'>[],
  end: 'done' | 'failed' | 'canceled' | undefined,
): BoxStep[] {
  return boxSteps(steps, end).map((box) => ({
    ...box,
    ...(box.detail && { detail: stepDetailText(box.detail) }),
  }))
}

/** Words of the box states the step panel image draws. */
export const stepStateWords: Readonly<Record<BoxState, string>> = {
  done: english.t('steps.state.done'),
  running: english.t('steps.state.running'),
  pending: english.t('steps.state.pending'),
  failed: english.t('steps.state.failed'),
  canceled: english.t('steps.state.canceled'),
  skipped: english.t('steps.state.skipped'),
}

/** "~6 min left": the time left the step panel draws in the running step, at least a minute. */
export const stepsLeftText = (minutes: number) =>
  english.t('progress.left', {
    time: formatDuration(Math.max(1, Math.round(minutes)), english),
  })

const STATE_MARKS: Readonly<Record<Exclude<BoxState, 'skipped'>, string>> = {
  done: '✅',
  running: '🔵',
  pending: '⚪',
  failed: '❌',
  canceled: '⏹️',
}

/**
 * The review steps as one markdown line, English in every review language: `✅ Prepare · ✅ Review
 * · ~~Cross-check~~ · 🔵 **Verify** — 20 findings, ~2 min left · ⚪ Post`. Always the five boxes of
 * `boxSteps` (with `end` as there): done ✅, running 🔵 with its label bold and its detail and
 * `left` after a dash, pending ⚪, failed ❌, canceled ⏹️, skipped struck through without a mark.
 * Emoji are plain characters, so forges render them as text.
 */
export function stepsLine(
  steps: readonly Pick<JobProgressStep, 'id' | 'status' | 'detail'>[],
  options: { end?: 'done' | 'failed' | 'canceled'; left?: string } = {},
): string {
  return localBoxes(steps, options.end)
    .map((box) => {
      if (box.state === 'skipped') return `~~${box.label}~~`
      if (box.state !== 'running') return `${STATE_MARKS[box.state]} ${box.label}`
      const extra = [box.detail, options.left].filter(Boolean).join(', ')
      return `${STATE_MARKS.running} **${box.label}**${extra ? ` — ${extra}` : ''}`
    })
    .join(' · ')
}

/** The single step a reply run (answering threads) shows. */
export const replySteps = (): JobProgressStep[] => [
  { id: 'reply', label: 'Answer replies', status: 'running' },
]

/**
 * Agents working at `stage`: the part passes still running of all parts while a split review
 * runs, otherwise the one pass. `undefined` while preparing and posting.
 */
function liveAgents(
  stage: ReviewStage | 'prepare',
): { running: number; total: number } | undefined {
  if (stage === 'prepare' || stage.stage === 'post') return undefined
  if (stage.stage === 'review' && stage.parts > 1)
    return { running: Math.max(0, stage.parts - stage.done), total: stage.parts }
  return { running: 1, total: 1 }
}

/** How often the minutes left are reported again while one stage runs. */
const REFRESH_MS = 60_000
/** Refreshes stop after this many, so a run that never reports its end leaves no timer behind. */
const MAX_REFRESHES = 90

/**
 * Follows a review's stages and hands each one to `report` as job progress, with the steps, the
 * minutes left (none while preparing), the agents working (`liveAgents`; the total stays the
 * largest seen, so it never shrinks after a split review), the findings so far (candidates of the
 * finished part passes, then the findings being verified) and the merge request it reviews. While
 * a stage runs the same stage is reported again about once a minute, so the minutes left move in
 * live views (notes ignore reports that only move the time); that stops at the post stage, when
 * `signal` aborts, or after an hour and a half.
 */
export function liveProgress(options: {
  report: (progress: Omit<JobProgress, 'updatedAt'>) => void
  subject: NonNullable<JobProgress['subject']>
  verify: boolean
  now?: () => number
  signal?: AbortSignal
  /** Refresh interval; default a minute. */
  refreshMs?: number
}): (stage: ReviewStage | 'prepare') => void {
  const now = options.now ?? Date.now
  let split = false
  let findings: number | undefined
  let total = 0
  let since: { stage: string; at: number } | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let refreshes = 0
  let last: ReviewStage | 'prepare' | undefined
  const stop = () => {
    if (timer) clearInterval(timer)
    timer = undefined
  }
  options.signal?.addEventListener('abort', stop, { once: true })
  const send = (stage: ReviewStage | 'prepare') => {
    const name = stage === 'prepare' ? 'prepare' : stage.stage
    if (stage !== 'prepare' && 'parts' in stage && stage.parts > 1) split = true
    if (since?.stage !== name) since = { stage: name, at: now() }
    const left =
      stage === 'prepare'
        ? undefined
        : minutesLeft(stage, (now() - since.at) / 60_000, options.verify)
    const working = liveAgents(stage)
    if (working) total = Math.max(total, working.total)
    const agents = working
      ? { running: working.running, total: Math.max(total, working.total) }
      : total
        ? { running: 0, total }
        : undefined
    if (stage !== 'prepare' && stage.stage === 'verify') findings = stage.findings
    if (stage !== 'prepare' && stage.stage === 'review' && stage.findings !== undefined)
      findings = stage.findings
    options.report({
      steps: liveSteps(stage, { verify: options.verify, split }),
      ...(left !== undefined && { minutesLeft: left }),
      ...(agents && { agents }),
      ...(findings !== undefined && { findings }),
      subject: options.subject,
    })
  }
  return (stage) => {
    last = stage
    send(stage)
    if (stage !== 'prepare' && stage.stage === 'post') return stop()
    if (timer || options.signal?.aborted) return
    timer = setInterval(() => {
      refreshes += 1
      if (refreshes > MAX_REFRESHES || options.signal?.aborted || !last) return stop()
      send(last)
    }, options.refreshMs ?? REFRESH_MS)
    timer.unref?.()
  }
}
