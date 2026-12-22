import {
  type RegistryTool,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import { z } from 'zod'

import { REPO_FORMS, type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'
import { type CommitConventionsAccess, commitsToolset } from './commits.ts'
import { specifierSubject } from './location.ts'
import { type PackageToolsContext, packagesToolset } from './packages.ts'
import { type ReleaseToolsAccess, releasesToolset } from './releases.ts'

const PACKAGE_SEARCH_TOOL = 'package_search'
const PACKAGE_INSPECT_TOOL = 'package_inspect'
const PACKAGE_CHANGES_TOOL = 'package_changes'
const COMMITS_TOOL = 'commits'
const RELEASES_TOOL = 'releases'

const INSPECT_ACTION_TOOL: Record<string, string> = {
  api: 'package_api',
  usage: 'package_usage',
  docs: 'package_docs',
  source: 'package_source',
  location: 'package_location',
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

const stripUndefined = (obj: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined))

export function packagesMcpToolset(context: PackageToolsContext): RegistryToolset {
  return {
    name: 'packages',
    instructions:
      'Use `package_search` to discover organization packages, symbols, and indexed libraries; `package_inspect` (requires `package`) for API, usages, docs, source, location, or dependency evaluation; `package_changes` (requires `package`) for version lists and upgrade diffs.',
    tools: [
      defineTool({
        name: PACKAGE_SEARCH_TOOL,
        description:
          'Search organization packages, exported symbols, and indexed third-party libraries.',
        input: z.object({
          query: z.string().min(1).optional().describe('Search query'),
          repo: z.string().optional().describe(`The repository, ${REPO_FORMS}`),
          kind: z.string().optional().describe('Symbol kind filter'),
          limit: z.number().int().min(1).max(100).optional().describe('Result limit'),
        }),
        readOnly: true,
        narrow: 'pass a narrower query, repo, or lower limit',
        run: async (raw, ctx) => {
          const tool = packagesToolset(context).tools.find((t) => t.name === 'find_packages')
          return delegateTool(tool, stripUndefined(raw), ctx, 'Package search is unavailable.')
        },
        subject: ({ repo, query }) => query ?? repo,
      }),

      defineTool({
        name: PACKAGE_INSPECT_TOOL,
        description:
          'Inspect a package or library: `mode` = "api" (default), "usage", "docs" (also supports cross-library search by `query` without `package`), "source", "location", or "evaluate".',
        input: z.object({
          package: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Package or module name (required except for cross-library mode="docs" search with query)',
            ),
          mode: z
            .enum(['api', 'usage', 'docs', 'source', 'location', 'evaluate'])
            .optional()
            .describe(
              'Inspection mode: "api" (default), "usage", "docs", "source", "location", or "evaluate"',
            ),
          query: z.string().min(1).optional().describe('Search query within docs/source/api'),
          symbol: z.string().min(1).optional().describe('Export/symbol name for api'),
          version: z.string().min(1).optional().describe('Package version'),
          path: z.string().min(1).optional().describe('File path for docs/source'),
          subpath: z.string().min(1).optional().describe('Package subpath export'),
          export: z.string().optional().describe('Export name for usage'),
          member: z.string().optional().describe('Member path for usage'),
          prop: z.string().optional().describe('JSX prop for usage'),
          kind: z.string().optional().describe('Symbol or usage kind filter'),
          issues: z.boolean().optional().describe('Search issues instead of docs'),
          code: z.boolean().optional().describe('Include usage code snippets'),
          ecosystem: z.enum(['npm', 'Go']).optional().describe('Package ecosystem'),
          repo: z.string().optional().describe(`The repository, ${REPO_FORMS}`),
          limit: z.number().int().min(1).max(100).optional().describe('Result limit'),
        }),
        readOnly: true,
        narrow: 'pass a narrower query, repo, or lower limit',
        run: async (raw, ctx) => {
          const mode =
            raw.mode ??
            (raw.export || raw.member || raw.prop || raw.code
              ? 'usage'
              : raw.issues || (!raw.package && raw.path)
                ? 'docs'
                : 'api')
          const targetName = INSPECT_ACTION_TOOL[mode]!
          const tool = packagesToolset(context).tools.find((t) => t.name === targetName)
          const { mode: _mode, ...rest } = raw
          return delegateTool(
            tool,
            stripUndefined(rest),
            ctx,
            `Mode "${mode}" is not available on this server (library docs indexing may be off).`,
          )
        },
        subject: ({ mode, package: name, query }) =>
          mode === 'location' && name ? specifierSubject(name) : (name ?? query),
      }),

      defineTool({
        name: PACKAGE_CHANGES_TOOL,
        description:
          'List versions or diff `from` → `to` for a package or library, including API diff, changelog notes, and affected usages.',
        input: z.object({
          package: z.string().min(1).describe('Package or module name'),
          from: z.string().min(1).optional().describe('Start version'),
          to: z.string().min(1).optional().describe('Target version'),
          include: z.array(z.string()).optional().describe('Parts to include'),
          ecosystem: z.enum(['npm', 'Go']).optional().describe('Package ecosystem'),
          repo: z.string().optional().describe(`The repository, ${REPO_FORMS}`),
        }),
        readOnly: true,
        narrow: 'pass specific from/to versions or narrower include list',
        run: async (raw, ctx) => {
          const tool = packagesToolset(context).tools.find((t) => t.name === 'package_changes')
          return delegateTool(tool, stripUndefined(raw), ctx, 'Package changes is unavailable.')
        },
        subject: ({ package: name }) => name,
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
      'Use `commits` to check commit messages, MR titles, or branch names against repository conventions, or inspect conventions without `message`/`branch`.',
    tools: [
      defineTool({
        name: COMMITS_TOOL,
        description:
          'Validate commit message, MR title, or branch name against repository push rules and history, or show conventions when only `repo` is passed.',
        input: z.object({
          repo: z.string().min(1).describe(`The repository, ${REPO_FORMS}`),
          message: z.string().min(1).optional().describe('Commit message or MR title'),
          branch: z.string().min(1).optional().describe('Branch name'),
        }),
        readOnly: true,
        run: async (raw, ctx) => {
          const tool = commitsToolset(access, nameOf).tools[0]
          return delegateTool(
            tool,
            stripUndefined(raw),
            ctx,
            'Commit conventions tool is unavailable.',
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
      'Use `releases` for release status (`status`), flow rules (`rules`), and tasks/changelog/API/dependency changes (`changes`).',
    tools: [
      defineTool({
        name: RELEASES_TOOL,
        description:
          'Show release status (default), flow rules, or changes between `from` and `to` tags for a repository.',
        input: z.object({
          repo: z.string().min(1).describe(`The repository, ${REPO_FORMS}`),
          action: z
            .enum(['status', 'rules', 'changes'])
            .optional()
            .describe('Action: "status" (default), "rules", or "changes"'),
          from: z.string().min(1).optional().describe('Start tag/version for changes'),
          to: z.string().min(1).optional().describe('End tag/version for changes'),
        }),
        readOnly: true,
        run: async (raw, ctx) => {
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
