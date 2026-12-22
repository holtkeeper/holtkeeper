import type {
  OnboardingAddInput,
  OnboardingAddResult,
  OnboardingCheck,
  OnboardingInviteInput,
  OnboardingPackages,
  OnboardingRepositoryList,
  OnboardingState,
  VirtualApprovalsFile,
  ApprovalsBannerBody,
  ApprovalsUpdateBody,
  ApprovalsView,
  ActivityPeriod,
  AtlassianKnowledgeStatusView,
  MyActivity,
  QaSummaryView,
  QaTaskList,
  QaTaskView,
  BranchesOverview,
  ReviewDetail,
  ReviewList,
  ReviewQuery,
  AgentTranscriptView,
  ReviewProposal,
  ReviewProposalList,
  ReviewProposalStatusBody,
  ReviewDefaultsBody,
  ReviewDefaultsView,
  ReviewRulesConventions,
  ReviewRulesEffective,
  ReviewRulesPageBody,
  ReviewRulesPageView,
  ReviewRulesHistory,
  ReviewRulesPreview,
  PickerFilesAnswer,
  PickerReposAnswer,
  RepoReviewInput,
  RepoReviewSettings,
  AnalysisBackfillInput,
  AnalysisBackfillStarted,
  SlackConnectInput,
  SlackEmojiInput,
  SlackOpsActivityView,
  SlackOpsChannelView,
  SlackOpsInspectedRepo,
  SlackOpsMemoryInput,
  SlackOpsMemoryRecord,
  SlackKnowledgeIndexView,
  SlackOpsOverview,
  SlackOpsPlaybookTemplate,
  SlackOpsPlaybookTemplateInput,
  SlackOpsWatcherRecord,
  SlackSettingsView,
  UpdateSlackOpsChannelInput,
  AiRunList,
  AiUsageBuckets,
  AiUsageOverview,
  ReviewAnalytics,
  AiUsagePeriodKind,
  AiWeekBreakdown,
  AuditVerifyResponse,
  ClearStorageInput,
  ClearStorageResult,
  DatabaseQueries,
  DatabaseQuerySort,
  DatabaseSessionsView,
  DatabaseView,
  DeleteEgressCacheInput,
  DeleteEgressCacheResult,
  EgressCacheView,
  CreateMcpTokenInput,
  CreateMcpTokenResult,
  McpTokenList,
  McpUsageOverview,
  SecretReportList,
  SecretReportView,
  SecretReportsLicense,
  UpdateMcpTokenInput,
  UpdateSecretReportInput,
  PublicApiDiff,
  PublicApiPackageDetail,
  PublicApiPackageList,
  PublicApiSearchResult,
  PublicApiMatch,
  PublicApiSymbol,
  FindingsResponse,
  LicensesOverview,
  DependencyApi,
  PackageUsageView,
  UsageSitesView,
  CreateJobInput,
  ForgeWebhookInput,
  ForgeWebhookResult,
  Job,
  JobAnalyzerList,
  JobCountView,
  JobFailureList,
  JobList,
  JobLog,
  JobRunList,
  JobStats,
  JobTargetList,
  JobWhy,
  RepoOverview,
  ReleaseOverview,
  ReleaseDetectView,
  ReleaseRepoView,
  ReleaseTimelineView,
  ReleaseVersionDetailView,
  ReleaseCompareApi,
  ReleaseCompareCheck,
  ReleaseCompareCheckInput,
  ReleaseCompareCheckStart,
  ReleaseComparePackage,
  ReleaseCompareRefs,
  ReleaseCompareSummaryInput,
  ReleaseCompareSummaryState,
  ReleaseCompareView,
  DeployState,
  RepoAvatarInfo,
  StorageOverview,
  AiCatalogProviderList,
  AnalysisDetail,
  AnalysisList,
  ApplyChangesInput,
  ApplyChangesResult,
  ConfigEntryList,
  ConfigEntryView,
  ForgeAccountView,
  ForgeRepositoryList,
  ForgeSshKeyInput,
  ForgeSshKeyResult,
  GitHubTokenUsage,
  FleetListingView,
  HistoryList,
  HomeView,
  LiveReviews,
  RepoFilter,
  RepoReviewSetup,
  ReviewScope,
  HistoryScope,
  AllowlistRenewInput,
  SnoozeInput,
  SnoozeList,
  PutConfigInput,
  CreateCredentialInput,
  CredentialList,
  CredentialTestInput,
  CredentialTestResult,
  CredentialView,
  DependencyDetail,
  DependencySearchResult,
  DependencyTable,
  DependencyUpgrade,
  StackOverview,
  LibraryIndexStatus,
  LibraryReindexResult,
  LibrarySearchResult,
  LinkResponse,
  MePrincipal,
  MeResponse,
  ProviderModelList,
  PutSettingInput,
  RepoAccessBatch,
  RepoAccessBatchInput,
  RepoList,
  RepoPollResult,
  RepoRef,
  RepoUpdatesView,
  RepoWebhookInput,
  ResolvedSettings,
  SetAvatarInput,
  SettingList,
  SettingView,
  UpdateCredentialInput,
  UpdateUserInput,
  UserList,
  UserPreferences,
  UserPreferencesInput,
  UserView,
  AccessStatusResponse,
  AccessSyncStatus,
  AccountView,
  CreateAgentInput,
  DeleteUsersResult,
  LoginLinkInput,
  RenameSelfInput,
  SignInProgress,
  UserAccessView,
  JiraBoardDetail,
  JiraBoardList,
  JiraCredentialAccountView,
  JiraDefaultsInput,
  JiraDeliveryList,
  JiraMyActiveProjects,
  JiraOverview,
  JiraPreviewInput,
  JiraPreviewResult,
  JiraQaDeliveryStatus,
  JiraWebhookSecretResult,
  MyFigmaConnectInput,
  MyFigmaConnectionView,
  MyGitLabConnectionView,
  MyGitLabPatInput,
  MyJiraConnectInput,
  MyJiraConnectionView,
  UpdateJiraBoardInput,
} from '@holtkeeper/api'

import { type McpTool, isModelVisibleTool } from '../lib/mcp.ts'
import { repoKey } from '../lib/repo.ts'
import type { ScopeFocus } from '../lib/scope.ts'
import { mcpRequest, request, uploadFile, urlOf } from './client.ts'

const id = (value: string) => encodeURIComponent(value)

/** Filters of the job list; `repos` are `forge:path` keys, `repo` wins over them. */
export interface JobQuery {
  status?: string
  repo?: RepoRef
  repos?: readonly string[]
  analyzer?: string
  trigger?: string
  schedule?: string
  signature?: string
  /** Only the jobs that produced this analysis. */
  analysisId?: string
  /** Id prefix, repository, analyzer or its label, matched by the server. */
  q?: string
}

/** Config collections of `/api/config/<collection>` and the document type each holds. */
export interface ConfigCollections {
  forges: 'forge'
  schedules: 'schedule'
  triggers: 'trigger'
}

/** Filters of `GET /api/ai/usage` and `GET /api/ai/runs`. */
export interface AiUsageQuery {
  repo?: string
  model?: string
  provider?: string
  taskKind?: string
  /** A feature with a fixed list of task kinds (`FilterableFeature`); narrows to those kinds. */
  feature?: string
  analyzer?: string
  outcome?: string
  /** `interactive` or `automatic`. */
  origin?: string
  actor?: string
  /** Only repositories the caller was active in during this period. */
  activity?: ActivityPeriod
  from?: string
  to?: string
}

/** Query of `GET /api/ai/overview`. */
export interface AiOverviewQuery {
  period?: AiUsagePeriodKind
  /** Only repositories the caller was active in during this period. */
  activity?: ActivityPeriod
  /** Narrows everything but budgets and caps, as `AiUsageQuery.feature`. */
  feature?: string
  /** `interactive` or `automatic`. */
  origin?: string
  model?: string
}

/** A job filter as the query string of `GET /api/jobs` and `GET /api/jobs/count`. */
const jobQuery = (filter: JobQuery) => ({
  status: filter.status,
  repo: filter.repo ? repoKey(filter.repo) : undefined,
  repos: filter.repos?.join(','),
  analyzer: filter.analyzer,
  trigger: filter.trigger,
  schedule: filter.schedule,
  signature: filter.signature,
  analysisId: filter.analysisId,
  q: filter.q?.trim() || undefined,
})

/**
 * Filters of `GET /api/history` and the audit export; `repos` is a comma list. `targetType` and
 * `targetId` keep the events about one target, e.g. `schedule` and a schedule's name.
 */
export interface HistoryQuery {
  actor?: string
  action?: string
  repos?: string
  outcome?: string
  from?: string
  targetType?: string
  targetId?: string
}

type Query = Record<string, string | number | undefined>
const toQuery = (value: object): Query =>
  Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string | number] =>
        typeof entry[1] === 'string' || typeof entry[1] === 'number',
    ),
  )

/** What the include picker asks for: the typed text and its filter chips. */
export interface PickerReposParams {
  q: string
  hasReviewMd: boolean
  group?: string
  recent: boolean
  cursor?: string
}

/** Filters of `GET /api/api-surface/search`; facet counts come back for the whole match set. */
export interface PublicApiSearchQuery {
  q: string
  package?: string
  repo?: string
  subpath?: string
  kind?: string
  match?: PublicApiMatch
  limit?: number
}

/** One exported name of `GET /api/api-surface/symbol`; `limit` caps its history entries. */
export interface PublicApiSymbolQuery {
  package: string
  name: string
  subpath?: string
  version?: string
  repo?: string
  limit?: number
}

/** Every server endpoint the UI uses. Nothing outside `src/api/` knows a URL. */
export const api = {
  me: (signal?: AbortSignal) => request<MeResponse>('GET', '/api/me', signal ? { signal } : {}),
  signInStatus: (signal?: AbortSignal) =>
    request<SignInProgress>('GET', '/api/auth/signin/status', signal ? { signal } : {}),

  home: (filter: RepoFilter = 'all') =>
    request<HomeView>('GET', '/api/home', { query: filter === 'all' ? {} : { filter } }),
  snooze: (input: SnoozeInput) => request<SnoozeList>('POST', '/api/me/snoozes', { body: input }),
  unsnooze: (itemId: string) =>
    request<SnoozeList>('DELETE', '/api/me/snoozes', { query: { id: itemId } }),
  renewAllowlist: (input: AllowlistRenewInput) =>
    request<SettingView>('POST', '/api/audits/allowlist/renew', { body: input }),
  repos: () => request<RepoList>('GET', '/api/repos'),
  checkReviewSetup: (repo: RepoRef) =>
    request<RepoReviewSetup>('POST', '/api/repos/review-setup/check', {
      query: { repo: repoKey(repo) },
    }),
  repoUpdates: (repo: string) =>
    request<RepoUpdatesView>('GET', '/api/repos/updates', { query: { repo } }),
  pollRepo: (repo: string) =>
    request<RepoPollResult>('POST', '/api/repos/updates/poll', { body: { repo } }),
  issueRepoWebhook: (input: RepoWebhookInput) =>
    request<RepoUpdatesView>('POST', '/api/repos/updates/webhook', { body: input }),
  removeRepoWebhook: (repo: string) =>
    request<void>('DELETE', '/api/repos/updates/webhook', { query: { repo } }),
  reenableRepoWebhooks: (repo: string) =>
    request<RepoUpdatesView>('POST', '/api/repos/updates/webhook/reenable', { body: { repo } }),
  fleetListing: (forge: string) =>
    request<FleetListingView>('GET', `/api/repos/updates/fleet/${id(forge)}`),
  listFleet: (forge: string) =>
    request<FleetListingView>('POST', `/api/repos/updates/fleet/${id(forge)}/list`),

  findings: (repo?: RepoRef) =>
    request<FindingsResponse>('GET', '/api/audits/findings', {
      query: { repo: repo ? repoKey(repo) : undefined },
    }),
  licenses: () => request<LicensesOverview>('GET', '/api/licenses'),

  dependencies: () => request<DependencyTable>('GET', '/api/dependencies'),
  dependencySearch: (q: string, limit?: number) =>
    request<DependencySearchResult>('GET', '/api/dependencies/search', {
      query: toQuery({ q, limit }),
    }),
  stack: () => request<StackOverview>('GET', '/api/stack'),
  dependency: (ecosystem: string, name: string) =>
    request<DependencyDetail>('GET', '/api/dependencies/library', { query: { ecosystem, name } }),
  dependencyApi: (ecosystem: string, name: string) =>
    request<DependencyApi>('GET', '/api/dependencies/api', { query: { ecosystem, name } }),
  dependencyUpgrade: (query: { ecosystem: string; name: string; from?: string; to?: string }) =>
    request<DependencyUpgrade>('GET', '/api/dependencies/upgrade', { query }),
  dependencyDocs: (query: {
    q: string
    ecosystem?: string
    name?: string
    version?: string
    limit?: number
  }) => request<LibrarySearchResult>('GET', '/api/dependencies/docs', { query }),

  publicApiPackages: (q?: string) =>
    request<PublicApiPackageList>('GET', '/api/api-surface/packages', { query: { q } }),
  publicApiPackage: (query: { name: string; version?: string; repo?: string }) =>
    request<PublicApiPackageDetail>('GET', '/api/api-surface/package', { query: toQuery(query) }),
  publicApiMarkdownUrl: (query: { name: string; version?: string; repo?: string }) =>
    urlOf('/api/api-surface/package.md', toQuery(query)),
  publicApiDiff: (query: { name: string; from?: string; to?: string; repo?: string }) =>
    request<PublicApiDiff>('GET', '/api/api-surface/diff', { query: toQuery(query) }),
  publicApiSearch: (query: PublicApiSearchQuery) =>
    request<PublicApiSearchResult>('GET', '/api/api-surface/search', { query: toQuery(query) }),
  publicApiSymbol: (query: PublicApiSymbolQuery) =>
    request<PublicApiSymbol>('GET', '/api/api-surface/symbol', { query: toQuery(query) }),
  packageUsage: (name: string) =>
    request<PackageUsageView>('GET', '/api/api-surface/usages/package', { query: { name } }),
  usageSites: (query: {
    package: string
    export?: string
    member?: string
    prop?: string
    kind?: string
    repo?: string
    limit?: number
  }) => request<UsageSitesView>('GET', '/api/api-surface/usages/sites', { query: toQuery(query) }),
  publicApiRescan: () => request<{ indexedAt?: string }>('POST', '/api/api-surface/rescan'),
  mcpTokens: () => request<McpTokenList>('GET', '/api/api-surface/mcp/tokens'),
  createMcpToken: (input: CreateMcpTokenInput) =>
    request<CreateMcpTokenResult>('POST', '/api/api-surface/mcp/tokens', { body: input }),
  revokeMcpToken: (tokenId: string) =>
    request<void>('DELETE', `/api/api-surface/mcp/tokens/${id(tokenId)}`),
  updateMcpToken: (tokenId: string, input: UpdateMcpTokenInput) =>
    request<void>('PATCH', `/api/api-surface/mcp/tokens/${id(tokenId)}`, { body: input }),
  secretReports: () => request<SecretReportList>('GET', '/api/secret-reports'),
  updateSecretReport: (reportId: string, input: UpdateSecretReportInput) =>
    request<SecretReportView>('PATCH', `/api/secret-reports/${id(reportId)}`, { body: input }),
  secretReportsLicense: () => request<SecretReportsLicense>('GET', '/api/secret-reports/license'),
  mcpUsage: (days: number) =>
    request<McpUsageOverview>('GET', '/api/api-surface/mcp/usage', { query: { days } }),
  mcpTools: () =>
    mcpRequest<{ tools: McpTool[] }>('tools/list').then((result) =>
      result.tools.filter(isModelVisibleTool),
    ),

  analyses: (query: { repo?: RepoRef; kind?: string; limit?: number; before?: string }) =>
    request<AnalysisList>('GET', '/api/analyses', {
      query: {
        repo: query.repo ? repoKey(query.repo) : undefined,
        kind: query.kind,
        limit: query.limit,
        before: query.before,
      },
    }),
  analysis: (analysisId: string, compare?: string) =>
    request<AnalysisDetail>('GET', `/api/analyses/${id(analysisId)}`, { query: { compare } }),

  applyChanges: (analysisId: string, input: ApplyChangesInput) =>
    request<ApplyChangesResult>('POST', `/api/analyses/${id(analysisId)}/changes`, { body: input }),

  credentials: () => request<CredentialList>('GET', '/api/credentials'),
  createCredential: (input: CreateCredentialInput) =>
    request<CredentialView>('POST', '/api/credentials', { body: input }),
  updateCredential: (credentialId: string, input: UpdateCredentialInput) =>
    request<CredentialView>('PATCH', `/api/credentials/${id(credentialId)}`, { body: input }),
  deleteCredential: (credentialId: string) =>
    request<void>('DELETE', `/api/credentials/${id(credentialId)}`),
  rotateCredential: (credentialId: string) =>
    request<CredentialView>('POST', `/api/credentials/${id(credentialId)}/rotate`),
  credentialModels: (credentialId: string) =>
    request<ProviderModelList>('GET', `/api/credentials/${id(credentialId)}/models`),
  testCredential: (credentialId: string, model?: string) =>
    request<CredentialTestResult>('POST', `/api/credentials/${id(credentialId)}/test`, {
      body: (model ? { model } : {}) satisfies CredentialTestInput,
    }),
  aiProviders: () => request<AiCatalogProviderList>('GET', '/api/ai/providers'),

  settings: () => request<SettingList>('GET', '/api/settings'),
  putSetting: (input: PutSettingInput) =>
    request<SettingView>('PUT', '/api/settings', { body: input }),
  deleteSetting: (settingId: string) => request<void>('DELETE', `/api/settings/${id(settingId)}`),
  resolveSettings: (focus: ScopeFocus) =>
    request<ResolvedSettings>('GET', '/api/settings/resolve', {
      query: { repo: repoKey(focus.repo) },
    }),

  rulesPage: (repo: RepoRef) =>
    request<ReviewRulesPageView>('GET', '/api/review-rules/page', {
      query: { repo: repoKey(repo) },
    }),
  putRulesPage: (input: ReviewRulesPageBody) =>
    request<ReviewRulesPageView>('PUT', '/api/review-rules/page', { body: input }),
  reviewDefaults: (repo: RepoRef) =>
    request<ReviewDefaultsView>('GET', '/api/review-rules/defaults', {
      query: { repo: repoKey(repo) },
    }),
  setReviewDefaults: (input: ReviewDefaultsBody) =>
    request<ReviewDefaultsView>('PUT', '/api/review-rules/defaults', { body: input }),
  rulesPreview: (repo: RepoRef, include: string) =>
    request<ReviewRulesPreview>('GET', '/api/review-rules/preview', {
      query: { repo: repoKey(repo), include },
    }),
  pickerRepos: (repo: RepoRef, params: PickerReposParams) =>
    request<PickerReposAnswer>('GET', '/api/review-rules/picker/repos', {
      query: {
        repo: repoKey(repo),
        q: params.q || undefined,
        hasReviewMd: params.hasReviewMd ? '1' : '0',
        group: params.group,
        recent: params.recent ? '1' : undefined,
        cursor: params.cursor,
      },
    }),
  pickerFiles: (repo: RepoRef, target: string, q?: string) =>
    request<PickerFilesAnswer>('GET', '/api/review-rules/picker/files', {
      query: { repo: repoKey(repo), target, q: q || undefined },
    }),
  commitConventions: (repo: RepoRef) =>
    request<ReviewRulesConventions | null>('GET', '/api/review-rules/conventions', {
      query: { repo: repoKey(repo) },
    }),
  approvals: (repo: RepoRef) =>
    request<ApprovalsView>('GET', '/api/approvals', { query: { repo: repoKey(repo) } }),
  putApprovals: (input: ApprovalsUpdateBody) =>
    request<VirtualApprovalsFile>('PUT', '/api/approvals', { body: input }),
  setApprovalsBanner: (input: ApprovalsBannerBody) =>
    request<{ hidden: boolean }>('PUT', '/api/approvals/banner', { body: input }),
  repoReview: (repo: RepoRef) =>
    request<RepoReviewSettings>('GET', '/api/repos/review', { query: { repo: repoKey(repo) } }),
  setRepoReview: (repo: RepoRef, input: RepoReviewInput) =>
    request<RepoReviewSettings>('PUT', '/api/repos/review', {
      query: { repo: repoKey(repo) },
      body: input,
    }),
  effectiveReviewRules: (repo: RepoRef, files: readonly string[] = []) =>
    request<ReviewRulesEffective>('GET', '/api/review-rules/effective', {
      query: { repo: repoKey(repo), files: files.length ? files.join(',') : undefined },
    }),
  reviewHistory: (repo: RepoRef) =>
    request<ReviewRulesHistory>('GET', '/api/review-rules/history', {
      query: { repo: repoKey(repo) },
    }),
  reviewProposals: (repo: RepoRef, status: ReviewProposal['status'] = 'open') =>
    request<ReviewProposalList>('GET', '/api/review-rules/proposals', {
      query: { repo: repoKey(repo), status },
    }),
  setProposalStatus: (input: ReviewProposalStatusBody) =>
    request<{ count: number }>('POST', '/api/review-rules/proposals/status', { body: input }),

  forges: () => request<ConfigEntryList<'forge'>>('GET', '/api/config/forges'),
  putForge: (forgeId: string, data: PutConfigInput['forge']) =>
    request<ConfigEntryView<'forge'>>('PUT', `/api/config/forges/${id(forgeId)}`, { body: data }),
  deleteForge: (forgeId: string) => request<void>('DELETE', `/api/config/forges/${id(forgeId)}`),
  issueForgeSshKey: (forgeId: string, input: ForgeSshKeyInput) =>
    request<ForgeSshKeyResult>('POST', `/api/forges/${id(forgeId)}/ssh-key`, { body: input }),
  removeForgeSshKey: (forgeId: string) =>
    request<void>('DELETE', `/api/forges/${id(forgeId)}/ssh-key`),
  forgeAccount: (forgeId: string) =>
    request<ForgeAccountView>('GET', `/api/forges/${id(forgeId)}/account`),
  setForgeAvatar: (forgeId: string, file: File) =>
    uploadFile<ForgeAccountView>('PUT', `/api/forges/${id(forgeId)}/account/avatar`, file, {
      filename: file.name,
    }),
  onboarding: () => request<OnboardingState>('GET', '/api/onboarding'),
  onboardingRepositories: (search: string) =>
    request<OnboardingRepositoryList>('GET', '/api/onboarding/repositories', {
      query: { search: search || undefined },
    }),
  onboardingCheck: (paths: readonly string[]) =>
    request<OnboardingCheck>('POST', '/api/onboarding/check', { body: { paths } }),
  onboardingPackages: (paths: readonly string[]) =>
    request<OnboardingPackages>('POST', '/api/onboarding/packages', { body: { paths } }),
  onboardingInvite: (input: OnboardingInviteInput) =>
    request<void>('POST', '/api/onboarding/invite', { body: input }),
  onboardingAdd: (input: OnboardingAddInput) =>
    request<OnboardingAddResult>('POST', '/api/onboarding/repositories', { body: input }),
  forgeRepositories: (forgeId: string, search: string) =>
    request<ForgeRepositoryList>('GET', `/api/forges/${id(forgeId)}/repositories`, {
      query: { search: search || undefined, limit: 30 },
    }),
  checkRepoAccess: (forgeId: string, input: RepoAccessBatchInput) =>
    request<RepoAccessBatch>('POST', `/api/forges/${id(forgeId)}/repositories/access`, {
      body: input,
    }),
  configEntries: <C extends keyof ConfigCollections>(collection: C) =>
    request<ConfigEntryList<ConfigCollections[C]>>('GET', `/api/config/${collection}`),
  putConfigEntry: <C extends keyof ConfigCollections>(
    collection: C,
    entryId: string,
    data: PutConfigInput[ConfigCollections[C]],
  ) =>
    request<ConfigEntryView<ConfigCollections[C]>>(
      'PUT',
      `/api/config/${collection}/${id(entryId)}`,
      { body: data },
    ),
  deleteConfigEntry: (collection: keyof ConfigCollections, entryId: string) =>
    request<void>('DELETE', `/api/config/${collection}/${id(entryId)}`),
  issueForgeWebhook: (forgeId: string, input: ForgeWebhookInput) =>
    request<ForgeWebhookResult>('POST', `/api/forges/${id(forgeId)}/webhook`, { body: input }),
  backfillAnalyses: (input: AnalysisBackfillInput) =>
    request<AnalysisBackfillStarted>('POST', '/api/analyses/backfill', { body: input }),
  qaTasks: (days: number, activity?: ActivityPeriod) =>
    request<QaTaskList>('GET', '/api/qa/tasks', { query: { days, activity } }),
  qaTask: (key: string) => request<QaTaskView>('GET', '/api/qa/task', { query: { key } }),
  summarizeQaTask: (key: string) =>
    request<QaSummaryView>('POST', '/api/qa/summary', { body: { key } }),
  releaseOverview: (refresh = false, activity?: ActivityPeriod) =>
    request<ReleaseOverview>('GET', '/api/releases/overview', {
      query: { refresh: refresh ? 1 : undefined, activity },
    }),
  releaseTimeline: (repo: RepoRef, offset = 0, limit = 10) =>
    request<ReleaseTimelineView>('GET', '/api/releases/timeline', {
      query: { repo: repoKey(repo), offset, limit },
    }),
  releaseVersion: (repo: RepoRef, tag: string) =>
    request<ReleaseVersionDetailView>('GET', '/api/releases/version', {
      query: { repo: repoKey(repo), tag },
    }),
  releaseRefs: (repo: RepoRef) =>
    request<ReleaseCompareRefs>('GET', '/api/releases/refs', { query: { repo: repoKey(repo) } }),
  releaseCompare: (repo: RepoRef, range: { from?: string; to?: string } = {}) =>
    request<ReleaseCompareView>('GET', '/api/releases/compare', {
      query: { repo: repoKey(repo), from: range.from || undefined, to: range.to || undefined },
    }),
  releaseCompareApi: (repo: RepoRef, range: { from?: string; to?: string } = {}) =>
    request<ReleaseCompareApi>('GET', '/api/releases/compare/api', {
      query: { repo: repoKey(repo), from: range.from || undefined, to: range.to || undefined },
    }),
  releaseComparePackage: (
    repo: RepoRef,
    input: { package: string; ecosystem?: 'npm' | 'Go'; from?: string; to?: string },
  ) =>
    request<ReleaseComparePackage>('GET', '/api/releases/compare/package', {
      query: {
        repo: repoKey(repo),
        package: input.package,
        ecosystem: input.ecosystem,
        from: input.from || undefined,
        to: input.to || undefined,
      },
    }),
  releaseCompareSummary: (
    repo: RepoRef,
    range: { from?: string; to?: string } = {},
    code?: boolean,
  ) =>
    request<ReleaseCompareSummaryState>('GET', '/api/releases/compare/summary', {
      query: {
        repo: repoKey(repo),
        from: range.from || undefined,
        to: range.to || undefined,
        code: code === undefined ? undefined : String(code),
      },
    }),
  startReleaseCompareSummary: (input: ReleaseCompareSummaryInput) =>
    request<ReleaseCompareSummaryState>('POST', '/api/releases/compare/summary', { body: input }),
  releaseCompareCheck: (repo: RepoRef, range: { from?: string; to?: string } = {}) =>
    request<ReleaseCompareCheck>('GET', '/api/releases/compare/check', {
      query: { repo: repoKey(repo), from: range.from || undefined, to: range.to || undefined },
    }),
  startReleaseCompareCheck: (input: ReleaseCompareCheckInput) =>
    request<ReleaseCompareCheckStart>('POST', '/api/releases/compare/check', { body: input }),
  releaseRepo: (repo: RepoRef) =>
    request<ReleaseRepoView>('GET', '/api/releases/repo', { query: { repo: repoKey(repo) } }),
  releaseDetect: (repo: RepoRef) =>
    request<ReleaseDetectView>('GET', '/api/releases/detect', { query: { repo: repoKey(repo) } }),
  releaseDeploy: (repo: RepoRef, tag: string) =>
    request<DeployState>('GET', '/api/releases/deploy', { query: { repo: repoKey(repo), tag } }),
  repoAvatarUrl: (repo: RepoRef, version?: number) =>
    urlOf('/api/repos/avatar', { repo: repoKey(repo), v: version || undefined }),
  repoAvatarInfo: (repo: RepoRef) =>
    request<RepoAvatarInfo>('GET', '/api/repos/avatar/info', { query: { repo: repoKey(repo) } }),
  setRepoAvatar: (repo: RepoRef, file: Blob) =>
    uploadFile<RepoAvatarInfo>('PUT', '/api/repos/avatar', file, { repo: repoKey(repo) }),
  removeRepoAvatar: (repo: RepoRef) =>
    request<undefined>('DELETE', '/api/repos/avatar', { query: { repo: repoKey(repo) } }),
  repoOverview: (repo: RepoRef) =>
    request<RepoOverview>('GET', '/api/repos/overview', { query: { repo: repoKey(repo) } }),
  reviews: (query: ReviewQuery) =>
    request<ReviewList>('GET', '/api/reviews', { query: toQuery(query) }),
  reviewsLive: (query: { scope?: ReviewScope; period?: ActivityPeriod; repo?: string } = {}) =>
    request<LiveReviews>('GET', '/api/reviews/live', { query: toQuery(query) }),
  reviewAnalytics: (
    query: { period?: AiUsagePeriodKind; scope?: ReviewScope; activity?: ActivityPeriod } = {},
  ) => request<ReviewAnalytics>('GET', '/api/reviews/analytics', { query: toQuery(query) }),
  review: (analysisId: string) => request<ReviewDetail>('GET', `/api/reviews/${id(analysisId)}`),
  branches: (repo: RepoRef) =>
    request<BranchesOverview>('GET', '/api/branches', { query: { repo: repoKey(repo) } }),

  jobAnalyzers: () => request<JobAnalyzerList>('GET', '/api/jobs/analyzers'),
  jobs: (filter: JobQuery & { limit?: number; before?: string }) =>
    request<JobList>('GET', '/api/jobs', {
      query: { ...jobQuery(filter), limit: filter.limit, before: filter.before },
    }),
  jobCount: (filter: JobQuery & { since?: string }) =>
    request<JobCountView>('GET', '/api/jobs/count', {
      query: { ...jobQuery(filter), since: filter.since },
    }),
  jobStats: (filter: { repos?: readonly string[] } = {}) =>
    request<JobStats>('GET', '/api/jobs/stats', { query: { repos: filter.repos?.join(',') } }),
  jobTargets: () => request<JobTargetList>('GET', '/api/jobs/targets'),
  jobFailures: (filter: { days?: number; analyzer?: string; repos?: readonly string[] }) =>
    request<JobFailureList>('GET', '/api/jobs/failures', {
      query: { days: filter.days, analyzer: filter.analyzer, repos: filter.repos?.join(',') },
    }),
  job: (jobId: string) => request<Job>('GET', `/api/jobs/${id(jobId)}`),
  jobWhy: (jobId: string) => request<JobWhy>('GET', `/api/jobs/${id(jobId)}/why`),
  jobRuns: (jobId: string) => request<JobRunList>('GET', `/api/jobs/${id(jobId)}/runs`),
  jobTranscript: (jobId: string, ref: string) =>
    request<AgentTranscriptView>('GET', `/api/jobs/${id(jobId)}/transcripts/${id(ref)}`),
  jobLog: (
    jobId: string,
    page: { attempt?: number; offset?: number; limit?: number; tail?: number },
  ) => request<JobLog>('GET', `/api/jobs/${id(jobId)}/log`, { query: page }),
  createJob: (input: CreateJobInput) => request<Job>('POST', '/api/jobs', { body: input }),
  cancelJob: (jobId: string) => request<Job>('POST', `/api/jobs/${id(jobId)}/cancel`),

  aiOverview: (query: AiOverviewQuery = {}) =>
    request<AiUsageOverview>('GET', '/api/ai/overview', { query: toQuery(query) }),
  aiWeek: (query: { week?: string; activity?: ActivityPeriod } = {}) =>
    request<AiWeekBreakdown>('GET', '/api/ai/week', { query: toQuery(query) }),
  aiUsage: (filter: AiUsageQuery & { groupBy?: string }) =>
    request<AiUsageBuckets>('GET', '/api/ai/usage', { query: toQuery(filter) }),
  aiRuns: (filter: AiUsageQuery & { before?: string; limit?: number }) =>
    request<AiRunList>('GET', '/api/ai/runs', { query: toQuery(filter) }),

  history: (filter: HistoryQuery & { cursor?: string; limit?: number }) =>
    request<HistoryList>('GET', '/api/history', { query: toQuery(filter) }),
  historyScope: () => request<HistoryScope>('GET', '/api/history/scope'),
  verifyAuditLog: (range: { fromSeq?: number; toSeq?: number } = {}) =>
    request<AuditVerifyResponse>('GET', '/api/audit/verify', { query: toQuery(range) }),
  auditLogExportUrl: (filter: HistoryQuery, format: 'csv' | 'ndjson') =>
    urlOf('/api/audit/export', { ...toQuery(filter), format }),

  storage: () => request<StorageOverview>('GET', '/api/storage'),
  database: () => request<DatabaseView>('GET', '/api/database'),
  databaseQueries: (query: { sort: DatabaseQuerySort; limit?: number }) =>
    request<DatabaseQueries>('GET', '/api/database/queries', { query: toQuery(query) }),
  resetDatabaseQueries: () =>
    request<{ ok: true }>('POST', '/api/database/queries/reset', { body: {} }),
  databaseSessions: () => request<DatabaseSessionsView>('GET', '/api/database/sessions'),
  clearStorage: (providerId: string, input: ClearStorageInput = {}) =>
    request<ClearStorageResult>('POST', `/api/storage/${id(providerId)}/clear`, { body: input }),

  libraryIndex: (query: { q?: string; ecosystem?: string }) =>
    request<LibraryIndexStatus>('GET', '/api/system/library-index', { query }),
  reindexLibraries: () =>
    request<LibraryReindexResult>('POST', '/api/system/library-index/reindex'),
  githubTokens: (days: number) =>
    request<GitHubTokenUsage>('GET', '/api/system/library-index/github', { query: { days } }),

  egressCache: () => request<EgressCacheView>('GET', '/api/egress/cache'),
  deleteEgressCache: (input: DeleteEgressCacheInput = {}) =>
    request<DeleteEgressCacheResult>('POST', '/api/egress/cache/delete', { body: input }),

  slackSettings: () => request<SlackSettingsView>('GET', '/api/slack'),
  connectSlack: (input: SlackConnectInput) =>
    request<SlackSettingsView>('PUT', '/api/slack/connection', { body: input }),
  disconnectSlack: () => request<SlackSettingsView>('DELETE', '/api/slack/connection'),
  setSlackEmoji: (input: SlackEmojiInput) =>
    request<SlackSettingsView>('PUT', '/api/slack/emoji', { body: input }),

  artifactUrl: (artifactId: string) => urlOf(`/api/artifacts/${id(artifactId)}`),

  logout: (url: string) => request<void>('POST', url),

  account: () => request<AccountView>('GET', '/api/auth/me'),
  renameSelf: (input: RenameSelfInput) =>
    request<AccountView>('PATCH', '/api/auth/me', { body: input }),
  setAvatar: (seed: string | null) =>
    request<MePrincipal>('PUT', '/api/me/avatar', { body: { seed } satisfies SetAvatarInput }),
  preferences: () => request<UserPreferences>('GET', '/api/me/preferences'),
  myActivity: (period: ActivityPeriod) =>
    request<MyActivity>('GET', '/api/me/activity', { query: { period } }),
  setPreferences: (input: UserPreferencesInput) =>
    request<UserPreferences>('PUT', '/api/me/preferences', { body: input }),

  users: () => request<UserList>('GET', '/api/auth/admin/users'),
  userAccess: (userId: string) =>
    request<UserAccessView>('GET', `/api/auth/admin/users/${id(userId)}/access`),
  createAgent: (input: CreateAgentInput) =>
    request<LinkResponse>('POST', '/api/auth/admin/users', { body: input }),
  updateUser: (userId: string, input: UpdateUserInput) =>
    request<UserView>('PATCH', `/api/auth/admin/users/${id(userId)}`, { body: input }),
  deleteUser: (userId: string) =>
    request<DeleteUsersResult>('DELETE', `/api/auth/admin/users/${id(userId)}`),
  deleteLegacyUsers: () => request<DeleteUsersResult>('DELETE', '/api/auth/admin/legacy-users'),
  loginLink: (userId: string, input: LoginLinkInput) =>
    request<LinkResponse>('POST', `/api/auth/admin/users/${id(userId)}/login-link`, {
      body: input,
    }),
  accessStatus: () => request<AccessStatusResponse>('GET', '/api/access/status'),
  syncAccess: () => request<AccessSyncStatus>('POST', '/api/access/sync'),

  jiraOverview: () => request<JiraOverview>('GET', '/api/jira/overview'),
  putJiraDefaults: (input: JiraDefaultsInput) =>
    request<JiraOverview>('PUT', '/api/jira/defaults', { body: input }),
  rotateJiraWebhook: () =>
    request<JiraWebhookSecretResult>('POST', '/api/jira/webhook/rotate', { body: {} }),
  jiraBoards: () => request<JiraBoardList>('GET', '/api/jira/boards'),
  jiraMyProjects: (days = 90) =>
    request<JiraMyActiveProjects>('GET', '/api/jira/boards/my-projects', { query: { days } }),
  refreshJiraBoards: () => request<JiraBoardList>('POST', '/api/jira/boards/refresh', { body: {} }),
  jiraBoard: (boardId: number) =>
    request<JiraBoardDetail>('GET', `/api/jira/boards/${id(String(boardId))}`),
  updateJiraBoard: (boardId: number, input: UpdateJiraBoardInput) =>
    request<JiraBoardDetail>('PATCH', `/api/jira/boards/${id(String(boardId))}`, { body: input }),
  jiraDeliveries: (
    filter: {
      boardId?: number
      status?: JiraQaDeliveryStatus
      issueKey?: string
      limit?: number
    } = {},
  ) => request<JiraDeliveryList>('GET', '/api/jira/deliveries', { query: toQuery(filter) }),
  jiraKnowledge: () => request<AtlassianKnowledgeStatusView>('GET', '/api/jira/knowledge'),
  syncJiraKnowledge: (input: { rebuild?: boolean } = {}) =>
    request<AtlassianKnowledgeStatusView>('POST', '/api/jira/knowledge/sync', { body: input }),
  previewJiraIssue: (input: JiraPreviewInput) =>
    request<JiraPreviewResult>('POST', '/api/jira/preview', { body: input }),
  postJiraIssue: (input: JiraPreviewInput) =>
    request<JiraPreviewResult>('POST', '/api/jira/post', { body: input }),
  jiraCredentialAccount: (credentialId: string) =>
    request<JiraCredentialAccountView>('GET', `/api/jira/credentials/${id(credentialId)}/account`),
  setJiraCredentialAvatar: (credentialId: string, file: File) =>
    uploadFile<JiraCredentialAccountView>(
      'PUT',
      `/api/jira/credentials/${id(credentialId)}/avatar`,
      file,
      { filename: file.name },
    ),

  myJira: () => request<MyJiraConnectionView>('GET', '/api/me/jira'),
  connectMyJira: (input: MyJiraConnectInput) =>
    request<MyJiraConnectionView>('PUT', '/api/me/jira', { body: input }),
  disconnectMyJira: () => request<MyJiraConnectionView>('DELETE', '/api/me/jira'),

  myFigma: () => request<MyFigmaConnectionView>('GET', '/api/me/figma'),
  connectMyFigma: (input: MyFigmaConnectInput) =>
    request<MyFigmaConnectionView>('PUT', '/api/me/figma', { body: input }),
  reindexMyFigma: () => request<MyFigmaConnectionView>('POST', '/api/me/figma/reindex'),
  disconnectMyFigma: () => request<MyFigmaConnectionView>('DELETE', '/api/me/figma'),

  myGitLab: () => request<MyGitLabConnectionView>('GET', '/api/me/gitlab'),
  connectMyGitLabPat: (input: MyGitLabPatInput) =>
    request<MyGitLabConnectionView>('PUT', '/api/me/gitlab', { body: input }),
  disconnectMyGitLab: () => request<MyGitLabConnectionView>('DELETE', '/api/me/gitlab'),

  slackOpsOverview: () => request<SlackOpsOverview>('GET', '/api/slack/ops/overview'),
  slackOpsTemplate: () => request<{ playbook: string }>('GET', '/api/slack/ops/template'),
  slackOpsTemplates: () =>
    request<{ templates: SlackOpsPlaybookTemplate[] }>('GET', '/api/slack/ops/templates'),
  createSlackOpsTemplate: (input: SlackOpsPlaybookTemplateInput) =>
    request<SlackOpsPlaybookTemplate>('POST', '/api/slack/ops/templates', { body: input }),
  updateSlackOpsTemplate: (templateId: string, input: SlackOpsPlaybookTemplateInput) =>
    request<SlackOpsPlaybookTemplate>('PATCH', `/api/slack/ops/templates/${id(templateId)}`, {
      body: input,
    }),
  deleteSlackOpsTemplate: (templateId: string) =>
    request<{ ok: true }>('DELETE', `/api/slack/ops/templates/${id(templateId)}`),
  slackOpsChannels: () =>
    request<{ channels: SlackOpsChannelView[] }>('GET', '/api/slack/ops/channels'),
  refreshSlackOpsChannels: () =>
    request<{ channels: SlackOpsChannelView[] }>('POST', '/api/slack/ops/channels/refresh', {
      body: {},
    }),
  syncSlackOpsKnowledge: () =>
    request<SlackKnowledgeIndexView>('POST', '/api/slack/ops/knowledge/sync', { body: {} }),
  slackOpsChannel: (channelId: string) =>
    request<SlackOpsChannelView>('GET', `/api/slack/ops/channels/${id(channelId)}`),
  updateSlackOpsChannel: (channelId: string, input: UpdateSlackOpsChannelInput) =>
    request<SlackOpsChannelView>('PATCH', `/api/slack/ops/channels/${id(channelId)}`, {
      body: input,
    }),
  inspectSlackOpsChannel: (channelId: string) =>
    request<{ repos: SlackOpsInspectedRepo[] }>(
      'GET',
      `/api/slack/ops/channels/${id(channelId)}/inspect`,
    ),
  slackOpsMemories: (filter: { channelId?: string; repo?: string } = {}) =>
    request<{ memories: SlackOpsMemoryRecord[] }>('GET', '/api/slack/ops/memories', {
      query: toQuery(filter),
    }),
  addSlackOpsMemory: (input: SlackOpsMemoryInput) =>
    request<SlackOpsMemoryRecord>('POST', '/api/slack/ops/memories', { body: input }),
  deleteSlackOpsMemory: (memoryId: string) =>
    request<{ ok: true }>('DELETE', `/api/slack/ops/memories/${id(memoryId)}`),
  slackOpsActivity: (channelId?: string) =>
    request<SlackOpsActivityView>('GET', '/api/slack/ops/activity', {
      query: toQuery({ channelId }),
    }),
  cancelSlackOpsWatcher: (watcherId: string) =>
    request<SlackOpsWatcherRecord>('POST', `/api/slack/ops/watchers/${id(watcherId)}/cancel`, {
      body: {},
    }),
}
