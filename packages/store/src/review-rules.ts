import type {
  ProposalFilter,
  ReviewFileRevision,
  ReviewLink,
  ReviewLinkSource,
  ReviewProposal,
  ReviewRulesStore,
  VirtualReviewFile,
} from './types.ts'

/** Thrown by `ReviewRulesStore.putFile` when `expectedVersion` is not the stored version. */
export class ReviewFileVersionConflictError extends Error {
  readonly repo: string
  readonly stored: number

  constructor(repo: string, stored: number) {
    super(`the virtual REVIEW.md of ${repo} is at version ${stored}`)
    this.name = 'ReviewFileVersionConflictError'
    this.repo = repo
    this.stored = stored
  }
}

const clone = <T>(value: T): T => structuredClone(value)

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Whether two link sources name the same file. */
export const sameLinkSource = (a: ReviewLinkSource, b: ReviewLinkSource): boolean =>
  a.repo === b.repo && a.kind === b.kind && (a.path ?? '') === (b.path ?? '')

/** Newest `updatedAt` first, then by id: the order of `ReviewRulesStore.proposals`. */
export const byProposalUpdate = (a: ReviewProposal, b: ReviewProposal): number =>
  binary(b.updatedAt, a.updatedAt) || binary(a.id, b.id)

/** Whether `proposal` passes the repository and status parts of `filter`. */
export const matchesProposalFilter = (proposal: ReviewProposal, filter: ProposalFilter): boolean =>
  (filter.repo === undefined || proposal.repo === filter.repo) &&
  (!filter.status || filter.status.includes(proposal.status))

const byCreation = (a: ReviewLink, b: ReviewLink) =>
  binary(a.createdAt, b.createdAt) || binary(a.id, b.id)

/** `ReviewRulesStore.includeCounts` over every link row. */
export function includeCountsOf(
  rows: readonly Pick<ReviewLink, 'repo' | 'source'>[],
): Map<string, { repos: number; includers: string[]; files: Map<string, number> }> {
  const repos = new Map<string, Set<string>>()
  const files = new Map<string, Map<string, Set<string>>>()
  for (const row of rows) {
    if (row.repo === row.source.repo) continue
    const key = row.source.repo
    const path = row.source.kind === 'virtual' ? '' : (row.source.path ?? '')
    if (!repos.has(key)) repos.set(key, new Set())
    repos.get(key)?.add(row.repo)
    if (!files.has(key)) files.set(key, new Map())
    const byFile = files.get(key)
    if (!byFile?.has(path)) byFile?.set(path, new Set())
    byFile?.get(path)?.add(row.repo)
  }
  return new Map(
    [...repos].map(([key, set]) => [
      key,
      {
        repos: set.size,
        includers: [...set].toSorted(binary),
        files: new Map([...(files.get(key) ?? [])].map(([path, by]) => [path, by.size])),
      },
    ]),
  )
}

/** The in-memory `ReviewRulesStore`. */
export function memoryReviewRules(): ReviewRulesStore {
  const files = new Map<string, VirtualReviewFile>()
  const revisions = new Map<string, ReviewFileRevision[]>()
  const links = new Map<string, ReviewLink>()
  const proposals = new Map<string, ReviewProposal>()
  return {
    getFile: async (repo) => clone(files.get(repo)),
    async putFile(input, expectedVersion) {
      const stored = files.get(input.repo)?.version ?? 0
      if (expectedVersion !== undefined && expectedVersion !== stored)
        throw new ReviewFileVersionConflictError(input.repo, stored)
      const kind = input.kind ?? 'virtual'
      const file: VirtualReviewFile = {
        repo: input.repo,
        text: input.text,
        kind,
        useVirtual: input.useVirtual,
        version: stored + 1,
        updatedAt: input.at,
        updatedBy: input.by,
      }
      files.set(input.repo, file)
      const revision: ReviewFileRevision = {
        repo: input.repo,
        version: file.version,
        text: input.text,
        kind,
        useVirtual: input.useVirtual,
        author: input.by,
        at: input.at,
        ...(input.note !== undefined && { note: input.note }),
      }
      revisions.set(input.repo, [revision, ...(revisions.get(input.repo) ?? [])])
      return clone(file)
    },
    history: async (repo, limit = 50) => clone((revisions.get(repo) ?? []).slice(0, limit)),
    links: async (repo) =>
      [...links.values()]
        .filter((link) => link.repo === repo)
        .toSorted(byCreation)
        .map(clone),
    linkedTo: async (source) =>
      [...links.values()]
        .filter((link) => sameLinkSource(link.source, source))
        .toSorted(byCreation)
        .map(clone),
    async addLink(link) {
      const existing = [...links.values()].find(
        (item) => item.repo === link.repo && sameLinkSource(item.source, link.source),
      )
      if (existing) return clone(existing)
      links.set(link.id, clone(link))
      return clone(link)
    },
    removeLink: async (id) => links.delete(id),
    async replaceLinks(repo, sources, at, by) {
      const current = [...links.values()].filter((link) => link.repo === repo)
      for (const link of current)
        if (!sources.some((source) => sameLinkSource(source, link.source))) links.delete(link.id)
      for (const source of sources) {
        if (current.some((link) => sameLinkSource(link.source, source))) continue
        const id = crypto.randomUUID()
        links.set(id, { id, repo, source: clone(source), createdAt: at, createdBy: by })
      }
    },
    includeCounts: async () => includeCountsOf([...links.values()]),
    proposals: async (filter) =>
      [...proposals.values()]
        .filter((proposal) => matchesProposalFilter(proposal, filter))
        .toSorted(byProposalUpdate)
        .slice(0, filter.limit ?? 200)
        .map(clone),
    getProposal: async (id) => clone(proposals.get(id)),
    async putProposal(proposal) {
      proposals.set(proposal.id, clone(proposal))
      return clone(proposal)
    },
    async setProposalStatus(ids, status, by, at) {
      let changed = 0
      for (const id of ids) {
        const proposal = proposals.get(id)
        if (!proposal || proposal.status === status) continue
        proposals.set(id, { ...proposal, status, decidedAt: at, decidedBy: by, updatedAt: at })
        changed += 1
      }
      return changed
    },
  }
}
