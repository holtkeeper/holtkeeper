import type { JobProgress, JobProgressStep } from '@holtkeeper/store'

import { englishReviewMessages } from './messages.ts'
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

/**
 * Follows a review's stages and hands each one to `report` as job progress, with the steps, the
 * minutes left (none while preparing), the agents working (`liveAgents`), the findings being
 * verified and the merge request it reviews.
 */
export function liveProgress(options: {
  report: (progress: Omit<JobProgress, 'updatedAt'>) => void
  subject: NonNullable<JobProgress['subject']>
  verify: boolean
  now?: () => number
}): (stage: ReviewStage | 'prepare') => void {
  const now = options.now ?? Date.now
  let split = false
  let findings: number | undefined
  let total = 0
  let since: { stage: string; at: number } | undefined
  return (stage) => {
    const name = stage === 'prepare' ? 'prepare' : stage.stage
    if (stage !== 'prepare' && 'parts' in stage && stage.parts > 1) split = true
    if (since?.stage !== name) since = { stage: name, at: now() }
    const left =
      stage === 'prepare'
        ? undefined
        : minutesLeft(stage, (now() - since.at) / 60_000, options.verify)
    const working = liveAgents(stage)
    if (working) total = Math.max(total, working.total)
    const agents = working ?? (total ? { running: 0, total } : undefined)
    if (stage !== 'prepare' && stage.stage === 'verify') findings = stage.findings
    options.report({
      steps: liveSteps(stage, { verify: options.verify, split }),
      ...(left !== undefined && { minutesLeft: left }),
      ...(agents && { agents }),
      ...(findings !== undefined && { findings }),
      subject: options.subject,
    })
  }
}
