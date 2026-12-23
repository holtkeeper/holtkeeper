import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Principal } from '@holtkeeper/access'
import {
  type AiCatalog,
  aiProviderOptionsValidatorFor,
  modelsDevCatalog,
  withPluginCatalogs,
} from '@holtkeeper/agent'
import { builtinAnalyzers, reviewChecks } from '@holtkeeper/analyzers'
import {
  type ArtifactStore,
  type StorageProvider,
  artifactStorage,
  fsArtifactStore,
  s3ArtifactStore,
} from '@holtkeeper/artifacts'
import type { HoltkeeperFileConfig } from '@holtkeeper/core'
import {
  type TokenRotator,
  createCredentialService,
  startRotationSchedule,
} from '@holtkeeper/credentials'
import { localRunner } from '@holtkeeper/exec'
import { miseCacheStorage } from '@holtkeeper/exec-container'
import { type RepoRef, resolveSecret } from '@holtkeeper/forge'
import { gitlabTokenRotator } from '@holtkeeper/forge-gitlab'
import { validateJiraCredentialOptions } from '@holtkeeper/issues-jira'
import { createLimiter, limitsCredentialsSetting } from '@holtkeeper/limits'
import {
  type DefaultTrigger,
  liveConfig,
  retireSeededSchedules,
  seedDefaults,
} from '@holtkeeper/managed-config'
import { kvMessageStore } from '@holtkeeper/messages'
import { mergeRequestPoliciesSetting } from '@holtkeeper/mr-policies'
import { qaSettingsDefinition } from '@holtkeeper/qa'
import { releaseAnnounceDefinition, releaseSettingsDefinition } from '@holtkeeper/release'
import type { AnalysisKind } from '@holtkeeper/report'
import { createReviewAnalyzer } from '@holtkeeper/review'
import { createRuleMinerAnalyzer } from '@holtkeeper/rule-miner'
import { secretReportsDefinition } from '@holtkeeper/secret-reports'
import {
  type DefaultSetting,
  type SettingDefinition,
  builtinSettings,
  defaultSettings,
  seedDefaultSettings,
} from '@holtkeeper/settings'
import { validateSshCredentialOptions } from '@holtkeeper/ssh-keys'
import type { Job } from '@holtkeeper/store'
import { createTrackerAnalyzer, trackersSetting } from '@holtkeeper/tracker'
import { defaultPolling, pollingSetting } from '@holtkeeper/updates'
import { createUpgradeCheckAnalyzer } from '@holtkeeper/upgrade-check'
import { aesVault } from '@holtkeeper/vault'
import { securityAlertsDefinition } from '@holtkeeper/vuln-triage'
import { mirrorStorage } from '@holtkeeper/workspace'

import { accessSyncDuty } from './access-sync.ts'
import { activityServiceFor } from './activity.ts'
import { settingsAgentFor } from './agent.ts'
import { builtinAnalyses } from './analyses.ts'
import { createUsageIndex } from './api-surface/usages.ts'
import { createApp } from './app.ts'
import { effectiveApprovals } from './approvals.ts'
import { atlassianIndexDuty } from './atlassian-index/indexer.ts'
import { verifyAuditChainIfDue } from './audit-verify.ts'
import { startAuditRetention } from './audit.ts'
import { autoApproveFor, criticalVulnerabilitiesOf } from './auto-approve.ts'
import { type ServerDeps } from './context.ts'
import { startDatabaseSnapshots } from './database.ts'
import { documentSinksFor, documentSourcesFor, trackerDefinitionsFor } from './documents.ts'
import { validateEgressSecretOptions } from './egress-secrets.ts'
import { createEventDispatcher } from './events.ts'
import { figmaIndexDuty } from './figma/indexer.ts'
import { freshnessSetting, freshnessSweepSetting, startFreshness } from './freshness.ts'
import { goGuidelinesDuty, goGuidelinesSource } from './go-guidelines.ts'
import { issueTrackerFor } from './issues.ts'
import { jiraQaDuty } from './jira-qa/service.ts'
import {
  type AgentFor,
  type AnyAnalyzer,
  analyzerSettings,
  repoAnalyzersDefinition,
  executionSettings,
  startJobs,
} from './jobs.ts'
import { periodicDuty } from './leader.ts'
import { librariesSetting, noteLibraryUses, startLibraryIndex } from './libraries.ts'
import { licenseIndexDuty } from './license-index.ts'
import { limiterOptionsFor } from './limiter-state.ts'
import { serverLimits } from './limits.ts'
import { startManagedConfig } from './managed.ts'
import { noteReviewJob } from './mr-status.ts'
import { startOperations } from './operations.ts'
import { releaseAnnouncerFor } from './release-announce.ts'
import { startReleaseSweep } from './release-approvals.ts'
import { releaseServiceFor } from './releases.ts'
import { repoCleanupDuty } from './repo-cleanup.ts'
import { repoSnapshotIndexDuty } from './repo-snapshots/indexer.ts'
import { actionSecret, dismissFooter, releaseImages, rulesPageUrl } from './review-actions.ts'
import { reviewApiChanges } from './review-api-changes.ts'
import { noteReviewEnded, noteReviewProgress, pruneReviewGates } from './review-gate.ts'
import { reviewHistoryOf } from './review-history.ts'
import { reviewIntroFor } from './review-intro.ts'
import { migrateReviewModes } from './review-mode-migration.ts'
import { reviewPageService } from './review-page.ts'
import { addProposal } from './review-proposals.ts'
import { reviewAssetsOf } from './review-rules.ts'
import { refreshReviewSetups } from './review-setup.ts'
import { type Role, roleDuties } from './roles.ts'
import { rulesIndex } from './rules-index.ts'
import { secretReportsEnabled } from './secret-reports.ts'
import { createSecurityAlerts } from './security-alerts.ts'
import { slackOpsDuty } from './slack-ops/watchers.ts'
import { slackMarksDefinition } from './slack/marks.ts'
import { createSlackReviews } from './slack/service.ts'
import { forgeGitKeys } from './ssh-keys.ts'
import { startStorageReports } from './storage-reports.ts'
import { databaseStorage, recordStorageSnapshot, storageOverview } from './storage.ts'
import { type SupplyToolsAccess, supplyToolsAccess } from './tools/repos.ts'
import { listedRepos, serverPoller } from './updates.ts'
import { upgradeCheckInputs } from './upgrade-check.ts'
import { vulnIndexDuty } from './vuln-index.ts'
import { serveWeb } from './web.ts'
import { checkWebhookHealth } from './webhook-health.ts'
import { startWebhookSync } from './webhook-sync.ts'

export interface ServerOptions {
  /** Extra token rotators besides GitLab's. */
  rotators?: TokenRotator[]
  /** Analysis kinds besides those of the built-in analyzers. */
  // oxlint-disable-next-line typescript/no-explicit-any -- kinds differ in their data type
  analyses?: AnalysisKind<any>[]
  /** Extra settings, e.g. from plugins. */
  settings?: SettingDefinition[]
  /**
   * Values a fresh install starts with (no settings in the store yet), written once per store.
   * Default `defaultSettings` from `@holtkeeper/settings` plus `defaultPolling` from
   * `@holtkeeper/updates`; `false` seeds nothing.
   */
  defaultSettings?: readonly DefaultSetting[] | false
  /**
   * Triggers an install starts with, each written once per store as a panel document (see
   * `seedDefaults`). Default `defaultTriggers` from `@holtkeeper/managed-config`; `false` seeds
   * nothing.
   */
  defaultConfig?: { triggers?: readonly DefaultTrigger[] } | false
  /** Analyzers background jobs may run. Default: the registry from `@holtkeeper/analyzers`. */
  analyzers?: AnyAnalyzer[]
  /** The LLM agent for a repository. Default: the AI provider credential named by `llm.provider`. */
  agentFor?: AgentFor
  /** Artifact store instead of the one `server.artifacts` / `server.artifactsDir` describes. */
  artifacts?: ArtifactStore
  /**
   * Provider and model catalog of `ai-sdk` credentials. Default `modelsDevCatalog()`; the config's
   * `ai.providers` catalogs are added to it either way.
   */
  aiCatalog?: AiCatalog
  /**
   * More areas for the storage overview, e.g. `mirrorStorage(jobs.cacheDir)` from
   * `@holtkeeper/workspace` or `miseCacheStorage(...)` from `@holtkeeper/exec-container`.
   */
  storage?: StorageProvider[]
  /** Audit events older than this many days are removed daily. Default 365; `0` keeps them forever. */
  auditRetentionDays?: number
  /** What this process runs, see `Role`. Default `['all']`. */
  roles?: Role[]
  /**
   * Worker overrides for this process: `concurrency`, `claimDelayMs` (take only jobs queued that
   * long) and `maxJobs` (exit after that many jobs).
   */
  worker?: { concurrency?: number; claimDelayMs?: number; maxJobs?: number }
  /** On `stop`, running jobs get this long to finish before they are requeued. Default 30 s. */
  drainTimeoutMs?: number
  log?: (line: string) => void
}

export interface RunningServer {
  url: string
  /** Resolves once the worker ran `worker.maxJobs` jobs; pending otherwise. */
  exhausted: Promise<void>
  /** Drains (readiness fails, running jobs finish or are requeued), then closes everything. */
  stop(): Promise<void>
}

const defaultWebRoot = join(import.meta.dir, '../../web/dist')

type ServerConfig = NonNullable<HoltkeeperFileConfig['server']>

/** The artifact store a server config describes: `artifacts`, else `artifactsDir`, else `.holtkeeper/artifacts`. */
function artifactStoreFor(server: ServerConfig): ArtifactStore {
  const artifacts = server.artifacts
  if (artifacts?.kind === 's3') {
    return s3ArtifactStore({
      bucket: artifacts.bucket,
      accessKeyId: resolveSecret(artifacts.accessKeyId),
      secretAccessKey: resolveSecret(artifacts.secretAccessKey),
      ...(artifacts.sessionToken ? { sessionToken: resolveSecret(artifacts.sessionToken) } : {}),
      ...(artifacts.endpoint ? { endpoint: artifacts.endpoint } : {}),
      ...(artifacts.region ? { region: artifacts.region } : {}),
      ...(artifacts.prefix ? { prefix: artifacts.prefix } : {}),
      ...(artifacts.virtualHostedStyle ? { virtualHostedStyle: true } : {}),
    })
  }
  return fsArtifactStore({ dir: artifacts?.dir ?? server.artifactsDir ?? '.holtkeeper/artifacts' })
}

/** Applies `server.retention` every `intervalMs`; returns a stop function. */
export function startArtifactRetention(
  store: ArtifactStore,
  retention: ServerConfig['retention'],
  options: { intervalMs?: number; now?: () => Date; log?: (line: string) => void } = {},
): () => void {
  if (!retention?.days && !retention?.maxBytes) return () => {}
  const now = options.now ?? (() => new Date())
  const sweep = async () => {
    try {
      const result = await store.sweep({
        ...(retention.days
          ? { olderThan: new Date(now().getTime() - retention.days * 86_400_000) }
          : {}),
        ...(retention.maxBytes ? { maxBytes: retention.maxBytes } : {}),
      })
      if (result.removed)
        options.log?.(`artifacts: removed ${result.removed} (${result.bytes} bytes)`)
    } catch (error) {
      options.log?.(
        `artifacts: sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  void sweep()
  const timer = setInterval(() => void sweep(), options.intervalMs ?? 3_600_000)
  return () => clearInterval(timer)
}

/**
 * Builds the dependencies from a config file and the panel documents in its store, and starts
 * listening.
 */
export async function startServer(
  fileConfig: HoltkeeperFileConfig,
  options: ServerOptions = {},
): Promise<RunningServer> {
  const server = fileConfig.server
  if (!server) throw new Error('the config has no `server` section')
  const log = options.log ?? ((line: string) => console.log(line))
  const aiProviders = fileConfig.ai?.providers ?? []

  const vault = aesVault(server.vaultKey)
  const credentials = createCredentialService({
    credentials: server.store.credentials,
    audit: server.store.audit,
    vault,
    rotators: [gitlabTokenRotator(), ...(options.rotators ?? [])],
    validateOptions: (kind, values) =>
      validateSshCredentialOptions(kind, values) ??
      validateEgressSecretOptions(kind, values) ??
      validateJiraCredentialOptions(kind, values) ??
      aiProviderOptionsValidatorFor(aiProviders)(kind, values),
  })
  const store = server.store
  const duties = roleDuties(options.roles ?? ['all'])
  const limiterOptions = limiterOptionsFor(fileConfig, store)
  const limiter = createLimiter(limiterOptions)
  const retired = await retireSeededSchedules({ store })
  if (retired.length > 0) log(`config: removed seeded schedules ${retired.join(', ')}`)
  if (options.defaultConfig !== false) {
    const seeded = await seedDefaults({
      store,
      analyzers: (options.analyzers ?? builtinAnalyzers).map((analyzer) => analyzer.kind),
      ...options.defaultConfig,
    })
    if (seeded.length > 0) log(`config: seeded defaults ${seeded.join(', ')}`)
  }
  const managed = await startManagedConfig({
    file: fileConfig,
    store,
    vault,
    credentials,
    limiter,
    log,
  })
  // Everything below reads the effective config through this live view.
  const config = liveConfig(managed.source)
  for (let attempt = 1; ; attempt++) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- retried before anything can post
      await migrateReviewModes({
        store,
        now: () => new Date(),
        repos: () => listedRepos(store.kv, config).catch(() => []),
        log,
      })
      break
    } catch (error) {
      log(
        `settings: review mode migration failed (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}`,
      )
      if (attempt >= 3) throw error
      // oxlint-disable-next-line no-await-in-loop -- retried before anything can post
      await Bun.sleep(2_000)
    }
  }
  const artifacts = options.artifacts ?? artifactStoreFor(server)
  const reviewRules = reviewPageService({
    store,
    config,
    now: () => new Date(),
    knownRepo: async (repo) => {
      const repos = (await listedRepos(store.kv, config)).filter(
        (item) => item.forge === repo.forge,
      )
      return repos.length === 0 || repos.some((item) => item.path === repo.path)
    },
  })
  const proposals = {
    add: (repo: RepoRef, input: Parameters<typeof addProposal>[2]) =>
      addProposal({ store, now: () => new Date() }, repo, input),
  }
  const signingSecret = await actionSecret({ store, vault })().catch((error: unknown) => {
    log(
      `review links: no signing secret: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  })
  const panelUrl = () => server.publicUrl?.replace(/\/+$/, '')
  const review = createReviewAnalyzer({
    checks: reviewChecks(),
    issueTrackerFor: issueTrackerFor({ store, credentials, limiter }),
    apiChangesFor: reviewApiChanges({
      usages: createUsageIndex({ analyses: store.analyses }),
      runner: localRunner,
    }),
    goGuidelines: goGuidelinesSource(store.kv),
    ...(store.kv && { messages: kvMessageStore(store.kv) }),
    botUsername: (repo) => config.jobs.botUsernames?.[repo.forge],
    guideFor: (repo, request) => reviewRules.resolveForReview(repo, request),
    proposals,
    rulesPageUrl: (repo, section, line) => {
      const panel = panelUrl()
      return panel ? rulesPageUrl(panel, repo, section, line) : undefined
    },
    reviewAssets: async (repo) => (await reviewAssetsOf(store, repo)).assets,
    introFor: (input) => reviewIntroFor(deps)(input),
    findingFooter: (repo, mergeRequest, finding, messages) => {
      const panel = panelUrl()
      if (!panel || !signingSecret) return undefined
      const bot = config.jobs.botUsernames?.[repo.forge]
      return dismissFooter({
        publicUrl: panel,
        secret: signingSecret,
        repo,
        mergeRequest,
        finding: finding.id,
        now: new Date(),
        messages,
        ...(bot && { bot }),
      })
    },
    reviewHistoryFor: (repo) => reviewHistoryOf(store, repo),
    declines: {
      claim: (key) => store.reviewSignals.claim(key, deps.now().toISOString()),
      release: (key) => store.reviewSignals.release(key),
    },
    release: {
      blockedPaths: async (repo) => (await effectiveApprovals(deps, repo)).config.blocked,
      criticalVulnerabilities: (repo) => criticalVulnerabilitiesOf(deps, repo),
      images: () => {
        const panel = panelUrl()
        return panel ? releaseImages(panel) : undefined
      },
    },
    autoApprove: (input) => autoApproveFor(deps)(input),
  })
  const documentDeps = { config, store, credentials, limiter }
  const documentSinks = documentSinksFor(documentDeps)
  const tracker = createTrackerAnalyzer({
    documentsFor: documentSourcesFor(documentDeps),
    sinksFor: documentSinks,
    definitionsFor: trackerDefinitionsFor(documentDeps),
  })
  const ruleMiner = createRuleMinerAnalyzer({
    store,
    botUsername: (repo: RepoRef) => config.jobs.botUsernames?.[repo.forge],
    proposals: {
      add: (repo, input) => proposals.add(repo, input),
      existing: async (repo) => {
        const [root, open] = await Promise.all([
          reviewRules.pageOf(repo),
          store.reviewRules.proposals({
            repo: `${repo.forge}:${repo.path}`,
            status: ['open'],
          }),
        ])
        const lines = root.text
          .split('\n')
          .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim())
          .filter((line) => line.length > 8 && !line.startsWith('#'))
        return [...lines, ...open.map((proposal) => proposal.text)]
      },
    },
    now: () => new Date(),
  })
  const upgradeCheck = createUpgradeCheckAnalyzer({ inputsFor: upgradeCheckInputs(() => deps) })
  const replacements: Record<string, AnyAnalyzer> = {
    review,
    tracker,
    'rule-miner': ruleMiner,
    'upgrade-check': upgradeCheck,
  }
  const analyzers =
    options.analyzers ?? builtinAnalyzers.map((analyzer) => replacements[analyzer.kind] ?? analyzer)
  const aiCatalog = withPluginCatalogs(options.aiCatalog ?? modelsDevCatalog(), aiProviders, {
    onError: (error) =>
      log(`ai catalog: ${error instanceof Error ? error.message : String(error)}`),
  })
  let supplyFor: ((principal: Principal) => SupplyToolsAccess) | undefined
  const settingsAgent = options.agentFor
    ? undefined
    : settingsAgentFor({
        config,
        store,
        vault,
        credentials,
        rateLimiter: limiter,
        aiCatalog,
        aiProviders,
        artifacts,
        supply: (requester) => (supplyFor ??= supplyToolsAccess(deps))(requester),
      })
  const agentFor: AgentFor = options.agentFor ?? settingsAgent ?? (() => undefined)
  // Areas on the disks of the process that runs jobs; web processes see them through reports.
  const workerStorage = duties.worker
    ? [
        mirrorStorage(config.jobs.cacheDir),
        miseCacheStorage(
          config.jobs.execution?.mode === 'container'
            ? {
                mode: 'container',
                ...(config.jobs.execution.engine ? { engine: config.jobs.execution.engine } : {}),
                hostRunner: localRunner,
              }
            : { mode: 'host' },
        ),
      ]
    : []
  const deps: ServerDeps = {
    supply: (principal) => (supplyFor ??= supplyToolsAccess(deps))(principal),
    config,
    auth: server.auth,
    store,
    vault,
    configSource: managed.source,
    limiter,
    credentials,
    settings: [
      ...builtinSettings,
      mergeRequestPoliciesSetting,
      limitsCredentialsSetting,
      pollingSetting,
      trackersSetting,
      releaseSettingsDefinition,
      qaSettingsDefinition,
      releaseAnnounceDefinition,
      securityAlertsDefinition,
      slackMarksDefinition,
      ...(secretReportsEnabled(config) ? [secretReportsDefinition] : []),
      librariesSetting,
      freshnessSetting,
      freshnessSweepSetting,
      ...analyzerSettings(analyzers),
      repoAnalyzersDefinition(analyzers),
      ...executionSettings(),
      ...(options.settings ?? []),
    ],
    analyses: [...builtinAnalyses, ...(options.analyses ?? [])],
    analyzers,
    documentSinks,
    artifacts,
    aiCatalog,
    aiProviders,
    agentFor: async (repo) =>
      settingsAgent ? settingsAgent(repo, { interactive: true }) : agentFor(repo),
    askAgentFor: async (target, run) => (settingsAgent ? settingsAgent(target, run) : undefined),
    automaticAgentFor: async (repo, actor = 'agent:learning') =>
      settingsAgent ? settingsAgent(repo, { interactive: false, actor }) : agentFor(repo),
    storage: [
      artifactStorage(artifacts),
      databaseStorage(server.databasePath, store.database),
      ...workerStorage,
      ...(options.storage ?? []),
    ],
    now: () => new Date(),
  }

  if (options.defaultSettings !== false) {
    const seeded = await seedDefaultSettings({
      store,
      definitions: deps.settings,
      defaults: options.defaultSettings ?? [...defaultSettings, defaultPolling],
      now: deps.now,
    })
    if (seeded.length > 0) log(`settings: seeded defaults for ${seeded.join(', ')}`)
  }

  const slack = createSlackReviews(deps, { log })
  deps.slackReviews = slack
  deps.mergeRequestStatus = slack
  const announcer = releaseAnnouncerFor(deps, { log })
  const securityAlerts = createSecurityAlerts(deps, { log })
  const app = createApp(deps)
  if (duties.http === 'api') {
    const webRoot = server.webRoot ?? defaultWebRoot
    if (!(await serveWeb(app, webRoot))) log(`web UI not built (${webRoot}); serving the API only`)
    for (const line of (await server.auth.start?.()) ?? []) log(line)
  }
  const { admission } = serverLimits({
    limiter,
    config,
    store,
    forgeCredential: (forgeId) => managed.source.effective().forges[forgeId]?.credentialId,
    needsAgent: (kind) =>
      analyzers.find((analyzer) => analyzer.kind === kind)?.needs.agent !== undefined,
  })
  let metrics: { observeJob(job: Job): void } | undefined
  const jobs = await startJobs({
    config,
    store,
    analyzers,
    agentFor,
    gitKeyFor: forgeGitKeys({ store, credentials }),
    admission,
    artifacts,
    now: deps.now,
    run: { worker: duties.worker, scheduler: false },
    ...(deps.auth && { auth: deps.auth }),
    ...(options.worker && { worker: options.worker }),
    onFinished: async (job, record) => {
      metrics?.observeJob(job)
      if (record) await noteLibraryUses(store.kv, record.kind, deps.now())
      noteReviewJob(deps, job)
      void announcer.indexFinished(job)
      await noteReviewEnded(deps, job).catch(() => undefined)
    },
    onCanceled: async (job) => {
      noteReviewJob(deps, job)
      await noteReviewEnded(deps, job).catch(() => undefined)
    },
    onProgress: (job, progress) => noteReviewProgress(deps, job, progress),
    log,
  })

  const ops = startOperations({
    duties,
    store,
    artifacts,
    limiter,
    log,
    leaderDuties: [
      () =>
        server.rotationIntervalMinutes > 0
          ? startRotationSchedule(deps.credentials, {
              intervalMs: server.rotationIntervalMinutes * 60_000,
            })
          : () => {},
      () => startArtifactRetention(artifacts, server.retention, { log }),
      () =>
        startAuditRetention(store, {
          retentionDays: options.auditRetentionDays ?? 365,
          log,
        }),
      () => {
        jobs.scheduler.start()
        return () => jobs.scheduler.stop()
      },
      () => serverPoller(deps, createEventDispatcher(deps), log)?.start() ?? (() => {}),
      () => startFreshness(deps, log, () => announcer.sweep()) ?? (() => {}),
      () => startWebhookSync(deps, log),
      accessSyncDuty(deps, log),
      periodicDuty('activity', () => activityServiceFor(deps).tick(), {
        intervalMs: 5 * 60_000,
        log,
      }),
      periodicDuty('review gates prune', () => pruneReviewGates(deps), {
        intervalMs: 24 * 3_600_000,
        log,
      }),
      periodicDuty('activity prune', () => activityServiceFor(deps).prune(), {
        intervalMs: 24 * 3_600_000,
        log,
      }),
      periodicDuty(
        'kv sweep',
        async () => {
          await store.kv?.sweep(deps.now())
        },
        { intervalMs: 3_600_000, log },
      ),
      periodicDuty('webhook health', () => checkWebhookHealth(deps, {}, log), {
        intervalMs: 15 * 60_000,
        log,
      }),
      periodicDuty('review setup', () => refreshReviewSetups(deps, log), {
        intervalMs: 10 * 60_000,
        log,
      }),
      periodicDuty(
        'rules index',
        async () => {
          if (!store.kv) return
          await rulesIndex({ kv: store.kv, config, now: deps.now }).refresh(
            await listedRepos(store.kv, config),
          )
        },
        { intervalMs: 3600_000, log },
      ),
      () => startLibraryIndex(deps, log),
      vulnIndexDuty(deps, { log }),
      licenseIndexDuty(deps, { log }),
      repoCleanupDuty(deps, log),
      () => startDatabaseSnapshots(store, { log }),
      periodicDuty(
        'storage snapshot',
        async () => {
          const { kv } = store
          if (!kv) return
          const overview = await storageOverview({
            providers: deps.storage ?? [],
            kv,
            now: deps.now(),
          })
          await recordStorageSnapshot(kv, overview, deps.now())
        },
        { intervalMs: 6 * 3_600_000, log },
      ),
      periodicDuty('security alerts', () => securityAlerts.sweep(), {
        intervalMs: 5 * 60_000,
        log,
      }),
      periodicDuty('audit chain check', () => verifyAuditChainIfDue(store, deps.now()), {
        intervalMs: 3_600_000,
        log,
      }),
      goGuidelinesDuty({
        kv: store.kv,
        settings: store.settings,
        now: deps.now,
        log,
      }),
      () => releaseServiceFor(deps).startBoardRefresh(),
      () => startReleaseSweep(deps, log),
      jiraQaDuty(deps, log),
      slackOpsDuty(deps, log),
      figmaIndexDuty(deps, log),
      atlassianIndexDuty(deps, log),
      repoSnapshotIndexDuty(deps, log),
    ],
  })
  metrics = ops.metrics
  const stopStorageReports =
    workerStorage.length && store.kv
      ? startStorageReports({
          kv: store.kv,
          providers: workerStorage,
          directories: {
            'git-mirrors': config.jobs.cacheDir,
            ...(config.jobs.execution?.mode !== 'container'
              ? { 'mise-cache': Bun.env.MISE_DATA_DIR ?? join(homedir(), '.local/share/mise') }
              : {}),
          },
          log,
        })
      : undefined

  const listener = Bun.serve({
    hostname: server.hostname,
    port: server.port,
    // Above the longest request that sends nothing while it works (an `ask` answered as JSON);
    // Bun's default of 10 seconds would cut it.
    idleTimeout: 120,
    fetch: ops.fetch(duties.http === 'api' ? app.fetch : undefined),
  })
  const url = `http://${listener.hostname}:${listener.port}`
  const roles = (options.roles ?? ['all']).join(',')
  log(`holtkeeper ${roles} listening on ${url} (auth: ${server.auth.name})`)

  return {
    url,
    exhausted: duties.worker ? jobs.worker.exhausted : new Promise<void>(() => {}),
    async stop() {
      ops.startDraining()
      if (duties.worker) {
        const drained = await jobs.worker.drain(options.drainTimeoutMs ?? 30_000)
        log(`drained: ${drained.finished} job(s) finished, ${drained.requeued} requeued`)
      }
      await ops.stop()
      await stopStorageReports?.()
      managed.stop()
      await listener.stop()
      await jobs.stop()
      limiterOptions.state?.close()
      await store.close()
    },
  }
}
