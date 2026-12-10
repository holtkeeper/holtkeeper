import {
  type RegistryTool,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import type { ReleaseBoardRow, ReleaseRepoView } from '@holtkeeper/api'
import { breaksCallers } from '@holtkeeper/api-surface'
import { renderDependencyDiff } from '@holtkeeper/dep-diff'
import type { RepoRef } from '@holtkeeper/forge'
import type {
  EnvironmentSummary,
  ReleaseSettings,
  ReleaseStage,
  ReleaseTask,
} from '@holtkeeper/release'
import { z } from 'zod'

import { REPO_FORMS, type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'
import type { ReleaseChanges, ReleaseChangesWithDependencies } from '../releases.ts'

/** What the `releases` toolset reads, for one caller. */
export interface ReleaseToolsAccess {
  /** The repository named `forge:path` when the caller may read its releases; else `undefined`. */
  repoOf(value: string): RepoRef | undefined
  settings(repo: RepoRef): Promise<ReleaseSettings>
  status(repo: RepoRef): Promise<ReleaseRepoView>
  /** Changes of a range; with `dependencies` when the access reads them too. */
  changes(
    repo: RepoRef,
    range: { from?: string; to?: string },
  ): Promise<ReleaseChanges | ReleaseChangesWithDependencies>
}

const stageSentences: Record<ReleaseStage, string> = {
  candidate: 'Changes wait for a release candidate',
  proposed: 'The release candidate is open',
  'awaiting-version': 'Merged changes wait for a version',
  released: 'Released; nothing waits',
  idle: 'Nothing released yet',
  external: 'Released by another tool',
}

/**
 * Where a repository stands in a sentence, matching the Releases screen: a forge error, then a
 * failed deploy, then what waits for a release, then a deploy that is ready or running, else the
 * stage.
 */
function stageText(row: ReleaseBoardRow): string {
  if (row.error) return 'Could not read the forge'
  const env = (statuses: readonly string[]) =>
    row.environments.find((candidate) => statuses.includes(candidate.status))
  const failed = env(['failed'])
  if (failed) return `Deploy to ${failed.name} failed`
  if (row.stage === 'awaiting-version' || row.stage === 'proposed' || row.stage === 'candidate')
    return stageSentences[row.stage]
  const ready = env(['ready'])
  if (ready) return `Waiting for a manual deploy to ${ready.name}`
  const running = env(['running', 'pending'])
  if (running) return `Deploying to ${running.name}`
  return stageSentences[row.stage]
}

const repoArg = z.string().min(1).describe(`The repository, ${REPO_FORMS}`)

const noRepo = (repo: string) =>
  new ToolError(`No readable repository ${repo}; pass its path, e.g. group/app.`)

const modes: Record<ReleaseSettings['flow']['mode'], string> = {
  'merge-request': 'merge request flow',
  trunk: 'trunk flow',
  external: 'versions and deploys only',
}

/** The release flow of a repository in plain language. */
function renderReleaseRules(repo: string, settings: ReleaseSettings): string {
  const { flow, version, deploy } = settings
  const target = flow.target ?? 'the default branch'
  const lines = [
    `# How \`${repo}\` releases`,
    settings.enabled
      ? `Releases are on: ${modes[flow.mode]}.`
      : `Releases are off for this repository (${modes[flow.mode]} configured).`,
    flow.mode === 'merge-request'
      ? `- Changes land on \`${flow.source}\`; a release candidate merge request brings them into \`${target}\`, where versions are tagged.`
      : flow.mode === 'trunk'
        ? `- Changes land on \`${target}\` directly; versions are tagged there.`
        : '- Holtkeeper shows only the versions and their deploys.',
    `- Versions: ${version.scheme === 'semver' ? 'semantic versions' : 'calendar versions YYYY.MM.N (UTC)'}, tagged \`${version.tagFormat}\`${version.prerelease ? ', release candidates first (1.2.0-rc.1, rc.2, ...)' : ''}.`,
    ...(version.scheme === 'semver'
      ? [
          '- The bump comes from commit conventions: a breaking change (`feat!:` or a `BREAKING CHANGE:` footer) is major (minor while the major version is 0), `feat` is minor, anything else patch. Leading ticket keys such as `[ABC-1] feat: ...` are skipped.',
        ]
      : []),
    ...(settings.changelog.excludeTypes.length
      ? [
          `- Changelog leaves out ${settings.changelog.excludeTypes.map((type) => `\`${type}\``).join(', ')} commits.`,
        ]
      : []),
    deploy.environments.length
      ? `- Environments, in order: ${deploy.environments
          .map(
            (env) =>
              `\`${env.name}\`${env.job && env.job !== env.name ? ` (job \`${env.job}\`)` : ''}`,
          )
          .join(', ')}.`
      : '- No deploy environments are configured.',
  ]
  return lines.join('\n')
}

/** What runs on an environment, e.g. `staging v1.2.0 (success)`. */
const environmentText = (env: EnvironmentSummary) =>
  `${env.name} ${env.tag ?? 'nothing yet'} (${env.status})`

/** The release state of a repository. */
function renderReleaseStatus(repo: string, view: ReleaseRepoView): string {
  const { row } = view
  const plan = view.version ?? view.proposal
  const lines = [
    `# Release status of \`${repo}\``,
    `${stageText(row)}.${view.settings.enabled ? '' : ' Releases are off for this repository.'}`,
    ...(row.error ? [`Error: ${row.error}`] : []),
    `- Latest: ${row.latest ? `\`${row.latest.tag}\`${row.latest.date ? ` (${row.latest.date.slice(0, 10)})` : ''}` : 'none'}`,
    ...(row.next
      ? [
          `- Next: \`${row.next}\`${row.bump ? ` (${row.bump})` : ''}${plan?.suggested.reasons.length ? ` because ${plan.suggested.reasons.map((reason) => reason.because).join('; ')}` : ''}`,
        ]
      : []),
    `- Unreleased on ${row.target ?? 'the target'}: ${row.unreleased}${row.unreleasedCapped ? '+' : ''} commits`,
    ...(row.source && row.mode === 'merge-request'
      ? [`- Ahead on ${row.source}: ${row.ahead}${row.aheadCapped ? '+' : ''} commits`]
      : []),
    ...(row.request
      ? [`- Candidate: !${row.request.id} ${row.request.title} ${row.request.webUrl}`]
      : []),
    ...(row.environments.length
      ? [`- Environments: ${row.environments.map(environmentText).join(', ')}`]
      : []),
    ...(view.deploy?.environments.length
      ? [
          `- Deploy of ${view.deploy.tag}: ${view.deploy.environments.map((env) => `${env.name} ${env.status}`).join(', ')}`,
        ]
      : []),
  ]
  return lines.join('\n')
}

const taskLine = (task: ReleaseTask) => {
  const key = task.url ? `[${task.key}](${task.url})` : task.key
  const issue = task.issue
  if (!issue) return `- ${key} ${task.titles[0] ?? ''} (${task.commits} commits)`.trimEnd()
  const meta = [issue.type, issue.status].filter(Boolean).join(', ')
  return `- ${key} ${issue.title}${meta ? ` [${meta}]` : ''} (${task.commits} commits)`
}

const dependencySection = (changes: ReleaseChanges | ReleaseChangesWithDependencies) => {
  if (!('dependencies' in changes)) return []
  if (!changes.dependencies)
    return changes.dependenciesUnavailable
      ? ['## Dependencies', `Not read: ${changes.dependenciesUnavailable}.`]
      : []
  const rendered = renderDependencyDiff(changes.dependencies).trim()
  return ['## Dependencies', rendered || 'No dependency changes.']
}

const API_PACKAGES = 20

const publicApiSection = (changes: ReleaseChanges | ReleaseChangesWithDependencies) => {
  const api = 'publicApi' in changes ? changes.publicApi : undefined
  if (!api?.recorded) return []
  const lines = api.packages.slice(0, API_PACKAGES).map((pkg) => {
    const diff = pkg.diff
    const range = `${pkg.from ?? 'new'} → ${pkg.to ?? 'removed'}`
    if (!diff) return `- ${pkg.name} ${range}`
    const breaking = breaksCallers(diff) ? ', breaking' : ''
    return `- ${pkg.name} ${range}: ${diff.removed} removed, ${diff.changed} changed, ${diff.deprecated} deprecated, ${diff.added} added (calls for ${diff.required}${diff.bumped ? `, bumped ${diff.bumped}` : ''}${breaking})`
  })
  const more = api.packages.length - lines.length
  const missing = api.missing.length
    ? [
        `No api-surface record ${api.missing.some((item) => item.side === 'both') ? 'at either end' : `at the ${api.missing[0]?.side === 'to' ? 'end' : 'start'}`} for: ${api.missing.map((item) => item.name).join(', ')}.`,
      ]
    : []
  if (!lines.length && !missing.length)
    return ['## Public API', 'No export of the repository’s own packages changed.']
  return [
    '## Public API',
    [
      ...lines,
      ...(more > 0 ? [`…and ${more} more packages.`] : []),
      ...(lines.length
        ? [
            'Call package_changes with a package and both versions for the full diff and the uses it breaks.',
          ]
        : []),
      ...missing,
    ].join('\n'),
  ]
}

/** Tasks, the grouped changelog and, when read, the dependency changes of a range. */
function renderReleaseChanges(
  repo: string,
  changes: ReleaseChanges | ReleaseChangesWithDependencies,
): string {
  return [
    `# Changes of \`${repo}\`: ${changes.from ?? 'start'} → ${changes.to}${changes.unreleased ? ' (next release)' : ''}`,
    `${changes.commitCount}${changes.capped ? '+' : ''} commits, bump ${changes.bump}.${changes.compareUrl ? ` Compare: ${changes.compareUrl}` : ''}`,
    `## Tasks (${changes.tasks.length})`,
    changes.tasks.length
      ? changes.tasks.map(taskLine).join('\n')
      : 'No tracker keys in these commits.',
    '## Changelog',
    changes.changelog.trim() || 'No changes.',
    ...publicApiSection(changes),
    ...dependencySection(changes),
  ].join('\n\n')
}

/** What `release_rules` reads: a readable repository and its release settings. */
type ReleaseRulesAccess = Pick<ReleaseToolsAccess, 'repoOf' | 'settings'>

/**
 * How a repository the caller may read releases, from its release settings, as Markdown. Throws
 * a `ToolError` for a repository they may not read.
 */
async function releaseRules(
  access: ReleaseRulesAccess,
  repo: string,
  nameOf: RepoLabel,
): Promise<string> {
  const target = access.repoOf(repo)
  if (!target) throw noRepo(plainRepoLabel(repo))
  return renderReleaseRules(nameOf(target), await access.settings(target))
}

/** `release_rules` of the `releases` toolset: `releaseRules` as a tool. */
function releaseRulesTool(access: ReleaseRulesAccess, nameOf: RepoLabel): RegistryTool {
  return defineTool({
    name: 'release_rules',
    description:
      'How a repository releases, in plain language: branches, merge request or trunk flow, tag format and version scheme, how the bump is derived from commit conventions, and environments in order.',
    input: z.object({ repo: repoArg }),
    run: ({ repo }) => releaseRules(access, repo, nameOf),
    subject: ({ repo }) => repo,
  })
}

function readTools(access: ReleaseToolsAccess, nameOf: RepoLabel): RegistryTool[] {
  const repoOf = (value: string) => {
    const repo = access.repoOf(value)
    if (!repo) throw noRepo(plainRepoLabel(value))
    return repo
  }
  return [
    releaseRulesTool(access, nameOf),
    defineTool({
      name: 'release_status',
      description:
        'Where a repository is in its release flow: stage, latest version, suggested next version and why, unreleased commits, the release candidate merge request, the version on each environment and the deploy state per environment.',
      input: z.object({ repo: repoArg }),
      run: async ({ repo }) => {
        const target = repoOf(repo)
        return renderReleaseStatus(nameOf(target), await access.status(target))
      },
      subject: ({ repo }) => repo,
    }),
    defineTool({
      name: 'release_changes',
      description:
        'Tasks (tracker keys, with tracker titles and status when a tracker is connected), the grouped changelog, how the public API of the repository’s own packages changed (from api-surface records, when there are any) and the npm and Go dependency changes (direct and transitive) between two versions. Default range: the latest version → the target branch, which is the next release; with only `to`, the version before it → `to`.',
      input: z.object({
        repo: repoArg,
        from: z
          .string()
          .min(1)
          .optional()
          .describe('Exclusive start: a version or tag such as 1.4.0 or v1.4.0'),
        to: z
          .string()
          .min(1)
          .optional()
          .describe('End: a version or tag; default the target branch (unreleased changes)'),
      }),
      run: async ({ repo, from, to }) => {
        const target = repoOf(repo)
        return renderReleaseChanges(
          nameOf(target),
          await access.changes(target, {
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
          }),
        )
      },
      subject: ({ repo }) => repo,
    }),
  ]
}

/**
 * The `releases` toolset: `release_rules`, `release_status` and `release_changes` over the
 * repositories `access` lets the caller read, naming them by `nameOf`. Read only.
 */
export function releasesToolset(
  access: ReleaseToolsAccess,
  nameOf: RepoLabel = plainRepoLabel,
): RegistryToolset {
  return {
    name: 'releases',
    instructions:
      'Before releasing, call release_rules and release_status; release_changes lists tasks and the changelog between versions.',
    tools: readTools(access, nameOf),
  }
}
