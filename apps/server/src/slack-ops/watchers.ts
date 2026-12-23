import { redactText } from '@holtkeeper/agent'
import type { Job } from '@holtkeeper/forge'
import { releaseSettings } from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'
import type { SlackOpsWatcherRecord } from '@holtkeeper/store'
import { z } from 'zod'

import { type ServerDeps, parseRepo } from '../context.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { slackConnection } from '../slack/connection.ts'
import { slackEmojiCatalog } from '../slack/emoji.ts'
import {
  normalizeEnvToken,
  notableJobMatchesEnvironment,
  selectTargetDeployJobs,
} from './deploy-jobs.ts'
import { resolveApprovalMentions, slackClientsFor } from './executor.ts'
import { DEFAULT_NOTABLE_PATTERNS, matchesAnyGlob } from './inspector.ts'
import { postMergedReleaseCardIfNeeded } from './release-card.ts'

const WATCHER_POLL_MS = 30_000

const watcherTargetSchema = z
  .object({
    mergeRequest: z.number().optional(),
    mrUrl: z.string().optional(),
    sourceBranch: z.string().optional(),
    targetBranch: z.string().optional(),
    squash: z.boolean().optional(),
    autoMerge: z.boolean().optional(),
    autoMergeArmed: z.boolean().optional(),
    blockedNotified: z.boolean().optional(),
    reportedBlockers: z.array(z.string()).default([]),
    ref: z.string().optional(),
    sha: z.string().optional(),
    targetEnvironment: z.string().optional(),
    jobName: z.string().optional(),
    pipelineId: z.number().optional(),
    pipelineUrl: z.string().optional(),
    playedJobIds: z.array(z.number()).default([]),
    notableReported: z.record(z.string(), z.string()).default({}),
    notablePatterns: z.array(z.string()).default([]),
    currentVersion: z.string().optional(),
    nextVersion: z.string().optional(),
    bump: z.string().optional(),
    tag: z.string().optional(),
    lastStatusText: z.string().optional(),
    tasks: z
      .array(
        z.object({
          key: z.string(),
          title: z.string().optional(),
          url: z.string().optional(),
        }),
      )
      .default([]),
  })
  .passthrough()

interface StatusEmojiSet {
  running: string
  done: string
  warning: string
  failed: string
  paused: string
}

const jobEmoji = (em: StatusEmojiSet, status: Job['status']): string => {
  if (status === 'running' || status === 'pending') return em.running
  if (status === 'success') return em.done
  if (status === 'failed') return em.failed
  return em.paused
}

const formatTasksLine = (
  tasks: readonly { key: string; title?: string | undefined; url?: string | undefined }[],
): string | undefined => {
  if (!tasks.length) return undefined
  const items = tasks
    .slice(0, 10)
    .map((t) => (t.url ? `<${t.url}|${t.key}>` : `\`${t.key}\``))
    .join(', ')
  return `• Tasks: ${items}${tasks.length > 10 ? ` (+${tasks.length - 10} more)` : ''}`
}

const renderWatcherStatus = (options: {
  em: StatusEmojiSet
  repoPath: string
  ref: string
  targetEnvironment?: string | undefined
  pipelineId: number
  pipelineUrl: string
  headerEmoji: string
  stateLabel: string
  deployJobs: readonly Job[]
  notableJobs: readonly Job[]
  tasks: readonly { key: string; title?: string | undefined; url?: string | undefined }[]
}): string => {
  const {
    em,
    repoPath,
    ref,
    targetEnvironment,
    pipelineId,
    pipelineUrl,
    headerEmoji,
    stateLabel,
    deployJobs,
    notableJobs,
    tasks,
  } = options
  const lines = [
    `${headerEmoji} *${repoPath}* · \`${ref}\`${targetEnvironment ? ` → *${targetEnvironment}*` : ''} · <${pipelineUrl}|Pipeline #${pipelineId}> (${stateLabel})`,
  ]
  const shown = new Set<number>()
  for (const deployJob of deployJobs) {
    shown.add(deployJob.id)
    lines.push(
      `${jobEmoji(em, deployJob.status)} \`${deployJob.name}\` (<${deployJob.webUrl}|#${deployJob.id}>) — ${deployJob.status}`,
    )
  }
  for (const job of notableJobs) {
    if (shown.has(job.id)) continue
    lines.push(
      `${jobEmoji(em, job.status)} \`${job.name}\` (<${job.webUrl}|#${job.id}>) — ${job.status}`,
    )
  }
  const tasksLine = formatTasksLine(tasks)
  if (tasksLine) lines.push(tasksLine)
  return lines.join('\n')
}

const inFlightWatcherLocks = new WeakMap<object, Set<string>>()

const lockSetFor = (key: object): Set<string> => {
  let set = inFlightWatcherLocks.get(key)
  if (!set) {
    set = new Set<string>()
    inFlightWatcherLocks.set(key, set)
  }
  return set
}

export async function advanceSlackWatchers(
  deps: ServerDeps,
  filter?: { repo?: string },
): Promise<{ checked: number; advanced: number }> {
  const ops = deps.store.slackOps
  if (!ops) return { checked: 0, advanced: 0 }
  const active = await ops.listWatchers({
    status: 'active',
    ...(filter?.repo ? { repo: filter.repo } : {}),
    limit: 100,
  })
  if (!active.length) return { checked: 0, advanced: 0 }
  const clients = await slackClientsFor(deps)
  if (!clients) return { checked: active.length, advanced: 0 }

  const conn = await slackConnection(deps)
  const rawEmoji = conn
    ? await slackEmojiCatalog({ store: deps.store, now: deps.now }).textEmoji(conn)
    : undefined
  const em: StatusEmojiSet = {
    running: `:${rawEmoji?.reviewing ?? 'eyes'}:`,
    done: `:${rawEmoji?.clean ?? 'large_green_circle'}:`,
    warning: `:${rawEmoji?.minor ?? 'large_orange_circle'}:`,
    failed: `:${rawEmoji?.changes ?? 'red_circle'}:`,
    paused: `:${rawEmoji?.skipped ?? 'white_circle'}:`,
  }

  let advanced = 0
  const now = deps.now().toISOString()
  const locks = lockSetFor(ops)
  const releaseEntries = await deps.store.settings.list('releases').catch(() => [])

  for (const candidate of active) {
    if (locks.has(candidate.id)) continue
    locks.add(candidate.id)
    try {
      // oxlint-disable-next-line no-await-in-loop -- per-watcher serialized state reload
      const watcher = (await ops.getWatcher(candidate.id)) ?? candidate
      if (watcher.status !== 'active') continue

      const repo = parseRepo(watcher.repo)
      const forge = repo && deps.config.forges[repo.forge]?.create()
      if (!repo || !forge) continue
      const parsedTarget = watcherTargetSchema.safeParse(watcher.target)
      if (!parsedTarget.success) continue
      const target = { ...parsedTarget.data }
      const notablePatterns = target.notablePatterns.length
        ? target.notablePatterns
        : DEFAULT_NOTABLE_PATTERNS

      try {
        if (watcher.kind === 'mr-merge' && target.mergeRequest && forge.getMergeRequest) {
          // oxlint-disable-next-line no-await-in-loop
          const mr = await forge.getMergeRequest(repo.path, target.mergeRequest)
          if (mr.state === 'merged') {
            // oxlint-disable-next-line no-await-in-loop
            const latestBeforePost = await ops.getWatcher(watcher.id)
            if (latestBeforePost && latestBeforePost.status !== 'active') continue
            const ref = target.targetBranch ?? mr.targetBranch
            const nextWatcher: SlackOpsWatcherRecord = {
              ...watcher,
              kind: 'branch-pipeline',
              target: {
                ...target,
                ref,
                pipelineId: undefined,
                notableReported: {},
                lastStatusText: undefined,
              },
              updatedAt: now,
            }
            // oxlint-disable-next-line no-await-in-loop
            await ops.putWatcher(nextWatcher)
            // oxlint-disable-next-line no-await-in-loop
            await clients.poster.post({
              channel: watcher.channelId,
              threadTs: watcher.threadTs,
              text: `${em.done} *${repo.path}*: <${mr.webUrl}|!${mr.id}> merged into \`${ref}\`. Waiting for pipeline rollout…`,
            })
            // oxlint-disable-next-line no-await-in-loop
            const channelCfg = await ops.getChannel(watcher.channelId).catch(() => undefined)
            const bump =
              target.bump === 'major' || target.bump === 'minor' || target.bump === 'patch'
                ? target.bump
                : undefined
            // oxlint-disable-next-line no-await-in-loop
            await postMergedReleaseCardIfNeeded(deps, {
              forge,
              repo,
              channelId: watcher.channelId,
              poster: clients.poster,
              directory: clients.directory,
              targetBranch: ref,
              mergeRequestId: mr.id,
              mergeRequestUrl: mr.webUrl,
              currentVersion: target.currentVersion,
              nextVersion: target.nextVersion,
              bump,
              tag: target.tag,
              tasks: target.tasks,
              channelLanguage: channelCfg?.language,
            }).catch(() => false)
            advanced += 1
            continue
          }
          if (mr.state === 'closed') {
            // oxlint-disable-next-line no-await-in-loop
            const latestBeforePost = await ops.getWatcher(watcher.id)
            if (latestBeforePost && latestBeforePost.status !== 'active') continue
            // oxlint-disable-next-line no-await-in-loop
            await ops.putWatcher({
              ...watcher,
              status: 'canceled',
              updatedAt: now,
              finishedAt: now,
            })
            // oxlint-disable-next-line no-await-in-loop
            await clients.poster.post({
              channel: watcher.channelId,
              threadTs: watcher.threadTs,
              text: `${em.paused} *${repo.path}*: <${mr.webUrl}|!${mr.id}> was closed without merging.`,
            })
            advanced += 1
            continue
          }
          if (target.autoMerge && !target.autoMergeArmed && forge.setMergeRequestAutoMerge) {
            // oxlint-disable-next-line no-await-in-loop
            const res = await forge.setMergeRequestAutoMerge(repo.path, mr.id, {
              ...(mr.headSha ? { sha: mr.headSha } : {}),
              squash: target.squash ?? false,
            })
            const blockers = res.blockers?.length
              ? res.blockers
              : res.state === 'blocked' && res.reason
                ? [res.reason]
                : []
            const newBlockers = blockers.filter((b) => !target.reportedBlockers.includes(b))
            let changed = false
            if (res.state === 'auto-merge-armed') {
              target.autoMergeArmed = true
              changed = true
            }
            if (newBlockers.length > 0) {
              const needsApproval = newBlockers.some((b) => b.includes('approval'))
              const channel = needsApproval
                ? // oxlint-disable-next-line no-await-in-loop
                  await ops.getChannel(watcher.channelId)
                : undefined
              const mentions = needsApproval
                ? // oxlint-disable-next-line no-await-in-loop
                  await resolveApprovalMentions(channel?.playbook ?? '', clients.directory, {
                    deps,
                    channelId: watcher.channelId,
                  })
                : []
              const mentionPrefix = mentions.length ? `${mentions.join(' ')} — ` : ''
              // oxlint-disable-next-line no-await-in-loop
              await clients.poster.post({
                channel: watcher.channelId,
                threadTs: watcher.threadTs,
                text: `${em.warning} *${repo.path}*: ${mentionPrefix}<${mr.webUrl}|!${mr.id}> needs action before auto-merge: ${newBlockers.join('; ')}.`,
              })
              target.reportedBlockers = [...target.reportedBlockers, ...newBlockers]
              if (res.state === 'blocked') target.blockedNotified = true
              changed = true
            }
            if (changed) {
              // oxlint-disable-next-line no-await-in-loop
              await ops.putWatcher({ ...watcher, target, updatedAt: now })
              advanced += 1
            }
          }
          continue
        }

        const ref = target.ref ?? target.targetBranch
        if (!ref) continue
        // oxlint-disable-next-line no-await-in-loop
        const pipelines = await forge.listPipelines(repo.path, { ref }).catch(() => [])
        const pipe =
          (target.pipelineId ? pipelines.find((p) => p.id === target.pipelineId) : undefined) ??
          pipelines[0]
        if (!pipe) continue
        target.pipelineId = pipe.id
        target.pipelineUrl = pipe.webUrl

        // oxlint-disable-next-line no-await-in-loop
        const rawJobs = await forge.listJobs(repo.path, pipe.id).catch(() => [])
        const latestByName = new Map<string, (typeof rawJobs)[number]>()
        for (const job of rawJobs) {
          const prev = latestByName.get(job.name)
          if (!prev || job.id > prev.id) latestByName.set(job.name, job)
        }
        const jobs = [...latestByName.values()].toSorted((a, b) => a.id - b.id)
        let dirty = false
        let statusMessageTs = watcher.statusMessageTs
        const playedSet = new Set(target.playedJobIds)
        const failureNotices: string[] = []

        const repoSettings = releaseSettings(
          resolveSetting(releaseEntries, 'releases', repo)?.value,
        )
        const configuredEnvJob = target.targetEnvironment
          ? repoSettings.deploy.environments.find(
              (e) =>
                normalizeEnvToken(e.name) === normalizeEnvToken(target.targetEnvironment ?? ''),
            )?.job
          : undefined

        const hasDeployTarget =
          watcher.kind === 'tag-deploy' && Boolean(target.targetEnvironment || target.jobName)
        const watchedDeployJobs = hasDeployTarget
          ? selectTargetDeployJobs(jobs, {
              targetEnvironment: target.targetEnvironment,
              jobName: target.jobName,
              configuredEnvJob,
            })
          : []

        if (hasDeployTarget && forge.playJob) {
          for (const deployJob of watchedDeployJobs) {
            if (deployJob.status === 'manual' && !playedSet.has(deployJob.id)) {
              // oxlint-disable-next-line no-await-in-loop -- sequential manual deploy play
              const played = await forge.playJob(repo.path, deployJob.id)
              playedSet.add(played.id)
              target.playedJobIds = [...playedSet]
              deployJob.status = played.status
              dirty = true
            }
          }
        }

        const relevantNotable = jobs.filter(
          (job) =>
            matchesAnyGlob(job.name, notablePatterns) &&
            notableJobMatchesEnvironment(job.name, target.targetEnvironment),
        )

        for (const job of relevantNotable) {
          if (job.status !== 'success' && job.status !== 'failed') continue
          const prev = target.notableReported[job.name]
          if (prev === job.status) continue
          target.notableReported = { ...target.notableReported, [job.name]: job.status }
          dirty = true
          if (job.status === 'failed') {
            const rawTail = forge.getJobLogTail
              ? // oxlint-disable-next-line no-await-in-loop
                await forge.getJobLogTail(repo.path, job.id, 600).catch(() => undefined)
              : undefined
            const tail = rawTail ? redactText(rawTail) : undefined
            failureNotices.push(
              `${em.failed} *${repo.path}*: Step \`${job.name}\` failed (<${job.webUrl}|job #${job.id}>).${tail ? `\n\`\`\`\n${tail}\n\`\`\`` : ''}`,
            )
          }
        }

        const terminalPipe =
          pipe.status === 'success' || pipe.status === 'failed' || pipe.status === 'canceled'
        const waitingOnManualDeploy = watchedDeployJobs.some(
          (j) => j.status === 'pending' || j.status === 'running' || j.status === 'manual',
        )
        const deployTerminal =
          watchedDeployJobs.length > 0 &&
          watchedDeployJobs.every(
            (j) =>
              j.status === 'success' ||
              j.status === 'failed' ||
              j.status === 'canceled' ||
              j.status === 'skipped',
          ) &&
          watchedDeployJobs.some((j) => j.status !== 'skipped')
        const anyDeployFailed = watchedDeployJobs.some((j) => j.status === 'failed')
        const allDeployCanceled =
          watchedDeployJobs.length > 0 && watchedDeployJobs.every((j) => j.status === 'canceled')
        const allDeploySucceeded =
          watchedDeployJobs.length > 0 && watchedDeployJobs.every((j) => j.status === 'success')

        const missingDeployTarget =
          hasDeployTarget &&
          watchedDeployJobs.length === 0 &&
          jobs.length > 0 &&
          (terminalPipe || pipe.status === 'manual') &&
          !jobs.some((j) => j.status === 'running' || j.status === 'pending')

        const notableInFlight =
          anyDeployFailed || allDeployCanceled
            ? relevantNotable.some((j) => j.status === 'running')
            : relevantNotable.some((j) => j.status === 'running' || j.status === 'pending')

        const finished =
          missingDeployTarget ||
          (terminalPipe &&
            !waitingOnManualDeploy &&
            (!hasDeployTarget || watchedDeployJobs.length > 0)) ||
          (deployTerminal && !notableInFlight)

        const failedNotable = relevantNotable.filter((j) => j.status === 'failed').length
        const succeededNotable = relevantNotable.filter((j) => j.status === 'success').length
        const outcome: 'success' | 'failed' | 'canceled' = missingDeployTarget
          ? 'failed'
          : watchedDeployJobs.length > 0
            ? allDeployCanceled
              ? 'canceled'
              : allDeploySucceeded && failedNotable === 0
                ? 'success'
                : 'failed'
            : pipe.status === 'success'
              ? 'success'
              : pipe.status === 'canceled'
                ? 'canceled'
                : 'failed'

        const waitingOnManualClick = watchedDeployJobs.some((j) => j.status === 'manual')
        const waitingOnUpstreamBuild =
          !finished &&
          watchedDeployJobs.length > 0 &&
          watchedDeployJobs.every((j) => j.status === 'pending' && !playedSet.has(j.id))

        const headerEmoji = finished
          ? outcome === 'success'
            ? em.done
            : outcome === 'canceled'
              ? em.paused
              : allDeploySucceeded && failedNotable > 0
                ? em.warning
                : em.failed
          : waitingOnManualClick
            ? em.paused
            : em.running

        const stateLabel = finished
          ? outcome === 'success'
            ? 'completed'
            : outcome
          : waitingOnManualClick
            ? 'paused — waiting for manual job'
            : waitingOnUpstreamBuild
              ? 'waiting for build before deploy'
              : 'in progress'

        const statusText = renderWatcherStatus({
          em,
          repoPath: repo.path,
          ref,
          targetEnvironment: target.targetEnvironment,
          pipelineId: pipe.id,
          pipelineUrl: pipe.webUrl,
          headerEmoji,
          stateLabel,
          deployJobs: watchedDeployJobs,
          notableJobs: relevantNotable,
          tasks: target.tasks,
        })

        // oxlint-disable-next-line no-await-in-loop
        const latestWatcher = await ops.getWatcher(watcher.id)
        if (latestWatcher && latestWatcher.status !== 'active') continue

        if (statusText !== target.lastStatusText || finished) {
          if (statusMessageTs) {
            // oxlint-disable-next-line no-await-in-loop
            await clients.poster.update({
              channel: watcher.channelId,
              ts: statusMessageTs,
              text: statusText,
            })
          } else {
            // oxlint-disable-next-line no-await-in-loop
            const posted = await clients.poster.post({
              channel: watcher.channelId,
              threadTs: watcher.threadTs,
              text: statusText,
            })
            if (posted.ts) statusMessageTs = posted.ts
          }
          target.lastStatusText = statusText
          dirty = true
        }

        if (failureNotices.length > 0) {
          // oxlint-disable-next-line no-await-in-loop
          await clients.poster.post({
            channel: watcher.channelId,
            threadTs: watcher.threadTs,
            text: failureNotices.join('\n'),
          })
        }

        if (finished) {
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher({
            ...watcher,
            ...(statusMessageTs ? { statusMessageTs } : {}),
            status: outcome === 'success' ? 'done' : 'failed',
            target,
            updatedAt: now,
            finishedAt: now,
          })
          const icon =
            outcome === 'success'
              ? em.done
              : outcome === 'canceled'
                ? em.paused
                : allDeploySucceeded && failedNotable > 0
                  ? em.warning
                  : em.failed
          const notableSummary =
            succeededNotable + failedNotable > 0
              ? failedNotable > 0
                ? ` Notable steps: ${succeededNotable} succeeded, ${failedNotable} failed.`
                : ` Notable steps: ${succeededNotable}/${succeededNotable} succeeded.`
              : ''
          const versionHint =
            watcher.kind === 'branch-pipeline' && target.nextVersion
              ? ` Next suggested version: \`${target.tag ?? target.nextVersion}\` (${target.bump ?? 'patch'}). Reply to tag and promote.`
              : ''
          const tasksLine = outcome === 'success' ? formatTasksLine(target.tasks) : undefined
          const taskNotes = tasksLine ? `\n${tasksLine}` : ''
          const summaryText = missingDeployTarget
            ? `${em.warning} *${repo.path}*: No deploy job matching *${target.jobName ?? target.targetEnvironment ?? 'target'}* was found in <${pipe.webUrl}|Pipeline #${pipe.id}>.`
            : watcher.kind === 'tag-deploy' && target.targetEnvironment
              ? `${icon} *${repo.path}*: Deploy of \`${ref}\` to *${target.targetEnvironment}* ${outcome === 'success' ? 'completed' : `finished with *${outcome}*`} (<${pipe.webUrl}|Pipeline #${pipe.id}>).${notableSummary}${taskNotes}`
              : `${icon} *${repo.path}*: Pipeline <${pipe.webUrl}|#${pipe.id}> on \`${ref}\` finished with *${outcome}*.${versionHint}${taskNotes}`
          // oxlint-disable-next-line no-await-in-loop
          await clients.poster.post({
            channel: watcher.channelId,
            threadTs: watcher.threadTs,
            text: summaryText,
          })
          advanced += 1
        } else if (dirty) {
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher({
            ...watcher,
            ...(statusMessageTs ? { statusMessageTs } : {}),
            target,
            updatedAt: now,
          })
          advanced += 1
        }
      } catch (error) {
        // oxlint-disable-next-line no-await-in-loop
        await ops.putWatcher({
          ...watcher,
          error: error instanceof Error ? error.message : String(error),
          updatedAt: now,
        })
      }
    } finally {
      locks.delete(candidate.id)
    }
  }

  return { checked: active.length, advanced }
}

export function slackOpsDuty(deps: ServerDeps, log: (line: string) => void): LeaderDuty {
  return periodicDuty(
    'slack-ops',
    async () => {
      const result = await advanceSlackWatchers(deps)
      if (result.advanced > 0) {
        log(`slack-ops: advanced ${result.advanced} of ${result.checked} active watcher(s)`)
      }
    },
    { intervalMs: WATCHER_POLL_MS, log },
  )
}
