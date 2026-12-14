import type { Agent, Toolset } from '@holtkeeper/agent'
import { type AnalyzerContext, defineAnalyzer } from '@holtkeeper/analyzer'
import type { GitForge, MergeRequest, RepoRef } from '@holtkeeper/forge'
import { type IssueTracker, issueDetails } from '@holtkeeper/issues'
import {
  type MessageStore,
  agentTranslator,
  detectLocale,
  localeLabel,
  normalizeLocale,
  resolveMessages,
} from '@holtkeeper/messages'
import type { QualityCheck } from '@holtkeeper/quality'
import type { ReviewHistory } from '@holtkeeper/review-ui'
import type { RepoRuleFile, RuleSourceRef } from '@holtkeeper/rules'
import type { ProposalEvidence, ProposalOrigin } from '@holtkeeper/store'
import { z } from 'zod'

import { reviewAnalysis } from './analysis.ts'
import type { ReviewAssetsConfig } from './assets.ts'
import { type ReviewCheckName, reviewCheckNames } from './checks.ts'
import { collectDeclines } from './declines.ts'
import { DEFAULT_DEEP_FROM_MINUTES, DEFAULT_REVIEW_DEPTH, reviewDepths } from './depth.ts'
import type { ReviewIntro } from './format.ts'
import { GO_GUIDELINES_TAG, type GoGuidelineSet } from './go-guidelines/schema.ts'
import { bundledGoGuidelines } from './go-guidelines/snapshot.ts'
import { readCheckoutRules } from './guidelines.ts'
import { liveProgress, replySteps } from './live.ts'
import { type ReviewMessages, englishReviewMessages, reviewMessageCatalog } from './messages.ts'
import { withPhase } from './phase.ts'
import {
  DEFAULT_REVIEW_COST_LIMIT_USD,
  type ReviewGuide,
  type ReviewOptions,
  type ReviewForge,
  type ReviewSteps,
  previousReview,
  requireReviewForge,
  reviewMergeRequest,
  reviewRef,
} from './pipeline.ts'
import { type ReviewStage, startProgress } from './progress.ts'
import type { ReleaseOverview } from './release-schema.ts'
import {
  RELEASE_MARKER,
  type ReleaseImages,
  buildReleaseOverview,
  releaseOverviewNote,
  releaseTexts,
  upsertMarkedNote,
} from './release.ts'
import { type ReplyOutcome, answerReplies, pendingReplies } from './replies.ts'
import { type ReviewData, type ReviewUsage, type ThreadAction, severities } from './schema.ts'
import { DEFAULT_IGNORE } from './scope.ts'
import {
  DEFAULT_REVIEW_TIME_MODEL,
  DEFAULT_SIZE_THRESHOLDS,
  reviewTimeModelInfo,
  reviewTimeModels,
} from './size.ts'
import {
  DEFAULT_RELEASE_BRANCHES,
  isReleaseIntoStable,
  isReleaseMergeRequest,
  skipReason,
  skippedReview,
} from './skip.ts'

const flag = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
)

const list = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (value) =>
      typeof value === 'string'
        ? value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : value,
    z.array(item),
  )

/** Options of the `review` analyzer. */
export const reviewOptionsSchema = z.object({
  mergeRequest: z.coerce.number().int().positive(),
  mode: z.enum(['auto', 'full', 'incremental']).default('auto'),
  maxComments: z.coerce.number().int().min(0).default(15),
  minSeverity: z.enum(severities).default('minor'),
  includeChecks: z.union([flag, list(z.enum(reviewCheckNames))]).default([]),
  approve: z.enum(['never', 'when-clean']).default('never'),
  resolveSummary: z.enum(['when-clean', 'always', 'never']).default('when-clean'),
  depth: z
    .enum(reviewDepths)
    .default(DEFAULT_REVIEW_DEPTH)
    .describe(
      'Model of the review: standard (Sonnet), deep (Opus), or auto (default): Opus when the estimated review time of the reviewed changes reaches deepFromMinutes, Sonnet otherwise.',
    ),
  deepFromMinutes: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_DEEP_FROM_MINUTES)
    .describe('Estimated review minutes from which depth auto reviews with Opus (default 60).'),
  verify: flag
    .default(true)
    .describe(
      'A second agent pass tries to disprove each finding by reading the code (Opus for major and critical, else the review model) and drops the ones the code contradicts.',
    ),
  costLimitUsd: z.coerce
    .number()
    .min(0)
    .default(DEFAULT_REVIEW_COST_LIMIT_USD)
    .describe(
      'Soft spend limit of one review in USD: a pass that reaches its share stops reading and posts what it found. 0 turns it off.',
    ),
  impact: flag
    .default(true)
    .describe(
      'Computed callers, readers and writers and tests of the changed declarations in the review prompt.',
    ),
  ignore: list(z.string().min(1)).default([...DEFAULT_IGNORE]),
  maxDiffLines: z.coerce.number().int().positive().default(3000),
  language: z.string().min(1).optional(),
  instructions: z.string().optional(),
  replies: flag.default(false),
  request: z
    .object({
      via: z.enum(['mention', 'button', 'command', 'mcp']),
      by: z.string().max(100),
    })
    .optional()
    .describe('Who asked for this review and how; set by the server for requested reviews.'),
  releaseBranches: list(z.string().regex(/^[^:]+:[^:]+$/)).default([...DEFAULT_RELEASE_BRANCHES]),
  force: flag.default(false),
  releaseOnly: flag
    .default(false)
    .describe(
      'Only refresh the release overview and auto-approve of a release merge request; any other merge request is left alone.',
    ),
  progressNote: z
    .enum(['first', 'always', 'never'])
    .default('first')
    .describe(
      'Note saying the review is running, removed when it ends: first (default) only before the first review of a merge request, always before every review, never.',
    ),
  goGuidelines: z
    .object({
      enabled: flag.default(true),
      tag: z.string().regex(GO_GUIDELINES_TAG).optional(),
    })
    .default({ enabled: true })
    .describe(
      'Modern Go guidelines (JetBrains/go-modern-guidelines) for merge requests changing Go modules: enabled (default true) and an optional release tag to pin, e.g. v0.1.1.',
    ),
  sizeAdvice: z
    .object({
      enabled: flag.default(true),
      largeMinutes: z.coerce
        .number()
        .int()
        .positive()
        .default(DEFAULT_SIZE_THRESHOLDS.largeMinutes),
      tooLargeMinutes: z.coerce
        .number()
        .int()
        .positive()
        .default(DEFAULT_SIZE_THRESHOLDS.tooLargeMinutes),
      model: z
        .enum(reviewTimeModels)
        .default(DEFAULT_REVIEW_TIME_MODEL)
        .meta({
          'x-labels': Object.fromEntries(
            reviewTimeModels.map((id) => [id, reviewTimeModelInfo[id].label]),
          ),
        })
        .describe(
          `How the review time is estimated. ${reviewTimeModels
            .map((id) => {
              const info = reviewTimeModelInfo[id]
              return `${info.label}: ${info.summary} Source: ${info.source}.`
            })
            .join(' ')}`,
        ),
    })
    .default({ enabled: true, ...DEFAULT_SIZE_THRESHOLDS, model: DEFAULT_REVIEW_TIME_MODEL })
    .describe(
      'Estimated human review time in the summary, by the chosen model; from largeMinutes (default 60) the summary advises splitting the merge request by functionality, from tooLargeMinutes (default 120) it says a person cannot review it thoroughly.',
    ),
})

/** What the host provides besides the analyzer context. All optional. */
export interface ReviewAnalyzerDeps {
  /** Quality checks `includeChecks` may run, by name. */
  checks?: Partial<Record<ReviewCheckName, QualityCheck>>
  /**
   * The checks for one repository, e.g. built with its settings; wins over `checks`. A failure
   * falls back to `checks`.
   */
  checksFor?: (repo: RepoRef) => Promise<Partial<Record<ReviewCheckName, QualityCheck>>>
  /**
   * The rules of a review or thread reply (the repository's rules page resolved with its
   * includes and blocks), from the repository's rules files (read from the checkout), the merge
   * request's changed files (absent for thread replies: every scoped file may apply) and its
   * target branch (local includes are read there); they become the agent's stable context, and
   * their sources are stored with the review as `ruleSources`. Without it the review follows the
   * Holtkeeper defaults and the repository's REVIEW.md.
   */
  guideFor?: (
    repo: RepoRef,
    request: {
      repoFiles: readonly RepoRuleFile[]
      files?: readonly string[]
      targetBranch?: string
    },
  ) => Promise<ReviewGuide | undefined>
  /**
   * Takes REVIEW.md suggestions: a thread reply that conceded or accepted a decline with a reason
   * that holds for other merge requests. Failures are logged and never fail the run.
   */
  proposals?: {
    add(
      repo: RepoRef,
      proposal: { origin: ProposalOrigin; text: string; evidence: ProposalEvidence },
    ): Promise<unknown>
  }
  /** Panel URL of a repository's rules page at `section` or page `line`; links of the notice, rules and image checks. */
  rulesPageUrl?: (repo: RepoRef, section?: string, line?: number) => string | undefined
  /** The `review.assets` setting of a repository; without it images are not checked. */
  reviewAssets?: (repo: RepoRef) => Promise<ReviewAssetsConfig | undefined>
  /**
   * Markdown under each posted finding of a merge request, e.g. its signed Dismiss button, in the
   * review's language (`messages`).
   */
  findingFooter?: (
    repo: RepoRef,
    mergeRequest: number,
    finding: ReviewData['comments'][number],
    messages: ReviewMessages,
  ) => string | undefined
  /**
   * Review-specific agent tool sets. The host attaches the shared code tools to every agent
   * itself.
   */
  toolsetsFor?: (context: { repo: RepoRef; dir: string }) => readonly Toolset[]
  /**
   * The public API changes a merge request makes, computed from its base commit and the head
   * checkout without storing anything (see `ReviewRun.apiChanges`); without it the prompt has no
   * such section.
   */
  apiChangesFor?: (
    repo: RepoRef,
    context: { dir: string; baseSha: string; files: readonly string[]; signal?: AbortSignal },
  ) => Promise<string | undefined>
  /**
   * The issue tracker of a repository, whose `issue` gives reviews the tickets a merge request
   * names; without it, or without a tracker for the repository, reviews get no ticket context.
   */
  issueTrackerFor?: (repo: RepoRef) => Promise<IssueTracker | undefined>
  /**
   * The modern Go guidelines, for an optional pinned tag (falling back to another set when that
   * tag is not available). Default: the bundled snapshot.
   */
  goGuidelines?: (tag?: string) => Promise<GoGuidelineSet>
  /**
   * Username Holtkeeper posts as, or a function giving it per repository (forges differ);
   * markers in note bodies identify our notes either way.
   */
  botUsername?: string | ((repo: RepoRef) => string | undefined)
  /**
   * Translations of the review's fixed texts (`reviewMessageCatalog`). Without it every note is in
   * English; with it notes use the review language, and missing or outdated translations are made
   * with the run's agent when the store's settings allow it.
   */
  messages?: MessageStore
  /**
   * What the summary of a merge request review adds (`ReviewIntro`): settings links, actions and
   * the MCP suggestion on the first review, the requested-review line on requested ones. Called
   * once per review with the review's fixed texts and, inside the task engine, the id of the job
   * running it, so images about this run (`liveStatusFor`) can name it; a failure leaves it out.
   */
  introFor?: (input: {
    repo: RepoRef
    mergeRequest: MergeRequest
    request?: { via: string; by: string }
    messages: ReviewMessages
    jobId?: string
  }) => Promise<ReviewIntro | undefined>
  /**
   * The repository's past review speed, which scales the human review estimate of a merge
   * request's first review; a failure or `undefined` leaves the estimate uncalibrated.
   */
  reviewHistoryFor?: (repo: RepoRef) => Promise<ReviewHistory | undefined>
  /**
   * Remembers which thread replies were already classified (`collectDeclines`): `claim` answers
   * `true` only the first time for a key, `release` frees a key whose classification failed.
   * Without it, or without `proposals`, replies people leave without mentioning the bot are not
   * turned into REVIEW.md suggestions.
   */
  declines?: { claim(key: string): Promise<boolean>; release(key: string): Promise<void> }
  /**
   * Release merge requests (a `releaseBranches` pair into the default branch) get a release
   * overview note instead of a review when this is set: `blockedPaths` are the APPROVALS.md
   * blocked globs, `criticalVulnerabilities` the repository's open critical vulnerabilities
   * (`undefined` when unknown), `images` where the summary badge and Create tag button are served.
   */
  release?: {
    blockedPaths(repo: RepoRef): Promise<readonly string[]>
    criticalVulnerabilities?(repo: RepoRef): Promise<number | undefined>
    images?(repo: RepoRef): ReleaseImages | undefined
  }
  /**
   * Runs after a release overview or a review was posted: decides auto-approve for the merge
   * request and acts on it. Agent runs add to `usage`. A failure is logged and never fails the run.
   */
  autoApprove?: (input: AutoApproveInput) => Promise<void>
  steps?: Partial<ReviewSteps>
}

/** What `ReviewAnalyzerDeps.autoApprove` gets: the merge request and what the run found. */
export type AutoApproveInput = {
  repo: RepoRef
  mergeRequest: MergeRequest & { headSha: string }
  messages: ReviewMessages
  agent?: Agent
  dir?: string
  usage: ReviewUsage
  log?: (line: string) => void
  signal?: AbortSignal
} & ({ kind: 'release'; overview: ReleaseOverview } | { kind: 'review'; data: ReviewData })

/**
 * The language of a review's fixed texts as a base language code: `language` when it names one,
 * else the language of the merge request description (the language the agent writes in), else
 * English.
 */
export function reviewLocale(language: string | undefined, description: string): string {
  return normalizeLocale(language) ?? detectLocale(description) ?? 'en'
}

const sum = (a: number | undefined, b: number | undefined) =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0)

/** `data` with the usage of runs outside the pipeline (text translations) added. */
const addUsage = (data: ReviewData, extra: ReviewUsage): ReviewData => {
  if (!extra.turns) return data
  const base = data.usage ?? { turns: 0 }
  const costUsd = sum(base.costUsd, extra.costUsd)
  const inputTokens = sum(base.inputTokens, extra.inputTokens)
  const outputTokens = sum(base.outputTokens, extra.outputTokens)
  return {
    ...data,
    usage: {
      ...base,
      turns: base.turns + extra.turns,
      ...(costUsd !== undefined && { costUsd }),
      ...(inputTokens !== undefined && { inputTokens }),
      ...(outputTokens !== undefined && { outputTokens }),
    },
  }
}

async function headCheckout(context: AnalyzerContext<ReviewOptions>, headSha: string) {
  const dir = context.dir
  if (dir) {
    const current = await context.runner.run(['git', 'rev-parse', 'HEAD'], { cwd: dir })
    if (current.exitCode === 0 && current.stdout.trim() === headSha) return dir
  }
  if (!context.checkout) return dir
  context.log?.(`checking out the merge request head ${headSha.slice(0, 8)}`)
  return (await context.checkout(context.repo, { ref: headSha })).dir
}

/** The review's fixed texts in the review language; translating runs on the job's agent and `usage` collects its cost. */
async function reviewTexts(
  context: AnalyzerContext<ReviewOptions>,
  deps: ReviewAnalyzerDeps,
  mr: { description: string },
) {
  const { options } = context
  const usage: ReviewUsage = { turns: 0 }
  const messages: ReviewMessages = deps.messages
    ? await resolveMessages({
        catalog: reviewMessageCatalog,
        locale: reviewLocale(options.language, mr.description),
        store: deps.messages,
        ...(context.agent && {
          translator: agentTranslator({
            agent: context.agent,
            ...(context.signal && { signal: context.signal }),
            track: (result) => {
              usage.turns += result.turns
              if (result.costUsd !== undefined)
                usage.costUsd = (usage.costUsd ?? 0) + result.costUsd
              if (result.usage) {
                usage.inputTokens = (usage.inputTokens ?? 0) + result.usage.inputTokens
                usage.outputTokens = (usage.outputTokens ?? 0) + result.usage.outputTokens
              }
            },
          }),
        }),
        ...(context.log && { log: context.log }),
      })
    : englishReviewMessages
  return { messages, usage }
}

/**
 * The review's fixed texts in the review language and, unless `progressNote` rules it out, the
 * posted "review is running" note. Translating runs on the job's agent; `usage` collects its cost.
 */
async function startTexts(
  context: AnalyzerContext<ReviewOptions & { progressNote?: 'first' | 'always' | 'never' }>,
  deps: ReviewAnalyzerDeps,
  forge: GitForge,
  mr: MergeRequest,
  botUsername: string | undefined,
) {
  const { options, repo } = context
  const { messages, usage } = await reviewTexts(context, deps, mr)
  const intro = deps.introFor
    ? await deps
        .introFor({
          repo,
          mergeRequest: mr,
          ...(options.request && { request: options.request }),
          messages,
          ...(context.jobId !== undefined && { jobId: context.jobId }),
        })
        .catch((error: unknown) => {
          context.log?.(
            `review intro failed: ${error instanceof Error ? error.message : String(error)}`,
          )
          return undefined
        })
    : undefined
  const policy = options.progressNote ?? 'first'
  const first =
    policy !== 'first' ||
    !context.history ||
    !(await previousReview(context.history.analyses, repo, mr.id).catch(() => undefined))
  const owner = (await forge.getCurrentUser?.().catch(() => undefined))?.username ?? botUsername
  const progressIntro = intro?.requested ? { ...intro, mcpPromo: undefined } : intro
  const progress =
    policy !== 'never' && first
      ? await startProgress({
          forge,
          repo: repo.path,
          mergeRequest: mr.id,
          messages,
          verify: options.verify !== false,
          ...(progressIntro && { intro: progressIntro }),
          ...(owner && { owner }),
          ...(context.log && { log: context.log }),
        })
      : undefined
  return { messages, usage, progress, intro }
}

/** One line on what a replies run did, for the stored record. */
function repliesSummary(outcomes: readonly ReplyOutcome[]): string {
  if (outcomes.length === 0) return 'No replies waiting for an answer.'
  const count = (test: (outcome: ReplyOutcome) => boolean) => outcomes.filter(test).length
  const parts = [
    [count((o) => o.replied), 'answered'],
    [count((o) => o.resolved), 'resolved'],
    [count((o) => o.action === 'ack'), 'needed no answer'],
    [count((o) => o.action === 'skipped'), 'skipped'],
  ] as const
  return `Replies in ${outcomes.length} ${outcomes.length === 1 ? 'thread' : 'threads'}: ${parts
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
    .join(', ')}.`
}

/**
 * The `review` analyzer: an AI review of one merge request, stored under `ref` `!<iid>`. With
 * `replies` it answers the replies people left in its threads instead (`answerReplies`), checking
 * out the head only when a reply needs the code. Review jobs should set `ref` to the head sha so
 * the checkout already sits at the reviewed commit.
 */
export function createReviewAnalyzer(deps: ReviewAnalyzerDeps = {}) {
  return defineAnalyzer<ReviewData, ReviewOptions>({
    kind: 'review',
    analysis: reviewAnalysis,
    scope: 'repo',
    needs: { checkout: true, forge: true, agent: 'optional', history: true },
    interactive: true,
    options: reviewOptionsSchema,
    flags: [
      { flag: 'mr', option: 'mergeRequest', description: 'merge request number (required)' },
      { flag: 'mode', option: 'mode', description: 'auto, full or incremental (default auto)' },
      {
        flag: 'max-comments',
        option: 'maxComments',
        description: 'most inline comments (default 15)',
      },
      {
        flag: 'min-severity',
        option: 'minSeverity',
        description: 'info, minor, major or critical (default minor)',
      },
      {
        flag: 'checks',
        option: 'includeChecks',
        description: 'true or a list: secrets',
      },
      { flag: 'approve', option: 'approve', description: 'never or when-clean (default never)' },
      {
        flag: 'language',
        option: 'language',
        description: 'language of comments (default: the MR description)',
      },
    ],
    async run(context) {
      if (!context.forge) throw new Error('review needs a forge')
      const forge = requireReviewForge(context.forge)
      const { options, repo } = context
      const mr = await forge.getMergeRequest(repo.path, options.mergeRequest)
      const subject = { title: mr.title, author: mr.author, url: mr.webUrl }
      const live = context.progress
        ? liveProgress({
            report: context.progress,
            subject,
            verify: options.verify !== false,
            ...(context.signal && { signal: context.signal }),
          })
        : undefined
      const botUsername =
        typeof deps.botUsername === 'function' ? deps.botUsername(repo) : deps.botUsername
      const skip =
        options.replies || options.force
          ? undefined
          : skipReason(mr, {
              releaseBranches: options.releaseBranches ?? DEFAULT_RELEASE_BRANCHES,
            })
      if (skip || options.releaseOnly) {
        const reason = skip ?? 'not a release merge request'
        context.log?.(`not reviewing: ${reason}`)
        const release = deps.release
          ? await releaseRun(context, deps, forge, mr, botUsername).catch((error: unknown) => {
              context.log?.(
                `release overview failed: ${error instanceof Error ? error.message : String(error)}`,
              )
              return undefined
            })
          : undefined
        const skipped = skippedReview(mr, reason)
        return {
          data: release
            ? addUsage({ ...skipped, release: release.overview }, release.usage)
            : skipped,
          ref: reviewRef(mr.id),
        }
      }
      if (options.replies) context.progress?.({ steps: replySteps(), subject })
      else live?.('prepare')
      // Posted before the checkout, which can take a while on large repositories.
      const texts = options.replies
        ? undefined
        : await startTexts(context, deps, forge, mr, botUsername)
      const workspaceAt = async () => {
        const dir = await headCheckout(context, mr.headSha)
        const toolsets = dir && deps.toolsetsFor ? deps.toolsetsFor({ repo, dir }) : undefined
        return { dir, toolsets }
      }
      const reviewOrReply = async () => {
        if (options.replies) {
          if (!context.agent) throw new Error('answering threads needs an agent')
          const started = performance.now()
          const usage: ReviewUsage = { turns: 0 }
          const pending = await pendingReplies({
            forge,
            repo,
            mr: mr.id,
            ...(botUsername ? { botUsername } : {}),
            mentioned: true,
          })
          let ruleSources: RuleSourceRef[] = []
          const outcomes = await answerReplies({
            forge,
            repo,
            mr: { id: mr.id, headSha: mr.headSha },
            pending,
            agent: withPhase(context.agent, 'reply'),
            workspace: async () => {
              const { dir, toolsets } = await workspaceAt()
              const guide = deps.guideFor
                ? await deps
                    .guideFor(repo, {
                      repoFiles: dir
                        ? await readCheckoutRules(context.runner, dir, context.signal)
                        : [],
                    })
                    .catch((error: unknown) => {
                      context.log?.(
                        `rules lookup failed: ${error instanceof Error ? error.message : String(error)}`,
                      )
                      return undefined
                    })
                : undefined
              if (guide?.text) ruleSources = guide.sources
              return {
                ...(dir ? { dir } : {}),
                ...(toolsets ? { toolsets } : {}),
                ...(guide?.text ? { context: guide.text } : {}),
              }
            },
            messages: async () => {
              const fixed = await reviewTexts(context, deps, mr)
              usage.turns += fixed.usage.turns
              if (fixed.usage.costUsd !== undefined)
                usage.costUsd = (usage.costUsd ?? 0) + fixed.usage.costUsd
              return fixed.messages
            },
            ...(botUsername ? { botUsername } : {}),
            language: options.language ?? localeLabel(reviewLocale(undefined, mr.description)),
            usage,
            ...(context.log ? { log: context.log } : {}),
            ...(context.signal ? { signal: context.signal } : {}),
          })
          await addProposals(deps, context, repo, mr, outcomes)
          const data: ReviewData = {
            mergeRequest: {
              id: mr.id,
              title: mr.title,
              webUrl: mr.webUrl,
              sourceBranch: mr.sourceBranch,
              targetBranch: mr.targetBranch,
              author: mr.author,
            },
            head: mr.headSha,
            mode: 'reply',
            verdict: 'skipped',
            summary: repliesSummary(outcomes),
            comments: [],
            threads: outcomes.flatMap((outcome): ThreadAction[] =>
              outcome.action === 'skipped'
                ? []
                : [
                    {
                      discussionId: outcome.discussionId,
                      ...(outcome.path !== undefined && { path: outcome.path }),
                      ...(outcome.line !== undefined && { line: outcome.line }),
                      action: outcome.resolved ? 'resolved' : outcome.replied ? 'replied' : 'kept',
                      reason: outcome.action,
                    },
                  ],
            ),
            skipped: [],
            stats: {
              files: 0,
              changedLines: 0,
              dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
            },
            approved: false,
            checks: [],
            ...(usage.turns ? { usage } : {}),
            ...(ruleSources.length ? { ruleSources } : {}),
            durationMs: Math.round(performance.now() - started),
          }
          return { data, ref: reviewRef(mr.id) }
        }

        const { dir, toolsets } = await workspaceAt()
        const guideFor = deps.guideFor
        const checks = deps.checksFor
          ? await deps.checksFor(repo).catch((error: unknown) => {
              context.log?.(
                `checks setup failed: ${error instanceof Error ? error.message : String(error)}`,
              )
              return deps.checks
            })
          : deps.checks
        const assets = deps.reviewAssets
          ? await deps.reviewAssets(repo).catch(() => undefined)
          : undefined
        const { apiChangesFor, issueTrackerFor, findingFooter, rulesPageUrl } = deps
        const reviewHistory = deps.reviewHistoryFor
          ? await deps.reviewHistoryFor(repo).catch(() => undefined)
          : undefined
        const intro = texts?.intro
        const data = await reviewMergeRequest({
          repo,
          forge,
          ...(dir ? { dir } : {}),
          runner: context.runner,
          ...(context.agent ? { agent: context.agent } : {}),
          ...(context.history ? { analyses: context.history.analyses } : {}),
          options,
          ...(checks ? { checks } : {}),
          ...(assets && { assets }),
          ...(rulesPageUrl && { rulesPageUrl }),
          ...(intro && { intro }),
          ...(reviewHistory && { reviewHistory }),
          ...(findingFooter && {
            findingFooter: (finding: ReviewData['comments'][number]) =>
              findingFooter(repo, mr.id, finding, texts?.messages ?? englishReviewMessages) ?? '',
          }),
          ...(guideFor
            ? {
                guide: (repoFiles, files, targetBranch) =>
                  guideFor(repo, { repoFiles, files, ...(targetBranch && { targetBranch }) }),
              }
            : {}),
          ...(toolsets ? { toolsets } : {}),
          ...(apiChangesFor ? { apiChanges: (request) => apiChangesFor(repo, request) } : {}),
          ...(issueTrackerFor && {
            tickets: async (keys) => issueDetails(await issueTrackerFor(repo), keys),
          }),
          ...(botUsername ? { botUsername } : {}),
          goGuidelines: deps.goGuidelines ?? (() => bundledGoGuidelines()),
          ...(deps.steps ? { steps: deps.steps } : {}),
          ...(context.log ? { log: context.log } : {}),
          ...(context.signal ? { signal: context.signal } : {}),
          ...(texts && { messages: texts.messages }),
          onProgress: (stage: ReviewStage) => {
            texts?.progress?.update(stage)
            live?.(stage)
          },
        })
        await texts?.progress?.finish()
        const approveUsage: ReviewUsage = { turns: 0 }
        if (deps.autoApprove && data.mode !== 'skipped')
          await deps
            .autoApprove({
              kind: 'review',
              data,
              repo,
              mergeRequest: mr,
              messages: texts?.messages ?? englishReviewMessages,
              ...(context.agent && { agent: context.agent }),
              ...(dir && { dir }),
              usage: approveUsage,
              ...(context.log && { log: context.log }),
              ...(context.signal && { signal: context.signal }),
            })
            .catch((error: unknown) => {
              context.signal?.throwIfAborted()
              context.log?.(
                `auto-approve failed: ${error instanceof Error ? error.message : String(error)}`,
              )
            })
        const declined =
          dir && context.agent && data.mode !== 'skipped'
            ? await collectDeclinesOf(deps, context, forge, mr, dir, botUsername)
            : undefined
        const withDeclines = addUsage(declined ? addUsage(data, declined) : data, approveUsage)
        return {
          data: texts ? addUsage(withDeclines, texts.usage) : withDeclines,
          ref: reviewRef(mr.id),
        }
      }
      try {
        return await reviewOrReply()
      } catch (error) {
        await texts?.progress?.fail()
        throw error
      }
    },
  })
}

/**
 * The release overview of an open, non-draft release merge request into a stable target
 * (`releaseTargets`): built, written with the run's agent, posted (or the earlier overview
 * edited), then handed to `autoApprove`. `undefined` when `mr` is not such a merge request.
 */
async function releaseRun(
  context: AnalyzerContext<ReviewOptions>,
  deps: ReviewAnalyzerDeps,
  forge: ReviewForge,
  mr: MergeRequest & { headSha: string },
  botUsername: string | undefined,
): Promise<{ overview: ReleaseOverview; usage: ReviewUsage } | undefined> {
  const release = deps.release
  const { repo, options } = context
  if (!release || options.replies || options.force || mr.state !== 'open' || mr.draft)
    return undefined
  const pairs = options.releaseBranches ?? DEFAULT_RELEASE_BRANCHES
  if (!isReleaseMergeRequest(mr, pairs)) return undefined
  const repository = await forge.getRepository(repo.path)
  if (!isReleaseIntoStable(mr, repository.defaultBranch, pairs)) return undefined
  const { messages, usage } = await reviewTexts(context, deps, mr)
  const { apiChangesFor } = deps
  const dir = context.dir
  const { overview, descriptions } = await buildReleaseOverview({
    forge,
    repo,
    mr,
    ...(context.history && { analyses: context.history.analyses }),
    defaultBranch: mr.targetBranch,
    webUrl: repository.webUrl,
    blocked: await release.blockedPaths(repo).catch(() => []),
    ...(botUsername && { botUsername }),
    ...(release.criticalVulnerabilities && {
      criticalVulnerabilities: () => release.criticalVulnerabilities!(repo),
    }),
    ...(dir &&
      apiChangesFor && {
        apiChanges: (baseSha: string, files: readonly string[]) =>
          apiChangesFor(repo, {
            dir,
            baseSha,
            files,
            ...(context.signal && { signal: context.signal }),
          }),
      }),
    ...(context.log && { log: context.log }),
  })
  const linked = await ticketLinks(deps, repo, overview).catch(() => overview)
  const texts = context.agent
    ? await releaseTexts({
        agent: context.agent,
        overview,
        descriptions,
        ...((options.language ?? (messages.locale === 'en' ? undefined : messages.locale)) && {
          language: options.language ?? messages.locale,
        }),
        ...(context.dir && { dir: context.dir }),
        usage,
        ...(context.log && { log: context.log }),
        ...(context.signal && { signal: context.signal }),
      })
    : undefined
  const images = release.images?.(repo)
  await upsertMarkedNote(
    forge,
    repo.path,
    mr.id,
    releaseOverviewNote({
      overview: linked,
      ...(texts && { texts }),
      messages,
      ...(images && { images }),
      ...(mr.webUrl && { mergeRequestUrl: mr.webUrl }),
      now: new Date(),
    }),
    RELEASE_MARKER,
    botUsername,
  )
  if (deps.autoApprove)
    await deps
      .autoApprove({
        kind: 'release',
        overview,
        repo,
        mergeRequest: mr,
        messages,
        ...(context.agent && { agent: context.agent }),
        usage,
        ...(context.log && { log: context.log }),
        ...(context.signal && { signal: context.signal }),
      })
      .catch((error: unknown) => {
        context.signal?.throwIfAborted()
        context.log?.(
          `auto-approve failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
  return { overview, usage }
}

/** `overview` with the tracker links of its tickets, when the repository has a tracker. */
async function ticketLinks(
  deps: ReviewAnalyzerDeps,
  repo: RepoRef,
  overview: ReleaseOverview,
): Promise<ReleaseOverview> {
  const keys = [...new Set(overview.mergeRequests.flatMap((item) => item.tickets))]
  if (!keys.length || !deps.issueTrackerFor) return overview
  const tracker = await deps.issueTrackerFor(repo)
  if (!tracker) return overview
  const urls = new Map(
    (await tracker.issues(keys)).flatMap((issue) => (issue.url ? [[issue.key, issue.url]] : [])),
  )
  return {
    ...overview,
    mergeRequests: overview.mergeRequests.map((item) => {
      const ticketUrls = Object.fromEntries(
        item.tickets.flatMap((key) => {
          const url = urls.get(key)
          return url ? [[key, url]] : []
        }),
      )
      return Object.keys(ticketUrls).length ? { ...item, ticketUrls } : item
    }),
  }
}

/** `collectDeclines` with the analyzer's dependencies; `undefined` when it cannot run. */
async function collectDeclinesOf(
  deps: ReviewAnalyzerDeps,
  context: AnalyzerContext<ReviewOptions>,
  forge: ReviewForge,
  mr: { id: number; webUrl: string },
  dir: string,
  botUsername: string | undefined,
): Promise<ReviewUsage | undefined> {
  const { declines, proposals } = deps
  const { agent, repo } = context
  const listDiscussions = forge.listDiscussions?.bind(forge)
  if (!declines || !proposals || !agent || !listDiscussions) return undefined
  return collectDeclines({
    agent,
    dir,
    claims: declines,
    keyPrefix: `review-decline:${repo.forge}:${repo.path}!${mr.id}#`,
    discussions: () => listDiscussions(repo.path, mr.id),
    ...(botUsername && { botUsername }),
    add: (proposal) =>
      proposals.add(repo, {
        origin: 'dismissal',
        text: proposal.text,
        evidence: {
          mergeRequest: mr.id,
          noteUrl: `${mr.webUrl}#note_${proposal.noteId}`,
          ...(proposal.path && { path: proposal.path }),
          excerpt: proposal.excerpt,
          at: new Date().toISOString(),
        },
      }),
    ...(context.options.language && { language: context.options.language }),
    ...(context.log && { log: context.log }),
    ...(context.signal && { signal: context.signal }),
  })
}

async function addProposals(
  deps: ReviewAnalyzerDeps,
  context: { log?: (line: string) => void },
  repo: RepoRef,
  mr: { id: number; webUrl: string },
  outcomes: readonly ReplyOutcome[],
) {
  if (!deps.proposals) return
  for (const outcome of outcomes) {
    if (!outcome.proposal) continue
    // oxlint-disable-next-line no-await-in-loop -- a run has a handful of answers
    await deps.proposals
      .add(repo, {
        origin: 'dismissal',
        text: outcome.proposal,
        evidence: {
          mergeRequest: mr.id,
          ...(outcome.noteId !== undefined && { noteUrl: `${mr.webUrl}#note_${outcome.noteId}` }),
          ...(outcome.path && { path: outcome.path }),
          ...(outcome.rule && { rule: outcome.rule }),
          at: new Date().toISOString(),
        },
      })
      .catch((error: unknown) =>
        context.log?.(
          `REVIEW.md suggestion not stored: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
  }
}

/** The `review` analyzer without checks, linked rules or proposals. */
export const reviewAnalyzer = createReviewAnalyzer()
