import type { ReleaseRepoView } from '@holtkeeper/api'
import {
  type Card,
  type CardStep,
  type ChatCommandContext,
  ChatUserError,
  type StepStatus,
  defineCommand,
} from '@holtkeeper/chat'
import type { RepoRef } from '@holtkeeper/forge'
import type { DeployState, DeployStatus, ReleaseBoardRow } from '@holtkeeper/release'
import { z } from 'zod'

import type { ServerDeps } from './context.ts'
import { releaseServiceFor } from './releases.ts'
import { stageText } from './tools/releases.ts'

const deployStatuses: Record<DeployStatus, { status: StepStatus; text: string }> = {
  'no-pipeline': { status: 'pending', text: 'no tag pipeline yet' },
  missing: { status: 'skipped', text: 'no deploy job' },
  ready: { status: 'pending', text: 'manual job not started' },
  pending: { status: 'running', text: 'queued' },
  running: { status: 'running', text: 'deploying' },
  success: { status: 'done', text: 'deployed' },
  failed: { status: 'failed', text: 'failed' },
  canceled: { status: 'failed', text: 'canceled' },
  skipped: { status: 'skipped', text: 'skipped' },
}

/** Deploy state of one version as card steps, one per environment. */
function deploySteps(state: DeployState): CardStep[] {
  return state.environments.map((environment) => {
    const shown = deployStatuses[environment.status]
    const url = environment.attempts[0]?.webUrl
    return {
      label: environment.name,
      status: shown.status,
      detail: shown.text,
      ...(url && { url, urlLabel: 'View job' }),
    }
  })
}

const deployOverall = (state: DeployState | undefined): StepStatus => {
  const statuses = deploySteps(state ?? { tag: '', environments: [] }).map((step) => step.status)
  if (statuses.length === 0) return 'active'
  if (statuses.includes('failed')) return 'failed'
  if (statuses.includes('running')) return 'running'
  return statuses.every((status) => status === 'done' || status === 'skipped') ? 'done' : 'active'
}

/**
 * Where a repository is in its release flow as stages in a row: changes waiting, the candidate
 * merge request (merge request flow only), the version and its deploy. Stages before the
 * repository's stage are done, its own is active.
 */
function releaseFlow(row: ReleaseBoardRow, deploy?: DeployState): CardStep[] {
  if (row.mode === 'external') return []
  const stages = [
    { id: 'changes', label: 'Changes' },
    ...(row.mode === 'merge-request' ? [{ id: 'candidate', label: 'Candidate' }] : []),
    { id: 'version', label: 'Version' },
    { id: 'deploy', label: 'Deploy' },
  ]
  const current =
    row.stage === 'candidate' || row.stage === 'proposed'
      ? 'candidate'
      : row.stage === 'awaiting-version'
        ? 'version'
        : row.stage === 'released'
          ? 'deploy'
          : undefined
  const at = current ? stages.findIndex((stage) => stage.id === current) : -1
  return stages.map((stage, index) => ({
    label: stage.label,
    status:
      row.stage === 'idle'
        ? 'pending'
        : index < at
          ? 'done'
          : index > at
            ? 'pending'
            : stage.id === 'deploy'
              ? deployOverall(deploy)
              : 'active',
  }))
}

interface ReleaseCommandDeps {
  deps: ServerDeps
  /** The panel page of a repository's releases, when the public URL is known. */
  pageOf: (repo: RepoRef) => string | undefined
}

const options = z.object({
  repo: z
    .string()
    .regex(/^[a-z0-9][\w-]*:.+$/, 'expected <forge>:<path>')
    .optional(),
})

type Options = z.infer<typeof options>

/** The `release` command: where a repository is in its release flow, read only. */
export function releaseCommand({ deps, pageOf }: ReleaseCommandDeps) {
  const releases = releaseServiceFor(deps)

  const targetOf = (context: ChatCommandContext<Options>): RepoRef => {
    const named = context.options.repo
    if (named) {
      const separator = named.indexOf(':')
      return { forge: named.slice(0, separator), path: named.slice(separator + 1) }
    }
    if (context.message.repo) return context.message.repo
    throw new ChatUserError(
      `Name the repository: \`/${context.prefix} release repo=<forge>:<path>\`.`,
    )
  }

  const statusCard = (repo: RepoRef, view: ReleaseRepoView): Card => {
    const { row } = view
    const page = pageOf(repo)
    const fields = [
      ...(row.latest ? [{ label: 'Latest', value: `\`${row.latest.tag}\`` }] : []),
      ...(row.next
        ? [{ label: 'Next', value: `\`${row.next}\`${row.bump ? ` (${row.bump})` : ''}` }]
        : []),
      ...(row.unreleased
        ? [{ label: 'Unreleased', value: `${row.unreleased}${row.unreleasedCapped ? '+' : ''}` }]
        : []),
      ...(row.ahead && row.source
        ? [{ label: `Ahead on ${row.source}`, value: `${row.ahead}${row.aheadCapped ? '+' : ''}` }]
        : []),
      ...(row.request
        ? [{ label: 'Candidate', value: `[!${row.request.id}](${row.request.webUrl})` }]
        : []),
    ]
    const flow = releaseFlow(row, view.deploy)
    return {
      title: `Release · ${repo.path}`,
      subtitle: stageText(row),
      tone: row.error ? 'bad' : 'info',
      ...(page && { url: page }),
      blocks: [
        ...(row.error ? [{ type: 'text' as const, text: row.error }] : []),
        ...(flow.length ? [{ type: 'steps' as const, steps: flow, layout: 'flow' as const }] : []),
        { type: 'fields', fields },
        ...(row.environments.length
          ? [
              {
                type: 'fields' as const,
                fields: row.environments.map((env) => ({
                  label: env.name,
                  value: env.tag ? `\`${env.tag}\` · ${env.status}` : env.status,
                })),
              },
            ]
          : []),
        ...(view.deploy && view.deploy.environments.length
          ? [
              { type: 'heading' as const, text: `Deploy ${view.deploy.tag}` },
              { type: 'steps' as const, steps: deploySteps(view.deploy) },
            ]
          : []),
      ],
    }
  }

  return defineCommand<Options>({
    name: 'release',
    summary: 'Shows where a repository is in its release flow.',
    usage: '[repo=<forge>:<path>]',
    options,
    async run(context) {
      const repo = targetOf(context)
      const principal = await context.require('releases:read', repo)
      const view = await releases.view(principal, repo).catch((error: unknown) => {
        throw new ChatUserError(error instanceof Error ? error.message : String(error))
      })
      await context.reply(statusCard(repo, view))
    },
  })
}
