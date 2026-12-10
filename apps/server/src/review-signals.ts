import type { DiffFile, DiscussionNote, GitForge, RepoRef } from '@holtkeeper/forge'
import { reactionCounts } from '@holtkeeper/forge'
import {
  commentFinding,
  findingOrigins,
  markerOf,
  outcomeFields,
  reviewDataSchema,
  reviewRef,
  ruleOfComment,
} from '@holtkeeper/review'

import { type ServerDeps, repoKey } from './context.ts'
import { humanReviewMinutes, recordReviewSpan } from './review-history.ts'
import { addProposal } from './review-proposals.ts'

const TITLE = /— \*\*(.+?)\*\*/

/**
 * Turns a 👎 on one of our finding comments into a REVIEW.md proposal, once per comment (claimed
 * by repository, merge request and note): "Do not flag: <finding title>." under its category.
 */
async function proposeFromDownvote(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  repo: RepoRef,
  mergeRequest: number,
  note: Pick<DiscussionNote, 'id' | 'body'>,
  category: string,
) {
  const title = TITLE.exec(note.body)?.[1]?.trim()
  if (!title) return
  const at = deps.now().toISOString()
  const first = await deps.store.reviewSignals.claim(
    `review-downvote:${repoKey(repo)}!${mergeRequest}#${note.id}`,
    at,
  )
  if (!first) return
  const rule = ruleOfComment(note.body)
  await addProposal(deps, repo, {
    origin: 'downvote',
    text: `Do not flag in ${category} findings: ${title}`,
    category,
    evidence: { mergeRequest, findingTitle: title, category, ...(rule && { rule }), at },
  })
}

/** How a merge request ended, as `harvestReviewSignals` needs it. */
export interface EndedMergeRequest {
  state: 'merged' | 'closed'
  /** Head of the merge request when it ended; read from the forge when the event did not carry it. */
  headSha?: string
  /** The forge account Holtkeeper comments as, to tell its notes from replies of people. */
  botUsername?: string
}

/**
 * Reads what became of every inline comment Holtkeeper posted on a merge request that has ended
 * and stores it per comment under its finding category: the 👍/👎 counts, whether the commented
 * lines changed after the review (`compareCommits` from the head the comment was written at to the
 * final head), the thread's state, replies of people, and the severity, model and prompt version
 * of the review run that first posted the finding. A comment with at least one 👎 whose lines
 * stayed as they were becomes a REVIEW.md proposal (origin `downvote`, once per comment). Forge
 * reads only, no LLM; reading again replaces the signals and proposes nothing twice. Merge requests without a stored `review` record (Holtkeeper never
 * reviewed them) and forges without `listNoteReactions` are skipped before any forge request. A
 * forge that cannot compare commits, or fails to, leaves the outcome of open threads `unknown`.
 * Returns how many comments were read.
 */
export async function harvestReviewSignals(
  deps: Pick<ServerDeps, 'store' | 'now'>,
  forge: GitForge | undefined,
  repo: RepoRef,
  mergeRequest: number,
  ended: EndedMergeRequest,
): Promise<number> {
  if (!forge?.listDiscussions || !forge.listNoteReactions) return 0
  const heads = await deps.store.analyses.heads({ repo, kind: 'review', limit: 500 })
  if (!heads.some((head) => head.ref === reviewRef(mergeRequest))) return 0
  const records = await deps.store.analyses.list({ repo, kind: 'review', limit: 500 })
  const runs = records
    .filter((record) => record.ref === reviewRef(mergeRequest))
    .toReversed()
    .flatMap((record) => {
      const parsed = reviewDataSchema.safeParse(record.data)
      return parsed.success ? [parsed.data] : []
    })
  const origins = findingOrigins(runs)
  const finalHead =
    ended.headSha ??
    (await forge.getMergeRequest?.(repo.path, mergeRequest).then(
      (mr) => mr.headSha,
      () => undefined,
    ))
  const changesSince = new Map<string, Promise<DiffFile[] | undefined>>()
  const changes = (head: string) => {
    if (!finalHead || !forge.compareCommits) return Promise.resolve(undefined)
    const known = changesSince.get(head)
    if (known) return known
    const read =
      head === finalHead
        ? Promise.resolve<DiffFile[]>([])
        : forge.compareCommits(repo.path, head, finalHead).catch(() => undefined)
    changesSince.set(head, read)
    return read
  }
  const discussions = await forge.listDiscussions(repo.path, mergeRequest)
  const estimated = runs.find((run) => run.human)
  const author = runs[0]?.mergeRequest.author
  const minutes =
    ended.state === 'merged' && author
      ? humanReviewMinutes(discussions, author, ended.botUsername)
      : undefined
  if (estimated?.human && minutes !== undefined)
    await recordReviewSpan(deps.store, repo, {
      mergeRequest,
      lines: estimated.human.readableLines,
      minutes,
    })
  let read = 0
  for (const discussion of discussions) {
    const first = discussion.notes.find((note) => !note.system)
    if (!first || markerOf(first.body) === undefined) continue
    const finding = commentFinding(first.body)
    if (!finding) continue
    const origin = origins.get(finding.findingId)
    // oxlint-disable-next-line no-await-in-loop -- one request per comment, kept sequential for the forge's rate limit
    const counts = reactionCounts(await forge.listNoteReactions(repo.path, mergeRequest, first.id))
    // oxlint-disable-next-line no-await-in-loop -- compared once per head, then cached
    const diff = origin ? await changes(origin.head) : undefined
    const outcome = outcomeFields({
      state: ended.state,
      discussion,
      ...(origin ? { origin } : {}),
      ...(diff ? { changes: diff } : {}),
      ...(ended.botUsername ? { botUsername: ended.botUsername } : {}),
    })
    // oxlint-disable-next-line no-await-in-loop
    await deps.store.reviewSignals.putReactions({
      repo: repoKey(repo),
      mergeRequest,
      noteId: String(first.id),
      category: finding.category,
      findingId: finding.findingId,
      ...counts,
      ...outcome,
      updatedAt: deps.now().toISOString(),
    })
    if (counts.down > 0 && outcome.outcome !== 'fixed')
      // oxlint-disable-next-line no-await-in-loop
      await proposeFromDownvote(deps, repo, mergeRequest, first, finding.category)
    read++
  }
  return read
}
