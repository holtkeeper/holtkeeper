import type { MergeRequest, RepoRef } from '@holtkeeper/forge'
import type { ReviewAnalyzerDeps, ReviewIntro } from '@holtkeeper/review'
import {
  mergeRequestMcpPromo,
  mergeRequestMcpPromoSchema,
  resolveGlobalSetting,
} from '@holtkeeper/settings'
import { webPaths, webUrl } from '@holtkeeper/web-paths'

import { mcpTokens } from './api-surface/tokens.ts'
import type { ServerDeps } from './context.ts'
import {
  noAutoReviewActions,
  publicUrlOfConfig,
  reviewBadgeUrl,
  rulesPageUrl,
  signingSecretOf,
  timeBadgeUrl,
} from './review-actions.ts'
import { linkedUserOf, reviewModeFor } from './review-mode.ts'
import { mcpToolNames } from './tools/registry.ts'

/** How long an MCP token may sit unused before its owner sees the MCP suggestion again. */
const MCP_IDLE_MS = 30 * 86_400_000

const BOT_NAMES = [/^project_\d+_bot/, /^group_\d+_bot/, /\[bot\]$/, /-bot$/]

/**
 * Whether `username` belongs to a bot: GitLab project and group access token accounts, `[bot]`
 * and `-bot` names, or the configured bot username.
 */
export const isBotAuthor = (username: string, bot?: string) =>
  (bot !== undefined && username.toLowerCase() === bot.toLowerCase()) ||
  BOT_NAMES.some((pattern) => pattern.test(username))

/**
 * The MCP setup link to suggest to the author of `mr`: when `mergeRequests.mcpPromo` is on, the
 * panel address is known, the author is not a bot and either signed in to Holtkeeper never or has
 * no MCP token used in the last 30 days. `undefined` otherwise.
 */
export async function mcpPromoUrl(
  deps: Pick<ServerDeps, 'store' | 'config' | 'auth' | 'now'>,
  repo: RepoRef,
  mr: Pick<MergeRequest, 'author' | 'authorId'> | undefined,
): Promise<string | undefined> {
  const publicUrl = publicUrlOfConfig(deps)
  if (!publicUrl || !mr?.author) return undefined
  if (isBotAuthor(mr.author, deps.config.jobs.botUsernames?.[repo.forge])) return undefined
  const entries = await deps.store.settings.list(mergeRequestMcpPromo.key)
  const setting = mergeRequestMcpPromoSchema.safeParse(
    resolveGlobalSetting(entries, mergeRequestMcpPromo.key)?.value ?? {},
  )
  if (setting.success && !setting.data.enabled) return undefined
  const userId = await linkedUserOf(deps, repo, mr.authorId)
  if (userId && deps.store.kv) {
    const last = await mcpTokens({ kv: deps.store.kv, now: deps.now }).lastUsedAt(userId)
    if (last && deps.now().getTime() - Date.parse(last) < MCP_IDLE_MS) return undefined
  }
  return webUrl(publicUrl, webPaths.account('agents'))
}

/**
 * The review analyzer's `introFor`: links to the repository's review setting and the author's
 * preference, the signed "No auto-review for this MR" button while automatic review is on, the MCP
 * suggestion with the public MCP tool names whose calls it lists, the live status image, the time badge of the human
 * review summary in the review's language, and the requested-review line when automatic review is
 * off. Without a panel address only the requested-review line.
 */
export function reviewIntroFor(deps: ServerDeps): NonNullable<ReviewAnalyzerDeps['introFor']> {
  return async ({ repo, mergeRequest, request, messages }) => {
    const mode = await reviewModeFor(deps, repo, {
      id: mergeRequest.id,
      authorId: mergeRequest.authorId,
    })
    const bot = deps.config.jobs.botUsernames?.[repo.forge]
    const requested = request && mode.mode !== 'automatic' ? { requested: bot ? { bot } : {} } : {}
    const publicUrl = publicUrlOfConfig(deps)
    if (!publicUrl) return Object.keys(requested).length ? requested : undefined
    const secret = await signingSecretOf(deps)
    const promo = await mcpPromoUrl(deps, repo, mergeRequest).catch(() => undefined)
    const intro: ReviewIntro = {
      settings: {
        personal: webUrl(publicUrl, webPaths.account('reviews')),
        repository: rulesPageUrl(publicUrl, repo, 'review'),
      },
      ...(mode.mode === 'automatic' &&
        secret && {
          actions: noAutoReviewActions({
            publicUrl,
            secret,
            repo,
            mergeRequest: mergeRequest.id,
            now: deps.now(),
            messages,
          }),
        }),
      ...(promo && { mcpPromo: { url: promo, tools: mcpToolNames() } }),
      ...(secret && {
        liveStatus: reviewBadgeUrl(publicUrl, secret, repo, mergeRequest.id, messages),
      }),
      timeBadge: (estimate) => timeBadgeUrl(publicUrl, estimate, messages),
      ...requested,
    }
    return intro
  }
}
