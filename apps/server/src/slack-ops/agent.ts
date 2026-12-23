import { type Agent, type TranscriptEntry, redactText } from '@holtkeeper/agent'
import { defineTool } from '@holtkeeper/agent-tools'
import type { SlackOpsProgressEvent } from '@holtkeeper/api'
import type { SlackOpsChannelRecord } from '@holtkeeper/store'
import { z } from 'zod'

import { type ServerDeps, parseRepo, repoKey } from '../context.ts'
import { createAssistantTools } from './assistant-tools.ts'
import { type SlackActor, executeProposal, slackClientsFor } from './executor.ts'
import { inspectReleaseCandidate, inspectScopedRepos } from './inspector.ts'
import { toSlackMrkdwn } from './mrkdwn.ts'
import {
  type SlackJiraIssueDraft,
  type SlackReleaseProposal,
  type SlackThreadState,
  bumpVersionBy,
} from './proposals.ts'

export interface AgentTurnResult {
  replyText: string
  proposal?: SlackReleaseProposal
  jiraDraft?: SlackJiraIssueDraft
  jiraDraftConfirmed?: SlackJiraIssueDraft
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
    assistantOnly?: boolean
    isDirectMessage?: boolean
    slackPermalink?: string
    dryRun?: boolean
    agent?: Agent
    onProgress?: (event: SlackOpsProgressEvent) => void
  },
): Promise<AgentTurnResult> {
  const {
    channel,
    threadTs,
    actor,
    text,
    state,
    assistantOnly = false,
    isDirectMessage = false,
    slackPermalink,
    dryRun = false,
    onProgress,
  } = options
  const ops = deps.store.slackOps
  const transcript: TranscriptEntry[] = []
  const actions: Record<string, unknown>[] = []
  let createdProposal: SlackReleaseProposal | undefined
  let createdJiraDraft: SlackJiraIssueDraft | undefined
  let confirmedJiraDraft: SlackJiraIssueDraft | undefined
  let executed = false
  let ignored = false
  let ignoreReason: string | undefined
  const touchedRepos = new Set<string>()

  onProgress?.({ phase: 'resolving', label: 'Loading channel repository scope and memory…' })
  const scoped = assistantOnly
    ? []
    : await inspectScopedRepos(deps, {
        scope: channel.scope,
        channelId: channel.channelId,
        notablePatterns: channel.notableJobPatterns,
        includeLiveForge: false,
        limit: 60,
      })
  onProgress?.({
    phase: 'thinking',
    label: assistantOnly
      ? 'Analyzing request with Atlassian and fleet tools…'
      : `Evaluating message across ${scoped.length} scoped repositories…`,
  })
  const firstRepo = scoped[0] ? parseRepo(scoped[0].repo) : undefined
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

  const [memories, allBoards] = await Promise.all([
    ops?.listMemories({ channelId: channel.channelId }).catch(() => []) ?? Promise.resolve([]),
    channel.boardIds?.length
      ? (deps.store.jiraQa?.listBoards().catch(() => []) ?? Promise.resolve([]))
      : Promise.resolve([]),
  ])
  const attachedBoards = (channel.boardIds ?? [])
    .map((id) => allBoards.find((b) => b.boardId === id))
    .filter((b): b is NonNullable<typeof b> => Boolean(b))

  const assistantTools = createAssistantTools({
    deps,
    channelId: channel.channelId,
    channelScope: channel.scope,
    ...(channel.boardIds?.length ? { channelBoardIds: channel.boardIds } : {}),
    actor,
    state,
    ...(slackPermalink ? { slackPermalink } : {}),
    dryRun,
    ...(onProgress ? { onProgress } : {}),
    onDraftCreated: (draft) => {
      createdJiraDraft = draft
    },
    onAction: (action) => {
      actions.push(action)
      if (action['kind'] === 'jira-created') {
        const draftId = action['draftId']
        confirmedJiraDraft = state.jiraDrafts.find((d) => d.id === draftId)
      }
    },
    onRepoTouched: (repo) => {
      touchedRepos.add(repo)
    },
  })

  const opsTools = [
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
        'Reads live commits, included Jira tasks, version tags with creation timestamps (currentVersionCreatedAt, recentVersions), currently deployed versions per environment (deployedEnvironments), and suggested major/minor/patch bump for a repository.',
      input: z.object({
        repo: z.string().min(1).describe('Repository key (forge:path) or path'),
        sourceBranch: z.string().optional(),
        targetBranch: z.string().optional(),
        bump: z.enum(['major', 'minor', 'patch']).optional(),
        tag: z.string().optional().describe('Existing tag to inspect release notes/tasks for'),
      }),
      run: async ({ repo, sourceBranch, targetBranch, bump, tag }) => {
        const match = scoped.find(
          (r) =>
            r.repo === repo || r.path === repo || r.shortName.toLowerCase() === repo.toLowerCase(),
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
          ...(tag ? { tag } : {}),
        })
        onProgress?.({ phase: 'thinking', label: 'Drafting Slack reply…' })
        return info ? JSON.stringify(info, null, 2) : `Could not inspect ${match.repo}.`
      },
    }),
    defineTool({
      name: 'inspect_pipeline_status',
      description:
        'Reads the latest (or specified) CI pipeline and its jobs for a repository, optionally including redacted failure log tails for failed jobs.',
      input: z.object({
        repo: z.string().min(1).describe('Repository key (forge:path) or path'),
        ref: z.string().optional().describe('Branch or tag name'),
        pipelineId: z.number().int().positive().optional(),
        includeLogTail: z.boolean().optional(),
      }),
      run: async ({ repo, ref, pipelineId, includeLogTail }) => {
        const match = scoped.find(
          (r) =>
            r.repo === repo || r.path === repo || r.shortName.toLowerCase() === repo.toLowerCase(),
        )
        if (!match) return `Repository "${repo}" is outside this channel's allowed scope.`
        touchedRepos.add(match.repo)
        onProgress?.({
          phase: 'tool',
          label: `Inspecting pipeline status for ${match.path}…`,
          repo: match.repo,
        })
        const repoRef = parseRepo(match.repo)!
        const forge = deps.config.forges[repoRef.forge]?.create()
        if (!forge) return `Forge "${repoRef.forge}" is not available.`
        const pipes = await forge.listPipelines(repoRef.path, ref ? { ref } : {}).catch(() => [])
        const pipe = (pipelineId ? pipes.find((p) => p.id === pipelineId) : undefined) ?? pipes[0]
        const targetPipelineId = pipe?.id ?? pipelineId
        if (!targetPipelineId) {
          return `No pipelines found for ${match.path}${ref ? ` on ${ref}` : ''}.`
        }
        const jobs = await forge.listJobs(repoRef.path, targetPipelineId).catch(() => [])
        const latestByName = new Map<string, (typeof jobs)[number]>()
        for (const job of jobs) {
          const prev = latestByName.get(job.name)
          if (!prev || job.id > prev.id) latestByName.set(job.name, job)
        }
        const latestJobs = [...latestByName.values()]
        const failedJobs = latestJobs.filter(
          (j) => j.status === 'failed' || j.status === 'canceled',
        )
        const logTails = new Map<number, string>()
        if (includeLogTail && forge.getJobLogTail) {
          for (const job of failedJobs.slice(0, 2)) {
            // oxlint-disable-next-line no-await-in-loop -- bounded to 2 failed jobs
            const raw = await forge.getJobLogTail(repoRef.path, job.id, 1200).catch(() => undefined)
            if (raw) logTails.set(job.id, redactText(raw))
          }
        }
        const counts: Record<string, number> = {}
        for (const job of latestJobs) counts[job.status] = (counts[job.status] ?? 0) + 1
        onProgress?.({ phase: 'thinking', label: 'Drafting Slack reply…' })
        return JSON.stringify(
          {
            repo: match.repo,
            pipeline: pipe
              ? {
                  id: pipe.id,
                  ref: pipe.ref,
                  sha: pipe.sha,
                  status: pipe.status,
                  webUrl: pipe.webUrl,
                }
              : { id: targetPipelineId, ...(ref ? { ref } : {}) },
            jobCounts: counts,
            jobs: latestJobs.map((j) => ({
              id: j.id,
              name: j.name,
              stage: j.stage,
              status: j.status,
              webUrl: j.webUrl,
              ...(logTails.has(j.id) ? { logTail: logTails.get(j.id) } : {}),
            })),
          },
          null,
          2,
        )
      },
    }),
    defineTool({
      name: 'propose_operation',
      description:
        'Creates a confirmation card in Slack before performing any mutating release action (create-release-mr, create-version-tag, trigger-deploy, or retry-pipeline). Never executes directly.',
      input: z.object({
        kind: z.enum([
          'create-release-mr',
          'create-version-tag',
          'trigger-deploy',
          'retry-pipeline',
        ]),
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
              pipelineId: z.number().int().positive().optional(),
              jobIds: z.array(z.number().int().positive()).optional(),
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
          if (kind === 'retry-pipeline') {
            resolvedItems.push({
              repo: match.repo,
              ...(item.targetBranch ? { targetBranch: item.targetBranch } : {}),
              ...(item.tag ? { tag: item.tag } : {}),
              ...(item.pipelineId ? { pipelineId: item.pipelineId } : {}),
              ...(item.jobName ? { jobName: item.jobName } : {}),
              ...(item.jobIds?.length ? { jobIds: item.jobIds } : {}),
              ...(item.summary ? { summary: item.summary } : {}),
              tasks: [],
            })
            continue
          }
          const ref = parseRepo(match.repo)!
          // oxlint-disable-next-line no-await-in-loop
          const candidate = await inspectReleaseCandidate(deps, ref, {
            ...(item.sourceBranch ? { sourceBranch: item.sourceBranch } : {}),
            ...(item.targetBranch ? { targetBranch: item.targetBranch } : {}),
            ...(item.bump ? { bump: item.bump } : {}),
            ...(kind === 'trigger-deploy' && item.tag ? { tag: item.tag } : {}),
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
            ...(candidate?.commitCount !== undefined ? { commitCount: candidate.commitCount } : {}),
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
        const clients = await slackClientsFor(deps)
        const outcome = await executeProposal(deps, {
          channel,
          threadTs,
          proposal: pending,
          actor,
          ...(clients ? { directory: clients.directory } : {}),
        })
        pending.status =
          outcome.errors.length === 0 || outcome.watchers.length > 0 ? 'executed' : 'pending'
        if (pending.status === 'executed') pending.confirmedByName = actor.name
        executed = true
        actions.push({
          kind: 'execute',
          proposalId: pending.id,
          watchers: outcome.watchers.map((w) => w.id),
          errors: outcome.errors,
        })
        return [...outcome.lines, ...outcome.errors.map((e) => `Error: ${e}`)].join('\n') || 'Done.'
      },
    }),
    defineTool({
      name: 'list_active_watchers',
      description: 'Lists active MR merge, pipeline rollout and deploy watchers for this channel.',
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
        'Saves a confirmed colloquial repository/package alias, pipeline convention, or team note. Set global=true (default for package/project aliases) so every Slack channel benefits.',
      input: z.object({
        kind: z.enum(['alias', 'convention', 'note']),
        key: z.string().min(1).max(120),
        value: z.string().min(1).max(500),
        repo: z.string().optional(),
        global: z.boolean().optional(),
      }),
      readOnly: false,
      run: async ({ kind, key, value, repo, global }) => {
        onProgress?.({ phase: 'tool', label: `Saving ${kind} memory "${key}"…` })
        if (dryRun || !ops) {
          actions.push({ kind: 'would-save-memory', memoryKind: kind, key, value })
          return `Dry run: would save ${kind} memory "${key}" -> "${value}".`
        }
        const isGlobal = global ?? (assistantOnly || kind === 'alias')
        await ops.putMemory({
          id: `mem-${crypto.randomUUID().slice(0, 10)}`,
          ...(!isGlobal ? { channelId: channel.channelId } : {}),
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
        actions.push({ kind: 'save-memory', memoryKind: kind, key, value, global: isGlobal })
        return `Saved ${isGlobal ? 'global' : 'channel'} ${kind} memory "${key}" -> "${value}".`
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
  ]

  const sharedToolNames = new Set(
    isDirectMessage ? ['save_memory'] : ['save_memory', 'ignore_message'],
  )
  const toolset = {
    name: 'slack-ops',
    tools: assistantOnly
      ? [...opsTools.filter((t) => sharedToolNames.has(t.name)), ...assistantTools]
      : [...opsTools, ...assistantTools],
  }

  const systemLines = [
    assistantOnly
      ? 'You are Holtkeeper, an engineering assistant inside Slack for Confluence/codebase knowledge search, fleet library/environment version questions, and Jira tasks.'
      : 'You are Holtkeeper, a cautious release & deployment assistant inside Slack with Confluence/codebase knowledge search, fleet version queries, and Jira tasks.',
    isDirectMessage
      ? `Current Slack conversation: Direct Message with ${actor.name} (${channel.channelId}). Every message here is addressed directly to you without needing an @mention.`
      : `Current Slack channel: #${channel.name} (${channel.channelId}).`,
    isDirectMessage
      ? 'In this Direct Message, earlier history may span multiple topics over time: use prior messages when the user asks a follow-up or refers to an earlier answer/draft, and switch cleanly when they ask about a new topic.'
      : '',
    'Always reply in the exact same human language in which the user asked their question or wrote their latest message (for example, reply in Russian when the user writes in Russian, and in English when the user writes in English), while keeping technical terms, code identifiers, state/event names, repository paths, branches, tags, environment names, CI job names, package names, and Jira keys in English.',
    channel.language
      ? `If the user message contains no natural-language prose (for example only a version tag or command), default to ${channel.language}.`
      : '',
    'Format every reply in native Slack mrkdwn, never GitHub/CommonMark Markdown: use single *bold* (never **bold**), _italic_, `code`, and <https://...|label> links. Never output Markdown pipe tables (| col | col |) or # headings; present multi-repository or multi-issue lists as compact bullet points (• `group/repo` — ...).',
    'When mentioning released versions or tags (or what is deployed on an environment), include when the version/deployment was created (human-readable date/time) whenever that timestamp is available in the tool output.',
    'Do NOT search Jira tasks (search_jira_knowledge / read_jira_issues) unless there is explicit context to search tasks — such as the user asking about Jira tasks, bugs, tickets, incidents, assignees, task/sprint status, whether an issue was already reported or fixed, or naming an issue key. For documentation, architecture, game logic, state machines, specifications, onboarding, or environment/URL questions, search Confluence (search_confluence_knowledge + read_confluence_pages) and packages/code — never pull in random Jira issues.',
    'Confluence pages (and Jira issues, when explicitly asked about tasks/bugs) are written in Russian or English, often mixed: always pass query variations in both Russian and English (translate key terms, add synonyms, product names and the English technical terms people actually use).',
    'CRITICAL — Exact product vs sibling variants: Many products have separate variants or sibling games with qualifiers in their title or Confluence parent folder (for example base `Baccarat` under `Live games › Baccarat` vs `Speed Baccarat`, `RNG Baccarat` / `Baccarat INSTANT`, `Private Baccarat`, `Dragon Baccarat`, `Multi Table Baccarat`; or `Blackjack` vs `Speed Blackjack` / `RNG Blackjack`). Always inspect the `breadcrumb` (`ancestors` folder path) of every Confluence hit and match the product against repository paths via resolve_fleet_entities (for example `wnf3/baccarat/*`). When the user asks about a base product WITHOUT variant qualifiers (`Speed`, `RNG`, `Instant`, `Private`, `Dragon`, etc.), NEVER silently substitute a variant’s documentation (such as `States - Speed Baccarat` or `RNG Baccarat`) as if it were the base product!',
    'When searching architecture, state machines, flows, or specs for a product: use `browse_confluence_tree` (by `titleQuery` to find the base product’s root folder, then by `ancestorId` to list its development/architecture child pages — diagrams and state machines often live inside pages titled `Common architecture`, `Dealer module backend`, or `Bet Service` rather than `States`, and `read_confluence_pages` transcribes their diagram images on demand) AND verify implementation truth directly in the product’s Git repositories using `search_repository_code` (to quickly locate symbols, states, error codes, endpoints, or configs across repos/branches/environments), `list_repository_files`, and `read_repository_files`. If documentation only exists for a variant and not the base product, say so explicitly or ask to clarify — never pass off a variant as the base product.',
    'When explicitly asked about Jira bugs or tasks, use search_jira_knowledge with both English and requester-language query variations; when asked if a bug already exists or was solved elsewhere, check both the current project and other projects with statusCategories=["done"].',
    'For requests that collect, list or compare information across many games, projects, services or environments, do not stop after one or two documents: search per product or space with several synonyms, read every relevant page (in batches of up to 15), then compile one complete answer and name any product where nothing was found.',
    'When asked to create a Jira task from a message or thread, call inspect_jira_create_context first to rank the requester boards/projects and inspect createmeta required fields and recent examples, then call propose_jira_issue so the user sees an editable Draft Jira Issue card. Never call confirm_jira_issue_draft unless the user explicitly confirms creation in text. When updating a pending draft after user edits in thread text, pass its draftId to propose_jira_issue.',
    'For questions about package versions (direct or transitive, including `via` dependency chains) or deployed environment versions (including colloquial names), call resolve_fleet_entities, query_library_versions (passing `environment` like `prod`/`preprod` or `branch` like `dev`/`main` when asked about a specific environment or branch), or query_deployed_versions. For read-only questions matching multiple services in one product group, answer concisely for all matching services directly instead of forcing extra clarification; clarify only when colloquial terms are truly ambiguous.',
    assistantOnly
      ? isDirectMessage
        ? 'Release/deploy mutations (creating MRs, cutting tags, triggering deploys) are disabled in Direct Messages; perform those in configured release channels.'
        : 'Release/deploy mutations (creating MRs, cutting tags, triggering deploys) are disabled in this channel because it is not configured for Slack Ops.'
      : 'When all scoped repositories belong to the same forge, omit the internal `forge:` prefix in user-facing text (write `wnf3/app`, not `winfinity:wnf3/app`). Never perform mutating release actions without first calling propose_operation so the user sees a confirmation card. When asked to check or retry a failed pipeline or job, call inspect_pipeline_status first and then propose_operation with kind="retry-pipeline". Only call confirm_pending_proposal when the user explicitly confirms in the thread.',
    isDirectMessage
      ? ''
      : 'In smart mode, if a top-level message is casual chat unrelated to the channel playbook or scoped repositories, call ignore_message and stay silent.',
    isDirectMessage
      ? ''
      : 'Inside a thread, if the latest messages are colleagues talking to each other (for example addressed to another person with <@...>) and ask nothing of you, call ignore_message with a one-sentence reason in the conversation language instead of replying.',
    'When a user resolves an ambiguous colloquial project or package alias, save it with save_memory (kind="alias", global=true).',
    !assistantOnly && channel.playbook ? `\nChannel Playbook:\n${channel.playbook}` : '',
    channel.scope.repos?.length || attachedBoards.length
      ? [
          '\nChannel Pinned Priority Context (search and default to these first unless the user explicitly names another product/project; other repositories and boards remain searchable with lower priority):',
          ...(channel.scope.repos?.length
            ? [`- Attached repositories / groups: ${channel.scope.repos.join(', ')}`]
            : []),
          ...(attachedBoards.length
            ? [
                `- Attached Jira boards: ${attachedBoards
                  .map((b) => (b.projectKey ? `${b.projectKey} (${b.name})` : b.name))
                  .join(', ')}`,
              ]
            : []),
        ].join('\n')
      : '',
    memories.length
      ? `\nMemory & Aliases:\n${memories.map((m) => `- [${m.kind}] ${m.key}: ${m.value}`).join('\n')}`
      : '',
    !assistantOnly && scoped.length
      ? `\nAllowed Repositories (${scoped.length}):\n${scoped.map((r) => `- ${r.repo} (aliases: ${r.aliases.join(', ') || 'none'}; packages: ${r.packages.join(', ') || 'none'})`).join('\n')}`
      : '',
  ].filter(Boolean)

  const history = state.messages
    .slice(-20)
    .map((m) => `${m.role === 'user' ? (m.author ?? 'User') : 'Holtkeeper'}: ${m.text}`)
    .join('\n')

  const pendingSummary = state.proposals
    .filter((p) => p.status === 'pending')
    .map((p) => `${p.id} (${p.kind}): ${p.items.map((i) => `${i.repo} ${i.tag ?? ''}`).join(', ')}`)
    .join('\n')

  const pendingJiraDrafts = state.jiraDrafts
    .filter((d) => d.status === 'pending')
    .map(
      (d) =>
        `${d.id}: [${d.projectKey}] ${d.issueType} (${d.priority ?? 'default'}) "${d.summary}"${d.missingRequiredFields.length ? ` missing=[${d.missingRequiredFields.join(', ')}]` : ''}`,
    )
    .join('\n')

  const resolvedSummary = state.proposals
    .filter((p) => p.status !== 'pending')
    .slice(-6)
    .map(
      (p) =>
        `${p.id} (${p.kind}) [${p.status}${p.confirmedByName ? ` by ${p.confirmedByName}` : ''}]: ${p.items.map((i) => `${i.repo} ${i.tag ?? ''}`).join(', ')}`,
    )
    .join('\n')

  const prompt = [
    history ? `Thread history:\n${history}` : '',
    pendingSummary ? `Pending confirmation proposals:\n${pendingSummary}` : '',
    pendingJiraDrafts ? `Pending Jira issue drafts:\n${pendingJiraDrafts}` : '',
    resolvedSummary
      ? `Already handled proposals in this thread (do NOT ask to confirm these again):\n${resolvedSummary}`
      : '',
    `Latest message from ${actor.name}${actor.email ? ` (${actor.email})` : ''}:\n${text}`,
  ]
    .filter(Boolean)
    .join('\n\n')

  const result = await agent.run({
    dir: process.cwd(),
    taskKind: 'slack-ops',
    tier: 'main',
    maxTurns: 24,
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
    ...(createdJiraDraft ? { jiraDraft: createdJiraDraft } : {}),
    ...(confirmedJiraDraft ? { jiraDraftConfirmed: confirmedJiraDraft } : {}),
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
