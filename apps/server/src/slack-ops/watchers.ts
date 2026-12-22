import { redactText } from '@holtkeeper/agent'
import type { SlackOpsWatcherRecord } from '@holtkeeper/store'
import { z } from 'zod'

import { type ServerDeps, parseRepo } from '../context.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { slackClientsFor } from './executor.ts'
import { DEFAULT_NOTABLE_PATTERNS, matchesAnyGlob } from './inspector.ts'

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
    ref: z.string().optional(),
    sha: z.string().optional(),
    targetEnvironment: z.string().optional(),
    jobName: z.string().optional(),
    pipelineId: z.number().optional(),
    pipelineUrl: z.string().optional(),
    playedJobIds: z.array(z.number()).default([]),
    notableReported: z.record(z.string(), z.string()).default({}),
    notablePatterns: z.array(z.string()).default([]),
    nextVersion: z.string().optional(),
    bump: z.string().optional(),
    tag: z.string().optional(),
  })
  .passthrough()

const jobMatchesTarget = (
  jobName: string,
  targetEnvironment?: string,
  explicitJob?: string,
): boolean => {
  if (explicitJob) {
    return jobName === explicitJob || matchesAnyGlob(jobName, [explicitJob])
  }
  if (!targetEnvironment) return false
  const env = targetEnvironment.trim().toLowerCase()
  return matchesAnyGlob(jobName, [`*deploy*${env}*`, `*${env}*deploy*`, env, `*${env}*`])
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

  let advanced = 0
  const now = deps.now().toISOString()

  for (const watcher of active) {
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
          const ref = target.targetBranch ?? mr.targetBranch
          // oxlint-disable-next-line no-await-in-loop
          await clients.poster.post({
            channel: watcher.channelId,
            threadTs: watcher.threadTs,
            text: `✅ *${repo.path}*: <${mr.webUrl}|!${mr.id}> merged into \`${ref}\`. Waiting for pipeline rollout…`,
          })
          const nextWatcher: SlackOpsWatcherRecord = {
            ...watcher,
            kind: 'branch-pipeline',
            target: {
              ...target,
              ref,
              pipelineId: undefined,
              notableReported: {},
            },
            updatedAt: now,
          }
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher(nextWatcher)
          advanced += 1
          continue
        }
        if (mr.state === 'closed') {
          // oxlint-disable-next-line no-await-in-loop
          await clients.poster.post({
            channel: watcher.channelId,
            threadTs: watcher.threadTs,
            text: `⛔ *${repo.path}*: <${mr.webUrl}|!${mr.id}> was closed without merging.`,
          })
          // oxlint-disable-next-line no-await-in-loop
          await ops.putWatcher({ ...watcher, status: 'canceled', updatedAt: now, finishedAt: now })
          advanced += 1
          continue
        }
        if (target.autoMerge && !target.autoMergeArmed && forge.setMergeRequestAutoMerge) {
          // oxlint-disable-next-line no-await-in-loop
          const res = await forge.setMergeRequestAutoMerge(repo.path, mr.id, {
            ...(mr.headSha ? { sha: mr.headSha } : {}),
            squash: target.squash ?? false,
          })
          if (res.state === 'auto-merge-armed') {
            target.autoMergeArmed = true
            // oxlint-disable-next-line no-await-in-loop
            await ops.putWatcher({ ...watcher, target, updatedAt: now })
            advanced += 1
          } else if (res.state === 'blocked' && !target.blockedNotified) {
            target.blockedNotified = true
            // oxlint-disable-next-line no-await-in-loop
            await clients.poster.post({
              channel: watcher.channelId,
              threadTs: watcher.threadTs,
              text: `⚠️ *${repo.path}*: Auto-merge on <${mr.webUrl}|!${mr.id}> is blocked (${res.reason ?? 'needs attention'}).`,
            })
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
      const jobs = await forge.listJobs(repo.path, pipe.id).catch(() => [])
      let dirty = false
      const playedSet = new Set(target.playedJobIds)
      const notices: string[] = []

      if (
        watcher.kind === 'tag-deploy' &&
        (target.targetEnvironment || target.jobName) &&
        forge.playJob
      ) {
        const deployJob = jobs.find((j) =>
          jobMatchesTarget(j.name, target.targetEnvironment, target.jobName),
        )
        if (deployJob && deployJob.status === 'manual' && !playedSet.has(deployJob.id)) {
          // oxlint-disable-next-line no-await-in-loop
          const played = await forge.playJob(repo.path, deployJob.id)
          playedSet.add(played.id)
          target.playedJobIds = [...playedSet]
          dirty = true
          notices.push(
            `🚀 *${repo.path}*: Started deploy job \`${played.name}\` (<${played.webUrl}|job #${played.id}>) on \`${ref}\`.`,
          )
        }
      }

      for (const job of jobs) {
        if (!matchesAnyGlob(job.name, notablePatterns)) continue
        if (job.status !== 'success' && job.status !== 'failed') continue
        const prev = target.notableReported[job.name]
        if (prev === job.status) continue
        target.notableReported = { ...target.notableReported, [job.name]: job.status }
        dirty = true
        if (job.status === 'success') {
          notices.push(
            `🧹 *${repo.path}*: Step \`${job.name}\` succeeded (<${job.webUrl}|job #${job.id}>).`,
          )
        } else {
          const rawTail = forge.getJobLogTail
            ? // oxlint-disable-next-line no-await-in-loop
              await forge.getJobLogTail(repo.path, job.id, 600).catch(() => undefined)
            : undefined
          const tail = rawTail ? redactText(rawTail) : undefined
          notices.push(
            `⚠️ *${repo.path}*: Step \`${job.name}\` failed (<${job.webUrl}|job #${job.id}>).${tail ? `\n\`\`\`\n${tail}\n\`\`\`` : ''}`,
          )
        }
      }

      for (const text of notices) {
        // oxlint-disable-next-line no-await-in-loop
        await clients.poster.post({
          channel: watcher.channelId,
          threadTs: watcher.threadTs,
          text,
        })
      }

      const terminalPipe =
        pipe.status === 'success' || pipe.status === 'failed' || pipe.status === 'canceled'
      const watchedDeployJob =
        watcher.kind === 'tag-deploy' && (target.targetEnvironment || target.jobName)
          ? jobs.find((j) => jobMatchesTarget(j.name, target.targetEnvironment, target.jobName))
          : undefined
      const waitingOnManualDeploy =
        watchedDeployJob !== undefined &&
        (watchedDeployJob.status === 'pending' ||
          watchedDeployJob.status === 'running' ||
          watchedDeployJob.status === 'manual')

      if (terminalPipe && !waitingOnManualDeploy) {
        const icon = pipe.status === 'success' ? '✅' : pipe.status === 'failed' ? '❌' : '⛔'
        const versionHint =
          watcher.kind === 'branch-pipeline' && target.nextVersion
            ? ` Next suggested version: \`${target.tag ?? target.nextVersion}\` (${target.bump ?? 'patch'}). Reply to tag and promote.`
            : ''
        // oxlint-disable-next-line no-await-in-loop
        await clients.poster.post({
          channel: watcher.channelId,
          threadTs: watcher.threadTs,
          text: `${icon} *${repo.path}*: Pipeline <${pipe.webUrl}|#${pipe.id}> on \`${ref}\` finished with *${pipe.status}*.${versionHint}`,
        })
        // oxlint-disable-next-line no-await-in-loop
        await ops.putWatcher({
          ...watcher,
          status: pipe.status === 'success' ? 'done' : 'failed',
          target,
          updatedAt: now,
          finishedAt: now,
        })
        advanced += 1
      } else if (dirty) {
        // oxlint-disable-next-line no-await-in-loop
        await ops.putWatcher({ ...watcher, target, updatedAt: now })
        advanced += 1
      }
    } catch (error) {
      await ops.putWatcher({
        ...watcher,
        error: error instanceof Error ? error.message : String(error),
        updatedAt: now,
      })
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
