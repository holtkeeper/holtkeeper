import { z } from 'zod'

const proposalTaskSchema = z.object({
  key: z.string(),
  title: z.string().optional(),
  status: z.string().optional(),
  url: z.string().optional(),
})

const proposalItemSchema = z.object({
  repo: z.string(),
  sourceBranch: z.string().optional(),
  targetBranch: z.string().optional(),
  squash: z.boolean().optional(),
  autoMerge: z.boolean().optional(),
  currentVersion: z.string().optional(),
  bump: z.enum(['major', 'minor', 'patch']).optional(),
  nextVersion: z.string().optional(),
  tag: z.string().optional(),
  tagFormat: z.string().optional(),
  targetEnvironment: z.string().optional(),
  jobName: z.string().optional(),
  pipelineId: z.number().int().positive().optional(),
  jobIds: z.array(z.number().int().positive()).optional(),
  tasks: z.array(proposalTaskSchema).default([]),
  commitCount: z.number().optional(),
  summary: z.string().optional(),
})

const proposalSchema = z.object({
  id: z.string(),
  kind: z.enum(['create-release-mr', 'create-version-tag', 'trigger-deploy', 'retry-pipeline']),
  status: z.enum(['pending', 'executing', 'executed', 'canceled']),
  createdAt: z.string(),
  requestedBySlackId: z.string().optional(),
  requestedByName: z.string(),
  confirmedByName: z.string().optional(),
  items: z.array(proposalItemSchema),
  notablePatterns: z.array(z.string()).default([]),
  messageTs: z.string().optional(),
})

export type SlackReleaseProposal = z.infer<typeof proposalSchema>

export const threadStateSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        author: z.string().optional(),
        text: z.string(),
        at: z.string(),
      }),
    )
    .default([]),
  proposals: z.array(proposalSchema).default([]),
  skipNoteTs: z.string().optional(),
})

export type SlackThreadState = z.infer<typeof threadStateSchema>

export const bumpVersionBy = (
  current: string | undefined,
  bump: 'major' | 'minor' | 'patch',
): string => {
  const clean = (current ?? '0.0.0').replace(/^v/u, '')
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(clean)
  const major = Number(match?.[1] ?? 0)
  const minor = Number(match?.[2] ?? 0)
  const patch = Number(match?.[3] ?? 0)
  if (!current) return bump === 'major' ? '1.0.0' : bump === 'minor' ? '0.1.0' : '0.0.1'
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

const escapeMrkdwn = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const kindTitles: Record<SlackReleaseProposal['kind'], string> = {
  'create-release-mr': 'Confirm release merge request',
  'create-version-tag': 'Confirm version tag & rollout',
  'trigger-deploy': 'Confirm environment deploy',
  'retry-pipeline': 'Confirm pipeline retry',
}

export function renderProposalMessage(proposal: SlackReleaseProposal): {
  text: string
  blocks: Record<string, unknown>[]
} {
  const statusTag =
    proposal.status === 'executing'
      ? ' ⏳ In progress…'
      : proposal.status === 'executed'
        ? ' ✅ Executed'
        : proposal.status === 'canceled'
          ? ' ⛔ Canceled'
          : ''
  const title = `${kindTitles[proposal.kind]}${statusTag}`
  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: title.slice(0, 150) },
    },
  ]

  for (const item of proposal.items) {
    const repoLabel = item.repo.includes(':')
      ? item.repo.slice(item.repo.indexOf(':') + 1)
      : item.repo
    const lines: string[] = [`*${escapeMrkdwn(repoLabel)}*`]
    if (proposal.kind === 'create-release-mr') {
      lines.push(
        `• Branch: \`${escapeMrkdwn(item.sourceBranch ?? 'dev')}\` → \`${escapeMrkdwn(item.targetBranch ?? 'release')}\` · auto-merge ${item.autoMerge === false ? 'off' : 'on'} · squash ${item.squash ? 'on' : 'off'}`,
      )
      if (item.nextVersion) {
        lines.push(
          `• Next version hint: \`${escapeMrkdwn(item.currentVersion ?? 'none')}\` → \`${escapeMrkdwn(item.tag ?? item.nextVersion)}\` (*${item.bump ?? 'patch'}*)`,
        )
      }
    } else if (proposal.kind === 'create-version-tag') {
      lines.push(
        `• Tag: \`${escapeMrkdwn(item.tag ?? item.nextVersion ?? '')}\` on \`${escapeMrkdwn(item.targetBranch ?? 'release')}\` (*${item.bump ?? 'patch'}* from \`${escapeMrkdwn(item.currentVersion ?? 'none')}\`)`,
      )
      if (item.targetEnvironment) {
        lines.push(`• Auto-deploy after pipeline: *${escapeMrkdwn(item.targetEnvironment)}*`)
      }
    } else if (proposal.kind === 'retry-pipeline') {
      const refLabel = item.tag ?? item.targetBranch
      const pipeLabel = item.pipelineId ? `pipeline #${item.pipelineId}` : 'latest pipeline'
      lines.push(
        `• Retry failed jobs on ${pipeLabel}${refLabel ? ` (\`${escapeMrkdwn(refLabel)}\`)` : ''}${item.jobName ? ` · Job: \`${escapeMrkdwn(item.jobName)}\`` : ''}`,
      )
    } else {
      lines.push(
        `• Deploy target: *${escapeMrkdwn(item.targetEnvironment ?? item.jobName ?? 'environment')}*${item.tag ? ` (\`${escapeMrkdwn(item.tag)}\`)` : ''}`,
      )
    }
    if (item.commitCount !== undefined) {
      lines.push(`• Commits: ${item.commitCount}`)
    }
    if (item.tasks.length) {
      const taskText = item.tasks
        .slice(0, 8)
        .map((t) => (t.url ? `<${t.url}|${escapeMrkdwn(t.key)}>` : `\`${escapeMrkdwn(t.key)}\``))
        .join(', ')
      lines.push(
        `• Tasks: ${taskText}${item.tasks.length > 8 ? ` (+${item.tasks.length - 8} more)` : ''}`,
      )
    }
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: lines.join('\n').slice(0, 2900) },
    })
  }

  if (proposal.status === 'pending') {
    const buttons: Record<string, unknown>[] = [
      {
        type: 'button',
        style: 'primary',
        action_id: `slack_ops:approve:${proposal.id}`,
        text: { type: 'plain_text', text: 'Confirm' },
        value: proposal.id,
      },
    ]
    if (proposal.kind === 'create-version-tag') {
      for (const bump of ['patch', 'minor', 'major'] as const) {
        buttons.push({
          type: 'button',
          action_id: `slack_ops:bump:${proposal.id}:${bump}`,
          text: { type: 'plain_text', text: bump },
          value: bump,
        })
      }
    }
    buttons.push({
      type: 'button',
      style: 'danger',
      action_id: `slack_ops:cancel:${proposal.id}`,
      text: { type: 'plain_text', text: 'Cancel' },
      value: proposal.id,
    })
    blocks.push({ type: 'actions', elements: buttons })
  }

  const contextText =
    proposal.status === 'executing'
      ? `Running… confirmed by ${escapeMrkdwn(proposal.confirmedByName ?? proposal.requestedByName)}`
      : proposal.status === 'executed'
        ? `Confirmed by ${escapeMrkdwn(proposal.confirmedByName ?? proposal.requestedByName)}`
        : proposal.status === 'canceled'
          ? `Canceled · Requested by ${escapeMrkdwn(proposal.requestedByName)}`
          : `Requested by ${escapeMrkdwn(proposal.requestedByName)} · Reply in this thread to adjust or confirm`

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: contextText,
      },
    ],
  })

  const fallback = `${title}: ${proposal.items.map((i) => i.repo).join(', ')}`
  return { text: fallback, blocks }
}
