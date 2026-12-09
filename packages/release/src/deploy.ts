import type { Deployment, GitForge, Job, JobRun, RepoRef } from '@holtkeeper/forge'

import type { ReleaseEnvironment, ReleaseSettings } from './settings.ts'
import type {
  DeployAttempt,
  DeployState,
  DeployStatus,
  EnvironmentState,
  EnvironmentSummary,
  PipelineState,
} from './types.ts'
import { versionOfTag } from './version.ts'

type JobLike = Job &
  Partial<Pick<JobRun, 'retried' | 'startedAt' | 'finishedAt' | 'durationSeconds'>>

/** Whether a job deploys `environment`: its `job` glob, else its name. */
export const deploysTo = (environment: ReleaseEnvironment, job: Pick<Job, 'name'>) => {
  const pattern = environment.job ?? environment.name
  return job.name === pattern || new Bun.Glob(pattern).match(job.name)
}

const statusOf = (job: JobLike): DeployStatus => {
  switch (job.status) {
    case 'manual':
      return 'ready'
    case 'pending':
      return 'pending'
    case 'running':
      return 'running'
    case 'success':
      return 'success'
    case 'failed':
      return 'failed'
    case 'canceled':
      return 'canceled'
    case 'skipped':
      return 'skipped'
    default:
      return 'pending'
  }
}

const attemptOf = (job: JobLike): DeployAttempt => ({
  jobId: job.id,
  status: job.status,
  webUrl: job.webUrl,
  ...(job.startedAt ? { startedAt: job.startedAt } : {}),
  ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
  ...(job.durationSeconds !== undefined ? { durationSeconds: job.durationSeconds } : {}),
})

/**
 * Where each configured environment stands for a version: from the jobs of the tag pipeline
 * (retried attempts included when the forge lists them) and, when given, what the forge reports
 * deployed there.
 */
export function deployState(
  settings: ReleaseSettings,
  tag: string,
  pipeline: PipelineState | undefined,
  jobs: readonly JobLike[],
  current: ReadonlyMap<string, Deployment> = new Map(),
): DeployState {
  const environments: EnvironmentState[] = settings.deploy.environments.map((environment) => {
    const attempts = jobs
      .filter((job) => deploysTo(environment, job))
      .toSorted((a, b) => b.id - a.id)
    const latest = attempts.find((job) => !job.retried) ?? attempts[0]
    const deployed = current.get(environment.name)
    return {
      name: environment.name,
      ...(environment.job ? { job: environment.job } : {}),
      status: !pipeline ? 'no-pipeline' : latest ? statusOf(latest) : 'missing',
      attempts: attempts.map(attemptOf),
      ...(deployed
        ? {
            current: {
              ref: deployed.ref,
              sha: deployed.sha,
              status: deployed.status,
              ...((deployed.finishedAt ?? deployed.createdAt)
                ? { at: deployed.finishedAt ?? deployed.createdAt }
                : {}),
            },
          }
        : {}),
    }
  })
  return { tag, ...(pipeline ? { pipeline } : {}), environments }
}

/**
 * One summary per configured environment, in order: the version the forge reports deployed
 * there, else the latest version once its deploy succeeded; the status of the latest version's
 * deploy job there and when it last moved. Without a deploy state every environment is
 * `no-pipeline`.
 */
export function environmentSummaries(
  settings: ReleaseSettings,
  deploy: DeployState | undefined,
): EnvironmentSummary[] {
  return settings.deploy.environments.map((configured) => {
    const environment = deploy?.environments.find((env) => env.name === configured.name)
    if (!deploy || !environment) return { name: configured.name, status: 'no-pipeline' }
    const attempt = environment.attempts[0]
    const tag =
      environment.current?.ref ?? (environment.status === 'success' ? deploy.tag : undefined)
    const version = tag ? versionOfTag(settings.version.tagFormat, tag) : undefined
    const at = environment.current?.at ?? attempt?.finishedAt ?? attempt?.startedAt
    return {
      name: environment.name,
      ...(tag ? { tag } : {}),
      ...(version ? { version } : {}),
      status: environment.status,
      ...(at ? { at } : {}),
    }
  })
}

/** Reads the deploy state of `tag` from its newest pipeline. */
export async function readDeployState(
  forge: GitForge,
  repo: RepoRef,
  settings: ReleaseSettings,
  tag: string,
): Promise<DeployState> {
  const pipeline = (await forge.listPipelines(repo.path, { ref: tag }))[0]
  const state = pipeline
    ? { id: pipeline.id, status: pipeline.status, sha: pipeline.sha, webUrl: pipeline.webUrl }
    : undefined
  const jobs: JobLike[] = !pipeline
    ? []
    : forge.listJobRuns
      ? await forge.listJobRuns(repo.path, pipeline.id)
      : await forge.listJobs(repo.path, pipeline.id)
  const current = new Map<string, Deployment>()
  if (forge.listDeployments)
    await Promise.all(
      settings.deploy.environments.map(async (environment) => {
        const [latest] = await forge.listDeployments!(repo.path, {
          environment: environment.name,
          limit: 1,
        }).catch(() => [])
        if (latest) current.set(environment.name, latest)
      }),
    )
  return deployState(settings, tag, state, jobs, current)
}
