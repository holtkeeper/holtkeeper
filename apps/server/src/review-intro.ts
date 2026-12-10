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
  countersBadgeUrl,
  introButtonsFor,
  liveProgressUrl,
  publicUrlOfConfig,
  reviewBadgeUrl,
  rulesPageUrl,
  signingSecretOf,
  staticButton,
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

/** Panel page the "How to write one" button opens until the docs site is deployed. */
const howToWriteUrl = (publicUrl: string, repo: RepoRef) =>
  rulesPageUrl(publicUrl, repo, 'review-md')

/**
 * The review analyzer's `introFor`: the first message's buttons in the approved order (Edit
 * REVIEW.md, Repository settings, My review preferences, Live progress, and the signed No
 * auto-review for this MR while automatic review is on), the "no review rules" callout buttons,
 * the MCP suggestion with the public MCP tool names whose calls it lists and its setup button, the
 * linked live status image, the time badge and counter cards (badges are always English), the image
 * check settings button, and the requested-review line when automatic review is off. Static
 * buttons need only the panel address; without one only the requested-review line.
 */
export function reviewIntroFor(deps: ServerDeps): NonNullable<ReviewAnalyzerDeps['introFor']> {
  return async ({ repo, mergeRequest, request }) => {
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
    const forge = deps.config.forges[repo.forge]?.create()
    const reviewMdPage = rulesPageUrl(publicUrl, repo, 'review-md')
    const intro: ReviewIntro = {
      preferencesUrl: webUrl(publicUrl, webPaths.account('reviews')),
      editReview: {
        ...staticButton(publicUrl, 'edit-review', reviewMdPage),
        ...(forge?.fileEditUrl && {
          editFileUrl: (path: string) =>
            forge.fileEditUrl?.(repo.path, path, mergeRequest.targetBranch),
        }),
      },
      buttons: introButtonsFor({
        publicUrl,
        repo,
        mergeRequest: mergeRequest.id,
        ...(mode.mode === 'automatic' && secret && { noAutoReview: { secret, now: deps.now() } }),
      }),
      noRules: [
        staticButton(publicUrl, 'write-review', reviewMdPage),
        staticButton(publicUrl, 'how-to-review', howToWriteUrl(publicUrl, repo)),
      ],
      ...(promo && {
        mcpPromo: {
          url: promo,
          tools: mcpToolNames(),
          button: staticButton(publicUrl, 'setup-mcp', promo),
        },
      }),
      ...(secret && {
        liveStatus: reviewBadgeUrl(publicUrl, secret, repo, mergeRequest.id),
        liveProgress: liveProgressUrl(publicUrl, repo, mergeRequest.id),
      }),
      timeBadge: (estimate) => timeBadgeUrl(publicUrl, estimate),
      countersBadge: (counts) => countersBadgeUrl(publicUrl, counts),
      imageSettings: staticButton(
        publicUrl,
        'image-settings',
        rulesPageUrl(publicUrl, repo, 'assets'),
      ),
      ...requested,
    }
    return intro
  }
}
