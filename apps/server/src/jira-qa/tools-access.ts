import type { Principal } from '@holtkeeper/access'
import { type McpExtraContent, ToolError } from '@holtkeeper/agent-tools'
import { FigmaApiError, extractFigmaUrls, figmaNodeUrl } from '@holtkeeper/figma'
import type { AuditActor } from '@holtkeeper/store'

import type { ApiCatalog } from '../api-surface/catalog.ts'
import type { RepoLabel } from '../api-surface/repo-arg.ts'
import type { UsageIndex } from '../api-surface/usages.ts'
import type { ServerDeps } from '../context.ts'
import { userFigmaServiceFor } from '../figma/user-connection.ts'
import type { JiraFigmaLinkView, JiraToolsAccess } from '../tools/jira.ts'
import type { QaToolsAccess } from '../tools/qa.ts'
import { createIssueChangeDiscovery } from './discovery.ts'
import {
  UserJiraInputError,
  UserJiraNotConfiguredError,
  userJiraServiceFor,
} from './user-connection.ts'

const MAX_FIGMA_LINKS = 12
const MAX_AUTO_FIGMA_PREVIEWS = 2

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
    ...(options.qa ? { qa: options.qa } : {}),
    ...(discover
      ? {
          discoverChanges: (issueKey: string, issueCreatedAt?: string) =>
            discover(issueKey, {
              repoScope: 'all-accessible',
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
      const links: JiraFigmaLinkView[] = []
      const extraImages: McpExtraContent[] = []
      let loadedImages = 0

      for (const parsed of parsedUrls) {
        // oxlint-disable-next-line no-await-in-loop -- store known Jira <-> Figma context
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

        if (figmaCaller.connected && figmaCaller.client) {
          const client = figmaCaller.client
          try {
            // oxlint-disable-next-line no-await-in-loop -- cached lightweight head lookup
            const head = await client.getFileHead(parsed.fileKey)
            view.fileName = head.name
            if (head.thumbnailUrl) view.thumbnailUrl = head.thumbnailUrl
            // oxlint-disable-next-line no-await-in-loop -- cache file title & handle
            await userFigma.rememberKnownFile({
              fileKey: parsed.fileKey,
              name: head.name,
              jiraKey: issueKey,
              ...(figmaCaller.account?.handle ? { seenByHandle: figmaCaller.account.handle } : {}),
            })
            // oxlint-disable-next-line no-await-in-loop -- remember user file for search
            await userFigma.rememberFile(principal.id, {
              fileKey: parsed.fileKey,
              name: head.name,
              url: figmaNodeUrl(parsed.fileKey, undefined, head.name),
              ...(head.thumbnailUrl ? { thumbnailUrl: head.thumbnailUrl } : {}),
              lastModified: head.lastModified,
            })

            const matchesRequested =
              opts?.previewUrl !== undefined &&
              extractFigmaUrls(opts.previewUrl).some(
                (u) => u.fileKey === parsed.fileKey && (u.nodeId ?? '') === (parsed.nodeId ?? ''),
              )
            const shouldLoadImage =
              matchesRequested ||
              (opts?.includeImages === true && loadedImages < MAX_AUTO_FIGMA_PREVIEWS)

            if (shouldLoadImage) {
              const targetNode = parsed.nodeId ?? head.pages[0]?.id
              if (targetNode) {
                // oxlint-disable-next-line no-await-in-loop -- render cached PNG preview
                const pngs = await client
                  .exportPngBase64(parsed.fileKey, [targetNode], { scale: 1 })
                  .catch(() => [])
                const png = pngs[0]
                if (png?.base64) {
                  const mime = png.mimeType ?? 'image/png'
                  view.previewDataUrl = `data:${mime};base64,${png.base64}`
                  extraImages.push({ type: 'image', data: png.base64, mimeType: mime })
                  loadedImages += 1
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
        links.push(view)
      }

      return { links, extraImages }
    },
  }
}
