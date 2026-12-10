import type { Agent } from '@holtkeeper/agent'
import { mentionsBot } from '@holtkeeper/chat'
import type { Discussion } from '@holtkeeper/forge'
import { z } from 'zod'

import { runTracked } from './agent.ts'
import { isOurNote, markerOf } from './dedupe.ts'
import { isDismissedFinding, isFixedFinding } from './format.ts'
import type { ReviewUsage } from './schema.ts'

/** A finding thread in which people replied without asking the bot. */
export interface DeclineCandidate {
  discussionId: string
  findingId: string
  /** Text of the finding without markers and buttons. */
  finding: string
  path?: string
  /** Replies of people, oldest first. */
  replies: { noteId: number | string; author: string; text: string }[]
  /** Changes when a new reply arrives, so each state of the thread is classified once. */
  key: string
}

const OTHER_FEATURE = /<!-- holtkeeper:(?!review|actions)/
const MAX_THREADS = 20
const MAX_TEXT = 1500

const plain = (body: string) =>
  body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/<su[bp]>[\s\S]*?<\/su[bp]>/g, '')
    .trim()
    .slice(0, MAX_TEXT)

/**
 * Finding threads of Holtkeeper's review where people replied and none of those replies mentions
 * the bot (mentions get an answer, which makes its own proposal). Threads of findings a later
 * push fixed or someone dismissed are left out.
 */
export function declineCandidates(
  discussions: readonly Discussion[],
  botUsername?: string,
): DeclineCandidate[] {
  return discussions.flatMap((discussion): DeclineCandidate[] => {
    const notes = discussion.notes.filter((note) => !note.system)
    const first = notes[0]
    const findingId = first ? markerOf(first.body) : undefined
    if (!first || !findingId || !isOurNote(first, botUsername)) return []
    if (OTHER_FEATURE.test(first.body) || isFixedFinding(first.body)) return []
    if (isDismissedFinding(first.body)) return []
    const people = notes.slice(1).filter((note) => !isOurNote(note, botUsername))
    if (!people.length) return []
    if (botUsername && people.some((note) => mentionsBot(note.body, botUsername))) return []
    const last = people.at(-1)
    return [
      {
        discussionId: discussion.id,
        findingId,
        finding: plain(first.body),
        ...(discussion.position && { path: discussion.position.path }),
        replies: people.map((note) => ({
          noteId: note.id,
          author: note.author,
          text: plain(note.body),
        })),
        key: `${discussion.id}@${String(last?.id)}`,
      },
    ]
  })
}

const classifySchema = z.object({
  threads: z.array(
    z.object({
      id: z.number().int(),
      declines: z.boolean(),
      proposal: z.string().optional(),
    }),
  ),
})

/** A REVIEW.md suggestion from people declining a finding in its thread. */
export interface DeclineProposal {
  text: string
  path?: string
  noteId: number | string
  /** The replies it rests on, quoted for the maintainers. */
  excerpt: string
}

/**
 * Classifies the replies of `candidates` in one call on the `fast` tier: a thread counts only
 * when its replies clearly decline the finding with a reason that holds beyond this merge
 * request, and then gives one imperative REVIEW.md sentence. Returns those proposals, or
 * `undefined` when the call failed (nothing was classified).
 */
export async function classifyDeclines(options: {
  agent: Agent
  dir: string
  candidates: readonly DeclineCandidate[]
  usage: ReviewUsage
  language?: string
  log?: (line: string) => void
  signal?: AbortSignal
}): Promise<DeclineProposal[] | undefined> {
  const candidates = options.candidates.slice(0, MAX_THREADS)
  if (!candidates.length) return []
  const threads = candidates
    .map((candidate, index) =>
      [
        `<thread id="${index + 1}"${candidate.path ? ` path="${candidate.path}"` : ''}>`,
        `Finding:\n${candidate.finding}`,
        ...candidate.replies.map((reply) => `Reply by ${reply.author}:\n${reply.text}`),
        '</thread>',
      ].join('\n\n'),
    )
    .join('\n\n')
  try {
    const result = await runTracked(
      options.agent,
      {
        dir: options.dir,
        system: [
          'You read replies people wrote under findings of an automatic code review and decide whether they decline the finding.',
          '`declines` is true only when the replies clearly say the finding is wrong, not wanted or an accepted trade-off. Questions, thanks, discussion among people, promises to fix and unclear replies are false.',
          'When `declines` is true and the reason holds for other merge requests of this repository (a convention, an accepted trade-off, a false-positive pattern), set `proposal` to one imperative sentence for the repository REVIEW.md that would have avoided the finding. Never name people. Leave `proposal` out otherwise.',
          `Write proposals in ${options.language ?? 'English'}.`,
          'Answer with one entry per thread, by its id.',
        ].join('\n'),
        prompt: threads,
        capabilities: [],
        output: classifySchema,
        taskKind: 'review',
        phase: 'reply',
        tier: 'fast',
        maxTurns: 1,
        ...(options.signal && { signal: options.signal }),
      },
      options.usage,
      { label: 'thread replies', log: options.log },
    )
    return (result.output?.threads ?? []).flatMap((answer): DeclineProposal[] => {
      const candidate = candidates[answer.id - 1]
      const text = answer.proposal?.replace(/\s+/g, ' ').trim()
      const last = candidate?.replies.at(-1)
      if (!candidate || !answer.declines || !text || !last) return []
      return [
        {
          text,
          noteId: last.noteId,
          ...(candidate.path && { path: candidate.path }),
          excerpt: candidate.replies
            .map((reply) => reply.text)
            .join(' / ')
            .slice(0, 500),
        },
      ]
    })
  } catch (error) {
    options.signal?.throwIfAborted()
    options.log?.(
      `thread replies not classified: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  }
}

/**
 * Turns replies people left in finding threads without mentioning the bot into REVIEW.md
 * suggestions when they clearly decline the finding (`classifyDeclines`), each state of a thread
 * once: a thread is claimed (`claims.claim(keyPrefix + key)`) before it is classified, at most 20
 * per call, and released again when the classification fails or is aborted. Returns the usage of
 * the classification, `undefined` when nothing was new; throws only when `signal` aborts.
 */
export async function collectDeclines(options: {
  agent: Agent
  dir: string
  claims: { claim(key: string): Promise<boolean>; release(key: string): Promise<void> }
  keyPrefix: string
  discussions: () => Promise<readonly Discussion[]>
  botUsername?: string
  add: (proposal: DeclineProposal) => Promise<unknown>
  language?: string
  log?: (line: string) => void
  signal?: AbortSignal
}): Promise<ReviewUsage | undefined> {
  const { claims, keyPrefix } = options
  const usage: ReviewUsage = { turns: 0 }
  const fresh: DeclineCandidate[] = []
  const release = () =>
    Promise.all(fresh.map((candidate) => claims.release(keyPrefix + candidate.key))).catch(
      () => undefined,
    )
  try {
    for (const candidate of declineCandidates(await options.discussions(), options.botUsername)) {
      if (fresh.length >= MAX_THREADS) break
      // oxlint-disable-next-line no-await-in-loop -- a handful of threads
      if (await claims.claim(keyPrefix + candidate.key)) fresh.push(candidate)
    }
    if (!fresh.length) return undefined
    const found = await classifyDeclines({
      agent: options.agent,
      dir: options.dir,
      candidates: fresh,
      usage,
      ...(options.language && { language: options.language }),
      ...(options.log && { log: options.log }),
      ...(options.signal && { signal: options.signal }),
    })
    if (!found) {
      await release()
      return usage
    }
    // oxlint-disable-next-line no-await-in-loop -- a handful of proposals
    for (const proposal of found) await options.add(proposal)
    return usage
  } catch (error) {
    if (options.signal?.aborted) await release()
    options.signal?.throwIfAborted()
    options.log?.(
      `thread replies skipped: ${error instanceof Error ? error.message : String(error)}`,
    )
    return usage
  }
}
