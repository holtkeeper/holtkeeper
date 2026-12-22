import type { Principal } from '@holtkeeper/access'
import {
  type McpExtraContent,
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import type { MyFigmaConnectionView } from '@holtkeeper/api'
import {
  type DesignSpecNode,
  FigmaApiError,
  type FigmaProjectFile,
  collectSpecTokens,
  figmaNodeUrl,
  normalizeNodeId,
  parseFigmaUrl,
} from '@holtkeeper/figma'
import type { AuditActor } from '@holtkeeper/store'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import {
  type KnownFigmaFileMeta,
  type ResolvedFigmaCaller,
  UserFigmaInputError,
  userFigmaServiceFor,
} from '../figma/user-connection.ts'
import { FIGMA_APP_URI } from '../mcp-apps/bridge.ts'
import { figmaAppResource } from '../mcp-apps/figma-app.ts'

export const FIGMA_TOOL = 'figma'

const FIGMA_HELP = [
  '## `figma` — Personal Figma Design Hub',
  '',
  'Actions:',
  '- `files` — List accessible files from configured teams/projects plus recently viewed files.',
  '- `search` — Search by `query` inside a file (`fileKey` / `url`) or across all accessible files and indexed frames/components.',
  '- `inspect` — Inspect a `url` or `{ fileKey, nodeId }`: returns compact DesignSpec (Auto Layout → CSS Flexbox, colors, typography, radii, component variants), inline PNG preview, and interactive MCP App.',
  '- `tokens` — List file styles and local Variables (gracefully falls back to styles when Enterprise `file_variables:read` is unavailable).',
  '- `export` — Export `nodeIds` (or `nodeId`) as clean `svg` markup or `png` (`scale` 1–3).',
  '- `comments` — Read file or node comments (`unresolvedOnly` supported).',
  '- `post_comment` — Post a comment to a file or node (`comment`, optional `nodeId`).',
  '- `request_access` — Build a direct Figma link and ready-to-send access request message for a file.',
  '- `account` — Check status, connect/update personal Figma PAT (`token`), configure `teamIds` (IDs or team/project URLs), or `disconnect: true`.',
  '- `help` — Show this guide.',
  '',
  'Pass `refresh: true` on `inspect`, `search`, `tokens`, or `export` to bypass the 60s head cache and invalidate stale versioned entries when a file changed.',
].join('\n')

export interface FigmaToolsAccess {
  resolveCaller(): Promise<ResolvedFigmaCaller>
  accountStatus(): Promise<MyFigmaConnectionView>
  connectAccount(input: { token?: string; teamIds?: string[] }): Promise<MyFigmaConnectionView>
  disconnectAccount(): Promise<MyFigmaConnectionView>
  rememberFile(file: {
    fileKey: string
    name: string
    url?: string
    thumbnailUrl?: string
    lastModified?: string
  }): Promise<void>
  rememberKnownFile(meta: {
    fileKey: string
    name?: string
    seenByHandle?: string
    jiraKey?: string
    projectName?: string
    teamId?: string
  }): Promise<void>
  getKnownFile(fileKey: string): Promise<KnownFigmaFileMeta | undefined>
}

export function figmaToolsAccess(
  deps: ServerDeps,
  principal: Principal,
  options: { publicUrl?: string; actor?: AuditActor } = {},
): FigmaToolsAccess {
  const service = userFigmaServiceFor(deps)
  return {
    resolveCaller: () => service.resolveCaller(principal, options.publicUrl),
    accountStatus: () => service.status(principal, options.publicUrl),
    connectAccount: async (input) => {
      try {
        const connected = await service.connect(principal, input, options.publicUrl)
        if (options.actor) {
          await deps.store.audit
            ?.append({
              at: deps.now().toISOString(),
              actor: options.actor,
              via: 'api',
              action: 'user.figma_connect',
              target: { type: 'user', id: principal.id },
              outcome: 'ok',
              ...(connected.account?.handle
                ? { details: { figmaHandle: connected.account.handle } }
                : {}),
            })
            .catch(() => undefined)
        }
        return connected
      } catch (error) {
        if (error instanceof UserFigmaInputError) throw new ToolError(error.message)
        throw error
      }
    },
    disconnectAccount: async () => {
      const disconnected = await service.disconnect(principal, options.publicUrl)
      if (options.actor) {
        await deps.store.audit
          ?.append({
            at: deps.now().toISOString(),
            actor: options.actor,
            via: 'api',
            action: 'user.figma_disconnect',
            target: { type: 'user', id: principal.id },
            outcome: 'ok',
          })
          .catch(() => undefined)
      }
      return disconnected
    },
    rememberFile: (file) => service.rememberFile(principal.id, file),
    rememberKnownFile: (meta) => service.rememberKnownFile(meta),
    getKnownFile: (fileKey) => service.getKnownFile(fileKey),
  }
}

function renderConnectView(caller: ResolvedFigmaCaller, reason: string): McpToolResult {
  const lines = [
    '## Personal Figma token required',
    '',
    reason,
    '',
    `1. Create a Personal Access Token in Figma (**Settings → Security → Personal access tokens**): ${caller.tokenHelpUrl}`,
    '2. Recommended scopes: `file_content:read`, `file_comments:read`, `file_variables:read`, `library_content:read`.',
    caller.accountSettingsUrl
      ? `3. Paste it into the interactive Figma card above, or open **Account › Connect agents**: ${caller.accountSettingsUrl}`
      : '3. Paste it into the interactive Figma card above, or call `figma` with `action: "account"` and `token`.',
  ]
  return {
    text: lines.join('\n'),
    structuredContent: {
      view: 'connect',
      reason,
      auth: {
        tokenHelpUrl: caller.tokenHelpUrl,
        teamIds: caller.teamIds,
        ...(caller.accountSettingsUrl ? { accountSettingsUrl: caller.accountSettingsUrl } : {}),
      },
    },
  }
}

async function renderAccessRequest(
  access: FigmaToolsAccess,
  fileKey: string,
  nodeId?: string,
  title?: string,
): Promise<McpToolResult> {
  const known = await access.getKnownFile(fileKey)
  const fileName = title ?? known?.name
  const url = figmaNodeUrl(fileKey, nodeId, fileName)
  const requestMessage = `Hi! Could you grant me view access to the Figma file ${fileName ? `"${fileName}"` : fileKey}? ${url}`
  const lines = [
    `## Access required for Figma file \`${fileKey}\``,
    '',
    'Your Figma token does not have permission to read this file (`403 Forbidden`).',
    `Open it in Figma to click **Request access**: ${url}`,
  ]
  if (known?.seenByHandle) lines.push(`- Previously accessed by: **${known.seenByHandle}**`)
  if (known?.projectName) lines.push(`- Project: **${known.projectName}**`)
  if (known?.jiraKeys.length) lines.push(`- Linked Jira issue(s): ${known.jiraKeys.join(', ')}`)
  lines.push('', 'Ready-to-send request:', `> ${requestMessage}`)
  return {
    text: lines.join('\n'),
    structuredContent: {
      view: 'request_access',
      fileKey,
      ...(nodeId ? { nodeId } : {}),
      ...(fileName ? { fileName } : {}),
      url,
      requestMessage,
      ...(known ? { knownContext: known } : {}),
    },
  }
}

function renderSpecTree(node: DesignSpecNode, depth = 0, lines: string[] = []): string[] {
  const indent = '  '.repeat(depth)
  const size = node.bounds ? ` (${node.bounds.width}×${node.bounds.height})` : ''
  const layout = node.layout
    ? ` [${node.layout.display}: ${node.layout.flexDirection}${node.layout.gap ? `, gap ${node.layout.gap}px` : ''}${node.layout.padding ? `, pad ${node.layout.padding}` : ''}]`
    : ''
  const text = node.text ? ` — "${node.text.replaceAll('\n', ' ').slice(0, 60)}"` : ''
  const color = node.css.color ?? node.css.background
  const colorPart = color ? ` · ${color}` : ''
  lines.push(
    `${indent}- \`${node.id}\` **${node.name}** (${node.type})${size}${layout}${colorPart}${text}`,
  )
  if (depth < 4) {
    for (const child of node.children ?? []) {
      if (lines.length >= 90) break
      renderSpecTree(child, depth + 1, lines)
    }
  }
  return lines
}

function resolveTarget(input: { url?: string; fileKey?: string; nodeId?: string }): {
  fileKey?: string
  nodeId?: string
  title?: string
} {
  if (input.url) {
    const parsed = parseFigmaUrl(input.url)
    if (!parsed) throw new ToolError(`Invalid Figma URL: "${input.url}".`)
    return {
      fileKey: parsed.fileKey,
      nodeId: normalizeNodeId(input.nodeId) ?? parsed.nodeId,
      ...(parsed.title ? { title: parsed.title } : {}),
    }
  }
  const key = input.fileKey?.trim()
  const nodeId = normalizeNodeId(input.nodeId)
  return {
    ...(key ? { fileKey: key } : {}),
    ...(nodeId ? { nodeId } : {}),
  }
}

async function listAccessibleFiles(caller: ResolvedFigmaCaller): Promise<FigmaProjectFile[]> {
  const client = caller.client
  if (!client) return []
  const byKey = new Map<string, FigmaProjectFile>()
  const add = (file: FigmaProjectFile) => {
    if (!byKey.has(file.key)) byKey.set(file.key, file)
  }

  for (const teamId of caller.teamIds) {
    // oxlint-disable-next-line no-await-in-loop -- bounded per configured team
    const projects = await client.listTeamProjects(teamId).catch(() => [])
    for (const project of projects) {
      // oxlint-disable-next-line no-await-in-loop -- bounded per team project
      const files = await client
        .listProjectFiles(project.id, { projectName: project.name, teamId })
        .catch(() => [])
      for (const file of files) add(file)
    }
  }

  for (const projectId of caller.projectIds) {
    // oxlint-disable-next-line no-await-in-loop -- bounded per configured project
    const files = await client.listProjectFiles(projectId).catch(() => [])
    for (const file of files) add(file)
  }

  for (const recent of caller.recentFiles) {
    add({
      key: recent.fileKey,
      name: recent.name,
      url: recent.url,
      ...(recent.thumbnailUrl ? { thumbnailUrl: recent.thumbnailUrl } : {}),
      ...(recent.lastModified ? { lastModified: recent.lastModified } : {}),
    })
  }

  return [...byKey.values()]
}

export function figmaToolset(access: FigmaToolsAccess): RegistryToolset {
  return {
    name: 'figma',
    instructions:
      'Use `figma` to inspect design URLs/nodes (returns CSS Flexbox, colors, typography, tokens and an inline PNG preview), list/search accessible files and layers, export SVG/PNG, read or post comments, request access on 403, or connect a personal Figma token.',
    resources: [figmaAppResource],
    tools: [
      defineTool({
        name: FIGMA_TOOL,
        description:
          'Personal Figma hub: `files`, `search` (in-file or cross-file), `inspect` (Auto Layout CSS + tokens + PNG preview), `tokens`, `export` (`svg`/`png`), `comments`, `post_comment`, `request_access`, `account`, or `help`.',
        input: z.object({
          action: z
            .enum([
              'help',
              'inspect',
              'search',
              'files',
              'tokens',
              'export',
              'comments',
              'post_comment',
              'request_access',
              'account',
            ])
            .optional()
            .describe('Action to run (auto-inferred from arguments when omitted)'),
          url: z.string().trim().min(1).optional().describe('Figma design/file/proto URL'),
          fileKey: z.string().trim().min(1).optional().describe('Figma file key'),
          nodeId: z.string().trim().min(1).optional().describe('Node ID like 12:34 or 12-34'),
          nodeIds: z
            .array(z.string().trim().min(1))
            .max(10)
            .optional()
            .describe('Node IDs to export'),
          query: z.string().trim().min(1).optional().describe('Search query'),
          format: z.enum(['svg', 'png']).optional().describe('Export format (default png)'),
          scale: z.number().min(0.5).max(3).optional().describe('PNG export scale (1–3)'),
          depth: z.number().int().min(1).max(8).optional().describe('Inspect tree depth'),
          unresolvedOnly: z.boolean().optional().describe('Filter to unresolved comments'),
          comment: z
            .string()
            .trim()
            .min(1)
            .max(4000)
            .optional()
            .describe('Comment message to post'),
          refresh: z.boolean().optional().describe('Bypass head cache and re-check file version'),
          token: z
            .string()
            .trim()
            .max(2000)
            .optional()
            .describe('Personal Figma token for account'),
          teamIds: z
            .array(z.string().trim().max(500))
            .max(30)
            .optional()
            .describe('Figma team/project IDs or URLs'),
          disconnect: z.boolean().optional().describe('Disconnect personal Figma token'),
        }),
        readOnly: false,
        ui: {
          resourceUri: FIGMA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (raw): Promise<McpToolResult> => {
          const action =
            raw.action ??
            (raw.token || raw.teamIds || raw.disconnect
              ? 'account'
              : raw.comment
                ? 'post_comment'
                : raw.nodeIds?.length
                  ? 'export'
                  : raw.url || raw.fileKey
                    ? raw.query
                      ? 'search'
                      : 'inspect'
                    : raw.query
                      ? 'search'
                      : 'files')

          if (action === 'help') {
            return { text: FIGMA_HELP, structuredContent: { view: 'help' } }
          }

          if (action === 'account') {
            if (raw.disconnect) {
              const st = await access.disconnectAccount()
              return {
                text: 'Personal Figma token disconnected.',
                structuredContent: { view: 'account', ...st },
              }
            }
            if (raw.token !== undefined || raw.teamIds !== undefined) {
              const st = await access.connectAccount({
                ...(raw.token !== undefined ? { token: raw.token } : {}),
                ...(raw.teamIds !== undefined ? { teamIds: raw.teamIds } : {}),
              })
              const label = st.account?.handle ? ` as ${st.account.handle}` : ''
              return {
                text: `Personal Figma settings saved${label}. Configured ${st.teamIds.length} team(s) and ${st.projectIds.length} project(s).`,
                structuredContent: {
                  view: 'files',
                  notice: `Connected${label}.`,
                  files: st.recentFiles.map((f) => ({ ...f, key: f.fileKey })),
                  account: st.account,
                  teamIds: st.teamIds,
                  projectIds: st.projectIds,
                },
              }
            }
            const st = await access.accountStatus()
            return {
              text: st.connected
                ? `Connected to Figma as **${st.account?.handle ?? 'unknown'}** (${st.teamIds.length} team(s), ${st.projectIds.length} project(s), ${st.recentFiles.length} recent file(s)).`
                : 'No personal Figma token connected yet.',
              structuredContent: { view: 'account', ...st },
            }
          }

          if (action === 'request_access') {
            const target = resolveTarget(raw)
            if (!target.fileKey) {
              throw new ToolError('Pass `url` or `fileKey` for `request_access`.')
            }
            return renderAccessRequest(access, target.fileKey, target.nodeId, target.title)
          }

          const caller = await access.resolveCaller()
          if (!caller.connected || !caller.client) {
            return renderConnectView(
              caller,
              'Connect your personal Figma access token to inspect, search, or export designs.',
            )
          }
          const client = caller.client

          if (action === 'files') {
            const files = await listAccessibleFiles(caller)
            const lines = [
              `## Accessible Figma files (${files.length})`,
              ...(caller.teamIds.length === 0 && caller.projectIds.length === 0
                ? [
                    '_No team or project URLs configured yet — showing recently inspected files only. Configure `teamIds` in Account › Connect agents or via `figma({ action: "account", teamIds: [...] })`._',
                  ]
                : []),
              '',
              ...(files.length
                ? files.map(
                    (f) =>
                      `- **${f.name}** (\`${f.key}\`)${f.projectName ? ` · ${f.projectName}` : ''} — ${f.url}`,
                  )
                : ['No files found yet.']),
            ]
            return {
              text: lines.join('\n'),
              structuredContent: {
                view: 'files',
                files,
                teamIds: caller.teamIds,
                projectIds: caller.projectIds,
              },
            }
          }

          if (action === 'search') {
            const needle = (raw.query ?? '').trim().toLowerCase()
            if (!needle) throw new ToolError('Pass `query` to search Figma files or layers.')
            const target = resolveTarget(raw)
            const matches: Array<{
              kind: 'file' | 'layer'
              fileKey: string
              fileName: string
              nodeId?: string
              name: string
              path: string
              url: string
            }> = []

            const filesToSearch = target.fileKey
              ? [{ key: target.fileKey, name: target.title ?? target.fileKey }]
              : await listAccessibleFiles(caller)

            const rankedFiles = filesToSearch.filter((f) => f.name.toLowerCase().includes(needle))
            for (const f of rankedFiles) {
              matches.push({
                kind: 'file',
                fileKey: f.key,
                fileName: f.name,
                name: f.name,
                path: 'File',
                url: figmaNodeUrl(f.key, undefined, f.name),
              })
            }

            const layerCandidates = target.fileKey
              ? filesToSearch
              : [
                  ...rankedFiles.slice(0, 4),
                  ...filesToSearch
                    .filter((f) => !rankedFiles.some((r) => r.key === f.key))
                    .slice(0, 4),
                ]

            for (const file of layerCandidates) {
              try {
                // oxlint-disable-next-line no-await-in-loop -- bounded candidate indexing
                const indexed = await client.getFileIndex(file.key, { refresh: raw.refresh })
                const hitEntries = indexed.entries.filter(
                  (e) =>
                    e.name.toLowerCase().includes(needle) ||
                    e.path.toLowerCase().includes(needle) ||
                    (e.textSnippet?.toLowerCase().includes(needle) ?? false),
                )
                for (const entry of hitEntries.slice(0, 20)) {
                  matches.push({
                    kind: 'layer',
                    fileKey: file.key,
                    fileName: indexed.head.name,
                    nodeId: entry.nodeId,
                    name: entry.name,
                    path: `${indexed.head.name} / ${entry.path}`,
                    url: figmaNodeUrl(file.key, entry.nodeId, indexed.head.name),
                  })
                  if (matches.length >= 60) break
                }
              } catch (error) {
                if (error instanceof FigmaApiError && error.status === 403 && target.fileKey) {
                  return renderAccessRequest(access, file.key, target.nodeId, target.title)
                }
              }
              if (matches.length >= 60) break
            }

            const lines = [`## Figma search results for "${raw.query}" (${matches.length})`, '']
            if (!matches.length) {
              lines.push('No matching files or layers found.')
            } else {
              for (const m of matches.slice(0, 40)) {
                lines.push(
                  `- [${m.kind}] **${m.name}** (\`${m.fileKey}\`${m.nodeId ? ` node \`${m.nodeId}\`` : ''}) — ${m.path} (${m.url})`,
                )
              }
            }
            return {
              text: lines.join('\n'),
              structuredContent: {
                view: 'search',
                query: raw.query,
                matches,
                ...(target.fileKey ? { fileKey: target.fileKey } : {}),
              },
            }
          }

          const target = resolveTarget(raw)
          if (!target.fileKey) {
            throw new ToolError('Pass `url` or `fileKey` for this Figma action.')
          }
          const fileKey = target.fileKey

          try {
            if (action === 'inspect') {
              const result = await client.inspectNode(fileKey, target.nodeId, {
                ...(raw.depth !== undefined ? { depth: raw.depth } : {}),
                includePreview: true,
                refresh: raw.refresh,
              })
              await access.rememberFile({
                fileKey: result.fileKey,
                name: result.fileName,
                url: figmaNodeUrl(result.fileKey, undefined, result.fileName),
                ...(result.thumbnailUrl ? { thumbnailUrl: result.thumbnailUrl } : {}),
                lastModified: result.lastModified,
              })
              await access.rememberKnownFile({
                fileKey: result.fileKey,
                name: result.fileName,
                ...(caller.account?.handle ? { seenByHandle: caller.account.handle } : {}),
              })

              const extraContent: McpExtraContent[] = []
              let previewDataUrl: string | undefined
              const pngItems = await client
                .exportPngBase64(result.fileKey, [result.nodeId], {
                  scale: 1,
                  refresh: raw.refresh,
                })
                .catch(() => [])
              const png = pngItems[0]
              if (png?.base64) {
                const mime = png.mimeType ?? 'image/png'
                extraContent.push({ type: 'image', data: png.base64, mimeType: mime })
                previewDataUrl = `data:${mime};base64,${png.base64}`
              }

              const extractedTokens = collectSpecTokens(result.spec)
              const cssLines = Object.entries(result.spec.css).map(([k, v]) => `  ${k}: ${v};`)
              const lines = [
                `## ${result.fileName} / ${result.nodeName}`,
                `File \`${result.fileKey}\` · Node \`${result.nodeId}\` · v${result.version}${result.cached ? ' (cached)' : ''} · ${result.url}`,
                '',
                '### Root CSS',
                '```css',
                ...(cssLines.length ? cssLines : ['  /* no extracted CSS */']),
                '```',
                '',
                '### Layer tree',
                ...renderSpecTree(result.spec),
              ]
              if (extractedTokens.colors.length) {
                lines.push('', `Colors: ${extractedTokens.colors.slice(0, 12).join(', ')}`)
              }
              if (extractedTokens.typography.length) {
                lines.push(`Typography: ${extractedTokens.typography.slice(0, 8).join(' · ')}`)
              }
              return {
                text: lines.join('\n'),
                ...(extraContent.length ? { extraContent } : {}),
                structuredContent: {
                  view: 'inspect',
                  ...result,
                  extractedTokens,
                  ...(previewDataUrl ? { previewDataUrl } : {}),
                },
              }
            }

            if (action === 'tokens') {
              const tokens = await client.getTokens(fileKey, { refresh: raw.refresh })
              const lines = [
                `## Design tokens: ${tokens.fileName} (v${tokens.version})`,
                ...(tokens.variablesScopeError ? ['', `> ${tokens.variablesScopeError}`] : []),
                '',
                `### Styles (${tokens.styles.length})`,
                ...(tokens.styles.length
                  ? tokens.styles
                      .slice(0, 50)
                      .map(
                        (s) =>
                          `- **${s.name}** (${s.styleType})${s.description ? ` — ${s.description}` : ''}`,
                      )
                  : ['None.']),
              ]
              if (tokens.variables.length) {
                lines.push('', `### Variables (${tokens.variables.length})`)
                for (const v of tokens.variables.slice(0, 50)) {
                  lines.push(
                    `- \`${v.name}\` (${v.resolvedType}${v.collectionName ? `, ${v.collectionName}` : ''})`,
                  )
                }
              }
              return {
                text: lines.join('\n'),
                structuredContent: { view: 'tokens', ...tokens },
              }
            }

            if (action === 'export') {
              const rawIds = raw.nodeIds?.length
                ? raw.nodeIds
                : target.nodeId
                  ? [target.nodeId]
                  : []
              const nodeIds = rawIds.map((id) => normalizeNodeId(id) ?? id)
              if (!nodeIds.length) {
                throw new ToolError('Pass `nodeId`, `nodeIds`, or a Figma `url` with `node-id`.')
              }
              const format = raw.format ?? 'png'
              if (format === 'svg') {
                const svgItems = await client.exportSvgText(fileKey, nodeIds, {
                  refresh: raw.refresh,
                })
                const lines = [`## Exported SVG (${svgItems.length})`]
                for (const item of svgItems) {
                  if (item.svg) {
                    lines.push('', `### Node \`${item.nodeId}\``, '```svg', item.svg, '```')
                  } else {
                    lines.push(`- Node \`${item.nodeId}\`: ${item.url ?? 'unavailable'}`)
                  }
                }
                return {
                  text: lines.join('\n'),
                  structuredContent: {
                    view: 'export',
                    fileKey,
                    format: 'svg',
                    svgItems,
                    notice: `Exported ${svgItems.length} SVG node(s).`,
                  },
                }
              }
              const scale = raw.scale ?? 2
              const pngItems = await client.exportPngBase64(fileKey, nodeIds, {
                scale,
                refresh: raw.refresh,
              })
              const extraContent: McpExtraContent[] = []
              for (const item of pngItems) {
                if (item.base64) {
                  extraContent.push({
                    type: 'image',
                    data: item.base64,
                    mimeType: item.mimeType ?? 'image/png',
                  })
                }
              }
              const lines = [
                `## Exported PNG @${scale}x (${pngItems.length})`,
                ...pngItems.map(
                  (item) =>
                    `- Node \`${item.nodeId}\`: ${item.base64 ? 'attached inline' : (item.url ?? 'unavailable')}`,
                ),
              ]
              return {
                text: lines.join('\n'),
                ...(extraContent.length ? { extraContent } : {}),
                structuredContent: {
                  view: 'export',
                  fileKey,
                  format: 'png',
                  scale,
                  images: pngItems.map((i) => ({ nodeId: i.nodeId, url: i.url })),
                  notice: `Exported ${pngItems.length} PNG node(s) @${scale}x.`,
                },
              }
            }

            if (action === 'comments') {
              const all = await client.listComments(fileKey)
              const filtered = all.filter(
                (c) =>
                  (!target.nodeId || c.nodeId === target.nodeId) &&
                  (!raw.unresolvedOnly || !c.resolvedAt),
              )
              const lines = [`## Figma comments (${filtered.length})`, '']
              if (!filtered.length) lines.push('No matching comments.')
              for (const c of filtered.slice(0, 60)) {
                lines.push(
                  `- **${c.author}** (${c.createdAt.slice(0, 16)}${c.nodeId ? ` · node \`${c.nodeId}\`` : ''}${c.resolvedAt ? ' · resolved' : ''}): ${c.message}`,
                )
              }
              return {
                text: lines.join('\n'),
                structuredContent: { view: 'comments', fileKey, comments: filtered },
              }
            }

            if (action === 'post_comment') {
              if (!raw.comment) throw new ToolError('Pass `comment` text to post.')
              await client.postComment(fileKey, raw.comment, target.nodeId)
              const all = await client.listComments(fileKey)
              return {
                text: `Posted comment to Figma file \`${fileKey}\`.`,
                structuredContent: {
                  view: 'comments',
                  fileKey,
                  comments: all,
                  notice: 'Comment posted.',
                },
              }
            }
          } catch (error) {
            if (error instanceof FigmaApiError && error.status === 403) {
              return renderAccessRequest(access, fileKey, target.nodeId, target.title)
            }
            if (error instanceof FigmaApiError) throw new ToolError(error.message)
            throw error
          }

          return { text: FIGMA_HELP, structuredContent: { view: 'help' } }
        },
        subject: ({ fileKey, url, query }) => fileKey ?? url ?? query,
      }),
    ],
  }
}
