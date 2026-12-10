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
  cancelButton,
  cardUrl,
  chipUrl,
  countersBadgeUrl,
  imageStatsUrl,
  introButtonsFor,
  liveProgressUrl,
  publicUrlOfConfig,
  repoTabUrl,
  reviewBadgeUrl,
  rulesPageUrl,
  severityChip,
  signingSecretOf,
  stateChip,
  staticButton,
  stepsBadgeUrl,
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
 * The review analyzer's `introFor`: the first message's buttons (Edit REVIEW.md, Repository
 * settings, the signed No auto-review for this MR while automatic review is on) and, collapsed, My
 * review preferences and Auto-approve rules; the amber "no review rules" card with Write REVIEW.md
 * drawn inside, the violet MCP card and the "Where the time goes" bar (drawn from the stored
 * review, so only a signed token travels in their URLs); the live status image (of the reviewed
 * head in the summary), the step panel and Cancel review button of the progress note, the time
 * badge, reading hint chips, counter cards, severity chips (linked to live progress), the image
 * finding cards and the image check settings button (its hint in the review language) and, when
 * automatic review is off, the requested-review chip linked to the off note. Static buttons need
 * only the panel address; without one only the requested-review line.
 */
export function reviewIntroFor(deps: ServerDeps): NonNullable<ReviewAnalyzerDeps['introFor']> {
  return async ({ repo, mergeRequest, request, messages }) => {
    const mode = await reviewModeFor(deps, repo, {
      id: mergeRequest.id,
      authorId: mergeRequest.authorId,
    })
    const bot = deps.config.jobs.botUsernames?.[repo.forge]
    const off = request !== undefined && mode.mode !== 'automatic'
    const publicUrl = publicUrlOfConfig(deps)
    if (!publicUrl) return off ? { requested: bot ? { bot } : {} } : undefined
    const secret = await signingSecretOf(deps)
    const promo = await mcpPromoUrl(deps, repo, mergeRequest).catch(() => undefined)
    const forge = deps.config.forges[repo.forge]?.create()
    const rulesPage = rulesPageUrl(publicUrl, repo)
    const settingsPage = repoTabUrl(publicUrl, repo, 'automatic-review')
    const live = liveProgressUrl(publicUrl, repo, mergeRequest.id)
    const gate = off ? await deps.store.reviewGates.get(repo, mergeRequest.id) : undefined
    const offNote =
      gate?.noteId && mergeRequest.webUrl ? `${mergeRequest.webUrl}#note_${gate.noteId}` : undefined
    const buttons = introButtonsFor({
      publicUrl,
      repo,
      mergeRequest: mergeRequest.id,
      ...(mode.mode === 'automatic' && secret && { noAutoReview: { secret, now: deps.now() } }),
    })
    const card = (head: string) => ({
      repo,
      mergeRequest: mergeRequest.id,
      head,
      locale: messages.locale,
    })
    const context = secret && {
      publicUrl,
      secret,
      repo,
      mergeRequest: mergeRequest.id,
      now: deps.now(),
      messages,
    }
    const intro: ReviewIntro = {
      editReview: {
        ...staticButton(publicUrl, 'edit-review', rulesPage),
        ...(forge?.fileEditUrl && {
          editFileUrl: (path: string) =>
            forge.fileEditUrl?.(repo.path, path, mergeRequest.targetBranch),
        }),
      },
      buttons: buttons.buttons,
      moreButtons: buttons.more,
      noRules: [staticButton(publicUrl, 'write-review', rulesPage)],
      ...(secret && {
        noRulesCard: (head: string) => cardUrl(publicUrl, secret, 'no-rules', card(head)),
        timeSplit: (head: string) => cardUrl(publicUrl, secret, 'split', card(head)),
      }),
      ...(promo && {
        mcpPromo: {
          url: promo,
          tools: mcpToolNames(),
          button: staticButton(publicUrl, 'setup-mcp', promo),
          ...(secret && {
            card: ({ head }: { head: string }) => cardUrl(publicUrl, secret, 'mcp', card(head)),
          }),
        },
      }),
      ...(context && {
        liveStatus: reviewBadgeUrl(publicUrl, context.secret, repo, mergeRequest.id),
        liveStatusFor: (head: string) =>
          reviewBadgeUrl(publicUrl, context.secret, repo, mergeRequest.id, head),
        liveProgress: live,
        cancel: cancelButton(context),
      }),
      stepsBadge: (steps, minutesLeft) =>
        stepsBadgeUrl(publicUrl, steps, {
          locale: messages.locale,
          ...(minutesLeft !== undefined && { minutesLeft }),
        }),
      timeBadge: (estimate) => timeBadgeUrl(publicUrl, estimate),
      hintChip: (hint) => chipUrl(publicUrl, hint, messages),
      countersBadge: (counts) => countersBadgeUrl(publicUrl, counts),
      severityChip: (group) => severityChip(publicUrl, group, live, messages),
      imageStats: (stats) => imageStatsUrl(publicUrl, messages.locale, stats),
      imageSettings: staticButton(
        publicUrl,
        'image-settings',
        rulesPageUrl(publicUrl, repo, 'image-checks'),
        messages,
      ),
      ...(off && {
        requested: {
          ...(bot && { bot }),
          chip: stateChip(publicUrl, 'auto-review-off-here', offNote ?? settingsPage, messages),
        },
      }),
    }
    return intro
  }
}
