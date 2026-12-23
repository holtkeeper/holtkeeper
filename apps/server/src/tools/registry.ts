import { type Principal, can } from '@holtkeeper/access'
import {
  type RegistryTool,
  type RegistryToolset,
  ToolError,
  mountToolsets,
} from '@holtkeeper/agent-tools'
import type { McpToolScope } from '@holtkeeper/api'
import type { ArtifactStore } from '@holtkeeper/artifacts'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { RepoRef } from '@holtkeeper/forge'
import { latestVersions, libraryApi } from '@holtkeeper/libraries'
import {
  REPORT_TOOL,
  type SecretReportsAccess,
  secretReportsToolset,
} from '@holtkeeper/secret-reports'
import type { CatalogReach as CatalogReachLevel } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'

import type { ApiCatalog, RepoFilter } from '../api-surface/catalog.ts'
import { type RepoLabel, plainRepoLabel, repoLabel } from '../api-surface/repo-arg.ts'
import type { UsageIndex } from '../api-surface/usages.ts'
import { repoKey } from '../context.ts'
import { analyzerOffFilter } from '../repo-analyzers.ts'
import { repoDependencies, stackFleetViews } from '../stack.ts'
import { reachOf } from '../visibility.ts'
import { type AskAccess, askToolset } from './ask.ts'
import type { CommitConventionsAccess } from './commits.ts'
import {
  CONFLUENCE_WRITE_TOOL,
  type ConfluenceToolsAccess,
  confluenceToolset,
} from './confluence.ts'
import { type FigmaToolsAccess, figmaToolset } from './figma.ts'
import {
  JIRA_WRITE_TOOL,
  type JiraToolsAccess,
  jiraToolset,
  qaOnlyJiraToolsAccess,
} from './jira.ts'
import { commitsMcpToolset, packagesMcpToolset, releasesMcpToolset } from './mcp-hubs.ts'
import type { PackageToolsContext } from './packages.ts'
import type { QaToolsAccess } from './qa.ts'
import type { ReleaseToolsAccess } from './releases.ts'
import type { SupplyToolsAccess } from './repos.ts'
import { CODE_REVIEW_TOOL, type ReviewToolsAccess, reviewsToolset } from './reviews.ts'
import type { StackToolsContext } from './stack.ts'

const MCP_TOOLSETS = [
  'packages',
  'commits',
  'reviews',
  'jira',
  'confluence',
  'figma',
  'releases',
  'ask',
  'security',
]

const MCP_WRITE_TOOLS: ReadonlySet<string> = new Set([
  CODE_REVIEW_TOOL,
  JIRA_WRITE_TOOL,
  CONFLUENCE_WRITE_TOOL,
  REPORT_TOOL,
])

/** Toolsets every internal task mounts. */
const BASE_TOOLSETS = ['code', 'docs', 'packages']

/**
 * Extra toolsets by task kind; tool schemas cost prompt tokens, so tasks mount only what they use.
 * One-shot kinds mount none, so they stay off the agent tool loop.
 * `git` (read-only history of the checkout) is for reviews, their thread replies and the
 * verification of their findings (`review-verify`). The verification checks a finding against the
 * checkout, so it skips the cross-repository `stack`. Both leave out `docs`: dependencies are not
 * installed in their checkouts, and `packages` answers for them.
 * `ask` answers one question of an MCP caller without a checkout, read-only.
 * `upgrade-check` (one area of a breaking-change check) mounts read-only `git` to compare with the
 * start commit and `packages` instead of `docs`, without `stack`. `upgrade-plan` (its plan and
 * verdict calls) is one-shot and mounts none.
 */
const TASK_TOOLSETS: Record<string, readonly string[]> = {
  review: ['code', 'packages', 'git', 'stack'],
  'review-verify': ['code', 'packages', 'git'],
  'review-plan': [],
  ask: ['packages', 'stack'],
  'review-rules-draft': [],
  'release-notes': [],
  'qa-notes': [],
  'upgrade-plan': [],
  'upgrade-check': ['code', 'packages', 'git'],
  'security-triage': [],
  'library-digest': [],
  'rule-miner': [],
  translate: [],
  'slack-ops': ['packages', 'stack'],
  'vision-describe': [],
  'vision-jira': [],
  'vision-figma': [],
  'vision-confluence': [],
}

/**
 * Task kinds that work in a merge request checkout without installed dependencies: reviews,
 * their parts and the rechecks of their findings and threads.
 */
const UNINSTALLED_CHECKOUT_KINDS: ReadonlySet<string> = new Set([
  'review',
  'review-verify',
  'review-split',
  'triage',
])

/** Whether tasks of `taskKind` run in a checkout whose dependencies are not installed. */
export const dependenciesMissing = (taskKind: string) => UNINSTALLED_CHECKOUT_KINDS.has(taskKind)

/** Names of the toolsets an internal task of `taskKind` mounts, in mount order. */
export function taskToolsets(taskKind: string): readonly string[] {
  return TASK_TOOLSETS[taskKind] ?? BASE_TOOLSETS
}

/** What the MCP toolsets read for one caller. */
export interface McpToolsetsContext extends Omit<PackageToolsContext, 'supply'> {
  /** Commit conventions of readable repositories; without it `commits` is not offered. */
  commits?: CommitConventionsAccess
  /** Release state the caller may read: the `releases` toolset (read-only). */
  releases?: ReleaseToolsAccess
  /** Answers questions with an agent; without it (no provider, `mcp.ask` off) `ask` is not offered. */
  ask?: AskAccess
  /**
   * Turns a `repo` argument as the caller wrote it (a bare path, a git remote or web URL) into
   * the internal `forge:path` key; without it tools take that key only. Answers name
   * repositories by `repoLabel`.
   */
  resolveRepo?: (value: string) => string
  /**
   * The repository a `repo` argument (after `resolveRepo`) names, as Holtkeeper knows it (e.g.
   * with the forge's spelling of the path), or `undefined` when it knows none: such a call is
   * refused before the tool runs. Without it every name is passed on as written.
   */
  repoExists?: (repo: string) => Promise<string | undefined>
  /**
   * The names of every repository a `repo` argument `resolveRepo` cannot pick one for could
   * mean (`repoArgChoices`): with two or more the call is refused, listing them.
   */
  repoChoices?: (value: string) => string[]
  /** Merge request review state; without it the `reviews` toolset is not offered. */
  reviews?: ReviewToolsAccess
  /**
   * Secret reports of the caller; without it (feature off, or the caller chose `off`) the
   * `security` toolset is not offered.
   */
  secretReports?: SecretReportsAccess
  /** Releases › QA tasks; without it the `qa` actions on `jira` are omitted. */
  qa?: QaToolsAccess
  /** Jira tasks, issue details, attachments and personal-token writes; offered when Jira is configured. */
  jira?: JiraToolsAccess
  /** Confluence spaces, search, page reading and edits using the caller's personal Atlassian token. */
  confluence?: ConfluenceToolsAccess
  /** Personal Figma design hub; offered when Figma tools access is wired. */
  figma?: FigmaToolsAccess
  disabledScopes?: ReadonlySet<McpToolScope>
}

export function mcpToolsets(context: McpToolsetsContext): RegistryToolset[] {
  const {
    reviews,
    secretReports,
    jira,
    confluence,
    figma,
    qa,
    releases,
    ask,
    commits,
    disabledScopes,
  } = context
  const off = disabledScopes instanceof Set ? disabledScopes : undefined
  const nameOf: RepoLabel = context.repoLabel ?? plainRepoLabel
  const jiraAccess = jira ?? (qa ? qaOnlyJiraToolsAccess(qa, nameOf) : undefined)
  const mounted = mountToolsets(
    [
      ...(!off?.has('packages') ? [packagesMcpToolset(context)] : []),
      ...(commits && !off?.has('commits') ? [commitsMcpToolset(commits, nameOf)] : []),
      ...(reviews && !off?.has('reviews') ? [reviewsToolset(reviews, nameOf)] : []),
      ...(jiraAccess && !off?.has('jira') ? [jiraToolset(jiraAccess)] : []),
      ...(confluence && !off?.has('confluence') ? [confluenceToolset(confluence)] : []),
      ...(figma && !off?.has('figma') ? [figmaToolset(figma)] : []),
      ...(releases && !off?.has('releases') ? [releasesMcpToolset(releases, nameOf)] : []),
      ...(ask && !off?.has('ask') ? [askToolset(ask)] : []),
      ...(secretReports ? [secretReportsToolset(secretReports)] : []),
    ],
    MCP_TOOLSETS,
  )
  const { resolveRepo, repoExists, repoChoices } = context
  return mounted.flatMap((toolset) => {
    const tools = toolset.tools
      .filter((tool) => tool.readOnly !== false || MCP_WRITE_TOOLS.has(tool.name))
      .map((tool) =>
        resolveRepo || repoExists || repoChoices
          ? withRepoResolved(tool, {
              resolve: resolveRepo ?? ((value) => value),
              ...(repoExists && tool.name !== REPORT_TOOL && { exists: repoExists }),
              ...(repoChoices && { choices: repoChoices }),
            })
          : tool,
      )
    return tools.length ? [{ ...toolset, tools }] : []
  })
}

/**
 * Stands in for every context a toolset factory takes: factories only close over it, so building
 * them with it yields the tool definitions without reaching anything. Never run these tools.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an inert stand-in for any context
export const inert: never = new Proxy(() => {}, {
  get: (_target, key) => (key === 'then' ? undefined : inert),
  apply: () => inert,
}) as never

/** How `withRepoResolved` reads a tool's `repo` argument. */
export interface RepoArgHandling {
  /** Turns the argument as the caller wrote it into the `forge:path` the tool takes. */
  resolve: (value: string) => string
  /**
   * The repository a resolved argument names as Holtkeeper knows it, or `undefined` when it
   * knows none; without it every name is passed on as written.
   */
  exists?: (repo: string) => Promise<string | undefined>
  /**
   * The names of every repository an argument `resolve` cannot pick one for could mean
   * (`repoArgChoices`); with two or more the call is refused, listing them.
   */
  choices?: (value: string) => string[]
}

/**
 * `tool` taking its `repo` argument in any form `resolve` understands: the argument is resolved
 * before the tool and its usage subject see it; one several repositories fit is refused, naming
 * them as `choices` gives them; a repository `exists` does not know is refused, naming it as the
 * caller wrote it (one it knows under another spelling is passed on in that spelling). Tools
 * without a `repo` argument are returned as they are.
 */
export function withRepoResolved(tool: RegistryTool, handling: RepoArgHandling): RegistryTool {
  const field = tool.input.shape['repo']
  if (!field) return tool
  const { resolve, exists, choices } = handling
  const resolved = (input: Record<string, unknown>) =>
    typeof input['repo'] === 'string' ? { ...input, repo: resolve(input['repo']) } : input
  const prepareArgs = async (input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const args = resolved(input)
    const repo = args['repo']
    if (typeof repo !== 'string') return args
    const written = String(input['repo']).trim()
    const fits = choices?.(written) ?? []
    if (fits.length > 1)
      throw new ToolError(
        `${written} is on several forges; pass ${fits.slice(0, -1).join(', ')} or ${fits.at(-1)}.`,
      )
    if (!exists) return args
    const known = await exists(repo)
    if (!known)
      throw new ToolError(
        `Holtkeeper knows no repository ${written}: check the path (as group/app or a git remote URL).`,
      )
    return { ...args, repo: known }
  }
  const run: RegistryTool['run'] = async (input, ctx) => tool.run(await prepareArgs(input), ctx)
  const runMcp: RegistryTool['runMcp'] = tool.runMcp
    ? async (input, ctx) => tool.runMcp!(await prepareArgs(input), ctx)
    : undefined
  return {
    ...tool,
    run,
    ...(runMcp ? { runMcp } : {}),
    ...(tool.subject && { subject: (input) => tool.subject?.(resolved(input)) }),
  }
}

/**
 * The `stack` tools over stored stack and depgraph records, limited to `canRead`; convention
 * problems are quoted only for `canDetail` repositories.
 */
export const storedStackTools = (
  analyses: Pick<Store['analyses'], 'latest' | 'list'>,
  access: {
    canRead: RepoFilter
    canDetail: RepoFilter
    /** How answers name a repository; default `plainRepoLabel`. */
    repoLabel?: RepoLabel
  },
): StackToolsContext => ({
  views: () =>
    stackFleetViews(analyses, {
      canRead: access.canRead,
      canFix: () => false,
      canDetail: access.canDetail,
    }),
  dependencies: async (repo) => (access.canRead(repo) ? repoDependencies(analyses, repo) : []),
  ...(access.repoLabel && { repoLabel: access.repoLabel }),
})

/** Inputs of `agentCatalogContext`. */
export interface AgentCatalogOptions {
  catalog: ApiCatalog
  usages: UsageIndex
  store: Pick<Store, 'analyses' | 'settings' | 'libraries'> & Partial<Pick<Store, 'audit' | 'kv'>>
  config: HoltkeeperConfig
  /** The repository the task works on. */
  repo: RepoRef
  /** The `access.catalogReach` level. */
  policy: CatalogReachLevel
  /** The person the task answers; their grants then bound what the agent reads. */
  requester?: Principal
  /** Where the library index keeps API surfaces; with it, third-party packages are covered too. */
  artifacts?: ArtifactStore
  /** Findings and licenses per asker (`supplyToolsAccess`); offered to a `requester` only. */
  supply?: (principal: Principal) => SupplyToolsAccess
  now: () => Date
}

/**
 * The `packages` context of an internal agent working on `repo`, with the `stack` tools; calls
 * without a `repo` are made for `repo`. Without a
 * `requester`, the agent reads every repository's packages, usages, stack and shared notes while
 * `policy` is not `off` (usage snippets only under `snippets`), and only `repo` itself when it is
 * `off`. With a `requester` (`ask`), reach is exactly theirs: `canSeeCatalog` and `canSeeSnippets`
 * under `policy`. Audits stay
 * limited to `repo` (and the requester's `audits:read`); with `supply`, a
 * requester also gets the fleet's findings and licenses exactly as the HTTP endpoints answer them.
 */
export function agentCatalogContext(options: AgentCatalogOptions): PackageToolsContext {
  const { store, repo, artifacts, requester, policy } = options
  const { settings } = store
  const key = repoKey(repo)
  const own = (other: RepoRef) => repoKey(other) === key
  const reach = requester ? reachOf(requester, policy) : undefined
  const canRead: RepoFilter = reach ? reach.catalog : (other) => policy !== 'off' || own(other)
  const canReadSnippets: RepoFilter = reach
    ? reach.snippets
    : (other) => policy === 'snippets' || own(other)
  const canReadAnalyses: RepoFilter = (other) =>
    requester ? can(requester, 'analyses:read', { kind: 'repo', repo: other }) : own(other)
  const nameOf = repoLabel(() => options.config)
  return {
    catalog: options.catalog,
    usages: options.usages,
    store,
    defaultRepo: key,
    repoLabel: nameOf,
    canRead,
    canReadSnippets,
    canReadAnalyses,
    canReadAudits: (other) =>
      repoKey(other) === key &&
      (!requester || can(requester, 'audits:read', { kind: 'repo', repo: other })),
    ...(settings && { auditOff: () => analyzerOffFilter({ settings }, (other) => other, 'audit') }),
    ...(store.kv ? { latest: latestVersions(store.kv) } : {}),
    stack: storedStackTools(store.analyses, {
      canRead,
      canDetail: canReadAnalyses,
      repoLabel: nameOf,
    }),
    ...(requester && options.supply ? { supply: options.supply(requester) } : {}),
    forgeOf: (name) => options.config.forges[name]?.create(),
    ...(store.libraries && artifacts
      ? {
          library: {
            api: libraryApi({ store: store.libraries, artifacts }),
            store: store.libraries,
          },
        }
      : {}),
  }
}
