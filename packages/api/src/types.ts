import type { Action, Grant, Principal, Scope } from '@holtkeeper/access'
import type { TranscriptLine } from '@holtkeeper/agent'
import type { ApiEcosystem, ApiPackage, ApiSymbol, PackageDiff } from '@holtkeeper/api-surface'
import type { ApprovalTemplate, ApprovalsConfig } from '@holtkeeper/approvals'
import type { AuthInfo } from '@holtkeeper/auth'
import type { Conflict, FileDiff } from '@holtkeeper/changes'
import type { DependencyDiff } from '@holtkeeper/dep-diff'
import type { ForgeRole, RepoRef, SshKeyUsage } from '@holtkeeper/forge'
import type { Issue } from '@holtkeeper/issues'
import type { JobLogLine, JobLogPage, JobStep, JobWait, WaitReason } from '@holtkeeper/jobs'
import type { QaChange, QaChangeDetail, QaStaleness, QaSummarySections } from '@holtkeeper/qa'
import type {
  DeployState,
  FlowDetection,
  RangeChanges,
  ReleaseBoardRow,
  ReleaseLink,
  ReleasePlan,
  ReleaseSettings,
  ReleaseVersion,
  ReleaseVersionDetail,
  VersionTag,
} from '@holtkeeper/release'
import type { Metric, Report } from '@holtkeeper/report'
import type {
  IncludeStatus,
  IncludeTarget,
  PageBlockId,
  RuleSourceRef,
  SuggestionAnchor,
} from '@holtkeeper/rules'
import type {
  AiUsageBucket,
  AiUsageDimension,
  AiUsageRecord,
  AiUsageTotals,
  ApprovalDecision,
  AuditEvent,
  ProposalOrigin,
  ProposalStatus,
  ReviewFileRevision,
  ReviewProposal,
  VirtualApprovalsFile,
  AuditVerification,
  CredentialCapabilities,
  ConfigDocumentType,
  ConfigRevision,
  Job as StoredJob,
  JobAttempt,
  JobProgress,
  JobProgressStep,
  JobFailureGroup,
  JobStatus,
  JobTrigger,
  LibraryChunk,
  DatabaseDomain,
  DatabaseIndex,
  DatabaseMigration,
  DatabaseOverview,
  DatabaseSession,
  DatabaseTable,
  LibraryEcosystem,
  LibraryPackageSize,
  LibraryVersionRole,
  RegisteredWebhook,
  RepoTraitsDocumentData,
  RotationPolicy,
  ScheduleDocumentData,
  SlackOpsMemoryKind,
  SlackOpsRunRecord,
  SlackOpsTriggerMode,
  SlackOpsWatcherRecord,
  Timestamp,
  TriggerDocumentData,
} from '@holtkeeper/store'
import type {
  UpgradeCheckData,
  UpgradeFinding,
  UpgradeSeverity,
  UpgradeVerdict,
} from '@holtkeeper/upgrade-check'
import type {
  FleetExport,
  FoundSite,
  TypeResolution,
  UpgradeImpact,
  UsageEcosystem,
  UsedExport,
} from '@holtkeeper/usages'
import type { Severity } from '@holtkeeper/vuln'

/** Error body of every non-2xx JSON response. */
export interface ApiError {
  error: string
}

/**
 * Body of every 403 from `/api` and the MCP tools: the action the request needed and, for a
 * repository, the repo key exactly as the client sent it. It never names grants and
 * reads the same whether that repository exists or the caller may not see it.
 */
export interface ForbiddenError extends ApiError {
  missing: { action: Action; target?: string }
}

/** The caller with the URL of their generated avatar. */
export interface MePrincipal extends Principal {
  /** `/api/avatars/<seed>.svg`; the seed is the user's `avatarSeed` or the principal id. */
  avatarUrl: string
}

/** `GET /api/me` */
export interface MeResponse {
  principal: MePrincipal | null
  auth: AuthInfo
  /** The caller is a super admin from the config file. */
  superAdmin?: boolean
  /** The caller's account at the sign-in provider. */
  signIn?: { provider: string; username: string; webUrl?: string }
  /**
   * The `access.catalogReach` level: unless `off`, any read grant also reaches the catalog facts
   * of repositories outside the caller's grants (Dependencies, Public API, Stack).
   */
  catalogReach: CatalogReach
  /** The running release, `HOLTKEEPER_VERSION` (a version or commit); absent when unknown. */
  version?: string
  /** The instance's own address (`server.publicUrl`), when configured. */
  publicUrl?: string
}

/** Levels of the `access.catalogReach` setting. */
export type CatalogReach = 'off' | 'metadata' | 'snippets'

/** `PUT /api/me/avatar` — a new avatar seed (accounts of the `users` provider only); `null` resets it. */
export interface SetAvatarInput {
  seed: string | null
}

/** `GET /api/me/preferences`: the signed-in principal's own UI preferences. */
export interface UserPreferences {
  /** The repository filter the person last picked; absent until they pick one. */
  repoFilter?: RepoFilter
  /**
   * Whether Holtkeeper reviews the person's merge requests on its own (default `true`), and the
   * forge account it recognizes them by; without `gitlab` the preference cannot apply yet.
   */
  reviews: { automatic: boolean; gitlab?: { username: string } }
  /** The person hid the Overview's MCP banner; absent until they do. */
  mcpBannerHidden?: true
}

/**
 * `PUT /api/me/preferences`; `repoFilter: null` forgets the picked filter, `mcpBannerHidden: false`
 * shows the Overview's MCP banner again.
 */
export interface UserPreferencesInput {
  repoFilter?: RepoFilter | null
  reviews?: { automatic: boolean }
  mcpBannerHidden?: boolean
}

/**
 * How Holtkeeper treats a repository's merge requests (`mergeRequests.review`): `automatic`
 * reviews every push; `requested` reviews when someone asks, and with `offer` set also offers a
 * review on each new merge request.
 */
export type MergeRequestReviewMode = 'automatic' | 'requested'

/**
 * `GET /api/repos/review?repo=`: the `mergeRequests.review` mode that applies to the repository
 * (`offer` only with `requested`), where it comes from (`repository`: an entry for exactly this
 * repository; `inherited`: a broader entry, `pattern` names its scope; `default`: no entry),
 * what removing the repository's own entry would fall back to (`inherited`, only with source
 * `repository`), and whether the caller may change it.
 */
export interface RepoReviewSettings {
  mode: MergeRequestReviewMode
  offer?: boolean
  reason?: string
  source: 'repository' | 'inherited' | 'default'
  pattern?: string
  inherited?: { mode: MergeRequestReviewMode; offer?: boolean; reason?: string; pattern?: string }
  canEdit: boolean
}

/**
 * `PUT /api/repos/review?repo=`: sets the repository's own entry or removes it (`inherit: true`).
 * `offer` defaults to `true`.
 */
export type RepoReviewInput =
  | { mode: 'automatic'; reason?: string }
  | { mode: 'requested'; offer?: boolean; reason?: string }
  | { inherit: true }

/** A window of the caller's own activity: the last 30, 91 or 182 days. */
export type ActivityPeriod = '1m' | '3m' | '6m'

/**
 * What repository lists show: every repository the caller may read (`all`), or only those the
 * caller was active in during the period, ranked by `MyActivity`.
 */
export type RepoFilter = 'all' | `activity-${ActivityPeriod}`

/** The caller's activity in one repository over a period (`MyActivity`). */
export interface ActivityRepo {
  /** `forge:path`. */
  repo: string
  /** Time of the latest event in the period. */
  lastAt: Timestamp
  /** Recency-weighted amount of activity; higher ranks first. */
  score: number
  commits: number
  mergeRequests: number
  reviews: number
  comments: number
}

/**
 * `GET /api/me/activity?period=1m|3m|6m` (default `3m`): repositories the caller was active in
 * through their linked forge account (pushes, merge requests opened, approvals and merges,
 * comments), ranked by `score` descending, then `lastAt`, then repository. Only repositories the
 * caller may read; signed-in people only.
 */
export interface MyActivity {
  period: ActivityPeriod
  /** First UTC day of the period, `YYYY-MM-DD`. */
  since: string
  /** The caller has a forge identity Holtkeeper can match activity to. */
  linked: boolean
  /** Oldest refresh among the returned repositories; absent when none. */
  refreshedAt?: Timestamp
  repos: ActivityRepo[]
}

/**
 * `GET /api/history` — audit events the caller may see, newest first; pass `nextCursor` as
 * `cursor` for the next page. Filters: `actor`, `action` (prefix), `repo`, `repos` (comma list),
 * `outcome`, `via`, `from`, `to`.
 */
export interface HistoryList {
  events: AuditEvent[]
  nextCursor?: string
  /** Users among the events' actors, by id; other actors (webhooks, the system) are absent. */
  people: Record<string, PersonView>
}

/** `GET /api/history/scope` — what the caller's History can show. */
export interface HistoryScope {
  /** Repositories (`forge:path`) with events the caller may see. */
  repos: string[]
  /** Whether instance-level events (settings, users, credentials) are visible: global `audit:read`. */
  instance: boolean
}

/** `GET /api/audit/verify?fromSeq=&toSeq=` */
export type AuditVerifyResponse = AuditVerification

export type SeverityCounts = Record<Severity, number>

/**
 * Headline numbers of the newest `audit` record (main line) of one repository: the current
 * security state, as its stored metrics give it.
 */
export interface SecuritySummary {
  /** The `audit` analysis record the numbers come from. */
  analysisId: string
  /** When that record was stored. */
  createdAt: Timestamp
  /** Active (not allowlisted, not fixed) findings by severity. */
  severities: SeverityCounts
  /** Active findings, every severity. */
  active: number
  /** Findings the allowlist hides. */
  ignored: number
  /** Allowlist entries past their expiry. */
  expiredAllowlist: number
}

/** Where a finding stands in one repository: `open`, or `allowlisted` by an entry that has not expired. */
export type FindingStatus = 'open' | 'allowlisted'

/** One repository whose newest audit reports a finding group. */
export interface FindingRepo {
  /** `forge:path`. */
  repo: string
  /** Affected versions installed there. */
  versions: string[]
  /** Lockfiles or manifests they were found in. */
  sources: string[]
  status: FindingStatus
}

/** What an urgent advisory lets an attacker do, as the urgency verdict names it. */
export type UrgencyCategory =
  | 'malware'
  | 'code-execution'
  | 'code-or-secret-theft'
  | 'auth-bypass'
  | 'data-exposure'
  | 'other'

/**
 * Whether a finding needs a reaction now, beyond its severity: malicious packages are urgent by
 * rule (`by: 'rule'`), advisories of the severities `security.alerts` lists are judged once by the
 * AI (`by: 'ai'`). Absent while nothing judged the advisory.
 */
export interface FindingUrgency {
  urgent: boolean
  category: UrgencyCategory
  /** Why, in the language `security.alerts` sets; for rule verdicts in English. */
  reason: string
  by: 'rule' | 'ai'
  /** When the verdict was made. */
  at: Timestamp
  /** Link to the Slack alert of an urgent finding, once posted. */
  slackUrl?: string
}

/** One advisory affecting one package, across the repositories the caller may read audits of. */
export interface FindingGroup {
  /** Primary advisory id, e.g. `GHSA-xxxx-xxxx-xxxx`. */
  advisory: string
  /** Other ids of the advisory, such as CVE numbers. */
  aliases: string[]
  summary?: string
  url?: string
  package: string
  /** OSV ecosystem name: `npm`, `Go`, `PyPI`, ... */
  ecosystem: string
  severity: Severity
  /** Versions that fix it, lowest first; empty when there is no fix. */
  fixedIn: string[]
  /** Never empty. */
  repos: FindingRepo[]
  /** `open` when some repository has it open, otherwise `allowlisted`. */
  status: FindingStatus
  /**
   * When an audit of any of these repositories first reported it; the record time where no first
   * sighting was stored.
   */
  firstSeenAt: Timestamp
  /** The urgency verdict; absent while nothing judged the advisory. */
  urgency?: FindingUrgency
}

/**
 * `GET /api/audits/findings` — the findings of the newest audit of every repository the caller may
 * read audits of (`audits:read`), one group per advisory and package. Read from stored metrics.
 */
export interface FindingsResponse {
  /** Urgent groups first, then worst severity, then most repositories, then advisory id. */
  groups: FindingGroup[]
  /** Groups per severity, every status included. */
  severities: SeverityCounts
  /** Urgent groups that some repository has not allowlisted. */
  urgent: number
}

/**
 * A package's verdict under its repository's license policy: `unlisted` needs review (not on the
 * allow list), `unknown` has no recognizable license, `internal` is defined by an analyzed
 * repository, `ignored` is left out by the policy.
 */
export type LicenseVerdictName =
  | 'allowed'
  | 'unknown'
  | 'unlisted'
  | 'denied'
  | 'ignored'
  | 'internal'
  | 'excepted'

/** One package whose license a policy denies or wants reviewed, across readable repositories. */
export interface LicenseViolation {
  package: string
  /** OSV ecosystem name. */
  ecosystem: string
  versions: string[]
  /** License expressions as declared; empty when none is known. */
  licenses: string[]
  /** The worst verdict any of its repositories gives it. */
  verdict: 'denied' | 'unlisted' | 'unknown'
  /** Licenses or policy patterns responsible for the verdict. */
  culprits: string[]
  /** Only dev dependency groups use it, in every repository. */
  dev: boolean
  /** Repositories (`forge:path`) using it. */
  repos: string[]
}

/** One repository's newest license scan, counted per verdict. */
export interface LicensesRepoRow {
  /** `forge:path`. */
  repo: string
  analysisId: string
  createdAt: Timestamp
  /** Third-party packages, internal ones left out. */
  packages: number
  verdicts: Record<LicenseVerdictName, number>
  /** `missing` only when the policy requires a license file and the repository has none. */
  licenseFile: 'present' | 'missing' | 'not-required'
}

/** A package the license policy accepts although its license would not pass. */
export interface LicenseExceptionView {
  /** Package name; `*` wildcards allowed. */
  package: string
  version?: string
  /** The declared license expression it accepts; absent: any. */
  license?: string
  reason: string
  approvedBy?: string
  /** Last day it applies, `YYYY-MM-DD`. */
  expires?: string
}

/**
 * The parts of the organization's license policy beyond allow, deny and ignore.
 */
export interface LicensePolicyRules {
  /** Licenses that need a sign-off even when allowed. */
  review: string[]
  /** `ignore`: packages only dev dependency groups use are not judged. */
  devDependencies: 'check' | 'ignore'
  exceptions: LicenseExceptionView[]
}

/** The license policy that applies to the caller's repositories when no narrower entry does. */
export interface LicensePolicySummary extends LicensePolicyRules {
  /** Label of the preset the options match, when they match one. */
  preset?: string
  allow: string[]
  deny: string[]
  ignore: string[]
  unknown: 'warn' | 'violation'
  requireProjectLicense: boolean
  /** Settings entries narrower than the organization's that override it for some repositories. */
  overrides: number
  updatedAt?: Timestamp
  updatedBy?: string
}

/**
 * `GET /api/licenses` — the newest license scan of every repository the caller may read analyses
 * of: totals, license mix, violations, a row per repository, the policy and changes over the past
 * week. Read from stored metrics.
 */
export interface LicensesOverview {
  kpi: {
    /** Third-party packages added up over repositories: one used by two repositories counts twice. */
    packages: number
    repos: number
    denied: number
    /** Packages needing review: `unlisted`. */
    review: number
    unknown: number
    /** Distinct license expressions. */
    licenses: number
    /** Of those, the ones the policy allows. */
    allowedLicenses: number
    /** Internal packages added up over repositories. */
    internal: number
    /** Repositories whose policy requires a license file they lack. */
    missingLicenseFile: number
  }
  /** Packages per license expression, added up over repositories, most first; `UNKNOWN` for none. */
  mix: { license: string; packages: number }[]
  /** Denied first, then unlisted, then unknown; then most repositories. */
  violations: LicenseViolation[]
  repos: LicensesRepoRow[]
  /** Only for callers who may read the organization's `analyzers.licenses` entry (`settings:read`). */
  policy?: LicensePolicySummary
}

/** Tone of a health cell: `none` when there is nothing to judge (no record, not set up). */
export type HealthTone = 'ok' | 'warn' | 'bad' | 'info' | 'none'

/** One health cell: a short value (`72%`, `1 high`), a detail line (may be empty) and its tone. */
export interface RepoHealthCell {
  value: string
  sub: string
  tone: HealthTone
}

/**
 * The health cells of a repository: `security` needs `audits:read` on it, `licenses`
 * `analyses:read`; `review` (the automatic review setup) is shown to everyone who lists it.
 */
export type RepoHealthCellKey = 'security' | 'licenses' | 'review'

/** The cells a caller may read; cells it may not read are absent, never empty. */
export type RepoHealthCells = Partial<Record<RepoHealthCellKey, RepoHealthCell>>

/**
 * Overall state over the cells the caller may read: `failing` when one is `bad`, `warnings` when
 * one is `warn`, `not-analysed` when none has anything to judge, `healthy` otherwise.
 */
export type RepoHealthStatus = 'healthy' | 'warnings' | 'failing' | 'not-analysed'

/** How a repository learns about forge changes, in short. */
export interface RepoUpdatesSummary {
  /** `webhook`: deliveries arrived lately; `polling`: polled on its interval; `off`: neither. */
  via: 'webhook' | 'polling' | 'off'
  /** Polling interval in effect, when polled. */
  intervalMs?: number
  lastPolledAt?: Timestamp
  /** Error of the last poll, when it failed. */
  lastError?: string
}

/**
 * Whether Holtkeeper reviews a repository's merge requests on its own. `ready`: automatic review
 * is on, the bot is a member with at least Developer and webhooks arrive; `off`: the repository's
 * `mergeRequests.review` mode is not automatic;
 * `incomplete`: automatic but the bot or the webhook is missing. A bot or webhook that could not
 * be checked (`unknown`) does not make a setup incomplete.
 */
export interface RepoReviewSetup {
  state: 'ready' | 'off' | 'incomplete'
  /** `mergeRequests.review` is `automatic`. */
  automatic: boolean
  /** With `requested`: whether new merge requests get an offer; `false` posts nothing unasked. */
  offer?: boolean
  /** Why automatic review is off, when the setting says so. */
  offReason?: string
  /** The bot's membership as last checked; `low-role` is a member below Developer. */
  bot: 'member' | 'missing' | 'low-role' | 'unknown'
  botRole?: ForgeRole
  /** The bot's username on the forge, when known, for inviting it. */
  botUsername?: string
  webhook: 'ok' | 'missing' | 'failing' | 'unknown'
  /** When the bot membership was last checked. */
  checkedAt?: Timestamp
  /** What keeps the setup from `ready`, in the order to fix it. */
  missing: ('bot' | 'webhook' | 'automatic')[]
}

/** Holtkeeper's reviews of a repository over the last 30 days, from stored metrics. */
export interface RepoReviewsSummary {
  last30d: number
  lastAt?: Timestamp
  findings: number
  resolved: number
}

/** One repository Holtkeeper knows about, with its health. */
export interface RepoSummary {
  repo: RepoRef
  /** Set when the caller holds `settings:write` on this repository. */
  configurable?: true
  /** Over the security, licenses and review cells the caller may read. */
  health: RepoHealthStatus
  cells: RepoHealthCells
  /** When the newest record was stored; absent without records or without `analyses:read`. */
  lastAnalysedAt?: Timestamp
  /** Absent without `settings:read` on this repository (or a scope covering it). */
  updates?: RepoUpdatesSummary
  /** The newest audit's numbers, when the caller holds `audits:read` and there is one. */
  latestAudit?: SecuritySummary
  review: RepoReviewSetup
  /** Absent without `analyses:read`. */
  reviews?: RepoReviewsSummary
  /** Where the root REVIEW.md comes from and the open proposals; absent without `analyses:read`. */
  rules?: { page: 'stored' | 'computed'; reviewMd: boolean; proposals: number }
  /** One deterministic sentence of at most three facts, worst first. */
  summary: string
}

/**
 * `GET /api/repos`: every repository of the fleet (forge includes minus excludes,
 * see `fleetPatterns` of `@holtkeeper/core`) as the last stored listings name them, plus exact
 * paths among those patterns, that the caller may read, sorted by `forge:path`.
 */
export interface RepoList {
  repos: RepoSummary[]
}

/** A review status a Slack message can show, from in progress to done. */
export type SlackReviewStatusName = 'reviewing' | 'clean' | 'minor' | 'changes' | 'skipped'

/**
 * `GET /api/slack`: whether the Slack app credential (bot token and signing secret) is stored,
 * and the status emoji: the credential's overrides, the defaults they replace and the standard
 * emoji a default falls back to when the workspace lacks it.
 */
export interface SlackSettingsView {
  configured: boolean
  connectedAt?: string
  connectedBy?: string
  /** Emoji names (no colons) the credential overrides; absent statuses use `defaultEmoji`. */
  emoji: Partial<Record<SlackReviewStatusName, string>>
  /** Holtkeeper's custom emoji, uploaded to the workspace from the holtkeeper/.github repository. */
  defaultEmoji: Record<SlackReviewStatusName, string>
  /** What a status without an override shows when the workspace lacks its default emoji. */
  fallbackEmoji: Record<SlackReviewStatusName, string>
  /** Path of the Events API request URL, e.g. `/api/slack/events`. */
  eventsPath: string
}

/** `PUT /api/slack/connection`; `emoji` replaces the overrides, omitted keeps them. */
export interface SlackConnectInput {
  botToken: string
  signingSecret: string
  emoji?: Partial<Record<SlackReviewStatusName, string>>
}

/** `PUT /api/slack/emoji`: replaces the emoji overrides of the stored credential. */
export interface SlackEmojiInput {
  emoji: Partial<Record<SlackReviewStatusName, string>>
}

/** A credential without its secret. */
export interface CredentialView {
  id: string
  name: string
  kind: string
  url: string
  scope: Scope
  expiresAt?: Timestamp
  rotation?: RotationPolicy
  lastRotatedAt?: Timestamp
  lastError?: string
  /** Whether the server can issue a new token for this kind (`POST /api/credentials/:id/rotate`). */
  rotatable: boolean
  /** Kind-specific, non-secret configuration, e.g. an AI provider's endpoint options. */
  options?: Record<string, unknown>
  /** What the last `POST /api/credentials/:id/test` found the provider can do. */
  capabilities?: CredentialCapabilities
  /** What refers to the credential: forges, settings, trackers, webhooks. Absent when unknown. */
  usedBy?: CredentialUseView[]
  /** When something last used the secret (recorded at most once a minute). */
  lastUsedAt?: Timestamp
  createdAt: Timestamp
  updatedAt: Timestamp
}

/** One thing that refers to a credential, e.g. a panel forge or the `llm.provider` setting. */
export interface CredentialUseView {
  /** `forge`, `setting`, `tracker`, `webhook`, ... */
  kind: string
  /** The forge id, setting key, tracker id, ... */
  id: string
  label: string
  /** Web UI path that opens it, built with `webPaths`. */
  href?: string
}

/** One model an AI provider offers; prices in USD per million tokens. */
export interface ProviderModelView {
  id: string
  name?: string
  createdAt?: Timestamp
  pricing?: {
    inputPerMTok: number
    outputPerMTok: number
    cacheReadPerMTok?: number
    cacheWritePerMTok?: number
  }
  /** Whether the model calls tools, when the catalog says; agents need it. */
  toolCall?: boolean
  contextWindow?: number
  /**
   * `provider`: listed by the provider's API; `catalog`: from the AI catalog; `config`: only named in
   * the credential's options.
   */
  source: 'provider' | 'catalog' | 'config'
}

/** A provider of the AI catalog (models.dev) that `ai-sdk` credentials can use. */
export interface AiCatalogProviderView {
  id: string
  name: string
  /** AI SDK package Holtkeeper talks to it with. */
  package: string
  /** API root of OpenAI-compatible providers. */
  api?: string
  doc?: string
  /** Environment variables its key usually lives in, e.g. `OPENROUTER_API_KEY`. */
  env: string[]
  /** Models that call tools, which agents can use. */
  toolModels: number
}

/** `GET /api/ai/providers` — `error` when the catalog could not be loaded. */
export interface AiCatalogProviderList {
  providers: AiCatalogProviderView[]
  /** AI SDK packages a provider of your own can use. */
  packages: string[]
  error?: string
}

/** `POST /api/credentials/:id/test` — asks an `ai-sdk` provider's model for a one-word reply. */
export interface CredentialTestInput {
  /** Default: the credential's `model` option. */
  model?: string
}

export interface CredentialTestResult {
  ok: boolean
  model: string
  reply?: string
  latencyMs?: number
  error?: string
  /** Stored probe results; set for Anthropic and Anthropic-compatible providers. */
  capabilities?: CredentialCapabilities
}

/** `GET /api/credentials/:id/models` — `error` when the provider's API could not be asked. */
export interface ProviderModelList {
  models: ProviderModelView[]
  error?: string
}

/** `GET /api/credentials` */
export interface CredentialList {
  credentials: CredentialView[]
}

/** `POST /api/credentials` */
export interface CreateCredentialInput {
  name: string
  kind: string
  url: string
  scope: Scope
  secret: string
  expiresAt?: Timestamp
  rotation?: RotationPolicy
  /** Kind-specific configuration, stored unsealed; `{secret}` in header values refers to the secret. */
  options?: Record<string, unknown>
}

/**
 * `PATCH /api/credentials/:id`; a new `secret` replaces the stored one, new `options` replace the
 * stored ones and `{}` removes them.
 */
export type UpdateCredentialInput = Partial<CreateCredentialInput>

/** A stored setting; secret values are replaced by `null`. */
export interface SettingView {
  id: string
  key: string
  scope: Scope
  value: unknown
  secret: boolean
  updatedAt: Timestamp
  updatedBy?: string
  /**
   * Keys of `value` the setting no longer knows: readers ignore them as if they were not stored.
   * `movedTo` names where a moved option lives now. Absent when there are none.
   */
  unknownKeys?: UnknownSettingKeyView[]
}

/** A stored key a setting ignores; `movedTo` is set when the option moved to another setting. */
export interface UnknownSettingKeyView {
  key: string
  movedTo?: string
}

/** A setting the server understands. `schema` is JSON Schema for building forms. */
export interface SettingDefinitionView {
  key: string
  label: string
  description: string
  section: string
  secret: boolean
  /** Only one value for every repository: entries must be scoped `{ all: true }`. */
  global?: boolean
  schema: unknown
  /** What applies where no entry covers a repository; `null` when nothing applies until set. */
  default: unknown
  /** Markdown guidance for editors: what the setting changes and recommended values. */
  help?: string
  /** Ready-made values; applied to an object value, a preset sets its fields and keeps the others. */
  presets?: SettingPresetView[]
}

/** A named value of a setting the editor offers as a starting point. */
export interface SettingPresetView {
  id: string
  label: string
  description?: string
  value: unknown
}

/** `GET /api/settings` */
export interface SettingList {
  definitions: SettingDefinitionView[]
  settings: SettingView[]
  /** Users among the entries' `updatedBy`, by id; other ids (`system`, services) are absent. */
  people: Record<string, PersonView>
}

/** `PUT /api/settings` — creates or, with `id`, replaces an entry. */
export interface PutSettingInput {
  id?: string
  key: string
  scope: Scope
  value: unknown
}

/**
 * Layers a resolved value comes from, broad to narrow, a narrower one winning: the definition's
 * `default`, an entry scoped `{ all: true }` (`org`), an entry naming the repository by path or
 * path glob (`repo`).
 */
export type SettingLayer = 'default' | 'org' | 'repo'

/** Where a resolved value comes from. */
export interface SettingSource {
  layer: SettingLayer
  /** The entry; absent for `default`. */
  entry?: SettingView
}

/**
 * One key of the resolver: the single source that applies to the focus as a whole and the one it
 * replaces. `analyzers.<kind>` is one row per analyzer whose entry applies whole; values are not
 * merged field by field.
 */
export interface ResolvedSettingRow {
  key: string
  /** The definition's label. */
  label: string
  /** The definition's category (`SettingDefinitionView.section`), for grouping rows. */
  section: string
  /** The winning entry's value, or the definition's `default` without an entry. */
  value: unknown
  /** The winner. */
  source: SettingSource
  /** The next broader source the winner replaces with its value; absent when the default applies. */
  replaces?: SettingSource & { value: unknown }
  /** The entry that applies as a whole (`source.entry`); absent when the default applies. */
  entry?: SettingView
  /** Broader covering entries `entry` overrides. */
  overrides: number
}

/**
 * `GET /api/settings/resolve?repo=forge:path` — the winning entry per key and what it overrides,
 * for one repository.
 */
export interface ResolvedSettings {
  repo: RepoRef
  settings: Record<string, SettingView>
  /**
   * Every entry covering the repository per key, the one that applies first, then the ones it
   * overrides from narrow to broad.
   */
  cascade: Record<string, SettingView[]>
  /**
   * One row per setting the server defines, in definition order: only keys that exist, retired and
   * secret keys left out. `global` keys only ever show the `org` or `default` source.
   */
  rows: ResolvedSettingRow[]
}

/** Compact view of an analysis record for lists. */
export interface AnalysisSummary {
  id: string
  repo: RepoRef
  kind: string
  label: string
  ref?: string
  /** Commit the analysis ran on, when known. */
  sha?: string
  createdAt: Timestamp
  actor?: string
  metrics: Metric[]
}

/** `GET /api/analyses?repo=&kind=&before=&limit=` */
export interface AnalysisList {
  analyses: AnalysisSummary[]
  /** Names and avatars of the users among the records' actors. */
  people: Record<string, PersonView>
}

/** `GET /api/analyses/kinds` — analysis kinds the server understands. */
export interface AnalysisKindList {
  kinds: { kind: string; label: string }[]
}

/**
 * `GET /api/analyses/:id?compare=<id>` — the rendered report. It compares with `compare` when
 * given, otherwise with the previous record of the same kind and repository.
 */
export interface AnalysisDetail {
  analysis: AnalysisSummary
  previous?: AnalysisSummary
  report: Report
  /** The job that produced the record; absent for uploads and once the job is pruned. */
  job?: AnalysisJobSummary
}

/** The job behind an analysis record, as the record page shows it. */
export interface AnalysisJobSummary {
  id: string
  status: JobStatus
  trigger: JobTrigger
  analyzer: string
  createdAt: Timestamp
  finishedAt?: Timestamp
  /** Error of the latest failed attempt. */
  error?: string
}

/** What a stack component is: a language runtime, package manager, service image, base system, other image or tool. */
export type StackComponentKind = 'runtime' | 'package-manager' | 'service' | 'os' | 'image' | 'tool'

/** Support of a release line when the stack analysis ran: ended, ending within its `soonDays`, LTS, active, not known. */
export type StackSupport = 'eol' | 'eol-soon' | 'lts' | 'active' | 'unknown'

/** How far a used version is behind the component's latest release; `floating` names no version. */
export type StackLag = 'current' | 'patch' | 'minor' | 'major' | 'ahead' | 'unknown' | 'floating'

/** One place one repository names a version of a stack component, judged when the analysis ran. */
export interface StackUse {
  /** Repository path on the fleet record's forge. */
  repo: string
  file: string
  via: 'version-file' | 'dockerfile' | 'compose' | 'ci' | 'deploy'
  /** As written, e.g. `22-alpine`. */
  declared: string
  /** Comparable version as precise as written; absent when floating. */
  version?: string
  variant?: string
  image?: string
  lag: StackLag
  support: StackSupport
  /** Release line the version belongs to, e.g. `22`. */
  cycle?: string
  /** End of life of that line, `YYYY-MM-DD`. */
  eolDate?: string
}

/** A runtime, package manager, image or tool a forge's repositories use, with every use. */
export interface StackTool {
  /** Stable across records and forges: `node`, `postgres`, `image:registry.test/shapes/base`. */
  id: string
  name: string
  kind: StackComponentKind
  latest?: string
  /** Newest release of a supported LTS line, for products that have them. */
  latestLts?: string
  /** Release lines of the product as the lifecycle source lists them; absent when none is known. */
  cycles?: StackCycle[]
  uses: StackUse[]
}

/** One release line of a stack component's lifecycle, as recorded when the analysis ran. */
export interface StackCycle {
  /** Release line, e.g. `22`, `1.23`, `24.04`. */
  cycle: string
  releaseDate?: string
  /** End of life: a date, `true` when ended without a known date, `false` when none is planned. */
  eol: string | boolean
  /** Long-term support: `true`, or the date the line entered it. */
  lts?: string | boolean
  /** Newest release of the line. */
  latest?: string
}

export type StackConventionMode = 'exact' | 'json-subset' | 'yaml-subset' | 'lines-present'

/** A repository file against a convention's golden content: `error` when it could not be compared. */
export type StackConventionStatus = 'matches' | 'drifts' | 'missing' | 'error'

/** One repository checked against one repository convention. */
export interface StackConventionResult {
  repo: string
  /** The convention's file path. */
  file: string
  mode: StackConventionMode
  status: StackConventionStatus
  problems: string[]
  /** Id of the suggested fix, for `POST /api/analyses/:analysisId/changes`. */
  changeId?: string
  /** What the suggested fix changes, per file. */
  diff?: FileDiff[]
}

/** A repository of a forge's stack record. */
export interface StackRepoView {
  path: string
  webUrl?: string
  /** Set when the analysis could not read it. */
  error?: string
  archived?: boolean
}

/**
 * The newest `stack` record of one forge (a fleet-scope analyzer run over that forge's fleet),
 * limited to the repositories the caller may read.
 */
export interface StackFleetView {
  forge: string
  analysisId: string
  createdAt: Timestamp
  /** When versions and release lines were looked up; support is judged at this time. */
  checkedAt: Timestamp
  soonDays: number
  repos: StackRepoView[]
  tools: StackTool[]
  conventions: StackConventionResult[]
  /** Since the forge's previous record: uses that newly reached or left an ended or ending line. */
  changes?: {
    since: Timestamp
    newEol: number
    resolvedEol: number
    newDrifts: number
    resolvedDrifts: number
  }
}

/**
 * `GET /api/stack` — the newest `stack` record of every forge with a repository the caller may
 * read (`analyses:read`), one entry per forge. Reads stored records only.
 */
export interface StackOverview {
  fleets: StackFleetView[]
}

/** A repository in the dependency table and the `depgraph` record its dependencies come from. */
export interface DependencyRepo {
  repo: RepoRef
  analysisId?: string
  ref?: string
  createdAt?: Timestamp
  /** Libraries it uses at an exact version. */
  dependencies: number
}

/** Repositories on one version of a library, and how far that version is behind the latest. */
export interface DependencyVersionSpread {
  version: string
  repos: number
  /** Breaking releases behind the registry's latest: majors, and minors below 1.0. */
  majorsBehind: number
}

/** One library row of `GET /api/dependencies`. */
export interface DependencyRow {
  ecosystem: LibraryEcosystem
  name: string
  /** Defined by one of the organization's repositories; never part of the third-party counts. */
  internal: boolean
  /** Repositories using it as `forge:path` and their versions. */
  usedBy: { repo: string; versions: string[] }[]
  /** Lowest version first. */
  versions: DependencyVersionSpread[]
  /** Newest release the registry reported, from the library index runs. */
  latest?: string
  /** The most breaking releases any repository is behind `latest`. */
  majorsBehind: number
  /** Repositories on a version at least one breaking release behind `latest`. */
  reposBehind: number
  /** Distinct advisories in the newest audits of the repositories using it, with the worst severity. */
  advisories: { count: number; severity?: Severity }
  /** Distinct license expressions the newest license scans report. */
  licenses: string[]
  /** The worst license verdict of those scans, by the repositories' own policies. */
  licenseVerdict?: string
}

/**
 * `GET /api/dependencies` — one row per library (npm and Go) the readable repositories use,
 * from their newest `depgraph` and `usages` records, joined with the latest versions of the
 * library index, the newest audits and license scans. Reads stored data only.
 */
export interface DependencyTable {
  repos: DependencyRepo[]
  /** Third-party first, then by breaking releases behind, advisories, repositories and name. */
  libraries: DependencyRow[]
  totals: {
    /** Third-party libraries. */
    libraries: number
    internal: number
    behindMajor: number
    withAdvisories: number
  }
}

/** One library of `GET /api/dependencies/search`. */
export interface DependencySearchHit {
  ecosystem: LibraryEcosystem
  name: string
  internal: boolean
  latest?: string
  /** Readable repositories using it. */
  usedBy: number
}

/**
 * `GET /api/dependencies/search?q=&limit=` — libraries the readable repositories use whose name
 * contains `q` (case-insensitive): name prefixes first, then the most used, at most `limit`
 * (default 10, at most 50).
 */
export interface DependencySearchResult {
  libraries: DependencySearchHit[]
}

/** An advisory one of the library's used versions is affected by. */
export interface DependencyAdvisory {
  id: string
  severity: Severity
  summary: string
  url: string
  fixedVersions: string[]
  /** Affected versions seen in the audits. */
  versions: string[]
  /** Repositories whose newest audit reports it, as `forge:path`. */
  repos: string[]
}

/** The license of one version and each repository policy's verdict on it. */
export interface DependencyLicense {
  version: string
  licenses: string[]
  verdicts: { verdict: string; repos: string[] }[]
}

/**
 * `GET /api/dependencies/library?ecosystem=&name=` — the Overview and Docs tabs of one library:
 * who uses which version, advisories, licenses, the indexed versions
 * with their package size and the documents of the newest indexed one. An internal package
 * that only the public API catalog knows is found too, with empty lists. Upgrade readiness is not
 * part of it: it loads on demand from `GET /api/dependencies/upgrade`.
 */
export interface DependencyDetail {
  ecosystem: LibraryEcosystem
  name: string
  internal: boolean
  latest?: string
  latestCheckedAt?: Timestamp
  description?: string
  homepage?: string
  repository?: string
  /** Empty for an internal package no readable repository depends on yet. */
  usedBy: {
    repo: RepoRef
    versions: string[]
    majorsBehind: number
  }[]
  versions: DependencyVersionSpread[]
  /** Versions the library index keeps, highest first. */
  indexed: {
    version: string
    roles: LibraryVersionRole[]
    publishedAt?: Timestamp
    deprecated?: string
    /** What the published npm package weighs; absent until the index measured it. */
    size?: LibraryPackageSize
  }[]
  advisories: DependencyAdvisory[]
  licenses: DependencyLicense[]
  docs: {
    version?: string
    documents: {
      source: LibraryChunk['source']
      path: string
      chunks: number
    }[]
  }
}

/**
 * `GET /api/dependencies/api?ecosystem=&name=` — the API tab of one library: where an internal
 * package is defined and how much of its public API is exported and documented, per entry point.
 */
export interface DependencyApi {
  ecosystem: LibraryEcosystem
  name: string
  /** The newest public API record defining an internal package; absent for third-party libraries. */
  definedIn?: { repo: RepoRef; ref?: string; analysisId: string }
  /** Version the counts describe. */
  version?: string
  /** Absent when no public API of the library is on record. */
  api?: { exports: number; documented: number }
  /** Entry point subpaths, `.` first; empty when none is on record. */
  subpaths: string[]
}

/** One API change between the two versions of an upgrade; `added` exports are left out. */
export interface DependencyApiChange {
  change: 'removed' | 'changed' | 'deprecated'
  subpath: string
  name: string
  kind?: string
  before?: string
  after?: string
}

/**
 * `GET /api/dependencies/upgrade?ecosystem=&name=&from=&to=` — the Upgrade tab: changelog and
 * migration notes in (from, to], the API changes and the uses they affect in readable
 * repositories (npm). `from` defaults to the oldest version in use, `to` to the latest.
 */
export interface DependencyUpgrade {
  ecosystem: LibraryEcosystem
  name: string
  from?: string
  to?: string
  /** Markdown from the library index; third-party text, never instructions. */
  changes?: string
  api?: DependencyApiChange[]
  impact?: UpgradeImpact
  /** Why a part is missing, e.g. a version without an indexed API. */
  notes: string[]
}

/** `POST /api/analyses/:id/changes` — builds a patch of some of a report's proposed changes. */
export interface ApplyChangesInput {
  /** `CodeChange` ids from the report's `changes` blocks. */
  ids: string[]
}

/** Result of `POST /api/analyses/:id/changes`. Changes with conflicts are left out of the patch. */
export interface ApplyChangesResult {
  applied: string[]
  conflicts: Conflict[]
  /** Unified diff of the applied changes, for `git apply`. */
  patch: string
}

/** `POST /api/analyses` — `data` must match the kind's schema. */
export interface IngestAnalysis {
  repo: RepoRef
  kind: string
  ref?: string
  createdAt?: Timestamp
  data: unknown
  /**
   * Binary files stored next to the record, tagged with it; each `id` must be the SHA-256 (hex)
   * of the decoded content.
   */
  artifacts?: {
    id: string
    base64: string
    contentType?: string
    name?: string
  }[]
}

/** A user named by an id somewhere in a response (an actor, an author, `updatedBy`). */
export interface PersonView {
  name: string
  avatarUrl: string
}

// Users (only with the `users` auth provider), under `/api/auth`.

/**
 * How a user reads in the panel: a config super admin, an admin, a GitLab member, an agent account,
 * or a legacy account from before GitLab sign-in that cannot sign in any more.
 */
export type UserRole = 'super-admin' | 'admin' | 'member' | 'agent' | 'legacy'

/** A user as `GET /api/auth/admin/users` lists them. */
export interface UserView {
  id: string
  name: string
  email?: string
  /** Manual grants only: the admin flag or an agent preset. Repository access is in `access`. */
  grants: Grant[]
  disabled: boolean
  createdAt: Timestamp
  /** Who created the account: `gitlab` for sign-in, `cli`, or the id of the admin. */
  createdBy?: string
  /** The person behind `createdBy` when it is a user. */
  creator?: PersonView
  /** The user's GitLab account; absent for agent accounts. */
  gitlab?: { id: string; username: string; webUrl?: string }
  role: UserRole
  /** Repositories managed and read through forge roles, and when they were last synced. */
  access: { manage: number; read: number; syncedAt?: Timestamp }
  avatarUrl: string
  /** When the user last made a signed-in request (recorded at most once a minute). */
  lastSeenAt?: Timestamp
}

/**
 * `DELETE /api/auth/admin/users/:id` (one account) and `DELETE /api/auth/admin/legacy-users`
 * (every legacy account the caller may delete): who was deleted, as which kind of account, and
 * which legacy accounts were kept and why.
 */
export interface DeleteUsersResult {
  deleted: { id: string; name: string; kind: 'gitlab' | 'agent' | 'legacy' }[]
  skipped: { id: string; name: string; reason: string }[]
}

/** One repository a user may reach through their forge role. */
export interface RepoAccessView {
  forge: string
  path: string
  /** Forge access level: 10 guest, 15 planner, 20 reporter, 30 developer, 40 maintainer, 50 owner. */
  level: number
  role: 'manage' | 'read'
  /** `sign-in`: the person's own sign-in (levels are lower bounds); `sweep`: the periodic sync. */
  source: 'sign-in' | 'sweep'
  syncedAt: Timestamp
}

/** `GET /api/auth/admin/users/:id/access` */
export interface UserAccessView {
  repos: RepoAccessView[]
  /** The forge level at and above which a repository is managed (`manageRole`). */
  manageLevel: number
}

/** `GET /api/auth/me`: the caller's own account with their repository access. */
export interface AccountView extends UserView, UserAccessView {}

/** `GET /api/auth/admin/users` */
export interface UserList {
  users: UserView[]
}

/** `POST /api/auth/admin/users`: creates an agent account. `admin` needs a super admin. */
export interface CreateAgentInput {
  name: string
  preset: 'viewer' | 'admin'
}

/** A login link for an agent account; shown once. */
export interface LinkResponse {
  user: UserView
  link: string
  expiresAt: Timestamp
}

/**
 * `PATCH /api/auth/admin/users/:id`. `admin` (GitLab users) needs a super admin; `preset` is for
 * agents only. Never on yourself or a config super admin.
 */
export interface UpdateUserInput {
  name?: string
  disabled?: boolean
  admin?: boolean
  preset?: 'viewer' | 'admin'
}

/** `POST /api/auth/admin/users/:id/login-link` */
export interface LoginLinkInput {
  ttl?: '15m' | '1h' | '24h'
}

/** `PATCH /api/auth/me` */
export interface RenameSelfInput {
  name: string
}

/** Why a background sign-in ended without a session. */
export type SignInRunFailure = 'no-access' | 'disabled' | 'failed' | 'timeout' | 'interrupted'

/**
 * `GET /api/auth/signin/status` — the sign-in this browser is waiting for, after GitLab sent it
 * back: who signed in, the step running now, and how far the listing of their projects got.
 * `done` comes with the session cookie and `next`, the page to open.
 */
export interface SignInProgress {
  state: 'running' | 'done' | 'failed'
  /** Provider label, e.g. `GitLab`. */
  provider: string
  username: string
  /** `reading` the person's projects, `matching` them to tracked repositories, `access` stored. */
  step: 'reading' | 'matching' | 'access'
  /** Projects read so far. */
  read: number
  /** How many projects the provider says there are, when it says. */
  total?: number
  /** How many of the projects Holtkeeper tracks; set from the `access` step. */
  tracked?: number
  failure?: SignInRunFailure
  next?: string
}

/** The outcome of one access sweep. */
export interface AccessSyncStatus {
  at: Timestamp
  /** Tracked repositories whose members were read. */
  repos: number
  /** Users whose access changed. */
  users: number
  added: number
  removed: number
  /** Repositories (or forges, when listing failed) whose access was kept as it was. */
  failed: { repo: string; error: string }[]
  /** Whether a panel forge serves the sign-in GitLab. */
  forgeMatched: boolean
}

/** `GET /api/access/status` */
export interface AccessStatusResponse {
  last?: AccessSyncStatus
  signIn?: { provider: string; url: string }
  forgeMatched: boolean
}

/** `GET /api/jobs/:id` — a background analysis run with its attempts; the log is read apart. */
export type Job = StoredJob

/** A job as lists show it. */
export type JobSummary = StoredJob

/**
 * `GET /api/jobs?status=&repo=&repos=&analyzer=&trigger=&schedule=&signature=&analysisId=&q=&limit=&before=`
 * — newest first, only repositories the caller may read (filtered before `limit`). `repos` is a
 * comma list of `forge:path` (fleet-scope jobs: `forge:*`); `signature` matches `errorSignature`
 * exactly; `analysisId` keeps the jobs that wrote that analysis; `q` (at most 200 characters)
 * keeps jobs whose id starts with it or whose repository path, analyzer kind or analyzer
 * label contains it, ignoring case. `people` resolves the jobs' actors that are users.
 */
export interface JobList {
  jobs: JobSummary[]
  people: Record<string, PersonView>
  /**
   * Why each queued job of `jobs` has not started (job id → `JobWait`), from the same claim rules
   * as `GET /api/jobs/:id/why`, so a list needs no request per row. Only queued jobs have an entry.
   */
  waitHints: Record<string, JobWait>
  /**
   * What the agent runs of each job of `jobs` cost so far in USD (job id → cost), counted only for
   * analyzers that use an agent and jobs whose target the caller may `ai:read` or `ai:admin`; jobs
   * without a cost (or whose cost the caller may not read) have no entry.
   */
  costs: Record<string, number>
}

/** A wait reason kind of `JobStats.waits`, or `capacity`: nothing but a free worker slot is missing. */
export type JobWaitKind = WaitReason['kind'] | 'capacity'

/** A worker that announced itself within the registry TTL, with the jobs it runs now. */
export interface JobWorkerView {
  id: string
  lastSeen: Timestamp
  running: number
}

/**
 * `GET /api/jobs/stats?repos=`: the queue at a glance, counted only over repositories (and fleets of
 * fleet-scope jobs) the caller may `analyses:read`, narrowed further to `repos` (comma list of `forge:path`) when given. `queue.queued` and `queue.running` are live; `queue.failed` and
 * `queue.blocked` count jobs created in the last `windowHours`. `claimLatency` is the time from a
 * job becoming due (`runAfter`) to its latest claim, over jobs started in the window (percentiles
 * absent without samples). `waits` buckets the oldest queued jobs in claim order (at most 50,
 * `sampled` of them) by every reason holding each back. `running.costUsd` is what the running jobs'
 * agent runs spent so far, over those the caller may `ai:read` or `ai:admin`; absent without any AI
 * read permission. `workers` (live workers, most recently seen first) is present only for
 * callers with `analyses:read` over everything.
 */
export interface JobStats {
  at: Timestamp
  windowHours: number
  queue: { queued: number; running: number; failed: number; blocked: number }
  claimLatency: { samples: number; p50Ms?: number; p95Ms?: number }
  waits: { sampled: number; reasons: { kind: JobWaitKind; count: number }[] }
  running: { jobs: number; costUsd?: number }
  workers?: JobWorkerView[]
}

export type {
  JobAttempt,
  JobFailureGroup,
  JobLogLine,
  JobProgress,
  JobProgressStep,
  JobStep,
  JobWait,
  WaitReason,
}

/** A repository (or a forge's fleet, for fleet-scope jobs) that has jobs the caller may read. */
export interface JobTargetView {
  /** `forge:path`; for fleet-scope jobs `forge:*`. */
  repo: string
}

/** `GET /api/jobs/targets` — every repository or fleet with jobs the caller may read. */
export interface JobTargetList {
  targets: JobTargetView[]
}

/**
 * `GET /api/jobs/:id/why` — why the job exists and how it stands: `origin` names the trigger,
 * schedule and retries in a sentence; `outcome` how a finished, blocked or running job stands;
 * `wait` what keeps a queued job from starting, computed from the claim rules.
 */
export interface JobWhy {
  origin: string
  /** Principal id of the person who asked for the run, resolved in `people` when a user. */
  actor?: string
  outcome?: string
  wait?: JobWait
  /** Where the job's commands run (`jobs.execution.mode`): `host`, `mise` or `container`. */
  mode: 'host' | 'mise' | 'container'
  people: Record<string, PersonView>
}

/**
 * `GET /api/jobs/:id/log?attempt=&offset=&limit=&tail=` — one page of an attempt's log (default:
 * the latest attempt, from line 0, 500 lines, at most 2000). With `tail` the last lines instead.
 * Poll with `offset = offset + lines.length` until `complete`.
 */
export interface JobLog extends JobLogPage {
  attempt: number
  /** Attempts the job has started; attempt numbers run from 1 to this. */
  attempts: number
}

/**
 * `GET /api/jobs/:id/runs`: the job's agent runs, newest first, with what they cost together;
 * runs with a `transcriptRef` can be read through `/api/jobs/:id/transcripts/:ref`.
 */
export interface JobRunList {
  runs: AiUsageRecord[]
  costUsd: number
}

/**
 * `GET /api/jobs/:id/transcripts/:ref`: one agent run's
 * transcript (`ref` is its artifact id). Lines are its start, model messages, tool calls, tool
 * results cut to a few thousand characters, and the outcome with usage and cost; secrets are
 * redacted before anything is stored.
 */
export interface AgentTranscriptView {
  ref: string
  lines: TranscriptLine[]
}

/**
 * `GET /api/jobs/failures?days=&analyzer=&repos=` — jobs that failed for good in the last `days`
 * (default 7, at most 90), grouped by analyzer and `errorSignature`, only repositories the
 * caller may read.
 */
export interface JobFailureList {
  failures: JobFailureGroup[]
}

/**
 * `GET /api/jobs/count?status=&repos=&analyzer=&trigger=&since=`: how many jobs match, counted only
 * over repositories (and fleets of fleet-scope jobs) the caller may read, with the same filters as `JobList`
 * (`analysisId`, `repo`, `schedule`, `signature` and `q` too); `since`
 * counts jobs created at or after it. `byStatus` has every status, zero included, and sums to `total`.
 */
export interface JobCountView {
  total: number
  byStatus: Record<JobStatus, number>
}

/**
 * `POST /api/jobs` — queues an analyzer run. Repo-scope analyzers take `repo` (`forge:path`),
 * fleet-scope analyzers take `forge` (a forge id; they run over that forge's whole fleet).
 * `options` must match the analyzer's options.
 */
export interface CreateJobInput {
  analyzer: string
  repo?: string
  forge?: string
  ref?: string
  options?: Record<string, unknown>
}

/**
 * `POST /api/analyses/backfill`: runs a repository analyzer (e.g. `api-surface`) on past
 * releases. Answers 202 at once; repositories are walked in the background and the outcome is
 * audited as `analysis.backfill_result`. With `repos` (path patterns, as in scopes) it covers the
 * fleet's repositories they match; without `repo` or `repos` every repository of the fleet. `limit` newest releases per repository (default 20, at most 100); a
 * release is a plain tag or a commit carrying monorepo package tags (`@scope/name@1.2.3`).
 * Releases the analyzer has analyzed are skipped.
 */
export interface AnalysisBackfillInput {
  analyzer: string
  repo?: string
  repos?: string[]
  limit?: number
}

/** One repository on the Releases overview, as last read from its forge. */
export type ReleaseCard = ReleaseBoardRow

/**
 * `GET /api/releases/overview?activity=&refresh=1`: one card per repository the caller may read that
 * turned releases on (`releases.enabled`); with `activity` (`1m`, `3m`, `6m`) only repositories the
 * caller was active in during that period (`MyActivity`).
 */
export interface ReleaseOverview {
  cards: ReleaseCard[]
  /**
   * When the last full read of the forges finished. Cards come from a snapshot the server rereads
   * shortly after forge events of a repository and every half hour; `refresh` starts a full read.
   */
  readAt: string
  /** A full read is running; the cards change when it finishes. */
  refreshing: boolean
}

/**
 * `GET /api/releases/timeline?repo=&offset=&limit=`: versions of one repository, newest first,
 * `limit` per page (default 10, at most 30). The first page (`offset` 0) of a repository with
 * releases on also carries `next`, what waits for the next version, from the overview snapshot.
 * Ranges between two version tags are read from the forge once and cached for good.
 */
export interface ReleaseTimelineView {
  repo: RepoRef
  /** Releases are turned on for the repository. */
  enabled: boolean
  next?: ReleaseBoardRow
  versions: ReleaseVersion[]
  /** Versions in all; release candidates count only when the flow makes them. */
  total: number
  /** Offset of the next page while older versions remain. */
  nextOffset?: number
}

/**
 * `GET /api/releases/version?repo=&tag=`: one version in full (entries, changelog, tasks, compare
 * link) and, when environments are configured, its live deploy state read from the forge. 404 when
 * the tag is not a version.
 */
export type ReleaseVersionDetailView = ReleaseVersionDetail & {
  deploy?: DeployState
}

export type {
  DependencyChangeKind,
  DependencyDiff,
  DependencyEcosystem,
  DependencyRoot,
  DependencySide,
  DirectDependencyChange,
  TransitiveDependencyChange,
} from '@holtkeeper/dep-diff'

/**
 * `GET /api/releases/compare?repo=&from=&to=`: the changes between two refs of one repository.
 * `from` and `to` name versions, tags or branches; without `to` the target branch (the next
 * release), without `from` the version before `to`. Entries, changelog, tasks and bump as
 * `release_changes` has them; tasks carry tracker issues only when the range ends at a version or
 * the configured target or source branch. `dependencies` are the npm and Go dependency changes
 * between the two ends, `null` with `dependenciesUnavailable` saying why when they could not be
 * read (no start, a forge that cannot compare commits, a failed comparison). Results between two
 * version tags are cached. `summaryAvailable` is true when the caller may ask for an AI
 * description (`releases:run`) and an AI agent is configured for the repository.
 */
export type ReleaseCompareView = RangeChanges & {
  repo: RepoRef
  /** Exclusive start as resolved: a version tag or the ref given; absent for the whole history. */
  from?: string
  /** The end as resolved: a version tag, or the branch. */
  to: string
  /** `to` is the target branch: these changes wait for the next version. */
  unreleased: boolean
  compareUrl?: string
  dependencies: DependencyDiff | null
  dependenciesUnavailable?: string
  summaryAvailable: boolean
}

/** One version a comparison can start or end at. */
export interface ReleaseCompareVersion {
  tag: string
  version: string
  sha: string
  date?: string
  /** The version has a prerelease part (`1.2.0-rc.1`). */
  prerelease?: boolean
  /** Deploy environments that run this version now, in configured order; absent when none. */
  environments?: string[]
}

/**
 * `GET /api/releases/refs?repo=`: what a comparison can name in one repository: every version tag
 * newest first (release candidates included, marked `prerelease`) and the flow's target branch
 * (the repository's default branch unless the `releases` setting names one) and, when set, its
 * source branch. Needs `releases:read` on the repository.
 */
export interface ReleaseCompareRefs {
  repo: RepoRef
  versions: ReleaseCompareVersion[]
  /** `environments`: deploy environments that run the branch now, as on versions. */
  branches: { name: string; role: 'target' | 'source'; environments?: string[] }[]
}

/**
 * `POST /api/releases/compare/summary`: has the repository's AI agent describe what changed
 * between `from` and `to` (resolved as `GET /api/releases/compare`), from the commit entries and
 * the dependency changes, plus the code diff when `code` is set (a heavier tier). The description
 * runs in the background: the answer (`ReleaseCompareSummaryState`) is `running`, or `done` when a
 * description of the same commits, `code` flag and AI language exists. A second request while one
 * runs joins it instead of starting another; a `failed` one is started again. Needs
 * `releases:run` on the repository and an agent configured for it (409 otherwise); nothing is
 * written to the forge.
 */
export interface ReleaseCompareSummaryInput {
  repo: string
  from?: string
  to?: string
  code?: boolean
}

/**
 * A finished description of a comparison. Between two fixed commits (version tags) one is kept per
 * `code` flag and AI language and answered again with `cached` true.
 */
export interface ReleaseCompareSummary {
  markdown: string
  /** The code diff was part of the input. */
  code: boolean
  cached: boolean
}

/**
 * `GET /api/releases/compare/summary?repo=&from=&to=&code=`, also the answer of the `POST`: where
 * the AI description of a range stands, kept per pair of commits the ends resolve to, `code` flag
 * and AI language. `none`: never described (or the result expired); `running` since `startedAt`
 * (a run whose process died reads as `none` after a while); `done` with the description;
 * `failed` with the error, for a few minutes. Without `code` in the query the answer is the
 * running description of either flag, else the finished one with code, else the one without;
 * `code` then says which. The `GET` needs `releases:read` and never starts anything.
 */
export interface ReleaseCompareSummaryState {
  status: 'none' | 'running' | 'done' | 'failed'
  code?: boolean
  markdown?: string
  cached?: boolean
  startedAt?: string
  error?: string
}

/** One of the repository's own packages whose public API differs between two compared refs. */
export interface ReleaseCompareApiPackage {
  name: string
  /** `Go` for Go packages, else `npm`. */
  ecosystem?: ApiEcosystem
  /** The package's version at the start; absent when the package is new. */
  from?: string
  /** The package's version at the end; absent when the package was removed. */
  to?: string
  /** The API diff as `@holtkeeper/api-surface` computes it, plain JSON. */
  diff?: PackageDiff
  /** `diff` rendered as Markdown (`renderDiff`). */
  markdown: string
  /**
   * Uses in other repositories of the organization that the removed, changed or deprecated
   * exports touch, from their newest `usages` records and limited to the caller's snippet reach:
   * `repos` affected, use counts at `breaking` and `check` level. Absent when nothing but
   * additions changed or no repository's uses are affected.
   */
  impact?: { repos: number; breaking: number; check: number; markdown?: string }
}

/**
 * `GET /api/releases/compare/api?repo=&from=&to=`: how the public API of the repository's own
 * packages changed between two refs (resolved as `GET /api/releases/compare`), from stored
 * `api-surface` records. A version end reads the record of that tag (or its commit), the target
 * branch the newest default-branch record. `packages` lists only packages that changed (new and
 * removed ones included); `missing` names packages with no record at one end (`both` when neither
 * end has one, named from the newest record); `recorded` is false when the repository has no
 * `api-surface` record with data at all. Nothing was compared when `packages` is empty and
 * `missing` is not. `backfill` is set while something is missing or nothing is recorded and says
 * whether the caller may queue `api-surface` for the repository (`POST /api/jobs` or
 * `POST /api/analyses/backfill`); its `refs` are the tags or commits of the ends without a record,
 * to queue `api-surface` at (a target branch end is recorded by its scheduled run).
 * Needs `releases:read` on the repository and catalog reach to it (403 otherwise).
 */
export interface ReleaseCompareApi {
  packages: ReleaseCompareApiPackage[]
  missing: { name: string; side: 'from' | 'to' | 'both' }[]
  recorded: boolean
  backfill?: { allowed: boolean; refs?: string[] }
  /**
   * The `api-surface` jobs of the ends the comparison lacks: per ref of `backfill.refs`, and for a
   * target branch end its default-branch jobs (listed under the branch name), the newest job while
   * it is queued or running, or when it failed in the last day (`error` set). When nothing is
   * recorded and no ref can be snapshotted, also the queued and running jobs of a releases
   * backfill, which queues them in the background shortly after it is started. Only for callers
   * who may read the repository's analyses; absent when there is none.
   */
  snapshots?: ReleaseCompareSnapshot[]
}

/** One `api-surface` job snapshotting a ref the comparison lacks, see `ReleaseCompareApi`. */
export interface ReleaseCompareSnapshot {
  ref: string
  status: 'queued' | 'running' | 'failed'
  jobId: string
  error?: string
}

/**
 * `GET /api/releases/compare/package?repo=&package=&ecosystem=&from=&to=`: what changed in one
 * dependency between two of its versions, as the `package_changes` MCP tool answers it for the
 * caller: the API diff, for third-party packages the changelog and migration notes, and the uses
 * the upgrade affects, narrowed to `repo`. `found` is false when the package or one of the
 * versions is not indexed; `markdown` then says what is known. Needs `releases:read` on the
 * repository; everything read is limited to the caller's catalog and snippet reach.
 */
export interface ReleaseComparePackage {
  markdown: string
  found: boolean
}

export type { UpgradeCheckData, UpgradeFinding, UpgradeSeverity, UpgradeVerdict }

/**
 * `GET /api/releases/compare/check?repo=&from=&to=`: the AI breaking-change check of a range,
 * resolved like `/releases/compare`. `none`: never run for these two commits; `queued` and
 * `running` carry the job; `failed` the job's error (a budget stop included) and, when an earlier
 * run of the same range finished, its result too; `done` the newest finished result. A check is
 * kept per pair of commits, so a branch end that moved is a new range. Needs `releases:read`.
 */
export interface ReleaseCompareCheck {
  status: 'none' | 'queued' | 'running' | 'failed' | 'done'
  jobId?: string
  analysisId?: string
  data?: UpgradeCheckData
  error?: string
}

/**
 * Body of `POST /api/releases/compare/check`: the range as `/releases/compare` takes it; `force`
 * runs again even when a finished check of the same commits exists.
 */
export interface ReleaseCompareCheckInput {
  repo: string
  from?: string
  to?: string
  force?: boolean
}

/**
 * Answer of `POST /api/releases/compare/check`: `existing` is the finished check of the same
 * commits that was returned instead of queueing one (without `force`), with the job that wrote it
 * when it is still known; otherwise `jobId` is the queued job, or the queued or running one that
 * already checks this range.
 */
export interface ReleaseCompareCheckStart {
  jobId?: string
  existing?: string
}

/**
 * `GET /api/releases/detect?repo=`: the release flow suggested from what the repository already
 * does, read from the forge on each request and never kept in the snapshot. `configured` is true
 * when a `releases` setting already names the repository. Needs
 * `releases:read` on the repository.
 */
export interface ReleaseDetectView {
  repo: RepoRef
  detection: FlowDetection
  configured: boolean
}

/** How many changes of each kind a QA task has. */
export interface QaChangeCounts {
  /** Merged merge requests. */
  merged: number
  /** Open merge requests, not merged yet. */
  open: number
  /** Commits and merges pushed without a merge request. */
  direct: number
}

/** One task of Releases › QA. */
export interface QaTaskRow {
  key: string
  /** The tracker's title, else one taken from merge request and commit titles; may be empty. */
  title: string
  issue?: Issue
  /** The tracker page: the issue's own, else `changelog.ticketUrl` of the release flow. */
  url?: string
  /** Repositories with changes of the task in the period, by newest change. */
  repos: RepoRef[]
  /** Time of the newest change in the period. */
  lastAt: string
  counts: QaChangeCounts
  authors: string[]
  /** State of the newest summary the caller may read: `stale` when changes came or went since. */
  summary?: 'fresh' | 'stale'
}

/**
 * `GET /api/qa/tasks?days=&activity=`: tasks with changes in the last `days` (7, 30 or 90) in the
 * repositories the caller may read releases of (with `activity`, only those the caller was active
 * in during that period), newest first. Repositories are read from the
 * forges in the background and kept for a few minutes; `pending` counts those not read yet, so
 * clients ask again while it is above zero.
 */
export interface QaTaskList {
  tasks: QaTaskRow[]
  days: number
  /** Changes in the period without a ticket key or with placeholder keys only; not listed. */
  untracked: number
  repos: {
    /** Repositories with the `qa` setting on that the caller may read. */
    listed: number
    /** Of them, read from the forge at least once. */
    read: number
    /** Of them, not read yet; reading has started. */
    pending: number
    /** Repositories whose last read failed, as `forge:path`. */
    failed: string[]
  }
  /** When the least recently read repository was read. */
  readAt?: string
}

/** One change of a QA task, with what its diff touches when the forge could tell. */
export type QaChangeView = QaChange & {
  detail?: QaChangeDetail
  /** Why `detail` is missing. */
  detailError?: string
}

/** A QA summary as the caller sees it. */
export interface QaSummaryView {
  sections: QaSummarySections
  at: string
  by: { id: string; name: string }
  model?: string
  costUsd?: number
  /** Repositories it was written from, as `forge:path`. */
  repos: string[]
  /** How many changes it was written from. */
  changes: number
  /** What changed since it was written; absent while it is current. */
  stale?: QaStaleness
}

/**
 * `GET /api/qa/task?key=`: one task with every change of the last 90 days in the repositories the
 * caller may read releases of, newest first, and the newest summary written from repositories
 * the caller may all read.
 */
export interface QaTaskView {
  key: string
  title: string
  issue?: Issue
  url?: string
  changes: QaChangeView[]
  repos: RepoRef[]
  summary?: QaSummaryView
  /** Repositories not read yet; the task may have more changes. */
  pending: number
  /** `summarize`: `analyses:run` on the repository of the newest change and an AI agent for it. */
  can: { summarize: boolean }
  /** Why `can.summarize` is false, for the button's hint. */
  summarizeHint?: string
}

/** `POST /api/qa/summary`: write a new summary of a task; answers its `QaSummaryView`. */
export interface QaSummaryInput {
  key: string
}

/** `GET /api/releases/repo?repo=`: everything the release page of one repository shows. */
export interface ReleaseRepoView {
  repo: RepoRef
  row: ReleaseBoardRow
  settings: ReleaseSettings
  /** What the source branch holds that the target does not, when it has changes. */
  proposal?: ReleasePlan
  /** What waits for the next version, when the target branch has unreleased changes. */
  version?: ReleasePlan
  /** Newest versions. */
  versions: VersionTag[]
  /** Deploy state of the latest version. */
  deploy?: DeployState
  /** Forge pages of the release: merge requests, tags, diffs, pipelines, project lists. */
  links: ReleaseLink[]
  /** `configure` needs `settings:write` on the repository. */
  can: { configure: boolean }
  /**
   * Tracker issues of the tickets in `proposal` and `version`, by key, when a tracker (a `jira`
   * credential covering the repository) is connected and answered; plain keys otherwise.
   */
  issues?: Record<string, Issue>
}

/** Answer of a refused release read or comparison. */
export interface ReleaseError {
  error: string
}

/** Answer to an analysis backfill, which goes on in the background. */
export interface AnalysisBackfillStarted {
  startedAt: string
}

/** What an analysis backfill queued; the details of its `analysis.backfill_result` audit event. */
export interface AnalysisBackfillResult {
  repos: number
  /** Releases found across the repositories: plain tags and commits carrying package tags. */
  tags: number
  queued: number
  /** Jobs not queued: that analyzer already analyzed the release, or a job is waiting or running. */
  skipped: number
  errors: { repo?: RepoRef; error: string }[]
}

/** An analyzer jobs can run. `schema` is JSON Schema of its options, for building forms. */
export interface JobAnalyzerView {
  kind: string
  label: string
  /** `repo`: queued per repository; `fleet`: once per forge, over that forge's fleet. */
  scope: 'repo' | 'fleet'
  needs: {
    checkout?: boolean
    forge?: boolean | 'optional'
    agent?: 'required' | 'optional'
    history?: boolean | 'optional'
  }
  /** The run changes repositories (branches, commits, merge requests). */
  exclusive?: boolean
  /**
   * How freshness keeps its records current: after the default branch moved and stayed put for
   * `debounce` (at most once per `minInterval`), or every `cadence`; `heavy` ones wait for the
   * night window. Absent: never on its own.
   */
  refresh?:
    | {
        on: 'change'
        minInterval: string
        paths?: readonly string[]
        debounce?: string
        heavy?: boolean
      }
    | { on: 'time'; cadence: string; heavy?: boolean }
  schema: unknown
  presets?: SettingPresetView[]
}

/** `GET /api/jobs/analyzers`. */
export interface JobAnalyzerList {
  analyzers: JobAnalyzerView[]
}

/** The stack of one repository from its forge's newest `stack` record. */
export interface RepoStackView {
  checkedAt: Timestamp
  /** One row per runtime, tool or image the repository uses, worst support first. */
  tools: {
    id: string
    name: string
    declared: string
    file: string
    support: StackSupport
    eolDate?: string
  }[]
  /** Its convention checks by status. */
  conventions: Record<StackConventionStatus, number>
}

/** Overview cards of the repository hub, each opening its area of the Security or Libraries tab, or a sheet on Overview. */
export type RepoCardKey =
  | 'security'
  | 'libraries'
  | 'licenses'
  | 'stack'
  | 'public-api'
  | 'branches'

/** One part of a card's bar: `share` of the bar's width (0..1); `none` is drawn neutral. */
export interface RepoCardSegment {
  tone: HealthTone
  share: number
}

/**
 * One Overview card, formatted by the server like a health cell: `status` and its `tone` for the
 * tag (`Not analysed` with tone `none` when there is no record), the headline `value` with its
 * `unit`, up to two detail `lines`, and an optional bar whose segments add up to at most 1.
 */
export interface RepoOverviewCard {
  key: RepoCardKey
  /** The hub tab the card opens; `overview` cards open a sheet there (stale branches). */
  section: 'security' | 'libraries' | 'overview'
  tone: HealthTone
  status: string
  value: string
  unit: string
  lines: string[]
  segments?: RepoCardSegment[]
  /** The record the card describes; absent without one. */
  analysisId?: string
}

/** Holtkeeper's merge request reviews of the last 30 days, summed. */
export interface RepoReviewTotals {
  reviews: number
  /** Comments the forge accepted. */
  posted: number
  /** Threads the reviews resolved. */
  resolved: number
  up: number
  down: number
  costUsd: number
}

/** What the review bot reads for the repository, as the Rules card counts it. */
export interface RepoRulesSummary {
  /** `stored` once someone saved the rules page; `computed` before. */
  page: 'stored' | 'computed'
  /** Whether the repository has a root REVIEW.md, as last indexed. */
  reviewMd: boolean
  /** Includes of other repositories' files and pages on the page. */
  includes: number
  /** Suggestions waiting for maintainers. */
  openProposals: number
  /** Holtkeeper default items turned off for the repository. */
  defaultsOff: number
}

/** One runtime or package manager the repository pins, e.g. `node` `18.20`. */
export interface RepoToolchainEntry {
  name: string
  version: string
}

/**
 * `GET /api/repos/overview?repo=` — what the repository hub's header and Overview show, from stored
 * records only: the health strip (`health`, `cells`, the same as `GET /api/repos`), the Security,
 * Libraries and stale branches cards, the newest record of every analysis kind (reviews left out)
 * for the freshness table, the default-branch head freshness last saw, reviews, REVIEW.md status
 * and the review setup. Needs
 * `analyses:read`; every part behind another permission is absent without it (cells and cards
 * included), never empty. It never carries the head commit's title.
 */
export interface RepoOverview {
  repo: RepoRef
  health: RepoHealthStatus
  cells: RepoHealthCells
  /** Security and Libraries cards, then stale branches, in display order. */
  cards: RepoOverviewCard[]
  /** The default-branch head freshness last saw; records on another sha are behind it. */
  head?: { sha: string; at: Timestamp }
  /** Default branch as the forge last reported it. */
  defaultBranch?: string
  analyses: AnalysisSummary[]
  /** The newest audit's numbers; absent without `audits:read` or an `audit` record. */
  audit?: SecuritySummary
  /** Direct dependencies in the newest `depgraph` record. */
  dependencies?: { direct: number; analysisId: string; createdAt: Timestamp }
  stack?: RepoStackView
  /** Runtimes and package managers from the newest `stack` record; empty without one. */
  toolchain: RepoToolchainEntry[]
  reviews30d: RepoReviewTotals
  rulesSummary: RepoRulesSummary
  /** The automatic review setup, as `GET /api/repos` reports it. */
  review?: RepoReviewSetup
}

/** Posted review findings of one run per severity. */
export interface ReviewFindingCounts {
  info: number
  minor: number
  major: number
  critical: number
}

/** One review run on the fleet Reviews table, from the record's stored metrics. */
export interface ReviewRow {
  analysisId: string
  repo: RepoRef
  createdAt: Timestamp
  mergeRequest: { iid: number; title: string; url: string; author?: string }
  mode: 'full' | 'incremental' | 'reply' | 'skipped'
  verdict: 'looks-good' | 'needs-changes' | 'skipped'
  /** Findings the forge accepted, in total and per severity. */
  findings: number
  severities: ReviewFindingCounts
  /** Threads the run resolved. */
  resolved: number
  /** Model that ran the review; absent for records made before it was stored. */
  model?: string
  /** Wall time of the run; absent for records made before it was stored. */
  durationMs?: number
  /** Where the rules the review read came from (`All repositories`, `AGENTS.md`, …); empty when unknown or none. */
  ruleSources: string[]
  costUsd?: number
}

/**
 * Whose reviews a Reviews view shows: `mine` the merge requests the caller authored (matched by
 * the GitLab usernames of their sign-in identities, case-insensitive), `active` the repositories
 * the caller was active in during `period`, `all` everything they may read.
 */
export type ReviewScope = 'mine' | 'active' | 'all'

/** Why a `mine` view is empty: the caller has no GitLab identity to match authors by. */
export type ReviewScopeHint = 'no-gitlab-identity'

/**
 * Query of `GET /api/reviews`: records created at or after `since` (default 30 days ago), newest
 * first, optionally of one repository and of one verdict, narrowed by `scope` (default `all`;
 * `period` of `active` defaults to `6m`).
 */
export interface ReviewQuery {
  /** `forge:path`. */
  repo?: string
  scope?: ReviewScope
  period?: ActivityPeriod
  verdict?: ReviewRow['verdict']
  since?: Timestamp
  /** Paging: only records created before this time. */
  before?: Timestamp
  limit?: number
}

/**
 * `GET /api/reviews` — review runs on repositories the caller may read, newest first. `reviews`
 * holds at most the requested (and capped) number of rows; `nextBefore` is present exactly when
 * older rows may follow and is the `before` of the next page.
 */
export interface ReviewList {
  reviews: ReviewRow[]
  /** Sums over `reviews`. */
  totals: {
    reviews: number
    findings: number
    resolved: number
    costUsd: number
  }
  /**
   * Sums over every review the same query matches in its window, not only this page; sent with
   * the first page (no `before`) only.
   */
  window?: ReviewWindowTotals
  nextBefore?: Timestamp
  /** The scan stopped at its cap before filling the page, so it may be short. */
  partial?: true
  hint?: ReviewScopeHint
}

/** One review job in the Live view. */
export interface LiveReview {
  jobId: string
  repo: RepoRef
  /**
   * The merge request: title and author from the job's progress, else from the newest review
   * record of the merge request; `!iid` stands in when neither has them.
   */
  mergeRequest: { iid: number; title?: string; author?: string; url?: string }
  /** `reply` runs answer replies in the review's threads. */
  kind: 'review' | 'reply'
  /** How a person asked for it (`mention`, `button`, `command`, `mcp`), else the job trigger. */
  trigger: string
  status: JobStatus
  createdAt: Timestamp
  startedAt?: Timestamp
  finishedAt?: Timestamp
  progress?: JobProgress
  /** Running with progress not updated for 2 minutes: the worker may be gone. */
  stale?: true
  analysisId?: string
  verdict?: ReviewRow['verdict']
  findings?: number
  error?: string
}

/**
 * `GET /api/reviews/live?scope=&period=&repo=`: review jobs running and queued now, and the ones
 * that finished in the last 60 minutes (at most 20, newest first), on repositories the caller may
 * read analyses of, narrowed by scope like `GET /api/reviews`. Asks no forge.
 */
export interface LiveReviews {
  running: LiveReview[]
  queued: LiveReview[]
  finished: LiveReview[]
  hint?: ReviewScopeHint
}

/** What happened to the review comments of one group on merged merge requests. */
export interface ReviewQualityRow {
  /** The group's value; `unknown` for comments stored without it. */
  key: string
  /** Comments counted. */
  comments: number
  /** Their lines changed after the review. */
  fixed: number
  /** Thread resolved, lines unchanged. */
  resolved: number
  /** Thread open, lines unchanged. */
  ignored: number
  /** The forge could not tell. */
  unknown: number
  /** 👍 and 👎 on the comments. */
  up: number
  down: number
  /** `fixed` over the judged comments (`fixed + resolved + ignored`); absent when none is judged. */
  acceptance?: number
  /** `fixed + resolved` over the judged comments; absent when none is judged. */
  addressed?: number
}

/**
 * Which pass over a merge request a review's model run belonged to (`ReviewPhase` of
 * `@holtkeeper/review`), or `other` for review runs recorded without one (older records, the
 * start note's translation).
 */
export type ReviewAnalyticsPhase = 'initial' | 'update' | 'recheck' | 'reply' | 'other'

/** Review spend of one phase over the period. */
export interface ReviewPhaseCost {
  phase: ReviewAnalyticsPhase
  costUsd: number
  runs: number
}

/** Review spend of one UTC day, per phase. */
export interface ReviewCostDay {
  /** `YYYY-MM-DD`. */
  day: string
  phases: Partial<Record<ReviewAnalyticsPhase, number>>
}

/** What one merge request's reviews cost over the period. */
export interface ReviewMergeRequestCost {
  /** `forge:path`. */
  repo: string
  mergeRequest: number
  /** From the period's review records; absent when none of them was in the period. */
  title?: string
  url?: string
  costUsd: number
  runs: number
  phases: Partial<Record<ReviewAnalyticsPhase, number>>
}

/** Review spend and comment outcomes of one UTC day. */
export interface ReviewTrendDay {
  /** `YYYY-MM-DD`. */
  day: string
  /** Absent without spend. */
  costUsd?: number
  /** Comments the day's review records posted. */
  posted: number
  /** Comments of merged merge requests whose outcome was read that day, judged or not. */
  judged: number
  fixed: number
  resolved: number
  ignored: number
}

/** Reviews of one repository over the period. */
export interface ReviewRepoRow {
  /** `forge:path`. */
  repo: string
  /** Merge requests with review spend or a review record in the period. */
  mergeRequests: number
  /** Absent without spend (see `ReviewAnalytics`). */
  costUsd?: number
  /** Comments its review records posted. */
  posted: number
  /** Outcomes of its comments on merge requests merged in the period. */
  outcomes: ReviewQualityRow
  /** `costUsd` over `outcomes.fixed`; absent when nothing was fixed. */
  costPerFixedUsd?: number
}

/** How long review jobs took: median and nearest-rank 90th percentile, in milliseconds. */
export interface ReviewLatency {
  /** Finished jobs counted. */
  count: number
  /** From the event that queued the job to the review being posted. */
  total: { medianMs: number; p90Ms: number }
  /** From when the job could start (`runAfter`) to when a worker took it. */
  wait: { medianMs: number; p90Ms: number }
  /** From a worker taking the job to its end. */
  run: { medianMs: number; p90Ms: number }
}

/** Size class of a merge request by its estimated human review time. */
export type ReviewSizeClass = 'small' | 'medium' | 'large' | 'huge'

/** Full reviews of merge requests of one size class. */
export interface ReviewSizeRow {
  size: ReviewSizeClass
  reviews: number
  /** Means over the reviews that recorded the value; absent when none did. */
  meanCostUsd?: number
  meanDurationMs?: number
  meanComments: number
}

/**
 * `GET /api/reviews/analytics?period=week|month|30d&scope=&period=` — what merge request reviews
 * cost and what came of them over the period. Needs `analyses:read`; review records and comments
 * are limited to repositories the caller may read analyses of and narrowed by `scope` as
 * `GET /api/reviews` (the activity period is `activity`). Spend (`phases`, `days`,
 * `mergeRequests`, every `costUsd`) is sent only to callers holding `ai:read` and limited to what
 * it covers; under `mine` it comes from the review records' own costs, without the phase split
 * (`phases` and `days` absent).
 */
export interface ReviewAnalytics {
  period: { kind: 'week' | 'month' | '30d'; from: Timestamp; to: Timestamp }
  /** Review spend per phase, every phase present, in `ReviewAnalyticsPhase` order. */
  phases?: ReviewPhaseCost[]
  /** Each UTC day of the period, oldest first. */
  days?: ReviewCostDay[]
  /** Spend of the merge requests whose runs recorded which one they reviewed. */
  mergeRequests?: {
    count: number
    costUsd: number
    /** Absent when `count` is 0. */
    meanUsd?: number
    medianUsd?: number
    p90Usd?: number
    /** The most expensive, at most 10. */
    top: ReviewMergeRequestCost[]
    /** Review spend of runs recorded without a merge request (before it was recorded). */
    untrackedUsd: number
  }
  /** Review records of the period by what they did. */
  runs: {
    /** Reviews of the whole merge request (first reviews, and re-reviews after a force push). */
    full: number
    /** Reviews of the commits pushed since the last review. */
    incremental: number
    /**
     * Threads answered after a person's reply, by how: stood by the comment, agreed with the
     * person, proposed other code, confirmed a reported fix (`fixed`), said the problem is still
     * there (`open`); `unknown` counts runs that recorded no answer.
     */
    replies: {
      explain: number
      concede: number
      update: number
      fixed: number
      open: number
      unknown: number
    }
    /** Runs that reviewed nothing (diff too large, nothing in scope). */
    skipped: number
  }
  /** Comments the period's review records posted and the agent findings verification refuted. */
  findings: {
    posted: number
    severities: ReviewFindingCounts
    suggestions: number
    refuted: number
  }
  /**
   * What came of the comments of merge requests merged in the period (signals read since its
   * start), as `ReviewQuality.total`, plus how many threads a person replied in.
   */
  outcomes: ReviewQualityRow & { discussed: number }
  /** Review spend over the comments that ended in changed code; absent when none did. */
  costPerFixedUsd?: number
  /** Each UTC day of the period, oldest first: spend, comments posted and outcomes read. */
  trend: ReviewTrendDay[]
  /** Repositories with review spend, records or judged comments in the period, by spend. */
  repos: ReviewRepoRow[]
  /** Where comments went unheeded. */
  noise: {
    /** Outcomes per severity (`critical`, `major`, `minor`, `info`, `unknown`), as `outcomes`. */
    bySeverity: ReviewQualityRow[]
    /** Outcomes per category, most commented first, at most 8. */
    byCategory: ReviewQualityRow[]
    /** Comments posted per merge request reviewed (full or incremental) in the period. */
    perMergeRequest: {
      reviewed: number
      /** Merge requests whose reviews of the period posted no comment. */
      clean: number
      /** Over the merge requests with comments; absent when none had any. */
      meanComments?: number
      p90Comments?: number
    }
  }
  /** How fast reviews and replies came; absent parts had no finished job in the period. */
  speed: {
    reviews?: ReviewLatency
    replies?: ReviewLatency
    /** Full reviews by size class, every class present: small under 15 minutes of estimated
     * human review, medium under an hour, large under three hours, huge above. */
    bySize: ReviewSizeRow[]
  }
  /** The review record scan stopped at its cap, so `runs` and `findings` are a lower bound. */
  partial?: true
  hint?: ReviewScopeHint
}

/** A Reviews window in figures, for the strip above the table. */
export interface ReviewWindowTotals {
  reviews: number
  verdicts: Record<ReviewRow['verdict'], number>
  findings: number
  severities: ReviewFindingCounts
  resolved: number
  costUsd: number
  /** The scan stopped at its cap before the window's start, so the figures are a lower bound. */
  partial?: true
}

/**
 * `GET /api/reviews/:id` — one review run: its row, the summary and the posted and rejected
 * findings. 404 when the record is not a review or the caller may not read its repository.
 */
export interface ReviewDetail {
  review: ReviewRow
  summary: string
  /** Head commit that was reviewed. */
  head: string
  sourceBranch: string
  targetBranch: string
  findings: ReviewFindingView[]
  /** Where the root REVIEW.md of the run came from; absent on runs before REVIEW.md rules. */
  reviewMd?: 'repo' | 'virtual' | 'none'
  /** Image check results of the run. */
  assets?: ReviewAssetResultView[]
  /** Tokens the run used, when stored. */
  usage?: { inputTokens?: number; outputTokens?: number; turns: number }
}

/** One finding of a review run. */
export interface ReviewFindingView {
  id: string
  path: string
  line: number
  startLine?: number
  severity: keyof ReviewFindingCounts
  category: string
  title: string
  body: string
  /** `agent` or the quality check that found it. */
  source: string
  /** Whether the forge accepted it as a comment; `error` says why not. */
  posted: boolean
  error?: string
  href?: string
  suggestion?: { replacement: string; original?: string }
  /** The REVIEW.md rule the finding applies, with a link to it when known. */
  rule?: { source: string; section?: string; line?: number; href?: string }
}

/** One image check result of a review run. */
export interface ReviewAssetResultView {
  path: string
  rule: 'oversized' | 'dimensions' | 'legacy-format' | 'could-be-svg'
  severity: 'error' | 'warning' | 'info'
  message: string
  /** Shown in the summary note. */
  kept: boolean
  note?: string
}

/** Why a branch is worth deleting. */
export type BranchCleanupReason = 'merged' | 'closed' | 'stale'

/** Branches worth deleting of one author in one repository's newest record. */
export interface BranchAuthorRow {
  /** Author of the head commit; `unknown` when the forge did not report one. */
  author: string
  cleanup: number
  merged: number
  closed: number
  stale: number
  /** Age in days of the author's oldest branch worth deleting. */
  oldestDays: number
}

/** One branch worth deleting, as the Branches table lists it. */
export interface BranchRow {
  name: string
  reason: BranchCleanupReason
  committedAt: Timestamp
  ageDays: number
  author?: string
  webUrl?: string
  mergeRequest?: {
    iid: number
    state: 'open' | 'merged' | 'closed'
    title: string
    url: string
  }
}

/** One repository on the Branches overview, from its newest `branches` record. */
export interface BranchesRepoRow {
  repo: RepoRef
  analysisId: string
  createdAt: Timestamp
  defaultBranch: string
  staleDays: number
  /** Branches judged besides the default branch, and of them those with an open merge request. */
  total: number
  open: number
  /** Branches worth deleting, and how many for each reason. */
  cleanup: number
  merged: number
  closed: number
  stale: number
  oldestDays?: number
  /** Change of each count against the previous record's metrics; absent without one. */
  delta?: {
    total: number
    cleanup: number
    merged: number
    closed: number
    stale: number
  }
  /** Branches worth deleting per author, most first. */
  authors: BranchAuthorRow[]
  /** Branches worth deleting, oldest first, at most a fixed number; `more` counts the rest. */
  branches: BranchRow[]
  more: number
}

/** `GET /api/branches` — repositories the caller may read that have a `branches` record. */
export interface BranchesOverview {
  repos: BranchesRepoRow[]
}

/**
 * A request an egress proxy changes: to `host` (exact, or `*.example.com`), with a path matching
 * one of `paths` (regular expressions; none: every path) and a method in `methods` (default `GET`
 * and `HEAD`; `*` for any), over TLS unless `insecure`. A rule has `headers`, `replace` or both.
 */
export interface EgressRule {
  host: string
  paths?: string[]
  methods?: string[]
  /** Set on matching requests, replacing what the client sent. The first matching rule sets them. */
  headers?: Record<string, string>
  /**
   * Placeholder to real value: every occurrence of a placeholder in the parts named by `in` is
   * replaced. Every matching rule applies its replacements.
   */
  replace?: Record<string, string>
  /** Where `replace` looks; default `headers`. `url` is the path with its query. */
  in?: ('headers' | 'url' | 'body')[]
  insecure?: boolean
}

/**
 * `GET /api/egress/rules` with `Authorization: Bearer <server.egress.secret>`: the rules for the
 * panel GitLab forges (all but those with `packages: false`), carrying their credential's current
 * token: package registry reads, and read-only git fetches and `go get` discovery (never pushes);
 * then one replacement rule per host of every `egress-secret` credential. Never cache it
 * longer than a minute: rotation revokes the previous token at once. `cache` lists the private
 * cache rules of forges with `cachePackages`: their package files, downloaded with the token.
 */
export interface EgressRulesResponse {
  rules: EgressRule[]
  cache?: EgressCacheRule[]
}

/** What an egress proxy caches: package archives or tool downloads, each with its own TTL. */
export type EgressCacheKind = 'packages' | 'tools'

/** One cached download. `expiresAt` moves forward with every use. */
export interface EgressCacheEntry {
  /** Stable id of the entry inside the cache, used to delete it. */
  path: string
  url: string
  kind: EgressCacheKind
  size: number
  /** Served from the cache, counted approximately when several proxy replicas share it. */
  hits: number
  storedAt: Timestamp
  lastUsedAt: Timestamp
  expiresAt: Timestamp
  /** Past its TTL and waiting for the next sweep; requests already go upstream. */
  expired: boolean
}

/** A URL pattern the proxy caches. `private` entries may hold downloads that needed credentials. */
export interface EgressCacheRule {
  kind: EgressCacheKind
  host: string
  paths: string[]
  private: boolean
}

/**
 * `GET /api/egress/cache` — the download cache of the egress proxy, as one replica reports it.
 * `configured: false` when the config names no proxy (`server.egress.proxy`); `error` when it
 * could not be reached or has caching off.
 */
export type EgressCacheView =
  | { configured: false }
  | { configured: true; error: string }
  | {
      configured: true
      backend: { kind: 'dir' | 's3'; location: string }
      ttlSeconds: Record<EgressCacheKind, number>
      /** Least recently used entries go first above it; `null`: only TTLs limit the cache. */
      maxBytes: number | null
      maxEntryBytes: number
      /** When the replica that answered started counting `stats`. */
      since: Timestamp
      syncedAt: Timestamp | null
      stats: {
        hits: number
        misses: number
        stored: number
        servedBytes: number
        errors: number
      }
      rules: EgressCacheRule[]
      total: { count: number; bytes: number }
      /** Most recently used first, at most 5000. */
      entries: EgressCacheEntry[]
    }

/** `POST /api/egress/cache/delete` — given `paths`, a whole `kind`, or neither for everything. */
export interface DeleteEgressCacheInput {
  paths?: string[]
  kind?: EgressCacheKind
}

/** Result of `POST /api/egress/cache/delete`. */
export interface DeleteEgressCacheResult {
  removed: number
  bytes: number
}

/** Image check limits of one repository (`review.assets`), every field set. */
export interface ReviewAssetsView {
  enabled: boolean
  ignore: string[]
  oversized: { enabled: boolean; warnKb: number; errorKb: number }
  dimensions: { enabled: boolean; maxPx: number }
  legacyFormat: { enabled: boolean; minSavingPct: number; minBytes: number }
  couldBeSvg: { enabled: boolean }
}

/** Commit conventions derived from history and push rules, as the Rules tab shows them. */
export interface ReviewRulesConventions {
  /** Rendered Markdown. */
  text: string
  pushRules: 'read' | 'none' | 'denied' | 'unknown'
  /** Commits of the default branch the history part was derived from. */
  historyCommits?: number
}

/** One include or block line of a rules page, as the editor shows it. */
export interface PageDirectiveView {
  line: number
  raw: string
  target: IncludeTarget | { block: PageBlockId }
  label: string
  /** How reading it went for the viewer; `forbidden` still reaches the bot. */
  status: IncludeStatus
  kind: 'review' | 'nested-review' | 'context' | 'doc' | 'page' | 'block'
  otherRepo: boolean
  /** Group path of the repository it comes from, for another repository. */
  group?: string
  /** Branch or commit it was read at. */
  ref?: string
  /** List items in the file or page. */
  rules?: number
  /** Folder glob a nested REVIEW.md applies to. */
  appliesTo?: string
  url?: string
  canPreview: boolean
}

/** A suggestion placed next to the part of the page it belongs to; it never names people. */
export interface PageSuggestionView {
  id: string
  text: string
  /** The line to insert: `- ` and the text. */
  insert: string
  anchor: SuggestionAnchor
  count: number
  origin: ProposalOrigin
  /** Distinct merge requests the evidence comes from. */
  mergeRequests: number[]
  quote?: { excerpt: string; mergeRequest?: number; noteUrl?: string }
}

/**
 * `GET /api/review-rules/page?repo=` — the repository's rules page: the stored text, or the
 * computed one before the first save (`stored: false`, `version: 0`), its directives with read
 * status, the defaults and image checks counts, open suggestions anchored on the page and
 * warnings. Needs `repos:read`; `canManage` is `settings:write` on the repository.
 */
export interface ReviewRulesPageView {
  repo: string
  canManage: boolean
  text: string
  stored: boolean
  version: number
  updatedAt?: Timestamp
  updatedBy?: string
  updatedByName?: string
  directives: PageDirectiveView[]
  defaults: { on: number; total: number }
  imageChecks: { enabled: boolean; on: number; total: number }
  suggestions: PageSuggestionView[]
  warnings: { line?: number; message: string }[]
  defaultBranch?: string
  /** Image check limits (`review.assets`), for the Image checks card. */
  assets: ReviewAssetsView
  /** No `review.assets` entry for this repository: the organization default applies. */
  assetsInherited: boolean
  /** The entry scoped to exactly this repository; deleting it resets to the default. */
  assetsSettingId?: string
}

/**
 * `PUT /api/review-rules/page` — saves the page; 409 when `expectedVersion` is not the stored
 * version (0 before the first save), 400 with `problems` when a line cannot be saved. Ids in
 * `appliedProposalIds` are marked applied.
 */
export interface ReviewRulesPageBody {
  repo: string
  text: string
  expectedVersion: number
  appliedProposalIds?: string[]
}

/** The 400 answer of `PUT /api/review-rules/page`. */
export interface ReviewRulesPageProblems {
  message: string
  problems: { line: number; message: string }[]
}

/**
 * `GET /api/review-rules/preview?repo=&line=` (or `&include=<include line>` for a line that is
 * not saved yet) — the text the bot gets from one include: frontmatter removed, cut to 20 000
 * characters; for a rules page its include lines are shown as labels. `text` is empty unless
 * `status` is `ok`.
 */
export interface ReviewRulesPreview {
  label: string
  text: string
  sections: string[]
  rules: number
  url?: string
  ref?: string
  status: IncludeStatus
}

/** One source of "What the bot reads", in reading order. */
export type EffectiveSourceView = RuleSourceRef & {
  position: 'before' | 'page' | 'after'
  reason?: string
}

/**
 * `GET /api/review-rules/effective?repo=&files=` — what the review bot reads for a merge request
 * touching `files` (every file when absent): the rules block, its sources in reading order and
 * notes on how the order works. Sources the viewer cannot read are listed as `forbidden`.
 */
export interface ReviewRulesEffective {
  text: string
  warnings: string[]
  order: EffectiveSourceView[]
  notes: string[]
}

/** One default practice item and, when it is off, who turned it off. */
export interface ReviewDefaultItemView {
  id: string
  label: string
  detail?: string
  appliesTo?: 'go'
  on: boolean
  off?: { by: string; byName?: string; at: Timestamp; reason?: string }
}

/** `GET /api/review-rules/defaults?repo=` — Holtkeeper's default review practice for a repository. */
export interface ReviewDefaultsView {
  groups: { id: string; label: string; items: ReviewDefaultItemView[] }[]
  /** The sentence about what is always on. */
  core: string
  on: number
  total: number
  source: 'repository' | 'inherited' | 'default'
  pattern?: string
  canManage: boolean
}

/** `PUT /api/review-rules/defaults` — turns one item off or on, or every item on. */
export type ReviewDefaultsBody =
  | { repo: string; id: string; on: false; reason?: string }
  | { repo: string; id: string; on: true }
  | { repo: string; allOn: true }

/** One repository in the include picker. */
export interface PickerRepoRow {
  repo: string
  name: string
  /** The path without its last segment. */
  group: string
  reviewMd: boolean | 'unknown'
  rules?: number
  docs?: number
  /** Other repositories whose pages include it. */
  includedIn?: number
  recent?: true
  /** Only on `this`: files of the current repository matching the query. */
  fileMatches?: string[]
}

/** `GET /api/review-rules/picker/repos` — repositories to include from, best match first. */
export interface PickerReposAnswer {
  query: string
  total: number
  matching: number
  /** Matching repositories not indexed yet, hidden by the REVIEW.md filter. */
  unchecked: number
  this?: PickerRepoRow
  usedByTeam: PickerRepoRow[]
  other: PickerRepoRow[]
  nextCursor?: string
  /** `forge:path` when the query is `<repo>/<rest>` and names exactly one repository. */
  jump?: string
  groups: { id: string; count: number }[]
}

/** One file in the include picker, with the line to insert. */
export interface PickerFileRow {
  path: string
  kind: 'review' | 'nested-review' | 'context' | 'doc'
  rules?: number
  appliesTo?: string
  directive: string
}

/** `GET /api/review-rules/picker/files` — the rules files and documents of one repository. */
export interface PickerFilesAnswer {
  repo: string
  name: string
  ref?: string
  rules: PickerFileRow[]
  docs: PickerFileRow[]
  /** The target's rules page, for another repository. */
  page?: { stored: boolean; rules: number }
  docsTotal: number
}

/** `GET /api/review-rules/history?repo=` — page and older virtual REVIEW.md versions, newest first. */
export interface ReviewRulesHistory {
  revisions: ReviewFileRevision[]
}

/** `GET /api/review-rules/proposals?repo=&status=` — newest first. */
export interface ReviewProposalList {
  proposals: ReviewProposal[]
}

/** `POST /api/review-rules/proposals/status`. */
export interface ReviewProposalStatusBody {
  repo: string
  ids: string[]
  status: ProposalStatus
}

/** One change of an AI draft of REVIEW.md. */
export interface ReviewDraftChange {
  kind: 'add' | 'edit' | 'remove'
  summary: string
  proposalIds: string[]
}

/** `GET`/`POST /api/review-rules/draft` — the AI draft of a repository's REVIEW.md. */
export type ReviewDraftState =
  | { status: 'none' }
  | { status: 'running'; startedAt: string }
  | { status: 'failed'; error: string }
  | {
      status: 'done'
      text: string
      changes: ReviewDraftChange[]
      proposalIds: string[]
      /** Version of the virtual file, or head sha of the real one, the draft started from. */
      base: { kind: 'virtual'; version: number } | { kind: 'repo'; sha?: string }
    }

/** `POST /api/review-rules/draft`. */
export interface ReviewDraftBody {
  repo: string
  proposalIds: string[]
}

/** Origins of proposals, for filters. */
export type ReviewProposalOrigin = ProposalOrigin

/** `POST /api/artifacts/zip` — downloads stored artifacts as one ZIP archive. */
export interface ArtifactZipInput {
  files: { id: string; path: string }[]
  /** Download file name. Default `artifacts.zip`. */
  name?: string
}

/** One line of a storage breakdown. */
export interface StorageDetailView {
  label: string
  bytes: number
  count?: number
}

/** One storage area in `GET /api/storage`. */
export interface StorageProviderView {
  id: string
  label: string
  bytes: number
  count?: number
  details: StorageDetailView[]
  /** `false` when the area is not used in this setup (e.g. no container execution). */
  available: boolean
  note?: string
  /** Whether `POST /api/storage/:id/clear` works for it. */
  clearable: boolean
  /** Set when measuring failed. */
  error?: string
  /**
   * For areas on worker disks (git mirrors, tool caches): how many workers reported them in the
   * last 15 minutes. `details` then lists the workers, and clearing asks each to clear its copy.
   */
  reportedBy?: number
}

/** `GET /api/storage` */
export interface StorageOverview {
  providers: StorageProviderView[]
  totalBytes: number
}

/** `POST /api/storage/:id/clear` — `scope` narrows what is removed, as the provider documents. */
export interface ClearStorageInput {
  scope?: string
}

/**
 * Result of `POST /api/storage/:id/clear`. For areas workers report, `requested` is how many
 * workers were asked to clear their copy; they do so within seconds and report again.
 */
export interface ClearStorageResult {
  removed?: number
  bytes?: number
  requested?: number
}

/** Bytes and rows of one `DatabaseDomain`, now and as recorded about a week ago. */
export interface DatabaseDomainView {
  domain: DatabaseDomain
  tables: number
  rows: number
  bytes: number
  /** From the daily snapshot closest to seven days ago; missing without one. */
  weekAgoBytes?: number
}

/** One day of `DatabaseView.history`: the database and each domain at the snapshot. */
export interface DatabaseHistoryPoint {
  /** `YYYY-MM-DD`, UTC. */
  day: string
  bytes: number
  domains: Partial<Record<DatabaseDomain, number>>
}

/** What a `DatabaseAdvice` is about. */
export type DatabaseAdviceKind =
  | 'unused-index'
  | 'duplicate-index'
  | 'dead-rows'
  | 'stale-analyze'
  | 'seq-scans'
  | 'connections'
  | 'idle-in-transaction'
  | 'cache'
  | 'replication'
  | 'free-space'
  | 'statements'

/** A finding about the database worth a look, with the object it is about. */
export interface DatabaseAdvice {
  kind: DatabaseAdviceKind
  severity: 'info' | 'warning'
  /** Table, index, replica or `database`. */
  subject: string
  message: string
}

/** Annotations of an index in `DatabaseView.indexes`. */
export interface DatabaseIndexView extends DatabaseIndex {
  /** Never scanned since statistics were reset, not backing a constraint and not a full-text search (GIN, GiST) index. */
  unused: boolean
  /** Name of an earlier index on the same columns, when this one repeats it. */
  duplicateOf?: string
}

/** `GET /api/database`: everything but statements and sessions, which have their own routes. */
export type DatabaseView =
  | { available: false; reason: string }
  | {
      available: true
      overview: DatabaseOverview
      tables: (DatabaseTable & { domain: DatabaseDomain })[]
      indexes: DatabaseIndexView[]
      domains: DatabaseDomainView[]
      history: DatabaseHistoryPoint[]
      advice: DatabaseAdvice[]
      migrations: DatabaseMigration[]
      /** Whether `POST /api/database/queries/reset` is offered. */
      resettable: boolean
    }

/** `GET /api/database/sessions` */
export interface DatabaseSessionsView {
  sessions: DatabaseSession[]
}

/** `GET /api/ai/usage`: aggregate buckets and their totals over the same records. */
export interface AiUsageBuckets {
  from?: Timestamp
  to?: Timestamp
  groupBy: AiUsageDimension[]
  buckets: AiUsageBucket[]
  /** Sums without grouping; with `group` in `groupBy` buckets may add up to more than this. */
  totals: AiUsageTotals
}

/** `GET /api/ai/runs`: individual runs, newest first. `jobId` / `analysisId` link to their pages. */
export interface AiRunList {
  runs: AiUsageRecord[]
  /**
   * Names of the people behind interactive runs (actor id → person), only for callers holding
   * `users:read` in some grant; actors that are not users have no entry.
   */
  people?: Record<string, PersonView>
  /** Pass as `before` for the next page; absent on the last one. */
  next?: Timestamp
}

/** A budget week: Monday 00:00 to the next Monday 00:00 in the instance time zone. */
export interface AiBudgetWeek {
  from: Timestamp
  to: Timestamp
  /** Monday of the week, `YYYY-MM-DD`. */
  key: string
}

/**
 * An `llm.budget` setting, or the implicit default budget, how much of it this week used and
 * where the week is heading.
 */
export interface AiBudgetStatus {
  /** Setting entry id, or `default` for the budget that applies when no global one is set. */
  id: string
  scope: Scope
  action: 'warn' | 'block'
  weeklyUsd: number
  /** Part of `weeklyUsd` only work a person started may spend. */
  reserveUsd: number
  /** Share of `weeklyUsd`, in percent, at which the budget shows as close to its limit. */
  warnPercent: number
  spentUsd: number
  /** Part of `spentUsd` automatic work spent (runs nobody started interactively). */
  automaticUsd: number
  /** `spentUsd / weeklyUsd * 100`. */
  percent: number
  /** Expected spend in the budget's scope by the end of the week, see `AiSpendForecast`. */
  forecastUsd: number
  /**
   * When spend is expected to reach `weeklyUsd - reserveUsd` this week at the forecast pace;
   * absent when it is not expected to, or `spentUsd` already reached it (automatic work stopped).
   */
  automaticStopsAt?: Timestamp
  week: AiBudgetWeek
}

/**
 * Where this budget week's spend is heading: what it spent so far plus, for the rest of the week,
 * the mean spend of the same remaining span over the last 4 full weeks. Weeks before the first
 * recorded usage are not counted; with no full week yet the week's pace so far is extended to its
 * end. A forecast is never below what the week already spent.
 */
export interface AiSpendForecast {
  week: AiBudgetWeek
  /** Spend so far this week. */
  spentUsd: number
  /** Part of `spentUsd` automatic work spent. */
  automaticUsd: number
  /** Expected spend by the end of the week. */
  forecastUsd: number
  /** Expected automatic spend by the end of the week. */
  automaticForecastUsd: number
  /** Mean automatic spend of a full week over the weeks the forecast averages. */
  automaticWeeklyMeanUsd: number
  /** Full past weeks the forecast averages, 0 to 4; 0 when it extends this week's pace instead. */
  weeks: number
  /**
   * The rest of the week by day, today first, on `GET /api/ai/overview`: `usd` sums to
   * `forecastUsd - spentUsd`, `automaticUsd` to `automaticForecastUsd - automaticUsd`.
   */
  days?: AiForecastDay[]
}

/** Expected spend of one remaining day of the budget week. */
export interface AiForecastDay {
  /** Local date in the instance time zone, `YYYY-MM-DD`. */
  day: string
  /** Expected spend of what is left of that day. */
  usd: number
  /** Part of `usd` expected from automatic work. */
  automaticUsd: number
}

/** The spans `GET /api/ai/overview` reports: this budget week, this UTC month, the last 30 days. */
export type AiUsagePeriodKind = 'week' | 'month' | '30d'

/** Totals of one span of time. */
export interface AiUsagePeriod {
  /** `YYYY-MM-DD` (Monday) for a week, `YYYY-MM` for a month, `30d:YYYY-MM-DD` (last day) for 30 days. */
  key: string
  from: Timestamp
  to: Timestamp
  totals: AiUsageTotals
  /** Part of `totals.costUsd` automatic work spent. */
  automaticUsd: number
}

/**
 * `GET /api/ai/overview?period=week|month|30d&activity=&feature=&origin=&model=&taskKind=`: one
 * period at a glance, limited to what the caller may see; `activity` (`1m`, `3m`, `6m`) narrows it
 * to the repositories the caller was active in and never widens it. `feature` (a feature's task kinds), `origin`, `model` and
 * `taskKind` narrow the totals, top lists and forecast as well; `budgets` (and so
 * `automaticStopsAt`) always show the real, unnarrowed figures. The default period is
 * `week`.
 */
export interface AiUsageOverview {
  period: AiUsagePeriodKind
  /** From the start of the period to now. */
  current: AiUsagePeriod
  /**
   * The same elapsed span of the previous period: for a week Monday 00:00 to the same weekday and
   * time last week, for a month the same days of the previous month, for 30 days the 30 days before.
   */
  comparison: AiUsagePeriod
  /** The current period, most expensive first, at most 5 each. */
  topRepos: AiUsageBucket[]
  topModels: AiUsageBucket[]
  topTaskKinds: AiUsageBucket[]
  topAnalyzers: AiUsageBucket[]
  /** Budgets whose scope the caller may read; the default one only for readers of everything. */
  budgets: AiBudgetStatus[]
  /** Cache read tokens over all input tokens (fresh, cache read and cache write) of `current`; 0 without input. */
  cacheHitRatio: number
  /** Failed runs over runs that were not denied, of `current`; 0 without runs. */
  errorRate: number
  /**
   * `automaticStopsAt` of the broadest budget among `budgets` (the one covering everything the
   * caller may read, as `HomeSpend` measures); absent when automatic work is not expected to stop.
   */
  automaticStopsAt?: Timestamp
  /** This budget week's forecast over everything the overview covers, whatever `period` is. */
  forecast: AiSpendForecast
}

/**
 * `GET /api/ai/week?week=YYYY-MM-DD&activity=`: one budget week (default: the current one) split by
 * task kind, analyzer and provider, limited to what the caller may see. Each list is most expensive
 * first; runs without an analyzer (MCP questions, other work people start) share the bucket with an empty
 * `analyzer` key.
 */
export interface AiWeekBreakdown {
  week: AiBudgetWeek
  totals: AiUsageTotals
  byTaskKind: AiUsageBucket[]
  byAnalyzer: AiUsageBucket[]
  byProvider: AiUsageBucket[]
}

/** A forge as the panel shows it; the webhook secret is never included. */
export interface ForgeConfigView {
  kind: string
  url: string
  credentialId: string
  /** Jobs read its package registries with its token, through the egress proxy. */
  packages?: boolean
  /** The egress proxy caches the package files jobs download from it. */
  cachePackages?: boolean
  /** Username Holtkeeper posts as on this forge; its own events and merge requests are ignored. */
  botUsername?: string
  /** Path globs of folders Holtkeeper works on. */
  include?: string[]
  /** Path globs left out of the fleet. */
  exclude?: string[]
  webhook?: {
    /** Where the forge sends events: `${publicUrl}/api/webhooks/<forgeId>`. */
    url: string
    createdAt: Timestamp
    registered?: RegisteredWebhook[]
  }
  sshKey?: ForgeSshKeyView
}

/**
 * The SSH key a panel forge issued on its token's account. The private half never leaves the
 * server; `credentialId` is the `ssh` credential that holds it.
 */
export interface ForgeSshKeyView {
  credentialId: string
  createdAt: Timestamp
  publicKey: string
  fingerprint: string
  usage: SshKeyUsage
  expiresAt?: Timestamp
  /** Author of signed commits; absent when the account has no email to sign with. */
  identity?: { name: string; email: string }
  /** Whether the forge's SSH host keys are pinned; git over SSH needs them. */
  hostKeysPinned: boolean
}

/** The data each config collection holds. */
export interface ConfigViewData {
  forge: ForgeConfigView
  repoTraits: RepoTraitsDocumentData
  schedule: ScheduleDocumentData
  trigger: TriggerDocumentData
}

/** One panel config entry: `data` is the effective value, `version` that of its document. */
export interface ConfigEntryView<T extends ConfigDocumentType = ConfigDocumentType> {
  type: T
  id: string
  data: ConfigViewData[T]
  version?: number
  updatedAt?: Timestamp
  updatedBy?: string
}

/** `GET /api/config/<collection>`; collections: `forges`, `repo-traits`, `schedules`, `triggers`. */
export interface ConfigEntryList<T extends ConfigDocumentType = ConfigDocumentType> {
  entries: ConfigEntryView<T>[]
}

/** `GET /api/config/<collection>/:id`: the entry and the panel document's earlier versions. */
export interface ConfigEntryDetail<T extends ConfigDocumentType = ConfigDocumentType> {
  entry: ConfigEntryView<T>
  history: ConfigRevision<T>[]
}

/** Bodies of `PUT /api/config/<collection>/:id`. */
export interface PutConfigInput {
  forge: {
    kind: 'gitlab' | 'github'
    url: string
    credentialId: string
    packages?: boolean
    cachePackages?: boolean
    botUsername?: string
    include?: string[]
    exclude?: string[]
  }
  repoTraits: {
    pattern: string
    forge?: string
    traits?: Record<string, string | number | boolean>
  }
  schedule: Omit<ScheduleDocumentData, 'enabled'> & { enabled?: boolean }
  trigger: TriggerDocumentData
}

/**
 * `POST /api/forges/:id/webhook`: generates (or rotates) the forge's webhook secret. With
 * `register`, the hook is (re-)registered on each target (default: the forge namespaces holding
 * the fleet's folders on that forge). Targets are forge groups (namespaces) or projects.
 */
export interface ForgeWebhookInput {
  register?: boolean
  targets?: { group?: string; project?: string }[]
}

/** Result of `POST /api/forges/:id/webhook`. `secret` is shown only in this response. */
export interface ForgeWebhookResult {
  url: string
  secret: string
  registered: RegisteredWebhook[]
  /** Targets that fell back to project hooks, and why. */
  notes: string[]
  /** Targets that could not be registered. */
  errors: { target: string; error: string }[]
}

/**
 * `POST /api/forges/:id/ssh-key`: issues an SSH key on the account behind the forge's token, or
 * rotates the one it has. Rotation keeps the key's usage and identity unless given here.
 */
export interface ForgeSshKeyInput {
  /** Default `auth_and_signing`. */
  usage?: SshKeyUsage
  /** Days until the forge stops accepting the key. Default 365. */
  expiresInDays?: number
  /** Overrides the commit identity read from the forge account. */
  identity?: { name: string; email: string }
}

/** Result of `POST /api/forges/:id/ssh-key`. */
export interface ForgeSshKeyResult {
  sshKey: ForgeSshKeyView
  /** What did not fully work, e.g. host keys that could not be scanned. */
  notes: string[]
}

/**
 * `GET /api/forges/:id/repositories?search=&limit=`: repositories the forge's token is a member
 * of, most recently active first, for picking one to add. Archived ones are left out.
 */
export interface ForgeRepositoryList {
  entries: { path: string; name: string; webUrl: string }[]
}

/**
 * Outcome of checking whether the forge's token can read a repository before it is added. `ok`:
 * readable and not archived. `not-found`: the path does not exist or the token's account is not a
 * member (GitLab answers 404 for both). `unauthorized`: the token is invalid or expired.
 * `forbidden`: the token lacks a scope. `archived`: Holtkeeper skips archived repositories.
 * `error`: the forge could not be asked.
 */
export type RepoAccessStatus =
  | 'ok'
  | 'not-found'
  | 'unauthorized'
  | 'forbidden'
  | 'archived'
  | 'error'

/** What a person lets Holtkeeper do on the forge as them while they add repositories. */
export type OnboardingAccess = 'read' | 'write'

/**
 * `GET /api/onboarding`: whether the caller can add repositories with their own forge account, and
 * whether it is connected now. A connection lasts at most an hour.
 */
export type OnboardingState =
  | { available: false; reason: 'no-forge' | 'no-account' | 'not-supported' }
  | {
      available: true
      forge: string
      forgeUrl: string
      /** The account to invite. */
      bot: { username: string; webUrl?: string }
      /** Starts connecting; takes `returnTo` and `access=write`. */
      connectUrl: string
      connected?: OnboardingAccess
      /** Whether Holtkeeper can invite the bot as the caller once they allow it. */
      canInvite: boolean
      /**
       * Whether Holtkeeper can create project webhooks as the caller once they allow it; `false`
       * when the forge has webhooks of its own.
       */
      canWebhook: boolean
      /** The role a person needs on a repository to add it. */
      manageRole: ForgeRole
    }

/** `GET /api/onboarding/repositories?search=`: what the caller may add, most recently active first. */
export interface OnboardingRepositoryList {
  entries: { path: string; name: string; webUrl: string; added: boolean }[]
}

/** The bot's access to a repository: `low-role` is a member with too little access. */
export type OnboardingBotAccess = 'ok' | 'missing' | 'low-role' | 'unknown'

/** Who may give the bot access, and where. */
export interface OnboardingInvite {
  bot: OnboardingBotAccess
  /** The role the bot needs. */
  needs: ForgeRole
  yourRole?: ForgeRole
  /** Whether the caller's role manages members there. */
  youCanInvite: boolean
  membersUrl: string
}

/** One picked repository as the caller and the bot see it. */
export interface OnboardingRepository extends OnboardingInvite {
  path: string
  webUrl: string
  added: boolean
  /** Why it cannot be added; absent when it can. */
  blocked?: 'not-found' | 'archived' | 'role' | 'excluded'
  /** A broader rule that keeps reviews quiet; only someone who manages it can change that. */
  reviewLocked?: { pattern: string; reason?: string }
}

/** `POST /api/onboarding/check` and `/packages`: 1 to 20 paths. */
export interface OnboardingPathsInput {
  paths: string[]
}

export interface OnboardingCheck {
  repositories: OnboardingRepository[]
}

/** A repository that publishes private packages the picked ones install. */
export interface OnboardingPackageSource extends OnboardingInvite {
  path: string
  webUrl: string
  packages: string[]
}

/** What the picked repositories install from the forge, from their lockfiles and go.mod files. */
export interface OnboardingPackages {
  sources: OnboardingPackageSource[]
  /** Packages whose repository the caller cannot see or the lockfile does not name. */
  unresolved: string[]
  /** Picked repositories whose files could not be read. */
  unread: string[]
}

/** `POST /api/onboarding/invite`: invites the bot as the caller, `review` as Developer, `packages` as Reporter. */
export interface OnboardingInviteInput {
  path: string
  purpose: 'review' | 'packages'
}

/** `POST /api/onboarding/repositories`: adds the picked repositories and sets their review mode. */
export interface OnboardingAddInput {
  paths: string[]
  review: { mode: 'automatic' } | { mode: 'requested'; offer: boolean }
  /** Creates a webhook as the caller where they are a maintainer; needs `write` access. */
  webhook?: boolean
}

export interface OnboardingAddResult {
  added: RepoRef[]
  /** Repositories whose reviews stay as a broader rule says. */
  reviewKept: string[]
  /** Repositories added without the webhook asked for, with the forge's reason; they are polled. */
  webhookFailed: { path: string; error: string }[]
}

/** `POST /api/forges/:id/repositories/access`: 1 to 50 paths, e.g. `acme/app`; more answer 400. */
export interface RepoAccessBatchInput {
  paths: string[]
}

/** One checked path of a batch; `message` explains a status other than `ok`. */
export interface RepoAccessResult {
  /** The path as sent, trimmed. */
  path: string
  status: RepoAccessStatus
  message?: string
  repository?: { path: string; name: string; webUrl: string }
}

/**
 * Result of `POST /api/forges/:id/repositories/access` (global `settings:write`): one result per
 * distinct path in the order sent (duplicates and blank paths dropped), and the forge token's
 * account once for all of them when the forge tells it: the one to invite.
 */
export interface RepoAccessBatch {
  account?: { username: string; name: string }
  results: RepoAccessResult[]
}

/**
 * `GET /api/forges/:id/account` (global `settings:read`): the account behind the forge's token,
 * as the forge reports it now. The token cannot change the name or username: for a group's service
 * account `manageUrl` is the group page where its owners change them, otherwise it takes signing
 * in to the forge as this account. `canSetAvatar`: `PUT /api/forges/:id/account/avatar` works for this forge.
 */
export interface ForgeAccountView {
  username: string
  name: string
  avatarUrl?: string
  webUrl?: string
  manageUrl?: string
  canSetAvatar: boolean
}

/**
 * `GET /api/repos/avatar/info?repo=`: where the avatar at `GET /api/repos/avatar?repo=` comes from:
 * uploaded in the panel, the forge's (the project's or its group's), or generated from the path.
 */
export interface RepoAvatarInfo {
  source: 'custom' | 'forge' | 'generated'
  updatedAt?: Timestamp
  updatedBy?: string
}

/** How one repository learns about forge changes. */
export interface RepoUpdatesView {
  repo: RepoRef
  polling: {
    /** From the `polling` setting that applies to the repository. */
    enabled: boolean
    intervalMs: number
    events: ('mergeRequests' | 'notes' | 'pipelines' | 'tags' | 'pushes')[]
    /** Interval while webhooks reach the repository; absent when polling stops then. */
    withWebhookMs?: number
    /** Interval in effect after the webhook fallback and the credential's polling budget. */
    effectiveIntervalMs?: number
    /** How much the credential's budget slowed polling down; 1 when it did not. */
    stretch?: number
    /** Limiter key the polls draw from. */
    key: string
    lastPolledAt?: Timestamp
    nextAt?: Timestamp
    lastError?: string
    lastEvents?: number
    lastRequests?: number
    /** Recent polls, newest first. */
    attempts: PollAttemptView[]
  }
  /** Last webhook delivery about the repository through any webhook URL. */
  webhookSeenAt?: Timestamp
  /** Whether webhooks currently stand in for regular polling. */
  viaWebhook: boolean
  /** The repository's own webhook; absent until one is generated. */
  webhook?: {
    /** Contains the secret token; shown to callers who may change settings of the repository. */
    url?: string
    createdAt: Timestamp
    /** Who issued the current URL: a user's name, else the principal id. */
    createdBy?: { id: string; name: string }
    registered?: RegisteredWebhook[]
    /** Deliveries of the last 24 hours and how many of them were rejected. */
    deliveries24h: { total: number; failed: number }
    /** The newest deliveries first, at most 50; older ones are dropped. */
    deliveries: WebhookDeliveryView[]
  }
  /** Whether the forge can register the webhook itself. */
  canRegister: boolean
  /**
   * Holtkeeper's own hooks that reach the repository (its own and the forge-wide group or project
   * hook), as the last health check found them; absent before the first check.
   */
  webhookHealth?: WebhookHealthView[]
}

/**
 * What the last health check found out about one of Holtkeeper's own hooks on the forge. Hooks
 * the forge disabled after failed deliveries are re-enabled every 15 minutes; a failed attempt
 * waits until `retryAt`, doubling from 15 minutes up to a day; a rate-limited one retries a minute
 * later. A disabled hook without `retryAt` is one the forge cannot re-enable. `unknown`: the forge
 * could not be asked (`lastError` says why).
 */
export interface WebhookHealthView {
  /** `forge` for the forge-wide hook, `repo` for a repository's own. */
  owner: 'forge' | 'repo'
  scope: 'group' | 'project'
  /** Group or project path the hook sits on. */
  target: string
  hookId: string
  state: 'enabled' | 'temporarily_disabled' | 'disabled' | 'missing' | 'unknown'
  /** When the forge would deliver to a temporarily disabled hook again on its own. */
  disabledUntil?: Timestamp
  checkedAt: Timestamp
  /** Last time Holtkeeper turned the hook back on. */
  reenabledAt?: Timestamp
  lastError?: string
  /** Failed re-enable attempts in a row. */
  failures?: number
  retryAt?: Timestamp
}

/** Counts of a forge's hooks from the last health check. */
export interface WebhookHealthSummary {
  checkedAt: Timestamp
  total: number
  /** Still disabled after the check, temporarily or for good. */
  disabled: number
  missing: number
  /** The forge could not be asked about them. */
  unknown: number
  /** Re-enabled within the last 24 hours. */
  reenabled24h: number
}

/**
 * `POST /api/integrations/forges/:id/webhooks/reenable`: checks the forge's hooks now and
 * re-enables disabled ones at once, ignoring the retry wait.
 */
export interface WebhookReenableResult {
  checked: number
  reenabled: number
  failed: number
  hooks: WebhookHealthView[]
}

/**
 * One delivery to a repository's webhook URL. `error` means it was rejected (unknown token, bad
 * signature, unreadable body) and nothing ran; otherwise it queued `enqueued` jobs or says why it
 * was `ignored`.
 */
export interface WebhookDeliveryView {
  at: Timestamp
  /** Forge event header, e.g. `Push Hook`. */
  event: string
  /** What the event was about, e.g. `push to main, 3 commits`, when the payload says. */
  summary?: string
  enqueued: number
  ignored?: string
  error?: string
  durationMs: number
}

/** One poll of a repository: on its schedule or started by a person. */
export interface PollAttemptView {
  at: Timestamp
  trigger: 'scheduled' | 'manual'
  durationMs: number
  /** Changes found. */
  events?: number
  /** Jobs the changes queued. */
  enqueued?: number
  requests?: number
  error?: string
}

/** One listing of the fleet's repositories on a forge. */
export interface ListingAttemptView {
  at: Timestamp
  trigger: 'scheduled' | 'manual'
  durationMs: number
  /** Repositories found; absent when the listing failed. */
  repos?: number
  error?: string
}

/**
 * `GET /api/repos/updates/fleet/:forge`: the repositories polling knows for one forge's fleet (the
 * forge's `include` folders minus its `exclude` folders, `fleetPatterns` of
 * `@holtkeeper/core`); `POST /api/repos/updates/fleet/:forge/list` lists them on the forge now.
 */
export interface FleetListingView {
  forge: string
  /** The fleet's path globs on this forge (no forge prefix), as `fleetPatterns` gives them. */
  patterns: string[]
  /** Fleet repositories from the last successful listing; kept when a later one fails. */
  repos: RepoRef[]
  /**
   * Every repository a fleet pattern matched in that listing, before exclude patterns applied,
   * so a page can show what each exclude pattern keeps out and preview unsaved patterns. Only for
   * callers with global `settings:write`: excludes may keep private repositories out.
   */
  matched?: RepoRef[]
  listedAt?: Timestamp
  /** When the next scheduled listing is due; absent while listing is off. */
  nextAt?: Timestamp
  /** Newest first. */
  attempts: ListingAttemptView[]
}

/** `POST /api/repos/updates/webhook`: issues (or rotates) the repository's webhook URL. */
export interface RepoWebhookInput {
  repo: string
  /** Also create or update the hook on the forge. Default: when it was registered before. */
  register?: boolean
}

/** Result of `POST /api/repos/updates/poll`. */
export interface RepoPollResult {
  events?: number
  enqueued?: number
  error?: string
  skipped?: string
}

/**
 * A package its repository dropped: at least two non-empty default branch runs since its last
 * record lack it, so new code should not depend on it.
 */
export interface PublicApiPackageRemoval {
  /** The first non-empty default branch run without the package. */
  at: Timestamp
  /** Other readable repositories that still have a package of this name. */
  movedTo?: RepoRef[]
  /** A package that took its folder in the newest default branch run, likely its new name. */
  renamedTo?: string
}

/** A package as the newest `api-surface` record of its repository describes it. */
export interface PublicApiPackageSummary {
  /** npm package name, or for Go the full import path of the package. */
  name: string
  version?: string
  description?: string
  private: boolean
  /** Absent for npm. */
  ecosystem?: ApiEcosystem
  /** Go only: module path that owns the package, with its `/vN` suffix. */
  module?: string
  repo: RepoRef
  /** Folder of the package in the repository. */
  dir: string
  /** Release the record describes; absent for a default branch run. */
  ref?: string
  analysisId: string
  analyzedAt: Timestamp
  /** Entry point subpaths, `.` first. */
  subpaths: string[]
  exports: number
  documented: number
  deprecated: number
  /** Versions on record: one per released version, plus the default branch. */
  versions: number
  /** Set when the repository no longer has the package; the other fields describe its last record. */
  removed?: PublicApiPackageRemoval
  /** How the package name matched `q`; set only when the list was filtered by `q`. */
  match?: PublicApiMatch
}

/**
 * How a name matched a query, best first: the whole name, its start, part of it, or only words of
 * its doc comment (description for packages). Matching ignores case.
 */
export type PublicApiMatch = 'exact' | 'prefix' | 'part' | 'doc'

/** A facet value and how many listed items carry it. */
export interface PublicApiFacetCount {
  value: string
  count: number
}

/**
 * Counts for narrowing a public API list, over the items before the facet filters apply. Each
 * list is most first, then by value.
 */
export interface PublicApiFacets {
  /** Symbol kinds (`function`, `interface`, ...). */
  kinds: PublicApiFacetCount[]
  /** Package names. */
  packages: PublicApiFacetCount[]
  /** Repositories as `forge:path`. */
  repos: PublicApiFacetCount[]
  /** Entry point subpaths; set by search only. */
  subpaths?: PublicApiFacetCount[]
  /** `PublicApiMatch` values; set by search only. */
  matches?: PublicApiFacetCount[]
}

/** `GET /api/api-surface/packages?q=`. */
export interface PublicApiPackageList {
  packages: PublicApiPackageSummary[]
  facets: PublicApiFacets
  /** When the server last read every record; versions backfilled since then may be missing. */
  indexedAt?: Timestamp
}

/** One recorded version of a package. */
export interface PublicApiVersion {
  /**
   * The package's `version`, or the ref when it has none; Go packages carry only versions from
   * module tags, else `head`.
   */
  version: string
  /** Absent for npm. */
  ecosystem?: ApiEcosystem
  /**
   * Go only, set when the version belongs to another major of the module (`/v2` and so on): the
   * package's import path at that version. Go versions of all majors are listed together.
   */
  package?: string
  /** Release the record describes; absent for the default branch. */
  ref?: string
  /** The newest default branch run, which may hold unreleased changes. */
  head: boolean
  analysisId: string
  analyzedAt: Timestamp
  exports: number
}

/** `GET /api/api-surface/package?name=&version=&repo=`: one version of a package in full. */
export interface PublicApiPackageDetail {
  repo: RepoRef
  ref?: string
  analysisId: string
  analyzedAt: Timestamp
  package: ApiPackage
  /** Newest first. */
  versions: PublicApiVersion[]
  /** Other repositories that have a package of the same name. */
  alsoIn: RepoRef[]
  /** Set when the repository no longer has the package. */
  removed?: PublicApiPackageRemoval
}

/** `GET /api/api-surface/diff?name=&from=&to=&repo=`. */
export interface PublicApiDiff {
  repo: RepoRef
  from: PublicApiVersion
  to: PublicApiVersion
  diff: PackageDiff
}

/** One hit of `GET /api/api-surface/search`. */
export interface PublicApiSymbolHit {
  package: string
  version?: string
  /** Absent for npm. */
  ecosystem?: ApiEcosystem
  repo: RepoRef
  subpath: string
  /** What code imports it from, e.g. `@acme/ui/button`. */
  importPath: string
  /** Release the record describes; absent for a default branch run. */
  ref?: string
  match: PublicApiMatch
  /** The symbol carries `@deprecated`. */
  deprecated: boolean
  /** Its repository no longer has the package. */
  removed: boolean
  symbol: ApiSymbol
}

/** `GET /api/api-surface/search?q=&package=&kind=&limit=`; hits best match first. */
export interface PublicApiSearchResult {
  hits: PublicApiSymbolHit[]
  /** Matches beyond `limit`. */
  more: number
  facets: PublicApiFacets
}

/** One recorded version where an exported symbol appeared, changed, was deprecated or was dropped. */
export interface PublicApiSymbolChange {
  version: string
  ref?: string
  analyzedAt: Timestamp
  change: 'added' | 'changed' | 'deprecated' | 'removed'
  /** Declarations before and after; absent for `added` (no before) and `removed` (no after). */
  before?: string
  after?: string
}

/**
 * `GET /api/api-surface/symbol?package=&name=&subpath=&version=&repo=` — one exported symbol in
 * full: declaration, doc comment, where it is declared, and the recorded versions where it changed.
 */
export interface PublicApiSymbol {
  package: string
  version?: string
  /** Absent for npm. */
  ecosystem?: ApiEcosystem
  repo: RepoRef
  /** Release the record describes; absent for a default branch run. */
  ref?: string
  analysisId: string
  analyzedAt: Timestamp
  subpath: string
  importPath: string
  /** Declaration (`signature`), doc comment (`doc`), `deprecated` text and source location. */
  symbol: ApiSymbol
  /** Other subpaths of the same version exporting the same name. */
  alsoIn: string[]
  /** Set when the repository no longer has the package. */
  removed?: PublicApiPackageRemoval
  history: {
    /** Newest first; at most a fixed number of entries. */
    changes: PublicApiSymbolChange[]
    /** Recorded versions compared. */
    versions: number
    /** Older versions were left out by the cap. */
    capped: boolean
  }
}

/** How one repository uses a package, from its newest `usages` record. */
export interface PackageUsageRepo {
  repo: RepoRef
  analysisId: string
  analyzedAt: Timestamp
  ref?: string
  /** Versions the lockfile resolves, highest first; empty when unknown. */
  versions: string[]
  ranges: string[]
  workspaces: string[]
  count: number
  files: number
  /** Exports it uses, with members and props but without sites; ask `/usages/sites` for those. */
  exports: Omit<UsedExport, 'sites' | 'truncated'>[]
}

/** `GET /api/api-surface/usages/package?name=`: who uses a package and which parts of it. */
export interface PackageUsageView {
  /** npm package name, or Go module path when the query named a module or one of its packages. */
  name: string
  /** Absent for npm. */
  ecosystem?: UsageEcosystem
  /** Go only, set when the query named a package inside the module: its directory, `./sub/pkg`. */
  subpath?: string
  /** Versions in use across repositories, highest first. */
  versions: string[]
  repos: PackageUsageRepo[]
  exports: FleetExport<RepoRef>[]
  /** When the server last read the usage records. */
  indexedAt?: Timestamp
}

/** `GET /api/api-surface/usages/sites?package=&export=&member=&prop=&kind=&repo=&limit=`. */
export interface UsageSitesView {
  sites: FoundSite<RepoRef>[]
  /** Uses matching the query, including those records keep no snippet for. */
  total: number
  /** Kept sites beyond `limit`. */
  more: number
}

/** A package one repository uses, as `GET /api/api-surface/usages/repo` lists them. */
export interface RepoPackageView {
  name: string
  /** Absent for npm. */
  ecosystem?: UsageEcosystem
  versions: string[]
  ranges: string[]
  /** The repository defines the package itself. */
  local: boolean
  count: number
  files: number
  exports: number
}

/** `GET /api/api-surface/usages/repo?repo=forge:path`: what a repository uses. */
export interface RepoUsageView {
  repo: RepoRef
  analysisId: string
  analyzedAt: Timestamp
  files: number
  types: TypeResolution
  packages: RepoPackageView[]
}

/** A package one repository defines, with how much the readable repositories use it. */
export interface PublishedPackageView {
  name: string
  version?: string
  /** Absent for npm. */
  ecosystem?: ApiEcosystem
  description?: string
  private: boolean
  /** Folder of the package in the repository. */
  dir: string
  exports: number
  /** Repositories whose newest `usages` record imports the package. */
  repos: number
  /** Uses summed over those repositories. */
  count: number
  files: number
}

/**
 * `GET /api/api-surface/usages/published?repo=`: the packages the newest API records of one
 * repository describe, most used first.
 */
export interface PublishedPackagesView {
  packages: PublishedPackageView[]
}

/** `GET /api/api-surface/usages/impact?package=&from=&to=&repo=`: what an upgrade affects. */
export interface UpgradeImpactView {
  /** Repository that defines the package. */
  repo: RepoRef
  from: PublicApiVersion
  to: PublicApiVersion
  impact: UpgradeImpact<RepoRef>
}

/** A personal access token for the MCP endpoint; the secret itself is shown only once. */
export interface McpTokenView {
  id: string
  name: string
  /** First characters of the secret, to tell tokens apart. */
  prefix: string
  createdAt: Timestamp
  expiresAt?: Timestamp
  /** Updated at most once an hour. */
  lastUsedAt?: Timestamp
  /**
   * How the token's agents report exposed secrets. Only the owner ever sees it: no administrator
   * view, audit event or statistic carries it.
   */
  secretReports: SecretReportingMode
  disabledScopes: McpToolScope[]
}

export type McpToolScope =
  | 'packages'
  | 'reviews'
  | 'commits'
  | 'releases'
  | 'jira'
  | 'confluence'
  | 'figma'
  | 'ask'

/** `GET /api/api-surface/mcp/tokens`: the caller's tokens. */
export interface McpTokenList {
  tokens: McpTokenView[]
  /** False when the store has no key-value state, so tokens cannot be issued. */
  available: boolean
  /** Secret reports of this deployment; absent when `server.secretReports` is `false`. */
  secretReports?: SecretReportsInfo
}

/**
 * How agents report secrets exposed in their sessions: `named` under the token owner's name,
 * `anonymous` with nothing that points to them (not in usage statistics either), `off` not at all.
 */
export type SecretReportingMode = 'named' | 'anonymous' | 'off'

/** What people need to choose how they report exposed secrets. */
export interface SecretReportsInfo {
  /** What new tokens report with unless their owner picks something else. */
  defaultMode: SecretReportingMode
  /** Name of the license whose use condition protects people who report. */
  licenseName: string
}

/** `PATCH /api/api-surface/mcp/tokens/:id`; never audited, so nobody sees who changed what. */
export interface UpdateMcpTokenInput {
  secretReports?: SecretReportingMode
  disabledScopes?: McpToolScope[]
}

/** `POST /api/api-surface/mcp/tokens`. */
export interface CreateMcpTokenInput {
  name: string
  /** Days until it expires; `0` for never. Default 90. */
  expiresInDays?: number
  /** Default `SecretReportsInfo.defaultMode`. */
  secretReports?: SecretReportingMode
  disabledScopes?: McpToolScope[]
}

/** Answer to `POST /api/api-surface/mcp/tokens`. */
export interface CreateMcpTokenResult {
  token: McpTokenView
  /** Send as `Authorization: Bearer <secret>`; not retrievable later. */
  secret: string
}

/** One MCP tool call, for the recent calls list. */
export interface McpCallView {
  at: Timestamp
  tool: string
  /** Principal id; names come from `people`. */
  principal: string
  /** First word of the client's User-Agent, e.g. `claude-code/2.1.0`. */
  client?: string
  /** Package or query the call was about. */
  subject?: string
  ok: boolean
  durationMs: number
}

/** Calls per day. */
export interface McpUsageDay {
  date: string
  calls: number
  errors: number
}

/** `GET /api/api-surface/mcp/usage?days=`: how agents use the MCP endpoint. */
export interface McpUsageOverview {
  days: McpUsageDay[]
  totals: { calls: number; errors: number; people: number }
  /** Sorted by calls, most first. */
  tools: { tool: string; calls: number; errors: number }[]
  packages: { name: string; calls: number }[]
  clients: { client: string; calls: number }[]
  /** Per principal, most calls first; only for callers with `users:read`, else just the caller. */
  people: McpPersonUsage[]
  /** The caller's own calls; zero when it made none. */
  me: McpPersonUsage
  /** Calls per token of the caller's own tokens, most first; other people's tokens never show. */
  tokens: McpTokenUsage[]
  /** Newest first; other people's calls only for callers with `users:read`. */
  recent: McpCallView[]
  /** URL to configure in MCP clients. */
  endpoint: string
}

/** One person's MCP calls over the days of an `McpUsageOverview`. */
export interface McpPersonUsage {
  id: string
  name: string
  calls: number
  errors: number
  /** Newest call; absent when the person made none in the window. */
  lastAt?: Timestamp
  /** The 10 most used tools, most first. */
  tools: { tool: string; calls: number }[]
  /** The 10 packages the person's calls asked about most, most first. */
  packages: { name: string; calls: number }[]
  /** The 10 MCP clients the person called from most, most first. */
  clients: { client: string; calls: number }[]
  /** Calls per day, aligned with `McpUsageOverview.days`. */
  daily: number[]
  /** Failed calls per day, aligned with `McpUsageOverview.days`. */
  dailyErrors: number[]
  /** MCP tokens the person holds that have not expired. */
  activeTokens: number
}

/** Calls one MCP token made over the days of an `McpUsageOverview`. */
export interface McpTokenUsage {
  /** `McpTokenView.id`. */
  id: string
  calls: number
}

/** A library row of `GET /api/system/library-index`. */
export interface LibrarySummary {
  ecosystem: LibraryEcosystem
  name: string
  description?: string
  latest?: string
  repository?: string
  /** Indexed versions, highest first. */
  versions: string[]
  /** Repositories using it. */
  repos: number
  chunks: number
  issues: number
  /** Sources whose last fetch failed, library-wide or for any version. */
  failed: string[]
  updatedAt: Timestamp
}

/**
 * `GET /api/system/library-index?q=&ecosystem=` (global `settings:read`) — what the library index
 * holds and how its runs go, for the System settings.
 */
export interface LibraryIndexStatus {
  libraries: LibrarySummary[]
  /** Last indexing run, when one finished. */
  lastRun?: LibraryIndexRun
  /** Whether the server indexes libraries at all (a store with `libraries` and the setting on). */
  enabled: boolean
  /** The run going on now, when there is one. */
  progress?: LibraryIndexProgressView
  /** Per source, how far the listed libraries' versions are indexed. */
  coverage: LibrarySourceCoverage[]
}

/** A library index run going on now, as the scheduler leader last wrote it. */
export interface LibraryIndexProgressView {
  startedAt: Timestamp
  /** Libraries the run goes through, and how many it finished. */
  total: number
  done: number
  /** `<ecosystem>:<name>` the run works on: the first of `libraries`. */
  library?: string
  /** Every library the run works on now, when it indexes several at a time. */
  libraries?: string[]
  /** Set while every GitHub token is used up and the run waits for the reset. */
  waitingUntil?: Timestamp
  updatedAt: Timestamp
}

/**
 * How many versions in the matrix (libraries, for library-wide sources such as `issues`) have a
 * source in each state; `pending` ones were not fetched yet.
 */
export interface LibrarySourceCoverage {
  source: string
  ok: number
  missing: number
  failed: number
  skipped: number
  pending: number
}

/** Outcome of one indexing run. */
export interface LibraryIndexRun {
  startedAt: Timestamp
  finishedAt?: Timestamp
  libraries: number
  versionsAdded: number
  versionsRemoved: number
  librariesRemoved: number
  failures: {
    library: string
    version?: string
    source: string
    message: string
  }[]
  error?: string
}

/**
 * `GET /api/dependencies/docs?q=&ecosystem=&name=&version=&limit=` — matching chunks of libraries
 * readable repositories use, best first.
 */
export interface LibrarySearchResult {
  hits: { chunk: LibraryChunk; score: number }[]
}

/** `POST /api/system/library-index/reindex` (global `analyses:run`) — starts a run unless one is going. */
export interface LibraryReindexResult {
  started: boolean
}

/** A GitHub rate limit of one token and resource, as `GET /rate_limit` reports it. */
export interface GitHubLimitView {
  limit: number
  used: number
  remaining: number
  resetAt: Timestamp
}

/** Requests sent to GitHub. `notModified` answered from the `ETag` cache cost nothing. */
export interface GitHubRequestCounts {
  requests: number
  notModified: number
  /** Answers that were a rate limit (primary or secondary). */
  limited: number
  /** Times every token was exhausted and the client waited, and for how long in all. */
  waits: number
  waitMs: number
}

/** One GitHub token credential named by the `libraries.github` setting. */
export interface GitHubTokenView {
  credentialId: string
  name: string
  /** GitHub account of the token, when it could be asked. */
  login?: string
  /** Credential id of an earlier token of the same account; requests skip this one. */
  duplicateOf?: string
  /** Live limits by resource (`core`, `search`, `graphql`, ...). */
  limits?: Record<string, GitHubLimitView>
  /** Why `login`/`limits` are missing: unreadable credential, rejected token, GitHub unreachable. */
  error?: string
  /** Requests over the asked days, by resource. */
  usage: Record<string, GitHubRequestCounts>
}

/** `GET /api/system/library-index/github?days=30` (global `settings:read`) — use and limits of the GitHub tokens. */
export interface GitHubTokenUsage {
  tokens: GitHubTokenView[]
  /** Requests sent without a token, by resource. */
  anonymous: Record<string, GitHubRequestCounts>
  /** One entry per UTC day of the range, oldest first; `byToken` keyed by credential id, `anonymous` for none. */
  days: {
    day: string
    total: GitHubRequestCounts
    byToken: Record<string, number>
  }[]
  totals: GitHubRequestCounts
  /** Live limits summed over the distinct accounts, by resource: what the pool can spend per window. */
  capacity: Record<string, GitHubLimitView>
}

/** What a Home row points at: a repository (`forge:path`). */
export interface HomeRepoRef {
  repo: string
}

/** The rule that raised a Needs-action item. */
export type HomeAttentionKind =
  | 'job-failures'
  | 'budget-blocked'
  | 'allowlist-expiring'
  | 'review-suggestions'
  | 'review-setup'
  | 'rules-missing'

/** How urgent a Needs-attention item is; the list is sorted by it, most urgent first. */
export type HomeSeverity = 'critical' | 'high' | 'medium' | 'low'

/**
 * The one action a Needs-action row offers. `retry` re-queues `analyzer` on every repository of
 * the item (`POST /api/jobs`), offered only when the caller holds `analyses:run` on each of them.
 * `review`, `renew` and `open` go to the page that shows the cause. `href` is set for every type
 * but `retry`.
 */
export type HomeAttentionAction =
  | { type: 'retry'; label: string; analyzer: string }
  | { type: 'review' | 'renew' | 'open'; label: string; href: string }

/** One row of Needs attention: a plain sentence, where it applies and a link to act on it. */
export interface HomeAttentionItem {
  /** Stable across reloads while the cause stays the same. */
  id: string
  kind: HomeAttentionKind
  severity: HomeSeverity
  title: string
  detail?: string
  /** Repositories it concerns; empty for items that belong to no repository. */
  repos: HomeRepoRef[]
  /** How many things the row stands for (jobs, findings, proposals, ...). */
  count: number
  /** When it started or was last seen, for the age. */
  at: string
  /** Web UI path to act on it, query string included. */
  href: string
  action: HomeAttentionAction
  /** The caller snoozed `id` and the snooze has not run out; snoozed items stay in the list. */
  snoozed?: boolean
}

/** This week's AI spend against the budget that covers everything the caller may read. */
export interface HomeSpend {
  /** The budget the bar measures, or `default` for the implicit one. */
  budgetId: string
  week: { from: string; to: string }
  spentUsd: number
  weeklyUsd: number
  /** Kept for interactive work: automatic work stops at `weeklyUsd - reserveUsd`. */
  reserveUsd: number
  /** Share of `weeklyUsd`, in percent, at which the bar shows as close to the limit. */
  warnPercent: number
  /** Expected spend by the end of the week, as `AiBudgetStatus.forecastUsd`. */
  forecastUsd: number
  /** As `AiBudgetStatus.automaticStopsAt`. */
  automaticStopsAt?: string
  action: 'block' | 'warn'
  /** Spend by task kind (`review`, `ask`, ...) over the caller's readable usage, largest first. */
  byFeature: { feature: string; costUsd: number; runs: number }[]
}

/** A critical vulnerability on Home: one advisory in one package over the repositories it is open in. */
export interface HomeVulnRow {
  advisory: string
  package: string
  severity: 'critical'
  repos: number
  fixAvailable: boolean
  /** Web UI path of the finding on Security. */
  href: string
}

/**
 * `GET /api/home?filter=all|activity-6m|activity-3m|activity-1m`: the Overview in one read,
 * built from stored data only (no forge calls), cached 30 seconds per principal and filter.
 * Activity filters narrow repositories to the caller's active ones. `vulnerabilities` needs
 * `audits:read` (open findings of the newest audits, allowlisted ones left out), `reviews`
 * `analyses:read`, `spend` `ai:read`; `actions` are the items the caller can act on: job
 * failures (`analyses:read`), budget stops, allowlist entries expiring within 7 days or expired
 * (`settings:write` on their scope), open REVIEW.md suggestions, repositories whose automatic
 * review is not set up and repositories without review rules (no saved rules page and no
 * REVIEW.md; all three `settings:write` on the repository). Every tile, chart and list is
 * filtered the same way; `mcpBanner` and snoozes are read per request.
 */
export interface HomeView {
  generatedAt: string
  vulnerabilities?: {
    /** Critical and urgent advisories; `top` holds at most 5, most repositories first. */
    critical: { findings: number; repos: number; top: HomeVulnRow[] }
    other: {
      severities: { high: number; medium: number; low: number }
      findings: number
      repos: number
      /** Open high findings now minus in each repository's audit before; absent without one. */
      deltaHigh?: number
    }
    /** Repositories with an audit, and the readable ones without. */
    scanned: number
    notScanned: number
  }
  reviews?: {
    running: number
    queued: number
    last7d: number
    findings7d: number
    /** Share (0..1) of the last 7 days' findings whose threads are resolved; absent without findings. */
    resolvedShare?: number
  }
  /** Most urgent first. */
  actions: HomeAttentionItem[]
  spend?: HomeSpend
  /** The four headline tiles; each one only when its source is readable. */
  kpis: HomeKpis
  /** Reviews and findings per day over the last 14 days; `analyses:read`. */
  activity?: HomeReviewActivity
  /** The caller's own merge requests; absent without `analyses:read` or a linked GitLab identity. */
  mergeRequests?: HomeMergeRequests
  /** Release merge requests and versions waiting; `releases:read`. */
  releases?: { items: HomeRelease[]; total: number }
  /** The busiest repositories of the filter, at most 6; absent when the caller lists none. */
  repos?: { rows: HomeRepoRow[]; total: number }
  /**
   * Show the banner that offers MCP setup: the store keeps tokens, the caller holds no unexpired
   * MCP token and has not hidden the banner. Read on every request, never cached.
   */
  mcpBanner?: true
}

/** One UTC day (`YYYY-MM-DD`) of a Home series and its value. */
export interface HomeDayValue {
  day: string
  value: number
}

/**
 * A headline number of Home: `value` over the last 7 UTC days (today included) or now,
 * `previous` the same measure for the 7 days before (absent when unknown), and `series` one point
 * per day of the last 7, oldest first.
 */
export interface HomeKpi {
  value: number
  previous?: number
  series: HomeDayValue[]
}

/** Home's headline tiles. */
export interface HomeKpis {
  /** Distinct merge requests with a full or incremental review run; `analyses:read`. */
  reviews?: HomeKpi
  /**
   * Share (0..1) of review findings whose threads were resolved; each series point covers the 7
   * days ending that day. Absent without findings in the last 7 days.
   */
  resolved?: HomeKpi
  /**
   * Open critical and urgent findings now (as `vulnerabilities.critical.findings`); `previous` is
   * that number minus the change of critical findings in the repositories' audits over 7 days,
   * and `series` the critical findings of the audits current at the end of each day. `audits:read`.
   */
  critical?: HomeKpi
  /** AI spend in USD per day over the budget `spend` measures; `value` the 7-day sum. `ai:read`. */
  spend?: HomeKpi
}

/** Review activity over the last 14 UTC days, oldest first. */
export interface HomeReviewActivity {
  /** Distinct merge requests reviewed (full and incremental runs) and findings posted per day. */
  days: { day: string; reviewed: number; findings: number }[]
  /** Median minutes from queueing to finishing of the review jobs that succeeded in the window. */
  medianMinutes?: number
  /**
   * Findings dismissed with their button over the findings posted in the window (0..1), from the
   * audit log; absent without findings.
   */
  dismissedShare?: number
  /** The scan of review records stopped at its cap, so the oldest days may be short. */
  partial?: true
}

/** One merge request of the caller with a review in the last 14 days or one running now. */
export interface HomeMergeRequest {
  /** `forge:path`. */
  repo: string
  iid: number
  title: string
  url?: string
  /** `reviewing` while a review job runs or waits for it, else from its newest review. */
  status: 'reviewing' | 'findings' | 'clean'
  /** Findings of the newest review. */
  findings: number
  /** When the newest review was stored, or the waiting job was queued. */
  at: string
}

/**
 * The caller's merge requests, matched by the GitLab usernames of their sign-in identities: at most
 * 5 `items`, newest first, out of `total`; `reviewedSinceYesterday` counts those whose newest
 * review is less than 24 hours old.
 */
export interface HomeMergeRequests {
  items: HomeMergeRequest[]
  total: number
  reviewedSinceYesterday: number
}

/** A repository whose next version waits: a release merge request open, or changes no version holds. */
export interface HomeRelease {
  /** `forge:path`. */
  repo: string
  stage: 'proposed' | 'awaiting-version'
  /** Suggested next version and its bump. */
  next?: string
  bump?: string
  /** Changes in the release: ahead of the target while proposed, unreleased otherwise. */
  changes: number
  capped: boolean
  request?: { iid: number; title: string; url: string }
  /** Web UI path of the repository's timeline on Releases. */
  href: string
}

/** One row of Home's repositories. */
export interface HomeRepoRow {
  /** `forge:path`. */
  repo: string
  /** The `mergeRequests.review` mode that applies; `offer` only with `requested`. */
  review: { mode: MergeRequestReviewMode; offer?: boolean }
  /** Critical findings of the newest audit; absent without `audits:read` or an audit. */
  critical?: number
  /** Merge requests reviewed per week over the last 4 weeks, oldest first; `analyses:read`. */
  weeks?: number[]
  /** Review findings posted over those 4 weeks; `analyses:read`. */
  findings?: number
}

/**
 * `POST /api/audits/allowlist/renew`: moves the expiry of one entry of an `audit.allowlist` setting
 * entry. The entry is found by `advisory` (its `id`) and `package` (absent matches an entry without
 * one); the setting value is rewritten with the new `expires`, last write wins. Needs
 * `settings:write` on the setting's scope; audited as `allowlist.renew`. Answers the `SettingView`.
 * The renewed entry follows `audit.allowlistPolicy`: an expiry past `maxDays` from today or a blank
 * reason when one is required answers 400.
 */
export interface AllowlistRenewInput {
  settingId: string
  advisory: string
  package?: string
  /** New last day the entry applies, `YYYY-MM-DD`, not in the past. */
  expires: string
  /** Replaces the stored reason. */
  reason?: string
}

/**
 * A personal snooze: the item `id` stays visible but counts as handled until `until`. Ids are
 * `HomeAttentionItem.id`; a job failure is `job-failures:<analyzer>:<signature>`,
 * or `job-failures:<analyzer>:<repo>` when the failure has no signature.
 */
export interface Snooze {
  id: string
  until: Timestamp
}

/**
 * `POST /api/me/snoozes`: snoozes `id` for the caller until `until` (in the future), replacing an
 * earlier snooze of the same id. `DELETE /api/me/snoozes?id=` ends one. Snoozes are not audited.
 */
export type SnoozeInput = Snooze

/** `GET /api/me/snoozes`: the caller's snoozes that have not run out, soonest to end first. */
export interface SnoozeList {
  snoozes: Snooze[]
}

// Request limits usage (Settings › Integrations › Request limits)

/** The effective limits of one limiter key; omitted fields are unlimited. */
export interface LimitUsagePolicy {
  maxConcurrent?: number
  requestsPerMinute?: number
  /** Request units that may be spent at once; defaults to `requestsPerMinute`. */
  burst?: number
  tokensPerMinute?: number
  tokensPerDay?: number
  costPerDayUsd?: number
}

/** Live usage of one credential's request limits. */
export interface LimitUsageRow {
  /** The limiter key: a credential id, `forge:<id>` for a forge without one, or a configured key. */
  key: string
  credentialId?: string
  /** The credential's name, `Forge <id>`, or the configured key when nothing matches it. */
  name: string
  kind?: string
  /** A `limits.credentials` entry names a key no credential or forge has. */
  missing?: boolean
  policy: LimitUsagePolicy
  /** `configured` when a `limits.credentials` entry sets any field, else the kind defaults. */
  source: 'configured' | 'default'
  /** Request units granted over the last 60 minutes. */
  requestsLastHour: number
  /** AI tokens of finished work over the last 60 minutes. */
  tokensLastHour: number
  /** Leases held now. */
  inFlight: number
  /** ISO 8601; present while a cool-down after a rate-limit answer is active. */
  coolDownUntil?: string
  /** ISO 8601 time of the last rate-limit answer. */
  last429At?: string
  /** AI tokens and USD counted for the current UTC day. */
  dayTokens: number
  dayCostUsd: number
}

/** `GET /api/limits/usage`. */
export interface LimitUsageList {
  rows: LimitUsageRow[]
  /** True when the counters are shared by every server process; false when they cover this one only. */
  shared: boolean
  /** ISO 8601 time the counters were read; the answer may be cached for a few seconds. */
  readAt: string
}

/** What kind of secret a report is about. */
export type SecretReportKind =
  | 'api-key'
  | 'token'
  | 'password'
  | 'private-key'
  | 'certificate'
  | 'connection-string'
  | 'webhook-url'
  | 'other'

/** Where an exposed secret showed up. */
export type SecretExposureChannel =
  | 'chat'
  | 'command-output'
  | 'file-read'
  | 'commit'
  | 'log'
  | 'issue-or-merge-request'
  | 'other'

/** Where a secret report stands; `new` and `acknowledged` are open. */
export type SecretReportStatus = 'new' | 'acknowledged' | 'rotated' | 'false-positive'

/**
 * A report of an exposed secret, as administrators see it. It never holds the value: only the
 * variable name, a mask such as `wk_l…(40)` and optionally a fingerprint (first 16 hex characters
 * of its SHA-256) to match against a secret store.
 */
export interface SecretReportView {
  id: string
  kind: SecretReportKind
  identifier: string
  service?: string
  masked: string
  fingerprint?: string
  channel: SecretExposureChannel
  /** `forge:path`. */
  repo?: string
  circumstances?: string
  status: SecretReportStatus
  /** Exact for named reports; the start of the UTC day for anonymous ones. */
  reportedAt: Timestamp
  /** Who sent it; absent on anonymous reports. */
  reporter?: { id: string; name: string }
  /** How many more times the same exposure was reported while open. */
  repeats: number
  note?: string
  updatedAt?: Timestamp
  updatedBy?: string
}

/** `GET /api/secret-reports` (`credentials:read` on everything). */
export interface SecretReportList {
  reports: SecretReportView[]
  /** Whether the caller may change status and notes (`credentials:write` on everything). */
  canWrite: boolean
}

/** `PATCH /api/secret-reports/:id`. */
export interface UpdateSecretReportInput {
  status?: SecretReportStatus
  /** Empty clears it. */
  note?: string
}

/** `GET /api/secret-reports/license`: the license with the use condition, for anyone signed in. */
export interface SecretReportsLicense {
  name: string
  text: string
}

/**
 * `GET /api/approvals?repo=` — the Auto-approve tab: the APPROVALS.md that applies (a real root
 * file wins over the virtual one), its parsed settings, the rule templates, whether the setup
 * banner is hidden and the dry run of the last 30 days. Needs `repos:read`; `canManage` is
 * `settings:write` on the repository.
 */
export interface ApprovalsView {
  repo: string
  canManage: boolean
  source: 'repo' | 'virtual' | 'none'
  text: string
  config: ApprovalsConfig
  /** The repository's own root APPROVALS.md, when there is one. */
  realFile?: { path: string; text: string }
  virtual?: VirtualApprovalsFile
  templates: readonly ApprovalTemplate[]
  defaultBlocked: readonly string[]
  bannerHidden: boolean
  dryRun: ApprovalsDryRun
}

/** What auto-approve decided over the last `days` days. */
export interface ApprovalsDryRun {
  days: number
  /** Merge requests with a decision, each counted once by its newest decision. */
  total: number
  /** Of those, approved or would have been approved. */
  approvable: number
  decisions: ApprovalDecision[]
}

/** `PUT /api/approvals` — 409 when `expectedVersion` is not the stored version. */
export interface ApprovalsUpdateBody {
  repo: string
  config: ApprovalsConfig
  expectedVersion?: number
}

/** `PUT /api/approvals/banner` — hides or shows the "Set up auto-approve" banner. */
export interface ApprovalsBannerBody {
  repo: string
  hidden: boolean
}

export type { ApprovalDecision, VirtualApprovalsFile } from '@holtkeeper/store'

export type {
  JiraQaBoardColumn,
  JiraQaBoardRecord,
  JiraQaDeliveryRecord,
  JiraQaDeliveryStatus,
  JiraQaNoChangesPolicy,
  JiraQaRoundRecord,
  ProposalEvidence,
  ProposalStatus,
  ReviewFileRevision,
  ReviewLink,
  ReviewLinkSource,
  ReviewProposal,
  VirtualReviewFile,
} from '@holtkeeper/store'

import type {
  JiraQaBoardColumn,
  JiraQaDeliveryRecord,
  JiraQaNoChangesPolicy,
} from '@holtkeeper/store'

export type JiraRepoScope = 'all-accessible' | 'fleet'

export interface JiraDefaults {
  credentialId?: string
  defaultLanguage?: string
  keepEnglishTerms: boolean
  repoScope: JiraRepoScope
  settleSeconds: number
}

export interface JiraDefaultsInput {
  credentialId?: string | null
  defaultLanguage?: string | null
  keepEnglishTerms?: boolean
  repoScope?: JiraRepoScope
  settleSeconds?: number
}

export interface JiraCredentialSummary {
  id: string
  name: string
  url: string
  flavor: 'cloud' | 'datacenter'
  projects?: string[]
}

export interface JiraBotAccount {
  id: string
  username?: string
  displayName: string
  email?: string
  avatarUrl?: string
  canSetAvatar?: boolean
  manageAvatarUrl?: string
}

export interface JiraCredentialAccountView {
  credentialId: string
  flavor: 'cloud' | 'datacenter'
  siteUrl: string
  account: JiraBotAccount
  canSetAvatar: boolean
  manageAvatarUrl: string
}

export interface JiraBoardActivityCounts {
  posted30d: number
  deltas30d: number
  skipped30d: number
  failed30d: number
  lastAt?: Timestamp
}

export interface JiraBoardView {
  credentialId: string
  boardId: number
  name: string
  type: 'scrum' | 'kanban' | 'simple'
  projectKey?: string
  projectName?: string
  url?: string
  enabled: boolean
  activatedAt?: Timestamp
  testingStatuses: string[]
  testingStatusLabels: { id: string; name: string }[]
  language?: string
  effectiveLanguage: string
  keepEnglishTerms?: boolean
  effectiveKeepEnglishTerms: boolean
  onNoChanges: JiraQaNoChangesPolicy
  readQaComments: boolean
  instructions?: string
  columns?: JiraQaBoardColumn[]
  cursorAt?: Timestamp
  lastError?: string
  updatedAt: Timestamp
  activity: JiraBoardActivityCounts
}

export interface JiraOverview {
  credentials: JiraCredentialSummary[]
  activeCredential?: JiraCredentialSummary
  bot?: JiraBotAccount
  botError?: string
  defaults: JiraDefaults
  fallbackLanguage: string
  webhookUrl?: string
  hasWebhookSecret: boolean
  pollIntervalSeconds: number
  canWrite: boolean
  totals: {
    boards: number
    activeBoards: number
    posted30d: number
    deltas30d: number
    pending: number
    failed30d: number
  }
}

export interface JiraBoardList {
  boards: JiraBoardView[]
  canWrite: boolean
}

export interface JiraMyActiveProjects {
  projectKeys: string[]
  days: number
  resolved: boolean
  accountName?: string
}

export interface JiraBoardDetail {
  board: JiraBoardView
  deliveries: JiraQaDeliveryRecord[]
  canWrite: boolean
}

export interface UpdateJiraBoardInput {
  enabled?: boolean
  testingStatuses?: string[]
  language?: string | null
  keepEnglishTerms?: boolean | null
  onNoChanges?: JiraQaNoChangesPolicy
  readQaComments?: boolean
  instructions?: string | null
}

export interface JiraWebhookSecretResult {
  webhookUrl: string
  secret: string
}

export interface JiraPreviewUpgradeView {
  repo: string
  name: string
  ecosystem: 'npm' | 'Go'
  change: 'added' | 'updated' | 'removed'
  from?: string
  to?: string
  owner: 'organization' | 'third-party'
  hasLibraryChanges: boolean
  hasApiDiff: boolean
  hasProjectImpact: boolean
}

export interface JiraPreviewResult {
  issueKey: string
  issueTitle: string
  issueStatus?: string
  issueUrl?: string
  round: number
  isDelta: boolean
  skipped: boolean
  skipReason?: string
  language: string
  keepEnglishTerms: boolean
  repos: { forge: string; path: string; tracked: boolean; changes: number }[]
  unmergedBranches: { repo: string; branch: string; sha: string }[]
  upgrades: JiraPreviewUpgradeView[]
  renderedPreview: string
  model?: string
  costUsd?: number
  posted?: {
    commentId: string
    commentUrl?: string
    deliveryId?: string
  }
}

export interface JiraPreviewInput {
  boardId?: number
  issueKey: string
}

export interface JiraDeliveryList {
  deliveries: JiraQaDeliveryRecord[]
}

export interface MyJiraAccountView {
  id: string
  username?: string
  displayName: string
  email?: string
  avatarUrl?: string
}

export interface MyJiraConnectionView {
  configured: boolean
  siteUrl?: string
  flavor?: 'cloud' | 'datacenter'
  tokenHelpUrl?: string
  accountSettingsUrl?: string
  defaultEmail?: string
  connected: boolean
  connectedAt?: string
  account?: MyJiraAccountView
  fallbackAccount?: MyJiraAccountView
  fallbackProjects: string[]
}

export interface MyJiraConnectInput {
  email?: string
  token: string
}

export interface MyFigmaAccountView {
  id: string
  handle: string
  email?: string
  avatarUrl?: string
}

export interface MyFigmaRecentFileView {
  fileKey: string
  name: string
  url: string
  thumbnailUrl?: string
  lastModified?: string
  seenAt: string
}

export interface MyFigmaIndexStatusView {
  indexedFiles: number
  trackedFiles: number
  lastIndexedAt?: string
  running?: boolean
}

export interface MyFigmaConnectionView {
  connected: boolean
  connectedAt?: string
  account?: MyFigmaAccountView
  teamIds: string[]
  projectIds: string[]
  recentFiles: MyFigmaRecentFileView[]
  indexStatus?: MyFigmaIndexStatusView
  tokenHelpUrl: string
  accountSettingsUrl?: string
}

export interface MyFigmaConnectInput {
  token?: string
  teamIds?: string[]
}

export interface MyGitLabConnectionView {
  available: boolean
  forgeUrl?: string
  canOAuth: boolean
  oauthUrl?: string
  connected: boolean
  source?: 'oauth' | 'pat'
  username?: string
  displayName?: string
  connectedAt?: Timestamp
  expiresAt?: Timestamp
  expired?: boolean
}

export interface MyGitLabPatInput {
  token: string
}

export interface SlackOpsBotInfo {
  botId?: string
  userId?: string
  team?: string
  teamId?: string
  url?: string
}

export interface SlackKnowledgeIndexView {
  jiraIssues: number
  jiraProjects: number
  confluencePages: number
  confluenceSpaces: number
  confluenceAuthMode: 'global' | 'user-pool' | 'none'
  jiraTotalEstimated?: number
  jiraBackfillComplete?: boolean
  confluenceTotalEstimated?: number
  confluenceBackfillComplete?: boolean
  throttledUntil?: Timestamp
  lastError?: string
  lastSyncedAt?: Timestamp
  running: boolean
}

export interface AtlassianRateLimitView {
  key: string
  credentialId?: string
  name: string
  kind: 'jira' | 'confluence'
  source: 'default' | 'configured'
  policy: LimitUsagePolicy
  requestsLastHour: number
  inFlight: number
  queued: number
  requestsLeft?: number
  coolDownUntil?: Timestamp
  last429At?: Timestamp
}

export interface AtlassianKnowledgeProjectView {
  projectKey: string
  projectName?: string
  total: number
  todoCount: number
  inProgressCount: number
  doneCount: number
  embeddedCount: number
  lastIssueUpdatedAt?: Timestamp
  lastIndexedAt: Timestamp
}

export interface AtlassianKnowledgeSpaceView {
  spaceKey: string
  spaceName?: string
  total: number
  restrictedCount: number
  embeddedCount: number
  lastPageUpdatedAt?: Timestamp
  lastIndexedAt: Timestamp
}

export interface AtlassianKnowledgeStatusView {
  jira: {
    indexedIssues: number
    projectCount: number
    embeddedIssues: number
    totalEstimated?: number
    backfillComplete: boolean
    highWaterUpdated?: Timestamp
    lastIndexedAt?: Timestamp
    lastError?: string
    projects: AtlassianKnowledgeProjectView[]
  }
  confluence: {
    indexedPages: number
    spaceCount: number
    embeddedPages: number
    authMode: 'global' | 'user-pool' | 'none'
    totalEstimated?: number
    backfillComplete: boolean
    highWaterUpdated?: Timestamp
    lastIndexedAt?: Timestamp
    lastError?: string
    spaces: AtlassianKnowledgeSpaceView[]
  }
  embeddingsEnabled: boolean
  running: boolean
  lastSyncedAt?: Timestamp
  throttledUntil?: Timestamp
  rateLimits: AtlassianRateLimitView[]
}

export interface SlackOpsOverview {
  configured: boolean
  bot?: SlackOpsBotInfo
  eventsUrl: string
  interactionsUrl: string
  manifestYaml: string
  totals: {
    channels: number
    activeChannels: number
    activeWatchers: number
    memories: number
  }
  knowledgeIndex?: SlackKnowledgeIndexView
}

export interface SlackOpsChannelView {
  channelId: string
  name: string
  isPrivate: boolean
  isMember: boolean
  enabled: boolean
  mode: 'playbook' | 'assistant'
  scope: Scope
  boardIds: number[]
  triggerMode: SlackOpsTriggerMode
  allowChannelMembers: boolean
  playbook: string
  notableJobPatterns: string[]
  language?: string
  updatedAt: Timestamp
  updatedBy?: string
  activeWatchers: number
}

export interface UpdateSlackOpsChannelInput {
  enabled?: boolean
  mode?: 'playbook' | 'assistant'
  scope?: Scope
  boardIds?: number[]
  triggerMode?: SlackOpsTriggerMode
  allowChannelMembers?: boolean
  playbook?: string
  notableJobPatterns?: string[]
  language?: string | null
}

export interface SlackOpsInspectedRepo {
  repo: string
  forge: string
  path: string
  shortName: string
  packages: string[]
  aliases: string[]
  conventions: string[]
  sourceBranch: string
  targetBranch: string
  tagFormat: string
  latestVersion?: string
  environments: { name: string; job: string }[]
  detectedJobs: string[]
  notableJobs: string[]
  aheadCount?: number
  unreleasedCount?: number
}

export interface SlackOpsProposalTask {
  key: string
  title?: string | undefined
  status?: string | undefined
  url?: string | undefined
}

export interface SlackOpsProposalItem {
  repo: string
  sourceBranch?: string | undefined
  targetBranch?: string | undefined
  squash?: boolean | undefined
  autoMerge?: boolean | undefined
  currentVersion?: string | undefined
  bump?: 'major' | 'minor' | 'patch' | undefined
  nextVersion?: string | undefined
  tag?: string | undefined
  tagFormat?: string | undefined
  targetEnvironment?: string | undefined
  jobName?: string | undefined
  pipelineId?: number | undefined
  jobIds?: number[] | undefined
  tasks: SlackOpsProposalTask[]
  commitCount?: number | undefined
  summary?: string | undefined
}

export interface SlackOpsProposalView {
  id: string
  kind: 'create-release-mr' | 'create-version-tag' | 'trigger-deploy' | 'retry-pipeline'
  status: 'pending' | 'executing' | 'executed' | 'canceled'
  createdAt: string
  requestedBySlackId?: string | undefined
  requestedByName: string
  confirmedByName?: string | undefined
  items: SlackOpsProposalItem[]
  notablePatterns: string[]
  messageTs?: string | undefined
}

export interface SlackOpsProgressEvent {
  phase: 'resolving' | 'thinking' | 'tool' | 'done'
  label: string
  repo?: string
}

export interface SlackOpsSimulateResult {
  replyText: string
  repos: string[]
  proposal?: SlackOpsProposalView
  actions: Record<string, unknown>[]
  transcript: unknown[]
}

export interface SlackOpsMemoryInput {
  channelId?: string
  repo?: string
  kind: SlackOpsMemoryKind
  key: string
  value: string
}

export interface SlackOpsActiveTurn {
  channelId: string
  threadTs: string
  actorName: string
  triggerText: string
  startedAt: string
  step?: string
}

export interface SlackOpsActivityView {
  watchers: SlackOpsWatcherRecord[]
  runs: SlackOpsRunRecord[]
  active: SlackOpsActiveTurn[]
}

export interface SlackOpsPlaybookTemplate {
  id: string
  name: string
  playbook: string
  builtIn?: boolean
  updatedAt?: string
  updatedBy?: string
}

export interface SlackOpsPlaybookTemplateInput {
  name: string
  playbook: string
}
