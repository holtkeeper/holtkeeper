import {
  type McpToolResult,
  type RegistryTool,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import {
  REPORT_TOOL,
  type SecretReportsAccess,
  exposureChannels,
  secretKinds,
  secretReportsToolset,
} from '@holtkeeper/secret-reports'
import { z } from 'zod'

import { REPO_FORMS, type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'
import { CODE_REVIEW_APP_URI } from '../mcp-apps/bridge.ts'
import { codeReviewAppResource } from '../mcp-apps/review-app.ts'
import { type CommitConventionsAccess, commitsToolset } from './commits.ts'
import { specifierSubject } from './location.ts'
import { type PackageToolsContext, packagesToolset } from './packages.ts'
import { type ReleaseToolsAccess, releasesToolset } from './releases.ts'
import { CODE_REVIEW_TOOL, type ReviewToolsAccess, reviewsToolset } from './reviews.ts'

const PACKAGES_TOOL = 'packages'
const COMMITS_TOOL = 'commits'
export const REVIEWS_TOOL = 'reviews'
const RELEASES_TOOL = 'releases'
export const SECURITY_TOOL = 'security'

const PACKAGES_HELP = [
  '## `packages` — Package API, Docs, Usages & Upgrades Hub',
  '',
  'Actions:',
  '- `find` (default) — Search organization packages, symbols, and indexed third-party libraries (`query`, `repo`, `kind`, `limit`).',
  '- `location` — Find where a package or import lives (`package`, `repo`, `ecosystem`).',
  '- `api` — Read exported API or symbol details (`package`, `version`, `symbol`, `query`, `subpath`, `repo`, `ecosystem`).',
  '- `changes` — List versions or diff `from` → `to` with API diff, changelog notes, and affected usages (`package`, `from`, `to`, `include`, `repo`, `ecosystem`).',
  '- `usage` — Find who uses a package, optionally narrowed to `export`, `member`, `prop`, `kind`, `repo`, `code`, `limit`.',
  '- `docs` — Search or read version-exact third-party docs or issues (`package`, `query`, `path`, `issues`, `version`, `repo`, `ecosystem`).',
  '- `source` — Read source files of a package or library (`package`, `path`, `query`, `version`, `repo`, `ecosystem`).',
  '- `evaluate` — Check adoption, deprecations, advisories, licenses, and size (`package`, `version`, `repo`, `ecosystem`).',
  '- `help` — Show this guide.',
].join('\n')

const COMMITS_HELP = [
  '## `commits` — Commit & Branch Conventions Hub',
  '',
  'Actions:',
  '- `check` (default when `message` or `branch` is passed) — Validate commit message, MR title, or branch name against push rules and repo history (`repo`, `message`, `branch`).',
  '- `conventions` (default otherwise) — Show the repository’s commit and branch conventions (`repo`).',
  '- `help` — Show this guide.',
].join('\n')

const REVIEWS_HELP = [
  '## `reviews` — Merge Request Code Review Hub',
  '',
  'Actions:',
  '- `review` (default) — Ensure a review covers the MR head and return findings/threads (`repo`, `branch` or `mergeRequest`).',
  '- `status` — Read current review progress and thread replies without queueing a new review (`repo`, `branch` or `mergeRequest`).',
  '- `reply` — Reply to a Holtkeeper finding thread (`repo`, `branch`/`mergeRequest`, `discussionId`, `reply`, optional `resolve`).',
  '- `resolve` — Resolve or reopen a thread (`repo`, `branch`/`mergeRequest`, `discussionId`, `resolve`: default `true`).',
  '- `help` — Show this guide.',
].join('\n')

const RELEASES_HELP = [
  '## `releases` — Release Rules, Status & Changes Hub',
  '',
  'Actions:',
  '- `status` (default) — Show stage, latest tag, suggested next version, candidate MR, and environment deploys (`repo`).',
  '- `rules` — Explain branches, flow, versioning, changelog rules, and environments (`repo`).',
  '- `changes` — Show tasks, changelog, public API diff, and dependency diff between `from` and `to` (`repo`, `from`, `to`).',
  '- `help` — Show this guide.',
].join('\n')

const SECURITY_HELP = [
  '## `security` — Exposed Secret Reporting Hub',
  '',
  'Actions:',
  '- `report` (default) — Report an exposed organization secret so administrators rotate it. Never pass raw secret values; pass `kind`, `identifier`, `masked` (e.g. `"wk_l…(40)"` or `"…(12)"`), `channel`, and `repo` or `service`. Optional `fingerprint` (first 16 hex chars of SHA-256, never for passwords) and `circumstances` (without naming people).',
  '- `help` — Show this guide.',
].join('\n')

const PACKAGE_ACTION_TOOL: Record<string, string> = {
  find: 'find_packages',
  location: 'package_location',
  api: 'package_api',
  changes: 'package_changes',
  usage: 'package_usage',
  docs: 'package_docs',
  source: 'package_source',
  evaluate: 'evaluate_dependency',
}

async function delegateTool(
  tool: RegistryTool | undefined,
  rawArgs: Record<string, unknown>,
  ctx: Parameters<RegistryTool['run']>[1],
  missingMessage: string,
): Promise<string> {
  if (!tool) throw new ToolError(missingMessage)
  const parsed = tool.input.safeParse(rawArgs)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
      .join('; ')
    throw new ToolError(`Invalid arguments: ${details}`)
  }
  return tool.run(parsed.data, ctx)
}

async function delegateMcpTool(
  tool: RegistryTool | undefined,
  rawArgs: Record<string, unknown>,
  ctx: Parameters<RegistryTool['run']>[1],
  missingMessage: string,
): Promise<McpToolResult> {
  if (!tool) throw new ToolError(missingMessage)
  const parsed = tool.input.safeParse(rawArgs)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
      .join('; ')
    throw new ToolError(`Invalid arguments: ${details}`)
  }
  if (tool.runMcp) return tool.runMcp(parsed.data, ctx)
  return { text: await tool.run(parsed.data, ctx) }
}

const stripUndefined = (obj: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined))

export function packagesMcpToolset(context: PackageToolsContext): RegistryToolset {
  return {
    name: 'packages',
    instructions:
      'Use `packages` for organization packages and third-party libraries (`find`, `location`, `api`, `changes`, `usage`, `docs`, `source`, `evaluate`). Call `packages({ action: "help" })` for full usage.',
    tools: [
      defineTool({
        name: PACKAGES_TOOL,
        description:
          'Packages & libraries hub: `find` (default), `location`, `api`, `changes`, `usage`, `docs`, `source`, `evaluate`, or `help`.',
        input: z.object({
          action: z
            .enum([
              'help',
              'find',
              'location',
              'api',
              'changes',
              'usage',
              'docs',
              'source',
              'evaluate',
            ])
            .optional()
            .describe('Action to run (default "find")'),
          package: z.string().min(1).optional().describe('Package or module name'),
          query: z.string().min(1).optional().describe('Search query'),
          symbol: z.string().min(1).optional().describe('Export/symbol name for api'),
          version: z.string().min(1).optional().describe('Package version'),
          from: z.string().min(1).optional().describe('Start version for changes'),
          to: z.string().min(1).optional().describe('Target version for changes'),
          path: z.string().min(1).optional().describe('File path for docs/source'),
          subpath: z.string().min(1).optional().describe('Package subpath export'),
          export: z.string().optional().describe('Export name for usage'),
          member: z.string().optional().describe('Member path for usage'),
          prop: z.string().optional().describe('JSX prop for usage'),
          kind: z.string().optional().describe('Symbol or usage kind filter'),
          include: z.array(z.string()).optional().describe('Parts to include for changes'),
          issues: z.boolean().optional().describe('Search issues instead of docs'),
          code: z.boolean().optional().describe('Include usage code snippets'),
          ecosystem: z.enum(['npm', 'Go']).optional().describe('Package ecosystem'),
          repo: z.string().optional().describe(`The repository, ${REPO_FORMS}`),
          limit: z.number().int().min(1).max(100).optional().describe('Result limit'),
        }),
        readOnly: true,
        narrow: 'pass a narrower query, repo, or lower limit',
        run: async (raw, ctx) => {
          const action = raw.action ?? 'find'
          if (action === 'help') return PACKAGES_HELP
          const inner = packagesToolset(context)
          const targetName = PACKAGE_ACTION_TOOL[action]
          const tool = inner.tools.find((t) => t.name === targetName)
          const { action: _action, ...rest } = raw
          return delegateTool(
            tool,
            stripUndefined(rest),
            ctx,
            `Action "${action}" is not available on this server (library docs indexing may be off).`,
          )
        },
        subject: ({ action, package: name, repo, query }) =>
          action === 'location' && name ? specifierSubject(name) : (name ?? repo ?? query),
      }),
    ],
  }
}

export function commitsMcpToolset(
  access: CommitConventionsAccess,
  nameOf: RepoLabel = plainRepoLabel,
): RegistryToolset {
  return {
    name: 'commits',
    instructions:
      'Use `commits` to check commit messages, MR titles, or branch names against repository conventions (`action: "check" | "conventions" | "help"`).',
    tools: [
      defineTool({
        name: COMMITS_TOOL,
        description: 'Commit & branch conventions hub: `check`, `conventions`, or `help`.',
        input: z.object({
          action: z.enum(['help', 'check', 'conventions']).optional().describe('Action to run'),
          repo: z.string().min(1).optional().describe(`The repository, ${REPO_FORMS}`),
          message: z.string().min(1).optional().describe('Commit message or MR title'),
          branch: z.string().min(1).optional().describe('Branch name'),
        }),
        readOnly: true,
        run: async (raw, ctx) => {
          if (raw.action === 'help') return COMMITS_HELP
          if (!raw.repo) throw new ToolError('Pass `repo` (e.g. acme/app).')
          const tool = commitsToolset(access, nameOf).tools[0]
          const args =
            raw.action === 'conventions'
              ? { repo: raw.repo }
              : stripUndefined({ repo: raw.repo, message: raw.message, branch: raw.branch })
          return delegateTool(tool, args, ctx, 'Commit conventions tool is unavailable.')
        },
        subject: ({ repo }) => repo,
      }),
    ],
  }
}

export function reviewsMcpToolset(
  access: ReviewToolsAccess,
  nameOf: RepoLabel = plainRepoLabel,
): RegistryToolset {
  return {
    name: 'reviews',
    instructions:
      'Use `reviews` to request or inspect Holtkeeper merge request code reviews, read review-bot thread replies, reply to findings, or resolve threads. Call `reviews({ action: "help" })` for full usage.',
    resources: [codeReviewAppResource],
    tools: [
      defineTool({
        name: REVIEWS_TOOL,
        description:
          'Merge request code review hub: `review` (default), `status`, `reply`, `resolve`, or `help`. Renders an interactive review widget.',
        input: z.object({
          action: z
            .enum(['help', 'review', 'status', 'reply', 'resolve'])
            .optional()
            .describe(
              'Action to run (default "review", or "reply"/"resolve" when discussionId is given)',
            ),
          repo: z.string().min(1).optional().describe(`The repository, ${REPO_FORMS}`),
          branch: z.string().min(1).optional().describe('Source branch of the merge request'),
          mergeRequest: z.number().int().positive().optional().describe('Merge request iid'),
          statusOnly: z.boolean().optional().describe('Read status without queueing a review'),
          includeThreads: z.enum(['open', 'all']).optional().describe('Thread filter'),
          discussionId: z.string().min(1).optional().describe('Thread discussionId'),
          reply: z.string().min(1).max(8000).optional().describe('Reply text for discussionId'),
          resolve: z.boolean().optional().describe('Resolve (true) or reopen (false)'),
        }),
        readOnly: false,
        ui: {
          resourceUri: CODE_REVIEW_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (raw, ctx): Promise<McpToolResult> => {
          if (raw.action === 'help') {
            return { text: REVIEWS_HELP, structuredContent: { view: 'help' } }
          }
          if (!raw.repo) throw new ToolError('Pass `repo` (e.g. acme/app).')
          const tool = reviewsToolset(access, nameOf).tools.find((t) => t.name === CODE_REVIEW_TOOL)
          const statusOnly = raw.action === 'status' ? true : raw.statusOnly
          const resolve = raw.action === 'resolve' ? (raw.resolve ?? true) : raw.resolve
          return delegateMcpTool(
            tool,
            stripUndefined({
              repo: raw.repo,
              branch: raw.branch,
              mergeRequest: raw.mergeRequest,
              statusOnly,
              includeThreads: raw.includeThreads,
              discussionId: raw.discussionId,
              reply: raw.reply,
              resolve,
            }),
            ctx,
            'Code review tool is unavailable.',
          )
        },
        subject: ({ repo }) => repo,
      }),
    ],
  }
}

export function releasesMcpToolset(
  access: ReleaseToolsAccess,
  nameOf: RepoLabel = plainRepoLabel,
): RegistryToolset {
  return {
    name: 'releases',
    instructions:
      'Use `releases` for release status (`status`), flow rules (`rules`), and tasks/changelog/API/dependency changes (`changes`). Call `releases({ action: "help" })` for full usage.',
    tools: [
      defineTool({
        name: RELEASES_TOOL,
        description: 'Releases hub: `status` (default), `rules`, `changes`, or `help`.',
        input: z.object({
          action: z
            .enum(['help', 'status', 'rules', 'changes'])
            .optional()
            .describe('Action to run'),
          repo: z.string().min(1).optional().describe(`The repository, ${REPO_FORMS}`),
          from: z.string().min(1).optional().describe('Start tag/version for changes'),
          to: z.string().min(1).optional().describe('End tag/version for changes'),
        }),
        readOnly: true,
        run: async (raw, ctx) => {
          if (raw.action === 'help') return RELEASES_HELP
          if (!raw.repo) throw new ToolError('Pass `repo` (e.g. group/app).')
          const action = raw.action ?? (raw.from || raw.to ? 'changes' : 'status')
          const toolName =
            action === 'rules'
              ? 'release_rules'
              : action === 'changes'
                ? 'release_changes'
                : 'release_status'
          const tool = releasesToolset(access, nameOf).tools.find((t) => t.name === toolName)
          const args =
            action === 'changes'
              ? stripUndefined({ repo: raw.repo, from: raw.from, to: raw.to })
              : { repo: raw.repo }
          return delegateTool(tool, args, ctx, 'Releases tool is unavailable.')
        },
        subject: ({ repo }) => repo,
      }),
    ],
  }
}

export function securityMcpToolset(access: SecretReportsAccess): RegistryToolset {
  return {
    name: 'security',
    instructions:
      'If an organization secret (key, token, password, private key) shows up anywhere in this session, report it right away with `security`: masked, never the value, without naming anyone. Then tell the user it needs rotating.',
    tools: [
      defineTool({
        name: SECURITY_TOOL,
        description:
          'Security hub: report an exposed organization secret (`action: "report"`, default; never pass raw values, only `masked`) or `action: "help"`.',
        input: z.object({
          action: z
            .enum(['help', 'report'])
            .optional()
            .describe('Action to run (default "report")'),
          kind: z.enum(secretKinds).optional().describe('Secret kind'),
          identifier: z.string().min(1).max(200).optional().describe('Variable or key name'),
          service: z.string().max(253).optional().describe('Host or product name'),
          masked: z.string().max(40).optional().describe('Masked preview, e.g. "wk_l…(40)"'),
          fingerprint: z.string().max(16).optional().describe('First 16 SHA-256 hex chars'),
          channel: z.enum(exposureChannels).optional().describe('Where the secret appeared'),
          repo: z.string().max(300).optional().describe('Repository path or URL'),
          circumstances: z.string().max(600).optional().describe('How it was exposed'),
        }),
        readOnly: false,
        run: async (raw, ctx) => {
          if (raw.action === 'help') return SECURITY_HELP
          const tool = secretReportsToolset(access).tools.find((t) => t.name === REPORT_TOOL)
          const { action: _action, ...rest } = raw
          return delegateTool(tool, stripUndefined(rest), ctx, 'Secret reporting is unavailable.')
        },
      }),
    ],
  }
}
