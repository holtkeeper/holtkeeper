import type {
  OnboardingInviteInput,
  ApprovalsUpdateBody,
  ActivityPeriod,
  JiraDefaultsInput,
  JiraPreviewInput,
  JiraQaDeliveryStatus,
  MyFigmaConnectInput,
  MyGitLabPatInput,
  MyJiraConnectInput,
  QaTaskView,
  UpdateJiraBoardInput,
  AnalysisBackfillInput,
  SlackOpsMemoryInput,
  SlackOpsPlaybookTemplateInput,
  SlackSettingsView,
  UpdateSlackOpsChannelInput,
  DeployState,
  ReleaseCompareCheckInput,
  ReleaseCompareSummaryInput,
  ApplyChangesInput,
  ClearStorageInput,
  DatabaseQuerySort,
  DeleteEgressCacheInput,
  CreateMcpTokenInput,
  UpdateMcpTokenInput,
  UpdateSecretReportInput,
  CreateJobInput,
  ForgeWebhookInput,
  CreateCredentialInput,
  ForgeSshKeyInput,
  PutConfigInput,
  PutSettingInput,
  RepoRef,
  ReviewProposal,
  RepoFilter,
  ReviewScope,
  ReviewQuery,
  Scope,
  UpdateCredentialInput,
  UpdateUserInput,
  RepoReviewInput,
  UserPreferencesInput,
  CreateAgentInput,
  LoginLinkInput,
} from '@holtkeeper/api'
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'

import { browserStorage, clearRecent } from '../lib/palette.ts'
import { repoKey } from '../lib/repo.ts'
import { type ScopeFocus, describeScope } from '../lib/scope.ts'
import { ApiError } from './client.ts'
import {
  type AiOverviewQuery,
  type AiUsageQuery,
  type HistoryQuery,
  type JobQuery,
  type PickerReposParams,
  type PublicApiSearchQuery,
  type PublicApiSymbolQuery,
  api,
} from './endpoints.ts'

/** Query keys; invalidating a prefix refreshes everything below it. */
export const keys = {
  me: ['me'] as const,
  preferences: ['me', 'preferences'] as const,
  myJira: ['me', 'jira'] as const,
  myFigma: ['me', 'figma'] as const,
  myGitLab: ['me', 'gitlab'] as const,
  home: ['home'] as const,
  repos: ['repos'] as const,
  repoUpdates: (repo: RepoRef) => ['repos', 'updates', repoKey(repo)] as const,
  fleetListing: (forge: string) => ['repos', 'updates', 'fleet', forge] as const,
  findings: (repo?: RepoRef) => ['findings', 'list', repo ? repoKey(repo) : '*'] as const,
  licenses: ['licenses'] as const,
  analyses: (kind: string, repo?: RepoRef) =>
    ['analyses', 'list', kind, repo ? repoKey(repo) : '*'] as const,
  analysis: (analysisId: string, compare?: string) =>
    ['analyses', 'detail', analysisId, compare ?? ''] as const,
  credentials: ['credentials'] as const,
  settings: ['settings'] as const,
  resolved: (focus: ScopeFocus) => ['settings', 'resolve', repoKey(focus.repo)] as const,
  reviewRules: (repo: RepoRef) => ['review-rules', repoKey(repo)] as const,
  repoReview: (repo: RepoRef) => ['repo-review', repoKey(repo)] as const,
  approvals: (repo: RepoRef) => ['approvals', repoKey(repo)] as const,
  config: ['config'] as const,
  jobs: ['jobs'] as const,
  ai: ['ai'] as const,
  history: ['history'] as const,
  storage: ['storage'] as const,
  database: ['database'] as const,
  egressCache: ['egress-cache'] as const,
  libraries: ['libraries'] as const,
  slack: ['slack'] as const,
  slackOps: ['slack-ops'] as const,
  slackOpsOverview: ['slack-ops', 'overview'] as const,
  slackOpsTemplates: ['slack-ops', 'templates'] as const,
  slackOpsChannels: ['slack-ops', 'channels'] as const,
  slackOpsChannel: (channelId: string) => ['slack-ops', 'channel', channelId] as const,
  slackOpsInspect: (channelId: string) => ['slack-ops', 'inspect', channelId] as const,
  slackOpsMemories: (filter: { channelId?: string; repo?: string }) =>
    ['slack-ops', 'memories', filter.channelId ?? '', filter.repo ?? ''] as const,
  slackOpsActivity: (channelId?: string) => ['slack-ops', 'activity', channelId ?? ''] as const,
  users: ['users'] as const,
  account: ['account'] as const,
  qa: ['qa'] as const,
  qaTasks: (days: number) => ['qa', 'tasks', days] as const,
  qaTask: (key: string) => ['qa', 'task', key] as const,
  jira: ['jira'] as const,
  jiraOverview: ['jira', 'overview'] as const,
  jiraBoards: ['jira', 'boards'] as const,
  jiraKnowledge: ['jira', 'knowledge'] as const,
  jiraMyProjects: (days: number) => ['jira', 'my-projects', days] as const,
  jiraBoard: (boardId: number) => ['jira', 'board', boardId] as const,
  jiraCredentialAccount: (credentialId: string) =>
    ['jira', 'credential-account', credentialId] as const,
  jiraDeliveries: (filter: { boardId?: number; status?: string; issueKey?: string }) =>
    [
      'jira',
      'deliveries',
      filter.boardId ?? 0,
      filter.status ?? '',
      filter.issueKey ?? '',
    ] as const,
  releases: ['releases'] as const,
  releaseOverview: ['releases', 'overview'] as const,
  releaseTimeline: (repo: RepoRef) => ['releases', 'timeline', repoKey(repo)] as const,
  releaseVersion: (repo: RepoRef, tag: string) =>
    ['releases', 'version', repoKey(repo), tag] as const,
  releaseRepo: (repo: RepoRef) => ['releases', 'repo', repoKey(repo)] as const,
  releaseRefs: (repo: RepoRef) => ['releases', 'refs', repoKey(repo)] as const,
  releaseCompare: (repo: RepoRef, from?: string, to?: string) =>
    ['release-compare', repoKey(repo), from ?? '', to ?? ''] as const,
  releaseCompareApi: (repo: RepoRef, from?: string, to?: string) =>
    ['release-compare', 'api', repoKey(repo), from ?? '', to ?? ''] as const,
  releaseComparePackage: (
    repo: RepoRef,
    name: string,
    ecosystem?: string,
    from?: string,
    to?: string,
  ) =>
    [
      'release-compare',
      'package',
      repoKey(repo),
      name,
      ecosystem ?? '',
      from ?? '',
      to ?? '',
    ] as const,
  releaseCompareSummary: (repo: RepoRef, from?: string, to?: string, code?: boolean) =>
    [
      'release-compare',
      'summary',
      repoKey(repo),
      from ?? '',
      to ?? '',
      code === undefined ? 'any' : String(code),
    ] as const,
  releaseCompareCheck: (repo: RepoRef, from?: string, to?: string) =>
    ['release-compare', 'check', repoKey(repo), from ?? '', to ?? ''] as const,
  releaseDetect: (repo: RepoRef) => ['release-detect', repoKey(repo)] as const,
  releaseDeploy: (repo: RepoRef, tag: string) =>
    ['releases', 'deploy', repoKey(repo), tag] as const,
}

/** The signed-in principal and the login methods. */
export const useMe = () =>
  useQuery({ queryKey: keys.me, queryFn: ({ signal }) => api.me(signal), staleTime: 60_000 })

/** `describeScope`, for components that take it from a hook. */
export const useDescribeScope = (): ((scope: Scope) => string) => describeScope

/** The Home page in one read for a repository filter; refreshed every minute while it is open. */
export const useHome = (filter: RepoFilter = 'all') =>
  useQuery({
    queryKey: [...keys.home, filter],
    queryFn: () => api.home(filter),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })

const refreshDecisions = (client: ReturnType<typeof useQueryClient>) =>
  client.invalidateQueries({ queryKey: keys.home })

/** Snooze and unsnooze Home actions; each refreshes Home. */
export function useSnoozeMutations() {
  const client = useQueryClient()
  const onSuccess = () => refreshDecisions(client)
  return {
    snooze: useMutation({
      mutationFn: ({ id, until }: { id: string; until: string }) => api.snooze({ id, until }),
      onSuccess,
    }),
    unsnooze: useMutation({ mutationFn: (id: string) => api.unsnooze(id), onSuccess }),
  }
}

/**
 * Retry of a Home job-failure item: queues `analyzer` again on each of `repos` (`forge:path`).
 * Refreshes jobs and Home.
 */
export function useRetryAttention() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ analyzer, repos }: { analyzer: string; repos: readonly string[] }) =>
      Promise.all(repos.map((repo) => api.createJob({ analyzer, repo }))),
    onSuccess: () =>
      Promise.all([client.invalidateQueries({ queryKey: keys.jobs }), refreshDecisions(client)]),
  })
}

export const useRepos = (enabled = true) =>
  useQuery({ queryKey: keys.repos, queryFn: api.repos, enabled })

/** Open and allowlisted findings grouped by advisory and package; all repositories when `repo` is omitted. */
export const useFindings = (repo?: RepoRef, enabled = true) =>
  useQuery({
    queryKey: keys.findings(repo),
    queryFn: () => api.findings(repo),
    placeholderData: keepPreviousData,
    enabled,
    staleTime: 60_000,
  })

/** Fleet license overview: KPIs, license mix, violations, per-repository rows and the policy. */
export const useLicenses = (enabled = true) =>
  useQuery({ queryKey: keys.licenses, queryFn: api.licenses, enabled, staleTime: 60_000 })

/** Analysis records of one kind, newest first; all repositories when `repo` is omitted. */
export const useAnalyses = (kind: string, repo?: RepoRef, limit = 100, enabled = true) =>
  useQuery({
    queryKey: [...keys.analyses(kind, repo), limit],
    queryFn: () => api.analyses({ kind, limit, ...(repo ? { repo } : {}) }),
    placeholderData: keepPreviousData,
    enabled,
  })

/** Branches worth deleting in one repository, from its newest branches record. */
export const useBranchesOverview = (repo: RepoRef) =>
  useQuery({
    queryKey: ['branches', 'overview', repoKey(repo)],
    queryFn: () => api.branches(repo),
    staleTime: 60_000,
  })

/** Asks the forge again whether the bot can review `repo`; refreshes repositories and Home. */
export function useCheckReviewSetup() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (repo: RepoRef) => api.checkReviewSetup(repo),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.repos }),
        client.invalidateQueries({ queryKey: keys.home }),
        client.invalidateQueries({ queryKey: ['repo-page'] }),
      ]),
  })
}

/** Direct dependencies of every readable repository, joined per library. */
export const useDependencies = () =>
  useQuery({ queryKey: ['dependencies'], queryFn: api.dependencies, staleTime: 60_000 })

/** Libraries whose name contains `q`, best first; idle while `q` is empty. */
export const useDependencySearch = (q: string) =>
  useQuery({
    queryKey: ['dependencies', 'search', q],
    queryFn: () => api.dependencySearch(q, 10),
    placeholderData: keepPreviousData,
    enabled: q.trim().length > 0,
    staleTime: 30_000,
  })

/** The newest stack record of every readable forge fleet: runtimes, end of life and conventions. */
export const useStack = () =>
  useQuery({ queryKey: ['stack'], queryFn: api.stack, staleTime: 60_000 })

/** One library: who uses it, advisories, licenses, decisions, update MRs and its documents. */
export const useDependency = (library: { ecosystem: string; name: string } | undefined) =>
  useQuery({
    queryKey: ['dependencies', 'library', library?.ecosystem ?? '', library?.name ?? ''],
    queryFn: () => api.dependency(library!.ecosystem, library!.name),
    enabled: library !== undefined,
    staleTime: 60_000,
  })

/** Where a library's API is recorded, with export totals and entry points; idle until `enabled`. */
export const useDependencyApi = (
  library: { ecosystem: string; name: string } | undefined,
  enabled = true,
) =>
  useQuery({
    queryKey: ['dependencies', 'api', library?.ecosystem ?? '', library?.name ?? ''],
    queryFn: () => api.dependencyApi(library!.ecosystem, library!.name),
    enabled: enabled && library !== undefined,
    staleTime: 60_000,
  })

/** Changelog, API changes and affected uses of upgrading a library between two versions. */
export const useDependencyUpgrade = (
  query: { ecosystem: string; name: string; from?: string; to?: string },
  enabled = true,
) =>
  useQuery({
    queryKey: [
      'dependencies',
      'upgrade',
      query.ecosystem,
      query.name,
      query.from ?? '',
      query.to ?? '',
    ],
    queryFn: () => api.dependencyUpgrade(query),
    placeholderData: keepPreviousData,
    enabled,
    staleTime: 60_000,
  })

/** Library doc sections matching a query, best first; nothing is fetched for a blank query. */
export const useDependencyDocs = (query: {
  q: string
  ecosystem?: string
  name?: string
  version?: string
  limit?: number
}) =>
  useQuery({
    queryKey: ['dependencies', 'docs', query],
    queryFn: () => api.dependencyDocs(query),
    placeholderData: keepPreviousData,
    enabled: query.q.trim().length > 0,
    staleTime: 60_000,
  })

/** A rendered report, compared with `compare` or, by default, the previous record. */
export const useAnalysis = (analysisId: string, compare?: string, enabled = true) =>
  useQuery({
    queryKey: keys.analysis(analysisId, compare),
    queryFn: () => api.analysis(analysisId, compare),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  })

/** Builds a patch of proposed changes of an analysis. */
export const useApplyChanges = (analysisId: string) =>
  useMutation({ mutationFn: (input: ApplyChangesInput) => api.applyChanges(analysisId, input) })

export const useCredentials = (enabled = true) =>
  useQuery({ queryKey: keys.credentials, queryFn: api.credentials, enabled })

/** Models an AI provider credential offers, as its API lists them plus the configured ones. */
export const useCredentialModels = (credentialId: string) =>
  useQuery({
    queryKey: [...keys.credentials, credentialId, 'models'],
    queryFn: () => api.credentialModels(credentialId),
    staleTime: 10 * 60_000,
  })

/** Providers of the AI catalog, for `ai-sdk` credentials. */
export const useAiProviders = (enabled = true) =>
  useQuery({
    queryKey: ['ai', 'providers'],
    queryFn: api.aiProviders,
    staleTime: 3_600_000,
    enabled,
  })

/**
 * Tests an AI credential: a one-word reply for `ai-sdk`, the agent-loop probe for Anthropic kinds,
 * whose stored result refreshes the credential list.
 */
export const useTestCredential = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, model }: { id: string; model?: string }) => api.testCredential(id, model),
    onSuccess: (result) =>
      result.capabilities ? client.invalidateQueries({ queryKey: keys.credentials }) : undefined,
  })
}

/** Create, update, rotate and delete credentials; each refreshes the list. */
export function useCredentialMutations() {
  const client = useQueryClient()
  const onSuccess = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.credentials }),
      client.invalidateQueries({ queryKey: keys.jira }),
      client.invalidateQueries({ queryKey: keys.myJira }),
    ])
  return {
    create: useMutation({
      mutationFn: (input: CreateCredentialInput) => api.createCredential(input),
      onSuccess,
    }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: UpdateCredentialInput }) =>
        api.updateCredential(id, input),
      onSuccess,
    }),
    rotate: useMutation({ mutationFn: (id: string) => api.rotateCredential(id), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api.deleteCredential(id), onSuccess }),
  }
}

/** How a repository learns about forge changes: polling state and its own webhook. */
export const useRepoUpdates = (repo: RepoRef) =>
  useQuery({
    queryKey: keys.repoUpdates(repo),
    queryFn: () => api.repoUpdates(repoKey(repo)),
    refetchInterval: 30_000,
  })

/** Poll now, issue or rotate the webhook URL, turn it off; each refreshes the view. */
export function useRepoUpdateMutations(repo: RepoRef) {
  const client = useQueryClient()
  const onSuccess = () => client.invalidateQueries({ queryKey: keys.repoUpdates(repo) })
  return {
    poll: useMutation({ mutationFn: () => api.pollRepo(repoKey(repo)), onSuccess }),
    issueWebhook: useMutation({
      mutationFn: (register?: boolean) =>
        api.issueRepoWebhook({
          repo: repoKey(repo),
          ...(register === undefined ? {} : { register }),
        }),
      onSuccess,
    }),
    removeWebhook: useMutation({
      mutationFn: () => api.removeRepoWebhook(repoKey(repo)),
      onSuccess,
    }),
    reenableWebhooks: useMutation({
      mutationFn: () => api.reenableRepoWebhooks(repoKey(repo)),
      onSuccess: (view) => client.setQueryData(keys.repoUpdates(repo), view),
    }),
  }
}

/** The repositories polling knows for one forge's fleet and its recent listings on the forge. */
export const useFleetListing = (forge: string | undefined, enabled = true) =>
  useQuery({
    queryKey: keys.fleetListing(forge ?? ''),
    queryFn: () => api.fleetListing(forge ?? ''),
    enabled: enabled && forge !== undefined,
    refetchInterval: 30_000,
  })

/** Lists a forge's fleet on the forge now. */
export function useListFleet(forge: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.listFleet(forge),
    onSuccess: (listing) => client.setQueryData(keys.fleetListing(forge), listing),
  })
}

export const useSettings = (enabled = true) =>
  useQuery({ queryKey: keys.settings, queryFn: api.settings, enabled })

/** Every setting as it applies to a repository, with winner and source; off without a focus. */
export const useResolvedScope = (focus: ScopeFocus | undefined) =>
  useQuery({
    queryKey: focus ? keys.resolved(focus) : ['settings', 'resolve', 'none'],
    queryFn: () => api.resolveSettings(focus!),
    enabled: focus !== undefined,
  })

export const useResolvedSettings = (repo: RepoRef | undefined) =>
  useResolvedScope(repo && { kind: 'repo', repo })

/** The resolver's answer for each repository, in order; one query per repository. */
export const useResolvedRepos = (repos: readonly RepoRef[]) =>
  useQueries({
    queries: repos.map((repo) => ({
      queryKey: keys.resolved({ kind: 'repo', repo }),
      queryFn: () => api.resolveSettings({ kind: 'repo', repo }),
    })),
  })

export function useSettingMutations() {
  const client = useQueryClient()
  const onSuccess = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.settings }),
      client.invalidateQueries({ queryKey: keys.repos }),
    ])
  return {
    put: useMutation({ mutationFn: (input: PutSettingInput) => api.putSetting(input), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api.deleteSetting(id), onSuccess }),
  }
}

/** The rules page of `repo` with its directives, suggestions and what a person may change. */
export const useRulesPage = (repo: RepoRef) =>
  useQuery({ queryKey: keys.reviewRules(repo), queryFn: () => api.rulesPage(repo) })

/** Holtkeeper's default review practice for `repo`. */
export const useReviewDefaults = (repo: RepoRef) =>
  useQuery({
    queryKey: [...keys.reviewRules(repo), 'defaults'],
    queryFn: () => api.reviewDefaults(repo),
  })

/** What the bot gets from one include line of `repo`'s page, saved or not; off without a line. */
export const useRulesPreview = (repo: RepoRef, include: string | undefined) =>
  useQuery({
    queryKey: [...keys.reviewRules(repo), 'preview', include ?? ''],
    queryFn: () => api.rulesPreview(repo, include ?? ''),
    enabled: include !== undefined,
    staleTime: 60_000,
  })

/** Saved versions of `repo`'s rules page, newest first; loaded only while `enabled`. */
export const useReviewHistory = (repo: RepoRef, enabled: boolean) =>
  useQuery({
    queryKey: [...keys.reviewRules(repo), 'history'],
    queryFn: () => api.reviewHistory(repo),
    enabled,
  })

/** Repositories the include picker offers for `params`, page by page ("Load more"). */
export const usePickerRepos = (repo: RepoRef, params: PickerReposParams, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: [...keys.reviewRules(repo), 'picker', 'repos', params],
    queryFn: ({ pageParam }) =>
      api.pickerRepos(repo, { ...params, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    enabled,
    staleTime: 30_000,
  })

/** The rules files and documents of `target` as the picker lists them; off without a target. */
export const usePickerFiles = (repo: RepoRef, target: string | undefined, q: string) =>
  useQuery({
    queryKey: [...keys.reviewRules(repo), 'picker', 'files', target ?? '', q],
    queryFn: () => api.pickerFiles(repo, target ?? '', q),
    enabled: target !== undefined,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

/** Commit conventions derived for `repo`; `null` when none are derived. */
export const useCommitConventions = (repo: RepoRef) =>
  useQuery({
    queryKey: [...keys.reviewRules(repo), 'conventions'],
    queryFn: () => api.commitConventions(repo),
  })

/** The Auto-approve tab of `repo`: its APPROVALS.md, templates and dry run. */
export const useApprovals = (repo: RepoRef) =>
  useQuery({ queryKey: keys.approvals(repo), queryFn: () => api.approvals(repo) })

/** Saves the virtual APPROVALS.md of `repo` and reloads the tab. */
export function useSaveApprovals(repo: RepoRef) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Omit<ApprovalsUpdateBody, 'repo'>) =>
      api.putApprovals({ ...input, repo: repoKey(repo) }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.approvals(repo) }),
  })
}

/** Hides or shows the "Set up auto-approve" banner of `repo`. */
export function useSetApprovalsBanner(repo: RepoRef) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (hidden: boolean) => api.setApprovalsBanner({ repo: repoKey(repo), hidden }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.approvals(repo) }),
  })
}

/** The `mergeRequests.review` mode that applies to `repo`, and whether the caller may change it. */
export const useRepoReview = (repo: RepoRef) =>
  useQuery({ queryKey: keys.repoReview(repo), queryFn: () => api.repoReview(repo) })

/** Sets `repo`'s own review mode or removes it; refreshes the repository list's modes. */
export function useSetRepoReview(repo: RepoRef) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: RepoReviewInput) => api.setRepoReview(repo, input),
    onSuccess: async (saved) => {
      client.setQueryData(keys.repoReview(repo), saved)
      await client.invalidateQueries({ queryKey: keys.repos })
    },
  })
}

/** The rules block the review bot gets on `repo` for changes touching `files`. */
export const useEffectiveReviewRules = (repo: RepoRef, files: readonly string[] = []) =>
  useQuery({
    queryKey: [...keys.reviewRules(repo), 'effective', files.join(',')],
    queryFn: () => api.effectiveReviewRules(repo, files),
    placeholderData: keepPreviousData,
  })

/** Every write of the Rules tab; each refreshes the repository's rules queries, and Home. */
export function useReviewRuleMutations(repo: RepoRef) {
  const client = useQueryClient()
  const onSuccess = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.reviewRules(repo) }),
      refreshDecisions(client),
    ])
  const target = repoKey(repo)
  return {
    savePage: useMutation({
      mutationFn: (input: {
        text: string
        expectedVersion: number
        appliedProposalIds?: string[]
      }) => api.putRulesPage({ repo: target, ...input }),
      onSuccess,
    }),
    setDefault: useMutation({
      mutationFn: (input: { id: string; on: boolean; reason?: string } | { allOn: true }) =>
        api.setReviewDefaults(
          'allOn' in input
            ? { repo: target, allOn: true }
            : input.on
              ? { repo: target, id: input.id, on: true }
              : {
                  repo: target,
                  id: input.id,
                  on: false,
                  ...(input.reason && { reason: input.reason }),
                },
        ),
      onSuccess,
    }),
    setStatus: useMutation({
      mutationFn: (input: { ids: string[]; status: ReviewProposal['status'] }) =>
        api.setProposalStatus({ repo: target, ...input }),
      onSuccess,
    }),
  }
}

/** Forges of the effective config; needs global `settings:read`. */
export const useForges = (enabled = true) =>
  useQuery({ queryKey: [...keys.config, 'forges'], queryFn: api.forges, enabled })

/**
 * Add, change and delete panel forges and issue, rotate or remove their SSH keys; each refreshes
 * the config and the credentials, which hold the forges' tokens and keys.
 */
export function useForgeMutations() {
  const client = useQueryClient()
  const onSuccess = async () => {
    await client.invalidateQueries({ queryKey: keys.config })
    await client.invalidateQueries({ queryKey: keys.credentials })
  }
  return {
    put: useMutation({
      mutationFn: ({ id, data }: { id: string; data: PutConfigInput['forge'] }) =>
        api.putForge(id, data),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.deleteForge(id), onSuccess }),
    issueSshKey: useMutation({
      mutationFn: ({ id, input }: { id: string; input: ForgeSshKeyInput }) =>
        api.issueForgeSshKey(id, input),
      onSuccess,
    }),
    removeSshKey: useMutation({ mutationFn: (id: string) => api.removeForgeSshKey(id), onSuccess }),
    issueWebhook: useMutation({
      mutationFn: ({ id, input }: { id: string; input: ForgeWebhookInput }) =>
        api.issueForgeWebhook(id, input),
      onSuccess,
    }),
  }
}

/** The account behind a forge's token; needs global `settings:read`. */
export const useForgeAccount = (forgeId: string, enabled = true) =>
  useQuery({
    queryKey: [...keys.config, 'forge-account', forgeId],
    queryFn: () => api.forgeAccount(forgeId),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  })

/** Replaces the avatar of a forge's token account and caches the account the server answers. */
export function useSetForgeAvatar() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ forgeId, file }: { forgeId: string; file: File }) =>
      api.setForgeAvatar(forgeId, file),
    onSuccess: (account, { forgeId }) =>
      client.setQueryData([...keys.config, 'forge-account', forgeId], account),
  })
}

/** Repositories the forge's token is a member of, matching `search`; off without a forge. */
export const useForgeRepositories = (forgeId: string | undefined, search: string) =>
  useQuery({
    queryKey: ['forge-repositories', forgeId ?? '', search],
    queryFn: () => api.forgeRepositories(forgeId ?? '', search),
    enabled: forgeId !== undefined,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  })

const onboardingKey = ['onboarding'] as const

/** Whether the viewer can add repositories with their own GitLab account. */
export const useOnboarding = () =>
  useQuery({ queryKey: [...onboardingKey, 'state'], queryFn: api.onboarding })

/** Runs a read made as the viewer; when their connection ended (409), the state is read again. */
function useAsViewer() {
  const client = useQueryClient()
  return async <T>(read: Promise<T>): Promise<T> => {
    try {
      return await read
    } catch (error) {
      if (error instanceof ApiError && error.status === 409)
        void client.invalidateQueries({ queryKey: [...onboardingKey, 'state'] })
      throw error
    }
  }
}

/** Repositories the viewer may add, filtered by `search`. */
export const useOnboardingRepositories = (search: string, enabled: boolean) => {
  const asViewer = useAsViewer()
  return useQuery({
    queryKey: [...onboardingKey, 'repositories', search],
    queryFn: () => asViewer(api.onboardingRepositories(search)),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  })
}

/** How the viewer and the bot stand on the picked repositories. */
export const useOnboardingCheck = (paths: readonly string[], enabled: boolean) => {
  const asViewer = useAsViewer()
  return useQuery({
    queryKey: [...onboardingKey, 'check', paths],
    queryFn: () => asViewer(api.onboardingCheck(paths)),
    enabled: enabled && paths.length > 0,
    retry: false,
  })
}

/** Where the private packages of the picked repositories come from. */
export const useOnboardingPackages = (paths: readonly string[], enabled: boolean) => {
  const asViewer = useAsViewer()
  return useQuery({
    queryKey: [...onboardingKey, 'packages', paths],
    queryFn: () => asViewer(api.onboardingPackages(paths)),
    enabled: enabled && paths.length > 0,
    retry: false,
  })
}

/** Invites the bot to several repositories one by one; the paths that failed, with the reason. */
export function useOnboardingInvite() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({
      paths,
      purpose,
    }: {
      paths: readonly string[]
      purpose: OnboardingInviteInput['purpose']
    }) => {
      const failed: { path: string; error: unknown }[] = []
      for (const path of paths)
        // oxlint-disable-next-line no-await-in-loop -- one invitation at a time
        await api
          .onboardingInvite({ path, purpose })
          .catch((error: unknown) => failed.push({ path, error }))
      return failed
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: [...onboardingKey, 'check'] }),
        client.invalidateQueries({ queryKey: [...onboardingKey, 'packages'] }),
      ]),
  })
}

/** Adds the picked repositories; everything the viewer may see is read again. */
export function useOnboardingAdd() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.onboardingAdd,
    onSuccess: async () => {
      client.removeQueries({ queryKey: [...onboardingKey, 'repositories'] })
      await client.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== onboardingKey[0],
      })
    },
  })
}

/** Checks up to 50 paths at once against the forge's token; results are not cached. */
export const useCheckRepoAccess = () =>
  useMutation({
    mutationFn: ({ forgeId, paths }: { forgeId: string; paths: readonly string[] }) =>
      api.checkRepoAccess(forgeId, { paths: [...paths] }),
  })

/**
 * A counter bumped after the avatar of `repo` changed, so `<img>`s showing it reload; 0 until then.
 * Lives only in the query cache.
 */
export const useRepoAvatarVersion = (repo: RepoRef) =>
  useQuery({
    queryKey: ['repo-avatar', 'version', repoKey(repo)],
    queryFn: () => 0,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data ?? 0

/** Where a repository's avatar comes from: uploaded, the forge's, or generated. */
export const useRepoAvatarInfo = (repo: RepoRef) =>
  useQuery({
    queryKey: ['repo-avatar', 'info', repoKey(repo)],
    queryFn: () => api.repoAvatarInfo(repo),
  })

/** Upload or reset a repository's own avatar; reloads every image of it. */
export function useRepoAvatarMutations(repo: RepoRef) {
  const client = useQueryClient()
  const onSuccess = () => {
    client.setQueryData<number>(['repo-avatar', 'version', repoKey(repo)], (v = 0) => v + 1)
    void client.invalidateQueries({ queryKey: ['repo-avatar', 'info', repoKey(repo)] })
  }
  return {
    upload: useMutation({ mutationFn: (file: Blob) => api.setRepoAvatar(repo, file), onSuccess }),
    reset: useMutation({ mutationFn: () => api.removeRepoAvatar(repo), onSuccess }),
  }
}

/**
 * The repository hub's header and Overview: health strip, cards, freshness records, delivery data.
 * Not fetched while `enabled` is false (the reader lacks `analyses:read`).
 */
export const useRepoOverview = (repo: RepoRef, enabled = true) =>
  useQuery({
    queryKey: ['repo-page', 'overview', repoKey(repo)],
    queryFn: () => api.repoOverview(repo),
    staleTime: 60_000,
    enabled,
  })

/**
 * Review runs on readable repositories, newest first, one page per `limit` (server default when
 * absent); further pages continue from the previous page's `nextBefore`.
 */
export const useReviews = (query: Omit<ReviewQuery, 'before'> = {}, enabled = true) =>
  useInfiniteQuery({
    queryKey: ['reviews', 'list', query],
    queryFn: ({ pageParam }) =>
      api.reviews({ ...query, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextBefore,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    enabled,
  })

/**
 * Review jobs running, queued and just finished; every 3 seconds while one runs or waits, else
 * every 30 seconds.
 */
export const useReviewsLive = (
  query: { scope?: ReviewScope; period?: ActivityPeriod; repo?: RepoRef } = {},
  enabled = true,
) =>
  useQuery({
    queryKey: ['reviews', 'live', query.scope, query.period, query.repo && repoKey(query.repo)],
    queryFn: () =>
      api.reviewsLive({
        ...(query.scope && { scope: query.scope }),
        ...(query.period && { period: query.period }),
        ...(query.repo && { repo: repoKey(query.repo) }),
      }),
    placeholderData: keepPreviousData,
    refetchInterval: (state) =>
      (state.state.data?.running.length ?? 0) + (state.state.data?.queued.length ?? 0) > 0
        ? 3_000
        : 30_000,
    enabled,
  })

/** One review run with its findings; disabled without an id. */
export const useReview = (analysisId: string | undefined) =>
  useQuery({
    queryKey: ['reviews', 'detail', analysisId ?? 'none'],
    queryFn: () => api.review(analysisId!),
    enabled: analysisId !== undefined,
    staleTime: 5 * 60_000,
  })

/** Analyzers jobs can run, with their option schemas; `enabled` is false without jobs. */
export const useJobAnalyzers = () =>
  useQuery({
    queryKey: [...keys.jobs, 'analyzers'],
    queryFn: api.jobAnalyzers,
    staleTime: Infinity,
  })

const activeStatus = (status: string) => status === 'queued' || status === 'running'

/**
 * Jobs, newest first, a page at a time (paged by `before`); refreshes every few seconds while
 * some are queued or running. Off while `enabled` is false.
 */
export function useJobs(filter: JobQuery = {}, enabled = true, pageSize = 50) {
  return useInfiniteQuery({
    queryKey: [
      ...keys.jobs,
      'list',
      { ...filter, ...(filter.repo && { repo: repoKey(filter.repo) }) },
      pageSize,
    ],
    queryFn: ({ pageParam }) =>
      api.jobs({ ...filter, limit: pageSize, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last.jobs.length < pageSize ? undefined : last.jobs.at(-1)?.createdAt,
    placeholderData: keepPreviousData,
    enabled,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.jobs.some((job) => activeStatus(job.status)))
        ? 3_000
        : 30_000,
  })
}

/**
 * Queue statistics over the jobs the viewer may read (narrowed to `repos` when given), with live
 * workers for viewers who read every job; refreshes every 10 seconds.
 */
export const useJobStats = (repos?: readonly string[], enabled = true) =>
  useQuery({
    queryKey: [...keys.jobs, 'stats', repos?.join(',') ?? ''],
    queryFn: () => api.jobStats(repos ? { repos } : {}),
    placeholderData: keepPreviousData,
    enabled,
    refetchInterval: 10_000,
  })

/** How many jobs match `filter` created since `filter.since`, by status (`GET /api/jobs/count`). */
export const useJobCount = (filter: JobQuery & { since?: string }, enabled = true) =>
  useQuery({
    queryKey: [...keys.jobs, 'count', filter],
    queryFn: () => api.jobCount(filter),
    placeholderData: keepPreviousData,
    enabled,
  })

/** Repositories and fleets with jobs the viewer may read. */
export const useJobTargets = () =>
  useQuery({ queryKey: [...keys.jobs, 'targets'], queryFn: api.jobTargets, staleTime: 60_000 })

/** Failed jobs of the last `days` grouped by analyzer and failure signature. */
export const useJobFailures = (
  filter: { days?: number; analyzer?: string; repos?: readonly string[] },
  enabled = true,
) =>
  useQuery({
    queryKey: [...keys.jobs, 'failures', filter],
    queryFn: () => api.jobFailures(filter),
    placeholderData: keepPreviousData,
    enabled,
  })

/** Why a job ran and, while queued, what it waits for; refreshes with the job. */
export const useJobWhy = (jobId: string, status: string) =>
  useQuery({
    queryKey: [...keys.jobs, 'why', jobId, status],
    queryFn: () => api.jobWhy(jobId),
    refetchInterval: status === 'queued' ? 5_000 : false,
  })

/** The agent runs of a job with their cost; refreshes while the job runs. */
export const useJobRuns = (jobId: string, live: boolean) =>
  useQuery({
    queryKey: [...keys.jobs, 'runs', jobId],
    queryFn: () => api.jobRuns(jobId),
    refetchInterval: live ? 5_000 : false,
  })

/** One agent run's transcript of a job, loaded when opened. */
export const useJobTranscript = (jobId: string, ref: string | undefined) =>
  useQuery({
    queryKey: [...keys.jobs, 'transcript', jobId, ref ?? ''],
    queryFn: () => api.jobTranscript(jobId, ref ?? ''),
    enabled: ref !== undefined,
    staleTime: Infinity,
  })

/** Queues one analyzer for past releases; refreshes job lists. */
export function useBackfillAnalyses() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: AnalysisBackfillInput) => api.backfillAnalyses(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.jobs }),
  })
}

/** One job with its attempts; refreshes while it is queued or running. */
export const useJob = (jobId: string | undefined) =>
  useQuery({
    queryKey: [...keys.jobs, 'detail', jobId ?? ''],
    queryFn: () => api.job(jobId ?? ''),
    enabled: jobId !== undefined,
    refetchInterval: (query) =>
      query.state.data && activeStatus(query.state.data.status) ? 2_000 : false,
  })

/**
 * The last `tail` lines of one attempt's log; while `live` (the attempt is running) it refreshes
 * every 2 seconds until the worker closed the log, and once more when `live` turns off.
 */
export const useJobLog = (jobId: string, attempt: number, live: boolean, tail = 1000) =>
  useQuery({
    queryKey: [...keys.jobs, 'log', jobId, attempt, tail, live],
    queryFn: () => api.jobLog(jobId, { attempt, tail }),
    enabled: attempt > 0,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (live && !query.state.data?.complete ? 2_000 : false),
  })

/** Queue and cancel jobs; each refreshes every job list. */
export function useJobMutations() {
  const client = useQueryClient()
  const onSuccess = () => client.invalidateQueries({ queryKey: keys.jobs })
  return {
    create: useMutation({ mutationFn: (input: CreateJobInput) => api.createJob(input), onSuccess }),
    cancel: useMutation({ mutationFn: (id: string) => api.cancelJob(id), onSuccess }),
  }
}

/** One period of AI usage at a glance (default this week); needs `ai:read`. */
export const useAiOverview = (enabled = true, query: AiOverviewQuery = {}) =>
  useQuery({
    queryKey: [...keys.ai, 'overview', query],
    queryFn: () => api.aiOverview(query),
    enabled,
  })

/** Reviews › Statistics for one period and scope; off while `enabled` is false. */
export const useReviewAnalytics = (
  query: Parameters<typeof api.reviewAnalytics>[0],
  enabled = true,
) =>
  useQuery({
    queryKey: ['reviews', 'analytics', query],
    queryFn: () => api.reviewAnalytics(query),
    placeholderData: keepPreviousData,
    enabled,
  })

/** AI usage sums grouped by `groupBy` (comma list of dimensions); off while `enabled` is false. */
export const useAiUsage = (filter: AiUsageQuery & { groupBy?: string }, enabled = true) =>
  useQuery({
    queryKey: [...keys.ai, 'usage', filter],
    queryFn: () => api.aiUsage(filter),
    placeholderData: keepPreviousData,
    enabled,
  })

/** Individual AI runs, newest first, paged by time. */
export function useAiRuns(filter: AiUsageQuery, pageSize = 50) {
  return useInfiniteQuery({
    queryKey: [...keys.ai, 'runs', filter],
    queryFn: ({ pageParam }) =>
      api.aiRuns({ ...filter, limit: pageSize, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next,
  })
}

/** History events the caller may see, newest first, paged by cursor; off while `enabled` is false. */
export function useHistory(filter: HistoryQuery, enabled = true, pageSize = 50) {
  return useInfiniteQuery({
    queryKey: [...keys.history, 'list', filter],
    queryFn: ({ pageParam }) =>
      api.history({ ...filter, limit: pageSize, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  })
}

/** The repositories the caller's History covers and whether it sees instance-level events. */
export const useHistoryScope = () =>
  useQuery({ queryKey: [...keys.history, 'scope'], queryFn: api.historyScope })

/** Checks the audit log's hash chain. */
export const useVerifyAuditLog = () =>
  useMutation({
    mutationFn: (range: { fromSeq?: number; toSeq?: number } = {}) => api.verifyAuditLog(range),
  })

/** Space used by the store, artifacts, caches and checkouts; needs global `settings:read`. */
export const useStorage = (enabled = true) =>
  useQuery({ queryKey: keys.storage, queryFn: api.storage, enabled })

/** Clears one storage area; refreshes the overview. */
export function useClearStorage() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input?: ClearStorageInput }) =>
      api.clearStorage(id, input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.storage }),
  })
}

/** Size, tables, indexes, growth and advice of the store's database; needs global `settings:read`. */
export const useDatabase = () =>
  useQuery({ queryKey: keys.database, queryFn: api.database, refetchInterval: 60_000 })

/** Statement statistics of the database, top `limit` by `sort`; off until `enabled`. */
export const useDatabaseQueries = (sort: DatabaseQuerySort, enabled: boolean, limit = 100) =>
  useQuery({
    queryKey: [...keys.database, 'queries', sort, limit],
    queryFn: () => api.databaseQueries({ sort, limit }),
    enabled,
    refetchInterval: 30_000,
  })

/** Live client connections, refreshed every 5 seconds while `enabled`. */
export const useDatabaseSessions = (enabled: boolean) =>
  useQuery({
    queryKey: [...keys.database, 'sessions'],
    queryFn: api.databaseSessions,
    enabled,
    refetchInterval: 5_000,
  })

/** Clears statement statistics; refreshes the page. */
export function useResetDatabaseQueries() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.resetDatabaseQueries,
    onSuccess: () => client.invalidateQueries({ queryKey: keys.database }),
  })
}

/** The egress proxy's download cache; needs global `settings:read`. */
export const useEgressCache = () =>
  useQuery({ queryKey: keys.egressCache, queryFn: api.egressCache, refetchInterval: 30_000 })

/** Deletes cache entries, a whole kind or everything; refreshes the cache view. */
export function useDeleteEgressCache() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: DeleteEgressCacheInput) => api.deleteEgressCache(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.egressCache }),
  })
}

/** What the library index holds, its last run and the run going on; global `settings:read`. */
export const useLibraryIndex = (query: { q?: string; ecosystem?: string }) =>
  useQuery({
    queryKey: [...keys.libraries, 'index', query.q ?? '', query.ecosystem ?? ''],
    queryFn: () => api.libraryIndex(query),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    refetchInterval: (state) => (state.state.data?.progress ? 10_000 : false),
  })

/** Use and live limits of the GitHub tokens over the last `days`; refreshed every minute. */
export const useGitHubTokens = (days: number, enabled = true) =>
  useQuery({
    queryKey: [...keys.libraries, 'github', days],
    queryFn: () => api.githubTokens(days),
    placeholderData: keepPreviousData,
    enabled,
    retry: false,
    refetchInterval: 60_000,
  })

/** Starts an indexing run unless one is going; refreshes the library views. */
export function useReindexLibraries() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.reindexLibraries,
    onSuccess: () => client.invalidateQueries({ queryKey: keys.libraries }),
  })
}

/** Whether Slack app tokens are stored, and the review status emoji. */
export const useSlackSettings = (enabled: boolean) =>
  useQuery({ queryKey: keys.slack, queryFn: api.slackSettings, enabled })

/** Store or forget the Slack app tokens, or set its status emoji; each answers with the new settings. */
export function useSlackMutations() {
  const client = useQueryClient()
  const onSuccess = (view: SlackSettingsView) => client.setQueryData(keys.slack, view)
  return {
    connect: useMutation({ mutationFn: api.connectSlack, onSuccess }),
    disconnect: useMutation({ mutationFn: api.disconnectSlack, onSuccess }),
    setEmoji: useMutation({ mutationFn: api.setSlackEmoji, onSuccess }),
  }
}

export const useUsers = (enabled = true) =>
  useQuery({ queryKey: keys.users, queryFn: api.users, enabled })

/** Creating agents, changing people, issuing agent login links; each refreshes the user list. */
export function useUserMutations() {
  const client = useQueryClient()
  const onSuccess = () => client.invalidateQueries({ queryKey: keys.users })
  return {
    createAgent: useMutation({
      mutationFn: (input: CreateAgentInput) => api.createAgent(input),
      onSuccess,
    }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: UpdateUserInput }) =>
        api.updateUser(id, input),
      onSuccess,
    }),
    loginLink: useMutation({
      mutationFn: ({ id, input }: { id: string; input: LoginLinkInput }) =>
        api.loginLink(id, input),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.deleteUser(id), onSuccess }),
    removeLegacy: useMutation({ mutationFn: () => api.deleteLegacyUsers(), onSuccess }),
  }
}

/** A user's repository access from forge roles; needs `users:read`. */
export const useUserAccess = (userId: string, enabled = true) =>
  useQuery({
    queryKey: [...keys.users, 'access', userId],
    queryFn: () => api.userAccess(userId),
    enabled,
  })

/** The last access sweep and whether a panel forge serves the sign-in GitLab. */
export const useAccessStatus = (enabled = true) =>
  useQuery({ queryKey: [...keys.users, 'access-status'], queryFn: api.accessStatus, enabled })

/** Runs the access sweep now and refreshes people and the status. */
export function useSyncAccess() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.syncAccess(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.users }),
  })
}

/** The signed-in user's own account and repository access, with the `users` provider only. */
export const useAccount = () => useQuery({ queryKey: keys.account, queryFn: api.account })

/** Renames the signed-in user. */
export function useRenameSelf() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => api.renameSelf({ name }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: keys.account })
      await client.invalidateQueries({ queryKey: keys.me })
    },
  })
}

/** Rerolls the signed-in user's avatar; `null` goes back to the default. */
export function useSetAvatar() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (seed: string | null) => api.setAvatar(seed),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: keys.me })
      await client.invalidateQueries({ queryKey: keys.account })
      await client.invalidateQueries({ queryKey: keys.users })
      await client.invalidateQueries({ queryKey: keys.history })
    },
  })
}

/** The signed-in principal's own UI preferences, such as its repository filter. */
export const usePreferences = () =>
  useQuery({ queryKey: keys.preferences, queryFn: api.preferences, staleTime: 5 * 60_000 })

/** The caller's ranked repositories of one period; off without a period. */
export const useMyActivity = (period: ActivityPeriod | undefined) =>
  useQuery({
    queryKey: ['me', 'activity', period ?? 'none'],
    queryFn: () => api.myActivity(period!),
    enabled: period !== undefined,
    staleTime: 5 * 60_000,
  })

/** Saves the signed-in principal's preferences; `repoFilter: null` goes back to the default. */
export function useSetPreferences() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: UserPreferencesInput) => api.setPreferences(input),
    onSuccess: (saved) => client.setQueryData(keys.preferences, saved),
  })
}

/** Hides the Overview's MCP banner for the signed-in principal, then refreshes Home. */
export function useHideMcpBanner() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.setPreferences({ mcpBannerHidden: true }),
    onSuccess: async (saved) => {
      client.setQueryData(keys.preferences, saved)
      await client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

/** Sign-out; it refreshes `useMe` and drops cached data. */
export function useAuthMutations() {
  const client = useQueryClient()
  const onSuccess = async () => {
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== keys.me[0] })
    await client.invalidateQueries({ queryKey: keys.me })
  }
  return {
    logout: useMutation({
      mutationFn: (url: string) => api.logout(url),
      onSuccess: async () => {
        clearRecent(browserStorage())
        await onSuccess()
      },
    }),
  }
}

/** Packages of the API catalog, newest version each; filtered by a substring when `q` is set. */
export const usePublicApiPackages = (q?: string) =>
  useQuery({
    queryKey: ['public-api', 'packages', q ?? ''],
    queryFn: () => api.publicApiPackages(q),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

/** One version of a package in full, with every recorded version. */
export const usePublicApiPackage = (query: { name: string; version?: string; repo?: string }) =>
  useQuery({
    queryKey: ['public-api', 'package', query.name, query.version ?? '', query.repo ?? ''],
    queryFn: () => api.publicApiPackage(query),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })

/** What changed between two versions; `from` defaults to the release before `to`. */
export const usePublicApiDiff = (
  query: { name: string; from?: string; to?: string; repo?: string },
  enabled = true,
) =>
  useQuery({
    queryKey: [
      'public-api',
      'diff',
      query.name,
      query.from ?? '',
      query.to ?? '',
      query.repo ?? '',
    ],
    queryFn: () => api.publicApiDiff(query),
    staleTime: 60_000,
    retry: false,
    enabled,
  })

/** Exported names across the catalog with facet counts; idle until there is a query. */
export const usePublicApiSearch = (query: Omit<PublicApiSearchQuery, 'limit'>, limit = 60) =>
  useQuery({
    queryKey: [
      'public-api',
      'search',
      query.q,
      query.package ?? '',
      query.repo ?? '',
      query.subpath ?? '',
      query.kind ?? '',
      query.match ?? '',
      limit,
    ],
    queryFn: () => api.publicApiSearch({ ...query, limit }),
    placeholderData: keepPreviousData,
    enabled: query.q.trim().length > 0,
    staleTime: 30_000,
  })

/** One exported name with its declaration, docs and history; idle while `query` is undefined. */
export const usePublicApiSymbol = (query: PublicApiSymbolQuery | undefined) =>
  useQuery({
    queryKey: [
      'public-api',
      'symbol',
      query?.package ?? '',
      query?.name ?? '',
      query?.subpath ?? '',
      query?.version ?? '',
      query?.repo ?? '',
      query?.limit ?? 0,
    ],
    queryFn: () => api.publicApiSymbol(query!),
    enabled: query !== undefined,
    staleTime: 60_000,
    retry: false,
  })

/** Who uses a package across repositories and which of its exports, members and props. */
export const usePackageUsage = (name: string) =>
  useQuery({
    queryKey: ['public-api', 'usages', 'package', name],
    queryFn: () => api.packageUsage(name),
    staleTime: 60_000,
  })

/** Uses of a package with snippets; idle while `enabled` is false. */
export const useUsageSites = (
  query: {
    package: string
    export?: string
    member?: string
    prop?: string
    kind?: string
    repo?: string
  },
  enabled = true,
) =>
  useQuery({
    queryKey: [
      'public-api',
      'usages',
      'sites',
      query.package,
      query.export ?? '',
      query.member ?? '',
      query.prop ?? '',
      query.kind ?? '',
      query.repo ?? '',
    ],
    queryFn: () => api.usageSites({ ...query, limit: 100 }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    enabled,
  })

export function usePublicApiRescan() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: api.publicApiRescan,
    onSuccess: () => client.invalidateQueries({ queryKey: ['public-api'] }),
  })
}

/** The caller's MCP tokens. */
export const useMcpTokens = () => useQuery({ queryKey: ['mcp', 'tokens'], queryFn: api.mcpTokens })

export function useCreateMcpToken() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateMcpTokenInput) => api.createMcpToken(input),
    onSuccess: () => client.invalidateQueries({ queryKey: ['mcp', 'tokens'] }),
  })
}

export function useRevokeMcpToken() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (tokenId: string) => api.revokeMcpToken(tokenId),
    onSuccess: () => client.invalidateQueries({ queryKey: ['mcp', 'tokens'] }),
  })
}

/** Changes how one of the caller's tokens reports exposed secrets; never audited. */
export function useUpdateMcpToken() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ tokenId, input }: { tokenId: string; input: UpdateMcpTokenInput }) =>
      api.updateMcpToken(tokenId, input),
    onSuccess: () => client.invalidateQueries({ queryKey: ['mcp', 'tokens'] }),
  })
}

/** Secret reports agents sent (`credentials:read` on everything); 404 while the feature is off. */
export const useSecretReports = () =>
  useQuery({ queryKey: ['secret-reports', 'list'], queryFn: api.secretReports, retry: false })

/** Changes a secret report's status or note (`credentials:write` on everything). */
export function useUpdateSecretReport() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ reportId, input }: { reportId: string; input: UpdateSecretReportInput }) =>
      api.updateSecretReport(reportId, input),
    onSuccess: () => client.invalidateQueries({ queryKey: ['secret-reports', 'list'] }),
  })
}

/** The Secret Reports License text; fetched only when `enabled` (the dialog is open). */
export const useSecretReportsLicense = (enabled: boolean) =>
  useQuery({
    queryKey: ['secret-reports', 'license'],
    queryFn: api.secretReportsLicense,
    enabled,
    staleTime: Infinity,
  })

/** The tools the MCP endpoint offers the caller, with their arguments. */
export const useMcpTools = () =>
  useQuery({ queryKey: ['mcp', 'tools'], queryFn: api.mcpTools, staleTime: 5 * 60_000 })

/** MCP calls of the last `days` days; refreshes every half minute. */
export const useMcpUsage = (days: number) =>
  useQuery({
    queryKey: ['mcp', 'usage', days],
    queryFn: () => api.mcpUsage(days),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  })

const deployActive = (state: DeployState | undefined) =>
  state?.environments.some((env) => env.status === 'pending' || env.status === 'running') ?? false

/**
 * Release cards of every repository with releases on, from the server's snapshot; refetches every
 * minute, every 3 s while the server reads the forges.
 */
export const useReleaseOverview = (activity?: ActivityPeriod) =>
  useQuery({
    queryKey: [...keys.releaseOverview, activity ?? 'all'],
    queryFn: () => api.releaseOverview(false, activity),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.refreshing ? 3_000 : 60_000),
  })

/** Past versions of one repository, newest first, a page at a time; the first page carries `next`. */
export const useReleaseTimeline = (repo: RepoRef | undefined, pageSize = 10) =>
  useInfiniteQuery({
    queryKey: repo ? keys.releaseTimeline(repo) : ['releases', 'timeline', 'none'],
    queryFn: ({ pageParam }) => api.releaseTimeline(repo!, pageParam, pageSize),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset,
    enabled: repo !== undefined,
  })

/** One version in full (entries, changelog, tasks, deploys); off while `tag` is unknown. */
export const useReleaseVersion = (repo: RepoRef, tag: string | undefined) =>
  useQuery({
    queryKey: keys.releaseVersion(repo, tag ?? ''),
    queryFn: () => api.releaseVersion(repo, tag!),
    enabled: tag !== undefined,
    staleTime: 5 * 60_000,
  })

/** Version tags (newest first) and the target and source branches a comparison can name. */
export const useReleaseRefs = (repo: RepoRef | undefined) =>
  useQuery({
    queryKey: repo ? keys.releaseRefs(repo) : ['releases', 'refs', 'none'],
    queryFn: () => api.releaseRefs(repo!),
    enabled: repo !== undefined,
    staleTime: 5 * 60_000,
  })

/**
 * Changes, tasks and dependency changes between `from` and `to` (server defaults when absent);
 * off without `repo`. Release actions do not refetch it.
 */
export const useReleaseCompare = (
  repo: RepoRef | undefined,
  range: { from?: string; to?: string } = {},
) =>
  useQuery({
    queryKey: repo ? keys.releaseCompare(repo, range.from, range.to) : ['release-compare', 'none'],
    queryFn: () => api.releaseCompare(repo!, range),
    enabled: repo !== undefined,
    staleTime: 5 * 60_000,
  })

/**
 * How the public API of the repository's own packages changed between `from` and `to`, from
 * stored api-surface records, with the uses in other repositories each change touches and the
 * snapshot jobs of the ends it lacks; off without `repo`, polls every 5 seconds while a snapshot
 * job is queued or running, and until `pollUntil` (epoch ms), for jobs queued in the background.
 */
export const useReleaseCompareApi = (
  repo: RepoRef | undefined,
  range: { from?: string; to?: string } = {},
  pollUntil?: number,
) =>
  useQuery({
    queryKey: repo
      ? keys.releaseCompareApi(repo, range.from, range.to)
      : ['release-compare', 'api', 'none'],
    queryFn: () => api.releaseCompareApi(repo!, range),
    enabled: repo !== undefined,
    staleTime: 5 * 60_000,
    refetchInterval: (query) =>
      query.state.data?.snapshots?.some(
        (item) => item.status === 'queued' || item.status === 'running',
      ) ||
      (pollUntil !== undefined && Date.now() < pollUntil)
        ? 5_000
        : false,
  })

/**
 * Queues an api-surface snapshot at each of `refs` of a repository (one job per ref) and refetches
 * the comparisons' public API so their progress shows.
 */
export function useSnapshotCompareRefs() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ repo, refs }: { repo: string; refs: readonly string[] }) =>
      Promise.all(refs.map((ref) => api.createJob({ analyzer: 'api-surface', repo, ref }))),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['release-compare', 'api'] }),
        client.invalidateQueries({ queryKey: keys.jobs }),
      ]),
  })
}

/**
 * What changed in one dependency between two of its versions and the uses it breaks, as the
 * `package_changes` tool answers it; loads only while `enabled` (a row is expanded).
 */
export const useReleaseComparePackage = (
  repo: RepoRef | undefined,
  input: { package: string; ecosystem?: 'npm' | 'Go'; from?: string; to?: string },
  enabled: boolean,
) =>
  useQuery({
    queryKey: repo
      ? keys.releaseComparePackage(repo, input.package, input.ecosystem, input.from, input.to)
      : ['release-compare', 'package', 'none'],
    queryFn: () => api.releaseComparePackage(repo!, input),
    enabled: enabled && repo !== undefined,
    staleTime: 30 * 60_000,
  })

/**
 * Where the AI description of `from`..`to` stands, for one `code` flag or, without one, the
 * running or newest finished one; off without `repo`, polls every 3 seconds while it runs.
 */
export const useReleaseCompareSummary = (
  repo: RepoRef | undefined,
  range: { from?: string; to?: string } = {},
  code?: boolean,
) =>
  useQuery({
    queryKey: repo
      ? keys.releaseCompareSummary(repo, range.from, range.to, code)
      : ['release-compare', 'summary', 'none'],
    queryFn: () => api.releaseCompareSummary(repo!, range, code),
    enabled: repo !== undefined,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 3_000 : false),
  })

/**
 * Starts the AI description of a comparison in the background, or joins the one already running,
 * and refetches the description states.
 */
export function useStartReleaseCompareSummary() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: ReleaseCompareSummaryInput) => api.startReleaseCompareSummary(input),
    onSuccess: () => client.invalidateQueries({ queryKey: ['release-compare', 'summary'] }),
  })
}

/**
 * Where the AI breaking-change check of `from`..`to` stands; off without `repo`, polls every
 * 3 seconds while the check is queued or running.
 */
export const useReleaseCompareCheck = (
  repo: RepoRef | undefined,
  range: { from?: string; to?: string } = {},
) =>
  useQuery({
    queryKey: repo
      ? keys.releaseCompareCheck(repo, range.from, range.to)
      : ['release-compare', 'check', 'none'],
    queryFn: () => api.releaseCompareCheck(repo!, range),
    enabled: repo !== undefined,
    refetchInterval: (query) =>
      query.state.data?.status === 'queued' || query.state.data?.status === 'running'
        ? 3_000
        : false,
  })

/**
 * Queues the AI breaking-change check of a range (`force` runs it again over a finished one) and
 * refetches that range's check status.
 */
export function useStartReleaseCompareCheck() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: ReleaseCompareCheckInput) => api.startReleaseCompareCheck(input),
    onSuccess: () => client.invalidateQueries({ queryKey: ['release-compare', 'check'] }),
  })
}

/** Release page data of one repository; polls while a deploy of the latest version runs. */
export const useReleaseRepo = (repo: RepoRef | undefined) =>
  useQuery({
    queryKey: repo ? keys.releaseRepo(repo) : ['releases', 'repo', 'none'],
    queryFn: () => api.releaseRepo(repo!),
    enabled: repo !== undefined,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (deployActive(query.state.data?.deploy) ? 5_000 : 60_000),
  })

/**
 * The flow suggested for a repository from what it already does; read from the forge only while
 * `enabled` and on an explicit refetch, never by invalidating release queries.
 */
export const useReleaseDetect = (repo: RepoRef | undefined, enabled: boolean) =>
  useQuery({
    queryKey: repo ? keys.releaseDetect(repo) : ['release-detect', 'none'],
    queryFn: () => api.releaseDetect(repo!),
    enabled: enabled && repo !== undefined,
    staleTime: Infinity,
    retry: false,
  })

/** Deploy state of one version; polls while a job is pending or running. */
export const useReleaseDeploy = (repo: RepoRef, tag: string | undefined, initial?: DeployState) =>
  useQuery({
    queryKey: keys.releaseDeploy(repo, tag ?? ''),
    queryFn: () => api.releaseDeploy(repo, tag!),
    enabled: tag !== undefined,
    ...(initial && initial.tag === tag ? { initialData: initial } : {}),
    refetchInterval: (query) => (deployActive(query.state.data) ? 5_000 : 30_000),
  })

/**
 * Releases › QA tasks of the last `days`; asks again every 3 s while the server still reads
 * repositories, else every 2 minutes.
 */
export const useQaTasks = (days: number, activity?: ActivityPeriod) =>
  useQuery({
    queryKey: [...keys.qaTasks(days), activity ?? 'all'],
    queryFn: () => api.qaTasks(days, activity),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => ((query.state.data?.repos.pending ?? 0) > 0 ? 3_000 : 120_000),
  })

/** One QA task with its changes and summary; asks again while repositories are still read. */
export const useQaTask = (key: string) =>
  useQuery({
    queryKey: keys.qaTask(key),
    queryFn: () => api.qaTask(key),
    refetchInterval: (query) => ((query.state.data?.pending ?? 0) > 0 ? 3_000 : false),
  })

/** Writes a new AI summary of a QA task; puts it into the task and refreshes the lists. */
export function useSummarizeQaTask(key: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.summarizeQaTask(key),
    onSuccess: (summary) => {
      client.setQueryData<QaTaskView>(keys.qaTask(key), (view) =>
        view ? { ...view, summary } : view,
      )
      return client.invalidateQueries({ queryKey: keys.qa })
    },
  })
}

/** Rereads the release overview from the forge now instead of waiting for the next refresh. */
export function useReleaseRefresh() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.releaseOverview(true),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.releaseOverview }),
  })
}

export const useJiraOverview = () =>
  useQuery({
    queryKey: keys.jiraOverview,
    queryFn: () => api.jiraOverview(),
    refetchInterval: 60_000,
  })

export function useUpdateJiraDefaults() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: JiraDefaultsInput) => api.putJiraDefaults(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.jira }),
  })
}

export function useRotateJiraWebhook() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.rotateJiraWebhook(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.jiraOverview }),
  })
}

export const useJiraBoards = () =>
  useQuery({
    queryKey: keys.jiraBoards,
    queryFn: () => api.jiraBoards(),
    placeholderData: keepPreviousData,
  })

export const useJiraMyProjects = (days = 90, enabled = true) =>
  useQuery({
    queryKey: keys.jiraMyProjects(days),
    queryFn: () => api.jiraMyProjects(days),
    enabled,
    staleTime: 5 * 60_000,
  })

export function useRefreshJiraBoards() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.refreshJiraBoards(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.jira }),
  })
}

export const useJiraBoard = (boardId: number | undefined) =>
  useQuery({
    queryKey: keys.jiraBoard(boardId ?? 0),
    queryFn: () => api.jiraBoard(boardId!),
    enabled: boardId !== undefined && boardId !== 0,
  })

export function useUpdateJiraBoard() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ boardId, input }: { boardId: number; input: UpdateJiraBoardInput }) =>
      api.updateJiraBoard(boardId, input),
    onSuccess: (_, { boardId }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.jiraBoards }),
        client.invalidateQueries({ queryKey: keys.jiraBoard(boardId) }),
        client.invalidateQueries({ queryKey: keys.jiraOverview }),
      ]),
  })
}

export const useJiraDeliveries = (
  filter: {
    boardId?: number
    status?: JiraQaDeliveryStatus
    issueKey?: string
    limit?: number
  } = {},
) =>
  useQuery({
    queryKey: keys.jiraDeliveries(filter),
    queryFn: () => api.jiraDeliveries(filter),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  })

export const useJiraKnowledge = (enabled = true) =>
  useQuery({
    queryKey: keys.jiraKnowledge,
    queryFn: () => api.jiraKnowledge(),
    enabled,
    refetchInterval: (query) => (query.state.data?.running ? 10_000 : 30_000),
  })

export function useSyncJiraKnowledge() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { rebuild?: boolean } = {}) => api.syncJiraKnowledge(input),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.jiraKnowledge }),
        client.invalidateQueries({ queryKey: keys.jiraOverview }),
        client.invalidateQueries({ queryKey: keys.slackOpsOverview }),
        client.invalidateQueries({ queryKey: ['limits', 'usage'] }),
      ]),
  })
}

export const usePreviewJiraIssue = () =>
  useMutation({
    mutationFn: (input: JiraPreviewInput) => api.previewJiraIssue(input),
  })

export function usePostJiraIssue() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: JiraPreviewInput) => api.postJiraIssue(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.jira }),
  })
}

export const useJiraCredentialAccount = (credentialId: string, enabled = true) =>
  useQuery({
    queryKey: keys.jiraCredentialAccount(credentialId),
    queryFn: () => api.jiraCredentialAccount(credentialId),
    enabled: Boolean(credentialId) && enabled,
    staleTime: 5 * 60_000,
    retry: false,
  })

export function useSetJiraCredentialAvatar() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ credentialId, file }: { credentialId: string; file: File }) =>
      api.setJiraCredentialAvatar(credentialId, file),
    onSuccess: (account, { credentialId }) => {
      client.setQueryData(keys.jiraCredentialAccount(credentialId), account)
      return client.invalidateQueries({ queryKey: keys.jiraOverview })
    },
  })
}

export const useMyJira = () =>
  useQuery({
    queryKey: keys.myJira,
    queryFn: () => api.myJira(),
    staleTime: 60_000,
  })

export function useConnectMyJira() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: MyJiraConnectInput) => api.connectMyJira(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myJira }),
  })
}

export function useDisconnectMyJira() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.disconnectMyJira(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myJira }),
  })
}

export const useMyFigma = () =>
  useQuery({
    queryKey: keys.myFigma,
    queryFn: () => api.myFigma(),
    staleTime: 60_000,
  })

export function useConnectMyFigma() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: MyFigmaConnectInput) => api.connectMyFigma(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myFigma }),
  })
}

export function useReindexMyFigma() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.reindexMyFigma(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myFigma }),
  })
}

export function useDisconnectMyFigma() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.disconnectMyFigma(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myFigma }),
  })
}

export const useMyGitLab = () =>
  useQuery({
    queryKey: keys.myGitLab,
    queryFn: () => api.myGitLab(),
    staleTime: 60_000,
  })

export function useConnectMyGitLabPat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: MyGitLabPatInput) => api.connectMyGitLabPat(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myGitLab }),
  })
}

export function useDisconnectMyGitLab() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.disconnectMyGitLab(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.myGitLab }),
  })
}

export const useSlackOpsOverview = () =>
  useQuery({
    queryKey: keys.slackOpsOverview,
    queryFn: () => api.slackOpsOverview(),
    refetchInterval: 60_000,
  })

export const useSlackOpsTemplates = () =>
  useQuery({
    queryKey: keys.slackOpsTemplates,
    queryFn: () => api.slackOpsTemplates(),
  })

export function useCreateSlackOpsTemplate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: SlackOpsPlaybookTemplateInput) => api.createSlackOpsTemplate(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOpsTemplates }),
  })
}

export function useUpdateSlackOpsTemplate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: SlackOpsPlaybookTemplateInput }) =>
      api.updateSlackOpsTemplate(id, input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOpsTemplates }),
  })
}

export function useDeleteSlackOpsTemplate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.deleteSlackOpsTemplate(id),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOpsTemplates }),
  })
}

export const useSlackOpsChannels = () =>
  useQuery({
    queryKey: keys.slackOpsChannels,
    queryFn: () => api.slackOpsChannels(),
    placeholderData: keepPreviousData,
  })

export function useRefreshSlackOpsChannels() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.refreshSlackOpsChannels(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOps }),
  })
}

export function useSyncSlackOpsKnowledge() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.syncSlackOpsKnowledge(),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOpsOverview }),
  })
}

export const useSlackOpsChannel = (channelId: string | undefined) =>
  useQuery({
    queryKey: keys.slackOpsChannel(channelId ?? ''),
    queryFn: () => api.slackOpsChannel(channelId!),
    enabled: Boolean(channelId),
  })

export function useUpdateSlackOpsChannel() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ channelId, input }: { channelId: string; input: UpdateSlackOpsChannelInput }) =>
      api.updateSlackOpsChannel(channelId, input),
    onSuccess: (_, { channelId }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.slackOpsChannels }),
        client.invalidateQueries({ queryKey: keys.slackOpsChannel(channelId) }),
        client.invalidateQueries({ queryKey: keys.slackOpsInspect(channelId) }),
        client.invalidateQueries({ queryKey: keys.slackOpsOverview }),
      ]),
  })
}

export const useSlackOpsInspect = (channelId: string | undefined, enabled = true) =>
  useQuery({
    queryKey: keys.slackOpsInspect(channelId ?? ''),
    queryFn: () => api.inspectSlackOpsChannel(channelId!),
    enabled: Boolean(channelId) && enabled,
    staleTime: 60_000,
  })

export const useSlackOpsMemories = (filter: { channelId?: string; repo?: string } = {}) =>
  useQuery({
    queryKey: keys.slackOpsMemories(filter),
    queryFn: () => api.slackOpsMemories(filter),
    placeholderData: keepPreviousData,
  })

export function useAddSlackOpsMemory() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: SlackOpsMemoryInput) => api.addSlackOpsMemory(input),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOps }),
  })
}

export function useDeleteSlackOpsMemory() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (memoryId: string) => api.deleteSlackOpsMemory(memoryId),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOps }),
  })
}

export const useSlackOpsActivity = (channelId?: string) =>
  useQuery({
    queryKey: keys.slackOpsActivity(channelId),
    queryFn: () => api.slackOpsActivity(channelId),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.active.length ? 3000 : 10_000),
  })

export function useCancelSlackOpsWatcher() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (watcherId: string) => api.cancelSlackOpsWatcher(watcherId),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.slackOps }),
  })
}
