import type {
  ApprovalDecision,
  ApprovalDecisionFilter,
  ApprovalStore,
  ApprovalsFileRevision,
  VirtualApprovalsFile,
} from './types.ts'

/** Thrown by `ApprovalStore.putFile` when `expectedVersion` is not the stored version. */
export class ApprovalsFileVersionConflictError extends Error {
  readonly repo: string
  readonly stored: number

  constructor(repo: string, stored: number) {
    super(`the virtual APPROVALS.md of ${repo} is at version ${stored}`)
    this.name = 'ApprovalsFileVersionConflictError'
    this.repo = repo
    this.stored = stored
  }
}

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const byDecisionTime = (a: ApprovalDecision, b: ApprovalDecision): number =>
  binary(b.at, a.at) || binary(a.id, b.id)

const matchesDecisionFilter = (
  decision: ApprovalDecision,
  filter: ApprovalDecisionFilter,
): boolean =>
  decision.repo === filter.repo &&
  (filter.mergeRequest === undefined || decision.mergeRequest === filter.mergeRequest) &&
  (filter.since === undefined || Date.parse(decision.at) >= Date.parse(filter.since))

/** The in-memory `ApprovalStore`. */
export function memoryApprovals(): ApprovalStore {
  const files = new Map<string, VirtualApprovalsFile>()
  const revisions = new Map<string, ApprovalsFileRevision[]>()
  const decisions = new Map<string, ApprovalDecision>()
  return {
    getFile: async (repo) => structuredClone(files.get(repo)),
    async putFile(input, expectedVersion) {
      const stored = files.get(input.repo)?.version ?? 0
      if (expectedVersion !== undefined && expectedVersion !== stored)
        throw new ApprovalsFileVersionConflictError(input.repo, stored)
      const file: VirtualApprovalsFile = {
        repo: input.repo,
        text: input.text,
        version: stored + 1,
        updatedAt: input.at,
        updatedBy: input.by,
      }
      files.set(input.repo, file)
      const revision: ApprovalsFileRevision = {
        repo: input.repo,
        version: file.version,
        text: input.text,
        author: input.by,
        at: input.at,
        ...(input.note !== undefined && { note: input.note }),
      }
      revisions.set(input.repo, [revision, ...(revisions.get(input.repo) ?? [])])
      return structuredClone(file)
    },
    history: async (repo, limit = 50) =>
      structuredClone((revisions.get(repo) ?? []).slice(0, limit)),
    async record(decision) {
      decisions.set(decision.id, structuredClone(decision))
    },
    decisions: async (filter) =>
      [...decisions.values()]
        .filter((decision) => matchesDecisionFilter(decision, filter))
        .toSorted(byDecisionTime)
        .slice(0, filter.limit ?? 500)
        .map((decision) => structuredClone(decision)),
  }
}
