import { type Principal } from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'
import type { SlackOpsChannelRecord, SlackOpsWatcherRecord } from '@holtkeeper/store'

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
import { matchesAnyGlob } from './inspector.ts'
import type { SlackReleaseProposal } from './proposals.ts'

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
const RAW_HANDLE_MENTION = /(?<![\w@])@([a-z0-9][a-z0-9._-]{1,40})/giu
const IGNORED_HANDLES = new Set(['mention', 'holtkeeper'])

export async function resolveApprovalMentions(
  playbook: string,
  directory?: SlackDirectory,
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
    const byHandle = new Map(groups.map((g) => [g.handle.toLowerCase(), g]))
    for (const handle of handles) {
      const group = byHandle.get(handle.toLowerCase())
      resolvedHandles.push(group ? `<!subteam^${group.id}|@${group.handle}>` : `@${handle}`)
    }
  }

  return [...new Set([...formatted, ...resolvedHandles])]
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
              await resolveApprovalMentions(channel.playbook, directory)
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
            nextVersion: item.nextVersion,
            bump: item.bump,
            tag: item.tag,
            tasks: item.tasks.slice(0, 15),
          },
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        }
        if (ops) {
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher(watcher)
        }
        watchers.push(watcher)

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
        lines.push(
          `• *${repo.path}*: Created tag ${tagUrl ? `<${tagUrl}|\`${createdTag.name}\`>` : `\`${createdTag.name}\``} on \`${ref}\`${pipe ? ` · <${pipe.webUrl}|Pipeline #${pipe.id}> (${pipe.status})` : ' · waiting for tag pipeline'}${item.targetEnvironment ? ` · will deploy to *${item.targetEnvironment}* when ready` : ''}`,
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
            playedJobIds: [],
            notableReported: {},
            notablePatterns: proposal.notablePatterns,
            tasks: item.tasks.slice(0, 15),
          },
          createdBy: actor.name,
          createdAt: now,
          updatedAt: now,
        }
        if (ops) {
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher(watcher)
        }
        watchers.push(watcher)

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
        const latestByName = new Map<string, (typeof jobs)[number]>()
        for (const job of jobs) {
          const prev = latestByName.get(job.name)
          if (!prev || job.id > prev.id) latestByName.set(job.name, job)
        }
        const latestJobs = [...latestByName.values()]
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
        if (ops) {
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher(watcher)
        }
        watchers.push(watcher)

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
        const jobs = await forge.listJobs(repo.path, pipe.id).catch(() => [])
        const wanted = item.jobName ?? item.targetEnvironment ?? ''
        const targetJob = jobs.find(
          (j) =>
            j.name === wanted ||
            (wanted.length > 0 && matchesAnyGlob(j.name, [wanted, `*${wanted}*`])),
        )
        const playedIds: number[] = []
        let actionText = `<${pipe.webUrl}|Pipeline #${pipe.id}>`
        if (targetJob && targetJob.status === 'manual' && forge.playJob) {
          // oxlint-disable-next-line no-await-in-loop
          const played = await forge.playJob(repo.path, targetJob.id)
          playedIds.push(played.id)
          actionText = `Triggered \`${played.name}\` (<${played.webUrl}|job #${played.id}>) in <${pipe.webUrl}|Pipeline #${pipe.id}>`
        } else if (targetJob) {
          actionText = `Watching \`${targetJob.name}\` (${targetJob.status}) in <${pipe.webUrl}|Pipeline #${pipe.id}>`
        }
        lines.push(`• *${repo.path}*: ${actionText}`)

        const preReported: Record<string, string> = {}
        for (const job of jobs) {
          if (targetJob && job.id === targetJob.id) continue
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
        if (ops) {
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher(watcher)
        }
        watchers.push(watcher)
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
      if (!only.statusMessageTs) {
        await ops.putWatcher({ ...only, statusMessageTs: posted.ts })
      }
    }
  }

  return { lines, watchers, errors }
}
