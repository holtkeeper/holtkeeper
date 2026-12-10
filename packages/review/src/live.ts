import type { JobProgress, JobProgressStep } from '@holtkeeper/store'

import { type ReviewStage, minutesLeft } from './progress.ts'

const order = ['prepare', 'review', 'cross', 'verify', 'post'] as const

const labels: Record<(typeof order)[number], string> = {
  prepare: 'Prepare',
  review: 'Review',
  cross: 'Cross-check parts',
  verify: 'Verify findings',
  post: 'Post comments',
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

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

/** The single step a reply run (answering threads) shows. */
export const replySteps = (): JobProgressStep[] => [
  { id: 'reply', label: 'Answer replies', status: 'running' },
]

/**
 * Follows a review's stages and hands each one to `report` as job progress, with the steps, the
 * minutes left (none while preparing) and the merge request it reviews.
 */
export function liveProgress(options: {
  report: (progress: Omit<JobProgress, 'updatedAt'>) => void
  subject: NonNullable<JobProgress['subject']>
  verify: boolean
  now?: () => number
}): (stage: ReviewStage | 'prepare') => void {
  const now = options.now ?? Date.now
  let split = false
  let since: { stage: string; at: number } | undefined
  return (stage) => {
    const name = stage === 'prepare' ? 'prepare' : stage.stage
    if (stage !== 'prepare' && 'parts' in stage && stage.parts > 1) split = true
    if (since?.stage !== name) since = { stage: name, at: now() }
    const left =
      stage === 'prepare'
        ? undefined
        : minutesLeft(stage, (now() - since.at) / 60_000, options.verify)
    options.report({
      steps: liveSteps(stage, { verify: options.verify, split }),
      ...(left !== undefined && { minutesLeft: left }),
      subject: options.subject,
    })
  }
}
