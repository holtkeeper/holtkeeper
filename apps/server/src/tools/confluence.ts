import type { Principal } from '@holtkeeper/access'
import {
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import {
  ConfluenceApiError,
  type ConfluenceAttachment,
  ConfluenceInputError,
  type ConfluencePageSummary,
  type ConfluenceRichPage,
  type ConfluenceSpace,
  VersionConflictError,
  parseConfluenceUrl,
  storageToRichHtml,
} from '@holtkeeper/confluence'
import { extractFigmaUrls } from '@holtkeeper/figma'
import { z } from 'zod'

import { type ImageSource, confluenceImageText } from '../atlassian-index/image-text.ts'
import { atlassianIndexerFor } from '../atlassian-index/indexer.ts'
import { stageAttachmentDownload } from '../attachments/downloads.ts'
import type { ServerDeps } from '../context.ts'
import { type ResolvedConfluenceCaller, userJiraServiceFor } from '../jira-qa/user-connection.ts'
import { CONFLUENCE_APP_URI } from '../mcp-apps/bridge.ts'
import { confluenceAppResourceFor } from '../mcp-apps/confluence-app.ts'

const CONFLUENCE_READ_TOOL = 'confluence_read'
export const CONFLUENCE_WRITE_TOOL = 'confluence_write'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_INLINE_ATT_BYTES = 5 * 1024 * 1024
const MAX_TEXT_ATT_CHARS = 24_000
const JIRA_KEY_RE = /\b[A-Z][A-Z0-9_]+-\d+\b/gu

interface EnrichedConfluenceAttachment extends ConfluenceAttachment {
  previewUrl?: string
  downloadUrl?: string
  visualDescription?: string
}

export interface ConfluenceToolsAccess {
  publicUrl?: string
  resolveCaller(): Promise<ResolvedConfluenceCaller | undefined>
  prepareAttachments(
    pageId: string,
    attachments: readonly ConfluenceAttachment[],
  ): Promise<{
    items: EnrichedConfluenceAttachment[]
    attachmentUrls: Record<string, string>
  }>
  stageBytes(input: {
    bytes: Uint8Array
    filename: string
    mimeType: string
  }): Promise<{ previewUrl?: string; downloadUrl?: string }>
  enrichPageImages?(input: {
    pageId: string
    title: string
    markdown: string
    source: ImageSource
    attachments: readonly ConfluenceAttachment[]
    budget?: number
    timeoutMs?: number
  }): Promise<{ markdown: string; texts: Map<string, string> }>
  describeAttachmentImage?(input: {
    pageId: string
    title: string
    filename: string
    mimeType: string
    bytes: Uint8Array
    size: number
  }): Promise<string | undefined>
}

export function confluenceToolsAccess(
  deps: ServerDeps,
  principal: Principal,
  options: { publicUrl?: string } = {},
): ConfluenceToolsAccess {
  const userJira = userJiraServiceFor(deps)
  const imageText = confluenceImageText(deps)

  return {
    ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
    resolveCaller: () => userJira.resolveConfluenceCaller(principal, options.publicUrl),
    prepareAttachments: async (pageId, attachments) => {
      if (!attachments.length) return { items: [], attachmentUrls: {} }
      const attachmentUrls: Record<string, string> = {}

      const items = await Promise.all(
        attachments.map(async (att): Promise<EnrichedConfluenceAttachment> => {
          const ticket = await stageAttachmentDownload(deps, {
            kind: 'confluence',
            principalId: principal.id,
            pageId,
            attachmentId: att.id,
            filename: att.filename,
            mimeType: att.mimeType,
            ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
          })
          if (ticket.previewUrl) {
            attachmentUrls[att.filename] = ticket.previewUrl
          }
          return {
            ...att,
            ...(ticket.previewUrl ? { previewUrl: ticket.previewUrl } : {}),
            ...(ticket.downloadUrl ? { downloadUrl: ticket.downloadUrl } : {}),
          }
        }),
      )

      return { items, attachmentUrls }
    },
    stageBytes: async (input) => {
      const staged = await stageAttachmentDownload(deps, {
        kind: 'bytes',
        bytes: input.bytes,
        filename: input.filename,
        mimeType: input.mimeType,
        ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
      })
      return {
        ...(staged.previewUrl ? { previewUrl: staged.previewUrl } : {}),
        ...(staged.downloadUrl ? { downloadUrl: staged.downloadUrl } : {}),
      }
    },
    enrichPageImages: async (input) => {
      const enriched = await imageText.enrich({
        pageId: input.pageId,
        title: input.title,
        markdown: input.markdown,
        source: input.source,
        attachments: input.attachments,
        budget: input.budget ?? 6,
        timeoutMs: input.timeoutMs ?? 15_000,
      })
      if (enriched.texts.size > 0 && enriched.markdown !== input.markdown) {
        deps.onBackground?.(
          atlassianIndexerFor(deps)
            .indexConfluencePageMarkdown(input.pageId, enriched.markdown)
            .catch(() => undefined),
        )
      }
      return { markdown: enriched.markdown, texts: enriched.texts }
    },
    describeAttachmentImage: (input) =>
      imageText.describeBytes({
        pageId: input.pageId,
        title: input.title,
        filename: input.filename,
        mimeType: input.mimeType,
        bytes: input.bytes,
        size: input.size,
        timeoutMs: 15_000,
      }),
  }
}

const mapConfluenceError = (error: unknown): never => {
  if (error instanceof ToolError) throw error
  if (
    error instanceof ConfluenceApiError ||
    error instanceof ConfluenceInputError ||
    error instanceof VersionConflictError
  ) {
    throw new ToolError(error.message)
  }
  throw error
}

function renderConnectPrompt(caller: ResolvedConfluenceCaller, reason: string): McpToolResult {
  const isCloud = caller.flavor === 'cloud'
  const lines = [
    '## Personal Atlassian token required for Confluence',
    '',
    reason,
    '',
    `Confluence uses your personal Jira token configured in **Account › Connect agents** on \`${caller.siteUrl}\`.`,
    '',
    isCloud
      ? `1. Open Atlassian Account Security → API tokens: ${caller.tokenHelpUrl}\n2. Create an API token (unscoped tokens cover both Jira and Confluence, or grant \`read:confluence-content.all\`, \`write:confluence-content\`, and \`search:confluence\`).`
      : `1. Open your Profile → Personal Access Tokens: ${caller.tokenHelpUrl}`,
    caller.accountSettingsUrl
      ? `3. Save it in Holtkeeper **Account › Connect agents**: ${caller.accountSettingsUrl}`
      : '3. Save it in Holtkeeper **Account › Connect agents → Personal Jira & Confluence token**.',
    '4. Call this tool again (or click **Retry**).',
  ]
  return {
    text: lines.join('\n'),
    structuredContent: {
      view: 'connect',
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

const renderSpacesMarkdown = (spaces: readonly ConfluenceSpace[]): string => {
  const lines = [`## Confluence spaces (${spaces.length})`]
  if (!spaces.length) {
    lines.push('', 'No accessible spaces found.')
    return lines.join('\n')
  }
  lines.push('')
  for (const sp of spaces) {
    lines.push(`- **${sp.name}** (\`${sp.key}\` · ${sp.type}) — ${sp.url}`)
  }
  return lines.join('\n')
}

const renderSearchMarkdown = (
  heading: string,
  results: readonly ConfluencePageSummary[],
): string => {
  const lines = [`## ${heading} (${results.length})`]
  if (!results.length) {
    lines.push('', 'No matching Confluence pages.')
    return lines.join('\n')
  }
  lines.push('')
  for (const item of results) {
    const meta = [
      item.spaceKey ? `space \`${item.spaceKey}\`` : '',
      `v${item.version}`,
      item.author?.displayName ?? '',
      item.updatedAt ? item.updatedAt.slice(0, 10) : '',
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`- **${item.title}** (\`${item.id}\`${meta ? ` · ${meta}` : ''}) — ${item.url}`)
    if (item.excerpt) lines.push(`  ${item.excerpt}`)
  }
  return lines.join('\n')
}

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function buildPageResult(
  access: ConfluenceToolsAccess,
  caller: ResolvedConfluenceCaller,
  page: ConfluenceRichPage,
  options: {
    anchor?: string
    notice?: string
    includeComments?: boolean
    includeChildren?: boolean
    attachmentId?: string
    describeImages?: boolean
  } = {},
): Promise<McpToolResult> {
  const client = caller.client!
  const [children, comments, rawAttachments] = await Promise.all([
    options.includeChildren !== false ? client.listChildren(page.id).catch(() => []) : [],
    options.includeComments !== false ? client.listComments(page.id).catch(() => []) : [],
    client.listAttachments(page.id).catch(() => []),
  ])

  const [{ items: preparedAttachments, attachmentUrls }, imageEnrichment] = await Promise.all([
    access.prepareAttachments(page.id, rawAttachments),
    options.describeImages !== false && access.enrichPageImages && page.bodyMarkdown
      ? access
          .enrichPageImages({
            pageId: page.id,
            title: page.title,
            markdown: page.bodyMarkdown,
            source: client,
            attachments: rawAttachments,
          })
          .catch(() => ({ markdown: page.bodyMarkdown, texts: new Map<string, string>() }))
      : Promise.resolve({ markdown: page.bodyMarkdown, texts: new Map<string, string>() }),
  ])

  const imageDescriptions = Object.fromEntries(imageEnrichment.texts)
  const attachments: EnrichedConfluenceAttachment[] = preparedAttachments.map((att) => {
    const desc =
      imageEnrichment.texts.get(att.filename) ??
      imageEnrichment.texts.get(att.filename.replace(/\.png$/iu, ''))
    return desc ? { ...att, visualDescription: desc } : att
  })

  let attachmentNote: string | undefined
  if (options.attachmentId) {
    const downloaded = await client
      .downloadAttachment(page.id, options.attachmentId, MAX_INLINE_ATT_BYTES)
      .catch(mapConfluenceError)
    const cleanMime = downloaded.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
    if (IMAGE_MIMES.has(cleanMime)) {
      const [staged, visualDescription] = await Promise.all([
        access.stageBytes({
          bytes: downloaded.bytes,
          filename: downloaded.filename,
          mimeType: cleanMime,
        }),
        options.describeImages !== false && access.describeAttachmentImage
          ? access
              .describeAttachmentImage({
                pageId: page.id,
                title: page.title,
                filename: downloaded.filename,
                mimeType: cleanMime,
                bytes: downloaded.bytes,
                size: downloaded.size,
              })
              .catch(() => undefined)
          : Promise.resolve(undefined),
      ])
      if (visualDescription) {
        imageDescriptions[downloaded.filename] = visualDescription
      }
      const urlParts = [
        staged.previewUrl ? `preview: ${staged.previewUrl}` : '',
        staged.downloadUrl ? `download: ${staged.downloadUrl}` : '',
      ].filter(Boolean)
      const header = `Loaded image attachment **${downloaded.filename}** (${cleanMime}, ${formatSize(downloaded.size)})${urlParts.length ? ` — ${urlParts.join(' · ')}` : ''}.`
      attachmentNote = visualDescription
        ? `${header}\n\n#### Diagram & visual transcription\n${visualDescription}`
        : header
    } else if (
      cleanMime.startsWith('text/') ||
      cleanMime.includes('json') ||
      cleanMime.includes('xml')
    ) {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(downloaded.bytes)
      const excerpt =
        text.length > MAX_TEXT_ATT_CHARS
          ? `${text.slice(0, MAX_TEXT_ATT_CHARS)}\n… [truncated]`
          : text
      attachmentNote = `### Attachment \`${downloaded.filename}\` (${formatSize(downloaded.size)})\n\`\`\`\n${excerpt}\n\`\`\``
    } else {
      const staged = await access.stageBytes({
        bytes: downloaded.bytes,
        filename: downloaded.filename,
        mimeType: cleanMime || downloaded.mimeType,
      })
      attachmentNote = `Binary attachment **${downloaded.filename}** (${formatSize(downloaded.size)})${staged.downloadUrl ? `: ${staged.downloadUrl}` : ''}`
    }
  }

  const linkedJiraKeys = [...new Set(page.bodyMarkdown.match(JIRA_KEY_RE) ?? [])].slice(0, 20)
  const linkedFigmaUrls = extractFigmaUrls(page.bodyMarkdown)
    .map((u) => u.url)
    .slice(0, 10)
  const bodyHtml = storageToRichHtml(page.bodyStorage, { attachmentUrls })

  const lines = [
    `## ${page.title}`,
    [
      page.spaceKey ? `Space: \`${page.spaceKey}\`` : undefined,
      `ID: \`${page.id}\``,
      `v${page.version}`,
      page.author?.displayName ? `by ${page.author.displayName}` : undefined,
      page.updatedAt ? page.updatedAt.slice(0, 10) : undefined,
      page.url,
    ]
      .filter(Boolean)
      .join(' · '),
  ]
  if (options.notice) lines.push('', `> ${options.notice}`)
  if (options.anchor) lines.push(`Focused section: \`#${options.anchor}\``)
  if (page.labels.length) lines.push(`Labels: ${page.labels.join(', ')}`)
  if (page.ancestors.length) {
    lines.push(`Path: ${page.ancestors.map((a) => a.title).join(' / ')} / ${page.title}`)
  }
  if (imageEnrichment.markdown) lines.push('', imageEnrichment.markdown)
  if (attachmentNote) lines.push('', attachmentNote)
  if (children.length) {
    lines.push('', `### Child pages (${children.length})`)
    for (const ch of children.slice(0, 30)) {
      lines.push(`- **${ch.title}** (\`${ch.id}\` · v${ch.version})`)
    }
  }
  if (attachments.length) {
    lines.push('', `### Attachments (${attachments.length})`)
    for (const att of attachments.slice(0, 30)) {
      lines.push(
        `- \`${att.id}\` — **${att.filename}** (${att.mimeType}, ${formatSize(att.size)})${att.downloadUrl ? ` · ${att.downloadUrl}` : ''}`,
      )
    }
  }
  if (comments.length) {
    lines.push('', `### Comments (${comments.length})`)
    for (const c of comments.slice(0, 30)) {
      const prefix = c.location === 'inline' && c.selection ? ` [on "${c.selection}"]` : ''
      lines.push(
        `- **${c.author?.displayName ?? 'User'}** (${c.createdAt.slice(0, 16).replace('T', ' ')}${prefix}):`,
        `  ${c.bodyMarkdown.replaceAll('\n', '\n  ')}`,
      )
    }
  }

  return {
    text: lines.join('\n'),
    structuredContent: {
      view: 'page',
      page,
      bodyHtml,
      ...(options.anchor ? { anchor: options.anchor } : {}),
      ...(options.notice ? { notice: options.notice } : {}),
      children,
      comments,
      attachments,
      ...(Object.keys(imageDescriptions).length ? { imageDescriptions } : {}),
      linkedJiraKeys,
      linkedFigmaUrls,
    },
  }
}

export function confluenceToolset(access: ConfluenceToolsAccess): RegistryToolset {
  return {
    name: 'confluence',
    instructions:
      'Use `confluence_read` (read-only) to browse spaces, search accessible pages (CQL or full-text), read pages by URL/tiny link/ID/space+title, view children, comments, attachments and history. Use `confluence_write` to create pages, update full pages, replace a single heading section (preserving Confluence macros elsewhere), append content, add comments, or upload attachments. Confluence reuses the caller’s personal Jira/Atlassian token from Account settings.',
    resources: [confluenceAppResourceFor(access.publicUrl)],
    tools: [
      defineTool({
        name: CONFLUENCE_READ_TOOL,
        description:
          'Browse spaces, search accessible Confluence pages, or read a page by URL (including `/wiki/x/...` tiny links), `pageId`, or `space` + `title`.',
        input: z.object({
          action: z
            .enum(['get', 'search', 'spaces', 'children', 'history'])
            .optional()
            .describe('Action (defaults to "get" with url/pageId/title, otherwise "search")'),
          url: z.string().trim().min(1).optional().describe('Confluence page or tiny link URL'),
          pageId: z.string().trim().min(1).optional().describe('Numeric Confluence page ID'),
          space: z.string().trim().min(1).optional().describe('Space key filter or lookup'),
          title: z.string().trim().min(1).optional().describe('Exact page title within `space`'),
          query: z.string().trim().min(1).optional().describe('Full-text search query'),
          cql: z.string().trim().min(1).optional().describe('Raw CQL filter expression'),
          label: z.string().trim().min(1).optional().describe('Label filter'),
          contributor: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('"me" or username/accountId for search'),
          ancestorId: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Limit search under a parent page'),
          updatedWithinDays: z
            .number()
            .int()
            .min(1)
            .max(3650)
            .optional()
            .describe('Only pages updated within N days'),
          version: z.number().int().min(1).optional().describe('Historical page version number'),
          attachmentId: z.string().trim().min(1).optional().describe('Attachment ID to inspect'),
          includeComments: z.boolean().optional().describe('Include comments (default true)'),
          includeChildren: z.boolean().optional().describe('Include child pages (default true)'),
          describeImages: z
            .boolean()
            .optional()
            .describe(
              'Transcribe embedded diagrams, state machines, tables and screenshots into text/Mermaid (default true)',
            ),
          limit: z.number().int().min(1).max(50).optional().describe('Max results'),
        }),
        readOnly: true,
        ui: {
          resourceUri: CONFLUENCE_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (rawInput): Promise<McpToolResult> => {
          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira or Confluence integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
          }
          if (!caller.connected || !caller.client) {
            return renderConnectPrompt(
              caller,
              'Connect your personal Atlassian token in Account settings to search and read Confluence pages.',
            )
          }
          const client = caller.client
          const action =
            rawInput.action ??
            (rawInput.url || rawInput.pageId || (rawInput.space && rawInput.title)
              ? 'get'
              : 'search')

          try {
            if (action === 'spaces') {
              const spaces = await client.listSpaces({ limit: rawInput.limit ?? 30 })
              return {
                text: renderSpacesMarkdown(spaces),
                structuredContent: { view: 'spaces', spaces },
              }
            }

            if (action === 'search') {
              const [results, spaces] = await Promise.all([
                client.searchPages({
                  ...(rawInput.query ? { query: rawInput.query } : {}),
                  ...(rawInput.cql ? { cql: rawInput.cql } : {}),
                  ...(rawInput.space ? { space: rawInput.space } : {}),
                  ...(rawInput.label ? { label: rawInput.label } : {}),
                  ...(rawInput.contributor ? { contributor: rawInput.contributor } : {}),
                  ...(rawInput.ancestorId ? { ancestorId: rawInput.ancestorId } : {}),
                  ...(rawInput.updatedWithinDays
                    ? { updatedWithinDays: rawInput.updatedWithinDays }
                    : {}),
                  limit: rawInput.limit ?? 20,
                }),
                client.listSpaces({ limit: 25 }).catch(() => []),
              ])
              const heading = rawInput.query
                ? `Search results for "${rawInput.query}"`
                : rawInput.space
                  ? `Pages in ${rawInput.space}`
                  : 'Recent Confluence pages'
              return {
                text: renderSearchMarkdown(heading, results),
                structuredContent: {
                  view: 'search',
                  ...(rawInput.query ? { query: rawInput.query } : {}),
                  ...(rawInput.space ? { space: rawInput.space } : {}),
                  spaces,
                  results,
                },
              }
            }

            const siteHost = new URL(caller.siteUrl).host.toLowerCase()
            const parsedUrl = rawInput.url ? parseConfluenceUrl(rawInput.url, siteHost) : undefined
            const ref =
              rawInput.pageId ??
              rawInput.url ??
              (rawInput.space && rawInput.title
                ? { spaceKey: rawInput.space, title: rawInput.title }
                : rawInput.space
                  ? { spaceKey: rawInput.space }
                  : undefined)
            if (!ref) {
              throw new ToolError('Pass `url`, `pageId`, or `space` + `title`.')
            }
            const resolvedId = await client.resolveRef(ref)

            if (action === 'children') {
              const children = await client.listChildren(resolvedId, rawInput.limit ?? 30)
              return {
                text: renderSearchMarkdown(`Child pages of ${resolvedId}`, children),
                structuredContent: { view: 'search', results: children },
              }
            }

            if (action === 'history') {
              const versions = await client.listVersions(resolvedId, rawInput.limit ?? 20)
              const lines = [`## Version history (${resolvedId})`, '']
              for (const v of versions) {
                lines.push(
                  `- **v${v.number}**${v.when ? ` · ${v.when.slice(0, 16).replace('T', ' ')}` : ''}${v.by?.displayName ? ` · ${v.by.displayName}` : ''}${v.message ? ` — ${v.message}` : ''}`,
                )
              }
              return {
                text: lines.join('\n'),
                structuredContent: { view: 'history', pageId: resolvedId, versions },
              }
            }

            const page = await client.getPage(
              resolvedId,
              rawInput.version ? { version: rawInput.version } : undefined,
            )
            return await buildPageResult(access, caller, page, {
              ...(parsedUrl?.anchor ? { anchor: parsedUrl.anchor } : {}),
              ...(rawInput.includeComments !== undefined
                ? { includeComments: rawInput.includeComments }
                : {}),
              ...(rawInput.includeChildren !== undefined
                ? { includeChildren: rawInput.includeChildren }
                : {}),
              ...(rawInput.describeImages !== undefined
                ? { describeImages: rawInput.describeImages }
                : {}),
              ...(rawInput.attachmentId ? { attachmentId: rawInput.attachmentId } : {}),
            })
          } catch (error) {
            if (
              error instanceof ConfluenceApiError &&
              (error.status === 401 || error.status === 403)
            ) {
              return renderConnectPrompt(
                caller,
                `Your current Atlassian token returned ${error.status} from Confluence. Use an unscoped Atlassian API token or add Confluence scopes (read:confluence-content.all, write:confluence-content, search:confluence).`,
              )
            }
            return mapConfluenceError(error)
          }
        },
        subject: ({ url, pageId, query, space }) => pageId ?? url ?? query ?? space,
      }),

      defineTool({
        name: CONFLUENCE_WRITE_TOOL,
        description:
          'Create or edit Confluence pages, replace a single heading section (preserving macros elsewhere), append content, add comments, or upload attachments using the caller’s personal Atlassian token.',
        input: z.object({
          action: z
            .enum(['create', 'update', 'replace_section', 'append', 'comment', 'attach'])
            .describe('Write operation'),
          url: z.string().trim().min(1).optional().describe('Target page URL or tiny link'),
          pageId: z.string().trim().min(1).optional().describe('Target page ID'),
          space: z.string().trim().min(1).optional().describe('Space key for create'),
          parentId: z.string().trim().min(1).optional().describe('Optional parent page ID'),
          title: z.string().trim().min(1).optional().describe('Page title'),
          heading: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Heading title to replace for replace_section'),
          markerId: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Optional Holtkeeper marker ID for replace_section'),
          body: z.string().optional().describe('Page or section content (Markdown by default)'),
          format: z
            .enum(['markdown', 'html', 'storage'])
            .optional()
            .describe('Content format (default "markdown")'),
          expectedVersion: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe('Optimistic lock version number'),
          versionMessage: z.string().trim().max(250).optional().describe('Version comment'),
          labels: z.array(z.string().trim().min(1)).optional().describe('Labels to add'),
          comment: z.string().trim().min(1).optional().describe('Comment body (Markdown)'),
          parentCommentId: z.string().trim().min(1).optional().describe('Reply target comment ID'),
          filename: z.string().trim().min(1).optional().describe('Attachment filename'),
          mimeType: z.string().trim().min(1).optional().describe('Attachment MIME type'),
          contentText: z.string().optional().describe('UTF-8 attachment content'),
          contentBase64: z.string().optional().describe('Base64 attachment content'),
        }),
        readOnly: false,
        ui: {
          resourceUri: CONFLUENCE_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (rawInput): Promise<McpToolResult> => {
          const caller = await access.resolveCaller()
          if (!caller) {
            throw new ToolError(
              'No Jira or Confluence integration is configured in Holtkeeper. An administrator can add one in Settings › Integrations.',
            )
          }
          if (!caller.connected || !caller.client) {
            return renderConnectPrompt(
              caller,
              'Connect your personal Atlassian token in Account settings to create or edit Confluence pages.',
            )
          }
          const client = caller.client
          const format = rawInput.format ?? 'markdown'

          try {
            if (rawInput.action === 'create') {
              if (!rawInput.space || !rawInput.title) {
                throw new ToolError('Pass `space` and `title` to create a Confluence page.')
              }
              const page = await client.createPage({
                spaceKey: rawInput.space,
                title: rawInput.title,
                content: rawInput.body ?? '',
                format,
                ...(rawInput.parentId ? { parentId: rawInput.parentId } : {}),
                ...(rawInput.labels?.length ? { labels: rawInput.labels } : {}),
              })
              return await buildPageResult(access, caller, page, {
                notice: `Created page "${page.title}" (v${page.version}).`,
              })
            }

            const ref = rawInput.pageId ?? rawInput.url
            if (!ref) throw new ToolError('Pass `pageId` or `url` for this Confluence action.')
            const pageId = await client.resolveRef(ref)

            if (rawInput.action === 'update') {
              if (rawInput.body === undefined) throw new ToolError('Pass `body` for update.')
              const current =
                rawInput.expectedVersion !== undefined ? undefined : await client.getPage(pageId)
              const page = await client.updatePage({
                pageId,
                ...(rawInput.title ? { title: rawInput.title } : {}),
                content: rawInput.body,
                format,
                expectedVersion: rawInput.expectedVersion ?? current!.version,
                ...(rawInput.versionMessage ? { message: rawInput.versionMessage } : {}),
              })
              if (rawInput.labels?.length) {
                page.labels = await client.setLabels(page.id, rawInput.labels)
              }
              return await buildPageResult(access, caller, page, {
                notice: `Updated "${page.title}" to v${page.version}.`,
              })
            }

            if (rawInput.action === 'replace_section') {
              if (rawInput.body === undefined) {
                throw new ToolError('Pass `body` for replace_section.')
              }
              if (rawInput.markerId) {
                const res = await client.replaceMarkerSection({
                  pageId,
                  markerId: rawInput.markerId,
                  content: rawInput.body,
                  format,
                  ...(rawInput.expectedVersion !== undefined
                    ? { expectedVersion: rawInput.expectedVersion }
                    : {}),
                  ...(rawInput.versionMessage ? { message: rawInput.versionMessage } : {}),
                })
                return await buildPageResult(access, caller, res.page, {
                  notice: res.changed
                    ? `Updated marker section "${rawInput.markerId}" (v${res.page.version}).`
                    : `Marker section "${rawInput.markerId}" is already up to date.`,
                })
              }
              if (!rawInput.heading) {
                throw new ToolError('Pass `heading` or `markerId` for replace_section.')
              }
              const res = await client.replaceHeadingSection({
                pageId,
                heading: rawInput.heading,
                content: rawInput.body,
                format,
                ...(rawInput.expectedVersion !== undefined
                  ? { expectedVersion: rawInput.expectedVersion }
                  : {}),
                ...(rawInput.versionMessage ? { message: rawInput.versionMessage } : {}),
              })
              return await buildPageResult(access, caller, res.page, {
                notice: res.changed
                  ? `Updated section "${res.matchedHeading}" (v${res.page.version}).`
                  : `Section "${res.matchedHeading}" is already up to date.`,
              })
            }

            if (rawInput.action === 'append') {
              if (rawInput.body === undefined) throw new ToolError('Pass `body` for append.')
              const page = await client.appendPage({
                pageId,
                content: rawInput.body,
                format,
                ...(rawInput.expectedVersion !== undefined
                  ? { expectedVersion: rawInput.expectedVersion }
                  : {}),
                ...(rawInput.versionMessage ? { message: rawInput.versionMessage } : {}),
              })
              return await buildPageResult(access, caller, page, {
                notice: `Appended content to "${page.title}" (v${page.version}).`,
              })
            }

            if (rawInput.action === 'comment') {
              const body = rawInput.comment ?? rawInput.body
              if (!body) throw new ToolError('Pass `comment` text.')
              await client.addComment({
                pageId,
                content: body,
                format,
                ...(rawInput.parentCommentId ? { parentCommentId: rawInput.parentCommentId } : {}),
              })
              const page = await client.getPage(pageId)
              return await buildPageResult(access, caller, page, {
                notice: 'Posted comment.',
              })
            }

            if (!rawInput.filename) throw new ToolError('Pass `filename` to attach a file.')
            const bytes = rawInput.contentBase64
              ? new Uint8Array(Buffer.from(rawInput.contentBase64, 'base64'))
              : rawInput.contentText !== undefined
                ? new TextEncoder().encode(rawInput.contentText)
                : undefined
            if (!bytes) throw new ToolError('Pass `contentText` or `contentBase64`.')
            if (bytes.byteLength > MAX_INLINE_ATT_BYTES) {
              throw new ToolError(`Attachment exceeds ${MAX_INLINE_ATT_BYTES} bytes limit.`)
            }
            const uploaded = await client.uploadAttachment(pageId, {
              filename: rawInput.filename,
              bytes,
              ...(rawInput.mimeType ? { mimeType: rawInput.mimeType } : {}),
            })
            const page = await client.getPage(pageId)
            return await buildPageResult(access, caller, page, {
              notice: `Uploaded attachment "${uploaded.filename}".`,
            })
          } catch (error) {
            if (
              error instanceof ConfluenceApiError &&
              (error.status === 401 || error.status === 403)
            ) {
              return renderConnectPrompt(
                caller,
                `Your current Atlassian token returned ${error.status} from Confluence. Use an unscoped Atlassian API token or add Confluence write scopes.`,
              )
            }
            return mapConfluenceError(error)
          }
        },
        subject: ({ pageId, url, title, space }) => pageId ?? url ?? title ?? space,
      }),
    ],
  }
}
