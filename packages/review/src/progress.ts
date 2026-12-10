import type { GitForge } from '@holtkeeper/forge'

import { MARKER_PREFIX } from './dedupe.ts'
import { liveSteps, stepRow } from './live.ts'
import type { ReviewMessages } from './messages.ts'
import { formatDuration } from './size.ts'
import { type ReviewStage, minutesLeft } from './stages.ts'

export { type ReviewStage, STAGE_MINUTES, minutesLeft } from './stages.ts'

/** The hidden marker of the note that says a review is running. */
export const PROGRESS_MARKER = `<!-- ${MARKER_PREFIX} progress -->`

/** The note that says a review is running, once posted. */
export interface ReviewProgress {
  /**
   * Shows `stage` with the steps done and left and the estimated time left, refreshed about once a
   * minute until the review ends. Returns at once and never throws.
   */
  update(stage: ReviewStage): void
  /** Removes the note (or, on forges that cannot delete notes, says the review finished). */
  finish(): Promise<void>
  /** Replaces the note with one saying the review could not finish. */
  fail(): Promise<void>
}

const quiet: ReviewProgress = { update: () => {}, finish: async () => {}, fail: async () => {} }

/**
 * The progress note's text for `stage`, `elapsed` minutes after it started: the bold line, then
 * the step row (`stepRow` of `liveSteps`: Prepare, Review, Cross-check for split reviews, Verify
 * when findings are verified, Post) with the time left.
 */
export function progressText(
  stage: ReviewStage,
  elapsed: number,
  messages: ReviewMessages,
  verify = true,
): string {
  const { t } = messages
  const split = 'parts' in stage && stage.parts > 1
  const row = stepRow(liveSteps(stage, { verify, split }))
  const left = t('progress.left', {
    time: formatDuration(minutesLeft(stage, elapsed, verify), messages),
  })
  return [t('progress.running'), `${row} · ${left}`].join('\n\n')
}

/** How often the note's time left is refreshed while a stage runs. */
const REFRESH_MS = 60_000

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const body = (text: string) => `${text.trim()}\n\n${PROGRESS_MARKER}`

/**
 * Posts the "review is running" note on a merge request, first deleting progress notes `owner`
 * left behind (a run that crashed or failed before). Needs `postMergeRequestNote`; without it, or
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
      await forge.postMergeRequestNote(repo, mergeRequest, body(messages.t('progress.running')))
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
  let current: { stage: ReviewStage; since: number } | undefined
  let shown = ''
  let ended = false
  let queue = Promise.resolve()
  let timer: ReturnType<typeof setInterval> | undefined
  const show = () => {
    if (!current || ended) return
    const text = progressText(
      current.stage,
      (Date.now() - current.since) / 60_000,
      messages,
      options.verify !== false,
    )
    if (text === shown) return
    shown = text
    queue = queue
      .then(() => (ended ? undefined : update(text)))
      .catch((error: unknown) => log?.(`updating the progress note failed: ${errorText(error)}`))
  }
  const end = async () => {
    ended = true
    if (timer) clearInterval(timer)
    await queue
  }
  return {
    update(stage) {
      if (ended || !forge.updateMergeRequestNote) return
      const sameStage = current?.stage.stage === stage.stage
      current = { stage, since: sameStage && current ? current.since : Date.now() }
      if (!timer) {
        timer = setInterval(show, REFRESH_MS)
        timer.unref?.()
      }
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
