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

const jiraDraftOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
})

const jiraDraftSchema = z.object({
  id: z.string(),
  status: z.enum(['pending', 'creating', 'created', 'canceled']),
  createdAt: z.string(),
  requestedBySlackId: z.string().optional(),
  requestedByName: z.string(),
  requestedByEmail: z.string().optional(),
  reporterMode: z.enum(['personal', 'bot-on-behalf']).default('bot-on-behalf'),
  reporterAccountId: z.string().optional(),
  reporterDisplayName: z.string().optional(),
  projectKey: z.string(),
  projectName: z.string().optional(),
  issueType: z.string().default('Bug'),
  priority: z.string().optional(),
  summary: z.string(),
  description: z.string(),
  assigneeId: z.string().optional(),
  assigneeName: z.string().optional(),
  parentKey: z.string().optional(),
  components: z.array(z.string()).default([]),
  labels: z.array(z.string()).default([]),
  customFields: z.record(z.string(), z.unknown()).default({}),
  missingRequiredFields: z.array(z.string()).default([]),
  availableProjects: z.array(jiraDraftOptionSchema).default([]),
  availableTypes: z.array(jiraDraftOptionSchema).default([]),
  availablePriorities: z.array(jiraDraftOptionSchema).default([]),
  slackPermalink: z.string().optional(),
  createdIssueKey: z.string().optional(),
  createdIssueUrl: z.string().optional(),
  error: z.string().optional(),
  messageTs: z.string().optional(),
})

export type SlackJiraIssueDraft = z.infer<typeof jiraDraftSchema>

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
  jiraDrafts: z.array(jiraDraftSchema).default([]),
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

const truncateOptionText = (value: string) => value.slice(0, 75)

const toSelectOptions = (
  items: readonly { value: string; label: string }[],
  limit: number,
  currentValue?: string,
) => {
  const seen = new Set<string>()
  const out: { text: { type: 'plain_text'; text: string }; value: string }[] = []
  const add = (value: string, label: string) => {
    if (!value || seen.has(value) || out.length >= limit) return
    seen.add(value)
    out.push({
      text: { type: 'plain_text', text: truncateOptionText(label || value) },
      value: value.slice(0, 75),
    })
  }
  if (currentValue) {
    const match = items.find((i) => i.value === currentValue)
    add(currentValue, match?.label ?? currentValue)
  }
  for (const item of items) add(item.value, item.label)
  return out
}

export function renderJiraDraftMessage(draft: SlackJiraIssueDraft): {
  text: string
  blocks: Record<string, unknown>[]
} {
  const statusTag =
    draft.status === 'creating'
      ? ' Creating…'
      : draft.status === 'created'
        ? ` Created ${draft.createdIssueKey ?? ''}`
        : draft.status === 'canceled'
          ? ' Canceled'
          : ''
  const title = `Draft Jira Issue${statusTag}`
  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: title.slice(0, 150) },
    },
  ]

  if (draft.status === 'created' && draft.createdIssueKey) {
    const link = draft.createdIssueUrl
      ? `<${draft.createdIssueUrl}|${escapeMrkdwn(draft.createdIssueKey)}>`
      : `*${escapeMrkdwn(draft.createdIssueKey)}*`
    const viaLine =
      draft.reporterMode === 'bot-on-behalf'
        ? `\nCreated via bot · Tagged requester: *${escapeMrkdwn(draft.reporterDisplayName ?? draft.requestedByName)}*`
        : ''
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `✅ Created ${link}: *${escapeMrkdwn(draft.summary)}*${viaLine}${draft.slackPermalink ? `\nSource: <${draft.slackPermalink}|Slack message>` : ''}`,
      },
    })
    return { text: `Created Jira issue ${draft.createdIssueKey}: ${draft.summary}`, blocks }
  }

  const projectLabel = draft.projectName
    ? `${draft.projectKey} (${draft.projectName})`
    : draft.projectKey
  const reporterLabel =
    draft.reporterMode === 'personal'
      ? `${draft.reporterDisplayName ?? draft.requestedByName} (personal token)`
      : `Bot · tags ${draft.reporterDisplayName ?? draft.requestedByName}${draft.requestedByEmail ? ` (${draft.requestedByEmail})` : ''}`

  blocks.push({
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: `*${escapeMrkdwn(draft.summary)}*`,
    },
    fields: [
      { type: 'mrkdwn', text: `*Project / Board*\n${escapeMrkdwn(projectLabel)}` },
      { type: 'mrkdwn', text: `*Type*\n${escapeMrkdwn(draft.issueType)}` },
      { type: 'mrkdwn', text: `*Priority*\n${escapeMrkdwn(draft.priority ?? 'Default')}` },
      { type: 'mrkdwn', text: `*Reporter*\n${escapeMrkdwn(reporterLabel)}` },
    ],
  })

  const metaLines: string[] = []
  if (draft.assigneeName) metaLines.push(`• *Assignee:* ${escapeMrkdwn(draft.assigneeName)}`)
  if (draft.parentKey) metaLines.push(`• *Parent / Epic:* \`${escapeMrkdwn(draft.parentKey)}\``)
  if (draft.components.length) {
    metaLines.push(`• *Components:* ${draft.components.map(escapeMrkdwn).join(', ')}`)
  }
  if (draft.labels.length) {
    metaLines.push(`• *Labels:* ${draft.labels.map((l) => `\`${escapeMrkdwn(l)}\``).join(' ')}`)
  }
  const customEntries = Object.entries(draft.customFields).slice(0, 6)
  if (customEntries.length) {
    metaLines.push(
      `• *Fields:* ${customEntries.map(([k, v]) => `${escapeMrkdwn(k)}: \`${escapeMrkdwn(String(v))}\``).join(' · ')}`,
    )
  }
  if (draft.slackPermalink) {
    metaLines.push(`• *Source:* <${draft.slackPermalink}|Slack message>`)
  }
  if (metaLines.length) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: metaLines.join('\n').slice(0, 2900) },
    })
  }

  const preview = draft.description.trim().slice(0, 900)
  if (preview) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `${escapeMrkdwn(preview)}${draft.description.length > 900 ? '…' : ''}`,
      },
    })
  }

  if (draft.missingRequiredFields.length && draft.status === 'pending') {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `⚠️ Missing required fields: ${draft.missingRequiredFields.map(escapeMrkdwn).join(', ')}`,
        },
      ],
    })
  }
  if (draft.error) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `⚠️ ${escapeMrkdwn(draft.error.slice(0, 300))}` }],
    })
  }

  if (draft.status === 'pending') {
    const selects: Record<string, unknown>[] = []
    if (draft.availableProjects.length > 1) {
      const options = toSelectOptions(draft.availableProjects, 25, draft.projectKey)
      selects.push({
        type: 'static_select',
        action_id: `slack_ops:jira_project:${draft.id}`,
        placeholder: { type: 'plain_text', text: 'Project' },
        initial_option: options[0],
        options,
      })
    }
    if (draft.availableTypes.length > 1) {
      const options = toSelectOptions(draft.availableTypes, 20, draft.issueType)
      selects.push({
        type: 'static_select',
        action_id: `slack_ops:jira_type:${draft.id}`,
        placeholder: { type: 'plain_text', text: 'Issue type' },
        initial_option: options[0],
        options,
      })
    }
    if (draft.availablePriorities.length > 1) {
      const options = toSelectOptions(draft.availablePriorities, 15, draft.priority)
      selects.push({
        type: 'static_select',
        action_id: `slack_ops:jira_priority:${draft.id}`,
        placeholder: { type: 'plain_text', text: 'Priority' },
        ...(draft.priority ? { initial_option: options[0] } : {}),
        options,
      })
    }
    if (selects.length) blocks.push({ type: 'actions', elements: selects })

    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          style: 'primary',
          action_id: `slack_ops:jira_create:${draft.id}`,
          text: { type: 'plain_text', text: 'Create Issue' },
          value: draft.id,
        },
        {
          type: 'button',
          style: 'danger',
          action_id: `slack_ops:jira_cancel:${draft.id}`,
          text: { type: 'plain_text', text: 'Cancel' },
          value: draft.id,
        },
      ],
    })
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text:
          draft.status === 'canceled'
            ? `Canceled · Requested by ${escapeMrkdwn(draft.requestedByName)}`
            : `Reply in this thread to edit fields or confirm creation · Requested by ${escapeMrkdwn(draft.requestedByName)}`,
      },
    ],
  })

  return { text: `${title}: [${draft.projectKey}] ${draft.summary}`, blocks }
}
