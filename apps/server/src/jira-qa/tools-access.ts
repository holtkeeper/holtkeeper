import type { Principal } from '@holtkeeper/access'
import {
  ConfluenceApiError,
  extractConfluenceUrls,
  parseConfluenceUrl,
} from '@holtkeeper/confluence'
import { FigmaApiError, extractFigmaUrls, figmaNodeUrl } from '@holtkeeper/figma'
import type { JiraAttachment, JiraRemoteLink } from '@holtkeeper/issues-jira'
import type { AuditActor } from '@holtkeeper/store'

import type { ApiCatalog } from '../api-surface/catalog.ts'
import type { RepoLabel } from '../api-surface/repo-arg.ts'
import type { UsageIndex } from '../api-surface/usages.ts'
import { stageAttachmentDownload } from '../attachments/downloads.ts'
import type { ServerDeps } from '../context.ts'
import { stageFigmaExport } from '../figma/exports.ts'
import { figmaIndexerFor } from '../figma/indexer.ts'
import { userFigmaServiceFor } from '../figma/user-connection.ts'
import type {
  JiraConfluenceLinkView,
  JiraEnrichedAttachment,
  JiraFigmaLinkView,
  JiraToolsAccess,
} from '../tools/jira.ts'
import type { QaToolsAccess } from '../tools/qa.ts'
import { createVisualDescriber } from '../vision/describe.ts'
import { createIssueChangeDiscovery } from './discovery.ts'
import { userJiraServiceFor } from './user-connection.ts'

const MAX_FIGMA_LINKS = 12
const MAX_CONFLUENCE_LINKS = 8
const MAX_AUTO_FIGMA_PREVIEWS = 4
const MAX_INLINE_ATT_BYTES = 5 * 1024 * 1024
const FIGMA_PREVIEW_TIMEOUT_MS = 5000
const CONFLUENCE_ENRICH_TIMEOUT_MS = 4000
const ATT_PREVIEW_TIMEOUT_MS = 4500

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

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

const cleanFigmaTitle = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined
  const cleaned = raw
    .replace(/\.{1}--/gu, '. ')
    .replaceAll('--', ' ')
    .replace(/[-_]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return cleaned || undefined
}

const isConfluenceRemoteLink = (link: JiraRemoteLink, siteHost: string | undefined): boolean => {
  if (link.applicationType?.toLowerCase().includes('confluence')) return true
  return Boolean(parseConfluenceUrl(link.url, siteHost))
}

export function jiraToolsAccess(
  deps: ServerDeps,
  principal: Principal,
  options: {
    publicUrl?: string
    actor?: AuditActor
    qa?: QaToolsAccess
    catalog?: ApiCatalog
    usages?: UsageIndex
    repoLabel?: RepoLabel
  } = {},
): JiraToolsAccess {
  const userJira = userJiraServiceFor(deps)
  const userFigma = userFigmaServiceFor(deps)
  const describer = createVisualDescriber(deps)
  const discover =
    options.catalog && options.usages
      ? createIssueChangeDiscovery(deps, { catalog: options.catalog, usages: options.usages })
      : undefined

  return {
    ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
    resolveCaller: () => userJira.resolveCaller(principal, options.publicUrl),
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
    ...(options.qa ? { qa: options.qa } : {}),
    ...(discover
      ? {
          discoverChanges: (issueKey: string, issueCreatedAt?: string) =>
            discover(issueKey, {
              repoScope: 'all-accessible',
              fast: true,
              ...(issueCreatedAt ? { issueCreatedAt } : {}),
            }),
        }
      : {}),
    ...(options.repoLabel ? { repoLabel: options.repoLabel } : {}),
    resolveFigmaLinks: async (issueKey, texts, opts) => {
      const parsedUrls = extractFigmaUrls(texts.filter(Boolean).join('\n')).slice(
        0,
        MAX_FIGMA_LINKS,
      )
      if (!parsedUrls.length) return { links: [] }

      const figmaCaller = await userFigma.resolveCaller(principal, options.publicUrl)
      const links = await Promise.all(
        parsedUrls.map(async (parsed, index) => {
          const prettyTitle = cleanFigmaTitle(parsed.title)
          await userFigma.rememberKnownFile({
            fileKey: parsed.fileKey,
            ...(prettyTitle ? { name: prettyTitle } : {}),
            jiraKey: issueKey,
          })

          const view: JiraFigmaLinkView = {
            url: parsed.url,
            fileKey: parsed.fileKey,
            ...(parsed.nodeId ? { nodeId: parsed.nodeId } : {}),
            ...(prettyTitle ? { title: prettyTitle } : {}),
            connected: figmaCaller.connected && Boolean(figmaCaller.client),
          }

          if (figmaCaller.connected && figmaCaller.client) {
            const client = figmaCaller.client
            try {
              const head = await client.getFileHead(parsed.fileKey)
              view.fileName = head.name
              if (head.thumbnailUrl) view.thumbnailUrl = head.thumbnailUrl
              const cachedIndex = await client.getCachedFileIndex(parsed.fileKey)
              if (!cachedIndex) {
                figmaIndexerFor(deps).triggerBackground()
              } else if (parsed.nodeId) {
                const match = cachedIndex.entries.find((entry) => entry.nodeId === parsed.nodeId)
                if (match?.name) view.nodeName = match.name
              }
              await userFigma.rememberKnownFile({
                fileKey: parsed.fileKey,
                name: head.name,
                jiraKey: issueKey,
                ...(figmaCaller.account?.handle
                  ? { seenByHandle: figmaCaller.account.handle }
                  : {}),
              })
              await userFigma.rememberFile(principal.id, {
                fileKey: parsed.fileKey,
                name: head.name,
                url: figmaNodeUrl(parsed.fileKey, undefined, head.name),
                ...(head.thumbnailUrl ? { thumbnailUrl: head.thumbnailUrl } : {}),
                lastModified: head.lastModified,
              })

              if (opts?.includeImages !== false && index < MAX_AUTO_FIGMA_PREVIEWS) {
                const targetNode = parsed.nodeId ?? head.pages[0]?.id
                if (targetNode) {
                  const asset = await withTimeout(
                    client
                      .renderRasterAsset(
                        parsed.fileKey,
                        { nodeId: targetNode },
                        { format: 'webp', size: '1200w', quality: 82 },
                      )
                      .catch(() => undefined),
                    FIGMA_PREVIEW_TIMEOUT_MS,
                    undefined,
                  )
                  if (asset) {
                    const staged = await stageFigmaExport(deps, {
                      bytes: asset.bytes,
                      mimeType: asset.mimeType,
                      filename: `figma-${parsed.fileKey}-${targetNode.replace(/:/g, '-')}`,
                      extension: asset.extension,
                      ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
                    })
                    if (staged.previewUrl) view.previewUrl = staged.previewUrl
                    else if (staged.downloadUrl) view.previewUrl = staged.downloadUrl
                  } else if (head.thumbnailUrl) {
                    view.previewUrl = head.thumbnailUrl
                  }
                }
              }
            } catch (error) {
              if (error instanceof FigmaApiError && error.status === 403) {
                view.accessRequired = true
                view.requestMessage = `Hi! Could you grant me view access to the Figma file referenced in ${issueKey}? ${parsed.url}`
              }
            }
          }
          return view
        }),
      )

      return { links }
    },
    resolveConfluenceLinks: async (_issueKey, texts, remoteLinks = []) => {
      const confCaller = await userJira.resolveConfluenceCaller(principal, options.publicUrl)
      const siteHost = confCaller?.siteUrl
        ? new URL(confCaller.siteUrl).host.toLowerCase()
        : undefined
      const seen = new Set<string>()
      const candidates: Array<{
        url: string
        pageId?: string
        spaceKey?: string
        title?: string
        anchor?: string
        summary?: string
      }> = []

      const pushCandidate = (url: string, fallbackTitle?: string, fallbackSummary?: string) => {
        const parsed = parseConfluenceUrl(url, siteHost)
        const dedup = parsed?.pageId
          ? `id:${parsed.pageId}:${parsed.anchor ?? ''}`
          : parsed?.tinyCode
            ? `tiny:${parsed.tinyCode}:${parsed.anchor ?? ''}`
            : `url:${url}`
        if (seen.has(dedup)) return
        seen.add(dedup)
        candidates.push({
          url: parsed?.url ?? url,
          ...(parsed?.pageId ? { pageId: parsed.pageId } : {}),
          ...(parsed?.spaceKey ? { spaceKey: parsed.spaceKey } : {}),
          ...(fallbackTitle || parsed?.titleHint
            ? { title: fallbackTitle || parsed?.titleHint }
            : {}),
          ...(parsed?.anchor ? { anchor: parsed.anchor } : {}),
          ...(fallbackSummary ? { summary: fallbackSummary } : {}),
        })
      }

      for (const rl of remoteLinks) {
        if (!isConfluenceRemoteLink(rl, siteHost)) continue
        pushCandidate(rl.url, rl.title, rl.summary)
        if (candidates.length >= MAX_CONFLUENCE_LINKS) break
      }
      if (candidates.length < MAX_CONFLUENCE_LINKS) {
        const found = extractConfluenceUrls(texts.filter(Boolean).join('\n'), siteHost)
        for (const parsed of found) {
          pushCandidate(parsed.url, parsed.titleHint)
          if (candidates.length >= MAX_CONFLUENCE_LINKS) break
        }
      }

      if (!candidates.length) return []
      const connected = Boolean(confCaller?.connected && confCaller.client)
      const resolveOne = async (
        item: (typeof candidates)[number],
      ): Promise<JiraConfluenceLinkView> => {
        const baseView: JiraConfluenceLinkView = {
          url: item.url,
          ...(item.pageId ? { pageId: item.pageId } : {}),
          ...(item.spaceKey ? { spaceKey: item.spaceKey } : {}),
          ...(item.title ? { title: item.title } : {}),
          ...(item.anchor ? { anchor: item.anchor } : {}),
          ...(item.summary ? { excerpt: item.summary } : {}),
          connected,
        }
        if (!connected || !confCaller?.client) return baseView
        try {
          const summary = await confCaller.client.getPageSummary(
            item.url,
            item.anchor ? { anchor: item.anchor } : {},
          )
          return {
            url: item.url,
            pageId: summary.id,
            title: summary.title,
            ...(summary.spaceKey ? { spaceKey: summary.spaceKey } : {}),
            ...(summary.spaceName ? { spaceName: summary.spaceName } : {}),
            ...(item.anchor ? { anchor: item.anchor } : {}),
            ...(summary.excerpt ? { excerpt: summary.excerpt } : {}),
            version: summary.version,
            ...(summary.updatedAt ? { updatedAt: summary.updatedAt } : {}),
            ...(summary.author?.displayName ? { author: summary.author.displayName } : {}),
            connected: true,
          }
        } catch (error) {
          if (
            error instanceof ConfluenceApiError &&
            (error.status === 401 || error.status === 403)
          ) {
            return { ...baseView, accessRequired: true }
          }
          return baseView
        }
      }

      return withTimeout(
        Promise.all(candidates.map(resolveOne)),
        CONFLUENCE_ENRICH_TIMEOUT_MS,
        candidates.map((item) => ({
          url: item.url,
          ...(item.pageId ? { pageId: item.pageId } : {}),
          ...(item.spaceKey ? { spaceKey: item.spaceKey } : {}),
          ...(item.title ? { title: item.title } : {}),
          ...(item.anchor ? { anchor: item.anchor } : {}),
          ...(item.summary ? { excerpt: item.summary } : {}),
          connected,
        })),
      )
    },
    prepareAttachments: async (caller, attachments: readonly JiraAttachment[], attOpts) => {
      if (!attachments.length) return []
      let described = 0
      return Promise.all(
        attachments.map(async (att): Promise<JiraEnrichedAttachment> => {
          const cleanMime = att.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
          const canDescribe =
            Boolean(deps.agentFor) &&
            attOpts?.describeImages !== false &&
            IMAGE_MIMES.has(cleanMime) &&
            att.size > 0 &&
            att.size <= MAX_INLINE_ATT_BYTES &&
            described < 2
          if (canDescribe) {
            described += 1
            const downloaded = await withTimeout(
              caller.client.downloadAttachment(att.id, MAX_INLINE_ATT_BYTES).catch(() => undefined),
              ATT_PREVIEW_TIMEOUT_MS,
              undefined,
            )
            if (downloaded) {
              const [staged, visualDescription] = await Promise.all([
                stageAttachmentDownload(deps, {
                  kind: 'bytes',
                  bytes: downloaded.bytes,
                  filename: downloaded.filename,
                  mimeType: cleanMime || downloaded.mimeType,
                  ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
                }),
                describer
                  .describe({
                    kind: 'jira-attachment',
                    bytes: downloaded.bytes,
                    mimeType: cleanMime || downloaded.mimeType,
                    label: downloaded.filename,
                    ...(attOpts?.issueKey
                      ? { context: `${attOpts.issueKey} ${attOpts.issueTitle ?? ''}`.trim() }
                      : {}),
                    timeoutMs: 4500,
                  })
                  .catch(() => undefined),
              ])
              return {
                ...att,
                ...(staged.previewUrl ? { previewUrl: staged.previewUrl } : {}),
                ...(staged.downloadUrl ? { downloadUrl: staged.downloadUrl } : {}),
                ...(visualDescription ? { visualDescription } : {}),
              }
            }
          }
          const ticket = await stageAttachmentDownload(deps, {
            kind: 'jira',
            principalId: principal.id,
            attachmentId: att.id,
            filename: att.filename,
            mimeType: att.mimeType,
            ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
          })
          return {
            ...att,
            ...(ticket.previewUrl ? { previewUrl: ticket.previewUrl } : {}),
            ...(ticket.downloadUrl ? { downloadUrl: ticket.downloadUrl } : {}),
          }
        }),
      )
    },
    describeAttachmentImage: (input) => describer.describe({ kind: 'jira-attachment', ...input }),
  }
}
