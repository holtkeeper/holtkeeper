import {
  type McpExtraContent,
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import type { QaSummaryView, QaTaskList, QaTaskView } from '@holtkeeper/api'
import {
  JIRA_ATTACHMENT_MAX_BYTES,
  JiraApiError,
  type JiraClient,
  type JiraIssueComment,
  type JiraRichIssue,
  type JiraRichIssueSummary,
  textToJiraDoc,
} from '@holtkeeper/issues-jira'
import { z } from 'zod'

import { type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'
import type { DiscoveredIssueChanges } from '../jira-qa/discovery.ts'
import type { ResolvedJiraCaller } from '../jira-qa/user-connection.ts'
import { JIRA_APP_URI } from '../mcp-apps/bridge.ts'
import { jiraAppResource } from '../mcp-apps/jira-app.ts'
import type { QaToolsAccess } from './qa.ts'

export const JIRA_TOOL = 'jira'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_TEXT_ATTACHMENT_CHARS = 24_000
const TASKS_MAX = 100

export interface JiraFigmaLinkView {
  url: string
  fileKey: string
  nodeId?: string
  title?: string
  fileName?: string
  nodeName?: string
  thumbnailUrl?: string
  previewDataUrl?: string
  connected: boolean
  accessRequired?: boolean
  requestMessage?: string
}

interface JiraCodeActivityView {
  repos: { repo: string; tracked: boolean; changes: number }[]
  changes: Array<{
    id: string
    repo: string
    kind: string
    title: string
    branch: string
    sourceBranch?: string
    at: string
    authors: string[]
    url?: string
    draft?: boolean
  }>
  unmergedBranches: Array<{
    repo: string
    branch: string
    sha: string
    author?: string
    committedAt?: string
    url?: string
  }>
  downstreamConsumers: Array<{
    package: string
    repo: string
    consumers: string[]
  }>
  qaSummary?: QaSummaryView
}

const JIRA_HELP = [
  '## `jira` — Jira, Code Changes, QA & Figma Hub',
  '',
  'Actions:',
  '- `search` — List issues (`assignee`: `"me"` default, `"any"`, or colleague email/name; `status`: `"open"`, `"testing"`, `"done"`, `"all"`, or exact status; `project`, `query`, `jql`, `limit`).',
  '- `get` — Read an issue (`key`) with description, fields, comments, attachments (pass `attachmentId` to view image/text), linked Figma previews (pass `figmaUrl` or `includeFigmaPreview: true` to inline PNGs), and Git repos/MRs/branches.',
  '- `changes` — Show all repositories (tracked & untracked), open/merged MRs, branches, merge dates, unmerged branches, downstream consumers, and stored QA notes for `key`.',
  '- `recent_activity` — List tasks with recent MRs/commits (`days`: `7 | 30 | 90`, optional `query`).',
  '- `create` — Create an issue (`project`, `summary`, optional `type`, `description`, `assignee`, `priority`, `labels`, `parentKey`, `fields`, `properties`).',
  '- `update` — Edit issue fields, assignee, labels, custom `fields`, or entity `properties`.',
  '- `transition` — Move an issue to target workflow `status`.',
  '- `comment` — Post a new comment (`comment`) or edit an existing one (`commentId`).',
  '- `attach` — Upload an attachment (`filename` + `contentText` or `contentBase64`).',
  '- `account` — Check status, connect (`accountAction: "connect"`, `email`, `token`), or disconnect (`accountAction: "disconnect"`) your personal Jira token.',
  '- `help` — Show this guide.',
  '',
  'Write actions require your personal Jira token; when missing, `jira` returns setup steps and an interactive onboarding card.',
].join('\n')

const isTextLikeMime = (mime: string, filename: string): boolean => {
  const lower = mime.toLowerCase()
  if (
    lower.startsWith('text/') ||
    lower.includes('json') ||
    lower.includes('xml') ||
    lower.includes('yaml') ||
    lower.includes('javascript') ||
    lower.includes('typescript')
  ) {
    return true
  }
  return /\.(?:txt|log|md|json|ya?ml|csv|xml|har|patch|diff|sql|ts|tsx|js|go|py|sh)$/iu.test(
    filename,
  )
}

const escapeJql = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const formatFieldVal = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value)

const kindLabel = (kind: string): string => {
  if (kind === 'merge-request') return 'merged MR'
  if (kind === 'open-merge-request') return 'open MR'
  if (kind === 'commit') return 'direct commit'
  if (kind === 'merge') return 'local merge'
  return kind
}

async function resolveAssigneeId(
  client: JiraClient,
  caller: ResolvedJiraCaller,
  rawAssignee: string | undefined,
): Promise<{ id: string | null; label: string } | undefined> {
  if (rawAssignee === undefined) return undefined
  const trimmed = rawAssignee.trim()
  if (!trimmed || trimmed.toLowerCase() === 'none' || trimmed.toLowerCase() === 'unassigned') {
    return { id: null, label: 'Unassigned' }
  }
  if (trimmed.toLowerCase() === 'me') {
    if (caller.me) return { id: caller.me.id, label: caller.me.displayName }
    const me = await client.currentUser()
    return { id: me.id, label: me.displayName }
  }
  const found = await client.searchUsers(trimmed, 5)
  if (!found.length) {
    throw new ToolError(
      `No Jira user matched "${trimmed}". Pass an email address, username or full display name, or "me" / "none".`,
    )
  }
  const lower = trimmed.toLowerCase()
  const exact =
    found.find(
      (u) =>
        u.email?.toLowerCase() === lower ||
        u.username?.toLowerCase() === lower ||
        u.displayName.toLowerCase() === lower ||
        u.id === trimmed,
    ) ?? found[0]!
  return { id: exact.id, label: exact.displayName }
}

function renderConnectPrompt(
  caller: ResolvedJiraCaller,
  reason: string,
  pendingCall?: { tool: string; args: Record<string, unknown> },
): McpToolResult {
  const isCloud = caller.flavor === 'cloud'
  const lines = [
    '## Personal Jira token required for write actions',
    '',
    reason,
    '',
    'Reading tasks and comments works through Holtkeeper’s technical account on active boards, while **creating, editing, assigning, transitioning, commenting and uploading attachments** run under your own Jira account.',
    '',
    `### How to connect (${isCloud ? 'Jira Cloud API token' : 'Jira Personal Access Token'})`,
    isCloud
      ? `1. Open Atlassian Account Security → API tokens: ${caller.tokenHelpUrl}\n2. Click **Create API token**, name it \`Holtkeeper MCP\` and copy the token.`
      : `1. Open your Jira Profile → Personal Access Tokens: ${caller.tokenHelpUrl}\n2. Click **Create token**, name it \`Holtkeeper MCP\` and copy the token.`,
    caller.accountSettingsUrl
      ? `3. Paste it into the interactive Jira card above, or open Holtkeeper **Account › Connect agents**: ${caller.accountSettingsUrl}`
      : '3. Paste it into the interactive Jira card above, or open Holtkeeper **Account › Connect agents → Personal Jira token**.',
  ]
  return {
    text: lines.join('\n'),
    structuredContent: {
      view: 'connect',
      authMode: caller.mode,
      reason,
      ...(pendingCall ? { pendingCall } : {}),
      auth: {
        siteUrl: caller.siteUrl,
        flavor: caller.flavor,
        tokenHelpUrl: caller.tokenHelpUrl,
        ...(caller.accountSettingsUrl ? { accountSettingsUrl: caller.accountSettingsUrl } : {}),
        ...(caller.defaultEmail ? { defaultEmail: caller.defaultEmail } : {}),
      },
    },
  }
}

function renderIssuesListMarkdown(
  heading: string,
  issues: readonly JiraRichIssueSummary[],
  scopeNote?: string,
): string {
  const lines = [`## ${heading} (${issues.length})`]
  if (scopeNote) lines.push(`_${scopeNote}_`)
  if (!issues.length) {
    lines.push('', 'No matching Jira issues.')
    return lines.join('\n')
  }
  lines.push('')
  for (const item of issues) {
    const meta = [
      item.status ? `[${item.status}]` : '',
      item.type,
      item.priority ? `priority: ${item.priority}` : '',
      item.assignee ? `assignee: ${item.assignee.displayName}` : 'unassigned',
      item.labels.length ? `labels: ${item.labels.join(', ')}` : '',
      item.updatedAt ? `updated ${item.updatedAt.slice(0, 10)}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(
      `- **${item.key}** ${item.title}${meta ? ` — ${meta}` : ''}${item.url ? ` (${item.url})` : ''}`,
    )
  }
  return lines.join('\n')
}

function renderRecentActivity(list: QaTaskList, query: string, nameOf: RepoLabel): string {
  const needle = query.trim().toLowerCase()
  const rows = list.tasks.filter(
    (task) =>
      !needle ||
      task.key.toLowerCase().includes(needle) ||
      task.title.toLowerCase().includes(needle) ||
      task.repos.some((repo) => repo.path.toLowerCase().includes(needle)),
  )
  const lines = [`## Recent task activity (last ${list.days} days, ${rows.length})`]
  if (list.repos.pending) {
    lines.push(
      `${list.repos.pending} of ${list.repos.listed} repositories are still being read; call again in a minute for the full list.`,
    )
  }
  if (!rows.length) lines.push('', needle ? 'No task matches.' : 'No task has changes.')
  for (const task of rows.slice(0, TASKS_MAX)) {
    const counts = [
      task.counts.merged ? `${task.counts.merged} merged` : '',
      task.counts.open ? `${task.counts.open} open` : '',
      task.counts.direct ? `${task.counts.direct} direct` : '',
    ]
      .filter(Boolean)
      .join(', ')
    lines.push(
      `- **${task.key}** ${task.title || '(no title)'}${task.issue?.status ? ` [${task.issue.status}]` : ''} — ${task.repos.map(nameOf).join(', ')} · ${counts} · last ${task.lastAt}${task.summary ? ` · test notes ${task.summary === 'stale' ? 'outdated' : 'current'}` : ''}`,
    )
  }
  if (rows.length > TASKS_MAX) {
    lines.push(`… and ${rows.length - TASKS_MAX} more; pass query to narrow.`)
  }
  return lines.join('\n')
}

function toCodeActivityView(
  discovered: DiscoveredIssueChanges | undefined,
  qaTask: QaTaskView | undefined,
  nameOf: RepoLabel,
): JiraCodeActivityView | undefined {
  const repoMap = new Map<string, { repo: string; tracked: boolean; changes: number }>()
  const changes: JiraCodeActivityView['changes'] = []
  const seenChangeIds = new Set<string>()

  if (discovered) {
    for (const r of discovered.repos) {
      const label = nameOf(r.repo)
      repoMap.set(label, { repo: label, tracked: r.tracked, changes: r.changes })
    }
    for (const c of discovered.changes) {
      const label = nameOf(c.repo)
      const dedup = `${label}:${c.id}:${c.kind}`
      if (seenChangeIds.has(dedup)) continue
      seenChangeIds.add(dedup)
      changes.push({
        id: c.id,
        repo: label,
        kind: c.kind,
        title: c.title,
        branch: c.branch,
        ...(c.mergeRequest?.sourceBranch ? { sourceBranch: c.mergeRequest.sourceBranch } : {}),
        at: c.at,
        authors: c.authors,
        ...(c.url ? { url: c.url } : {}),
        ...(c.mergeRequest?.draft ? { draft: true } : {}),
      })
    }
  }

  if (qaTask) {
    for (const c of qaTask.changes) {
      const label = nameOf(c.repo)
      const dedup = `${label}:${c.id}:${c.kind}`
      if (!seenChangeIds.has(dedup)) {
        seenChangeIds.add(dedup)
        changes.push({
          id: c.id,
          repo: label,
          kind: c.kind,
          title: c.title,
          branch: c.branch,
          ...(c.mergeRequest?.sourceBranch ? { sourceBranch: c.mergeRequest.sourceBranch } : {}),
          at: c.at,
          authors: c.authors,
          ...(c.url ? { url: c.url } : {}),
          ...(c.mergeRequest?.draft ? { draft: true } : {}),
        })
      }
      if (!repoMap.has(label)) {
        repoMap.set(label, { repo: label, tracked: true, changes: 1 })
      }
    }
  }

  const unmergedBranches = (discovered?.unmergedBranches ?? []).map((b) => ({
    repo: nameOf(b.repo),
    branch: b.branch,
    sha: b.sha,
    ...(b.author ? { author: b.author } : {}),
    ...(b.committedAt ? { committedAt: b.committedAt } : {}),
    ...(b.url ? { url: b.url } : {}),
  }))

  const downstreamConsumers = (discovered?.downstreamConsumers ?? []).map((d) => ({
    package: d.package,
    repo: d.repo,
    consumers: [...d.consumers],
  }))

  const qaSummary = qaTask?.summary
  if (
    !repoMap.size &&
    !changes.length &&
    !unmergedBranches.length &&
    !downstreamConsumers.length &&
    !qaSummary
  ) {
    return undefined
  }
  return {
    repos: [...repoMap.values()],
    changes: changes.toSorted((a, b) => b.at.localeCompare(a.at)),
    unmergedBranches,
    downstreamConsumers,
    ...(qaSummary ? { qaSummary } : {}),
  }
}

function renderCodeActivityMarkdown(activity: JiraCodeActivityView): string[] {
  const lines = ['', '### Code & Merge Requests']
  if (activity.repos.length) {
    lines.push(
      `Repositories (${activity.repos.length}): ${activity.repos.map((r) => `\`${r.repo}\` (${r.tracked ? 'tracked' : 'untracked'}, ${r.changes})`).join(', ')}`,
    )
  }
  for (const c of activity.changes.slice(0, 30)) {
    const branchPart = c.sourceBranch ? `${c.sourceBranch} → ${c.branch}` : c.branch
    lines.push(
      `- **${c.repo} ${c.id}** ${c.title} (${kindLabel(c.kind)}${c.draft ? ', draft' : ''}) · \`${branchPart}\` · ${c.at.slice(0, 16).replace('T', ' ')}${c.authors.length ? ` · ${c.authors.join(', ')}` : ''}${c.url ? ` · ${c.url}` : ''}`,
    )
  }
  if (activity.unmergedBranches.length) {
    lines.push('', `Unmerged branches (${activity.unmergedBranches.length}):`)
    for (const b of activity.unmergedBranches.slice(0, 15)) {
      lines.push(
        `- \`${b.repo}\` \`${b.branch}\` (${b.sha.slice(0, 8)}${b.author ? `, ${b.author}` : ''})${b.url ? ` · ${b.url}` : ''}`,
      )
    }
  }
  if (activity.downstreamConsumers.length) {
    lines.push('', 'Downstream package consumers:')
    for (const d of activity.downstreamConsumers.slice(0, 10)) {
      lines.push(`- \`${d.package}\` (${d.repo}) → ${d.consumers.join(', ')}`)
    }
  }
  if (activity.qaSummary) {
    const s = activity.qaSummary
    lines.push(
      '',
      `#### QA Test Notes (${s.at.slice(0, 10)}, by ${s.by.name}${s.stale ? ', outdated' : ''})`,
      s.sections.overview,
      `**Testing:** ${s.sections.verdict} — ${s.sections.verdictReason}`,
    )
  }
  return lines
}

function renderFigmaLinksMarkdown(links: readonly JiraFigmaLinkView[]): string[] {
  if (!links.length) return []
  const lines = ['', `### Figma designs (${links.length})`]
  for (const link of links) {
    const label = link.nodeName ?? link.fileName ?? link.title ?? link.fileKey
    const state = link.accessRequired
      ? ' [access required — open in Figma to request access]'
      : !link.connected
        ? ' [connect personal Figma token for previews]'
        : link.previewDataUrl
          ? ' [preview attached]'
          : ''
    lines.push(
      `- **${label}** (\`${link.fileKey}\`${link.nodeId ? ` node \`${link.nodeId}\`` : ''})${state} — ${link.url}`,
    )
  }
  return lines
}

function renderRichIssueMarkdown(
  issue: JiraRichIssue,
  comments: readonly JiraIssueComment[],
  options: {
    notice?: string
    attachmentNote?: string
    figmaLinks?: readonly JiraFigmaLinkView[]
    codeActivity?: JiraCodeActivityView
  } = {},
): string {
  const lines = [
    `## ${issue.key}: ${issue.title}`,
    [
      issue.type,
      issue.status ? `**${issue.status}**` : undefined,
      issue.priority ? `Priority: ${issue.priority}` : undefined,
      issue.assignee ? `Assignee: ${issue.assignee.displayName}` : 'Assignee: Unassigned',
      issue.reporter ? `Reporter: ${issue.reporter.displayName}` : undefined,
      issue.url,
    ]
      .filter(Boolean)
      .join(' · '),
  ]
  if (options.notice) lines.push('', `> ${options.notice}`)
  if (issue.labels.length) lines.push(`Labels: ${issue.labels.join(', ')}`)
  if (issue.components.length) lines.push(`Components: ${issue.components.join(', ')}`)
  if (issue.fixVersions.length) lines.push(`Fix versions: ${issue.fixVersions.join(', ')}`)
  if (issue.parent) {
    lines.push(
      `Parent: **${issue.parent.key}**${issue.parent.title ? ` ${issue.parent.title}` : ''}${issue.parent.status ? ` [${issue.parent.status}]` : ''}`,
    )
  }
  if (Object.keys(issue.customFields).length) {
    const pairs = Object.entries(issue.customFields).map(([k, v]) => `${k}: ${formatFieldVal(v)}`)
    lines.push(`Fields: ${pairs.join(' · ')}`)
  }
  if (Object.keys(issue.properties).length) {
    const pairs = Object.entries(issue.properties).map(([k, v]) => `${k}=${formatFieldVal(v)}`)
    lines.push(`Properties: ${pairs.join(' · ')}`)
  }
  if (issue.availableTransitions.length) {
    lines.push(
      `Available transitions: ${issue.availableTransitions.map((t) => t.toStatus).join(', ')}`,
    )
  }

  if (issue.description) {
    lines.push('', '### Description', issue.description)
  }

  if (options.figmaLinks?.length) lines.push(...renderFigmaLinksMarkdown(options.figmaLinks))
  if (options.codeActivity) lines.push(...renderCodeActivityMarkdown(options.codeActivity))

  if (issue.subtasks.length) {
    lines.push('', `### Subtasks (${issue.subtasks.length})`)
    for (const sub of issue.subtasks) {
      lines.push(`- **${sub.key}** ${sub.title}${sub.status ? ` [${sub.status}]` : ''}`)
    }
  }

  if (issue.links.length) {
    lines.push('', `### Linked issues (${issue.links.length})`)
    for (const link of issue.links) {
      lines.push(
        `- ${link.type} **${link.key}**${link.title ? ` ${link.title}` : ''}${link.status ? ` [${link.status}]` : ''}`,
      )
    }
  }

  if (issue.attachments.length) {
    lines.push(
      '',
      `### Attachments (${issue.attachments.length}) — pass \`attachmentId\` to inspect image or text content`,
    )
    for (const att of issue.attachments) {
      lines.push(
        `- \`${att.id}\` — **${att.filename}** (${att.mimeType}, ${formatSize(att.size)}${att.authorName ? `, by ${att.authorName}` : ''})`,
      )
    }
  }
  if (options.attachmentNote) lines.push('', options.attachmentNote)

  lines.push('', `### Comments (${comments.length})`)
  if (!comments.length) {
    lines.push('No comments yet.')
  } else {
    for (const c of comments) {
      lines.push(
        `- **${c.authorName}** (${c.createdAt} · id \`${c.id}\`):`,
        `  ${c.body.replaceAll('\n', '\n  ')}`,
      )
    }
  }
  return lines.join('\n')
}

export interface JiraToolsAccess {
  resolveCaller(): Promise<ResolvedJiraCaller | undefined>
  accountStatus(): Promise<Record<string, unknown>>
  connectAccount(input: { email?: string; token: string }): Promise<Record<string, unknown>>
  disconnectAccount(): Promise<Record<string, unknown>>
  qa?: QaToolsAccess
  discoverChanges?: (issueKey: string, issueCreatedAt?: string) => Promise<DiscoveredIssueChanges>
  resolveFigmaLinks?: (
    issueKey: string,
    texts: readonly string[],
    options?: { previewUrl?: string; includeImages?: boolean },
  ) => Promise<{ links: JiraFigmaLinkView[]; extraImages: McpExtraContent[] }>
  repoLabel?: RepoLabel
}

export function qaOnlyJiraToolsAccess(qa: QaToolsAccess, nameOf: RepoLabel): JiraToolsAccess {
  return {
    resolveCaller: async () => undefined,
    accountStatus: async () => ({ configured: false, connected: false, fallbackProjects: [] }),
    connectAccount: async () => {
      throw new ToolError('No Jira integration is configured in Holtkeeper.')
    },
    disconnectAccount: async () => {
      throw new ToolError('No Jira integration is configured in Holtkeeper.')
    },
    qa,
    repoLabel: nameOf,
  }
}

const mapJiraError = (error: unknown): never => {
  if (error instanceof ToolError) throw error
  if (error instanceof JiraApiError) throw new ToolError(error.message)
  throw error
}

export function jiraToolset(access: JiraToolsAccess): RegistryToolset {
  return {
    name: 'jira',
    instructions:
      'Use `jira` for tasks (`search`, `get`), code/MR/branch changes and QA notes (`changes`, `recent_activity`), Figma previews embedded in issues, mutations (`create`, `update`, `transition`, `comment`, `attach`), and personal token setup (`account`). Call `jira({ action: "help" })` for full usage.',
    resources: [jiraAppResource],
    tools: [
      defineTool({
        name: JIRA_TOOL,
        description:
          'Jira, code changes, QA notes & Figma-link hub: `search`, `get`, `changes`, `recent_activity`, `create`, `update`, `transition`, `comment`, `attach`, `account`, or `help`.',
        input: z.object({
          action: z
            .enum([
              'help',
              'get',
              'search',
              'changes',
              'recent_activity',
              'create',
              'update',
              'transition',
              'comment',
              'attach',
              'account',
            ])
            .optional()
            .describe('Action to run (auto-detected when omitted)'),
          key: z
            .string()
            .trim()
            .regex(/^[A-Za-z][A-Za-z0-9_]+-\d+$/u, { message: 'must be an issue key like ABC-123' })
            .optional()
            .describe('Issue key like ABC-123'),
          assignee: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('"me", "any", "none", or colleague email/username/name'),
          status: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Filter status for search, or target transition status for update'),
          project: z.string().trim().min(1).optional().describe('Jira project key like ABC'),
          query: z.string().trim().min(1).optional().describe('Text search filter'),
          jql: z.string().trim().min(1).optional().describe('Custom JQL clause for search'),
          days: z
            .union([z.literal(7), z.literal(30), z.literal(90)])
            .optional()
            .describe('Lookback period for recent_activity (default 30)'),
          limit: z.number().int().min(1).max(50).optional().describe('Max search results'),
          attachmentId: z.string().trim().min(1).optional().describe('Attachment id to inspect'),
          figmaUrl: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Specific Figma URL in this issue to render inline preview for'),
          includeFigmaPreview: z
            .boolean()
            .optional()
            .describe('Inline PNG previews for linked Figma designs'),
          includeChanges: z
            .boolean()
            .optional()
            .describe('Include code/MR/branch discovery on get (default true)'),
          type: z.string().trim().min(1).optional().describe('Issue type for create'),
          parentKey: z.string().trim().min(1).optional().describe('Parent/epic key for create'),
          summary: z.string().trim().min(1).max(255).optional().describe('Issue summary'),
          description: z.string().max(16_000).optional().describe('Issue description'),
          priority: z.string().trim().min(1).optional().describe('Priority name'),
          labels: z.array(z.string().trim().min(1)).max(30).optional().describe('Issue labels'),
          fields: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('Custom/system Jira fields'),
          properties: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('Jira issue entity properties'),
          comment: z.string().trim().min(1).max(12_000).optional().describe('Comment text'),
          commentId: z.string().trim().min(1).optional().describe('Existing comment id to edit'),
          filename: z.string().trim().min(1).max(200).optional().describe('Attachment filename'),
          mimeType: z.string().trim().min(1).optional().describe('Attachment MIME type'),
          contentText: z.string().max(2_000_000).optional().describe('UTF-8 attachment content'),
          contentBase64: z.string().max(6_000_000).optional().describe('Base64 attachment content'),
          accountAction: z
            .enum(['status', 'connect', 'disconnect'])
            .optional()
            .describe('Sub-action when action="account"'),
          email: z.string().trim().max(200).optional().describe('Atlassian email for account'),
          token: z.string().trim().max(2000).optional().describe('Personal Jira token for account'),
        }),
        readOnly: false,
        ui: {
          resourceUri: JIRA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (rawInput): Promise<McpToolResult> => {
          const nameOf: RepoLabel = access.repoLabel ?? plainRepoLabel

          if (rawInput.action === 'help') {
            return { text: JIRA_HELP, structuredContent: { view: 'help' } }
          }

          if (rawInput.action === 'account' || rawInput.accountAction || rawInput.token) {
            const sub = rawInput.accountAction ?? (rawInput.token ? 'connect' : 'status')
            if (sub === 'status') {
              const st = await access.accountStatus()
              return { text: 'Loaded Jira connection status.', structuredContent: st }
            }
            if (sub === 'disconnect') {
              const st = await access.disconnectAccount()
              return { text: 'Personal Jira token disconnected.', structuredContent: st }
            }
            if (!rawInput.token?.trim()) {
              throw new ToolError('Enter your Jira API token or personal access token.')
            }
            const st = await access.connectAccount({
              ...(rawInput.email ? { email: rawInput.email } : {}),
              token: rawInput.token,
            })
            return {
              text: 'Personal Jira token verified and saved.',
              structuredContent: st,
            }
          }

          if (rawInput.action === 'recent_activity') {
            if (!access.qa) {
              throw new ToolError('QA task activity is not available in this server configuration.')
            }
            const days = rawInput.days ?? 30
            const list = await access.qa.tasks({ days })
            return {
              text: renderRecentActivity(list, rawInput.query ?? '', nameOf),
              structuredContent: {
                view: 'recent_activity',
                days,
                query: rawInput.query ?? '',
                tasks: list.tasks.map((t) => ({
                  ...t,
                  repos: t.repos.map((r) => nameOf(r)),
                })),
                repos: list.repos,
                untracked: list.untracked,
              },
            }
          }

          if (rawInput.action === 'changes') {
            const targetKey = rawInput.key?.trim().toUpperCase()
            if (!targetKey) throw new ToolError('Pass `key` (e.g. ABC-123) for `changes`.')
            const [discovered, qaTask] = await Promise.all([
              access.discoverChanges?.(targetKey).catch(() => undefined) ??
                Promise.resolve(undefined),
              access.qa?.task(targetKey).catch(() => undefined) ?? Promise.resolve(undefined),
            ])
            const codeActivity = toCodeActivityView(discovered, qaTask, nameOf)
            if (!codeActivity) {
              throw new ToolError(
                `No merge requests, commits, or unmerged branches in accessible repositories name ${targetKey}.`,
              )
            }
            const lines = [
              `## Code & Merge Requests for ${targetKey}`,
              ...renderCodeActivityMarkdown(codeActivity),
            ]
            return {
              text: lines.join('\n'),
              structuredContent: {
                view: 'changes',
                key: targetKey,
                codeActivity,
              },
            }
          }

          const isCreate =
            rawInput.action === 'create' ||
            (!rawInput.key && Boolean(rawInput.project && rawInput.summary))
          const hasFieldEdits =
            rawInput.summary !== undefined ||
            rawInput.description !== undefined ||
            rawInput.assignee !== undefined ||
            rawInput.priority !== undefined ||
            rawInput.labels !== undefined ||
            rawInput.fields !== undefined ||
            rawInput.properties !== undefined
          const hasTransition =
            rawInput.action === 'transition' ||
            (rawInput.status !== undefined &&
              rawInput.action !== 'search' &&
              rawInput.key !== undefined)
          const hasComment = rawInput.comment !== undefined || rawInput.action === 'comment'
          const hasUpload =
            rawInput.action === 'attach' ||
            Boolean(
              rawInput.filename &&
              (rawInput.contentText !== undefined || rawInput.contentBase64 !== undefined),
            )
          const isWrite =
            isCreate ||
            rawInput.action === 'update' ||
            hasFieldEdits ||
            hasTransition ||
            hasComment ||
            hasUpload
          const isSearch =
            rawInput.action === 'search' || (!isWrite && rawInput.action !== 'get' && !rawInput.key)

          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
          }

          if (isSearch) {
            if (
              caller.mode === 'shared' &&
              (!caller.allowedProjects || !caller.allowedProjects.length)
            ) {
              return renderConnectPrompt(
                caller,
                'No active Jira boards with a project scope are enabled on the /jira page yet. Connect your personal Jira token to browse your assigned tasks across Jira.',
              )
            }

            const clauses: string[] = []
            if (caller.mode === 'shared' && caller.allowedProjects?.length) {
              clauses.push(
                `project in (${caller.allowedProjects.map((k) => `"${escapeJql(k)}"`).join(',')})`,
              )
            }
            if (rawInput.project) {
              const cleanProj = rawInput.project.trim().toUpperCase()
              if (
                caller.mode === 'shared' &&
                caller.allowedProjects &&
                !caller.allowedProjects.includes(cleanProj)
              ) {
                return renderConnectPrompt(
                  caller,
                  `Project ${cleanProj} is outside the active Holtkeeper boards (${caller.allowedProjects.join(', ')}). Connect your personal Jira token to access ${cleanProj} with your own Jira permissions.`,
                )
              }
              clauses.push(`project = "${escapeJql(cleanProj)}"`)
            }

            let heading = 'Jira tasks'
            const who = (rawInput.assignee ?? 'me').trim()
            if (who.toLowerCase() === 'me') {
              if (caller.mode === 'personal') {
                clauses.push('assignee = currentUser()')
                heading = `Tasks assigned to ${caller.me?.displayName ?? 'you'}`
              } else if (caller.me) {
                clauses.push(`assignee = "${escapeJql(caller.me.id)}"`)
                heading = `Tasks assigned to ${caller.me.displayName}`
              } else {
                return renderConnectPrompt(
                  caller,
                  'Holtkeeper could not match your account email/username to a Jira user automatically. Pass your Jira username/name in `assignee`, or connect your personal Jira token.',
                )
              }
            } else if (who.toLowerCase() !== 'any' && who.toLowerCase() !== 'all') {
              const resolved = await resolveAssigneeId(caller.client, caller, who).catch(
                mapJiraError,
              )
              if (resolved?.id) {
                clauses.push(`assignee = "${escapeJql(resolved.id)}"`)
                heading = `Tasks assigned to ${resolved.label}`
              } else {
                clauses.push('assignee is EMPTY')
                heading = 'Unassigned tasks'
              }
            }

            const status = (rawInput.status ?? 'open').trim()
            const stLower = status.toLowerCase()
            if (stLower === 'open') clauses.push('statusCategory != Done')
            else if (stLower === 'done') clauses.push('statusCategory = Done')
            else if (stLower === 'testing' || stLower === 'qa') {
              clauses.push('statusCategory = "In Progress"')
            } else if (stLower !== 'all') {
              clauses.push(`status = "${escapeJql(status)}"`)
            }

            if (rawInput.query) clauses.push(`text ~ "${escapeJql(rawInput.query)}"`)
            if (rawInput.jql) clauses.push(`(${rawInput.jql})`)

            const finalJql = `${clauses.length ? clauses.join(' AND ') : 'ORDER BY updated DESC'}${clauses.length ? ' ORDER BY updated DESC' : ''}`
            const issues = await caller.client
              .searchIssues(finalJql, { limit: rawInput.limit ?? 25 })
              .catch(mapJiraError)
            const scopeNote =
              caller.mode === 'personal'
                ? `Signed in as ${caller.me?.displayName ?? 'your Jira account'}`
                : `Read-only via active boards (${caller.allowedProjects?.join(', ')})`

            return {
              text: renderIssuesListMarkdown(heading, issues, scopeNote),
              structuredContent: {
                view: 'list',
                heading,
                scopeNote,
                authMode: caller.mode,
                ...(caller.me ? { me: caller.me } : {}),
                defaultProject:
                  rawInput.project?.trim().toUpperCase() ??
                  issues[0]?.projectKey ??
                  caller.allowedProjects?.[0] ??
                  '',
                auth: {
                  siteUrl: caller.siteUrl,
                  flavor: caller.flavor,
                  tokenHelpUrl: caller.tokenHelpUrl,
                  ...(caller.accountSettingsUrl
                    ? { accountSettingsUrl: caller.accountSettingsUrl }
                    : {}),
                  ...(caller.defaultEmail ? { defaultEmail: caller.defaultEmail } : {}),
                },
                issues,
              },
            }
          }

          if (isWrite && caller.mode !== 'personal') {
            return renderConnectPrompt(
              caller,
              `To ${isCreate ? 'create a new Jira issue' : `modify ${rawInput.key?.toUpperCase() ?? 'this Jira issue'}`}, connect your personal Jira token.`,
              { tool: JIRA_TOOL, args: rawInput },
            )
          }

          let targetKey = rawInput.key?.trim().toUpperCase()
          const notices: string[] = []

          if (isCreate) {
            if (!rawInput.project || !rawInput.summary) {
              throw new ToolError('Pass `project` (e.g. ABC) and `summary` to create a Jira issue.')
            }
            const resolvedAssignee = await resolveAssigneeId(
              caller.client,
              caller,
              rawInput.assignee,
            ).catch(mapJiraError)
            const created = await caller.client
              .createIssue({
                projectKey: rawInput.project,
                ...(rawInput.type ? { type: rawInput.type } : {}),
                summary: rawInput.summary,
                ...(rawInput.description !== undefined
                  ? { description: rawInput.description }
                  : {}),
                ...(resolvedAssignee !== undefined ? { assigneeId: resolvedAssignee.id } : {}),
                ...(rawInput.priority ? { priority: rawInput.priority } : {}),
                ...(rawInput.labels ? { labels: rawInput.labels } : {}),
                ...(rawInput.parentKey ? { parentKey: rawInput.parentKey } : {}),
                ...(rawInput.fields ? { fields: rawInput.fields } : {}),
                ...(rawInput.properties ? { properties: rawInput.properties } : {}),
              })
              .catch(mapJiraError)
            targetKey = created.key
            notices.push(`Created issue ${created.key}`)
          } else {
            if (!targetKey) {
              throw new ToolError(
                'Pass `key` (e.g. ABC-123), or pass `project` and `summary` to create an issue.',
              )
            }
            if (hasFieldEdits) {
              const resolvedAssignee = await resolveAssigneeId(
                caller.client,
                caller,
                rawInput.assignee,
              ).catch(mapJiraError)
              await caller.client
                .updateIssue(targetKey, {
                  ...(rawInput.summary !== undefined ? { summary: rawInput.summary } : {}),
                  ...(rawInput.description !== undefined
                    ? { description: rawInput.description || null }
                    : {}),
                  ...(resolvedAssignee !== undefined ? { assigneeId: resolvedAssignee.id } : {}),
                  ...(rawInput.priority !== undefined ? { priority: rawInput.priority } : {}),
                  ...(rawInput.labels !== undefined ? { labels: rawInput.labels } : {}),
                  ...(rawInput.fields ? { fields: rawInput.fields } : {}),
                  ...(rawInput.properties ? { properties: rawInput.properties } : {}),
                })
                .catch(mapJiraError)
              notices.push(
                `Updated ${targetKey}${resolvedAssignee ? ` (assignee: ${resolvedAssignee.label})` : ''}`,
              )
            }
          }

          if (hasTransition && targetKey) {
            if (!rawInput.status) throw new ToolError('Pass `status` to transition the issue.')
            const moved = await caller.client
              .transitionIssue(targetKey, rawInput.status)
              .catch(mapJiraError)
            notices.push(`Moved to ${moved.toStatus}`)
          }

          if (hasComment && targetKey) {
            if (!rawInput.comment) throw new ToolError('Pass `comment` text to post.')
            const doc = textToJiraDoc(rawInput.comment)
            if (rawInput.commentId) {
              await caller.client
                .updateComment(targetKey, rawInput.commentId, doc)
                .catch(mapJiraError)
              notices.push(`Updated comment ${rawInput.commentId}`)
            } else {
              const posted = await caller.client.postComment(targetKey, doc).catch(mapJiraError)
              notices.push(`Posted comment #${posted.id}`)
            }
          }

          if (hasUpload && targetKey) {
            if (!rawInput.filename) {
              throw new ToolError('Pass `filename` when uploading an attachment.')
            }
            const bytes =
              rawInput.contentBase64 !== undefined
                ? new Uint8Array(Buffer.from(rawInput.contentBase64, 'base64'))
                : rawInput.contentText !== undefined
                  ? new TextEncoder().encode(rawInput.contentText)
                  : undefined
            if (!bytes) {
              throw new ToolError(
                'Pass `contentText` or `contentBase64` when uploading an attachment.',
              )
            }
            if (bytes.byteLength > JIRA_ATTACHMENT_MAX_BYTES) {
              throw new ToolError(
                `Attachment exceeds ${formatSize(JIRA_ATTACHMENT_MAX_BYTES)} limit.`,
              )
            }
            const uploaded = await caller.client
              .uploadAttachment(targetKey, {
                filename: rawInput.filename,
                bytes,
                ...(rawInput.mimeType ? { mimeType: rawInput.mimeType } : {}),
              })
              .catch(mapJiraError)
            notices.push(`Uploaded attachment ${uploaded.filename} (#${uploaded.id})`)
          }

          if (!targetKey) throw new ToolError('Issue key is missing.')
          const [issue, comments] = await Promise.all([
            caller.client.richIssue(targetKey).catch(mapJiraError),
            caller.client.issueComments(targetKey, { limit: 50 }).catch(() => []),
          ])
          if (!issue) {
            if (caller.mode === 'shared') {
              const proj = targetKey.slice(0, targetKey.lastIndexOf('-'))
              if (!caller.allowedProjects?.includes(proj)) {
                return renderConnectPrompt(
                  caller,
                  `Issue ${targetKey} belongs to project ${proj}, which is outside active Holtkeeper boards (${caller.allowedProjects?.join(', ') || 'none'}). Connect your personal Jira token to read ${targetKey} with your own Jira permissions.`,
                )
              }
            }
            throw new ToolError(`Jira issue ${targetKey} was not found or is not accessible.`)
          }

          const extraContent: McpExtraContent[] = []
          let attachmentNote: string | undefined
          let attachmentPreview: Record<string, unknown> | undefined

          if (rawInput.attachmentId) {
            const downloaded = await caller.client
              .downloadAttachment(rawInput.attachmentId)
              .catch(mapJiraError)
            const cleanMime = downloaded.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
            if (IMAGE_MIMES.has(cleanMime) && downloaded.size <= MAX_INLINE_IMAGE_BYTES) {
              const base64 = Buffer.from(downloaded.bytes).toString('base64')
              extraContent.push({ type: 'image', data: base64, mimeType: cleanMime })
              attachmentNote = `Loaded image attachment **${downloaded.filename}** (${cleanMime}, ${formatSize(downloaded.size)}) as an inline image block.`
              attachmentPreview = {
                id: rawInput.attachmentId,
                filename: downloaded.filename,
                mimeType: cleanMime,
                imageDataUrl: `data:${cleanMime};base64,${base64}`,
              }
            } else if (isTextLikeMime(cleanMime, downloaded.filename)) {
              const decoded = new TextDecoder('utf-8', { fatal: false }).decode(downloaded.bytes)
              const excerpt =
                decoded.length > MAX_TEXT_ATTACHMENT_CHARS
                  ? `${decoded.slice(0, MAX_TEXT_ATTACHMENT_CHARS)}\n… [truncated at ${MAX_TEXT_ATTACHMENT_CHARS} chars]`
                  : decoded
              attachmentNote = `### Attachment \`${downloaded.filename}\` (${formatSize(downloaded.size)})\n\`\`\`\n${excerpt}\n\`\`\``
              attachmentPreview = {
                id: rawInput.attachmentId,
                filename: downloaded.filename,
                mimeType: cleanMime,
                textExcerpt: excerpt,
              }
            } else {
              attachmentNote = `Attachment **${downloaded.filename}** (${downloaded.mimeType}, ${formatSize(downloaded.size)}) is binary; open the issue in Jira to download it.`
            }
          }

          const figmaTexts = [issue.description ?? '', ...comments.map((c) => c.body)]
          const [figmaResolved, discovered, qaTask] = await Promise.all([
            access.resolveFigmaLinks
              ? access
                  .resolveFigmaLinks(targetKey, figmaTexts, {
                    ...(rawInput.figmaUrl ? { previewUrl: rawInput.figmaUrl } : {}),
                    ...(rawInput.includeFigmaPreview ? { includeImages: true } : {}),
                  })
                  .catch(() => ({ links: [], extraImages: [] }))
              : Promise.resolve({ links: [], extraImages: [] }),
            rawInput.includeChanges !== false && access.discoverChanges
              ? access.discoverChanges(targetKey).catch(() => undefined)
              : Promise.resolve(undefined),
            rawInput.includeChanges !== false && access.qa
              ? access.qa.task(targetKey).catch(() => undefined)
              : Promise.resolve(undefined),
          ])

          const codeActivity = toCodeActivityView(discovered, qaTask, nameOf)
          extraContent.push(...figmaResolved.extraImages)

          const notice = notices.length ? `${notices.join(' · ')}.` : undefined
          return {
            text: renderRichIssueMarkdown(issue, comments, {
              ...(notice ? { notice } : {}),
              ...(attachmentNote ? { attachmentNote } : {}),
              figmaLinks: figmaResolved.links,
              ...(codeActivity ? { codeActivity } : {}),
            }),
            ...(extraContent.length ? { extraContent } : {}),
            structuredContent: {
              view: 'issue',
              authMode: caller.mode,
              ...(caller.me ? { me: caller.me } : {}),
              auth: {
                siteUrl: caller.siteUrl,
                flavor: caller.flavor,
                tokenHelpUrl: caller.tokenHelpUrl,
                ...(caller.accountSettingsUrl
                  ? { accountSettingsUrl: caller.accountSettingsUrl }
                  : {}),
                ...(caller.defaultEmail ? { defaultEmail: caller.defaultEmail } : {}),
              },
              ...(notice ? { notice } : {}),
              ...(attachmentPreview ? { attachmentPreview } : {}),
              ...(figmaResolved.links.length ? { figmaLinks: figmaResolved.links } : {}),
              ...(codeActivity ? { codeActivity } : {}),
              issue,
              comments,
            },
          }
        },
        subject: ({ key, project, action }) =>
          key?.toUpperCase() ?? project?.toUpperCase() ?? action,
      }),
    ],
  }
}
