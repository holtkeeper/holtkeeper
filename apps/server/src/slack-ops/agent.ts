import type { Agent, TranscriptEntry } from '@holtkeeper/agent'
import { defineTool } from '@holtkeeper/agent-tools'
import type { SlackOpsProgressEvent } from '@holtkeeper/api'
import type { SlackOpsChannelRecord } from '@holtkeeper/store'
import { z } from 'zod'

import { aiLanguageOf } from '../ai-language.ts'
import { type ServerDeps, parseRepo, repoKey } from '../context.ts'
import { type SlackActor, executeProposal } from './executor.ts'
import { inspectReleaseCandidate, inspectScopedRepos } from './inspector.ts'
import { toSlackMrkdwn } from './mrkdwn.ts'
import { type SlackReleaseProposal, type SlackThreadState, bumpVersionBy } from './proposals.ts'

export interface AgentTurnResult {
  replyText: string
  proposal?: SlackReleaseProposal
  executed: boolean
  ignored: boolean
  ignoreReason?: string
  actions: Record<string, unknown>[]
  transcript: TranscriptEntry[]
  model?: string
  costUsd?: number
  repos: string[]
}

export const isTrivialSlackNoise = (text: string): boolean => {
  const trimmed = text.trim()
  if (trimmed.length < 3) return true
  if (trimmed.startsWith('/')) return true
  if (/^:[a-z0-9_+-]+:$/iu.test(trimmed)) return true
  return false
}

export async function runSlackOpsAgent(
  deps: ServerDeps,
  options: {
    channel: SlackOpsChannelRecord
    threadTs: string
    actor: SlackActor
    text: string
    state: SlackThreadState
    dryRun?: boolean
    agent?: Agent
    onProgress?: (event: SlackOpsProgressEvent) => void
  },
): Promise<AgentTurnResult> {
  const { channel, threadTs, actor, text, state, dryRun = false, onProgress } = options
  const ops = deps.store.slackOps
  const transcript: TranscriptEntry[] = []
  const actions: Record<string, unknown>[] = []
  let createdProposal: SlackReleaseProposal | undefined
  let executed = false
  let ignored = false
  let ignoreReason: string | undefined
  const touchedRepos = new Set<string>()

  onProgress?.({ phase: 'resolving', label: 'Loading channel repository scope and memory…' })
  const scoped = await inspectScopedRepos(deps, {
    scope: channel.scope,
    channelId: channel.channelId,
    notablePatterns: channel.notableJobPatterns,
    includeLiveForge: false,
    limit: 60,
  })
  onProgress?.({
    phase: 'thinking',
    label: `Evaluating message across ${scoped.length} scoped repositories…`,
  })
  const firstRepo = scoped[0] ? parseRepo(scoped[0].repo) : undefined
  const language =
    channel.language ??
    (firstRepo ? await aiLanguageOf(deps, firstRepo).catch(() => 'English') : 'English')
  const agentRepo = firstRepo ?? {
    forge: Object.keys(deps.config.forges)[0] ?? 'default',
    path: '*',
  }
  const agent = options.agent ?? (await deps.automaticAgentFor?.(agentRepo, 'agent:slack-ops'))

  if (!agent) {
    return {
      replyText:
        'No AI agent is configured for this channel scope yet. Configure an AI provider in Settings › AI.',
      executed: false,
      ignored: false,
      actions: [],
      transcript: [],
      repos: [],
    }
  }

  const memories = (await ops?.listMemories({ channelId: channel.channelId }).catch(() => [])) ?? []

  const toolset = {
    name: 'slack-ops',
    tools: [
      defineTool({
        name: 'list_channel_projects',
        description:
          'Lists repositories accessible to this Slack channel with package names, learned aliases and branch defaults.',
        input: z.object({}),
        run: async () => {
          onProgress?.({
            phase: 'tool',
            label: `Checking ${scoped.length} channel projects and aliases…`,
          })
          const summary = scoped.map((r) => ({
            repo: r.repo,
            shortName: r.shortName,
            packages: r.packages,
            aliases: r.aliases,
            conventions: r.conventions,
            sourceBranch: r.sourceBranch,
            targetBranch: r.targetBranch,
            tagFormat: r.tagFormat,
          }))
          return JSON.stringify(summary, null, 2)
        },
      }),
      defineTool({
        name: 'inspect_release_state',
        description:
          'Reads live commits, included Jira tasks, version tags and suggested major/minor/patch bump for a repository.',
        input: z.object({
          repo: z.string().min(1).describe('Repository key (forge:path) or path'),
          sourceBranch: z.string().optional(),
          targetBranch: z.string().optional(),
          bump: z.enum(['major', 'minor', 'patch']).optional(),
        }),
        run: async ({ repo, sourceBranch, targetBranch, bump }) => {
          const match = scoped.find(
            (r) =>
              r.repo === repo ||
              r.path === repo ||
              r.shortName.toLowerCase() === repo.toLowerCase(),
          )
          if (!match) return `Repository "${repo}" is outside this channel's allowed scope.`
          touchedRepos.add(match.repo)
          onProgress?.({
            phase: 'tool',
            label: `Inspecting branches, commits and tags of ${match.path}…`,
            repo: match.repo,
          })
          const ref = parseRepo(match.repo)!
          const info = await inspectReleaseCandidate(deps, ref, {
            ...(sourceBranch ? { sourceBranch } : {}),
            ...(targetBranch ? { targetBranch } : {}),
            ...(bump ? { bump } : {}),
          })
          onProgress?.({ phase: 'thinking', label: 'Drafting Slack reply…' })
          return info ? JSON.stringify(info, null, 2) : `Could not inspect ${match.repo}.`
        },
      }),
      defineTool({
        name: 'propose_operation',
        description:
          'Creates a confirmation card in Slack before performing any mutating release action (create-release-mr, create-version-tag, or trigger-deploy). Never executes directly.',
        input: z.object({
          kind: z.enum(['create-release-mr', 'create-version-tag', 'trigger-deploy']),
          items: z
            .array(
              z.object({
                repo: z.string().min(1),
                sourceBranch: z.string().optional(),
                targetBranch: z.string().optional(),
                squash: z.boolean().optional(),
                autoMerge: z.boolean().optional(),
                bump: z.enum(['major', 'minor', 'patch']).optional(),
                tag: z.string().optional(),
                targetEnvironment: z.string().optional(),
                jobName: z.string().optional(),
                summary: z.string().optional(),
              }),
            )
            .min(1),
        }),
        readOnly: false,
        run: async ({ kind, items }) => {
          onProgress?.({
            phase: 'tool',
            label: `Preparing ${kind} confirmation card for ${items.length} project(s)…`,
          })
          const resolvedItems: SlackReleaseProposal['items'] = []
          for (const item of items) {
            const match = scoped.find(
              (r) =>
                r.repo === item.repo ||
                r.path === item.repo ||
                r.shortName.toLowerCase() === item.repo.toLowerCase(),
            )
            if (!match) return `Repository "${item.repo}" is outside this channel's allowed scope.`
            touchedRepos.add(match.repo)
            const ref = parseRepo(match.repo)!
            // oxlint-disable-next-line no-await-in-loop
            const candidate = await inspectReleaseCandidate(deps, ref, {
              ...(item.sourceBranch ? { sourceBranch: item.sourceBranch } : {}),
              ...(item.targetBranch ? { targetBranch: item.targetBranch } : {}),
              ...(item.bump ? { bump: item.bump } : {}),
            }).catch(() => undefined)
            const rawBump = item.bump ?? candidate?.bump
            const bump: 'major' | 'minor' | 'patch' =
              rawBump === 'major' || rawBump === 'minor' ? rawBump : 'patch'
            const nextVer = candidate?.nextVersion ?? bumpVersionBy(candidate?.currentVersion, bump)
            const tag = item.tag ?? candidate?.tag ?? match.tagFormat.replace('{version}', nextVer)
            resolvedItems.push({
              repo: match.repo,
              sourceBranch: item.sourceBranch ?? candidate?.sourceBranch ?? match.sourceBranch,
              targetBranch: item.targetBranch ?? candidate?.targetBranch ?? match.targetBranch,
              squash: item.squash ?? false,
              autoMerge: item.autoMerge ?? true,
              ...(candidate?.currentVersion ? { currentVersion: candidate.currentVersion } : {}),
              bump,
              nextVersion: nextVer,
              tag,
              tagFormat: candidate?.tagFormat ?? match.tagFormat,
              ...(item.targetEnvironment ? { targetEnvironment: item.targetEnvironment } : {}),
              ...(item.jobName ? { jobName: item.jobName } : {}),
              tasks: candidate?.tasks ?? [],
              ...(candidate?.commitCount !== undefined
                ? { commitCount: candidate.commitCount }
                : {}),
              ...(item.summary ? { summary: item.summary } : {}),
            })
          }
          createdProposal = {
            id: `sp-${crypto.randomUUID().slice(0, 10)}`,
            kind,
            status: 'pending',
            createdAt: deps.now().toISOString(),
            requestedBySlackId: actor.slackUserId,
            requestedByName: actor.name,
            items: resolvedItems,
            notablePatterns: channel.notableJobPatterns,
          }
          actions.push({ kind: 'propose', proposalId: createdProposal.id, op: kind })
          onProgress?.({ phase: 'thinking', label: 'Drafting Slack reply…' })
          return `Proposal ${createdProposal.id} created for ${resolvedItems.map((i) => i.repo).join(', ')}. Wait for user confirmation.`
        },
      }),
      defineTool({
        name: 'confirm_pending_proposal',
        description:
          'Executes the most recent pending confirmation card when the user explicitly confirms it in thread text (e.g. "yes", "confirm", "go ahead").',
        input: z.object({
          proposalId: z.string().optional(),
        }),
        readOnly: false,
        run: async ({ proposalId }) => {
          onProgress?.({ phase: 'tool', label: 'Executing confirmed release proposal…' })
          const pending =
            (proposalId
              ? state.proposals.find((p) => p.id === proposalId && p.status === 'pending')
              : undefined) ?? state.proposals.findLast((p) => p.status === 'pending')
          if (!pending) return 'No pending proposal exists in this thread.'
          if (dryRun) {
            actions.push({ kind: 'would-execute', proposalId: pending.id })
            return `Dry run: would execute proposal ${pending.id}.`
          }
          const outcome = await executeProposal(deps, {
            channel,
            threadTs,
            proposal: pending,
            actor,
          })
          pending.status =
            outcome.errors.length === 0 || outcome.watchers.length > 0 ? 'executed' : 'pending'
          executed = true
          actions.push({
            kind: 'execute',
            proposalId: pending.id,
            watchers: outcome.watchers.map((w) => w.id),
            errors: outcome.errors,
          })
          return (
            [...outcome.lines, ...outcome.errors.map((e) => `Error: ${e}`)].join('\n') || 'Done.'
          )
        },
      }),
      defineTool({
        name: 'list_active_watchers',
        description:
          'Lists active MR merge, pipeline rollout and deploy watchers for this channel.',
        input: z.object({}),
        run: async () => {
          onProgress?.({ phase: 'tool', label: 'Checking active pipeline watchers…' })
          const active =
            (await ops?.listWatchers({ channelId: channel.channelId, status: 'active' })) ?? []
          return JSON.stringify(
            active.map((w) => ({ id: w.id, repo: w.repo, kind: w.kind, target: w.target })),
            null,
            2,
          )
        },
      }),
      defineTool({
        name: 'save_memory',
        description:
          'Saves a confirmed colloquial repository alias, pipeline convention, or team note for future requests in this channel.',
        input: z.object({
          kind: z.enum(['alias', 'convention', 'note']),
          key: z.string().min(1).max(120),
          value: z.string().min(1).max(500),
          repo: z.string().optional(),
        }),
        readOnly: false,
        run: async ({ kind, key, value, repo }) => {
          onProgress?.({ phase: 'tool', label: `Saving ${kind} memory "${key}"…` })
          if (dryRun || !ops) {
            actions.push({ kind: 'would-save-memory', memoryKind: kind, key, value })
            return `Dry run: would save ${kind} memory "${key}" -> "${value}".`
          }
          await ops.putMemory({
            id: `mem-${crypto.randomUUID().slice(0, 10)}`,
            channelId: channel.channelId,
            ...(repo
              ? {
                  repo: repoKey(
                    parseRepo(repo) ?? { forge: scoped[0]?.forge ?? 'default', path: repo },
                  ),
                }
              : {}),
            kind,
            key,
            value,
            source: 'learned',
            threadTs,
            createdBy: actor.name,
            updatedAt: deps.now().toISOString(),
          })
          actions.push({ kind: 'save-memory', memoryKind: kind, key, value })
          return `Saved ${kind} memory "${key}" -> "${value}".`
        },
      }),
      defineTool({
        name: 'ignore_message',
        description:
          'Marks the latest message as needing nothing from you (casual chat, or colleagues talking to each other) so you do not reply. In a thread, pass a one-sentence reason in the response language; it is shown as a single short note.',
        input: z.object({
          reason: z.string().trim().max(200).optional(),
        }),
        run: async ({ reason }) => {
          ignored = true
          if (reason) ignoreReason = reason
          return 'Ignored.'
        },
      }),
    ],
  }

  const systemLines = [
    'You are Holtkeeper, a cautious release & deployment assistant inside Slack.',
    'Always respond concisely in the requested prose language while keeping repository paths, branches, tags, job names, and technical terms in English.',
    'Format every reply in native Slack mrkdwn, never GitHub/CommonMark Markdown: use single *bold* (never **bold**), _italic_, `code`, and <https://...|label> links. Never output Markdown pipe tables (| col | col |) or # headings; present multi-repository lists as compact bullet points (• `group/repo` — ...).',
    'When all scoped repositories belong to the same forge, omit the internal `forge:` prefix in user-facing text (write `wnf3/app`, not `winfinity:wnf3/app`).',
    `Response language: ${language}.`,
    'In smart mode, if a top-level message is casual chat unrelated to the channel playbook or scoped repositories, call ignore_message and stay silent.',
    'Inside a thread, if the latest messages are colleagues talking to each other (for example addressed to another person with <@...>) and ask nothing of you, call ignore_message with a one-sentence reason in the response language instead of replying.',
    'Never perform mutating actions without first calling propose_operation so the user sees a confirmation card with projects, tasks, and version bump options.',
    'Only call confirm_pending_proposal when the user explicitly confirms in the thread.',
    'When a user resolves an ambiguous colloquial project name, offer or call save_memory with kind="alias".',
    channel.playbook ? `\nChannel Playbook:\n${channel.playbook}` : '',
    memories.length
      ? `\nChannel Memory:\n${memories.map((m) => `- [${m.kind}] ${m.key}: ${m.value}`).join('\n')}`
      : '',
    scoped.length
      ? `\nAllowed Repositories (${scoped.length}):\n${scoped.map((r) => `- ${r.repo} (aliases: ${r.aliases.join(', ') || 'none'}; packages: ${r.packages.join(', ') || 'none'})`).join('\n')}`
      : '\nNo repositories are currently in scope for this channel.',
  ].filter(Boolean)

  const history = state.messages
    .slice(-12)
    .map((m) => `${m.role === 'user' ? (m.author ?? 'User') : 'Holtkeeper'}: ${m.text}`)
    .join('\n')

  const pendingSummary = state.proposals
    .filter((p) => p.status === 'pending')
    .map((p) => `${p.id} (${p.kind}): ${p.items.map((i) => `${i.repo} ${i.tag ?? ''}`).join(', ')}`)
    .join('\n')

  const prompt = [
    history ? `Thread history:\n${history}` : '',
    pendingSummary ? `Pending confirmation proposals:\n${pendingSummary}` : '',
    `Latest message from ${actor.name}:\n${text}`,
  ]
    .filter(Boolean)
    .join('\n\n')

  const result = await agent.run({
    dir: process.cwd(),
    taskKind: 'slack-ops',
    tier: 'main',
    maxTurns: 8,
    system: systemLines.join('\n'),
    prompt,
    toolsets: [toolset],
    transcript: {
      write: (entry) => {
        transcript.push(entry)
      },
    },
  })

  onProgress?.({ phase: 'done', label: 'Completed' })
  return {
    replyText: toSlackMrkdwn(result.text.trim()),
    ...(createdProposal ? { proposal: createdProposal } : {}),
    executed,
    ignored,
    ...(ignoreReason ? { ignoreReason } : {}),
    actions,
    transcript,
    ...(result.model ? { model: result.model } : {}),
    ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
    repos: [...touchedRepos],
  }
}
