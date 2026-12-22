import type {
  JiraQaBoardRecord,
  JiraQaDeliveryRecord,
  JiraQaRoundRecord,
  JiraQaStore,
} from './types.ts'

const clone = <T>(value: T): T => structuredClone(value)

const boardKey = (credentialId: string, boardId: number) => `${credentialId}\u0000${boardId}`

/** In-memory `JiraQaStore`. */
export function memoryJiraQa(): JiraQaStore {
  const boards = new Map<string, JiraQaBoardRecord>()
  const rounds: JiraQaRoundRecord[] = []
  const deliveries = new Map<string, JiraQaDeliveryRecord>()

  return {
    async listBoards(credentialId) {
      return [...boards.values()]
        .filter((board) => !credentialId || board.credentialId === credentialId)
        .toSorted((a, b) => a.name.localeCompare(b.name) || a.boardId - b.boardId)
        .map(clone)
    },

    async getBoard(credentialId, boardId) {
      const found = boards.get(boardKey(credentialId, boardId))
      return found ? clone(found) : undefined
    },

    async putBoard(board) {
      boards.set(boardKey(board.credentialId, board.boardId), clone(board))
    },

    async listRounds(credentialId, issueKey) {
      return rounds
        .filter((item) => item.credentialId === credentialId && item.issueKey === issueKey)
        .toSorted((a, b) => a.round - b.round)
        .map(clone)
    },

    async addRound(round) {
      const clash = rounds.some(
        (existing) =>
          existing.credentialId === round.credentialId &&
          existing.issueKey === round.issueKey &&
          (existing.round === round.round || existing.transitionId === round.transitionId),
      )
      if (clash) return false
      rounds.push(clone(round))
      return true
    },

    async enqueueDelivery(input) {
      const duplicate = [...deliveries.values()].some(
        (existing) =>
          existing.credentialId === input.credentialId &&
          existing.issueKey === input.issueKey &&
          existing.transitionId === input.transitionId,
      )
      if (duplicate) return undefined
      const record: JiraQaDeliveryRecord = {
        ...clone(input),
        id: input.id ?? crypto.randomUUID(),
        status: 'pending',
        attempts: 0,
      }
      deliveries.set(record.id, record)
      return clone(record)
    },

    async claimDeliveries(holder, now, leaseUntil, limit = 10) {
      const due = [...deliveries.values()]
        .filter(
          (item) =>
            (item.status === 'pending' && item.runAfter <= now) ||
            (item.status === 'processing' && (item.leaseUntil ?? '') <= now),
        )
        .toSorted(
          (a, b) =>
            a.runAfter.localeCompare(b.runAfter) ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.id.localeCompare(b.id),
        )
        .slice(0, limit)
      for (const item of due) {
        item.status = 'processing'
        item.attempts += 1
        item.claimedBy = holder
        item.leaseUntil = leaseUntil
      }
      return due.map(clone)
    },

    async finishDelivery(id, patch) {
      const item = deliveries.get(id)
      if (!item) return undefined
      item.status = patch.status
      delete item.claimedBy
      delete item.leaseUntil
      if (patch.finishedAt !== undefined) item.finishedAt = patch.finishedAt
      if (patch.runAfter !== undefined) item.runAfter = patch.runAfter
      if (patch.round !== undefined) item.round = patch.round
      if (patch.repos !== undefined) item.repos = [...patch.repos]
      if (patch.commentId !== undefined) item.commentId = patch.commentId
      if (patch.commentUrl !== undefined) item.commentUrl = patch.commentUrl
      if (patch.skipReason !== undefined) item.skipReason = patch.skipReason
      if (patch.error !== undefined) item.error = patch.error
      if (patch.model !== undefined) item.model = patch.model
      if (patch.costUsd !== undefined) item.costUsd = patch.costUsd
      if (patch.issueTitle !== undefined) item.issueTitle = patch.issueTitle
      if (patch.issueUrl !== undefined) item.issueUrl = patch.issueUrl
      return clone(item)
    },

    async listDeliveries(filter = {}) {
      const limit = filter.limit ?? 50
      return [...deliveries.values()]
        .filter(
          (item) =>
            (!filter.credentialId || item.credentialId === filter.credentialId) &&
            (filter.boardId === undefined || item.boardId === filter.boardId) &&
            (!filter.issueKey || item.issueKey === filter.issueKey) &&
            (!filter.status || item.status === filter.status) &&
            (!filter.since || item.createdAt >= filter.since),
        )
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, limit)
        .map(clone)
    },
  }
}
