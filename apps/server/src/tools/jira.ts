import {
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import type { QaSummaryView, QaTaskList, QaTaskView } from '@holtkeeper/api'
import {
  JIRA_ATTACHMENT_MAX_BYTES,
  type JiraAttachment,
  JiraApiError,
  type JiraClient,
  type JiraIssueComment,
  type JiraRemoteLink,
  type JiraRichIssue,
  type JiraRichIssueSummary,
  type JiraTransitionIssueResult,
  type JiraUpdateIssueInput,
  isJiraScreenFieldError,
  textToJiraDoc,
} from '@holtkeeper/issues-jira'
import { z } from 'zod'

import { type RepoLabel, plainRepoLabel } from '../api-surface/repo-arg.ts'
import type { DiscoveredIssueChanges } from '../jira-qa/discovery.ts'
import type { ResolvedJiraCaller } from '../jira-qa/user-connection.ts'
import { JIRA_APP_URI } from '../mcp-apps/bridge.ts'
import { jiraAppResourceFor } from '../mcp-apps/jira-app.ts'
import type { QaToolsAccess } from './qa.ts'

const JIRA_READ_TOOL = 'jira_read'
export const JIRA_WRITE_TOOL = 'jira_write'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_TEXT_ATTACHMENT_CHARS = 24_000
const TASKS_MAX = 100
const FIGMA_ENRICH_TIMEOUT_MS = 6000
const CONFLUENCE_ENRICH_TIMEOUT_MS = 4500
const ATT_ENRICH_TIMEOUT_MS = 6500
const RELATED_ENRICH_TIMEOUT_MS = 4000
const DISCOVER_ENRICH_TIMEOUT_MS = 6000
const QA_ENRICH_TIMEOUT_MS = 4000
const CHANGES_ACTION_TIMEOUT_MS = 10_000

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface JiraFigmaLinkView {
  url: string
  fileKey: string
  nodeId?: string
  title?: string
  fileName?: string
  nodeName?: string
  thumbnailUrl?: string
  previewUrl?: string
  connected: boolean
  accessRequired?: boolean
  requestMessage?: string
}

export interface JiraConfluenceLinkView {
  url: string
  pageId?: string
  spaceKey?: string
  spaceName?: string
  title?: string
  anchor?: string
  excerpt?: string
  version?: number
  updatedAt?: string
  author?: string
  connected: boolean
  accessRequired?: boolean
}

export interface JiraEnrichedAttachment extends JiraAttachment {
  previewUrl?: string
  downloadUrl?: string
  visualDescription?: string
}

interface JiraRelatedContextView {
  parent?: {
    key: string
    title: string
    status?: string
    type?: string
    assignee?: string
    descriptionExcerpt?: string
    links?: Array<{ type: string; key: string; title?: string; status?: string }>
    url?: string
  }
  epicKey?: string
  relationKind?: 'siblings' | 'epic-children'
  epicIssues?: JiraRichIssueSummary[]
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

const fieldLabel = (field: { id: string; name: string }): string =>
  field.name === field.id ? field.id : `${field.name} [${field.id}]`

const fieldDisplayValue = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && 'displayName' in value ? value.displayName : value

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

function renderConnectPrompt(caller: ResolvedJiraCaller, reason: string): McpToolResult {
  const isCloud = caller.flavor === 'cloud'
  const lines = [
    '## Personal Jira token required',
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
      ? `3. Save it in Holtkeeper **Account › Connect agents**: ${caller.accountSettingsUrl}`
      : '3. Save it in Holtkeeper **Account › Connect agents → Personal Jira token**.',
    '4. Call this tool again (or click **Retry** on the card).',
  ]
  return {
    text: lines.join('\n'),
    structuredContent: {
      view: 'connect',
      authMode: caller.mode,
      reason,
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
        ? ' [connect personal Figma token in Account settings for previews]'
        : link.previewUrl
          ? ` [preview: ${link.previewUrl}]`
          : ''
    lines.push(
      `- **${label}** (\`${link.fileKey}\`${link.nodeId ? ` node \`${link.nodeId}\`` : ''})${state} — ${link.url}`,
    )
  }
  return lines
}

function renderConfluenceLinksMarkdown(links: readonly JiraConfluenceLinkView[]): string[] {
  if (!links.length) return []
  const lines = ['', `### Confluence pages (${links.length})`]
  for (const link of links) {
    const label = link.title ?? link.pageId ?? link.url
    const meta = [
      link.spaceKey ? `space \`${link.spaceKey}\`` : '',
      link.anchor ? `#${link.anchor}` : '',
      link.version ? `v${link.version}` : '',
      link.updatedAt ? link.updatedAt.slice(0, 10) : '',
      link.accessRequired ? 'access required' : !link.connected ? 'connect Atlassian token' : '',
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`- **${label}**${meta ? ` (${meta})` : ''} — ${link.url}`)
    if (link.excerpt) lines.push(`  ${link.excerpt}`)
  }
  return lines
}

function renderRelatedContextMarkdown(related: JiraRelatedContextView): string[] {
  const lines: string[] = []
  if (related.parent) {
    const p = related.parent
    lines.push('', `### Parent context (${p.key}: ${p.title}${p.status ? ` [${p.status}]` : ''})`)
    const meta = [p.type, p.assignee ? `assignee: ${p.assignee}` : undefined, p.url]
      .filter(Boolean)
      .join(' · ')
    if (meta) lines.push(meta)
    if (p.descriptionExcerpt) lines.push(p.descriptionExcerpt)
    if (p.links?.length) {
      lines.push(
        `Parent links: ${p.links
          .slice(0, 10)
          .map(
            (l) =>
              `${l.type} **${l.key}**${l.title ? ` (${l.title})` : ''}${l.status ? ` [${l.status}]` : ''}`,
          )
          .join('; ')}`,
      )
    }
  }
  if (related.epicIssues?.length) {
    const heading =
      related.relationKind === 'epic-children'
        ? `Epic children (${related.epicIssues.length})`
        : `Sibling tasks in ${related.epicKey ?? 'parent'} (${related.epicIssues.length})`
    lines.push('', `### ${heading}`)
    for (const item of related.epicIssues.slice(0, 15)) {
      lines.push(
        `- **${item.key}** ${item.title}${item.status ? ` [${item.status}]` : ''}${item.assignee ? ` · ${item.assignee.displayName}` : ''}`,
      )
    }
  }
  return lines
}

function renderRichIssueMarkdown(
  issue: JiraRichIssue & { attachments: readonly JiraEnrichedAttachment[] },
  comments: readonly JiraIssueComment[],
  options: {
    notice?: string
    attachmentNote?: string
    figmaLinks?: readonly JiraFigmaLinkView[]
    confluenceLinks?: readonly JiraConfluenceLinkView[]
    codeActivity?: JiraCodeActivityView
    relatedContext?: JiraRelatedContextView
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
  const fieldDefs = issue.customFieldDefs ?? []
  const describedNames = new Set(fieldDefs.filter((f) => f.value !== null).map((f) => f.name))
  const filledFields = [
    ...fieldDefs.flatMap((f) =>
      f.value === null ? [] : [`${fieldLabel(f)}: ${formatFieldVal(fieldDisplayValue(f.value))}`],
    ),
    ...Object.entries(issue.customFields)
      .filter(([name]) => !describedNames.has(name))
      .map(([name, v]) => {
        const id = issue.customFieldIds?.[name]
        return `${id ? fieldLabel({ id, name }) : name}: ${formatFieldVal(v)}`
      }),
    ...fieldDefs
      .filter((f) => f.unreadable && issue.customFieldIds?.[f.name] !== f.id)
      .map((f) => `${fieldLabel(f)}: (has a value that cannot be shown)`),
  ]
  if (filledFields.length) lines.push(`Fields: ${filledFields.join(' · ')}`)
  const emptyEditableFields = fieldDefs.filter(
    (f) => f.editable && f.value === null && !f.unreadable,
  )
  if (emptyEditableFields.length) {
    lines.push(`Empty editable fields: ${emptyEditableFields.map(fieldLabel).join(', ')}`)
  }
  if (Object.keys(issue.properties).length) {
    const pairs = Object.entries(issue.properties).map(([k, v]) => `${k}=${formatFieldVal(v)}`)
    lines.push(`Properties: ${pairs.join(' · ')}`)
  }
  if (issue.availableTransitions.length) {
    const transitionLabels = issue.availableTransitions.map((t) => {
      const req = (t.fields ?? []).filter((f) => f.required).map(fieldLabel)
      return req.length ? `${t.toStatus} (requires: ${req.join(', ')})` : t.toStatus
    })
    lines.push(`Available transitions: ${transitionLabels.join(', ')}`)
  }

  if (issue.description) {
    lines.push('', '### Description', issue.description)
  }

  if (options.relatedContext) {
    lines.push(...renderRelatedContextMarkdown(options.relatedContext))
  }

  if (options.confluenceLinks?.length) {
    lines.push(...renderConfluenceLinksMarkdown(options.confluenceLinks))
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
        `- ${link.type} **${link.key}**${link.title ? ` ${link.title}` : ''}${link.status ? ` [${link.status}]` : ''}${link.id ? ` (link \`${link.id}\`)` : ''}`,
      )
    }
  }

  if (issue.attachments.length) {
    lines.push(
      '',
      `### Attachments (${issue.attachments.length}) — pass \`attachmentId\` to inspect image or text content`,
    )
    for (const att of issue.attachments) {
      const linkPart = att.previewUrl
        ? ` · preview: ${att.previewUrl}`
        : att.downloadUrl
          ? ` · download: ${att.downloadUrl}`
          : ''
      lines.push(
        `- \`${att.id}\` — **${att.filename}** (${att.mimeType}, ${formatSize(att.size)}${att.authorName ? `, by ${att.authorName}` : ''})${linkPart}`,
      )
      if (att.visualDescription) {
        lines.push(`  ${att.visualDescription.replaceAll('\n', '\n  ')}`)
      }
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
  publicUrl?: string
  resolveCaller(): Promise<ResolvedJiraCaller | undefined>
  qa?: QaToolsAccess
  stageBytes?: (input: {
    bytes: Uint8Array
    filename: string
    mimeType: string
  }) => Promise<{ previewUrl?: string; downloadUrl?: string }>
  discoverChanges?: (issueKey: string, issueCreatedAt?: string) => Promise<DiscoveredIssueChanges>
  resolveFigmaLinks?: (
    issueKey: string,
    texts: readonly string[],
    options?: { includeImages?: boolean },
  ) => Promise<{ links: JiraFigmaLinkView[] }>
  resolveConfluenceLinks?: (
    issueKey: string,
    texts: readonly string[],
    remoteLinks?: readonly JiraRemoteLink[],
  ) => Promise<JiraConfluenceLinkView[]>
  prepareAttachments?: (
    caller: ResolvedJiraCaller,
    attachments: readonly JiraAttachment[],
    options?: { describeImages?: boolean; issueKey?: string; issueTitle?: string },
  ) => Promise<JiraEnrichedAttachment[]>
  describeAttachmentImage?: (input: {
    bytes: Uint8Array
    mimeType: string
    label?: string
    context?: string
    timeoutMs?: number
  }) => Promise<string | undefined>
  repoLabel?: RepoLabel
}

export function qaOnlyJiraToolsAccess(qa: QaToolsAccess, nameOf: RepoLabel): JiraToolsAccess {
  return {
    resolveCaller: async () => undefined,
    qa,
    repoLabel: nameOf,
  }
}

const mapJiraError = (error: unknown): never => {
  if (error instanceof ToolError) throw error
  if (error instanceof JiraApiError) throw new ToolError(error.message)
  throw error
}

const jiraErrorText = (error: unknown): string =>
  error instanceof JiraApiError ? error.message : 'unexpected error'

const moveFailure = (error: JiraApiError): string =>
  error.status === 0 || error.status >= 500
    ? `the result of the status change is unknown, check it with jira_read. ${error.message}`
    : `the status was not changed. ${error.message}`

const movedLabel = (moved: JiraTransitionIssueResult): string =>
  moved.alreadyInStatus ? `Already in ${moved.toStatus}` : `Moved to ${moved.toStatus}`

const BASE_FIELD_IDS: Record<string, string> = {
  summary: 'summary',
  description: 'description',
  assigneeId: 'assignee',
  priority: 'priority',
  labels: 'labels',
  parentKey: 'parent',
}

async function updateAndTransition(
  client: JiraClient,
  key: string,
  status: string,
  baseUpdate: JiraUpdateIssueInput,
  fullUpdate: JiraUpdateIssueInput,
  updatedLabel: string,
): Promise<string[]> {
  const baseFields = Object.fromEntries(
    Object.entries(baseUpdate).map(([name, value]) => [BASE_FIELD_IDS[name] ?? name, value]),
  )
  const fields = fullUpdate.fields ?? {}
  let updateErr: unknown
  try {
    await client.updateIssue(key, fullUpdate)
  } catch (error) {
    updateErr = error
  }

  if (updateErr === undefined) {
    const screenFields = { ...baseFields, ...fields }
    const moved = await client
      .transitionIssue(key, status)
      .catch((error: unknown) =>
        Object.keys(screenFields).length && error instanceof JiraApiError && error.status === 400
          ? client.transitionIssue(key, status, {
              fields: screenFields,
              deferScreenRejectedFields: true,
            })
          : Promise.reject(error),
      )
      .catch((error: unknown) => {
        if (!(error instanceof JiraApiError)) throw error
        throw new ToolError(`${key} was updated, but ${moveFailure(error)}`)
      })
    return [updatedLabel, movedLabel(moved)]
  }

  if (!isJiraScreenFieldError(updateErr)) return mapJiraError(updateErr)
  const rejectedIds = new Set(Object.keys(updateErr.fieldErrors ?? {}))
  const rejectedKeys = new Set(updateErr.rejectedFieldKeys)
  const isRejectedBase = (name: string): boolean => rejectedIds.has(BASE_FIELD_IDS[name] ?? name)
  const deferredBase = Object.entries(baseFields).filter(([id]) => rejectedIds.has(id))
  const deferAll = rejectedKeys.size === 0 && deferredBase.length === 0
  const isRejectedField = (name: string): boolean => deferAll || rejectedKeys.has(name)
  const deferredFields = Object.entries(fields).filter(([name]) => isRejectedField(name))
  const preFields = Object.entries(fields).filter(([name]) => !isRejectedField(name))
  const preUpdate: JiraUpdateIssueInput = {
    ...Object.fromEntries(Object.entries(baseUpdate).filter(([name]) => !isRejectedBase(name))),
    ...(preFields.length ? { fields: Object.fromEntries(preFields) } : {}),
    ...(fullUpdate.properties ? { properties: fullUpdate.properties } : {}),
  }
  const options = {
    fields: Object.fromEntries([...deferredBase, ...deferredFields]),
    deferScreenRejectedFields: true,
  }

  const plan = await client
    .transitionIssue(key, status, { ...options, dryRun: true })
    .catch(mapJiraError)
  if (plan.alreadyInStatus) return mapJiraError(updateErr)

  const saved = Object.keys(preUpdate).length > 0
  if (saved) await client.updateIssue(key, preUpdate).catch(mapJiraError)
  const moved = await client.transitionIssue(key, status, options).catch((error: unknown) => {
    if (!saved || !(error instanceof JiraApiError)) return mapJiraError(error)
    throw new ToolError(`${key} was partly updated, but ${moveFailure(error)}`)
  })

  const late = moved.deferredFields
  if (!late) return [updatedLabel, movedLabel(moved)]
  return client.updateIssue(key, { fields: late }).then(
    () => [updatedLabel, movedLabel(moved)],
    (error: unknown) => [
      movedLabel(moved),
      `NOT saved: ${Object.keys(late).join(', ')} (${jiraErrorText(error)})`,
    ],
  )
}

async function resolveRelatedContext(
  caller: ResolvedJiraCaller,
  issue: JiraRichIssue,
): Promise<JiraRelatedContextView | undefined> {
  const fetchChildren = async (epicKey: string): Promise<JiraRichIssueSummary[]> => {
    const clean = escapeJql(epicKey)
    let found = await caller.client
      .searchIssues(`parent = "${clean}" ORDER BY updated DESC`, { limit: 20 })
      .catch(() => [])
    if (!found.length) {
      found = await caller.client
        .searchIssues(`"Epic Link" = "${clean}" ORDER BY updated DESC`, { limit: 20 })
        .catch(() => [])
    }
    return found
  }

  if (issue.parent?.key) {
    const parentKey = issue.parent.key
    const [parentFull, siblingsRaw] = await Promise.all([
      caller.client.richIssue(parentKey).catch(() => undefined),
      fetchChildren(parentKey),
    ])
    const siblings = siblingsRaw.filter((s) => s.key !== issue.key).slice(0, 15)
    const parentDesc = parentFull?.description?.trim()
    const parent = parentFull
      ? {
          key: parentFull.key,
          title: parentFull.title,
          ...(parentFull.status ? { status: parentFull.status } : {}),
          ...(parentFull.type ? { type: parentFull.type } : {}),
          ...(parentFull.assignee ? { assignee: parentFull.assignee.displayName } : {}),
          ...(parentDesc ? { descriptionExcerpt: parentDesc.slice(0, 700) } : {}),
          ...(parentFull.links.length
            ? {
                links: parentFull.links.slice(0, 12).map((l) => ({
                  type: l.type,
                  key: l.key,
                  ...(l.title ? { title: l.title } : {}),
                  ...(l.status ? { status: l.status } : {}),
                })),
              }
            : {}),
          ...(parentFull.url ? { url: parentFull.url } : {}),
        }
      : {
          key: issue.parent.key,
          title: issue.parent.title ?? issue.parent.key,
          ...(issue.parent.status ? { status: issue.parent.status } : {}),
        }
    if (!parentFull && !siblings.length) return undefined
    return {
      parent,
      epicKey: parentKey,
      relationKind: 'siblings',
      ...(siblings.length ? { epicIssues: siblings } : {}),
    }
  }

  if (issue.type?.toLowerCase() === 'epic') {
    const children = await fetchChildren(issue.key)
    if (!children.length) return undefined
    return {
      epicKey: issue.key,
      relationKind: 'epic-children',
      epicIssues: children.slice(0, 20),
    }
  }

  return undefined
}

async function buildIssueResult(
  access: JiraToolsAccess,
  caller: ResolvedJiraCaller,
  targetKey: string,
  nameOf: RepoLabel,
  options: {
    notices?: string[]
    attachmentId?: string
    includeChanges?: boolean
    describeImages?: boolean
  } = {},
): Promise<McpToolResult> {
  const [issue, comments, remoteLinks, linkTypes] = await Promise.all([
    caller.client.richIssue(targetKey).catch(mapJiraError),
    caller.client.issueComments(targetKey, { limit: 50 }).catch(() => []),
    caller.client.issueRemoteLinks(targetKey).catch(() => []),
    caller.client.listIssueLinkTypes().catch(() => []),
  ])
  if (!issue) {
    if (caller.mode === 'shared') {
      const proj = targetKey.slice(0, targetKey.lastIndexOf('-'))
      if (!caller.allowedProjects?.includes(proj)) {
        return renderConnectPrompt(
          caller,
          `Issue ${targetKey} belongs to project ${proj}, which is outside active Holtkeeper boards (${caller.allowedProjects?.join(', ') || 'none'}). Connect your personal Jira token in Account settings to read ${targetKey}.`,
        )
      }
    }
    throw new ToolError(`Jira issue ${targetKey} was not found or is not accessible.`)
  }

  let attachmentNote: string | undefined
  let attachmentPreview: Record<string, unknown> | undefined

  if (options.attachmentId) {
    const downloaded = await caller.client
      .downloadAttachment(options.attachmentId)
      .catch(mapJiraError)
    const cleanMime = downloaded.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
    if (IMAGE_MIMES.has(cleanMime) && downloaded.size <= MAX_INLINE_IMAGE_BYTES) {
      const [staged, visualDescription] = await Promise.all([
        access.stageBytes
          ? access
              .stageBytes({
                bytes: downloaded.bytes,
                filename: downloaded.filename,
                mimeType: cleanMime,
              })
              .catch(() => undefined)
          : Promise.resolve(undefined),
        options.describeImages !== false && access.describeAttachmentImage
          ? access
              .describeAttachmentImage({
                bytes: downloaded.bytes,
                mimeType: cleanMime,
                label: downloaded.filename,
                context: `${issue.key} ${issue.title}`.trim(),
                timeoutMs: 8000,
              })
              .catch(() => undefined)
          : Promise.resolve(undefined),
      ])
      const previewLine = staged?.previewUrl ? `\nPreview: ${staged.previewUrl}` : ''
      const downloadLine = staged?.downloadUrl ? `\nDownload: ${staged.downloadUrl}` : ''
      attachmentNote = visualDescription
        ? `Loaded image attachment **${downloaded.filename}** (${cleanMime}, ${formatSize(downloaded.size)}).${previewLine}${downloadLine}\n\n#### Visual description & OCR\n${visualDescription}`
        : `Loaded image attachment **${downloaded.filename}** (${cleanMime}, ${formatSize(downloaded.size)}).${previewLine}${downloadLine}`
      attachmentPreview = {
        id: options.attachmentId,
        filename: downloaded.filename,
        mimeType: cleanMime,
        ...(staged?.previewUrl ? { previewUrl: staged.previewUrl } : {}),
        ...(staged?.downloadUrl ? { downloadUrl: staged.downloadUrl } : {}),
        ...(visualDescription ? { visualDescription } : {}),
      }
    } else if (isTextLikeMime(cleanMime, downloaded.filename)) {
      const decoded = new TextDecoder('utf-8', { fatal: false }).decode(downloaded.bytes)
      const excerpt =
        decoded.length > MAX_TEXT_ATTACHMENT_CHARS
          ? `${decoded.slice(0, MAX_TEXT_ATTACHMENT_CHARS)}\n… [truncated at ${MAX_TEXT_ATTACHMENT_CHARS} chars]`
          : decoded
      attachmentNote = `### Attachment \`${downloaded.filename}\` (${formatSize(downloaded.size)})\n\`\`\`\n${excerpt}\n\`\`\``
      attachmentPreview = {
        id: options.attachmentId,
        filename: downloaded.filename,
        mimeType: cleanMime,
        textExcerpt: excerpt,
      }
    } else {
      attachmentNote = `Attachment **${downloaded.filename}** (${downloaded.mimeType}, ${formatSize(downloaded.size)}) is binary; open the issue in Jira to download it.`
    }
  }

  const linkTexts = [issue.description ?? '', ...comments.map((c) => c.body)]
  const [figmaResolved, confluenceLinks, enrichedAttachments, discovered, qaTask, relatedContext] =
    await Promise.all([
      access.resolveFigmaLinks
        ? withTimeout(
            access
              .resolveFigmaLinks(targetKey, linkTexts, { includeImages: true })
              .catch(() => ({ links: [] })),
            FIGMA_ENRICH_TIMEOUT_MS,
            { links: [] },
          )
        : Promise.resolve({ links: [] }),
      access.resolveConfluenceLinks
        ? withTimeout(
            access.resolveConfluenceLinks(targetKey, linkTexts, remoteLinks).catch(() => []),
            CONFLUENCE_ENRICH_TIMEOUT_MS,
            [],
          )
        : Promise.resolve([]),
      access.prepareAttachments
        ? withTimeout(
            access
              .prepareAttachments(caller, issue.attachments, {
                describeImages: options.describeImages !== false,
                issueKey: issue.key,
                issueTitle: issue.title,
              })
              .catch(() => issue.attachments as JiraEnrichedAttachment[]),
            ATT_ENRICH_TIMEOUT_MS,
            issue.attachments as JiraEnrichedAttachment[],
          )
        : Promise.resolve(issue.attachments as JiraEnrichedAttachment[]),
      options.includeChanges !== false && access.discoverChanges
        ? withTimeout(
            access.discoverChanges(targetKey, issue.createdAt).catch(() => undefined),
            DISCOVER_ENRICH_TIMEOUT_MS,
            undefined,
          )
        : Promise.resolve(undefined),
      options.includeChanges !== false && access.qa
        ? withTimeout(
            access.qa.task(targetKey).catch(() => undefined),
            QA_ENRICH_TIMEOUT_MS,
            undefined,
          )
        : Promise.resolve(undefined),
      withTimeout(
        resolveRelatedContext(caller, issue).catch(() => undefined),
        RELATED_ENRICH_TIMEOUT_MS,
        undefined,
      ),
    ])

  const codeActivity = toCodeActivityView(discovered, qaTask, nameOf)
  const enrichedIssue = { ...issue, attachments: enrichedAttachments }

  const notice = options.notices?.length ? `${options.notices.join(' · ')}.` : undefined
  return {
    text: renderRichIssueMarkdown(enrichedIssue, comments, {
      ...(notice ? { notice } : {}),
      ...(attachmentNote ? { attachmentNote } : {}),
      figmaLinks: figmaResolved.links,
      confluenceLinks,
      ...(codeActivity ? { codeActivity } : {}),
      ...(relatedContext ? { relatedContext } : {}),
    }),
    structuredContent: {
      view: 'issue',
      authMode: caller.mode,
      ...(caller.me ? { me: caller.me } : {}),
      auth: {
        siteUrl: caller.siteUrl,
        flavor: caller.flavor,
        tokenHelpUrl: caller.tokenHelpUrl,
        ...(caller.accountSettingsUrl ? { accountSettingsUrl: caller.accountSettingsUrl } : {}),
        ...(caller.defaultEmail ? { defaultEmail: caller.defaultEmail } : {}),
      },
      ...(notice ? { notice } : {}),
      ...(attachmentPreview ? { attachmentPreview } : {}),
      ...(figmaResolved.links.length ? { figmaLinks: figmaResolved.links } : {}),
      ...(confluenceLinks.length ? { confluenceLinks } : {}),
      ...(codeActivity ? { codeActivity } : {}),
      ...(relatedContext ? { relatedContext } : {}),
      issue: enrichedIssue,
      comments,
      linkTypes,
    },
  }
}

const issueKeySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]+-\d+$/u, { message: 'must be an issue key like ABC-123' })

export function jiraToolset(access: JiraToolsAccess): RegistryToolset {
  return {
    name: 'jira',
    instructions:
      'Use `jira_read` (read-only) to search issues, search assignable users (`action: "users"`), read issue details (auto-attaches Figma & Confluence previews and attachment download links), inspect attachments, and view Git/MR/branch changes and QA notes. Use `jira_write` to create, update, transition, link/unlink issues, comment, or attach files using the caller’s personal Jira token configured in Account settings.',
    resources: [jiraAppResourceFor(access.publicUrl)],
    tools: [
      defineTool({
        name: JIRA_READ_TOOL,
        description:
          'Read or search Jira issues, assignable users, code changes & QA notes: `search` (default without `key`), `get` (default with `key`; auto-resolves Confluence/Figma previews and attachment downloads), `users` (assignable user search for pickers), `changes` (Git/MR/branch activity & QA notes), or `recent_activity`.',
        input: z.object({
          action: z
            .enum(['search', 'get', 'changes', 'recent_activity', 'users'])
            .optional()
            .describe('Action to run (defaults to "get" with key, otherwise "search")'),
          key: issueKeySchema.optional().describe('Issue key like ABC-123'),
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
            .describe(
              'Status filter for search ("open", "testing", "done", "all", or exact status)',
            ),
          project: z.string().trim().min(1).optional().describe('Jira project key like ABC'),
          query: z.string().trim().min(1).optional().describe('Text search filter'),
          jql: z.string().trim().min(1).optional().describe('Custom JQL clause for search'),
          days: z
            .union([z.literal(7), z.literal(30), z.literal(90)])
            .optional()
            .describe('Lookback period for recent_activity (default 30)'),
          limit: z.number().int().min(1).max(50).optional().describe('Max search results'),
          attachmentId: z.string().trim().min(1).optional().describe('Attachment id to inspect'),
          includeChanges: z
            .boolean()
            .optional()
            .describe('Include code/MR/branch discovery on get (default true)'),
          describeImages: z
            .boolean()
            .optional()
            .describe(
              'Auto-generate OCR & visual description for image attachments so text-only models can read screenshots (default true on get)',
            ),
        }),
        readOnly: true,
        ui: {
          resourceUri: JIRA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (rawInput): Promise<McpToolResult> => {
          const nameOf: RepoLabel = access.repoLabel ?? plainRepoLabel
          const action = rawInput.action ?? (rawInput.key ? 'get' : 'search')

          if (action === 'recent_activity') {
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

          if (action === 'changes') {
            const targetKey = rawInput.key?.trim().toUpperCase()
            if (!targetKey) throw new ToolError('Pass `key` (e.g. ABC-123) for `changes`.')
            const [discovered, qaTask] = await Promise.all([
              access.discoverChanges
                ? withTimeout(
                    access.discoverChanges(targetKey).catch(() => undefined),
                    CHANGES_ACTION_TIMEOUT_MS,
                    undefined,
                  )
                : Promise.resolve(undefined),
              access.qa
                ? withTimeout(
                    access.qa.task(targetKey).catch(() => undefined),
                    CHANGES_ACTION_TIMEOUT_MS,
                    undefined,
                  )
                : Promise.resolve(undefined),
            ])
            const codeActivity = toCodeActivityView(discovered, qaTask, nameOf)
            if (!codeActivity) {
              throw new ToolError(
                `No merge requests, commits, or unmerged branches in accessible repositories name ${targetKey}.`,
              )
            }
            return {
              text: [
                `## Code & Merge Requests for ${targetKey}`,
                ...renderCodeActivityMarkdown(codeActivity),
              ].join('\n'),
              structuredContent: {
                view: 'changes',
                key: targetKey,
                codeActivity,
              },
            }
          }

          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
          }

          if (action === 'users') {
            const users = await caller.client
              .searchAssignableUsers({
                ...(rawInput.query ? { query: rawInput.query } : {}),
                ...(rawInput.key ? { issueKey: rawInput.key.toUpperCase() } : {}),
                ...(rawInput.project ? { projectKey: rawInput.project.toUpperCase() } : {}),
                limit: rawInput.limit ?? 20,
              })
              .catch(mapJiraError)
            const q = rawInput.query?.trim().toLowerCase() ?? ''
            const merged = [...users]
            if (
              caller.me &&
              !merged.some((u) => u.id === caller.me!.id) &&
              (!q ||
                caller.me.displayName.toLowerCase().includes(q) ||
                (caller.me.email?.toLowerCase().includes(q) ?? false))
            ) {
              merged.unshift(caller.me)
            }
            const lines = [
              `## Assignable Jira users (${merged.length})`,
              '',
              ...merged.map(
                (u) => `- **${u.displayName}** (\`${u.id}\`)${u.email ? ` · ${u.email}` : ''}`,
              ),
            ]
            return {
              text: lines.join('\n'),
              structuredContent: { view: 'users', users: merged },
            }
          }

          if (action === 'search') {
            if (
              caller.mode === 'shared' &&
              (!caller.allowedProjects || !caller.allowedProjects.length)
            ) {
              return renderConnectPrompt(
                caller,
                'No active Jira boards with a project scope are enabled on the /jira page yet. Connect your personal Jira token in Account settings to browse your tasks.',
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
                  `Project ${cleanProj} is outside the active Holtkeeper boards (${caller.allowedProjects.join(', ')}). Connect your personal Jira token in Account settings to access ${cleanProj}.`,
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
                  'Holtkeeper could not match your account email/username to a Jira user automatically. Pass your Jira username/name in `assignee`, or connect your personal Jira token in Account settings.',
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

            if (!rawInput.project && caller.mode === 'shared' && caller.allowedProjects?.length) {
              clauses.push(
                `project in (${caller.allowedProjects.map((k) => `"${escapeJql(k)}"`).join(', ')})`,
              )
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

          const targetKey = rawInput.key?.trim().toUpperCase()
          if (!targetKey) throw new ToolError('Pass `key` (e.g. ABC-123) for `get`.')
          return buildIssueResult(access, caller, targetKey, nameOf, {
            ...(rawInput.attachmentId ? { attachmentId: rawInput.attachmentId } : {}),
            ...(rawInput.includeChanges !== undefined
              ? { includeChanges: rawInput.includeChanges }
              : {}),
            ...(rawInput.describeImages !== undefined
              ? { describeImages: rawInput.describeImages }
              : {}),
          })
        },
        subject: ({ key, project, action }) =>
          key?.toUpperCase() ?? project?.toUpperCase() ?? action,
      }),

      defineTool({
        name: JIRA_WRITE_TOOL,
        description:
          'Mutate Jira issues under your personal Jira token (configured in Holtkeeper Account settings): `create`, `update`, `transition`, `comment`, `attach`, `link`, or `unlink`. Returns setup instructions when no personal token is connected.',
        input: z.object({
          action: z
            .enum(['create', 'update', 'transition', 'comment', 'attach', 'link', 'unlink'])
            .optional()
            .describe('Write action to perform (auto-inferred from arguments when omitted)'),
          key: issueKeySchema.optional().describe('Issue key like ABC-123'),
          project: z.string().trim().min(1).optional().describe('Jira project key for create'),
          type: z.string().trim().min(1).optional().describe('Issue type for create'),
          parentKey: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Parent/epic key for create or update ("none" clears parent)'),
          summary: z.string().trim().min(1).max(255).optional().describe('Issue summary'),
          description: z.string().max(16_000).optional().describe('Issue description'),
          assignee: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('"me", "none", or colleague email/username/name'),
          priority: z.string().trim().min(1).optional().describe('Priority name'),
          labels: z.array(z.string().trim().min(1)).max(30).optional().describe('Issue labels'),
          status: z.string().trim().min(1).optional().describe('Target transition status'),
          fields: z
            .record(z.string(), z.unknown())
            .optional()
            .describe(
              'Custom/system Jira fields by field id as shown in brackets by jira_read (e.g. {"customfield_10500": 5}) or by human name; automatically matched and routed across edit and transition screens',
            ),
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
          linkTarget: z
            .union([issueKeySchema, z.array(issueKeySchema).min(1).max(20)])
            .optional()
            .describe('Target issue key(s) to link with `key`'),
          linkType: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Link relationship, e.g. "blocks", "is blocked by", "relates to"'),
          unlinkId: z.string().trim().min(1).optional().describe('Issue link ID to remove'),
          unlinkTarget: issueKeySchema.optional().describe('Linked issue key to unlink from `key`'),
        }),
        readOnly: false,
        ui: {
          resourceUri: JIRA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (rawInput): Promise<McpToolResult> => {
          const nameOf: RepoLabel = access.repoLabel ?? plainRepoLabel
          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
          }

          const isCreate =
            rawInput.action === 'create' ||
            (!rawInput.key && Boolean(rawInput.project && rawInput.summary))

          if (caller.mode !== 'personal') {
            return renderConnectPrompt(
              caller,
              `To ${isCreate ? 'create a new Jira issue' : `modify ${rawInput.key?.toUpperCase() ?? 'this Jira issue'}`}, connect your personal Jira token in Holtkeeper Account settings.`,
            )
          }

          const hasFieldEdits =
            rawInput.summary !== undefined ||
            rawInput.description !== undefined ||
            rawInput.assignee !== undefined ||
            rawInput.priority !== undefined ||
            rawInput.labels !== undefined ||
            rawInput.parentKey !== undefined ||
            rawInput.fields !== undefined ||
            rawInput.properties !== undefined
          const hasTransition = rawInput.action === 'transition' || rawInput.status !== undefined
          const hasComment = rawInput.comment !== undefined || rawInput.action === 'comment'
          const hasUpload =
            rawInput.action === 'attach' ||
            Boolean(
              rawInput.filename &&
              (rawInput.contentText !== undefined || rawInput.contentBase64 !== undefined),
            )
          const hasLink = rawInput.action === 'link' || rawInput.linkTarget !== undefined
          const hasUnlink =
            rawInput.action === 'unlink' ||
            rawInput.unlinkId !== undefined ||
            rawInput.unlinkTarget !== undefined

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
            if (rawInput.status) {
              await caller.client.transitionIssue(created.key, rawInput.status).then(
                (moved) => notices.push(movedLabel(moved)),
                (err: unknown) => {
                  if (!(err instanceof JiraApiError)) throw err
                  notices.push(`Issue exists, but ${moveFailure(err)}`)
                },
              )
            }
          } else {
            if (!targetKey) {
              throw new ToolError(
                'Pass `key` (e.g. ABC-123), or pass `project` and `summary` to create an issue.',
              )
            }
            if (hasTransition && !rawInput.status) {
              throw new ToolError('Pass `status` to transition the issue.')
            }
            if (hasFieldEdits) {
              const resolvedAssignee = await resolveAssigneeId(
                caller.client,
                caller,
                rawInput.assignee,
              ).catch(mapJiraError)
              const baseUpdate: JiraUpdateIssueInput = {
                ...(rawInput.summary !== undefined ? { summary: rawInput.summary } : {}),
                ...(rawInput.description !== undefined
                  ? { description: rawInput.description || null }
                  : {}),
                ...(resolvedAssignee !== undefined ? { assigneeId: resolvedAssignee.id } : {}),
                ...(rawInput.priority !== undefined ? { priority: rawInput.priority } : {}),
                ...(rawInput.labels !== undefined ? { labels: rawInput.labels } : {}),
                ...(rawInput.parentKey !== undefined
                  ? {
                      parentKey:
                        rawInput.parentKey.toLowerCase() === 'none'
                          ? null
                          : rawInput.parentKey.trim().toUpperCase(),
                    }
                  : {}),
              }
              const fullUpdate: JiraUpdateIssueInput = {
                ...baseUpdate,
                ...(rawInput.fields ? { fields: rawInput.fields } : {}),
                ...(rawInput.properties ? { properties: rawInput.properties } : {}),
              }
              const updatedLabel = `Updated ${targetKey}${resolvedAssignee ? ` (assignee: ${resolvedAssignee.label})` : ''}`

              if (!hasTransition) {
                await caller.client.updateIssue(targetKey, fullUpdate).catch(mapJiraError)
                notices.push(updatedLabel)
              } else {
                notices.push(
                  ...(await updateAndTransition(
                    caller.client,
                    targetKey,
                    rawInput.status!,
                    baseUpdate,
                    fullUpdate,
                    updatedLabel,
                  )),
                )
              }
            } else if (hasTransition) {
              const moved = await caller.client
                .transitionIssue(targetKey, rawInput.status!)
                .catch(mapJiraError)
              notices.push(movedLabel(moved))
            }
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

          if (hasLink && targetKey) {
            const targets = Array.isArray(rawInput.linkTarget)
              ? rawInput.linkTarget
              : rawInput.linkTarget
                ? [rawInput.linkTarget]
                : []
            if (!targets.length) {
              throw new ToolError('Pass `linkTarget` (e.g. ABC-456) to link issues.')
            }
            for (const dest of targets) {
              // oxlint-disable-next-line no-await-in-loop -- create links sequentially to report exact status
              const linked = await caller.client
                .linkIssues({
                  key: targetKey,
                  targetKey: dest,
                  ...(rawInput.linkType ? { relationship: rawInput.linkType } : {}),
                })
                .catch(mapJiraError)
              notices.push(`Linked ${linked.relationship} ${linked.targetKey}`)
            }
          }

          if (hasUnlink && targetKey) {
            if (!rawInput.unlinkId && !rawInput.unlinkTarget) {
              throw new ToolError('Pass `unlinkId` or `unlinkTarget` to remove a link.')
            }
            const removed = await caller.client
              .unlinkIssues(targetKey, {
                ...(rawInput.unlinkId ? { linkId: rawInput.unlinkId } : {}),
                ...(rawInput.unlinkTarget ? { targetKey: rawInput.unlinkTarget } : {}),
                ...(rawInput.linkType ? { relationship: rawInput.linkType } : {}),
              })
              .catch(mapJiraError)
            notices.push(`Removed ${removed} issue link${removed === 1 ? '' : 's'}`)
          }

          if (!targetKey) throw new ToolError('Issue key is missing.')
          return buildIssueResult(access, caller, targetKey, nameOf, { notices })
        },
        subject: ({ key, project, action }) =>
          key?.toUpperCase() ?? project?.toUpperCase() ?? action,
      }),
    ],
  }
}
