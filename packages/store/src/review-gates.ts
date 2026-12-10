import type { RepoRef } from '@holtkeeper/forge'

import type { ReviewGate, ReviewGateStore } from './types.ts'

const keyOf = (repo: RepoRef, mergeRequest: number) =>
  `${repo.forge}\u0000${repo.path}\u0000${mergeRequest}`

/** The in-memory `ReviewGateStore`. */
export function memoryReviewGates(): ReviewGateStore {
  const gates = new Map<string, ReviewGate>()
  return {
    get: async (repo, mergeRequest) => {
      const gate = gates.get(keyOf(repo, mergeRequest))
      return gate && structuredClone(gate)
    },
    async create(gate) {
      const key = keyOf(gate.repo, gate.mergeRequest)
      if (gates.has(key)) return false
      gates.set(key, structuredClone(gate))
      return true
    },
    async update(gate, expectedUpdatedAt) {
      const key = keyOf(gate.repo, gate.mergeRequest)
      if (gates.get(key)?.updatedAt !== expectedUpdatedAt) return false
      gates.set(key, structuredClone(gate))
      return true
    },
    async remove(repo, mergeRequest) {
      gates.delete(keyOf(repo, mergeRequest))
    },
    async prune(before) {
      let removed = 0
      for (const [key, gate] of gates)
        if (gate.closedAt !== undefined && Date.parse(gate.closedAt) < Date.parse(before)) {
          gates.delete(key)
          removed++
        }
      return removed
    },
  }
}
