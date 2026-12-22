import type { Agent } from '@holtkeeper/agent'
import type {
  SlackOpsChannelView,
  SlackOpsMemoryInput,
  SlackOpsOverview,
  SlackOpsProgressEvent,
  SlackOpsSimulateResult,
  UpdateSlackOpsChannelInput,
} from '@holtkeeper/api'
import type {
  SlackOpsChannelRecord,
  SlackOpsMemoryRecord,
  SlackOpsThreadRecord,
} from '@holtkeeper/store'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import { storedSlackConnection } from '../slack/connection.ts'
import { isTrivialSlackNoise, runSlackOpsAgent } from './agent.ts'
import { executeProposal, resolveSlackActor, slackClientsFor } from './executor.ts'
import { DEFAULT_NOTABLE_PATTERNS, inspectScopedRepos } from './inspector.ts'
import {
  type SlackThreadState,
  bumpVersionBy,
  renderProposalMessage,
  threadStateSchema,
} from './proposals.ts'

export const DEFAULT_PLAYBOOK_TEMPLATE = `React to messages in this channel when someone asks to release, merge to release, cut a version tag, promote or deploy one or more projects across environments (such as release, preprod, or prod), or checks release and pipeline status. Stay silent on unrelated channel chatter by calling ignore_message. Always continue active release threads on replies.

1. Project resolution & confirmation (single or multiple repositories)
- Users often write project names informally, in shorthand, or transliterated in chat.
- Call list_channel_projects and match requested names against scoped repository paths, package names, and saved channel aliases.
- Support releasing or deploying both a single project and multiple projects in one request.
- If any project name is ambiguous or matches multiple candidates, list the candidate repositories and ask the user to choose or confirm before preparing any operation. Once confirmed, save the colloquial mapping with save_memory (kind="alias") for future requests.

2. Merging dev -> release (release preparation)
- When asked to push/merge projects to release (dev -> release), call inspect_release_state for each repository to collect commits ahead, included Jira tasks, current latest version, and suggested version bump (major / minor / patch) with the resulting tag.
- Call propose_operation with kind="create-release-mr", squash=false, and autoMerge=true so the confirmation card shows:
  - target repositories and branches (dev -> release, auto-merge on, squash off),
  - included Jira tasks entering this release,
  - suggested version bump (patch / minor / major) and what the next version tag will become.
- Never create Merge Requests before explicit confirmation.
- Once confirmed, post the MR link(s), included tasks, and proposed version, announce when each MR is merged, and wait until the release branch rollout pipeline finishes.

3. Cutting a version & promoting to preprod / prod / other environments
- When asked to promote one or more projects further (for example to preprod, prod, or stage):
  - If a new version tag is needed, call propose_operation with kind="create-version-tag" (including targetEnvironment when a deploy target was named) and confirm the exact repositories, bump type (patch / minor / major), resulting version tag, and target environment first.
  - If an existing tag is being promoted to another environment (such as preprod -> prod), call propose_operation with kind="trigger-deploy" for that tag and environment and wait for confirmation.
- After confirmation, report what was created, share links to both the tag and the pipeline, watch the pipeline until build stages succeed, automatically trigger the manual deploy job for the target environment, and report when the deploy pipeline finishes.

4. Notable pipeline steps (Cloudflare cache purge, migrations, etc.)
- Whenever a watched branch, tag, or deploy pipeline runs notable jobs (such as Cloudflare cache purge/invalidation or database migrations), explicitly report whether those steps passed or failed (including failure details when a job fails).`

const slackManifestYaml = (publicUrl: string | undefined): string => {
  const base = publicUrl?.replace(/\/+$/u, '') || 'https://<your-holtkeeper-host>'
  return `display_information:
  name: Holtkeeper
  description: Review status, release announcements and interactive release bot
features:
  bot_user:
    display_name: Holtkeeper
    always_online: false
oauth_config:
  scopes:
    bot:
      - channels:history
      - groups:history
      - channels:read
      - groups:read
      - app_mentions:read
      - users:read
      - users:read.email
      - reactions:write
      - chat:write
settings:
  event_subscriptions:
    request_url: ${base}/api/slack/events
    bot_events:
      - message.channels
      - message.groups
      - app_mention
  interactivity:
    is_enabled: true
    request_url: ${base}/api/slack/interactions
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false`
}

export interface IncomingSlackOpsMessage {
  channel: string
  ts: string
  threadTs?: string
  user?: string
  text: string
  isMention?: boolean
}

const interactionPayloadSchema = z.object({
  type: z.string(),
  user: z.object({ id: z.string(), name: z.string().optional(), username: z.string().optional() }),
  channel: z.object({ id: z.string() }),
  message: z
    .object({
      ts: z.string().optional(),
      thread_ts: z.string().optional(),
    })
    .optional(),
  actions: z
    .array(
      z.object({
        action_id: z.string(),
        value: z.string().optional(),
      }),
    )
    .default([]),
})

export class SlackOpsNotFoundError extends Error {}

const services = new WeakMap<ServerDeps, ReturnType<typeof createSlackOpsService>>()

export function slackOpsServiceFor(deps: ServerDeps, overrides?: { agent?: Agent }) {
  if (overrides?.agent) return createSlackOpsService(deps, overrides.agent)
  const existing = services.get(deps)
  if (existing) return existing
  const created = createSlackOpsService(deps)
  services.set(deps, created)
  return created
}

const toChannelView = (
  record: SlackOpsChannelRecord,
  activeWatchers: number,
): SlackOpsChannelView => ({
  channelId: record.channelId,
  name: record.name,
  isPrivate: record.isPrivate,
  isMember: record.isMember,
  enabled: record.enabled,
  scope: record.scope,
  triggerMode: record.triggerMode,
  allowChannelMembers: record.allowChannelMembers,
  playbook: record.playbook,
  notableJobPatterns: record.notableJobPatterns,
  ...(record.language ? { language: record.language } : {}),
  updatedAt: record.updatedAt,
  ...(record.updatedBy ? { updatedBy: record.updatedBy } : {}),
  activeWatchers,
})

const PROCESSING_EMOJI = 'hourglass_flowing_sand'
const DONE_EMOJI = 'white_check_mark'
const ERROR_EMOJI = 'warning'
const MAX_SEEN_MESSAGES = 2000
const MAX_CHANNEL_CONCURRENCY = 3

interface QueuedMessage {
  message: IncomingSlackOpsMessage
  reacted: boolean
  done: Promise<void>
  resolve: () => void
}

interface ThreadMailbox {
  pending: QueuedMessage[]
  running: boolean
  tail: Promise<void>
}

const runAfter = async (prev: Promise<void>, fn: () => Promise<void>): Promise<void> => {
  await prev
  await fn()
}

function createSlackOpsService(deps: ServerDeps, testAgent?: Agent) {
  const seenMessages = new Map<string, QueuedMessage | 'done'>()
  const mailboxes = new Map<string, ThreadMailbox>()
  const channelActive = new Map<string, { count: number; waiters: (() => void)[] }>()

  const rememberMessage = (key: string, value: QueuedMessage | 'done') => {
    seenMessages.set(key, value)
    if (seenMessages.size > MAX_SEEN_MESSAGES) {
      const oldest = seenMessages.keys().next().value
      if (oldest !== undefined) seenMessages.delete(oldest)
    }
  }

  const mailboxFor = (key: string): ThreadMailbox => {
    let box = mailboxes.get(key)
    if (!box) {
      box = { pending: [], running: false, tail: Promise.resolve() }
      mailboxes.set(key, box)
    }
    return box
  }

  const withChannelSlot = async <T>(channelId: string, fn: () => Promise<T>): Promise<T> => {
    let state = channelActive.get(channelId)
    if (!state) {
      state = { count: 0, waiters: [] }
      channelActive.set(channelId, state)
    }
    if (state.count >= MAX_CHANNEL_CONCURRENCY) {
      await new Promise<void>((resolve) => {
        state.waiters.push(resolve)
      })
    }
    state.count += 1
    try {
      return await fn()
    } finally {
      state.count -= 1
      const next = state.waiters.shift()
      if (next) {
        next()
      } else if (state.count === 0) {
        channelActive.delete(channelId)
      }
    }
  }

  const opsOf = () => {
    if (!deps.store.slackOps) throw new Error('Slack Ops store is not available')
    return deps.store.slackOps
  }

  const cleanupMailboxIfIdle = (key: string, box: ThreadMailbox) => {
    if (!box.running && box.pending.length === 0 && mailboxes.get(key) === box) {
      mailboxes.delete(key)
    }
  }

  const drainMailbox = (channelId: string, threadTs: string, box: ThreadMailbox) => {
    if (box.running) return
    const key = `${channelId}:${threadTs}`
    box.running = true
    const run = runAfter(box.tail, async () => {
      const ops = deps.store.slackOps
      let carried: QueuedMessage[] = []
      try {
        while (box.pending.length > 0) {
          const batch = box.pending.splice(0)
          for (const item of batch) {
            rememberMessage(`${item.message.channel}:${item.message.ts}`, 'done')
          }
          if (!ops) {
            for (const item of [...carried, ...batch]) item.resolve()
            carried = []
            continue
          }
          // oxlint-disable-next-line no-await-in-loop -- sequential per-thread coalesced turn processing
          const keepCarrying = await withChannelSlot(channelId, async () => {
            const group = [...carried, ...batch]
            const channel = await ops.getChannel(channelId)
            if (!channel?.enabled) {
              const clients = await slackClientsFor(deps)
              if (clients) {
                await Promise.all(
                  group
                    .filter((item) => item.reacted)
                    .map((item) =>
                      clients.reactions.removeReaction({
                        channel: channelId,
                        ts: item.message.ts,
                        name: PROCESSING_EMOJI,
                      }),
                    ),
                )
              }
              for (const item of group) item.resolve()
              return false
            }

            const clients = await slackClientsFor(deps)
            if (!clients) {
              for (const item of group) item.resolve()
              return false
            }

            const existingThread = await ops.getThread(channelId, threadTs)
            const isExistingThread = existingThread !== undefined
            const hasMention = batch.some((item) => item.message.isMention)
            if (!isExistingThread && !hasMention && carried.length === 0) {
              if (
                channel.triggerMode === 'mention' ||
                batch.every((item) => isTrivialSlackNoise(item.message.text))
              ) {
                await Promise.all(
                  group
                    .filter((item) => item.reacted)
                    .map((item) =>
                      clients.reactions.removeReaction({
                        channel: channelId,
                        ts: item.message.ts,
                        name: PROCESSING_EMOJI,
                      }),
                    ),
                )
                for (const item of group) item.resolve()
                return false
              }
            }

            const uniqueUsers = [
              ...new Set(batch.map((item) => item.message.user).filter((u): u is string => !!u)),
            ]
            const resolvedUsers = await Promise.all(
              uniqueUsers.map(
                async (uid) =>
                  [uid, await resolveSlackActor(deps, clients.directory, uid)] as const,
              ),
            )
            const userMap = new Map(resolvedUsers)
            const actorOf = async (userId: string | undefined) =>
              (userId ? userMap.get(userId) : undefined) ??
              resolveSlackActor(deps, clients.directory, userId)

            const entries = await Promise.all(
              batch.map(async (item) => ({
                item,
                actor: await actorOf(item.message.user),
              })),
            )
            const primaryActor = entries.at(-1)!.actor
            const { record, state } = await loadThread(channelId, threadTs)
            const now = deps.now().toISOString()

            for (const entry of entries) {
              state.messages.push({
                role: 'user',
                author: entry.actor.name,
                text: entry.item.message.text,
                at: now,
              })
            }

            const combinedText =
              entries.length === 1
                ? entries[0]!.item.message.text
                : entries
                    .map((entry) => `${entry.actor.name}: ${entry.item.message.text}`)
                    .join('\n')

            const ensureWorkingReaction = () => {
              for (const item of group) {
                if (!item.reacted) {
                  item.reacted = true
                  void clients.reactions.addReaction({
                    channel: channel.channelId,
                    ts: item.message.ts,
                    name: PROCESSING_EMOJI,
                  })
                }
              }
            }

            try {
              const turn = await runSlackOpsAgent(deps, {
                channel,
                threadTs,
                actor: primaryActor,
                text: combinedText,
                state,
                dryRun: false,
                onProgress: (ev) => {
                  if (ev.phase === 'tool') ensureWorkingReaction()
                },
                ...(testAgent ? { agent: testAgent } : {}),
              })

              if (box.pending.length > 0 && !turn.executed) {
                await ops.putThread({
                  ...record,
                  startedBySlackId: record.startedBySlackId ?? primaryActor.slackUserId,
                  startedByName: record.startedByName ?? primaryActor.name,
                  state,
                  lastMessageAt: deps.now().toISOString(),
                })
                return true
              }

              if (
                turn.ignored &&
                !turn.proposal &&
                !isExistingThread &&
                !hasMention &&
                carried.length === 0
              ) {
                await ops.addRun({
                  id: `sr-${crypto.randomUUID().slice(0, 12)}`,
                  channelId: channel.channelId,
                  threadTs,
                  actorName: primaryActor.name,
                  triggerText: combinedText,
                  outcome: 'ignored',
                  actions: turn.actions,
                  transcript: turn.transcript,
                  ...(turn.model ? { model: turn.model } : {}),
                  ...(turn.costUsd !== undefined ? { costUsd: turn.costUsd } : {}),
                  createdAt: deps.now().toISOString(),
                })
                await Promise.all(
                  group
                    .filter((item) => item.reacted)
                    .map((item) =>
                      clients.reactions.removeReaction({
                        channel: channel.channelId,
                        ts: item.message.ts,
                        name: PROCESSING_EMOJI,
                      }),
                    ),
                )
                for (const item of group) item.resolve()
                return false
              }

              if (turn.proposal) {
                const card = renderProposalMessage(turn.proposal)
                const posted = await clients.poster.post({
                  channel: channel.channelId,
                  threadTs,
                  ...card,
                })
                if (posted.ts) turn.proposal.messageTs = posted.ts
                state.proposals.push(turn.proposal)
              } else if (turn.replyText) {
                await clients.poster.post({
                  channel: channel.channelId,
                  threadTs,
                  text: turn.replyText,
                })
              }

              if (turn.replyText) {
                state.messages.push({
                  role: 'assistant',
                  text: turn.replyText,
                  at: deps.now().toISOString(),
                })
              }

              const mergedRepos = [...new Set([...record.repos, ...turn.repos])]
              await ops.putThread({
                ...record,
                startedBySlackId: record.startedBySlackId ?? primaryActor.slackUserId,
                startedByName: record.startedByName ?? primaryActor.name,
                repos: mergedRepos,
                state,
                lastMessageAt: deps.now().toISOString(),
              })
              await ops.addRun({
                id: `sr-${crypto.randomUUID().slice(0, 12)}`,
                channelId: channel.channelId,
                threadTs,
                actorName: primaryActor.name,
                triggerText: combinedText,
                outcome: turn.executed ? 'executed' : turn.proposal ? 'proposed' : 'replied',
                actions: turn.actions,
                transcript: turn.transcript,
                ...(turn.model ? { model: turn.model } : {}),
                ...(turn.costUsd !== undefined ? { costUsd: turn.costUsd } : {}),
                createdAt: deps.now().toISOString(),
              })
              await Promise.all(
                group.map(async (item) => {
                  if (item.reacted) {
                    await clients.reactions.removeReaction({
                      channel: channel.channelId,
                      ts: item.message.ts,
                      name: PROCESSING_EMOJI,
                    })
                  }
                  await clients.reactions.addReaction({
                    channel: channel.channelId,
                    ts: item.message.ts,
                    name: DONE_EMOJI,
                  })
                }),
              )
            } catch (error) {
              await ops.addRun({
                id: `sr-${crypto.randomUUID().slice(0, 12)}`,
                channelId: channel.channelId,
                threadTs,
                actorName: primaryActor.name,
                triggerText: combinedText,
                outcome: 'failed',
                actions: [{ error: error instanceof Error ? error.message : String(error) }],
                transcript: [],
                createdAt: deps.now().toISOString(),
              })
              await Promise.all(
                group.map(async (item) => {
                  if (item.reacted) {
                    await clients.reactions.removeReaction({
                      channel: channel.channelId,
                      ts: item.message.ts,
                      name: PROCESSING_EMOJI,
                    })
                  }
                  await clients.reactions.addReaction({
                    channel: channel.channelId,
                    ts: item.message.ts,
                    name: ERROR_EMOJI,
                  })
                }),
              )
            }
            for (const item of group) item.resolve()
            return false
          })

          if (keepCarrying) {
            carried = [...carried, ...batch]
          } else {
            carried = []
          }
        }
      } finally {
        for (const item of carried) item.resolve()
        box.running = false
        cleanupMailboxIfIdle(key, box)
      }
    })
    box.tail = run.catch(() => undefined)
  }

  const loadThread = async (
    channelId: string,
    threadTs: string,
  ): Promise<{ record: SlackOpsThreadRecord; state: SlackThreadState }> => {
    const ops = opsOf()
    const existing = await ops.getThread(channelId, threadTs)
    if (existing) {
      const parsed = threadStateSchema.safeParse(existing.state)
      return {
        record: existing,
        state: parsed.success ? parsed.data : { messages: [], proposals: [] },
      }
    }
    const now = deps.now().toISOString()
    return {
      record: {
        id: `st-${crypto.randomUUID().slice(0, 12)}`,
        channelId,
        threadTs,
        repos: [],
        state: { messages: [], proposals: [] },
        lastMessageAt: now,
        createdAt: now,
      },
      state: { messages: [], proposals: [] },
    }
  }

  return {
    async overview(publicUrl?: string): Promise<SlackOpsOverview> {
      const stored = await storedSlackConnection(deps.store)
      const clients = stored ? await slackClientsFor(deps) : undefined
      const bot = clients ? await clients.directory.authTest().catch(() => undefined) : undefined
      const ops = deps.store.slackOps
      const [channels, activeWatchers, memories] = ops
        ? await Promise.all([
            ops.listChannels(),
            ops.listWatchers({ status: 'active', limit: 200 }),
            ops.listMemories(),
          ])
        : [[], [], []]
      const base = publicUrl?.replace(/\/+$/u, '')
      return {
        configured: Boolean(stored),
        ...(bot ? { bot } : {}),
        eventsUrl: base ? `${base}/api/slack/events` : '/api/slack/events',
        interactionsUrl: base ? `${base}/api/slack/interactions` : '/api/slack/interactions',
        manifestYaml: slackManifestYaml(base),
        totals: {
          channels: channels.length,
          activeChannels: channels.filter((c) => c.enabled).length,
          activeWatchers: activeWatchers.length,
          memories: memories.length,
        },
      }
    },

    async listChannels(): Promise<SlackOpsChannelView[]> {
      const ops = opsOf()
      const [channels, watchers] = await Promise.all([
        ops.listChannels(),
        ops.listWatchers({ status: 'active', limit: 200 }),
      ])
      const counts = new Map<string, number>()
      for (const w of watchers) counts.set(w.channelId, (counts.get(w.channelId) ?? 0) + 1)
      return channels.map((c) => toChannelView(c, counts.get(c.channelId) ?? 0))
    },

    async refreshChannels(actorId?: string): Promise<SlackOpsChannelView[]> {
      const ops = opsOf()
      const clients = await slackClientsFor(deps)
      if (!clients) return this.listChannels()
      const remote = await clients.directory.listChannels()
      const existing = new Map((await ops.listChannels()).map((c) => [c.channelId, c]))
      const now = deps.now().toISOString()
      for (const ch of remote) {
        const prev = existing.get(ch.id)
        // oxlint-disable-next-line no-await-in-loop
        await ops.putChannel({
          channelId: ch.id,
          name: ch.name,
          isPrivate: ch.isPrivate,
          isMember: ch.isMember,
          enabled: prev?.enabled ?? false,
          scope: prev?.scope ?? { repos: [] },
          triggerMode: prev?.triggerMode ?? 'smart',
          allowChannelMembers: prev?.allowChannelMembers ?? false,
          playbook: prev?.playbook ?? '',
          notableJobPatterns: prev?.notableJobPatterns ?? DEFAULT_NOTABLE_PATTERNS,
          ...(prev?.language ? { language: prev.language } : {}),
          updatedAt: now,
          ...(actorId
            ? { updatedBy: actorId }
            : prev?.updatedBy
              ? { updatedBy: prev.updatedBy }
              : {}),
        })
      }
      return this.listChannels()
    },

    async getChannel(channelId: string): Promise<SlackOpsChannelView> {
      const ops = opsOf()
      const record = await ops.getChannel(channelId)
      if (!record) throw new SlackOpsNotFoundError(`Unknown Slack channel ${channelId}`)
      const watchers = await ops.listWatchers({ channelId, status: 'active', limit: 100 })
      return toChannelView(record, watchers.length)
    },

    async updateChannel(
      channelId: string,
      input: UpdateSlackOpsChannelInput,
      actorId?: string,
    ): Promise<SlackOpsChannelView> {
      const ops = opsOf()
      const existing = await ops.getChannel(channelId)
      if (!existing) throw new SlackOpsNotFoundError(`Unknown Slack channel ${channelId}`)
      const next: SlackOpsChannelRecord = {
        ...existing,
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.triggerMode !== undefined ? { triggerMode: input.triggerMode } : {}),
        ...(input.allowChannelMembers !== undefined
          ? { allowChannelMembers: input.allowChannelMembers }
          : {}),
        ...(input.playbook !== undefined ? { playbook: input.playbook } : {}),
        ...(input.notableJobPatterns !== undefined
          ? { notableJobPatterns: input.notableJobPatterns }
          : {}),
        ...(input.language === null
          ? { language: undefined }
          : input.language !== undefined
            ? { language: input.language }
            : {}),
        updatedAt: deps.now().toISOString(),
        ...(actorId ? { updatedBy: actorId } : {}),
      }
      if (input.language === null) delete next.language
      await ops.putChannel(next)
      const watchers = await ops.listWatchers({ channelId, status: 'active', limit: 100 })
      return toChannelView(next, watchers.length)
    },

    async inspectChannel(channelId: string) {
      const record = await opsOf().getChannel(channelId)
      if (!record) throw new SlackOpsNotFoundError(`Unknown Slack channel ${channelId}`)
      return inspectScopedRepos(deps, {
        scope: record.scope,
        channelId: record.channelId,
        notablePatterns: record.notableJobPatterns,
        includeLiveForge: true,
        limit: 40,
      })
    },

    async simulate(
      channelId: string,
      text: string,
      onProgress?: (event: SlackOpsProgressEvent) => void,
    ): Promise<SlackOpsSimulateResult> {
      const record = await opsOf().getChannel(channelId)
      if (!record) throw new SlackOpsNotFoundError(`Unknown Slack channel ${channelId}`)
      const result = await runSlackOpsAgent(deps, {
        channel: record,
        threadTs: `sim-${Date.now()}`,
        actor: { slackUserId: 'sim', name: 'Simulator' },
        text,
        state: { messages: [], proposals: [] },
        dryRun: true,
        ...(onProgress ? { onProgress } : {}),
        ...(testAgent ? { agent: testAgent } : {}),
      })
      return {
        replyText: result.replyText,
        repos: result.repos,
        ...(result.proposal ? { proposal: result.proposal } : {}),
        actions: result.actions,
        transcript: result.transcript,
      }
    },

    async handleSlackMessage(message: IncomingSlackOpsMessage): Promise<void> {
      const ops = deps.store.slackOps
      if (!ops) return
      const channel = await ops.getChannel(message.channel)
      if (!channel || !channel.enabled) return
      const msgKey = `${message.channel}:${message.ts}`
      const seen = seenMessages.get(msgKey)
      if (seen) {
        if (seen !== 'done') {
          if (message.isMention) seen.message.isMention = true
          return seen.done
        }
        return
      }
      const threadTs = message.threadTs ?? message.ts
      const boxKey = `${message.channel}:${threadTs}`
      const existingThread = await ops.getThread(message.channel, threadTs)
      const isExistingThread = existingThread !== undefined
      const box = mailboxFor(boxKey)

      if (!isExistingThread && !message.isMention && box.pending.length === 0 && !box.running) {
        if (channel.triggerMode === 'mention' || isTrivialSlackNoise(message.text)) {
          rememberMessage(msgKey, 'done')
          return
        }
      }

      let resolveDone: (() => void) | undefined
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve
      })
      const queued: QueuedMessage = {
        message: { ...message },
        reacted: false,
        done,
        resolve: () => resolveDone?.(),
      }
      rememberMessage(msgKey, queued)
      box.pending.push(queued)

      if (isExistingThread || message.isMention || box.running) {
        const clients = await slackClientsFor(deps)
        if (clients) {
          queued.reacted = true
          await clients.reactions.addReaction({
            channel: message.channel,
            ts: message.ts,
            name: PROCESSING_EMOJI,
          })
        }
      }

      drainMailbox(message.channel, threadTs, box)
      return done
    },

    async handleInteraction(rawPayload: unknown): Promise<void> {
      const ops = deps.store.slackOps
      if (!ops) return
      const parsed = interactionPayloadSchema.safeParse(rawPayload)
      if (!parsed.success || parsed.data.type !== 'block_actions') return
      const payload = parsed.data
      const action = payload.actions[0]
      if (!action?.action_id.startsWith('slack_ops:')) return
      const channel = await ops.getChannel(payload.channel.id)
      if (!channel) return
      const threadTs = payload.message?.thread_ts ?? payload.message?.ts
      if (!threadTs) return

      const boxKey = `${channel.channelId}:${threadTs}`
      const box = mailboxFor(boxKey)
      const task = runAfter(box.tail, async () => {
        const clients = await slackClientsFor(deps)
        if (!clients) return
        const { record, state } = await loadThread(channel.channelId, threadTs)
        const parts = action.action_id.split(':')
        const verb = parts[1]
        const proposalId = parts[2]
        const proposal = state.proposals.find((p) => p.id === proposalId)
        if (!proposal || proposal.status !== 'pending') return

        if (verb === 'bump') {
          const bump = parts[3] === 'major' ? 'major' : parts[3] === 'minor' ? 'minor' : 'patch'
          proposal.items = proposal.items.map((item) => {
            const nextVer = bumpVersionBy(item.currentVersion, bump)
            const tag = (item.tagFormat ?? 'v{version}').replace('{version}', nextVer)
            return { ...item, bump, nextVersion: nextVer, tag }
          })
          if (proposal.messageTs) {
            await clients.poster.update({
              channel: channel.channelId,
              ts: proposal.messageTs,
              ...renderProposalMessage(proposal),
            })
          }
          await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
          return
        }

        if (verb === 'cancel') {
          proposal.status = 'canceled'
          if (proposal.messageTs) {
            await clients.poster.update({
              channel: channel.channelId,
              ts: proposal.messageTs,
              ...renderProposalMessage(proposal),
            })
          }
          await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
          return
        }

        if (verb === 'approve') {
          const cardTs = payload.message?.ts
          if (cardTs) {
            await clients.reactions.addReaction({
              channel: channel.channelId,
              ts: cardTs,
              name: PROCESSING_EMOJI,
            })
          }
          try {
            const actor = await resolveSlackActor(
              deps,
              clients.directory,
              payload.user.id,
              payload.user.name ?? payload.user.username,
            )
            const outcome = await executeProposal(deps, {
              channel,
              threadTs,
              proposal,
              actor,
              poster: clients.poster,
            })
            if (outcome.watchers.length > 0 || outcome.errors.length === 0) {
              proposal.status = 'executed'
              if (proposal.messageTs) {
                await clients.poster.update({
                  channel: channel.channelId,
                  ts: proposal.messageTs,
                  ...renderProposalMessage(proposal),
                })
              }
              await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
            }
            await ops.addRun({
              id: `sr-${crypto.randomUUID().slice(0, 12)}`,
              channelId: channel.channelId,
              threadTs,
              actorName: actor.name,
              triggerText: `[confirm ${proposal.id}]`,
              outcome:
                outcome.errors.length > 0 && outcome.watchers.length === 0 ? 'failed' : 'executed',
              actions: [
                { kind: 'button-approve', proposalId: proposal.id },
                ...outcome.watchers.map((w) => ({ watcherId: w.id, repo: w.repo, kind: w.kind })),
              ],
              transcript: [],
              createdAt: deps.now().toISOString(),
            })
          } finally {
            if (cardTs) {
              await clients.reactions.removeReaction({
                channel: channel.channelId,
                ts: cardTs,
                name: PROCESSING_EMOJI,
              })
            }
          }
        }
      })
      box.tail = task.catch(() => undefined).finally(() => cleanupMailboxIfIdle(boxKey, box))
      return task
    },

    async listMemories(filter: { channelId?: string; repo?: string } = {}) {
      return opsOf().listMemories(filter)
    },

    async addMemory(input: SlackOpsMemoryInput, actorName?: string): Promise<SlackOpsMemoryRecord> {
      const record: SlackOpsMemoryRecord = {
        id: `mem-${crypto.randomUUID().slice(0, 10)}`,
        ...(input.channelId ? { channelId: input.channelId } : {}),
        ...(input.repo ? { repo: input.repo } : {}),
        kind: input.kind,
        key: input.key.trim(),
        value: input.value.trim(),
        source: 'manual',
        ...(actorName ? { createdBy: actorName } : {}),
        updatedAt: deps.now().toISOString(),
      }
      await opsOf().putMemory(record)
      return record
    },

    async deleteMemory(id: string): Promise<boolean> {
      return opsOf().deleteMemory(id)
    },

    async activity(channelId?: string) {
      const ops = opsOf()
      const [watchers, runs] = await Promise.all([
        ops.listWatchers({ ...(channelId ? { channelId } : {}), limit: 100 }),
        ops.listRuns({ ...(channelId ? { channelId } : {}), limit: 100 }),
      ])
      return { watchers, runs }
    },

    async cancelWatcher(id: string) {
      const ops = opsOf()
      const watcher = await ops.getWatcher(id)
      if (!watcher) throw new SlackOpsNotFoundError(`Unknown watcher ${id}`)
      const next = {
        ...watcher,
        status: 'canceled' as const,
        updatedAt: deps.now().toISOString(),
        finishedAt: deps.now().toISOString(),
      }
      await ops.putWatcher(next)
      return next
    },
  }
}
