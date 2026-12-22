import type { Principal } from '@holtkeeper/access'
import {
  type McpExtraContent,
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import {
  JIRA_ATTACHMENT_MAX_BYTES,
  JiraApiError,
  type JiraClient,
  type JiraIssueComment,
  type JiraRichIssue,
  type JiraRichIssueSummary,
  textToJiraDoc,
} from '@holtkeeper/issues-jira'
import type { AuditActor } from '@holtkeeper/store'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import {
  type ResolvedJiraCaller,
  UserJiraInputError,
  UserJiraNotConfiguredError,
  userJiraServiceFor,
} from '../jira-qa/user-connection.ts'
import { JIRA_APP_URI } from '../mcp-apps/bridge.ts'
import { jiraAppResource } from '../mcp-apps/jira-app.ts'

const JIRA_ISSUES_TOOL = 'jira_issues'
export const JIRA_ISSUE_TOOL = 'jira_issue'
export const JIRA_ACCOUNT_TOOL = 'jira_account'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_TEXT_ATTACHMENT_CHARS = 24_000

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

const formatFieldVal = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value)

function renderRichIssueMarkdown(
  issue: JiraRichIssue,
  comments: readonly JiraIssueComment[],
  notice?: string,
  attachmentNote?: string,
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
  if (notice) lines.push('', `> ${notice}`)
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
  if (attachmentNote) lines.push('', attachmentNote)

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
}

export function jiraToolsAccess(
  deps: ServerDeps,
  principal: Principal,
  options: { publicUrl?: string; actor?: AuditActor } = {},
): JiraToolsAccess {
  const userJira = userJiraServiceFor(deps)
  return {
    resolveCaller: () => userJira.resolveCaller(principal, options.publicUrl),
    accountStatus: async () => ({
      ...(await userJira.status(principal, options.publicUrl)),
    }),
    connectAccount: async (input) => {
      try {
        const connected = await userJira.connect(principal, input, options.publicUrl)
        if (options.actor) {
          await deps.store.audit
            ?.append({
              at: deps.now().toISOString(),
              actor: options.actor,
              via: 'api',
              action: 'user.jira_connect',
              target: { type: 'user', id: principal.id },
              outcome: 'ok',
              ...(connected.account?.displayName
                ? { details: { jiraAccount: connected.account.displayName } }
                : {}),
            })
            .catch(() => undefined)
        }
        return { ...connected }
      } catch (error) {
        if (error instanceof UserJiraInputError || error instanceof UserJiraNotConfiguredError) {
          throw new ToolError(error.message)
        }
        throw error
      }
    },
    disconnectAccount: async () => {
      const disconnected = await userJira.disconnect(principal, options.publicUrl)
      if (options.actor) {
        await deps.store.audit
          ?.append({
            at: deps.now().toISOString(),
            actor: options.actor,
            via: 'api',
            action: 'user.jira_disconnect',
            target: { type: 'user', id: principal.id },
            outcome: 'ok',
          })
          .catch(() => undefined)
      }
      return { ...disconnected }
    },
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
      'Use jira_issues to list Jira tasks assigned to the user ("me") or colleagues, and jira_issue to read an issue with its comments and attachments (pass attachmentId to view screenshots or logs) or to create, edit, assign, transition, comment on, or attach files to an issue. Write operations require the user’s personal Jira token; when missing, jira_issue returns setup instructions, the Account link and an interactive MCP App card where they can connect their token directly.',
    resources: [jiraAppResource],
    tools: [
      defineTool({
        name: JIRA_ISSUES_TOOL,
        description:
          'Lists Jira tasks assigned to the current user (`assignee: "me"`, default) or a colleague (`assignee`: email, username, display name, or `"any"`), optionally filtered by `status` (`"open"` default, `"testing"`, `"done"`, `"all"`, or a workflow status name), `project`, `query` text or `jql`. Works out of the box via active Jira boards or with the caller’s personal Jira token.',
        input: z.object({
          assignee: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Who tasks are assigned to: "me" (default), "any", or a colleague email/username/name',
            ),
          status: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              '"open" (default: unresolved), "testing", "done", "all", or an exact Jira status name',
            ),
          project: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Optional Jira project key like ABC'),
          query: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Free-text search in summary/description'),
          jql: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Custom JQL clause to combine with project scope'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe('Max issues to return (default 25)'),
        }),
        readOnly: true,
        ui: {
          resourceUri: JIRA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async ({ assignee = 'me', status = 'open', project, query, jql, limit = 25 }) => {
          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
          }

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
          if (project) {
            const cleanProj = project.trim().toUpperCase()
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
          const who = assignee.trim()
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
                'Holtkeeper could not match your account email/username to a Jira user automatically (Jira Cloud may hide email addresses from technical accounts). Pass your Jira username/name in `assignee`, or connect your personal Jira token.',
              )
            }
          } else if (who.toLowerCase() !== 'any' && who.toLowerCase() !== 'all') {
            const resolved = await resolveAssigneeId(caller.client, caller, who).catch(mapJiraError)
            if (resolved?.id) {
              clauses.push(`assignee = "${escapeJql(resolved.id)}"`)
              heading = `Tasks assigned to ${resolved.label}`
            } else {
              clauses.push('assignee is EMPTY')
              heading = 'Unassigned tasks'
            }
          }

          const stLower = status.trim().toLowerCase()
          if (stLower === 'open') {
            clauses.push('statusCategory != Done')
          } else if (stLower === 'done') {
            clauses.push('statusCategory = Done')
          } else if (stLower === 'testing' || stLower === 'qa') {
            clauses.push('statusCategory = "In Progress"')
          } else if (stLower !== 'all') {
            clauses.push(`status = "${escapeJql(status.trim())}"`)
          }

          if (query) clauses.push(`text ~ "${escapeJql(query)}"`)
          if (jql) clauses.push(`(${jql})`)

          const finalJql = `${clauses.length ? clauses.join(' AND ') : 'ORDER BY updated DESC'}${clauses.length ? ' ORDER BY updated DESC' : ''}`
          const issues = await caller.client.searchIssues(finalJql, { limit }).catch(mapJiraError)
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
                project?.trim().toUpperCase() ??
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
        },
        subject: ({ project, assignee }) => project ?? assignee ?? 'me',
      }),

      defineTool({
        name: JIRA_ISSUE_TOOL,
        description:
          'Reads a Jira issue in full (description, fields, properties, transitions, comments and attachments; pass `attachmentId` to view an image attachment or read a text/log attachment), OR creates/updates an issue when write fields (`action`, `summary`, `description`, `assignee`, `priority`, `labels`, `fields`, `properties`, `status`, `comment`, or `filename` + `contentText`/`contentBase64`) are passed. Multiple updates (e.g. `assignee`, `status` transition and `comment`) can be combined in one call. Write actions require a personal Jira token and return setup instructions + an interactive onboarding card when missing.',
        input: z.object({
          action: z
            .enum(['get', 'create', 'update', 'transition', 'comment', 'attach'])
            .optional()
            .describe('Operation (auto-detected from provided fields when omitted)'),
          key: z
            .string()
            .trim()
            .regex(/^[A-Za-z][A-Za-z0-9_]+-\d+$/u, { message: 'must be an issue key like ABC-123' })
            .optional()
            .describe('Issue key like ABC-123 (required except for create)'),
          attachmentId: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Attachment id from issue attachments to download and inspect (returns image block or text excerpt)',
            ),
          project: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Project key like ABC when creating a new issue'),
          type: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Issue type for create (default "Task", e.g. "Bug", "Story")'),
          parentKey: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Parent issue/epic key like ABC-1 when creating'),
          summary: z.string().trim().min(1).max(255).optional().describe('Issue title / summary'),
          description: z
            .string()
            .max(16_000)
            .optional()
            .describe('Issue description (plain text or Markdown paragraphs/bullets)'),
          assignee: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Colleague email, username, display name, "me", or "none" to unassign'),
          priority: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Priority name (e.g. High, Medium, Low)'),
          labels: z.array(z.string().trim().min(1)).max(30).optional().describe('Issue labels'),
          status: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Target workflow status or transition name to move the issue to'),
          fields: z
            .record(z.string(), z.unknown())
            .optional()
            .describe(
              'Custom or system Jira fields by field id (customfield_10016) or display name ("Story Points")',
            ),
          properties: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('Jira issue entity properties (key -> JSON value, or null to delete)'),
          comment: z
            .string()
            .trim()
            .min(1)
            .max(12_000)
            .optional()
            .describe('Comment text to post (or new body when commentId is given)'),
          commentId: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Existing comment id to edit with `comment`'),
          filename: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .optional()
            .describe('Filename when uploading an attachment'),
          mimeType: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('MIME type of the uploaded attachment'),
          contentText: z
            .string()
            .max(2_000_000)
            .optional()
            .describe('UTF-8 text content of an attachment to upload'),
          contentBase64: z
            .string()
            .max(6_000_000)
            .optional()
            .describe('Base64-encoded binary content of an attachment to upload'),
        }),
        readOnly: false,
        ui: {
          resourceUri: JIRA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (rawInput): Promise<McpToolResult> => {
          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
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
          const hasTransition = rawInput.status !== undefined || rawInput.action === 'transition'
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

          if (isWrite && caller.mode !== 'personal') {
            return renderConnectPrompt(
              caller,
              `To ${isCreate ? 'create a new Jira issue' : `modify ${rawInput.key?.toUpperCase() ?? 'this Jira issue'}`}, connect your personal Jira token.`,
              { tool: JIRA_ISSUE_TOOL, args: rawInput },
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
            if (!rawInput.filename)
              throw new ToolError('Pass `filename` when uploading an attachment.')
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

          const notice = notices.length ? `${notices.join(' · ')}.` : undefined
          return {
            text: renderRichIssueMarkdown(issue, comments, notice, attachmentNote),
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
              issue,
              comments,
            },
          }
        },
        subject: ({ key, project }) => key?.toUpperCase() ?? project?.toUpperCase(),
      }),

      defineTool({
        name: JIRA_ACCOUNT_TOOL,
        description:
          'Internal UI helper for the interactive Jira MCP App to verify, connect or disconnect a personal Jira token; not intended for direct model invocation.',
        input: z.object({
          action: z.enum(['status', 'connect', 'disconnect']).default('status'),
          email: z.string().trim().max(200).optional(),
          token: z.string().trim().max(2000).optional(),
        }),
        readOnly: false,
        ui: {
          visibility: ['app'],
        },
        runMcp: async ({ action, email, token }): Promise<McpToolResult> => {
          if (action === 'status') {
            const st = await access.accountStatus()
            return { text: 'Loaded Jira connection status.', structuredContent: st }
          }
          if (action === 'disconnect') {
            const st = await access.disconnectAccount()
            return { text: 'Personal Jira token disconnected.', structuredContent: st }
          }
          if (!token?.trim()) {
            throw new ToolError('Enter your Jira API token or personal access token.')
          }
          const st = await access.connectAccount({
            ...(email ? { email } : {}),
            token,
          })
          return {
            text: 'Personal Jira token verified and saved.',
            structuredContent: st,
          }
        },
      }),
    ],
  }
}
