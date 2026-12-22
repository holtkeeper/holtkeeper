import {
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import type { ReviewData } from '@holtkeeper/review'
import { z } from 'zod'

import { REPO_FORMS, type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'
import { CODE_REVIEW_APP_URI } from '../mcp-apps/bridge.ts'
import { codeReviewAppResource } from '../mcp-apps/review-app.ts'
import type { MergeRequestReviewStatus, ReviewDiscussionThread } from '../review-status.ts'

/** What `review` did about a review of the merge request's head, when one was missing. */
type ReviewRequest =
  /** It queued one. */
  | 'queued'
  /** Reviews start by themselves on new commits and this head was pushed moments ago. */
  | 'automatic'
  /** The AI budget stopped the review of this head; it is not queued again. */
  | 'blocked'
  /** The review of this head failed again or was canceled; it is not queued again. */
  | 'failed'
  /** It could not tell whether the head was reviewed, so it queued nothing. */
  | 'unknown'
  /** Automatic review is off for the merge request; this request queued one review. */
  | 'requested'
  /** Automatic review is off and the merge request had too many requested reviews today. */
  | 'capped'
  /** Automatic review is off and requests cannot be recorded here. */
  | 'off'

/** What the `reviews` toolset reads, queues and updates for one caller. */
export interface ReviewToolsAccess {
  /**
   * The review state of the merge request `query` names in `repo` (`forge:path`): by number, or
   * the open merge request of a source branch (else its newest one). Rejects with a `ToolError`
   * when the caller may not read the repository's analyses, Holtkeeper cannot read the merge
   * request or none matches.
   */
  status(
    repo: string,
    query: { mergeRequest?: number; branch?: string },
  ): Promise<MergeRequestReviewStatus>
  /**
   * `status`, after making sure a review of the merge request's head is coming: `request` says
   * what was done when none was queued, running or finished for it. Never queues a second review
   * of a head. Rejects like `status`.
   */
  review(
    repo: string,
    query: { mergeRequest?: number; branch?: string },
  ): Promise<{ status: MergeRequestReviewStatus; request?: ReviewRequest }>
  /**
   * Replies to or resolves/reopens a Holtkeeper discussion thread on the merge request, queueing
   * the review bot's thread-reply job when an open reply is left. Optional for read-only fakes.
   */
  act?(
    repo: string,
    input: {
      mergeRequest?: number
      branch?: string
      discussionId: string
      reply?: string
      resolve?: boolean
    },
  ): Promise<{
    status: MergeRequestReviewStatus
    actionSummary: string
    replyQueued?: boolean
  }>
}

/** Characters of a finding body `code_review` quotes. */
const BODY_MAX = 600

const short = (sha: string | undefined) => (sha ? sha.slice(0, 8) : 'unknown')

const verdicts: Record<ReviewData['verdict'], string> = {
  'looks-good': 'Looks good',
  'needs-changes': 'Needs changes',
  skipped: 'Not reviewed',
}

const severityRank = { critical: 0, major: 1, minor: 2, info: 3 }

const clip = (text: string) =>
  text.length > BODY_MAX ? `${text.slice(0, BODY_MAX).trimEnd()}…` : text

const place = (path: string | undefined, line: number | undefined) =>
  path ? `\`${path}${line ? `:${line}` : ''}\`` : 'general'

/** What the agent should do next, from the state; one line each. */
function nextSteps(status: MergeRequestReviewStatus, request?: ReviewRequest): string[] {
  const { mergeRequest: mr, runs, active, replyJob, failed, openThreads } = status
  if (mr.state !== 'open')
    return [`The merge request is ${mr.state}; nothing more will be reviewed.`]
  const again = 'call code_review again in a few minutes for the findings'
  const steps: string[] = []
  const latest = runs[0]?.data
  if (request === 'queued')
    steps.push(
      `${failed ? `The last review job ${failed.status === 'blocked' ? 'was stopped by the AI budget' : failed.status}${failed.error ? ` (${failed.error})` : ''}. ` : ''}A review of ${short(mr.headSha)} was queued just now; ${again}.`,
    )
  else if (request === 'requested')
    steps.push(
      `${status.automatic.reason ? `${status.automatic.reason[0]?.toUpperCase()}${status.automatic.reason.slice(1)}` : 'Automatic review is off'}; this request queued one review of ${short(mr.headSha)}; ${again}. New commits are not reviewed by themselves: call code_review again after pushing.`,
    )
  else if (request === 'capped')
    steps.push(
      'Automatic review is off here and this merge request already had the most requested reviews for today; try again tomorrow.',
    )
  else if (request === 'off')
    steps.push(
      `${status.automatic.reason ?? 'Automatic review is off'}; mention the bot on the merge request to ask for a review.`,
    )
  else if (request === 'automatic')
    steps.push(
      `Reviews start by themselves on new commits and one for ${short(mr.headSha)} is on its way; ${again}.`,
    )
  else if (request === 'blocked')
    steps.push(
      'The AI budget stopped the review of this commit, so it was not queued again this week; call code_review again after the weekly budget resets, or ask someone with access to raise it in the panel.',
    )
  else if (request === 'failed')
    steps.push(
      `The review of this commit ${failed?.status === 'canceled' ? 'was canceled' : `failed${failed?.error ? ` (${failed?.error})` : ''}`} and was not queued again; comment \`/holtkeeper review\` on the merge request to force one, or push a new commit.`,
    )
  else if (request === 'unknown')
    steps.push(
      'Holtkeeper could not tell whether this commit was reviewed already, so it queued nothing; comment `/holtkeeper review` on the merge request to ask for a review.',
    )
  else if (active) steps.push(`A review is ${active.status} for ${short(active.ref)}; ${again}.`)
  else if (!latest && !status.reviewedHead)
    steps.push('No review yet and none could be queued: the head is unknown.')
  else if (status.nothingNewSince && !active)
    steps.push('The newest commits brought nothing new to review.')

  if (replyJob) {
    steps.push(
      `The review bot is ${replyJob.status} to answer thread replies; call code_review with statusOnly: true in a minute to read its response.`,
    )
  }
  if (openThreads?.length)
    steps.push(
      'Fix the open threads or answer them (pass discussionId and reply to discuss with the review bot, or resolve: true to close a settled thread), push, and call code_review again: the next review re-checks them and resolves the fixed ones.',
    )
  else if (latest?.verdict === 'looks-good' && !active && !request)
    steps.push('Nothing left to fix.')
  return steps
}

function renderThreadConversation(thread: ReviewDiscussionThread): string[] {
  if (!thread.messages.length) return []
  return thread.messages.map(
    (msg) =>
      `  - **[${msg.author}${msg.role === 'bot' ? ' · review bot' : ''}]** (${msg.createdAt}): ${clip(msg.body).replaceAll('\n', '\n    ')}`,
  )
}

function renderLiveProgress(status: MergeRequestReviewStatus): string[] {
  const progress = status.active?.progress
  if (!progress) return []
  const parts: string[] = []
  if (progress.steps.length) {
    parts.push(
      progress.steps
        .map((step) => `${step.label} (${step.status}${step.detail ? `: ${step.detail}` : ''})`)
        .join(' → '),
    )
  }
  if (progress.agents) parts.push(`${progress.agents.running}/${progress.agents.total} agents`)
  if (progress.findings !== undefined) parts.push(`${progress.findings} findings so far`)
  if (progress.minutesLeft !== undefined) parts.push(`~${progress.minutesLeft}m left`)
  return parts.length ? ['', `**Live progress:** ${parts.join(' · ')}`] : []
}

/** The Markdown answer of `code_review`. */
function renderReviewStatus(
  status: MergeRequestReviewStatus,
  nameOf: RepoLabel,
  options: {
    request?: ReviewRequest
    actionSummary?: string
    includeThreads?: 'open' | 'all'
  } = {},
): string {
  const { repo, mergeRequest: mr, runs, openThreads, threads } = status
  const lines = [
    `## ${nameOf(repo)}!${mr.id} ${mr.title}`,
    `${mr.state}${mr.draft ? ', draft' : ''} · \`${mr.sourceBranch}\` → \`${mr.targetBranch}\` · head ${short(mr.headSha)} · ${mr.webUrl}`,
  ]
  if (options.actionSummary) {
    lines.push('', `> ${options.actionSummary}`)
  }
  lines.push(...renderLiveProgress(status))

  const latest = runs[0]
  if (latest) {
    const { data } = latest
    lines.push(
      '',
      `**Review: ${verdicts[data.verdict]}** (${data.mode}, ${latest.createdAt}, reviewed ${short(data.head)}${mr.headSha && data.head !== mr.headSha ? ', older than the head' : ''})`,
    )
    if (data.summary.trim()) lines.push('', data.summary.trim())
    const posted = data.comments
      .filter((finding) => finding.posted)
      .toSorted((a, b) => severityRank[a.severity] - severityRank[b.severity])
    if (posted.length) {
      lines.push('', `### Findings of this run (${posted.length})`)
      for (const finding of posted)
        lines.push(
          `- **${finding.severity}** · ${finding.category} · ${place(finding.path, finding.line)} — **${finding.title}**${finding.suggestion ? ' (has a suggestion)' : ''}`,
          `  ${clip(finding.body.trim()).replaceAll('\n', '\n  ')}`,
        )
    }
    if (data.threads.length) {
      lines.push('', '### Earlier threads re-checked in this run')
      for (const thread of data.threads)
        lines.push(
          `- ${thread.action === 'resolved' ? 'Resolved' : 'Still applies'} · ${place(thread.path, thread.line)}: ${thread.reason}`,
        )
    }
  } else lines.push('', '**Review:** none yet')

  const richThreadsById = new Map((threads ?? []).map((t) => [t.discussionId, t]))
  if (openThreads) {
    lines.push('', `### Open Holtkeeper threads (${openThreads.length})`)
    if (!openThreads.length) lines.push('None.')
    for (const thread of openThreads) {
      const idSuffix = thread.discussionId ? ` · thread \`${thread.discussionId}\`` : ''
      lines.push(
        `- ${thread.severity ? `**${thread.severity}** · ` : ''}${thread.category ?? ''} · ${place(thread.path, thread.line)} — ${thread.title}${thread.replies ? ` (${thread.replies} ${thread.replies === 1 ? 'reply' : 'replies'})` : ''}${idSuffix}`,
      )
      const rich = richThreadsById.get(thread.discussionId)
      if (rich) lines.push(...renderThreadConversation(rich))
    }
  }

  const resolvedThreads = (threads ?? []).filter(
    (t) => t.resolved && (options.includeThreads === 'all' || t.messages.length > 0),
  )
  if (resolvedThreads.length) {
    lines.push(
      '',
      `### Resolved Holtkeeper threads${options.includeThreads === 'all' ? '' : ' with replies'} (${resolvedThreads.length})`,
    )
    for (const thread of resolvedThreads) {
      lines.push(
        `- ${thread.severity ? `**${thread.severity}** · ` : ''}${thread.category ?? ''} · ${place(thread.path, thread.line)} — ${thread.title} · thread \`${thread.discussionId}\` (resolved)`,
      )
      lines.push(...renderThreadConversation(thread))
    }
  }

  if (runs.length > 1) {
    lines.push('', '### Earlier runs')
    for (const run of runs.slice(1))
      lines.push(
        `- ${run.createdAt} · ${run.data.mode} · ${short(run.data.head)} · ${verdicts[run.data.verdict]} · ${run.data.comments.filter((finding) => finding.posted).length} findings, ${run.data.threads.filter((thread) => thread.action === 'resolved').length} threads resolved`,
      )
  }

  const steps = nextSteps(status, options.request)
  if (steps.length) lines.push('', '### Next', ...steps.map((step) => `- ${step}`))
  return lines.join('\n')
}

function toStructuredReview(
  status: MergeRequestReviewStatus,
  nameOf: RepoLabel,
  options: { request?: ReviewRequest; actionSummary?: string } = {},
): Record<string, unknown> {
  const latest = status.runs[0]?.data
  const findings = latest
    ? latest.comments
        .filter((f) => f.posted)
        .toSorted((a, b) => severityRank[a.severity] - severityRank[b.severity])
        .map((f) => ({
          id: f.id,
          severity: f.severity,
          category: f.category,
          ...(f.path !== undefined ? { path: f.path } : {}),
          ...(f.line !== undefined ? { line: f.line } : {}),
          title: f.title,
          body: f.body,
          ...(f.suggestion?.replacement ? { suggestion: f.suggestion.replacement } : {}),
        }))
    : []
  return {
    repo: `${status.repo.forge}:${status.repo.path}`,
    repoLabel: nameOf(status.repo),
    mergeRequest: {
      id: status.mergeRequest.id,
      title: status.mergeRequest.title,
      state: status.mergeRequest.state,
      draft: status.mergeRequest.draft,
      sourceBranch: status.mergeRequest.sourceBranch,
      targetBranch: status.mergeRequest.targetBranch,
      ...(status.mergeRequest.headSha ? { headSha: status.mergeRequest.headSha } : {}),
      webUrl: status.mergeRequest.webUrl,
    },
    ...(latest
      ? { verdict: latest.verdict, summary: latest.summary, reviewedHead: latest.head }
      : {}),
    ...(status.active ? { active: status.active } : {}),
    ...(status.replyJob ? { replyJob: status.replyJob } : {}),
    ...(status.failed ? { failed: status.failed } : {}),
    canAct: status.canAct ?? true,
    findings,
    threads: status.threads ?? [],
    nextSteps: nextSteps(status, options.request),
    ...(options.actionSummary ? { actionSummary: options.actionSummary } : {}),
  }
}

/** Name of the tool of the `reviews` toolset. */
export const CODE_REVIEW_TOOL = 'code_review'

/**
 * The `reviews` toolset: `code_review` asks for Holtkeeper's review of a merge request (by number
 * or source branch), reports live progress, findings and full discussion thread replies (including
 * what the review bot answered), and lets the agent or interactive MCP App reply to or resolve
 * threads in place.
 */
export function reviewsToolset(
  access: ReviewToolsAccess,
  nameOf: RepoLabel = plainRepoLabel,
): RegistryToolset {
  return {
    name: 'reviews',
    instructions:
      'After you push a branch or open a merge request, offer the user a Holtkeeper code review: call code_review with the repository and branch, call it again for the findings, and inspect thread replies ([Holtkeeper · review bot]) when asked what the reviewer answered. You can reply to a finding thread (discussionId + reply) or resolve/reopen it (discussionId + resolve). In MCP Apps clients an interactive review widget renders automatically, so keep your chat summary concise.',
    resources: [codeReviewAppResource],
    tools: [
      defineTool({
        name: CODE_REVIEW_TOOL,
        description:
          "Asks for Holtkeeper's code review of a merge request, reports live progress, findings and discussion thread replies (including what the review bot answered), and optionally replies to or resolves a discussion thread. Pass `repo` and `branch` (or `mergeRequest`). With no `discussionId` it ensures a review covers the newest commit (unless `statusOnly: true`) and returns verdict, findings, open and replied threads with their `discussionId` and messages, and next steps. Pass `discussionId` with `reply` to answer a finding or ask the review bot to re-evaluate, or with `resolve: true | false` to resolve or reopen the thread.",
        input: z.object({
          repo: z.string().min(3).describe(`The repository, ${REPO_FORMS}`),
          branch: z.string().min(1).optional().describe('The source branch of the merge request'),
          mergeRequest: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('The merge request number (iid); instead of branch'),
          statusOnly: z
            .boolean()
            .optional()
            .describe('Read current review progress and threads without queueing a new review'),
          includeThreads: z
            .enum(['open', 'all'])
            .optional()
            .describe(
              'Include all resolved Holtkeeper threads too (default: open plus resolved with replies)',
            ),
          discussionId: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Thread discussionId from Open/Resolved Holtkeeper threads to reply to or resolve',
            ),
          reply: z
            .string()
            .min(1)
            .max(8000)
            .optional()
            .describe(
              'Reply message to post in discussionId; queues the review bot to answer if left open',
            ),
          resolve: z
            .boolean()
            .optional()
            .describe('Resolve (true) or reopen (false) the discussionId thread'),
        }),
        readOnly: false,
        ui: {
          resourceUri: CODE_REVIEW_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async ({
          repo,
          branch,
          mergeRequest,
          statusOnly,
          includeThreads,
          discussionId,
          reply,
          resolve,
        }): Promise<McpToolResult> => {
          if (branch === undefined && mergeRequest === undefined)
            throw new ToolError('Pass branch or mergeRequest.')
          const query = {
            ...(branch !== undefined && { branch }),
            ...(mergeRequest !== undefined && { mergeRequest }),
          }

          if (discussionId !== undefined || reply !== undefined || resolve !== undefined) {
            if (!discussionId) {
              throw new ToolError(
                'Pass discussionId when replying to or resolving a review thread.',
              )
            }
            if (reply === undefined && resolve === undefined) {
              throw new ToolError('Pass reply and/or resolve with discussionId.')
            }
            if (!access.act) {
              throw new ToolError('Thread mutations are not available in this context.')
            }
            const acted = await access.act(repo, {
              ...query,
              discussionId,
              ...(reply !== undefined && { reply }),
              ...(resolve !== undefined && { resolve }),
            })
            return {
              text: renderReviewStatus(acted.status, nameOf, {
                actionSummary: `${acted.actionSummary}${acted.replyQueued ? ' Queued Holtkeeper review bot to answer your reply.' : ''}`,
                ...(includeThreads && { includeThreads }),
              }),
              structuredContent: toStructuredReview(acted.status, nameOf, {
                actionSummary: acted.actionSummary,
              }),
            }
          }

          if (statusOnly) {
            const status = await access.status(repo, query)
            return {
              text: renderReviewStatus(status, nameOf, {
                ...(includeThreads && { includeThreads }),
              }),
              structuredContent: toStructuredReview(status, nameOf),
            }
          }

          const { status, request } = await access.review(repo, query)
          return {
            text: renderReviewStatus(status, nameOf, {
              ...(request && { request }),
              ...(includeThreads && { includeThreads }),
            }),
            structuredContent: toStructuredReview(status, nameOf, {
              ...(request && { request }),
            }),
          }
        },
        subject: ({ repo }) => repo,
      }),
    ],
  }
}
