import type { Principal } from '@holtkeeper/access'
import type { McpExtraContent } from '@holtkeeper/agent-tools'
import { FigmaApiError, extractFigmaUrls, figmaNodeUrl } from '@holtkeeper/figma'
import type { AuditActor } from '@holtkeeper/store'

import type { ApiCatalog } from '../api-surface/catalog.ts'
import type { RepoLabel } from '../api-surface/repo-arg.ts'
import type { UsageIndex } from '../api-surface/usages.ts'
import type { ServerDeps } from '../context.ts'
import { figmaIndexerFor } from '../figma/indexer.ts'
import { userFigmaServiceFor } from '../figma/user-connection.ts'
import type { JiraFigmaLinkView, JiraToolsAccess } from '../tools/jira.ts'
import type { QaToolsAccess } from '../tools/qa.ts'
import { createIssueChangeDiscovery } from './discovery.ts'
import { userJiraServiceFor } from './user-connection.ts'

const MAX_FIGMA_LINKS = 12
const MAX_AUTO_FIGMA_PREVIEWS = 4
const FIGMA_PREVIEW_TIMEOUT_MS = 5000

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
  const discover =
    options.catalog && options.usages
      ? createIssueChangeDiscovery(deps, { catalog: options.catalog, usages: options.usages })
      : undefined

  return {
    resolveCaller: () => userJira.resolveCaller(principal, options.publicUrl),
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
      if (!parsedUrls.length) return { links: [], extraImages: [] }

      const figmaCaller = await userFigma.resolveCaller(principal, options.publicUrl)
      const resolved = await Promise.all(
        parsedUrls.map(async (parsed, index) => {
          await userFigma.rememberKnownFile({
            fileKey: parsed.fileKey,
            ...(parsed.title ? { name: parsed.title } : {}),
            jiraKey: issueKey,
          })

          const view: JiraFigmaLinkView = {
            url: parsed.url,
            fileKey: parsed.fileKey,
            ...(parsed.nodeId ? { nodeId: parsed.nodeId } : {}),
            ...(parsed.title ? { title: parsed.title } : {}),
            connected: figmaCaller.connected && Boolean(figmaCaller.client),
          }
          let extraImage: McpExtraContent | undefined

          if (figmaCaller.connected && figmaCaller.client) {
            const client = figmaCaller.client
            try {
              const head = await client.getFileHead(parsed.fileKey)
              view.fileName = head.name
              if (head.thumbnailUrl) view.thumbnailUrl = head.thumbnailUrl
              const cachedIndex = await client.getCachedFileIndex(parsed.fileKey)
              if (!cachedIndex) {
                figmaIndexerFor(deps).triggerBackground()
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
                  const pngs = await withTimeout(
                    client
                      .exportPngBase64(parsed.fileKey, [targetNode], {
                        scale: 0.5,
                        maxDimension: 1200,
                      })
                      .catch(() => []),
                    FIGMA_PREVIEW_TIMEOUT_MS,
                    [],
                  )
                  const png = pngs[0]
                  if (png?.base64) {
                    const mime = png.mimeType ?? 'image/png'
                    view.previewDataUrl = `data:${mime};base64,${png.base64}`
                    extraImage = { type: 'image', data: png.base64, mimeType: mime }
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
          return { view, extraImage }
        }),
      )

      const links = resolved.map((item) => item.view)
      const extraImages = resolved
        .map((item) => item.extraImage)
        .filter((item): item is McpExtraContent => item !== undefined)

      return { links, extraImages }
    },
  }
}
