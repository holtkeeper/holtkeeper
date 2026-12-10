import { defineAnalyzer } from '@holtkeeper/analyzer'
import type { RepoRef } from '@holtkeeper/forge'
import { type Metric, type Report, defineAnalysis, metric } from '@holtkeeper/report'
import type { ProposalEvidence, Store } from '@holtkeeper/store'
import { z } from 'zod'

import { type ReviewComment, collectReviewComments } from './evidence.ts'
import { type MinerCall, mineRules, ruleKey } from './generate.ts'
import { MINER_VERSION } from './prompt.ts'

/** Actor of the audit events a run writes. */
export const MINER_ACTOR = 'agent:rule-miner'

/** Most proposals the first run on a repository creates. */
export const FIRST_RUN_PROPOSALS = 10
/** Most proposals every later run creates. */
export const RUN_PROPOSALS = 5
/** Days between two runs on one repository; `force` ignores it. */
export const MINE_INTERVAL_DAYS = 14
/** Most existing rule lines the prompt lists. */
export const EXISTING_RULES = 80
/**
 * Most automatic runs that start on one UTC day (`Analyzer.dailyLimit`): with the per-call cap of
 * the main tier ($0.40) at most $4 a day.
 */
export const DAILY_RUNS = 10

const DAY = 24 * 3600 * 1000

/** What happened to one mined rule. */
export type MinedRuleOutcome = 'created' | 'duplicate' | 'skipped' | 'dropped'

/** One rule of a run, as its record shows it. */
export interface MinedRuleRecord {
  text: string
  outcome: MinedRuleOutcome
  /** The created proposal, or the existing one a duplicate was merged into. */
  proposalId?: string
  files?: string[]
  /** Comments that support it. */
  comments: number
  /** Distinct merge requests among them. */
  mergeRequests: number[]
  /** Comments a duplicate added to the existing proposal as evidence. */
  added?: number
  why: string
}

/** What a `rule-miner` run did, stored as its analysis data. */
export interface RuleMinerData {
  outcome: 'mined' | 'skipped'
  /** Why the run was skipped. */
  reason?: string
  /** No earlier run mined this repository. */
  firstRun?: boolean
  window?: {
    since: string
    until: string
    mergeRequests: number
    discussions: number
    threads: number
    comments: number
  }
  rules: MinedRuleRecord[]
  call?: MinerCall
  version?: number
  /** The one-off extra prompt of the run. */
  prompt?: string
}

const dataSchema: z.ZodType<RuleMinerData> = z.object({
  outcome: z.enum(['mined', 'skipped']),
  reason: z.string().optional(),
  firstRun: z.boolean().optional(),
  window: z
    .object({
      since: z.string(),
      until: z.string(),
      mergeRequests: z.number(),
      discussions: z.number(),
      threads: z.number(),
      comments: z.number(),
    })
    .optional(),
  rules: z.array(
    z.object({
      text: z.string(),
      outcome: z.enum(['created', 'duplicate', 'skipped', 'dropped']),
      proposalId: z.string().optional(),
      files: z.array(z.string()).optional(),
      comments: z.number(),
      mergeRequests: z.array(z.number()),
      added: z.number().optional(),
      why: z.string(),
    }),
  ),
  call: z
    .object({
      tier: z.enum(['main', 'deep']),
      model: z.string(),
      costUsd: z.number(),
      estimateUsd: z.number(),
    })
    .optional(),
  version: z.number().optional(),
  prompt: z.string().optional(),
})

const count = (data: RuleMinerData, outcome: MinedRuleOutcome) =>
  data.rules.filter((rule) => rule.outcome === outcome).length

const summarize = (data: RuleMinerData): Metric[] => [
  metric('created', 'REVIEW.md suggestions created', count(data, 'created')),
  metric('merged', 'Merged into existing suggestions', count(data, 'duplicate')),
  metric('comments', 'Review comments read', data.window?.comments ?? 0),
  metric('cost', 'Cost (USD)', Math.round((data.call?.costUsd ?? 0) * 10_000) / 10_000, {
    unit: 'text',
  }),
]

/** The `rule-miner` analysis kind: one record per mining run. */
export const ruleMinerAnalysis = defineAnalysis<RuleMinerData>({
  kind: 'rule-miner',
  label: 'Rule miner',
  schema: dataSchema,
  summarize,
  toReport(current): Report {
    const data = current.data
    return {
      kind: 'rule-miner',
      title: 'Rule miner',
      subtitle:
        data.outcome === 'skipped'
          ? `Skipped: ${data.reason ?? 'nothing to do'}`
          : data.call
            ? `${data.call.model}, $${data.call.costUsd.toFixed(4)} (estimated $${data.call.estimateUsd.toFixed(2)})`
            : 'Mined',
      subject: { repo: current.repo, ...(current.ref ? { ref: current.ref } : {}) },
      generatedAt: current.createdAt,
      metrics: summarize(data),
      sections: [
        {
          id: 'rules',
          title: 'REVIEW.md suggestions',
          description: [
            data.window
              ? `Merge requests merged since ${data.window.since.slice(0, 10)}: ${data.window.mergeRequests}; reviewer threads read: ${data.window.threads}, of which led to a change: ${data.window.comments}.`
              : '',
            "New suggestions wait on the repository's Rules tab; duplicates add their comments to the suggestion they repeat.",
            data.prompt ? `Extra prompt: ${data.prompt}` : '',
          ]
            .filter(Boolean)
            .join(' '),
          blocks: [
            {
              type: 'table',
              columns: [
                { key: 'text', label: 'Rule' },
                { key: 'outcome', label: 'Outcome' },
                { key: 'files', label: 'Files', format: 'code' },
                { key: 'comments', label: 'Comments' },
                { key: 'why', label: 'Why' },
              ],
              rows: data.rules.map((rule) => ({
                text: rule.text,
                outcome: rule.outcome,
                files: rule.files?.join(', ') ?? null,
                comments: rule.comments,
                why: rule.why,
              })),
            },
          ],
        },
      ],
    }
  },
})

const optionsSchema = z.object({
  /** How many months of merged merge requests the first run reads. */
  months: z.coerce.number().int().min(1).max(24).default(6),
  /** Most proposals a run creates, below the first-run and per-run caps. */
  maxProposals: z.coerce
    .number()
    .int()
    .min(1)
    .max(FIRST_RUN_PROPOSALS)
    .default(FIRST_RUN_PROPOSALS),
  /** Most merged merge requests listed. */
  maxMergeRequests: z.coerce.number().int().min(0).max(200).default(80),
  /** Most merge requests whose review threads are read. */
  discussionMergeRequests: z.coerce.number().int().min(0).max(100).default(40),
  /** Comments that led to a change a run needs before it calls a model. */
  minComments: z.coerce.number().int().min(1).max(50).default(3),
  /** Model tier of the call. */
  tier: z.enum(['main', 'deep']).default('main'),
  /** Run even within `MINE_INTERVAL_DAYS` of the last run or with too few comments. */
  force: z.boolean().default(false),
  /** One-off extra prompt for this run; stored with its record. */
  prompt: z.string().trim().max(2_000).optional(),
})

export type RuleMinerOptions = z.output<typeof optionsSchema>

/** The value of a repository's `minerMarker`. */
export interface MinerMark {
  /** When a run last looked at the repository. */
  at: string
  jobId?: string
  /** Merge requests merged before this time were mined; the next run reads from here. */
  minedUntil?: string
  /** Runs that called a model. */
  runs: number
  /** Proposals all runs created. */
  created: number
}

const markSchema = z.object({
  at: z.string(),
  jobId: z.string().optional(),
  minedUntil: z.string().optional(),
  runs: z.number().default(0),
  created: z.number().default(0),
})

/** The `Store.kv` key of a repository's `MinerMark`: `rule-miner:<forge>:<path>`. */
export const minerMarker = (repo: RepoRef): string => `rule-miner:${repo.forge}:${repo.path}`

/** The repository's `MinerMark`, or `undefined` before its first run or when it is unreadable. */
export async function readMinerMark(
  store: Pick<Store, 'kv'>,
  repo: RepoRef,
): Promise<MinerMark | undefined> {
  const value = await store.kv?.get(minerMarker(repo))
  const parsed = markSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/**
 * The folder every path lies under, as a `folder/**` glob, or `undefined` when one is missing or
 * they share no folder.
 */
export function sourceFolderGlob(paths: readonly (string | undefined)[]): string | undefined {
  if (!paths.length || paths.some((path) => !path)) return undefined
  const folders = paths.map((path) => (path ?? '').split('/').slice(0, -1))
  const [first = [], ...rest] = folders
  let length = first.length
  for (const folder of rest) {
    let shared = 0
    while (shared < Math.min(length, folder.length) && folder[shared] === first[shared]) shared++
    length = shared
  }
  return length ? `${first.slice(0, length).join('/')}/**` : undefined
}

/** What `RuleMinerDeps.proposals.add` answers: a new proposal or the open one it repeats. */
export interface MinerProposalOutcome {
  status: 'added' | 'merged'
  proposal: { id: string; text: string }
  /** Evidence items the call added. */
  added: number
}

/** What the `rule-miner` analyzer needs from the server. */
export interface RuleMinerDeps {
  /** The marker store; with `audit`, every write is audited. */
  store: Pick<Store, 'kv'> & Partial<Pick<Store, 'audit'>>
  /** The repository's REVIEW.md proposal queue. */
  proposals: {
    /** Adds a proposal, or merges it into the open one stating the same rule. */
    add(
      repo: RepoRef,
      proposal: { origin: 'miner'; text: string; evidence: ProposalEvidence[] },
    ): Promise<MinerProposalOutcome>
    /** Rule lines of the effective REVIEW.md and texts of open proposals, for the prompt. */
    existing(repo: RepoRef): Promise<string[]>
  }
  /** Holtkeeper's own account on the repository's forge. */
  botUsername?: (repo: RepoRef) => string | undefined
  now?: () => Date
}

const keyOf = (repo: RepoRef) => `${repo.forge}:${repo.path}`

const evidenceOf = (comment: ReviewComment): ProposalEvidence => ({
  mergeRequest: comment.mergeRequest.id,
  ...(comment.source.url && { noteUrl: comment.source.url }),
  ...(comment.path && { path: comment.path }),
  at: comment.source.at,
})

/**
 * The `rule-miner` analyzer: suggests REVIEW.md rules from what reviewers asked for. It reads the
 * review threads of merge requests merged since its last run (`collectReviewComments`: comments
 * that led to a change), makes one capped agent call (`mineRules`) with the effective REVIEW.md
 * and open proposals in the prompt, and, best supported first, adds each rule to the repository's
 * proposal queue (`origin: 'miner'`, evidence from the comments, never naming people). A rule the
 * queue already has is merged by it (`merged`) and does not count. The first run creates at most
 * `FIRST_RUN_PROPOSALS`, later runs `RUN_PROPOSALS` (both below `maxProposals`).
 *
 * At most one run per repository every `MINE_INTERVAL_DAYS` (`appliesTo` and `run` check the
 * `minerMarker`; `force` overrides), at most `DAILY_RUNS` automatic runs per UTC day. A run with
 * fewer than `minComments` comments calls no model and leaves the window where it was. Without an
 * agent or a forge the run is skipped unmarked; a `BudgetExceededError` propagates with nothing
 * stored. Without `deps` it cannot run.
 */
export function createRuleMinerAnalyzer(deps?: RuleMinerDeps) {
  const now = deps?.now ?? (() => new Date())
  return defineAnalyzer<RuleMinerData, RuleMinerOptions>({
    kind: 'rule-miner',
    analysis: ruleMinerAnalysis,
    scope: 'repo',
    needs: { checkout: true, forge: 'optional', agent: 'optional' },
    defaultBranchOnly: true,
    keepRecords: 10,
    dailyLimit: DAILY_RUNS,
    refresh: { on: 'change', minInterval: `${MINE_INTERVAL_DAYS}d` },
    options: optionsSchema,
    async appliesTo({ repo }) {
      if (!deps) return true
      const mark = await readMinerMark(deps.store, repo)
      return !mark || now().getTime() - Date.parse(mark.at) >= MINE_INTERVAL_DAYS * DAY
    },
    async run(context) {
      const { repo, dir, options, log } = context
      if (!deps) throw new Error('the rule-miner analyzer needs the server proposal queue')
      if (!dir) throw new Error('the rule-miner analyzer needs a checkout')
      if (context.ref !== undefined)
        throw new Error(
          'the rule-miner analyzer reads only the default branch; queue it without a ref',
        )
      const { store } = deps
      const step = context.step ?? (<T>(_: string, run: () => Promise<T>) => run())
      const head = await context.runner.run(['git', 'rev-parse', 'HEAD'], { cwd: dir })
      const sha = head.exitCode === 0 ? head.stdout.trim() || undefined : undefined
      const done = (data: RuleMinerData) => ({ data, ...(sha && { sha }) })
      const skipped = (reason: string) => {
        log?.(`skipped: ${reason}`)
        return done({ outcome: 'skipped', reason, rules: [] })
      }

      const started = now()
      const mark = await readMinerMark(store, repo)
      if (
        mark &&
        !options.force &&
        started.getTime() - Date.parse(mark.at) < MINE_INTERVAL_DAYS * DAY
      )
        return skipped(
          `mined ${mark.at.slice(0, 10)}; the next run is due ${MINE_INTERVAL_DAYS} days later (run with force to repeat)`,
        )
      if (!context.agent) return skipped('no AI agent is configured')
      if (!context.forge) return skipped('no forge client for the repository')
      const agent = context.agent
      const forge = context.forge
      const firstRun = !mark?.runs
      const since = new Date(started)
      since.setUTCMonth(since.getUTCMonth() - options.months)
      if (mark?.minedUntil && Date.parse(mark.minedUntil) > since.getTime())
        since.setTime(Date.parse(mark.minedUntil))
      const writeMark = (value: MinerMark) => store.kv?.set(minerMarker(repo), value)

      const bot = deps.botUsername?.(repo)
      const collected = await step('collect review comments', () =>
        collectReviewComments({
          forge,
          repo,
          since,
          maxMergeRequests: options.maxMergeRequests,
          discussionMergeRequests: options.discussionMergeRequests,
          ...(bot && { botUsername: bot }),
          ...(log && { log }),
          ...(context.signal && { signal: context.signal }),
        }),
      )
      const window = {
        since: since.toISOString(),
        until: started.toISOString(),
        mergeRequests: collected.mergeRequests.length,
        discussions: collected.discussions,
        threads: collected.threads,
        comments: collected.comments.length,
      }
      log?.(
        `evidence: ${window.mergeRequests} merged merge requests since ${window.since.slice(0, 10)}, ${window.threads} reviewer threads, ${window.comments} led to a change`,
      )
      if (collected.comments.length < options.minComments && !options.force) {
        await writeMark({
          runs: 0,
          created: 0,
          ...mark,
          at: started.toISOString(),
          ...(context.jobId && { jobId: context.jobId }),
        })
        const reason = `${collected.comments.length} review comments led to a change since ${window.since.slice(0, 10)}; waiting for ${options.minComments}`
        log?.(`skipped: ${reason}`)
        return done({ outcome: 'skipped', reason, firstRun, window, rules: [] })
      }

      const cap = Math.min(options.maxProposals, firstRun ? FIRST_RUN_PROPOSALS : RUN_PROPOSALS)
      const existing = (await deps.proposals.existing(repo)).slice(0, EXISTING_RULES)

      const mined = await step('mine', () =>
        mineRules({
          agent,
          dir,
          tier: options.tier,
          prompt: {
            repo: keyOf(repo),
            since: window.since.slice(0, 10),
            maxRules: cap,
            comments: collected.comments,
            existing,
            ...(options.prompt && { extra: options.prompt }),
          },
          ...(context.signal && { signal: context.signal }),
          ...(log && { log }),
        }),
      )
      log?.(
        `mined ${mined.rules.length} rules on ${mined.call.model} for $${mined.call.costUsd.toFixed(4)}`,
      )

      const records: MinedRuleRecord[] = mined.dropped.map((rule) => {
        log?.(`dropped "${rule.text}" — ${rule.reason}`)
        return {
          text: rule.text,
          outcome: 'dropped',
          comments: 0,
          mergeRequests: [],
          why: rule.reason,
        }
      })
      const known = new Set(existing.map(ruleKey))
      let created = 0

      await step('store', async () => {
        for (const rule of mined.rules) {
          const at = now().toISOString()
          const base = {
            text: rule.text,
            comments: rule.comments.length,
            mergeRequests: [...new Set(rule.comments.map((comment) => comment.mergeRequest.id))],
          }
          const fresh = !known.has(ruleKey(rule.text))
          if (fresh && created >= cap) {
            records.push({
              ...base,
              outcome: 'skipped',
              why: `over the limit of ${cap} new suggestions`,
            })
            continue
          }
          // oxlint-disable-next-line no-await-in-loop -- one write at a time keeps dedupe exact
          const outcome = await deps.proposals.add(repo, {
            origin: 'miner',
            text: rule.text,
            evidence: rule.comments.map(evidenceOf),
          })
          known.add(ruleKey(rule.text))
          const folder = sourceFolderGlob(rule.comments.map((comment) => comment.path))
          if (outcome.status === 'merged') {
            log?.(`duplicate of "${outcome.proposal.text}" — ${outcome.added} comments added`)
            records.push({
              ...base,
              outcome: 'duplicate',
              proposalId: outcome.proposal.id,
              added: outcome.added,
              why: 'repeats an open suggestion; its comments were added as evidence',
            })
            continue
          }
          created++
          // oxlint-disable-next-line no-await-in-loop -- see above
          await audit('review-rules.proposal.add', outcome.proposal.id, at)
          log?.(
            `suggested "${outcome.proposal.text}" — ${base.comments} comments in ${base.mergeRequests.length} merge requests`,
          )
          records.push({
            ...base,
            outcome: 'created',
            proposalId: outcome.proposal.id,
            ...(folder && { files: [folder] }),
            why: `${base.comments} comments in ${base.mergeRequests.length} merge requests led to a change`,
          })
        }
      })

      await writeMark({
        at: started.toISOString(),
        ...(context.jobId && { jobId: context.jobId }),
        minedUntil: started.toISOString(),
        runs: (mark?.runs ?? 0) + 1,
        created: (mark?.created ?? 0) + created,
      })
      log?.(
        `created ${created} suggestions, merged ${records.filter((rule) => rule.outcome === 'duplicate').length} into open ones`,
      )

      return done({
        outcome: 'mined',
        firstRun,
        window,
        rules: records,
        call: mined.call,
        version: MINER_VERSION,
        ...(options.prompt && { prompt: options.prompt }),
      })

      async function audit(action: string, id: string, at: string) {
        await store.audit?.append({
          at,
          actor: { id: MINER_ACTOR, name: MINER_ACTOR, provider: 'agent' },
          via: 'job',
          action,
          target: { type: 'review-proposal', id, repo: keyOf(repo) },
          outcome: 'ok',
          details: { origin: 'miner', ...(context.jobId && { jobId: context.jobId }) },
        })
      }
    },
  })
}
