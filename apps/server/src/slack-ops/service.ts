import { type Principal, can } from '@holtkeeper/access'
import type { Agent } from '@holtkeeper/agent'
import type {
  SlackOpsActiveTurn,
  SlackOpsChannelMode,
  SlackOpsChannelView,
  SlackOpsMemoryInput,
  SlackOpsOverview,
  SlackOpsPlaybookTemplate,
  SlackOpsPlaybookTemplateInput,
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

import { atlassianIndexerFor } from '../atlassian-index/indexer.ts'
import type { ServerDeps } from '../context.ts'
import type { SlackApi, SlackPoster } from '../slack/client.ts'
import { storedSlackConnection } from '../slack/connection.ts'
import { isTrivialSlackNoise, runSlackOpsAgent } from './agent.ts'
import { executeJiraDraftCreation, refreshDraftMetaForProject } from './assistant-tools.ts'
import {
  type SlackActor,
  executeProposal,
  formatSlackMentionsInText,
  rememberSubteamsFromText,
  resolveSlackActor,
  slackClientsFor,
} from './executor.ts'
import { DEFAULT_NOTABLE_PATTERNS, inspectScopedRepos } from './inspector.ts'
import {
  type SlackThreadState,
  bumpVersionBy,
  renderJiraDraftMessage,
  renderProposalMessage,
  threadStateSchema,
} from './proposals.ts'
import { slackOpsReactions } from './reactions.ts'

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
- When proposing or completing a version release or deploy, include concise release notes (what changed, included Jira tasks, and when the version was created).

4. Notable pipeline steps (Cloudflare cache purge, migrations, etc.)
- Whenever a watched branch, tag, or deploy pipeline runs notable jobs (such as Cloudflare cache purge/invalidation or database migrations), explicitly report whether those steps passed or failed (including failure details when a job fails).`

const slackManifestYaml = (publicUrl: string | undefined): string => {
  const base = publicUrl?.replace(/\/+$/u, '') || 'https://<your-holtkeeper-host>'
  return `display_information:
  name: Holtkeeper
  description: Review status, release announcements and interactive release bot
features:
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
  bot_user:
    display_name: Holtkeeper
    always_online: false
oauth_config:
  scopes:
    bot:
      - channels:history
      - groups:history
      - im:history
      - mpim:history
      - channels:read
      - groups:read
      - im:read
      - mpim:read
      - app_mentions:read
      - users:read
      - users:read.email
      - usergroups:read
      - reactions:write
      - chat:write
settings:
  event_subscriptions:
    request_url: ${base}/api/slack/events
    bot_events:
      - message.channels
      - message.groups
      - message.im
      - message.mpim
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
  isDirectMessage?: boolean
  isGuest?: boolean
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
        selected_option: z.object({ value: z.string() }).optional(),
      }),
    )
    .default([]),
})

export class SlackOpsNotFoundError extends Error {}

const PLAYBOOK_TEMPLATES_KEY = 'slack:ops:playbook-templates'
const BUILTIN_TEMPLATE_ID = 'builtin:release-deploy'

const storedPlaybookTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  playbook: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string().optional(),
})

const storedPlaybookTemplatesSchema = z.array(storedPlaybookTemplateSchema)

const services = new WeakMap<ServerDeps, ReturnType<typeof createSlackOpsService>>()

export function slackOpsServiceFor(deps: ServerDeps, overrides?: { agent?: Agent }) {
  if (overrides?.agent) return createSlackOpsService(deps, overrides.agent)
  const existing = services.get(deps)
  if (existing) return existing
  const created = createSlackOpsService(deps)
  services.set(deps, created)
  return created
}

const effectiveChannelMode = (
  record: Pick<SlackOpsChannelRecord, 'mode' | 'enabled'> | undefined,
): SlackOpsChannelMode => record?.mode ?? (record?.enabled ? 'playbook' : 'assistant')

const isPlaybookChannel = (
  record: Pick<SlackOpsChannelRecord, 'mode' | 'enabled'> | undefined,
): boolean => Boolean(record?.enabled && effectiveChannelMode(record) === 'playbook')

const toChannelView = (
  record: SlackOpsChannelRecord,
  activeWatchers: number,
): SlackOpsChannelView => ({
  channelId: record.channelId,
  name: record.name,
  isPrivate: record.isPrivate,
  isMember: record.isMember,
  enabled: record.enabled,
  mode: effectiveChannelMode(record),
  scope: record.scope,
  boardIds: record.boardIds ?? [],
  triggerMode: record.triggerMode,
  allowChannelMembers: record.allowChannelMembers,
  playbook: record.playbook,
  notableJobPatterns: record.notableJobPatterns,
  ...(record.language ? { language: record.language } : {}),
  updatedAt: record.updatedAt,
  ...(record.updatedBy ? { updatedBy: record.updatedBy } : {}),
  activeWatchers,
})

const MAX_SEEN_MESSAGES = 2000
const MAX_CHANNEL_CONCURRENCY = 3
const GUEST_CACHE_TTL_MS = 5 * 60_000
const MEMBER_CHANNELS_TTL_MS = 60_000
const DM_MAIN_THREAD_KEY = 'dm'
const MAX_DM_STORED_MESSAGES = 40
const MAX_DM_RESOLVED_DRAFTS = 15
const GLOBAL = { kind: 'global' } as const
const SKIP_NOTE_FALLBACK = 'Looks like this does not need a reply from me.'

const isDirectMessageChannel = (channelId: string, flag?: boolean): boolean =>
  flag === true || channelId.startsWith('D')

interface QueuedMessage {
  message: IncomingSlackOpsMessage
  done: Promise<void>
  resolve: () => void
  reacting?: Promise<unknown>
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

const boundedAdd = (set: Set<string>, key: string) => {
  set.add(key)
  if (set.size > MAX_SEEN_MESSAGES) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

const dropSkipNote = async (
  poster: SlackPoster,
  channelId: string,
  state: SlackThreadState,
): Promise<void> => {
  if (!state.skipNoteTs) return
  await poster.remove?.({ channel: channelId, ts: state.skipNoteTs })
  delete state.skipNoteTs
}

function createSlackOpsService(deps: ServerDeps, testAgent?: Agent) {
  const seenMessages = new Map<string, QueuedMessage | 'done'>()
  const deletedMessages = new Set<string>()
  const mailboxes = new Map<string, ThreadMailbox>()
  const channelActive = new Map<string, { count: number; waiters: (() => void)[] }>()
  const activeTurns = new Map<string, SlackOpsActiveTurn>()
  const guestStatusCache = new Map<string, { isGuest: boolean; expiresAt: number }>()
  const memberChannelsCache = new Map<string, { channelIds: Set<string>; expiresAt: number }>()
  const memberChannelsInFlight = new Map<string, Promise<Set<string>>>()
  let botUserIdCache: { userId: string | undefined; expiresAt: number } | undefined
  let botUserIdInFlight: Promise<string | undefined> | undefined
  const reactions = slackOpsReactions(deps)

  const resolveBotUserId = async (): Promise<string | undefined> => {
    const nowMs = deps.now().getTime()
    if (botUserIdCache && botUserIdCache.expiresAt > nowMs) return botUserIdCache.userId
    if (botUserIdInFlight) return botUserIdInFlight
    const task = (async () => {
      const clients = await slackClientsFor(deps)
      const auth = await clients?.directory.authTest().catch(() => undefined)
      const userId = auth?.userId?.trim() || undefined
      botUserIdCache = { userId, expiresAt: deps.now().getTime() + GUEST_CACHE_TTL_MS }
      return userId
    })().finally(() => {
      botUserIdInFlight = undefined
    })
    botUserIdInFlight = task
    return task
  }

  const messageMentionsBot = async (msg: IncomingSlackOpsMessage): Promise<boolean> => {
    if (msg.isMention) return true
    if (!msg.text.includes('<@')) return false
    const botId = await resolveBotUserId()
    return Boolean(botId && msg.text.includes(`<@${botId}>`))
  }

  const resolvePrincipalEmail = async (principal: Principal): Promise<string | undefined> => {
    const direct = principal.email?.trim()
    if (direct) return direct
    const [user, identities] = await Promise.all([
      deps.store.users.getUser(principal.id).catch(() => undefined),
      deps.store.users.listIdentities(principal.id).catch(() => []),
    ])
    const stored = user?.email?.trim()
    if (stored) return stored
    for (const identity of identities) {
      const candidate = identity.email?.trim()
      if (candidate) return candidate
    }
    return undefined
  }

  const memberChannelIdsFor = async (principal: Principal): Promise<Set<string>> => {
    const email = (await resolvePrincipalEmail(principal))?.toLowerCase()
    if (!email) return new Set()
    const stored = await storedSlackConnection(deps.store)
    if (!stored) return new Set()
    const cacheKey = `${stored.connectedAt}:${email}`
    const nowMs = deps.now().getTime()
    const cached = memberChannelsCache.get(cacheKey)
    if (cached && cached.expiresAt > nowMs) return cached.channelIds
    const running = memberChannelsInFlight.get(cacheKey)
    if (running) return running
    const task = (async () => {
      const clients = await slackClientsFor(deps)
      if (!clients?.directory.lookupUserByEmail || !clients.directory.listUserChannels) {
        return new Set<string>()
      }
      const slackUser = await clients.directory.lookupUserByEmail(email).catch(() => undefined)
      if (!slackUser || slackUser.isBot || slackUser.isGuest) {
        const empty = new Set<string>()
        memberChannelsCache.set(cacheKey, {
          channelIds: empty,
          expiresAt: deps.now().getTime() + MEMBER_CHANNELS_TTL_MS,
        })
        return empty
      }
      const ids = await clients.directory.listUserChannels(slackUser.id).catch(() => undefined)
      if (!ids) return new Set<string>()
      const channelIds = new Set(ids)
      memberChannelsCache.set(cacheKey, {
        channelIds,
        expiresAt: deps.now().getTime() + MEMBER_CHANNELS_TTL_MS,
      })
      if (memberChannelsCache.size > MAX_SEEN_MESSAGES) {
        const oldest = memberChannelsCache.keys().next().value
        if (oldest !== undefined) memberChannelsCache.delete(oldest)
      }
      return channelIds
    })().finally(() => {
      memberChannelsInFlight.delete(cacheKey)
    })
    memberChannelsInFlight.set(cacheKey, task)
    return task
  }

  const isInvitedSlackUser = async (message: {
    user?: string | undefined
    isGuest?: boolean | undefined
  }): Promise<boolean> => {
    if (message.isGuest) return true
    const userId = message.user
    if (!userId) return false
    const nowMs = deps.now().getTime()
    const cached = guestStatusCache.get(userId)
    if (cached && cached.expiresAt > nowMs) return cached.isGuest
    const clients = await slackClientsFor(deps)
    const info = await clients?.directory.userInfo(userId).catch(() => undefined)
    if (!info) return false
    const isGuest = info.isGuest === true
    guestStatusCache.set(userId, { isGuest, expiresAt: nowMs + GUEST_CACHE_TTL_MS })
    if (guestStatusCache.size > MAX_SEEN_MESSAGES) {
      const oldest = guestStatusCache.keys().next().value
      if (oldest !== undefined) guestStatusCache.delete(oldest)
    }
    return isGuest
  }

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

  const clearReactions = (api: SlackApi, channelId: string, items: readonly QueuedMessage[]) =>
    Promise.all(
      items.map(async (item) => {
        await item.reacting
        await reactions.set(api, channelId, item.message.ts, undefined)
      }),
    )

  const processBatch = async (
    channelId: string,
    threadTs: string,
    box: ThreadMailbox,
    batch: readonly QueuedMessage[],
    carried: readonly QueuedMessage[],
  ): Promise<boolean> => {
    const ops = opsOf()
    const group = [...carried, ...batch]
    const finish = () => {
      for (const item of group) item.resolve()
    }
    const clients = await slackClientsFor(deps)
    if (!clients) {
      finish()
      return false
    }
    const channel = await ops.getChannel(channelId)
    const isExistingThread = (await ops.getThread(channelId, threadTs)) !== undefined
    const hasMention = group.some((item) => item.message.isMention)
    const isDirect = isDirectMessageChannel(
      channelId,
      group.some((item) => item.message.isDirectMessage),
    )
    const replyThreadTs = isDirect && threadTs === DM_MAIN_THREAD_KEY ? undefined : threadTs
    const playbookMode = !isDirect && isPlaybookChannel(channel)
    const assistantOnly = !playbookMode
    const requiresMention = !isDirect && (assistantOnly || channel?.triggerMode === 'mention')
    const live = group.filter((item) => !deletedMessages.has(`${channelId}:${item.message.ts}`))
    if ((requiresMention && !hasMention) || live.length === 0) {
      await clearReactions(clients.reactions, channelId, group)
      finish()
      return false
    }

    const effectiveChannel: SlackOpsChannelRecord = channel
      ? {
          ...channel,
          ...(playbookMode ? {} : { triggerMode: 'mention', playbook: '' }),
        }
      : {
          channelId,
          name: channelId,
          isPrivate: false,
          isMember: true,
          enabled: false,
          mode: 'assistant',
          scope: { repos: [] },
          triggerMode: 'mention',
          allowChannelMembers: true,
          playbook: '',
          notableJobPatterns: DEFAULT_NOTABLE_PATTERNS,
          updatedAt: deps.now().toISOString(),
        }

    const fresh = batch.filter((item) => !deletedMessages.has(`${channelId}:${item.message.ts}`))

    const actorCache = new Map<string, Promise<SlackActor>>()
    const actorOf = (userId: string | undefined) => {
      const cacheKey = userId ?? ''
      let found = actorCache.get(cacheKey)
      if (!found) {
        found = resolveSlackActor(deps, clients.directory, userId)
        actorCache.set(cacheKey, found)
      }
      return found
    }
    const allEntries = await Promise.all(
      fresh.map(async (item) => ({
        item,
        actor: await actorOf(item.message.user),
      })),
    )
    const entries = allEntries.filter(
      (entry) => !entry.item.message.isGuest && !entry.actor.isGuest,
    )
    if (entries.length === 0) {
      await clearReactions(clients.reactions, channelId, group)
      finish()
      return false
    }
    const primaryActor = entries.at(-1)!.actor
    const { record, state } = await loadThread(channelId, threadTs)
    const now = deps.now().toISOString()

    if (
      replyThreadTs !== undefined &&
      !isExistingThread &&
      clients.directory.listThreadReplies &&
      live.some((m) => m.message.threadTs)
    ) {
      const replies = await clients.directory
        .listThreadReplies({ channel: channelId, threadTs: replyThreadTs, limit: 40 })
        .catch(() => [])
      const freshTs = new Set(fresh.map((f) => f.message.ts))
      const priorReplies = replies.filter((r) => !freshTs.has(r.ts) && r.text.trim())
      const uniqueUsers = [
        ...new Set(priorReplies.map((r) => r.user).filter((u): u is string => Boolean(u))),
      ].slice(0, 8)
      await Promise.all(uniqueUsers.map((uid) => actorOf(uid)))
      for (const reply of priorReplies) {
        if (reply.botId) {
          state.messages.push({ role: 'assistant', text: reply.text, at: now })
        } else {
          // oxlint-disable-next-line no-await-in-loop -- resolves from warm actorCache
          const who = await actorOf(reply.user)
          state.messages.push({ role: 'user', author: who.name, text: reply.text, at: now })
        }
      }
    }

    const lastTriggerTs = fresh.at(-1)?.message.ts ?? live.at(-1)?.message.ts
    const slackPermalink =
      !isDirect && lastTriggerTs
        ? await clients.poster
            .permalink?.({ channel: channelId, ts: lastTriggerTs })
            .catch(() => undefined)
        : undefined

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
        : entries.map((entry) => `${entry.actor.name}: ${entry.item.message.text}`).join('\n')
    const triggerText = combinedText || live.map((item) => item.message.text).join('\n')

    const saveThread = (repos: readonly string[] = record.repos) => {
      if (isDirect && threadTs === DM_MAIN_THREAD_KEY) {
        if (state.messages.length > MAX_DM_STORED_MESSAGES) {
          state.messages = state.messages.slice(-MAX_DM_STORED_MESSAGES)
        }
        const pendingDrafts = state.jiraDrafts.filter((d) => d.status === 'pending')
        const resolvedDrafts = state.jiraDrafts
          .filter((d) => d.status !== 'pending')
          .slice(-MAX_DM_RESOLVED_DRAFTS)
        if (pendingDrafts.length + resolvedDrafts.length < state.jiraDrafts.length) {
          state.jiraDrafts = [...resolvedDrafts, ...pendingDrafts]
        }
      }
      return ops.putThread({
        ...record,
        startedBySlackId: record.startedBySlackId ?? primaryActor.slackUserId,
        startedByName: record.startedByName ?? primaryActor.name,
        repos: [...repos],
        state,
        lastMessageAt: deps.now().toISOString(),
      })
    }

    const activeKey = `${channelId}:${threadTs}`
    const startedAt = deps.now()
    activeTurns.set(activeKey, {
      channelId,
      threadTs,
      actorName: primaryActor.name,
      triggerText,
      startedAt: startedAt.toISOString(),
      step: 'Reading the message',
    })

    try {
      const turn = await runSlackOpsAgent(deps, {
        channel: effectiveChannel,
        threadTs,
        actor: primaryActor,
        text: triggerText,
        state,
        assistantOnly,
        ...(isDirect ? { isDirectMessage: true } : {}),
        ...(slackPermalink ? { slackPermalink } : {}),
        dryRun: false,
        onProgress: (ev) => {
          const active = activeTurns.get(activeKey)
          if (active && ev.phase !== 'done') active.step = ev.label
        },
        ...(testAgent ? { agent: testAgent } : {}),
      })
      console.error(
        `slack-ops: turn in ${channelId}/${threadTs} took ${((deps.now().getTime() - startedAt.getTime()) / 1000).toFixed(1)}s`,
      )

      if (box.pending.length > 0 && !turn.executed) {
        await saveThread()
        return true
      }

      const rootDeleted =
        replyThreadTs !== undefined
          ? deletedMessages.has(`${channelId}:${replyThreadTs}`)
          : live.every((item) => deletedMessages.has(`${channelId}:${item.message.ts}`))
      const ignored = (turn.ignored && !turn.proposal && !hasMention && !isDirect) || rootDeleted
      if (ignored) {
        if (isExistingThread && !rootDeleted && replyThreadTs !== undefined) {
          await dropSkipNote(clients.poster, channelId, state)
          const note = await clients.poster.post({
            channel: channelId,
            threadTs: replyThreadTs,
            text: `_${(turn.ignoreReason ?? '').trim() || SKIP_NOTE_FALLBACK}_`,
          })
          if (note.ts) state.skipNoteTs = note.ts
          await saveThread()
        }
        await ops.addRun({
          id: `sr-${crypto.randomUUID().slice(0, 12)}`,
          channelId,
          threadTs,
          actorName: primaryActor.name,
          triggerText,
          outcome: 'ignored',
          actions: rootDeleted ? [...turn.actions, { kind: 'root-deleted' }] : turn.actions,
          transcript: turn.transcript,
          ...(turn.model ? { model: turn.model } : {}),
          ...(turn.costUsd !== undefined ? { costUsd: turn.costUsd } : {}),
          createdAt: deps.now().toISOString(),
        })
        return false
      }

      await dropSkipNote(clients.poster, channelId, state)
      if (turn.jiraDraftConfirmed?.messageTs) {
        await clients.poster.update({
          channel: channelId,
          ts: turn.jiraDraftConfirmed.messageTs,
          ...renderJiraDraftMessage(turn.jiraDraftConfirmed),
        })
      }
      if (turn.jiraDraft) {
        const draftIndex = state.jiraDrafts.findIndex((d) => d.id === turn.jiraDraft!.id)
        if (turn.jiraDraft.messageTs) {
          await clients.poster.update({
            channel: channelId,
            ts: turn.jiraDraft.messageTs,
            ...renderJiraDraftMessage(turn.jiraDraft),
          })
        } else {
          const posted = await clients.poster.post({
            channel: channelId,
            ...(replyThreadTs !== undefined ? { threadTs: replyThreadTs } : {}),
            ...renderJiraDraftMessage(turn.jiraDraft),
          })
          if (posted.ts) turn.jiraDraft.messageTs = posted.ts
        }
        if (draftIndex >= 0) state.jiraDrafts[draftIndex] = turn.jiraDraft
        else state.jiraDrafts.push(turn.jiraDraft)
      } else if (turn.proposal) {
        const posted = await clients.poster.post({
          channel: channelId,
          ...(replyThreadTs !== undefined ? { threadTs: replyThreadTs } : {}),
          ...renderProposalMessage(turn.proposal),
        })
        if (posted.ts) turn.proposal.messageTs = posted.ts
        state.proposals.push(turn.proposal)
      } else if (turn.replyText) {
        const formattedReply = await formatSlackMentionsInText(turn.replyText, {
          directory: clients.directory,
          deps,
          channelId,
        })
        await clients.poster.post({
          channel: channelId,
          ...(replyThreadTs !== undefined ? { threadTs: replyThreadTs } : {}),
          text: formattedReply,
        })
      }
      if (turn.replyText) {
        state.messages.push({
          role: 'assistant',
          text: turn.replyText,
          at: deps.now().toISOString(),
        })
      }
      await saveThread([...new Set([...record.repos, ...turn.repos])])
      await ops.addRun({
        id: `sr-${crypto.randomUUID().slice(0, 12)}`,
        channelId,
        threadTs,
        actorName: primaryActor.name,
        triggerText,
        outcome:
          turn.executed || turn.jiraDraftConfirmed
            ? 'executed'
            : turn.proposal || turn.jiraDraft
              ? 'proposed'
              : 'replied',
        actions: turn.actions,
        transcript: turn.transcript,
        ...(turn.model ? { model: turn.model } : {}),
        ...(turn.costUsd !== undefined ? { costUsd: turn.costUsd } : {}),
        createdAt: deps.now().toISOString(),
      })
      return false
    } catch (error) {
      await ops.addRun({
        id: `sr-${crypto.randomUUID().slice(0, 12)}`,
        channelId,
        threadTs,
        actorName: primaryActor.name,
        triggerText,
        outcome: 'failed',
        actions: [{ error: error instanceof Error ? error.message : String(error) }],
        transcript: [],
        createdAt: deps.now().toISOString(),
      })
      return false
    } finally {
      activeTurns.delete(activeKey)
      if (box.pending.length === 0 || deletedMessages.has(`${channelId}:${threadTs}`)) {
        await clearReactions(clients.reactions, channelId, group)
      }
    }
  }

  const drainMailbox = (channelId: string, threadTs: string, box: ThreadMailbox) => {
    if (box.running) return
    const key = `${channelId}:${threadTs}`
    box.running = true
    const run = runAfter(box.tail, async () => {
      let carried: QueuedMessage[] = []
      try {
        while (box.pending.length > 0) {
          const batch = box.pending.splice(0)
          for (const item of batch) {
            rememberMessage(`${item.message.channel}:${item.message.ts}`, 'done')
          }
          if (!deps.store.slackOps) {
            for (const item of [...carried, ...batch]) item.resolve()
            carried = []
            continue
          }
          // oxlint-disable-next-line no-await-in-loop -- sequential per-thread coalesced turn processing
          const keepCarrying = await withChannelSlot(channelId, () =>
            processBatch(channelId, threadTs, box, batch, carried),
          )
          if (keepCarrying) {
            carried = [...carried, ...batch]
          } else {
            for (const item of [...carried, ...batch]) item.resolve()
            carried = []
          }
        }
      } catch (error) {
        console.error('slack-ops: thread processing failed', error)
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
        state: parsed.success ? parsed.data : { messages: [], proposals: [], jiraDrafts: [] },
      }
    }
    const now = deps.now().toISOString()
    return {
      record: {
        id: `st-${crypto.randomUUID().slice(0, 12)}`,
        channelId,
        threadTs,
        repos: [],
        state: { messages: [], proposals: [], jiraDrafts: [] },
        lastMessageAt: now,
        createdAt: now,
      },
      state: { messages: [], proposals: [], jiraDrafts: [] },
    }
  }

  return {
    async overview(publicUrl?: string, principal?: Principal): Promise<SlackOpsOverview> {
      const isAdmin = !principal || can(principal, 'settings:read', GLOBAL)
      const stored = await storedSlackConnection(deps.store)
      const clients = stored ? await slackClientsFor(deps) : undefined
      const bot = clients ? await clients.directory.authTest().catch(() => undefined) : undefined
      const ops = deps.store.slackOps
      const [allChannels, allWatchers, memories, knowledgeIndex, allowedIds] = await Promise.all([
        ops ? ops.listChannels() : Promise.resolve([]),
        ops ? ops.listWatchers({ status: 'active', limit: 200 }) : Promise.resolve([]),
        isAdmin && ops ? ops.listMemories() : Promise.resolve([]),
        isAdmin
          ? atlassianIndexerFor(deps)
              .status()
              .catch(() => undefined)
          : Promise.resolve(undefined),
        isAdmin || !principal ? Promise.resolve(undefined) : memberChannelIdsFor(principal),
      ])
      const channels = allowedIds
        ? allChannels.filter((c) => allowedIds.has(c.channelId))
        : allChannels
      const activeWatchers = allowedIds
        ? allWatchers.filter((w) => allowedIds.has(w.channelId))
        : allWatchers
      const base = publicUrl?.replace(/\/+$/u, '')
      return {
        configured: Boolean(stored),
        ...(bot ? { bot } : {}),
        eventsUrl: base ? `${base}/api/slack/events` : '/api/slack/events',
        interactionsUrl: base ? `${base}/api/slack/interactions` : '/api/slack/interactions',
        manifestYaml: isAdmin ? slackManifestYaml(base) : '',
        totals: {
          channels: channels.length,
          activeChannels: channels.filter((c) => c.enabled).length,
          activeWatchers: activeWatchers.length,
          memories: memories.length,
        },
        ...(knowledgeIndex ? { knowledgeIndex } : {}),
      }
    },

    async syncKnowledge() {
      return atlassianIndexerFor(deps).sweep()
    },

    async canAccessChannel(principal: Principal, channelId: string): Promise<boolean> {
      if (can(principal, 'settings:read', GLOBAL)) return true
      const allowed = await memberChannelIdsFor(principal)
      return allowed.has(channelId)
    },

    async listChannels(principal?: Principal): Promise<SlackOpsChannelView[]> {
      const ops = opsOf()
      const isAdmin = !principal || can(principal, 'settings:read', GLOBAL)
      const [allChannels, watchers, allowedIds] = await Promise.all([
        ops.listChannels(),
        ops.listWatchers({ status: 'active', limit: 200 }),
        isAdmin || !principal ? Promise.resolve(undefined) : memberChannelIdsFor(principal),
      ])
      const channels = allowedIds
        ? allChannels.filter((c) => allowedIds.has(c.channelId))
        : allChannels
      const counts = new Map<string, number>()
      for (const w of watchers) counts.set(w.channelId, (counts.get(w.channelId) ?? 0) + 1)
      return channels.map((c) => toChannelView(c, counts.get(c.channelId) ?? 0))
    },

    async refreshChannels(actorId?: string): Promise<SlackOpsChannelView[]> {
      memberChannelsCache.clear()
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
          ...(prev?.mode ? { mode: prev.mode } : {}),
          scope: prev?.scope ?? { repos: [] },
          ...(prev?.boardIds ? { boardIds: prev.boardIds } : {}),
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
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.boardIds !== undefined ? { boardIds: [...new Set(input.boardIds)] } : {}),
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
        state: { messages: [], proposals: [], jiraDrafts: [] },
        assistantOnly: effectiveChannelMode(record) !== 'playbook',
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
      const msgKey = `${message.channel}:${message.ts}`
      const seen = seenMessages.get(msgKey)
      if (seen) {
        if (seen !== 'done') {
          if (message.isMention) seen.message.isMention = true
          return seen.done
        }
        return
      }
      const isDirect = isDirectMessageChannel(message.channel, message.isDirectMessage)
      if (!isDirect && message.text.includes('<!subteam^')) {
        await rememberSubteamsFromText(deps, message.channel, message.text)
      }
      const isMention = await messageMentionsBot(message)
      let resolveDone: (() => void) | undefined
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve
      })
      const queued: QueuedMessage = {
        message: {
          ...message,
          ...(isMention ? { isMention: true } : {}),
          ...(isDirect ? { isDirectMessage: true } : {}),
        },
        done,
        resolve: () => resolveDone?.(),
      }
      rememberMessage(msgKey, queued)
      const skip = (keepSeen = true) => {
        if (keepSeen) rememberMessage(msgKey, 'done')
        else seenMessages.delete(msgKey)
        queued.resolve()
      }

      const channel = isDirect ? undefined : await ops.getChannel(message.channel)
      const playbookMode = !isDirect && isPlaybookChannel(channel)
      const threadTs = isDirect
        ? (message.threadTs ?? DM_MAIN_THREAD_KEY)
        : (message.threadTs ?? message.ts)
      const isExistingThread = (await ops.getThread(message.channel, threadTs)) !== undefined
      const boxKey = `${message.channel}:${threadTs}`
      const box = mailboxFor(boxKey)

      if (!playbookMode && !queued.message.isMention && !isDirect) {
        skip(false)
        cleanupMailboxIfIdle(boxKey, box)
        return
      }

      if (playbookMode && channel?.triggerMode === 'mention' && !queued.message.isMention) {
        skip(false)
        cleanupMailboxIfIdle(boxKey, box)
        return
      }

      if (
        playbookMode &&
        !isExistingThread &&
        !queued.message.isMention &&
        box.pending.length === 0 &&
        !box.running &&
        isTrivialSlackNoise(message.text)
      ) {
        skip(false)
        cleanupMailboxIfIdle(boxKey, box)
        return
      }

      if (await isInvitedSlackUser(message)) {
        skip()
        cleanupMailboxIfIdle(boxKey, box)
        return
      }

      queued.reacting = slackClientsFor(deps)
        .then((clients) =>
          clients
            ? reactions.set(clients.reactions, message.channel, message.ts, 'working')
            : false,
        )
        .catch(() => false)
      box.pending.push(queued)
      drainMailbox(message.channel, threadTs, box)
      await queued.reacting
      return done
    },

    async forgetMessage(channelId: string, ts: string): Promise<void> {
      const msgKey = `${channelId}:${ts}`
      boundedAdd(deletedMessages, msgKey)
      for (const box of mailboxes.values()) {
        const index = box.pending.findIndex(
          (item) => item.message.channel === channelId && item.message.ts === ts,
        )
        if (index >= 0) {
          const [removed] = box.pending.splice(index, 1)
          removed?.resolve()
        }
      }
    },

    async handleInteraction(rawPayload: unknown): Promise<void> {
      const ops = deps.store.slackOps
      if (!ops) return
      const parsed = interactionPayloadSchema.safeParse(rawPayload)
      if (!parsed.success || parsed.data.type !== 'block_actions') return
      const payload = parsed.data
      const action = payload.actions[0]
      if (!action?.action_id.startsWith('slack_ops:')) return
      if (action.action_id.startsWith('slack_ops:release_')) return
      const channelId = payload.channel.id
      const channel = await ops.getChannel(channelId)
      const isJiraDraftAction = action.action_id.startsWith('slack_ops:jira_')
      if (!channel && !isJiraDraftAction) return
      const isDirect = isDirectMessageChannel(channelId)
      let threadTs =
        payload.message?.thread_ts ?? (isDirect ? DM_MAIN_THREAD_KEY : payload.message?.ts)
      if (!threadTs) return
      if (
        isDirect &&
        threadTs !== DM_MAIN_THREAD_KEY &&
        payload.message?.thread_ts === payload.message?.ts &&
        !(await ops.getThread(channelId, threadTs))
      ) {
        threadTs = DM_MAIN_THREAD_KEY
      }

      const boxKey = `${channelId}:${threadTs}`
      const box = mailboxFor(boxKey)
      const task = runAfter(box.tail, async () => {
        const clients = await slackClientsFor(deps)
        if (!clients) return
        const actor = await resolveSlackActor(
          deps,
          clients.directory,
          payload.user.id,
          payload.user.name ?? payload.user.username,
        )
        if (actor.isGuest) return
        const { record, state } = await loadThread(channelId, threadTs)
        const parts = action.action_id.split(':')
        const verb = parts[1]
        const targetId = parts[2]

        if (isJiraDraftAction) {
          const draft = state.jiraDrafts.find((d) => d.id === targetId)
          if (!draft || draft.status !== 'pending') return
          const cardTs = draft.messageTs ?? payload.message?.ts
          if (verb === 'jira_project' && action.selected_option?.value) {
            const nextKey = action.selected_option.value.toUpperCase()
            const matched = draft.availableProjects.find((p) => p.value === nextKey)
            draft.projectKey = nextKey
            if (matched)
              draft.projectName = matched.label.replace(new RegExp(`^${nextKey}\\s*·\\s*`), '')
            delete draft.error
            const refreshed = await refreshDraftMetaForProject(deps, draft, actor)
            const idx = state.jiraDrafts.findIndex((d) => d.id === draft.id)
            if (idx >= 0) state.jiraDrafts[idx] = refreshed
            if (cardTs) {
              await clients.poster.update({
                channel: channelId,
                ts: cardTs,
                ...renderJiraDraftMessage(refreshed),
              })
            }
            await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
            return
          }
          if (verb === 'jira_type' && action.selected_option?.value) {
            draft.issueType = action.selected_option.value
            delete draft.error
            const refreshed = await refreshDraftMetaForProject(deps, draft, actor)
            const idx = state.jiraDrafts.findIndex((d) => d.id === draft.id)
            if (idx >= 0) state.jiraDrafts[idx] = refreshed
            if (cardTs) {
              await clients.poster.update({
                channel: channelId,
                ts: cardTs,
                ...renderJiraDraftMessage(refreshed),
              })
            }
            await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
            return
          }
          if (verb === 'jira_priority' && action.selected_option?.value) {
            draft.priority = action.selected_option.value
            delete draft.error
            if (cardTs) {
              await clients.poster.update({
                channel: channelId,
                ts: cardTs,
                ...renderJiraDraftMessage(draft),
              })
            }
            await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
            return
          }
          if (verb === 'jira_cancel') {
            draft.status = 'canceled'
            const now = deps.now().toISOString()
            if (cardTs) {
              await clients.poster.update({
                channel: channelId,
                ts: cardTs,
                ...renderJiraDraftMessage(draft),
              })
            }
            await ops.putThread({ ...record, state, lastMessageAt: now })
            return
          }
          if (verb === 'jira_create') {
            draft.status = 'creating'
            delete draft.error
            if (cardTs) {
              await clients.poster.update({
                channel: channelId,
                ts: cardTs,
                ...renderJiraDraftMessage(draft),
              })
            }
            try {
              const created = await executeJiraDraftCreation(deps, draft, actor)
              const now = deps.now().toISOString()
              draft.status = 'created'
              draft.createdIssueKey = created.key
              if (created.url) draft.createdIssueUrl = created.url
              draft.reporterMode = created.reporterMode
              state.messages.push({
                role: 'assistant',
                text: `Created Jira issue ${created.key}${created.url ? ` (${created.url})` : ''}`,
                at: now,
              })
              if (cardTs) {
                await clients.poster.update({
                  channel: channelId,
                  ts: cardTs,
                  ...renderJiraDraftMessage(draft),
                })
              }
              await ops.putThread({ ...record, state, lastMessageAt: now })
              await ops.addRun({
                id: `sr-${crypto.randomUUID().slice(0, 12)}`,
                channelId,
                threadTs,
                actorName: actor.name,
                triggerText: `[create jira ${draft.projectKey}]`,
                outcome: 'executed',
                actions: [{ kind: 'jira-created', draftId: draft.id, issueKey: created.key }],
                transcript: [],
                createdAt: now,
              })
            } catch (error) {
              const now = deps.now().toISOString()
              const errMessage = error instanceof Error ? error.message : String(error)
              draft.status = 'pending'
              draft.error = errMessage
              if (cardTs) {
                await clients.poster.update({
                  channel: channelId,
                  ts: cardTs,
                  ...renderJiraDraftMessage(draft),
                })
              }
              await ops.putThread({ ...record, state, lastMessageAt: now })
              await ops.addRun({
                id: `sr-${crypto.randomUUID().slice(0, 12)}`,
                channelId,
                threadTs,
                actorName: actor.name,
                triggerText: `[create jira ${draft.projectKey}]`,
                outcome: 'failed',
                actions: [{ kind: 'jira-create-failed', draftId: draft.id, error: errMessage }],
                transcript: [],
                createdAt: now,
              })
            }
            return
          }
          return
        }

        if (!channel) return
        const proposal = state.proposals.find((p) => p.id === targetId)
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
          const now = deps.now().toISOString()
          state.messages.push({
            role: 'assistant',
            text: `Proposal ${proposal.id} (${proposal.kind}) canceled.`,
            at: now,
          })
          const cardTs = proposal.messageTs ?? payload.message?.ts
          if (cardTs) {
            await clients.poster.update({
              channel: channel.channelId,
              ts: cardTs,
              ...renderProposalMessage(proposal),
            })
          }
          await ops.putThread({ ...record, state, lastMessageAt: now })
          return
        }

        if (verb === 'approve') {
          const cardTs = proposal.messageTs ?? payload.message?.ts
          const quickName = payload.user.name ?? payload.user.username ?? payload.user.id
          const activeKey = `${channel.channelId}:${threadTs}`
          proposal.status = 'executing'
          proposal.confirmedByName = quickName
          await ops.putThread({ ...record, state, lastMessageAt: deps.now().toISOString() })
          if (cardTs) {
            await clients.poster.update({
              channel: channel.channelId,
              ts: cardTs,
              ...renderProposalMessage(proposal),
            })
            await reactions.set(clients.reactions, channel.channelId, cardTs, 'working')
          }
          activeTurns.set(activeKey, {
            channelId: channel.channelId,
            threadTs,
            actorName: quickName,
            triggerText: `[confirm ${proposal.id}]`,
            startedAt: deps.now().toISOString(),
            step: 'Executing confirmed operation',
          })
          try {
            proposal.confirmedByName = actor.name
            const active = activeTurns.get(activeKey)
            if (active) active.actorName = actor.name
            const outcome = await executeProposal(deps, {
              channel,
              threadTs,
              proposal,
              actor,
              poster: clients.poster,
              directory: clients.directory,
            })
            const now = deps.now().toISOString()
            if (outcome.watchers.length > 0 || outcome.errors.length === 0) {
              proposal.status = 'executed'
              const summaryText =
                [...outcome.lines, ...outcome.errors.map((e) => `Error: ${e}`)].join('\n') ||
                `Confirmed and executed ${proposal.kind} (${proposal.id}).`
              state.messages.push({
                role: 'assistant',
                text: `Confirmed by ${actor.name} (${proposal.id}):\n${summaryText}`,
                at: now,
              })
            } else {
              proposal.status = 'pending'
              delete proposal.confirmedByName
            }
            if (cardTs) {
              await clients.poster.update({
                channel: channel.channelId,
                ts: cardTs,
                ...renderProposalMessage(proposal),
              })
            }
            await ops.putThread({ ...record, state, lastMessageAt: now })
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
              createdAt: now,
            })
          } catch (error) {
            const now = deps.now().toISOString()
            const errMessage = error instanceof Error ? error.message : String(error)
            proposal.status = 'pending'
            delete proposal.confirmedByName
            if (cardTs) {
              await clients.poster
                .update({
                  channel: channel.channelId,
                  ts: cardTs,
                  ...renderProposalMessage(proposal),
                })
                .catch(() => undefined)
            }
            await ops.putThread({ ...record, state, lastMessageAt: now }).catch(() => undefined)
            await clients.poster
              .post({
                channel: channel.channelId,
                threadTs,
                text: `⚠️ Failed to execute: ${errMessage}`,
              })
              .catch(() => undefined)
            await ops
              .addRun({
                id: `sr-${crypto.randomUUID().slice(0, 12)}`,
                channelId: channel.channelId,
                threadTs,
                actorName: proposal.confirmedByName ?? quickName,
                triggerText: `[confirm ${proposal.id}]`,
                outcome: 'failed',
                actions: [{ kind: 'button-approve', proposalId: proposal.id, error: errMessage }],
                transcript: [],
                createdAt: now,
              })
              .catch(() => undefined)
          } finally {
            activeTurns.delete(activeKey)
            if (cardTs) await reactions.set(clients.reactions, channel.channelId, cardTs, undefined)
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

    async listTemplates(): Promise<SlackOpsPlaybookTemplate[]> {
      const raw = await deps.store.kv?.get(PLAYBOOK_TEMPLATES_KEY)
      const parsed = storedPlaybookTemplatesSchema.safeParse(raw)
      const custom: SlackOpsPlaybookTemplate[] = parsed.success ? parsed.data : []
      return [
        {
          id: BUILTIN_TEMPLATE_ID,
          name: 'Release & deploy (built-in)',
          playbook: DEFAULT_PLAYBOOK_TEMPLATE,
          builtIn: true,
        },
        ...custom,
      ]
    },

    async createTemplate(
      input: SlackOpsPlaybookTemplateInput,
      actorId?: string,
    ): Promise<SlackOpsPlaybookTemplate> {
      if (!deps.store.kv) throw new Error('KV store is not available')
      const raw = await deps.store.kv.get(PLAYBOOK_TEMPLATES_KEY)
      const parsed = storedPlaybookTemplatesSchema.safeParse(raw)
      const existing = parsed.success ? [...parsed.data] : []
      const created: z.infer<typeof storedPlaybookTemplateSchema> = {
        id: `pt-${crypto.randomUUID().slice(0, 10)}`,
        name: input.name.trim(),
        playbook: input.playbook.trim(),
        updatedAt: deps.now().toISOString(),
        ...(actorId ? { updatedBy: actorId } : {}),
      }
      existing.push(created)
      await deps.store.kv.set(PLAYBOOK_TEMPLATES_KEY, existing)
      return created
    },

    async updateTemplate(
      id: string,
      input: SlackOpsPlaybookTemplateInput,
      actorId?: string,
    ): Promise<SlackOpsPlaybookTemplate> {
      if (id.startsWith('builtin:')) {
        throw new Error('Built-in playbook templates cannot be modified')
      }
      if (!deps.store.kv) throw new Error('KV store is not available')
      const raw = await deps.store.kv.get(PLAYBOOK_TEMPLATES_KEY)
      const parsed = storedPlaybookTemplatesSchema.safeParse(raw)
      const existing = parsed.success ? [...parsed.data] : []
      const idx = existing.findIndex((t) => t.id === id)
      if (idx < 0) throw new SlackOpsNotFoundError(`Unknown playbook template ${id}`)
      const updated: z.infer<typeof storedPlaybookTemplateSchema> = {
        id,
        name: input.name.trim(),
        playbook: input.playbook.trim(),
        updatedAt: deps.now().toISOString(),
        ...(actorId ? { updatedBy: actorId } : {}),
      }
      existing[idx] = updated
      await deps.store.kv.set(PLAYBOOK_TEMPLATES_KEY, existing)
      return updated
    },

    async deleteTemplate(id: string): Promise<boolean> {
      if (id.startsWith('builtin:') || !deps.store.kv) return false
      const raw = await deps.store.kv.get(PLAYBOOK_TEMPLATES_KEY)
      const parsed = storedPlaybookTemplatesSchema.safeParse(raw)
      const existing = parsed.success ? parsed.data : []
      const next = existing.filter((t) => t.id !== id)
      if (next.length === existing.length) return false
      await deps.store.kv.set(PLAYBOOK_TEMPLATES_KEY, next)
      return true
    },

    async activity(channelId?: string) {
      const ops = opsOf()
      const [watchers, runs] = await Promise.all([
        ops.listWatchers({ ...(channelId ? { channelId } : {}), limit: 100 }),
        ops.listRuns({ ...(channelId ? { channelId } : {}), limit: 100 }),
      ])
      return {
        watchers,
        runs,
        active: [...activeTurns.values()].filter(
          (turn) => !channelId || turn.channelId === channelId,
        ),
      }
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
