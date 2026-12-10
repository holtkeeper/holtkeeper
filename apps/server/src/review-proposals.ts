import type { RepoRef } from '@holtkeeper/forge'
import type {
  ProposalEvidence,
  ProposalOrigin,
  ProposalStatus,
  ReviewProposal,
  Store,
} from '@holtkeeper/store'

import { repoKey } from './context.ts'

/** Most open proposals a repository keeps; adding past it drops the oldest seen-once ones. */
export const MAX_OPEN_PROPOSALS = 100
/** Most evidence items a proposal keeps, newest last. */
const MAX_PROPOSAL_EVIDENCE = 5
/** Word overlap from which two proposal texts count as the same rule. */
const PROPOSAL_OVERLAP = 0.8
/** Most characters of a proposal text. */
const PROPOSAL_TEXT_MAX = 300

/** Actor of proposals dropped to stay under `MAX_OPEN_PROPOSALS`. */
const CAP_ACTOR = 'system:proposal-cap'

/** A proposal text without @mentions and extra spaces, cut to `PROPOSAL_TEXT_MAX`. */
export function cleanProposalText(text: string): string {
  return text
    .replace(/(^|\s)@[\w.-]+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PROPOSAL_TEXT_MAX)
}

/** The dedupe key of a proposal text: lowercase words without punctuation. */
const proposalKey = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const words = (key: string) => new Set(key.split(' ').filter(Boolean))

/** Shared words over the longer text's words, 0 to 1. */
export function wordOverlap(a: string, b: string): number {
  const left = words(a)
  const right = words(b)
  const longer = Math.max(left.size, right.size)
  if (!longer) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / longer
}

/** What `addProposal` did: created a proposal, or counted the open one it repeats. */
export interface AddProposalOutcome {
  status: 'added' | 'merged'
  proposal: ReviewProposal
  /** Evidence items it added. */
  added: number
}

/** What `addProposal` takes. */
export interface ProposalInput {
  origin: ProposalOrigin
  text: string
  evidence: ProposalEvidence | readonly ProposalEvidence[]
  category?: string
}

/**
 * Adds a REVIEW.md proposal to the queue of `repo`: the text loses @mentions; an open proposal
 * with the same key or at least `PROPOSAL_OVERLAP` word overlap is counted up and gets the
 * evidence instead (keeping the newest `MAX_PROPOSAL_EVIDENCE`). A new one past
 * `MAX_OPEN_PROPOSALS` open proposals drops the oldest proposals seen once. Throws on an empty text.
 */
export async function addProposal(
  deps: { store: Pick<Store, 'reviewRules'>; now: () => Date },
  repo: RepoRef,
  input: ProposalInput,
): Promise<AddProposalOutcome> {
  const text = cleanProposalText(input.text)
  if (!text) throw new Error('a proposal needs a text')
  const key = proposalKey(text)
  const at = deps.now().toISOString()
  const evidence = (Array.isArray(input.evidence) ? input.evidence : [input.evidence]).map(
    (item: ProposalEvidence) => ({
      ...item,
      ...(item.excerpt && { excerpt: cleanProposalText(item.excerpt) }),
    }),
  )
  const store = deps.store.reviewRules
  const open = await store.proposals({ repo: repoKey(repo), status: ['open'], limit: 1000 })
  const same =
    open.find((proposal) => proposal.key === key) ??
    open.find((proposal) => wordOverlap(proposal.key, key) >= PROPOSAL_OVERLAP)
  if (same) {
    const merged: ReviewProposal = {
      ...same,
      count: same.count + 1,
      evidence: [...same.evidence, ...evidence].slice(-MAX_PROPOSAL_EVIDENCE),
      updatedAt: at,
      ...(!same.category && input.category && { category: input.category }),
    }
    await store.putProposal(merged)
    return { status: 'merged', proposal: merged, added: evidence.length }
  }
  const proposal: ReviewProposal = {
    id: crypto.randomUUID(),
    repo: repoKey(repo),
    key,
    status: 'open',
    origin: input.origin,
    text,
    ...(input.category && { category: input.category }),
    count: 1,
    evidence: evidence.slice(-MAX_PROPOSAL_EVIDENCE),
    createdAt: at,
    updatedAt: at,
  }
  await store.putProposal(proposal)
  const over = open.length + 1 - MAX_OPEN_PROPOSALS
  if (over > 0) {
    const drop = open
      .filter((item) => item.count === 1)
      .toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, over)
      .map((item) => item.id)
    if (drop.length) await store.setProposalStatus(drop, 'dropped', CAP_ACTOR, at)
  }
  return { status: 'added', proposal, added: evidence.length }
}

/** Sets the status of proposals of `repo`; ids of other repositories are ignored. */
export async function setProposalsStatus(
  deps: { store: Pick<Store, 'reviewRules'>; now: () => Date },
  repo: RepoRef,
  ids: readonly string[],
  status: ProposalStatus,
  by: string,
): Promise<number> {
  const own = (await Promise.all(ids.map((id) => deps.store.reviewRules.getProposal(id)))).flatMap(
    (proposal) => (proposal && proposal.repo === repoKey(repo) ? [proposal.id] : []),
  )
  if (!own.length) return 0
  return deps.store.reviewRules.setProposalStatus(own, status, by, deps.now().toISOString())
}
