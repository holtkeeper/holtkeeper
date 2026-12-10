/**
 * Where a running review is, as the progress note shows it: the agent passes (`parts` is 1 for a
 * diff reviewed in one pass, `deep` when that pass runs on the deep tier, `findings` the candidate
 * findings of the passes that finished), the cross-part pass of
 * a split review, the verification of `findings` findings, and posting.
 */
export type ReviewStage =
  | { stage: 'review'; parts: number; done: number; deep: boolean; findings?: number }
  | { stage: 'cross'; parts: number; deep: boolean }
  | { stage: 'verify'; findings: number }
  | { stage: 'post' }

/**
 * Rough minutes each step takes, for the time left in the progress note: a pass over a part on the
 * main tier, a single pass, the cross-part pass and the verification (main and deep), and posting.
 * Measured on a split review of about 2 000 changed lines in four parts.
 */
export const STAGE_MINUTES = {
  part: 2,
  single: { main: 3, deep: 6 },
  cross: { main: 2, deep: 3 },
  verify: 1,
  post: 1,
} as const

/** Parts of a split review that run at once, as `SPLIT_CONCURRENCY` in the agent. */
const WAVE = 6

const tierOf = (deep: boolean) => (deep ? 'deep' : 'main')

/** Minutes the review stage takes in full: one wave of parts per `WAVE` parts. */
const reviewMinutes = (stage: { parts: number; deep: boolean }) =>
  stage.parts > 1
    ? Math.ceil(stage.parts / WAVE) * STAGE_MINUTES.part
    : STAGE_MINUTES.single[tierOf(stage.deep)]

/**
 * The estimated minutes left at `stage`, `elapsed` minutes after it started: what is left of it
 * (at least 1) plus the steps after it. `verify` is false when findings are not verified.
 */
export function minutesLeft(stage: ReviewStage, elapsed: number, verify: boolean): number {
  const after = {
    verify: verify ? STAGE_MINUTES.verify : 0,
    post: STAGE_MINUTES.post,
  }
  const rest = (total: number) => Math.max(1, Math.ceil(total - elapsed))
  switch (stage.stage) {
    case 'review': {
      const cross = stage.parts > 1 ? STAGE_MINUTES.cross[tierOf(stage.deep)] : 0
      return rest(reviewMinutes(stage)) + cross + after.verify + after.post
    }
    case 'cross':
      return rest(STAGE_MINUTES.cross[tierOf(stage.deep)]) + after.verify + after.post
    case 'verify':
      return rest(STAGE_MINUTES.verify) + after.post
    default:
      return rest(STAGE_MINUTES.post)
  }
}
