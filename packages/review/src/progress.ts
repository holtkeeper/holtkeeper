import type { GitForge } from '@holtkeeper/forge'

import { buttonRow, linkedImage, versionedUrl } from './buttons.ts'
import { MARKER_PREFIX } from './dedupe.ts'
import type { ReviewIntro } from './format.ts'
import { liveSteps, stepRow, stepsAlt, stepsLeftText } from './live.ts'
import type { ReviewMessages } from './messages.ts'
import { type ReviewStage, minutesLeft } from './stages.ts'

export { type ReviewStage, STAGE_MINUTES, minutesLeft } from './stages.ts'

/** The hidden marker of the note that says a review is running. */
export const PROGRESS_MARKER = `<!-- ${MARKER_PREFIX} progress -->`

/** The note that says a review is running, once posted. */
export interface ReviewProgress {
  /**
   * Shows `stage` with the steps done and left and the estimated time left as of this edit. The
   * note is edited only when the steps it shows (states, the running step's detail) change, never
   * because time passed. Returns at once and never throws.
   */
  update(stage: ReviewStage): void
  /** Removes the note (or, on forges that cannot delete notes, says the review finished). */
  finish(): Promise<void>
  /** Replaces the note with one saying the review could not finish. */
  fail(): Promise<void>
}

const quiet: ReviewProgress = { update: () => {}, finish: async () => {}, fail: async () => {} }

/** What the progress note draws besides its text: the parts of `ReviewIntro` it uses. */
export type ProgressDecor = Pick<
  ReviewIntro,
  'liveStatus' | 'liveProgress' | 'stepsBadge' | 'cancel'
>

/**
 * The linked live status image of a review that is `state` (`review running`, `starting`). With
 * `version` (text naming what the
 * running review shows at this edit) the URL carries it (`versionedUrl`), so each edit of a note
 * draws the image afresh; notes that no longer change leave it out and keep one URL.
 */
export function liveBadgeMarkdown(
  decor: Pick<ReviewIntro, 'liveStatus' | 'liveProgress'> | undefined,
  messages: ReviewMessages,
  state: string,
  version?: string,
): string {
  if (!decor?.liveStatus) return ''
  const url = version === undefined ? decor.liveStatus : versionedUrl(decor.liveStatus, version)
  return linkedImage(messages.t('live.alt', { state }), url, decor.liveProgress)
}

const stageSteps = (stage: ReviewStage, verify: boolean) =>
  liveSteps(stage, { verify, split: 'parts' in stage && stage.parts > 1 })

/**
 * The progress note's text for `stage`, `elapsed` minutes after it started: the bold line, then
 * the linked live status image (its URL versioned by the step row alone, so an edit showing other
 * steps redraws it and the time never changes it), the step panel image linked to live progress
 * (Prepare, Review, Cross-check, Verify, Post with the time left in the running step as of this
 * text; English like its alt text) and the Cancel review button with its hint after it when
 * `decor` has them; without the step panel the step row (`stepRow` of `liveSteps`) with the time
 * left as text.
 */
export function progressText(
  stage: ReviewStage,
  elapsed: number,
  messages: ReviewMessages,
  verify = true,
  decor?: ProgressDecor,
): string {
  const { t } = messages
  const steps = stageSteps(stage, verify)
  const minutes = minutesLeft(stage, elapsed, verify)
  const left = stepsLeftText(minutes)
  const row = `${stepRow(steps)} · ${left}`
  const panel = decor?.stepsBadge
    ? linkedImage(stepsAlt(steps, { left }), decor.stepsBadge(steps, minutes), decor.liveProgress)
    : row
  return [
    t('progress.running'),
    liveBadgeMarkdown(decor, messages, 'review running', stepRow(steps)),
    panel,
    decor?.cancel ? buttonRow([decor.cancel]) : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const body = (text: string) => `${text.trim()}\n\n${PROGRESS_MARKER}`

/**
 * Posts the "review is running" note on a merge request (with the linked live status image in its
 * starting state and the Cancel review button from `intro` right away), first deleting progress
 * notes `owner` left behind (a run that crashed or failed before). Needs `postMergeRequestNote`; without it, or
 * when posting fails, nothing is posted and the returned handle does nothing. Never throws: every
 * forge failure is logged and the review goes on.
 */
export async function startProgress(options: {
  forge: GitForge
  repo: string
  mergeRequest: number
  messages: ReviewMessages
  /** The forge account Holtkeeper posts as; leftover notes are deleted only when it is known. */
  owner?: string
  /** Whether the review verifies its findings, which adds a step; default true. */
  verify?: boolean
  /** The live status image, step panel and Cancel review button the note shows. */
  intro?: ProgressDecor
  log?: (line: string) => void
}): Promise<ReviewProgress> {
  const { forge, repo, mergeRequest, messages, log } = options
  if (!forge.postMergeRequestNote) return quiet
  const owner = options.owner?.toLowerCase()
  if (owner && forge.deleteMergeRequestNote && forge.listDiscussions) {
    try {
      const leftovers = (await forge.listDiscussions(repo, mergeRequest)).flatMap((discussion) =>
        discussion.notes.filter(
          (note) =>
            !note.system &&
            note.author.toLowerCase() === owner &&
            note.body.includes(PROGRESS_MARKER),
        ),
      )
      for (const note of leftovers)
        // oxlint-disable-next-line no-await-in-loop
        await forge.deleteMergeRequestNote(repo, mergeRequest, Number(note.id))
    } catch (error) {
      log?.(`removing earlier progress notes failed: ${errorText(error)}`)
    }
  }
  let noteId: number
  try {
    noteId = (
      await forge.postMergeRequestNote(
        repo,
        mergeRequest,
        body(
          [
            messages.t('progress.running'),
            liveBadgeMarkdown(options.intro, messages, 'starting', 'starting'),
            options.intro?.cancel ? buttonRow([options.intro.cancel]) : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        ),
      )
    ).noteId
  } catch (error) {
    log?.(`posting the progress note failed: ${errorText(error)}`)
    return quiet
  }
  const update = async (text: string) => {
    if (!forge.updateMergeRequestNote) return
    await forge.updateMergeRequestNote(repo, mergeRequest, noteId, body(text))
  }
  // Updates go out one at a time and stop once the review ends, so a late edit never overwrites
  // the final state.
  const verify = options.verify !== false
  let current: { stage: ReviewStage; since: number } | undefined
  let shown = ''
  let ended = false
  let queue = Promise.resolve()
  const show = () => {
    if (!current || ended) return
    const key = stepRow(stageSteps(current.stage, verify))
    if (key === shown) return
    shown = key
    const text = progressText(
      current.stage,
      (Date.now() - current.since) / 60_000,
      messages,
      verify,
      options.intro,
    )
    queue = queue
      .then(() => (ended ? undefined : update(text)))
      .catch((error: unknown) => {
        if (shown === key) shown = ''
        log?.(`updating the progress note failed: ${errorText(error)}`)
      })
  }
  const end = async () => {
    ended = true
    await queue
  }
  return {
    update(stage) {
      if (ended || !forge.updateMergeRequestNote) return
      const sameStage = current?.stage.stage === stage.stage
      current = { stage, since: sameStage && current ? current.since : Date.now() }
      show()
    },
    async finish() {
      await end()
      try {
        if (forge.deleteMergeRequestNote)
          await forge.deleteMergeRequestNote(repo, mergeRequest, noteId)
        else await update(messages.t('progress.done'))
      } catch (error) {
        log?.(`removing the progress note failed: ${errorText(error)}`)
      }
    },
    async fail() {
      await end()
      try {
        await update(
          messages.t('progress.failed', {
            bot: options.owner ? `@${options.owner}` : 'Holtkeeper',
          }),
        )
      } catch (error) {
        log?.(`updating the progress note failed: ${errorText(error)}`)
      }
    },
  }
}
