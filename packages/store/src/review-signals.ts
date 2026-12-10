import type { ReactionSignal, ReviewSignalStore } from './types.ts'

const clone = <T>(value: T): T => structuredClone(value)

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Signals of `filter.repo` (of every repository without it), only those of `filter.mergeRequests`
 * when given, sorted by repository, merge request and note.
 */
export function reactionsOf(
  signals: Iterable<ReactionSignal>,
  filter: { repo?: string; mergeRequests?: readonly number[] } = {},
): ReactionSignal[] {
  return [...signals]
    .filter(
      (signal) =>
        (filter.repo === undefined || signal.repo === filter.repo) &&
        (!filter.mergeRequests || filter.mergeRequests.includes(signal.mergeRequest)),
    )
    .toSorted(
      (a, b) =>
        binary(a.repo, b.repo) || a.mergeRequest - b.mergeRequest || binary(a.noteId, b.noteId),
    )
}

/** The key reaction counts are stored under. */
export const reactionKey = (signal: Pick<ReactionSignal, 'repo' | 'mergeRequest' | 'noteId'>) =>
  `${signal.repo}\u0000${signal.mergeRequest}\u0000${signal.noteId}`

/** The in-memory `ReviewSignalStore`. */
export function memoryReviewSignals(): ReviewSignalStore {
  const claims = new Map<string, string>()
  const reactions = new Map<string, ReactionSignal>()
  return {
    async claim(key, at) {
      if (claims.has(key)) return false
      claims.set(key, at)
      return true
    },
    async release(key) {
      claims.delete(key)
    },
    async putReactions(signal) {
      reactions.set(reactionKey(signal), clone(signal))
    },
    reactions: async (filter) => reactionsOf(reactions.values(), filter).map(clone),
  }
}
