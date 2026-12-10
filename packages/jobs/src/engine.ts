import { resolve } from 'node:path'

import type { AnyAnalyzer } from '@holtkeeper/analyzer'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { CommandRunner } from '@holtkeeper/exec'
import type { AnalysisRecord, Job, Store } from '@holtkeeper/store'

import {
  type AgentFor,
  type ContextFactoryOptions,
  type ContextFor,
  type GitKeyFor,
  createContextFactory,
} from './context.ts'
import type { ToolchainFor } from './execution.ts'
import { type ResolveRepos, fleetRepositories } from './repos.ts'
import { type Scheduler, type SchedulerOptions, createScheduler } from './scheduler.ts'
import { type Worker, type WorkerOptions, createWorker } from './worker.ts'

export interface JobEngineOptions {
  /** Must have a `jobs` section. */
  config: HoltkeeperConfig
  store: Store
  analyzers: AnyAnalyzer[]
  agentFor?: AgentFor
  runner?: CommandRunner
  resolveRepos?: ResolveRepos
  /** Replaces the default checkout-forge-agent-history context. */
  contextFor?: ContextFor
  /** The SSH key of each forge, for checkouts; see `ContextFactoryOptions.gitKeyFor`. */
  gitKeyFor?: GitKeyFor
  /** Repositories nothing may be pushed to; see `ContextFactoryOptions.readOnly`. */
  readOnly?: ContextFactoryOptions['readOnly']
  /** Scoped `toolchain` setting per repository, for `jobs.execution` modes `mise` and `container`. */
  toolchainFor?: ToolchainFor
  /** Variables for job commands behind an egress proxy; see `ContextFactoryOptions.egressEnv`. */
  egressEnv?: ContextFactoryOptions['egressEnv']
  /** Variables for every job command, with or without a proxy; see `ContextFactoryOptions.jobEnv`. */
  jobEnv?: ContextFactoryOptions['jobEnv']
  /** Scoped `analyzers.<kind>` setting for a job; see `WorkerOptions.settingOptions`. */
  settingOptions?: WorkerOptions['settingOptions']
  /** Repositories a schedule leaves out of an analyzer; see `SchedulerOptions.skip`. */
  skip?: SchedulerOptions['skip']
  /** Whether a claimed job may start now; see `WorkerOptions.admission`. */
  admission?: WorkerOptions['admission']
  /** Why a claimed job must not run anymore; see `WorkerOptions.cancelReason`. */
  cancelReason?: WorkerOptions['cancelReason']
  /** Stores the artifacts of runs; see `WorkerOptions.persistArtifacts`. */
  persistArtifacts?: WorkerOptions['persistArtifacts']
  /** Where attempt logs are stored; see `WorkerOptions.logs`. */
  logs?: WorkerOptions['logs']
  /** Cache shared between runs; see `ContextFactoryOptions.cache`. */
  cache?: ContextFactoryOptions['cache']
  /** Overrides for this process's worker, e.g. from `serve --concurrency` / `--claim-delay`. */
  worker?: Pick<WorkerOptions, 'concurrency' | 'claimDelayMs' | 'maxJobs' | 'workerId'>
  now?: () => Date
  onFinished?: (job: Job, record?: AnalysisRecord) => void | Promise<void>
  /** See `WorkerOptions.onCanceled`. */
  onCanceled?: (job: Job) => void | Promise<void>
  /** See `WorkerOptions.onProgress`. */
  onProgress?: WorkerOptions['onProgress']
  log?: (line: string) => void
}

/** Scheduler and worker built from `config.jobs`, started and stopped together. */
export interface JobEngine {
  scheduler: Scheduler
  worker: Worker
  start(): Promise<void>
  stop(): Promise<void>
}

/** Wires a scheduler and a worker from `config.jobs`; throws when a schedule is invalid. */
export function createJobEngine(options: JobEngineOptions): JobEngine {
  const { config, store, analyzers } = options
  const jobs = config.jobs
  const resolveRepos = options.resolveRepos ?? fleetRepositories(config)
  const shared = {
    ...(options.now && { now: options.now }),
    ...(options.log && { log: options.log }),
  }

  const scheduler = createScheduler({
    config,
    store,
    analyzers,
    resolveRepos,
    ...(options.skip && { skip: options.skip }),
    ...shared,
  })
  const worker = createWorker({
    store,
    analyzers,
    contextFor:
      options.contextFor ??
      createContextFactory({
        config,
        store,
        cacheDir: resolve(jobs.cacheDir),
        resolveRepos,
        ...(options.runner && { runner: options.runner }),
        ...(options.agentFor && { agentFor: options.agentFor }),
        ...(options.toolchainFor && { toolchainFor: options.toolchainFor }),
        ...(options.egressEnv && { egressEnv: options.egressEnv }),
        ...(options.jobEnv && { jobEnv: options.jobEnv }),
        ...(options.gitKeyFor && { gitKeyFor: options.gitKeyFor }),
        ...(options.readOnly && { readOnly: options.readOnly }),
        ...(options.cache && { cache: options.cache }),
      }),
    concurrency: jobs.concurrency,
    ...(jobs.prioritySlots !== undefined && { prioritySlots: jobs.prioritySlots }),
    timeoutMs: jobs.timeoutMinutes * 60_000,
    ...(options.onFinished && { onFinished: options.onFinished }),
    ...(options.onCanceled && { onCanceled: options.onCanceled }),
    ...(options.onProgress && { onProgress: options.onProgress }),
    ...(options.settingOptions && { settingOptions: options.settingOptions }),
    ...(options.admission && { admission: options.admission }),
    ...(options.cancelReason && { cancelReason: options.cancelReason }),
    ...(options.persistArtifacts && { persistArtifacts: options.persistArtifacts }),
    ...(options.logs && { logs: options.logs }),
    ...(store.kv && { registry: store.kv }),
    ...options.worker,
    ...shared,
  })

  return {
    scheduler,
    worker,
    async start() {
      scheduler.start()
      await worker.start()
    },
    async stop() {
      scheduler.stop()
      await worker.stop()
    },
  }
}
