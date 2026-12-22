import type { Principal } from '@holtkeeper/access'
import {
  type McpExtraContent,
  type McpToolResult,
  type RegistryToolset,
  ToolError,
  defineTool,
} from '@holtkeeper/agent-tools'
import {
  type DesignSpecAsset,
  type DesignSpecNode,
  FigmaApiError,
  type FigmaProjectFile,
  collectSpecAssets,
  collectSpecCssNotes,
  collectSpecTokens,
  figmaNodeUrl,
  normalizeNodeId,
  parseExportSize,
  parseFigmaUrl,
} from '@holtkeeper/figma'
import type { AuditActor } from '@holtkeeper/store'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import { type StagedFigmaExport, stageFigmaExport } from '../figma/exports.ts'
import { figmaIndexerFor } from '../figma/indexer.ts'
import {
  type KnownFigmaFileMeta,
  type ResolvedFigmaCaller,
  userFigmaServiceFor,
} from '../figma/user-connection.ts'
import { FIGMA_APP_URI } from '../mcp-apps/bridge.ts'
import { figmaAppResource } from '../mcp-apps/figma-app.ts'

const FIGMA_INSPECT_TOOL = 'figma_inspect'
const FIGMA_EXPORT_TOOL = 'figma_export'
const FIGMA_FIND_TOOL = 'figma_find'

const INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_INLINE_EXPORT_BYTES = 1536 * 1024

export interface FigmaToolsAccess {
  resolveCaller(): Promise<ResolvedFigmaCaller>
  stageExport(input: {
    bytes: Uint8Array
    mimeType: string
    filename: string
    extension: string
  }): Promise<StagedFigmaExport>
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
  triggerIndex?(): void
}

export function figmaToolsAccess(
  deps: ServerDeps,
  principal: Principal,
  options: { publicUrl?: string; actor?: AuditActor } = {},
): FigmaToolsAccess {
  const service = userFigmaServiceFor(deps)
  return {
    resolveCaller: () => service.resolveCaller(principal, options.publicUrl),
    stageExport: (input) =>
      stageFigmaExport(deps, {
        ...input,
        ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
      }),
    rememberFile: (file) => service.rememberFile(principal.id, file),
    rememberKnownFile: (meta) => service.rememberKnownFile(meta),
    getKnownFile: (fileKey) => service.getKnownFile(fileKey),
    triggerIndex: () => figmaIndexerFor(deps).triggerBackground(),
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
      ? `3. Save it in Holtkeeper **Account › Connect agents**: ${caller.accountSettingsUrl}`
      : '3. Save it in Holtkeeper **Account › Connect agents → Personal Figma token**.',
    '4. Call this tool again (or click **Retry** on the card).',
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
  const layoutParts: string[] = []
  if (node.layout?.display) layoutParts.push(`${node.layout.display}: ${node.layout.flexDirection}`)
  if (node.layout?.gap) layoutParts.push(`gap ${node.layout.gap}px`)
  if (node.layout?.padding) layoutParts.push(`pad ${node.layout.padding}`)
  if (node.layout?.position === 'absolute') layoutParts.push('absolute')
  if (node.layout?.sizing?.horizontal) layoutParts.push(`w:${node.layout.sizing.horizontal}`)
  if (node.layout?.sizing?.vertical) layoutParts.push(`h:${node.layout.sizing.vertical}`)
  const layout = layoutParts.length ? ` [${layoutParts.join(', ')}]` : ''
  const asset = node.assetKind
    ? ` <${node.assetKind}${node.imageRef ? `:${node.imageRef.slice(0, 8)}` : ''}>`
    : ''
  const flags: string[] = []
  if (node.figma?.corners?.smoothing) {
    flags.push(`squircle ${Math.round(node.figma.corners.smoothing * 100)}%`)
  }
  if (node.type === 'TEXT' && node.imageRef) flags.push('text-image-fill')
  if (node.figma?.mask) flags.push(`mask:${node.figma.mask.maskType}`)
  if (node.figma?.strokes?.align && node.figma.strokes.align !== 'INSIDE') {
    flags.push(`stroke:${node.figma.strokes.align}`)
  }
  const flagPart = flags.length ? ` [${flags.join(', ')}]` : ''
  const text = node.text ? ` — "${node.text.replaceAll('\n', ' ').slice(0, 60)}"` : ''
  const color = node.css.color ?? node.css.background
  const colorPart = color ? ` · ${color}` : ''
  lines.push(
    `${indent}- \`${node.id}\` **${node.name}** (${node.type})${size}${layout}${asset}${flagPart}${colorPart}${text}`,
  )
  if (depth < 4) {
    for (const child of node.children ?? []) {
      if (lines.length >= 90) break
      renderSpecTree(child, depth + 1, lines)
    }
  }
  return lines
}

function renderAssetsMarkdown(assets: readonly DesignSpecAsset[]): string[] {
  if (!assets.length) return []
  const lines = ['', `### Assets to export (${assets.length})`]
  for (const a of assets.slice(0, 25)) {
    const dim = a.width && a.height ? ` ${a.width}×${a.height}` : ''
    const ref = a.imageRef ? ` · imageRef \`${a.imageRef}\`` : ''
    lines.push(
      `- \`${a.nodeId}\` **${a.name}** (${a.assetKind}${dim})${ref} — suggested: ${a.suggestedFormats.join('/')}`,
    )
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

  for (const cached of caller.cachedCatalogFiles) {
    add(cached)
  }

  if (
    caller.cachedCatalogFiles.length === 0 &&
    (caller.teamIds.length > 0 || caller.projectIds.length > 0)
  ) {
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

const fmtBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / (1024 * 1024)).toFixed(2)} MB`

export function figmaToolset(access: FigmaToolsAccess): RegistryToolset {
  return {
    name: 'figma',
    instructions:
      'Use `figma_inspect` for Auto Layout CSS, styles, tokens, assets, comments and inline PNG preview; `figma_export` for SVGO-optimized SVG, PNG/WebP/AVIF (supports `size`: "2x", "512h", "800w", "512x512") or original image fills; `figma_find` to list/search files or build access requests. All Figma tools are read-only and use the caller’s personal token configured in Account settings.',
    resources: [figmaAppResource],
    tools: [
      defineTool({
        name: FIGMA_INSPECT_TOOL,
        description:
          'Inspect a Figma URL/node (`mode: "spec"`, default) with full CSS layout (FILL/HUG/ABSOLUTE, min/max, gradients, strokes, boundVariables, imageFills, mixed textSegments), detected exportable assets and inline PNG preview; or read file styles/variables (`mode: "tokens"`) or comments (`mode: "comments"`).',
        input: z.object({
          url: z.string().trim().min(1).optional().describe('Figma design/file/proto URL'),
          fileKey: z.string().trim().min(1).optional().describe('Figma file key'),
          nodeId: z.string().trim().min(1).optional().describe('Node ID like 12:34 or 12-34'),
          mode: z
            .enum(['spec', 'tokens', 'comments'])
            .optional()
            .describe('What to read: "spec" (default), "tokens", or "comments"'),
          depth: z
            .number()
            .int()
            .min(1)
            .max(8)
            .optional()
            .describe('Inspect tree depth (default 5)'),
          unresolvedOnly: z
            .boolean()
            .optional()
            .describe('When mode="comments", filter to unresolved comments'),
          refresh: z
            .boolean()
            .optional()
            .describe('Bypass 60s head cache and re-check file version'),
        }),
        readOnly: true,
        ui: {
          resourceUri: FIGMA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (raw): Promise<McpToolResult> => {
          const caller = await access.resolveCaller()
          if (!caller.connected || !caller.client) {
            return renderConnectView(
              caller,
              'Connect your personal Figma access token in Account settings to inspect designs, styles, tokens, or comments.',
            )
          }
          const target = resolveTarget(raw)
          if (!target.fileKey) {
            throw new ToolError('Pass `url` or `fileKey` to inspect a Figma design.')
          }
          const fileKey = target.fileKey
          const mode = raw.mode ?? 'spec'
          const client = caller.client

          try {
            if (mode === 'tokens') {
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

            if (mode === 'comments') {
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
            if (!(await client.getCachedFileIndex(result.fileKey))) {
              access.triggerIndex?.()
            }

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
            const assets = collectSpecAssets(result.spec)
            const cssNotes = collectSpecCssNotes(result.spec)
            const cssLines = Object.entries(result.spec.css).map(([k, v]) => `  ${k}: ${v};`)
            const lines = [
              `## ${result.fileName} / ${result.nodeName}`,
              `File \`${result.fileKey}\` · Node \`${result.nodeId}\` · v${result.version}${result.cached ? ' (cached)' : ''} · ${result.url}`,
              '',
              '### Root CSS',
              '```css',
              ...(cssLines.length ? cssLines : ['  /* no extracted CSS */']),
              '```',
            ]
            if (cssNotes.length > 0) {
              lines.push('', '### CSS fidelity notes')
              for (const n of cssNotes) {
                lines.push(`- \`${n.nodeId}\` **${n.name}**: ${n.note}`)
              }
            }
            if (result.spec.figma && Object.keys(result.spec.figma).length > 0) {
              lines.push(
                '',
                '### Root Figma properties',
                '```json',
                JSON.stringify(result.spec.figma, null, 2),
                '```',
              )
            }
            lines.push(
              '',
              '### Layer tree',
              ...renderSpecTree(result.spec),
              ...renderAssetsMarkdown(assets),
            )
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
                assets,
                cssNotes,
                extractedTokens,
                ...(previewDataUrl ? { previewDataUrl } : {}),
              },
            }
          } catch (error) {
            if (error instanceof FigmaApiError && error.status === 403) {
              return renderAccessRequest(access, fileKey, target.nodeId, target.title)
            }
            if (error instanceof FigmaApiError) throw new ToolError(error.message)
            throw error
          }
        },
        subject: ({ fileKey, url, mode }) => fileKey ?? url ?? mode ?? 'spec',
      }),

      defineTool({
        name: FIGMA_EXPORT_TOOL,
        description:
          'Export Figma nodes or original image fills. Supports `format`: "svg" (SVGO-optimized, flags embedded rasters & >50 KB), "webp", "avif", "png", or "original" (raw untouched upload via `imageRef`). Use `size` like "2x", "512h", "800w", or "512x512". Returns signed download URLs (15m TTL) plus inline previews for small assets.',
        input: z.object({
          url: z.string().trim().min(1).optional().describe('Figma design/file/proto URL'),
          fileKey: z.string().trim().min(1).optional().describe('Figma file key'),
          nodeId: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Single node ID like 12:34 or 12-34'),
          nodeIds: z
            .array(z.string().trim().min(1))
            .max(10)
            .optional()
            .describe('Node IDs to export (up to 10)'),
          imageRef: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Figma IMAGE fill imageRef from figma_inspect for original raster export'),
          format: z
            .enum(['svg', 'webp', 'avif', 'png', 'original'])
            .optional()
            .describe(
              'Output format: "svg" (SVGO), "webp", "avif", "png" (default), or "original"',
            ),
          size: z
            .string()
            .trim()
            .min(1)
            .max(32)
            .optional()
            .describe(
              'Target size: scale ("1x", "2x", "3x", "4x"), width ("800w"), height ("512h"), or box ("512x512")',
            ),
          source: z
            .enum(['rendered', 'original'])
            .optional()
            .describe(
              '"rendered" (Figma node render) or "original" (source image fill; auto when imageRef is passed)',
            ),
          quality: z
            .number()
            .int()
            .min(1)
            .max(100)
            .optional()
            .describe('Compression quality 1–100 for webp/avif'),
          refresh: z
            .boolean()
            .optional()
            .describe('Bypass 60s head cache and re-check file version'),
        }),
        readOnly: true,
        ui: {
          resourceUri: FIGMA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (raw): Promise<McpToolResult> => {
          const caller = await access.resolveCaller()
          if (!caller.connected || !caller.client) {
            return renderConnectView(
              caller,
              'Connect your personal Figma access token in Account settings to export assets.',
            )
          }
          const target = resolveTarget(raw)
          if (!target.fileKey) {
            throw new ToolError('Pass `url` or `fileKey` to export from Figma.')
          }
          const fileKey = target.fileKey
          const format = raw.format ?? (raw.imageRef ? 'original' : 'png')
          const client = caller.client

          if (raw.size) {
            try {
              parseExportSize(raw.size)
            } catch (error) {
              throw new ToolError(error instanceof Error ? error.message : String(error))
            }
          }

          try {
            if (format === 'svg') {
              const rawIds = raw.nodeIds?.length
                ? raw.nodeIds
                : target.nodeId
                  ? [target.nodeId]
                  : []
              const nodeIds = rawIds.map((id) => normalizeNodeId(id) ?? id)
              if (!nodeIds.length) {
                throw new ToolError('Pass `nodeId`, `nodeIds`, or a Figma `url` with `node-id`.')
              }
              const items = await client.exportSvgText(fileKey, nodeIds, { refresh: raw.refresh })
              const enriched = []
              const lines = [`## Exported SVG (SVGO-optimized, ${items.length})`]
              for (const item of items) {
                let downloadUrl: string | undefined
                let filename: string | undefined
                if (item.svg) {
                  // oxlint-disable-next-line no-await-in-loop -- bounded up to 10 nodes
                  const staged = await access.stageExport({
                    bytes: new TextEncoder().encode(item.svg),
                    mimeType: 'image/svg+xml',
                    filename: `node-${item.nodeId.replace(/:/g, '-')}`,
                    extension: 'svg',
                  })
                  downloadUrl = staged.downloadUrl
                  filename = staged.filename
                  const stats =
                    item.originalBytes !== undefined && item.optimizedBytes !== undefined
                      ? `${fmtBytes(item.originalBytes)} → ${fmtBytes(item.optimizedBytes)} (-${item.savedPercent ?? 0}%)`
                      : fmtBytes(Buffer.byteLength(item.svg, 'utf8'))
                  lines.push('', `### Node \`${item.nodeId}\` (${stats})`)
                  if (item.rasterSuggestion)
                    lines.push(`> **Recommendation:** ${item.rasterSuggestion}`)
                  if (downloadUrl) lines.push(`Download (15m): ${downloadUrl}`)
                  lines.push('```svg', item.svg, '```')
                } else {
                  lines.push(`- Node \`${item.nodeId}\`: ${item.url ?? 'unavailable'}`)
                }
                enriched.push({
                  ...item,
                  ...(downloadUrl ? { downloadUrl } : {}),
                  ...(filename ? { filename } : {}),
                })
              }
              return {
                text: lines.join('\n'),
                structuredContent: {
                  view: 'export',
                  fileKey,
                  format: 'svg',
                  svgItems: enriched,
                  notice: `Exported ${items.length} SVGO-optimized SVG node(s).`,
                },
              }
            }

            if (raw.imageRef && (format === 'original' || raw.source !== 'rendered')) {
              const asset = await client.renderRasterAsset(
                fileKey,
                {
                  imageRef: raw.imageRef,
                  ...(target.nodeId ? { nodeId: target.nodeId } : {}),
                },
                {
                  format,
                  source: 'original',
                  ...(raw.size ? { size: raw.size } : {}),
                  ...(raw.quality !== undefined ? { quality: raw.quality } : {}),
                  refresh: raw.refresh,
                },
              )
              const staged = await access.stageExport({
                bytes: asset.bytes,
                mimeType: asset.mimeType,
                filename: `image-${raw.imageRef.slice(0, 12)}-${asset.sizeLabel}`,
                extension: asset.extension,
              })
              const extraContent: McpExtraContent[] = []
              if (
                INLINE_IMAGE_MIMES.has(asset.mimeType) &&
                asset.outputBytes <= MAX_INLINE_EXPORT_BYTES
              ) {
                extraContent.push({
                  type: 'image',
                  data: Buffer.from(asset.bytes).toString('base64'),
                  mimeType: asset.mimeType,
                })
              }
              const dim = asset.width && asset.height ? `${asset.width}×${asset.height}` : 'unknown'
              const lines = [
                `## Exported ${asset.format.toUpperCase()} (${asset.source}, ${asset.sizeLabel})`,
                `- Image fill \`${raw.imageRef}\` · ${dim} · ${fmtBytes(asset.outputBytes)}${asset.cached ? ' (cached)' : ''}`,
                ...(staged.downloadUrl ? [`- Download (15m): ${staged.downloadUrl}`] : []),
              ]
              return {
                text: lines.join('\n'),
                ...(extraContent.length ? { extraContent } : {}),
                structuredContent: {
                  view: 'export',
                  fileKey,
                  format: asset.format,
                  assets: [
                    {
                      imageRef: raw.imageRef,
                      source: asset.source,
                      format: asset.format,
                      sizeLabel: asset.sizeLabel,
                      mimeType: asset.mimeType,
                      width: asset.width,
                      height: asset.height,
                      outputBytes: asset.outputBytes,
                      filename: staged.filename,
                      ...(staged.downloadUrl ? { downloadUrl: staged.downloadUrl } : {}),
                    },
                  ],
                  notice: `Exported original image fill as ${asset.format.toUpperCase()} (${dim}).`,
                },
              }
            }

            const rawIds = raw.nodeIds?.length ? raw.nodeIds : target.nodeId ? [target.nodeId] : []
            const nodeIds = rawIds.map((id) => normalizeNodeId(id) ?? id)
            if (!nodeIds.length) {
              throw new ToolError(
                'Pass `nodeId`, `nodeIds`, `imageRef`, or a Figma `url` with `node-id`.',
              )
            }

            const exportedAssets = []
            const extraContent: McpExtraContent[] = []
            const lines = [
              `## Exported ${format.toUpperCase()} (${raw.size ?? '2x'}, ${nodeIds.length})`,
            ]

            for (const nodeId of nodeIds) {
              let nodeBounds: { width: number; height: number } | undefined
              let imageRef: string | undefined
              if (raw.size || format === 'original' || raw.source === 'original') {
                // oxlint-disable-next-line no-await-in-loop -- bounded lookup for size/original imageRef
                const info = await client
                  .inspectNode(fileKey, nodeId, {
                    depth: 1,
                    includePreview: false,
                    refresh: raw.refresh,
                  })
                  .catch(() => undefined)
                nodeBounds = info?.spec.bounds
                imageRef = info?.spec.imageRef
              }
              if (format === 'original' && !imageRef) {
                throw new ToolError(
                  `Node \`${nodeId}\` has no direct IMAGE fill; pass \`imageRef\` from \`figma_inspect\` or export as \`webp\`/\`avif\`/\`png\`.`,
                )
              }
              // oxlint-disable-next-line no-await-in-loop -- bounded export per node
              const asset = await client.renderRasterAsset(
                fileKey,
                {
                  nodeId,
                  ...(nodeBounds ? { nodeBounds } : {}),
                  ...(imageRef ? { imageRef } : {}),
                },
                {
                  format,
                  ...(raw.source
                    ? { source: raw.source }
                    : format === 'original'
                      ? { source: 'original' }
                      : { source: 'rendered' }),
                  ...(raw.size ? { size: raw.size } : {}),
                  ...(raw.quality !== undefined ? { quality: raw.quality } : {}),
                  refresh: raw.refresh,
                },
              )
              // oxlint-disable-next-line no-await-in-loop -- stage download token per asset
              const staged = await access.stageExport({
                bytes: asset.bytes,
                mimeType: asset.mimeType,
                filename: `node-${nodeId.replace(/:/g, '-')}-${asset.sizeLabel}`,
                extension: asset.extension,
              })
              if (
                INLINE_IMAGE_MIMES.has(asset.mimeType) &&
                asset.outputBytes <= MAX_INLINE_EXPORT_BYTES
              ) {
                extraContent.push({
                  type: 'image',
                  data: Buffer.from(asset.bytes).toString('base64'),
                  mimeType: asset.mimeType,
                })
              }
              const dim = asset.width && asset.height ? `${asset.width}×${asset.height}` : 'unknown'
              lines.push(
                `- Node \`${nodeId}\` · ${asset.format.toUpperCase()} ${dim} · ${fmtBytes(asset.outputBytes)}${asset.cached ? ' (cached)' : ''}${staged.downloadUrl ? ` · ${staged.downloadUrl}` : ''}`,
              )
              exportedAssets.push({
                nodeId,
                ...(imageRef ? { imageRef } : {}),
                source: asset.source,
                format: asset.format,
                sizeLabel: asset.sizeLabel,
                mimeType: asset.mimeType,
                width: asset.width,
                height: asset.height,
                outputBytes: asset.outputBytes,
                filename: staged.filename,
                ...(staged.downloadUrl ? { downloadUrl: staged.downloadUrl } : {}),
              })
            }

            return {
              text: lines.join('\n'),
              ...(extraContent.length ? { extraContent } : {}),
              structuredContent: {
                view: 'export',
                fileKey,
                format,
                size: raw.size ?? (format === 'original' ? 'original' : '2x'),
                assets: exportedAssets,
                notice: `Exported ${exportedAssets.length} ${format.toUpperCase()} asset(s).`,
              },
            }
          } catch (error) {
            if (error instanceof FigmaApiError && error.status === 403) {
              return renderAccessRequest(access, fileKey, target.nodeId, target.title)
            }
            if (error instanceof FigmaApiError) throw new ToolError(error.message)
            throw error
          }
        },
        subject: ({ fileKey, url, format }) => fileKey ?? url ?? format ?? 'export',
      }),

      defineTool({
        name: FIGMA_FIND_TOOL,
        description:
          'List accessible Figma files (when `query` is omitted), search files/pages/frames/components by `query` (in one file or across all accessible files), or generate a ready-to-send access request (`requestAccess: true`).',
        input: z.object({
          query: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Search query across files or layers'),
          url: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Optional Figma URL to scope search or request access'),
          fileKey: z.string().trim().min(1).optional().describe('Optional Figma file key'),
          nodeId: z.string().trim().min(1).optional().describe('Optional node ID'),
          requestAccess: z
            .boolean()
            .optional()
            .describe('Build a direct link and access-request message for the file'),
          refresh: z.boolean().optional().describe('Bypass 60s head cache when indexing layers'),
        }),
        readOnly: true,
        ui: {
          resourceUri: FIGMA_APP_URI,
          visibility: ['model', 'app'],
        },
        runMcp: async (raw): Promise<McpToolResult> => {
          const target = resolveTarget(raw)
          if (raw.requestAccess) {
            if (!target.fileKey) {
              throw new ToolError('Pass `url` or `fileKey` with `requestAccess: true`.')
            }
            return renderAccessRequest(access, target.fileKey, target.nodeId, target.title)
          }

          const caller = await access.resolveCaller()
          if (!caller.connected || !caller.client) {
            return renderConnectView(
              caller,
              'Connect your personal Figma access token in Account settings to list or search files.',
            )
          }
          const client = caller.client

          if (!raw.query) {
            const files = await listAccessibleFiles(caller)
            const lines = [
              `## Accessible Figma files (${files.length})`,
              ...(caller.teamIds.length === 0 && caller.projectIds.length === 0
                ? [
                    '_No team or project URLs configured yet — showing recently inspected files only. Configure them in Account › Connect agents._',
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

          const needle = raw.query.trim().toLowerCase()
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
            ? [
                {
                  key: target.fileKey,
                  name: target.title ?? target.fileKey,
                  url: figmaNodeUrl(target.fileKey, undefined, target.title ?? target.fileKey),
                },
              ]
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

          const collectIndexMatches = (
            fileKey: string,
            fileName: string,
            entries: ReadonlyArray<{
              nodeId: string
              name: string
              path: string
              textSnippet?: string
            }>,
          ) => {
            const hitEntries = entries.filter(
              (e) =>
                e.name.toLowerCase().includes(needle) ||
                e.path.toLowerCase().includes(needle) ||
                (e.textSnippet?.toLowerCase().includes(needle) ?? false),
            )
            for (const entry of hitEntries.slice(0, 20)) {
              matches.push({
                kind: 'layer',
                fileKey,
                fileName,
                nodeId: entry.nodeId,
                name: entry.name,
                path: `${fileName} / ${entry.path}`,
                url: figmaNodeUrl(fileKey, entry.nodeId, fileName),
              })
              if (matches.length >= 60) break
            }
          }

          const unindexedFiles: typeof filesToSearch = []
          if (!raw.refresh) {
            const cachedChecks = await Promise.all(
              filesToSearch.slice(0, 80).map(async (file) => ({
                file,
                cached: await client.getCachedFileIndex(file.key),
              })),
            )
            for (const { file, cached } of cachedChecks) {
              if (cached) {
                if (matches.length < 60) {
                  collectIndexMatches(file.key, cached.head.name, cached.entries)
                }
              } else {
                unindexedFiles.push(file)
              }
            }
          } else {
            unindexedFiles.push(...filesToSearch)
          }

          const liveCandidates = target.fileKey
            ? unindexedFiles.slice(0, 1)
            : [
                ...unindexedFiles
                  .filter((f) => rankedFiles.some((r) => r.key === f.key))
                  .slice(0, 3),
                ...unindexedFiles
                  .filter((f) => !rankedFiles.some((r) => r.key === f.key))
                  .slice(0, 3),
              ].slice(0, 3)

          if (matches.length < 60) {
            for (const file of liveCandidates) {
              try {
                // oxlint-disable-next-line no-await-in-loop -- bounded live fallback indexing
                const indexed = await client.getFileIndex(file.key, { refresh: raw.refresh })
                collectIndexMatches(file.key, indexed.head.name, indexed.entries)
              } catch (error) {
                if (error instanceof FigmaApiError && error.status === 403 && target.fileKey) {
                  return renderAccessRequest(access, file.key, target.nodeId, target.title)
                }
              }
              if (matches.length >= 60) break
            }
          }

          if (unindexedFiles.length > liveCandidates.length) {
            access.triggerIndex?.()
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
        },
        subject: ({ fileKey, url, query }) => fileKey ?? url ?? query,
      }),
    ],
  }
}
