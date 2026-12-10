import type { ReactionSignal, ReactionTotals, ReviewSignalStore } from './types.ts'

const clone = <T>(value: T): T => structuredClone(value)

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Sums `signals` per category, sorted by category; `repos` keeps only those repositories. */
export function sumReactions(
  signals: Iterable<ReactionSignal>,
  repos?: readonly string[],
): ReactionTotals[] {
  const totals = new Map<string, ReactionTotals>()
  for (const signal of signals) {
    if (repos && !repos.includes(signal.repo)) continue
    const total = totals.get(signal.category) ?? {
      category: signal.category,
      comments: 0,
      up: 0,
      down: 0,
    }
    total.comments++
    total.up += signal.up
    total.down += signal.down
    totals.set(signal.category, total)
  }
  return [...totals.values()].toSorted((a, b) => binary(a.category, b.category))
}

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
    reactionTotals: async (filter) => sumReactions(reactions.values(), filter?.repos),
    reactions: async (filter) => reactionsOf(reactions.values(), filter).map(clone),
  }
}
