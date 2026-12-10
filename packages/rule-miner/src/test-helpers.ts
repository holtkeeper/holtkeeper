import type { DiffFile, Discussion, GitForge, MergeRequestRecord } from '@holtkeeper/forge'
import type { AuditEventInput, AuditStore, KvStore, ProposalEvidence } from '@holtkeeper/store'

import type { RuleMinerDeps } from './analyzer.ts'
import { ruleKey } from './generate.ts'

export const mergeRequest = (
  id: number,
  overrides: Partial<MergeRequestRecord> = {},
): MergeRequestRecord => ({
  id,
  title: `Add widget panel ${id}`,
  description: '',
  sourceBranch: `feature/${id}`,
  targetBranch: 'main',
  state: 'merged',
  draft: false,
  labels: [],
  author: 'dev-one',
  webUrl: `https://forge.test/acme/widgets/-/merge_requests/${id}`,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: `2026-10-${String(id - 1).padStart(2, '0')}T00:00:00.000Z`,
  mergedAt: `2026-10-${String(id - 1).padStart(2, '0')}T00:00:00.000Z`,
  headSha: `final-${id}`,
  ...overrides,
})

export const note = (id: string, author: string, body: string, system = false) => ({
  id,
  author,
  body,
  createdAt: '2026-10-05T00:00:00.000Z',
  system,
})

export const thread = (
  id: string,
  notes: ReturnType<typeof note>[],
  options: { resolved?: boolean; position?: Discussion['position'] } = {},
): Discussion => ({
  id,
  resolvable: true,
  resolved: options.resolved ?? false,
  notes,
  ...(options.position && { position: options.position }),
})

export const at = (path: string, line: number, headSha = 'early'): Discussion['position'] => ({
  path,
  line,
  side: 'new',
  headSha,
})

/** A diff that replaces line `line` of each path. */
export const replacing = (line: number, ...paths: string[]): DiffFile[] =>
  paths.map((path) => ({
    oldPath: path,
    newPath: path,
    status: 'modified',
    diff: `@@ -${line - 1},3 +${line - 1},3 @@\n keep\n-old\n+new\n keep\n`,
  }))

export function fakeForge(
  records: MergeRequestRecord[],
  discussions: Record<number, Discussion[] | Error>,
  changes: DiffFile[] = [],
) {
  const calls: string[] = []
  const forge: Pick<
    GitForge,
    'listMergeRequests' | 'listDiscussions' | 'compareCommits' | 'getMergeRequest'
  > = {
    async listMergeRequests(repo, query) {
      calls.push(`list ${repo} ${query?.state} ${query?.updatedAfter} ${query?.limit}`)
      return records
    },
    async listDiscussions(repo, id) {
      calls.push(`discussions ${repo} ${id}`)
      const found = discussions[id] ?? []
      if (found instanceof Error) throw found
      return found
    },
    async compareCommits(repo, from, to) {
      calls.push(`compare ${repo} ${from} ${to}`)
      return changes
    },
  }
  return { forge, calls }
}

/** An in-memory proposal queue as the server keeps it: one open proposal per rule text. */
export function fakeProposals(existing: string[] = []) {
  const proposals: { id: string; text: string; key: string; evidence: ProposalEvidence[] }[] = []
  const deps: RuleMinerDeps['proposals'] = {
    add: async (_repo, input) => {
      const key = ruleKey(input.text)
      const same = proposals.find((proposal) => proposal.key === key)
      if (same) {
        same.evidence.push(...input.evidence)
        return { status: 'merged', proposal: same, added: input.evidence.length }
      }
      const proposal = {
        id: `p-${proposals.length + 1}`,
        text: input.text,
        key,
        evidence: [...input.evidence],
      }
      proposals.push(proposal)
      return { status: 'added', proposal, added: input.evidence.length }
    },
    existing: async () => [...existing, ...proposals.map((proposal) => proposal.text)],
  }
  return { deps, proposals }
}

export function fakeStore() {
  const values = new Map<string, unknown>()
  const events: AuditEventInput[] = []
  const kv: Partial<KvStore> = {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value)
    },
  }
  const audit: Partial<AuditStore> = {
    append: async (event) => {
      events.push(event)
      return { ...event, id: String(events.length), seq: events.length, prevHash: '', hash: '' }
    },
  }
  return {
    store: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the methods the miner calls
      kv: kv as KvStore,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
      audit: audit as AuditStore,
    },
    values,
    events,
  }
}
