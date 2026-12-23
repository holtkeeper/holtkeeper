import { type Principal } from '@holtkeeper/access'
import type { Job, RepoRef } from '@holtkeeper/forge'
import { releaseSettings } from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'
import type { SlackOpsChannelRecord, SlackOpsStore, SlackOpsWatcherRecord } from '@holtkeeper/store'
import { z } from 'zod'

import { appendAudit } from '../audit.ts'
import { type ServerDeps, parseRepo } from '../context.ts'
import {
  type SlackApi,
  type SlackDirectory,
  type SlackPoster,
  slackWebApi,
  slackWebDirectory,
  slackWebPoster,
} from '../slack/client.ts'
import { slackConnection } from '../slack/connection.ts'
import { canSee } from '../visibility.ts'
import { normalizeEnvToken, selectTargetDeployJobs } from './deploy-jobs.ts'
import { matchesAnyGlob } from './inspector.ts'
import type { SlackReleaseProposal } from './proposals.ts'
import { postMergedReleaseCardIfNeeded, postTaggedReleaseCardIfNeeded } from './release-card.ts'

export interface SlackActor {
  slackUserId: string
  name: string
  email?: string
  principal?: Principal
  isGuest?: boolean
}

export const slackClientsFor = async (
  deps: ServerDeps,
): Promise<
  | {
      poster: SlackPoster
      directory: SlackDirectory
      reactions: SlackApi
    }
  | undefined
> => {
  const conn = await slackConnection(deps)
  if (!conn) return undefined
  const poster =
    deps.slackPoster?.(conn.botToken) ??
    slackWebPoster({ token: conn.botToken, ...(deps.slackFetch ? { fetch: deps.slackFetch } : {}) })
  const directory = slackWebDirectory({
    token: conn.botToken,
    ...(deps.slackFetch ? { fetch: deps.slackFetch } : {}),
  })
  const reactions: SlackApi =
    deps.slackApi?.(conn.botToken) ??
    slackWebApi({ token: conn.botToken, ...(deps.slackFetch ? { fetch: deps.slackFetch } : {}) })
  return { poster, directory, reactions }
}

export async function resolveSlackActor(
  deps: ServerDeps,
  directory: SlackDirectory | undefined,
  slackUserId: string | undefined,
  fallbackName?: string,
): Promise<SlackActor> {
  if (!slackUserId) {
    return { slackUserId: 'unknown', name: fallbackName ?? 'Slack user' }
  }
  const info = await directory?.userInfo(slackUserId).catch(() => undefined)
  const name = info?.realName || info?.name || fallbackName || slackUserId
  const email = info?.email
  let principal: Principal | undefined
  if (email) {
    const user = await deps.store.users.findUserByEmail(email).catch(() => undefined)
    if (user && !user.disabled) {
      principal = (await deps.auth.principalFor?.(user.id).catch(() => undefined)) ?? {
        id: user.id,
        name: user.name,
        ...(user.email ? { email: user.email } : {}),
        provider: deps.auth.name,
        grants: user.grants,
      }
    }
  }
  return {
    slackUserId,
    name,
    ...(email ? { email } : {}),
    ...(principal ? { principal } : {}),
    ...(info?.isGuest ? { isGuest: true } : {}),
  }
}

function authorizeSlackRepos(
  channel: SlackOpsChannelRecord,
  actor: SlackActor,
  repos: readonly RepoRef[],
): { allowed: true } | { allowed: false; reason: string } {
  if (channel.allowChannelMembers) return { allowed: true }
  if (!actor.principal) {
    return {
      allowed: false,
      reason: actor.email
        ? `No active Holtkeeper account matches ${actor.email}. Sign in to Holtkeeper first or enable channel member confirmations for #${channel.name}.`
        : 'Could not read your Slack email to verify Holtkeeper permissions (ensure users:read.email scope or enable channel member confirmations).',
    }
  }
  for (const repo of repos) {
    if (!canSee(actor.principal, 'releases:run', repo)) {
      return {
        allowed: false,
        reason: `${actor.principal.name} lacks releases:run permission on ${repo.path}.`,
      }
    }
  }
  return { allowed: true }
}

export interface ExecutionOutcome {
  lines: string[]
  watchers: SlackOpsWatcherRecord[]
  errors: string[]
}

const SLACK_FORMATTED_MENTION =
  /<!subteam\^[A-Z0-9]+(?:\|[^>]+)?>|<@[UW][A-Z0-9]+>|<!(?:here|channel)>/gu
const SUBTEAM_TAG_RE = /<!subteam\^([A-Z0-9]+)(?:\|@?([a-z0-9._-]+))?>/giu
const RAW_HANDLE_MENTION = /(?<![\w@/])@([a-z0-9][a-z0-9._-]{1,40})(?![a-z0-9._-]*\/)/giu
const IGNORED_HANDLES = new Set(['mention', 'holtkeeper'])
const LEARNED_SUBTEAM_KEY_PREFIX = 'slack:ops:learned-subteam:'
const LEARNED_SUBTEAM_TTL_SECONDS = 30 * 86_400

const storedSubteamSchema = z.object({
  id: z.string(),
  handle: z.string().optional(),
})

const zSubteam = () => storedSubteamSchema

export async function rememberSubteamsFromText(
  deps: Pick<ServerDeps, 'store'>,
  channelId: string,
  text: string,
): Promise<void> {
  const kv = deps.store.kv
  if (!kv || !text.includes('<!subteam^')) return
  let firstId: string | undefined
  for (const match of text.matchAll(SUBTEAM_TAG_RE)) {
    const id = match[1]
    const handle = match[2]?.toLowerCase()
    if (!id) continue
    firstId ??= id
    if (handle) {
      // oxlint-disable-next-line no-await-in-loop -- bounded to mentions in one message
      await kv
        .set(
          `${LEARNED_SUBTEAM_KEY_PREFIX}handle:${handle}`,
          { id, handle },
          LEARNED_SUBTEAM_TTL_SECONDS,
        )
        .catch(() => {})
    }
  }
  if (firstId) {
    await kv
      .set(
        `${LEARNED_SUBTEAM_KEY_PREFIX}channel:${channelId}`,
        { id: firstId },
        LEARNED_SUBTEAM_TTL_SECONDS,
      )
      .catch(() => {})
  }
}

async function resolveHandleMention(
  handle: string,
  options: {
    directory?: SlackDirectory | undefined
    deps?: Pick<ServerDeps, 'store'> | undefined
    channelId?: string | undefined
    groupsByHandle: Map<string, { id: string; handle: string }>
    usersState: { loaded: boolean; byName: Map<string, string> }
    channelSubteamState: { loaded: boolean; id?: string | undefined }
  },
): Promise<string> {
  const lower = handle.toLowerCase()
  if (lower === 'here' || lower === 'channel') return `<!${lower}>`

  const group = options.groupsByHandle.get(lower)
  if (group) return `<!subteam^${group.id}|@${group.handle}>`

  const kv = options.deps?.store.kv
  if (kv) {
    const byHandle = zSubteam().safeParse(
      await kv.get(`${LEARNED_SUBTEAM_KEY_PREFIX}handle:${lower}`).catch(() => undefined),
    )
    if (byHandle.success) return `<!subteam^${byHandle.data.id}|@${handle}>`
  }

  if (!options.usersState.loaded) {
    options.usersState.loaded = true
    const users = (await options.directory?.listUsers?.().catch(() => [])) ?? []
    for (const u of users) {
      if (u.isBot || u.isGuest) continue
      if (u.name) options.usersState.byName.set(u.name.toLowerCase(), u.id)
      if (u.realName) options.usersState.byName.set(u.realName.toLowerCase(), u.id)
    }
  }
  const userId = options.usersState.byName.get(lower)
  if (userId) return `<@${userId}>`

  if (!options.channelSubteamState.loaded) {
    options.channelSubteamState.loaded = true
    if (kv && options.channelId) {
      const cached = zSubteam().safeParse(
        await kv
          .get(`${LEARNED_SUBTEAM_KEY_PREFIX}channel:${options.channelId}`)
          .catch(() => undefined),
      )
      if (cached.success) options.channelSubteamState.id = cached.data.id
    }
    if (
      !options.channelSubteamState.id &&
      options.channelId &&
      options.directory?.listChannelHistory
    ) {
      const recent = await options.directory
        .listChannelHistory({ channel: options.channelId, limit: 40 })
        .catch(() => [])
      const foundIds = new Map<string, string | undefined>()
      for (const msg of recent) {
        for (const match of msg.text.matchAll(SUBTEAM_TAG_RE)) {
          const id = match[1]
          const h = match[2]?.toLowerCase()
          if (id) foundIds.set(id, h ?? foundIds.get(id))
        }
      }
      for (const [id, h] of foundIds) {
        if (h && kv) {
          // oxlint-disable-next-line no-await-in-loop -- at most 1-3 subteams in channel history
          await kv
            .set(
              `${LEARNED_SUBTEAM_KEY_PREFIX}handle:${h}`,
              { id, handle: h },
              LEARNED_SUBTEAM_TTL_SECONDS,
            )
            .catch(() => {})
        }
      }
      const matchByHandle = [...foundIds.entries()].find(([, h]) => h === lower)
      if (matchByHandle) {
        options.channelSubteamState.id = matchByHandle[0]
      } else if (foundIds.size === 1) {
        const onlyId = [...foundIds.keys()][0]!
        options.channelSubteamState.id = onlyId
        if (kv) {
          await kv
            .set(
              `${LEARNED_SUBTEAM_KEY_PREFIX}channel:${options.channelId}`,
              { id: onlyId },
              LEARNED_SUBTEAM_TTL_SECONDS,
            )
            .catch(() => {})
        }
      }
    }
  }

  if (options.channelSubteamState.id) {
    return `<!subteam^${options.channelSubteamState.id}|@${handle}>`
  }

  return `@${handle}`
}

export async function formatSlackMentionsInText(
  text: string,
  options: {
    directory?: SlackDirectory | undefined
    deps?: Pick<ServerDeps, 'store'> | undefined
    channelId?: string | undefined
  } = {},
): Promise<string> {
  if (!text.includes('@')) return text
  const protectedTokens: string[] = []
  const stash = (token: string) => {
    const key = `@@HKMENTION${protectedTokens.length}@@`
    protectedTokens.push(token)
    return key
  }
  const masked = text
    .replace(/```[\s\S]*?```/gu, stash)
    .replace(/`[^`\n]+`/gu, stash)
    .replace(/<[^>]+>/gu, stash)

  const handles = new Set<string>()
  for (const match of masked.matchAll(RAW_HANDLE_MENTION)) {
    const handle = match[1]
    if (!handle || IGNORED_HANDLES.has(handle.toLowerCase())) continue
    handles.add(handle)
  }
  if (handles.size === 0) return text

  const groups = (await options.directory?.listUserGroups?.().catch(() => [])) ?? []
  const groupsByHandle = new Map(groups.map((g) => [g.handle.toLowerCase(), g]))
  const usersState = { loaded: false, byName: new Map<string, string>() }
  const channelSubteamState: { loaded: boolean; id?: string | undefined } = { loaded: false }
  const replacements = new Map<string, string>()

  for (const handle of handles) {
    // oxlint-disable-next-line no-await-in-loop -- reuses warm users/groups/history caches across handles
    const resolved = await resolveHandleMention(handle, {
      directory: options.directory,
      deps: options.deps,
      channelId: options.channelId,
      groupsByHandle,
      usersState,
      channelSubteamState,
    })
    replacements.set(handle.toLowerCase(), resolved)
  }

  const replaced = masked.replace(RAW_HANDLE_MENTION, (full, handle: string) => {
    const mapped = replacements.get(handle.toLowerCase())
    return mapped ?? full
  })
  return replaced.replace(/@@HKMENTION(\d+)@@/gu, (_, idx) => protectedTokens[Number(idx)] ?? '')
}

export async function resolveApprovalMentions(
  playbook: string,
  directory?: SlackDirectory,
  context?: { deps?: Pick<ServerDeps, 'store'>; channelId?: string },
): Promise<string[]> {
  if (!playbook) return []
  const relevantLines = playbook.split(/\r?\n/u).filter((line) => /approv/iu.test(line))
  if (!relevantLines.length) return []

  const formatted: string[] = []
  const handles: string[] = []
  for (const line of relevantLines) {
    let scrubbed = line
    for (const match of line.matchAll(SLACK_FORMATTED_MENTION)) {
      formatted.push(match[0])
      scrubbed = scrubbed.replace(match[0], ' ')
    }
    for (const match of scrubbed.matchAll(RAW_HANDLE_MENTION)) {
      const handle = match[1]
      if (!handle || IGNORED_HANDLES.has(handle.toLowerCase())) continue
      handles.push(handle)
    }
  }

  const resolvedHandles: string[] = []
  if (handles.length > 0) {
    const groups = (await directory?.listUserGroups?.().catch(() => [])) ?? []
    const groupsByHandle = new Map(groups.map((g) => [g.handle.toLowerCase(), g]))
    const usersState = { loaded: false, byName: new Map<string, string>() }
    const channelSubteamState: { loaded: boolean; id?: string | undefined } = { loaded: false }
    for (const handle of handles) {
      // oxlint-disable-next-line no-await-in-loop -- reuses shared cache state
      const resolved = await resolveHandleMention(handle, {
        directory,
        deps: context?.deps,
        channelId: context?.channelId,
        groupsByHandle,
        usersState,
        channelSubteamState,
      })
      resolvedHandles.push(resolved)
    }
  }

  return [...new Set([...formatted, ...resolvedHandles])]
}

const dedupeLatestJobs = <T extends Job>(rawJobs: readonly T[]): T[] => {
  const latestByName = new Map<string, T>()
  for (const job of rawJobs) {
    const prev = latestByName.get(job.name)
    if (!prev || job.id > prev.id) latestByName.set(job.name, job)
  }
  return [...latestByName.values()].toSorted((a, b) => a.id - b.id)
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}

const numberArray = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((v): v is number => typeof v === 'number') : []

const stringMap = (value: unknown): Record<string, string> => {
  const raw = asRecord(value)
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

const isMrOrBranchKind = (kind: SlackOpsWatcherRecord['kind']): boolean =>
  kind === 'mr-merge' || kind === 'branch-pipeline'

const watchersTargetSameOperation = (
  existing: SlackOpsWatcherRecord,
  incoming: SlackOpsWatcherRecord,
): boolean => {
  if (
    existing.channelId !== incoming.channelId ||
    existing.threadTs !== incoming.threadTs ||
    existing.repo !== incoming.repo
  ) {
    return false
  }
  const a = asRecord(existing.target)
  const b = asRecord(incoming.target)

  if (existing.kind === 'tag-deploy' && incoming.kind === 'tag-deploy') {
    const envA = normalizeEnvToken(
      typeof a.targetEnvironment === 'string' ? a.targetEnvironment : undefined,
    )
    const envB = normalizeEnvToken(
      typeof b.targetEnvironment === 'string' ? b.targetEnvironment : undefined,
    )
    if (envA !== envB) return false
    const sameRef = typeof a.ref === 'string' && typeof b.ref === 'string' && a.ref === b.ref
    const samePipeline =
      typeof a.pipelineId === 'number' &&
      typeof b.pipelineId === 'number' &&
      a.pipelineId === b.pipelineId
    return sameRef || samePipeline
  }

  if (isMrOrBranchKind(existing.kind) && isMrOrBranchKind(incoming.kind)) {
    const sameMr =
      typeof a.mergeRequest === 'number' &&
      typeof b.mergeRequest === 'number' &&
      a.mergeRequest === b.mergeRequest
    const samePipeline =
      typeof a.pipelineId === 'number' &&
      typeof b.pipelineId === 'number' &&
      a.pipelineId === b.pipelineId
    const sameRef = typeof a.ref === 'string' && typeof b.ref === 'string' && a.ref === b.ref
    return sameMr || samePipeline || sameRef
  }

  return false
}

async function upsertActiveWatcher(
  ops: SlackOpsStore | undefined,
  incoming: SlackOpsWatcherRecord,
  now: string,
): Promise<SlackOpsWatcherRecord> {
  if (!ops) return incoming
  const active = await ops.listWatchers({
    channelId: incoming.channelId,
    repo: incoming.repo,
    status: 'active',
    limit: 50,
  })
  const matching = active.filter((w) => watchersTargetSameOperation(w, incoming))
  if (matching.length === 0) {
    await ops.putWatcher(incoming)
    return incoming
  }

  const primary = matching[0]!
  for (const extra of matching.slice(1)) {
    // oxlint-disable-next-line no-await-in-loop -- cancel stale duplicate watchers sequentially
    await ops.putWatcher({
      ...extra,
      status: 'canceled',
      updatedAt: now,
      finishedAt: now,
    })
  }

  const prevTarget = asRecord(primary.target)
  const nextTarget = asRecord(incoming.target)
  const mergedPlayedIds = [
    ...new Set([...numberArray(prevTarget.playedJobIds), ...numberArray(nextTarget.playedJobIds)]),
  ]
  const mergedNotableReported = {
    ...stringMap(prevTarget.notableReported),
    ...stringMap(nextTarget.notableReported),
  }
  const prevTasks = Array.isArray(prevTarget.tasks) ? prevTarget.tasks : []
  const nextTasks = Array.isArray(nextTarget.tasks) ? nextTarget.tasks : []
  const mergedTarget: Record<string, unknown> = {
    ...prevTarget,
    ...nextTarget,
    playedJobIds: mergedPlayedIds,
    notableReported: mergedNotableReported,
    tasks: nextTasks.length > 0 ? nextTasks : prevTasks,
  }
  delete mergedTarget.lastStatusText

  const statusMessageTs = incoming.statusMessageTs ?? primary.statusMessageTs
  const merged: SlackOpsWatcherRecord = {
    ...primary,
    ...incoming,
    id: primary.id,
    createdAt: primary.createdAt,
    ...(statusMessageTs ? { statusMessageTs } : {}),
    target: mergedTarget,
    updatedAt: now,
  }
  await ops.putWatcher(merged)
  return merged
}

export async function executeProposal(
  deps: ServerDeps,
  options: {
    channel: SlackOpsChannelRecord
    threadTs: string
    proposal: SlackReleaseProposal
    actor: SlackActor
    poster?: SlackPoster
    directory?: SlackDirectory
  },
): Promise<ExecutionOutcome> {
  const { channel, threadTs, proposal, actor, poster, directory } = options
  const ops = deps.store.slackOps
  const lines: string[] = []
  const watchers: SlackOpsWatcherRecord[] = []
  const errors: string[] = []
  const now = deps.now().toISOString()

  const repoRefs = proposal.items
    .map((item) => parseRepo(item.repo))
    .filter((ref): ref is RepoRef => ref !== undefined)
  const authz = authorizeSlackRepos(channel, actor, repoRefs)
  if (!authz.allowed) {
    if (poster) {
      await poster.post({
        channel: channel.channelId,
        threadTs,
        text: `⛔ ${authz.reason}`,
      })
    }
    return { lines: [], watchers: [], errors: [authz.reason] }
  }

  const releaseEntries = await deps.store.settings.list('releases').catch(() => [])
  const configuredEnvJobFor = (
    repo: RepoRef,
    targetEnvironment: string | undefined,
  ): string | undefined => {
    if (!targetEnvironment) return undefined
    const repoSettings = releaseSettings(resolveSetting(releaseEntries, 'releases', repo)?.value)
    return repoSettings.deploy.environments.find(
      (e) => normalizeEnvToken(e.name) === normalizeEnvToken(targetEnvironment),
    )?.job
  }

  for (const item of proposal.items) {
    const repo = parseRepo(item.repo)
    const forge = repo && deps.config.forges[repo.forge]?.create()
    if (!repo || !forge) {
      errors.push(`Unknown repository or forge: ${item.repo}`)
      continue
    }

    try {
      if (proposal.kind === 'create-release-mr') {
        const sourceBranch = item.sourceBranch ?? 'dev'
        const targetBranch = item.targetBranch ?? 'release'
        // oxlint-disable-next-line no-await-in-loop -- sequential deterministic release execution per repo
        let existing = await forge.findMergeRequest(repo.path, {
          sourceBranch,
          targetBranch,
          state: 'open',
        })
        let headSha: string | undefined
        let created = false
        if (!existing) {
          if (!forge.createMergeRequest) {
            errors.push(`${repo.path}: forge does not support createMergeRequest`)
            continue
          }
          const taskLines = item.tasks.map((t) => `- ${t.key}${t.title ? `: ${t.title}` : ''}`)
          const descParts = [
            `Release merge request created from Slack by **${actor.name}**.`,
            ...(item.nextVersion
              ? [
                  `Suggested next version: \`${item.currentVersion ?? 'none'}\` -> \`${item.tag ?? item.nextVersion}\` (**${item.bump ?? 'patch'}**)`,
                ]
              : []),
            ...(taskLines.length ? ['', '### Tasks', ...taskLines] : []),
          ]
          // oxlint-disable-next-line no-await-in-loop
          const made = await forge.createMergeRequest(repo.path, {
            sourceBranch,
            targetBranch,
            title: item.summary || `Release: ${sourceBranch} -> ${targetBranch}`,
            description: descParts.join('\n'),
            squash: item.squash ?? false,
            removeSourceBranch: false,
          })
          existing = made
          headSha = made.headSha
          created = true
        } else if (forge.getMergeRequest) {
          // oxlint-disable-next-line no-await-in-loop
          const full = await forge.getMergeRequest(repo.path, existing.id).catch(() => undefined)
          headSha = full?.headSha
        }

        let autoMergeNote = ''
        let autoMergeState: 'merged' | 'auto-merge-armed' | 'pending-pipeline' | 'blocked' =
          'pending-pipeline'
        let mergeBlockers: string[] = []
        if (item.autoMerge !== false && forge.setMergeRequestAutoMerge) {
          // oxlint-disable-next-line no-await-in-loop
          const mergeRes = await forge.setMergeRequestAutoMerge(repo.path, existing.id, {
            ...(headSha ? { sha: headSha } : {}),
            squash: item.squash ?? false,
          })
          autoMergeState = mergeRes.state
          mergeBlockers = mergeRes.blockers ?? []
          if (mergeRes.state === 'auto-merge-armed') {
            autoMergeNote = `auto-merge armed (squash: ${item.squash ? 'on' : 'off'})`
          } else if (mergeRes.state === 'merged') {
            autoMergeNote = 'merged immediately'
          } else if (mergeRes.state === 'pending-pipeline') {
            autoMergeNote = 'waiting for pipeline to arm auto-merge'
          } else {
            autoMergeNote = mergeBlockers.length
              ? 'auto-merge blocked'
              : `auto-merge blocked: ${mergeRes.reason ?? 'check MR'}`
          }
        }

        const taskSummary = item.tasks.length
          ? ` · Tasks: ${item.tasks
              .slice(0, 8)
              .map((t) => (t.url ? `<${t.url}|${t.key}>` : t.key))
              .join(', ')}`
          : ''
        const versionHint = item.nextVersion
          ? ` · Suggested version: \`${item.tag ?? item.nextVersion}\` (${item.bump ?? 'patch'})`
          : ''
        let blockerCallout = ''
        if (mergeBlockers.length > 0) {
          const needsApproval = mergeBlockers.some((b) => b.includes('approval'))
          const mentions = needsApproval
            ? // oxlint-disable-next-line no-await-in-loop
              await resolveApprovalMentions(channel.playbook, directory, {
                deps,
                channelId: channel.channelId,
              })
            : []
          const mentionPrefix = mentions.length ? `${mentions.join(' ')} — ` : ''
          blockerCallout = `\n  ⚠️ ${mentionPrefix}Needs action before merge: ${mergeBlockers.join('; ')}`
        }
        lines.push(
          `• *${repo.path}*: ${created ? 'Created' : 'Using existing'} <${existing.webUrl}|!${existing.id}> (\`${sourceBranch}\` → \`${targetBranch}\`)${autoMergeNote ? ` · ${autoMergeNote}` : ''}${versionHint}${taskSummary}${blockerCallout}`,
        )

        const watcher: SlackOpsWatcherRecord = {
          id: `sw-${crypto.randomUUID().slice(0, 12)}`,
          channelId: channel.channelId,
          threadTs,
          status: 'active',
          kind: autoMergeState === 'merged' ? 'branch-pipeline' : 'mr-merge',
          repo: item.repo,
          target: {
            mergeRequest: existing.id,
            mrUrl: existing.webUrl,
            sourceBranch,
            targetBranch,
            squash: item.squash ?? false,
            autoMerge: item.autoMerge !== false,
            autoMergeArmed: autoMergeState === 'auto-merge-armed',
            reportedBlockers: mergeBlockers,
            notablePatterns: proposal.notablePatterns,
            currentVersion: item.currentVersion,
            nextVersion: item.nextVersion,
            bump: item.bump,
            tag: item.tag,
            tasks: item.tasks.slice(0, 15),
          },
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        }
        // oxlint-disable-next-line no-await-in-loop
        watchers.push(await upsertActiveWatcher(ops, watcher, now))

        if (autoMergeState === 'merged' && poster) {
          // oxlint-disable-next-line no-await-in-loop
          await postMergedReleaseCardIfNeeded(deps, {
            forge,
            repo,
            channelId: channel.channelId,
            poster,
            directory,
            targetBranch,
            mergeRequestId: existing.id,
            mergeRequestUrl: existing.webUrl,
            currentVersion: item.currentVersion,
            nextVersion: item.nextVersion,
            bump: item.bump,
            tag: item.tag,
            tasks: item.tasks.slice(0, 15),
            channelLanguage: channel.language,
          }).catch(() => false)
        }

        // oxlint-disable-next-line no-await-in-loop
        await appendAudit(deps.store, {
          at: now,
          actor: actor.principal
            ? {
                id: actor.principal.id,
                name: actor.principal.name,
                provider: actor.principal.provider,
              }
            : { id: actor.slackUserId, name: actor.name, provider: 'slack' },
          via: 'api',
          action: 'slack_ops.release_mr',
          target: { type: 'repo', repo: item.repo, id: `!${existing.id}` },
          outcome: 'ok',
          details: { channelId: channel.channelId, threadTs, autoMergeState },
        }).catch(() => undefined)
      } else if (proposal.kind === 'create-version-tag') {
        if (!forge.createTag) {
          errors.push(`${repo.path}: forge does not support createTag`)
          continue
        }
        const tag = item.tag ?? item.nextVersion
        const ref = item.targetBranch ?? 'release'
        if (!tag) {
          errors.push(`${repo.path}: missing version tag`)
          continue
        }
        const taskNotes = item.tasks
          .map((t) => `- ${t.key}${t.title ? `: ${t.title}` : ''}`)
          .join('\n')
        const releaseDescription = [
          `Version ${tag} tagged from Slack by ${actor.name}.`,
          ...(taskNotes ? ['', '### Included tasks', taskNotes] : []),
        ].join('\n')
        // oxlint-disable-next-line no-await-in-loop
        const createdTag = await forge.createTag(repo.path, {
          tag,
          ref,
          message: `Release ${tag} (via Slack by ${actor.name})`,
          releaseDescription,
        })
        const tagUrl = forge.repoWebUrl
          ? `${forge.repoWebUrl(repo.path)}/-/tags/${encodeURIComponent(createdTag.name)}`
          : undefined
        // oxlint-disable-next-line no-await-in-loop
        const pipes = await forge.listPipelines(repo.path, { ref: createdTag.name }).catch(() => [])
        const pipe = pipes[0]
        const playedIds: number[] = []
        const playedNames: string[] = []
        if (pipe && (item.targetEnvironment || item.jobName)) {
          // oxlint-disable-next-line no-await-in-loop
          const rawJobs = await forge.listJobs(repo.path, pipe.id).catch(() => [])
          const targetJobs = selectTargetDeployJobs(dedupeLatestJobs(rawJobs), {
            targetEnvironment: item.targetEnvironment,
            jobName: item.jobName,
            configuredEnvJob: configuredEnvJobFor(repo, item.targetEnvironment),
          })
          if (forge.playJob) {
            for (const deployJob of targetJobs) {
              if (deployJob.status === 'manual') {
                // oxlint-disable-next-line no-await-in-loop -- sequential manual deploy trigger
                const played = await forge.playJob(repo.path, deployJob.id)
                playedIds.push(played.id)
                playedNames.push(played.name)
              }
            }
          }
        }
        const deployNote =
          playedNames.length > 0
            ? ` · triggered ${playedNames.map((n) => `\`${n}\``).join(', ')}`
            : item.targetEnvironment
              ? ` · will deploy to *${item.targetEnvironment}* when ready`
              : ''
        lines.push(
          `• *${repo.path}*: Created tag ${tagUrl ? `<${tagUrl}|\`${createdTag.name}\`>` : `\`${createdTag.name}\``} on \`${ref}\`${pipe ? ` · <${pipe.webUrl}|Pipeline #${pipe.id}> (${pipe.status})` : ' · waiting for tag pipeline'}${deployNote}`,
        )

        const watcher: SlackOpsWatcherRecord = {
          id: `sw-${crypto.randomUUID().slice(0, 12)}`,
          channelId: channel.channelId,
          threadTs,
          status: 'active',
          kind: 'tag-deploy',
          repo: item.repo,
          target: {
            ref: createdTag.name,
            sha: createdTag.sha,
            ...(item.targetEnvironment ? { targetEnvironment: item.targetEnvironment } : {}),
            ...(item.jobName ? { jobName: item.jobName } : {}),
            ...(pipe ? { pipelineId: pipe.id, pipelineUrl: pipe.webUrl } : {}),
            playedJobIds: playedIds,
            notableReported: {},
            notablePatterns: proposal.notablePatterns,
            tasks: item.tasks.slice(0, 15),
          },
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        }
        // oxlint-disable-next-line no-await-in-loop
        watchers.push(await upsertActiveWatcher(ops, watcher, now))

        if (poster) {
          // oxlint-disable-next-line no-await-in-loop
          await postTaggedReleaseCardIfNeeded(deps, {
            forge,
            repo,
            channelId: channel.channelId,
            poster,
            directory,
            tag: createdTag.name,
            tagSha: createdTag.sha,
            tagUrl,
            currentVersion: item.currentVersion,
            bump: item.bump,
            tasks: item.tasks.slice(0, 15),
            channelLanguage: channel.language,
          }).catch(() => false)
        }

        // oxlint-disable-next-line no-await-in-loop
        await appendAudit(deps.store, {
          at: now,
          actor: actor.principal
            ? {
                id: actor.principal.id,
                name: actor.principal.name,
                provider: actor.principal.provider,
              }
            : { id: actor.slackUserId, name: actor.name, provider: 'slack' },
          via: 'api',
          action: 'slack_ops.create_tag',
          target: { type: 'repo', repo: item.repo, id: createdTag.name },
          outcome: 'ok',
          details: {
            channelId: channel.channelId,
            threadTs,
            ref,
            ...(item.targetEnvironment ? { targetEnvironment: item.targetEnvironment } : {}),
          },
        }).catch(() => undefined)
      } else if (proposal.kind === 'retry-pipeline') {
        if (!forge.retryJob) {
          errors.push(`${repo.path}: forge does not support retryJob`)
          continue
        }
        const ref = item.tag ?? item.targetBranch
        // oxlint-disable-next-line no-await-in-loop
        const pipes = await forge.listPipelines(repo.path, ref ? { ref } : {}).catch(() => [])
        const pipe = item.pipelineId
          ? pipes.find((p) => p.id === item.pipelineId)
          : (pipes.find((p) => p.status === 'failed' || p.status === 'canceled') ?? pipes[0])
        const targetPipelineId = pipe?.id ?? item.pipelineId
        if (!targetPipelineId) {
          errors.push(`${repo.path}: no pipeline found${ref ? ` for ${ref}` : ''}`)
          continue
        }
        // oxlint-disable-next-line no-await-in-loop
        const jobs = await forge.listJobs(repo.path, targetPipelineId).catch(() => [])
        const latestJobs = dedupeLatestJobs(jobs)
        const toRetry = item.jobIds?.length
          ? jobs.filter((j) => item.jobIds!.includes(j.id))
          : item.jobName
            ? latestJobs.filter(
                (j) =>
                  (j.name === item.jobName ||
                    matchesAnyGlob(j.name, [item.jobName!, `*${item.jobName!}*`])) &&
                  (j.status === 'failed' || j.status === 'canceled'),
              )
            : latestJobs.filter((j) => j.status === 'failed' || j.status === 'canceled')

        if (!toRetry.length) {
          errors.push(`${repo.path}: no failed jobs to retry in pipeline #${targetPipelineId}`)
          continue
        }

        const retried: { id: number; name: string; webUrl: string }[] = []
        for (const job of toRetry) {
          try {
            // oxlint-disable-next-line no-await-in-loop
            const next = await forge.retryJob(repo.path, job.id)
            retried.push({ id: next.id, name: next.name, webUrl: next.webUrl })
          } catch (error) {
            errors.push(
              `${repo.path} (${job.name}): ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
        if (!retried.length) continue

        const pipeLabel = pipe?.webUrl
          ? `<${pipe.webUrl}|Pipeline #${targetPipelineId}>`
          : `Pipeline #${targetPipelineId}`
        const pipeRef = pipe?.ref ?? ref
        lines.push(
          `• *${repo.path}*: Retried ${retried.length} job${retried.length === 1 ? '' : 's'} in ${pipeLabel}${pipeRef ? ` (\`${pipeRef}\`)` : ''}: ${retried.map((j) => `\`${j.name}\` (<${j.webUrl}|#${j.id}>)`).join(', ')}`,
        )

        const watcher: SlackOpsWatcherRecord = {
          id: `sw-${crypto.randomUUID().slice(0, 12)}`,
          channelId: channel.channelId,
          threadTs,
          status: 'active',
          kind: 'branch-pipeline',
          repo: item.repo,
          target: {
            ...(pipeRef ? { ref: pipeRef } : {}),
            ...(pipe?.sha ? { sha: pipe.sha } : {}),
            pipelineId: targetPipelineId,
            ...(pipe?.webUrl ? { pipelineUrl: pipe.webUrl } : {}),
            notableReported: {},
            notablePatterns: proposal.notablePatterns,
          },
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        }
        // oxlint-disable-next-line no-await-in-loop
        watchers.push(await upsertActiveWatcher(ops, watcher, now))

        // oxlint-disable-next-line no-await-in-loop
        await appendAudit(deps.store, {
          at: now,
          actor: actor.principal
            ? {
                id: actor.principal.id,
                name: actor.principal.name,
                provider: actor.principal.provider,
              }
            : { id: actor.slackUserId, name: actor.name, provider: 'slack' },
          via: 'api',
          action: 'slack_ops.retry_pipeline',
          target: { type: 'repo', repo: item.repo, id: `#${targetPipelineId}` },
          outcome: 'ok',
          details: {
            channelId: channel.channelId,
            threadTs,
            retriedJobIds: retried.map((j) => j.id),
          },
        }).catch(() => undefined)
      } else {
        const ref = item.tag ?? item.targetBranch
        // oxlint-disable-next-line no-await-in-loop
        const pipes = await forge.listPipelines(repo.path, ref ? { ref } : {}).catch(() => [])
        const pipe = pipes[0]
        if (!pipe) {
          errors.push(`${repo.path}: no pipeline found${ref ? ` for ${ref}` : ''}`)
          continue
        }
        // oxlint-disable-next-line no-await-in-loop
        const rawJobs = await forge.listJobs(repo.path, pipe.id).catch(() => [])
        const jobs = dedupeLatestJobs(rawJobs)
        const targetJobs = selectTargetDeployJobs(jobs, {
          targetEnvironment: item.targetEnvironment,
          jobName: item.jobName,
          configuredEnvJob: configuredEnvJobFor(repo, item.targetEnvironment),
        })
        const playedJobs: Job[] = []
        if (forge.playJob) {
          for (const deployJob of targetJobs) {
            if (deployJob.status === 'manual') {
              // oxlint-disable-next-line no-await-in-loop -- sequential manual deploy trigger
              const played = await forge.playJob(repo.path, deployJob.id)
              playedJobs.push(played)
            }
          }
        }
        const playedIds = playedJobs.map((j) => j.id)
        let actionText = `<${pipe.webUrl}|Pipeline #${pipe.id}>`
        if (playedJobs.length > 0) {
          actionText = `Triggered ${playedJobs.map((p) => `\`${p.name}\` (<${p.webUrl}|job #${p.id}>)`).join(', ')} in <${pipe.webUrl}|Pipeline #${pipe.id}>`
        } else if (targetJobs.some((j) => j.status === 'pending')) {
          actionText = `Queued auto-trigger for ${targetJobs.map((j) => `\`${j.name}\` (${j.status})`).join(', ')} in <${pipe.webUrl}|Pipeline #${pipe.id}> once upstream build finishes`
        } else if (targetJobs.length > 0) {
          actionText = `Watching ${targetJobs.map((j) => `\`${j.name}\` (${j.status})`).join(', ')} in <${pipe.webUrl}|Pipeline #${pipe.id}>`
        } else if (item.jobName ?? item.targetEnvironment) {
          actionText = `No matching deploy job for *${item.jobName ?? item.targetEnvironment}* in <${pipe.webUrl}|Pipeline #${pipe.id}>`
        }
        lines.push(`• *${repo.path}*: ${actionText}`)

        const targetJobIds = new Set(targetJobs.map((j) => j.id))
        const preReported: Record<string, string> = {}
        for (const job of jobs) {
          if (targetJobIds.has(job.id)) continue
          if (job.status === 'success' || job.status === 'failed') {
            preReported[job.name] = job.status
          }
        }

        const watcher: SlackOpsWatcherRecord = {
          id: `sw-${crypto.randomUUID().slice(0, 12)}`,
          channelId: channel.channelId,
          threadTs,
          status: 'active',
          kind: 'tag-deploy',
          repo: item.repo,
          target: {
            ref: pipe.ref,
            sha: pipe.sha,
            ...(item.targetEnvironment ? { targetEnvironment: item.targetEnvironment } : {}),
            ...(item.jobName ? { jobName: item.jobName } : {}),
            pipelineId: pipe.id,
            pipelineUrl: pipe.webUrl,
            playedJobIds: playedIds,
            notableReported: preReported,
            notablePatterns: proposal.notablePatterns,
            tasks: item.tasks.slice(0, 15),
          },
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        }
        // oxlint-disable-next-line no-await-in-loop
        watchers.push(await upsertActiveWatcher(ops, watcher, now))
      }
    } catch (error) {
      errors.push(`${repo.path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (poster && (lines.length > 0 || errors.length > 0)) {
    const body = [...lines, ...(errors.length ? ['', ...errors.map((e) => `⚠️ ${e}`)] : [])].join(
      '\n',
    )
    const posted = await poster.post({
      channel: channel.channelId,
      threadTs,
      text: body,
    })
    if (posted.ts && ops && watchers.length === 1) {
      const only = watchers[0]!
      const updated = { ...only, statusMessageTs: posted.ts }
      await ops.putWatcher(updated)
      watchers[0] = updated
    }
  }

  return { lines, watchers, errors }
}
