import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type { RepoRef } from '@holtkeeper/forge'
import {
  ACTIONS_END,
  ACTIONS_START,
  BUTTON_SEPARATOR,
  DISMISSED_MARKER,
  type NoteButton,
  type ReleaseImages,
  type ReviewMessageKey,
  type ReviewMessages,
  buttonMarkdown,
  buttonRow,
  englishReviewMessages,
  linkLine,
  liveSteps,
  stepRow,
} from '@holtkeeper/review'
import { type ButtonIcon, signAction } from '@holtkeeper/review-ui'
import { webPaths, webUrl } from '@holtkeeper/web-paths'
import { z } from 'zod'

import { type ServerDeps, repoKey } from './context.ts'

const SECRET_KEY = 'review-ui:action-secret'

/**
 * The secret signed action links and badge tokens use: generated once, sealed with the vault and
 * kept in the KV store. `undefined` without a KV store.
 */
export function actionSecret(
  deps: Pick<ServerDeps, 'store' | 'vault'>,
): () => Promise<string | undefined> {
  let cached: Promise<string | undefined> | undefined
  const load = async () => {
    const kv = deps.store.kv
    if (!kv) return undefined
    const stored = z.string().safeParse(await kv.get(SECRET_KEY))
    if (stored.success) return deps.vault.open(stored.data)
    const fresh = randomBytes(32).toString('base64url')
    const sealed = await deps.vault.seal(fresh)
    if (kv.compareAndSet) {
      const won = await kv.compareAndSet(SECRET_KEY, undefined, sealed)
      if (!won) {
        const winner = z.string().parse(await kv.get(SECRET_KEY))
        return deps.vault.open(winner)
      }
    } else await kv.set(SECRET_KEY, sealed)
    return fresh
  }
  return () => {
    cached ??= load().catch((error: unknown) => {
      cached = undefined
      throw error
    })
    return cached
  }
}

const secrets = new WeakMap<object, () => Promise<string | undefined>>()

/** The server's action-link secret, loaded once per store; `undefined` without one. */
export async function signingSecretOf(
  deps: Pick<ServerDeps, 'store' | 'vault'>,
): Promise<string | undefined> {
  let load = secrets.get(deps.store)
  if (!load) {
    load = actionSecret(deps)
    secrets.set(deps.store, load)
  }
  return load().catch(() => undefined)
}

/** The panel's public URL without a trailing slash, when configured. */
export const publicUrlOfConfig = (deps: Pick<ServerDeps, 'config'>) =>
  deps.config.server?.publicUrl?.replace(/\/+$/, '') || undefined

const mac = (secret: string, value: string) =>
  createHmac('sha256', `badge:${secret}`).update(value).digest('base64url')

/** A token naming one repository for the public suggestions badge. */
export function badgeToken(secret: string, repo: RepoRef): string {
  const body = Buffer.from(repoKey(repo)).toString('base64url')
  return `${body}.${mac(secret, body)}`
}

/** The repository a badge token names, or `undefined` when it was not signed with `secret`. */
export function verifyBadgeToken(secret: string, token: string): string | undefined {
  const [body, signature, ...rest] = token.split('.')
  if (!body || !signature || rest.length || token.length > 512) return undefined
  const expected = Buffer.from(mac(secret, body))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  return Buffer.from(body, 'base64url').toString()
}

/** Panel URL of the Rules tab of `repo` at `section` (`suggestions`, `image-checks`) or page `line`. */
export const rulesPageUrl = (publicUrl: string, repo: RepoRef, section?: string, line?: number) =>
  webUrl(
    publicUrl,
    webPaths.repo(repoKey(repo), {
      tab: 'rules',
      ...(section && { section }),
      ...(line && { line: String(line) }),
    }),
  )

/** Panel URL of a tab of the repository hub of `repo`. */
export const repoTabUrl = (
  publicUrl: string,
  repo: RepoRef,
  tab: 'automatic-review' | 'auto-approve' | 'commits',
) => webUrl(publicUrl, webPaths.repo(repoKey(repo), { tab }))

/** Public URL of the time badge of the human review summary; badges are always English. */
export const timeBadgeUrl = (publicUrl: string, estimate: { minutes: number; band: string }) =>
  webUrl(publicUrl, `/badge/time/${Math.max(0, Math.round(estimate.minutes))}-${estimate.band}.svg`)

/**
 * The action block under a finding: the signed Dismiss button with its hint on the same line,
 * then the note on explaining why with the same link as plain text, between `ACTIONS_START` and
 * `ACTIONS_END`.
 */
export function dismissFooter(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  mergeRequest: number
  finding: string
  now: Date
  bot?: string
  messages?: ReviewMessages
}): string {
  const messages = input.messages ?? englishReviewMessages
  const token = signAction(input.secret, {
    forge: input.repo.forge,
    repo: input.repo.path,
    mr: input.mergeRequest,
    action: 'dismiss',
    finding: input.finding,
    issuedAt: input.now.getTime(),
  })
  const label = messages.t('finding.dismiss')
  const href = webUrl(input.publicUrl, `/act/${token}`)
  const button = { label, image: webUrl(input.publicUrl, '/badge/dismiss.svg'), href }
  return [
    ACTIONS_START,
    [buttonMarkdown(button), `<sub>${messages.t('finding.dismissHint')}</sub>`].join(
      BUTTON_SEPARATOR,
    ),
    `<sub>${messages.t('finding.dismissNote', { bot: input.bot ? `\`@${input.bot}\`` : 'Holtkeeper' })} · [${label}](${href})</sub>`,
    ACTIONS_END,
  ].join('\n\n')
}

/**
 * What replaces a dismissed finding's buttons: the note naming the rule the suggestion is for
 * (`rule`, markdown such as a link to the REVIEW.md section; `REVIEW.md` when unknown) and the live
 * View suggestions button with its plain link.
 */
export function dismissedBlock(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  rule?: string
  messages?: ReviewMessages
}): string {
  const messages = input.messages ?? englishReviewMessages
  const label = messages.t('finding.viewSuggestions')
  const href = rulesPageUrl(input.publicUrl, input.repo, 'suggestions')
  const image = webUrl(
    input.publicUrl,
    `/badge/suggestions/${badgeToken(input.secret, input.repo)}.svg`,
  )
  return [
    ACTIONS_START,
    `_${messages.t('finding.dismissed', { rule: input.rule ?? '`REVIEW.md`' })}_`,
    DISMISSED_MARKER,
    buttonRow([{ label, image, href }], linkLine([{ label, href }])),
    ACTIONS_END,
  ].join('\n\n')
}

/** Static buttons served at `/badge/button/<name>.svg`, with their label key and icon. */
export const BUTTONS = {
  'start-review': { label: 'button.startReview', icon: 'play', tone: 'accent' },
  'cancel-review': { label: 'button.cancelReview', icon: 'stop', tone: 'danger' },
  'no-auto-review': { label: 'button.noAutoReview', icon: 'stop', tone: 'default' },
  'edit-review': { label: 'button.editReview', icon: 'edit-file', tone: 'accent' },
  'repo-settings': { label: 'button.repoSettings', icon: 'settings', tone: 'default' },
  'my-preferences': { label: 'button.myPreferences', icon: 'user', tone: 'default' },
  'live-progress': { label: 'button.liveProgress', icon: 'pulse', tone: 'default' },
  'change-preference': { label: 'button.changePreference', icon: 'user', tone: 'default' },
  'write-review': { label: 'button.writeReview', icon: 'plus', tone: 'accent' },
  'how-to-review': { label: 'button.howToWrite', icon: 'doc', tone: 'default' },
  'image-settings': { label: 'button.imageSettings', icon: 'image-settings', tone: 'default' },
  'setup-mcp': { label: 'button.setupMcp', icon: 'plus', tone: 'default' },
  'connect-mcp': { label: 'button.connectMcp', icon: 'plus', tone: 'default' },
  'auto-approve-rules': { label: 'button.autoApproveRules', icon: 'check', tone: 'default' },
  'revoke-approval': { label: 'button.revokeApproval', icon: 'undo', tone: 'danger' },
  'edit-approval-rules': { label: 'button.editApprovalRules', icon: 'settings', tone: 'default' },
  'set-up-auto-approve': { label: 'button.setUpAutoApprove', icon: 'check', tone: 'accent' },
  'hide-banner': { label: 'button.hideBanner', icon: 'stop', tone: 'default' },
} as const satisfies Record<
  string,
  { label: ReviewMessageKey; icon: ButtonIcon; tone: 'default' | 'accent' | 'danger' }
>

/** Name of a static button. */
export type ButtonName = keyof typeof BUTTONS

/** Public URL of the static button `name`; buttons are always English. */
const buttonImage = (publicUrl: string, name: ButtonName) =>
  webUrl(publicUrl, `/badge/button/${name}.svg`)

/** The static button `name` linking to `href`, labeled in English like its image. */
export const staticButton = (publicUrl: string, name: ButtonName, href: string): NoteButton => ({
  label: englishReviewMessages.t(BUTTONS[name].label),
  image: buttonImage(publicUrl, name),
  href,
})

/** The signed `/act/<token>` link of a review action on merge request `mergeRequest`. */
function actionLink(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  mergeRequest: number
  action: 'review' | 'cancel'
  issuedAt: number
}): string {
  const token = signAction(input.secret, {
    forge: input.repo.forge,
    repo: input.repo.path,
    mr: input.mergeRequest,
    action: input.action,
    issuedAt: input.issuedAt,
  })
  return webUrl(input.publicUrl, `/act/${token}`)
}

/** What the review-flow action blocks need. */
export interface ReviewActionContext {
  publicUrl: string
  secret: string
  repo: RepoRef
  mergeRequest: number
  now: Date
  messages?: ReviewMessages
}

/**
 * The buttons of an off note: Start review with "or write `@bot review` in a comment" next to it,
 * then Change my preference (when the author's preference turned it off) and Repository settings,
 * and every button as a plain link.
 */
export function startReviewActions(
  context: ReviewActionContext & { personal?: boolean; bot?: string },
): string {
  const { t } = context.messages ?? englishReviewMessages
  const start = staticButton(
    context.publicUrl,
    'start-review',
    actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
  )
  const settings = [
    ...(context.personal
      ? [
          staticButton(
            context.publicUrl,
            'change-preference',
            webUrl(context.publicUrl, webPaths.account('reviews')),
          ),
        ]
      : []),
    staticButton(
      context.publicUrl,
      'repo-settings',
      repoTabUrl(context.publicUrl, context.repo, 'automatic-review'),
    ),
  ]
  const command = `\`${context.bot ? `@${context.bot} review` : '/holtkeeper review'}\``
  return [
    [buttonMarkdown(start), t('off.orWrite', { command })].join(BUTTON_SEPARATOR),
    buttonRow(settings, linkLine([start, ...settings])),
  ].join('\n\n')
}

/** A token naming one merge request for its live review status badge. */
function reviewBadgeToken(secret: string, repo: RepoRef, mergeRequest: number): string {
  const body = Buffer.from(`${repoKey(repo)}!${mergeRequest}`).toString('base64url')
  return `${body}.${mac(secret, `review:${body}`)}`
}

/** Public URL of the live status image of merge request `mergeRequest`'s newest review. */
export const reviewBadgeUrl = (
  publicUrl: string,
  secret: string,
  repo: RepoRef,
  mergeRequest: number,
) => webUrl(publicUrl, `/badge/review/${reviewBadgeToken(secret, repo, mergeRequest)}.svg`)

/** The merge request a review badge token names, or `undefined` when it was not signed with `secret`. */
export function verifyReviewBadgeToken(
  secret: string,
  token: string,
): { repo: string; mergeRequest: number } | undefined {
  const [body, signature, ...rest] = token.split('.')
  if (!body || !signature || rest.length || token.length > 512) return undefined
  const expected = Buffer.from(mac(secret, `review:${body}`))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  const text = Buffer.from(body, 'base64url').toString()
  const at = text.lastIndexOf('!')
  const mergeRequest = Number(text.slice(at + 1))
  if (at < 0 || !Number.isInteger(mergeRequest) || mergeRequest <= 0) return undefined
  return { repo: text.slice(0, at), mergeRequest }
}

/** `HH:MM UTC` of `date`, as the edited notes say it. */
const clockOf = (date: Date) => `${date.toISOString().slice(11, 16)} UTC`

/** The live status image of the merge request's newest review, linked to its live progress. */
function liveBadge(context: ReviewActionContext): string {
  const { t } = context.messages ?? englishReviewMessages
  const image = reviewBadgeUrl(
    context.publicUrl,
    context.secret,
    context.repo,
    context.mergeRequest,
  )
  return `[![${t('button.liveStatus')}](${image})](${liveProgressUrl(context.publicUrl, context.repo, context.mergeRequest)})`
}

/** Panel URL of the live progress of merge request `mergeRequest`'s reviews. */
export const liveProgressUrl = (publicUrl: string, repo: RepoRef, mergeRequest: number) =>
  webUrl(publicUrl, webPaths.reviews({ mr: `${repoKey(repo)}!${mergeRequest}` }))

/** The step row of a review before it reports any progress: Prepare running, the rest to come. */
const startingSteps = () => stepRow(liveSteps('prepare', { verify: true, split: false }))

/**
 * The block that replaces an off note once a review started: who started it and when (bold), the
 * linked live status image, the step row (`steps`, which the note is edited with as stages
 * finish), the Cancel button with its hint and, when `mcpUrl` is set, the one-line MCP banner.
 */
export function startedActions(
  context: ReviewActionContext & { by?: string; mcpUrl?: string; steps?: string; at?: Date },
): string {
  const { t } = context.messages ?? englishReviewMessages
  const time = clockOf(context.at ?? context.now)
  const line = context.by
    ? t('started.by', { user: `@${context.by}`, time })
    : t('started.button', { time })
  const cancel = staticButton(
    context.publicUrl,
    'cancel-review',
    actionLink({ ...context, action: 'cancel', issuedAt: context.now.getTime() }),
  )
  return [
    line,
    liveBadge(context),
    context.steps ?? startingSteps(),
    [buttonMarkdown(cancel), `<sub>${t('started.cancelHint')}</sub>`].join(BUTTON_SEPARATOR),
    [
      linkLine([cancel]),
      context.mcpUrl
        ? `<sub>${t('mcp.compact')} [${t('button.connectMcp')} ›](${context.mcpUrl})</sub>`
        : '',
    ]
      .filter(Boolean)
      .join('<br>\n'),
  ].join('\n\n')
}

/** How a requested review ended, as the started note says it. */
export type ReviewEnd = 'done' | 'failed' | 'canceled'

/**
 * The block that replaces a started note once its review ended: when (bold), the linked live
 * status image (which now shows the result), the final step row (every step checked when it
 * finished) and, unless it finished, the Start review button.
 */
export function finishedActions(context: ReviewActionContext & { end: ReviewEnd }): string {
  const { t } = context.messages ?? englishReviewMessages
  const time = clockOf(context.now)
  const line =
    context.end === 'done'
      ? t('started.done', { time })
      : context.end === 'failed'
        ? t('started.failed', { time })
        : t('started.canceled', { time })
  const steps = liveSteps('prepare', { verify: true, split: false }).map((step) => ({
    ...step,
    status: 'done' as const,
  }))
  const start =
    context.end === 'done'
      ? undefined
      : staticButton(
          context.publicUrl,
          'start-review',
          actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
        )
  return [
    line,
    liveBadge(context),
    context.end === 'done' ? stepRow(steps) : '',
    start ? buttonRow([start], linkLine([start])) : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The block that replaces the buttons once someone canceled the review via link. */
export function canceledActions(context: ReviewActionContext): string {
  const { t } = context.messages ?? englishReviewMessages
  const start = staticButton(
    context.publicUrl,
    'start-review',
    actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
  )
  return [
    t('canceled.link', { time: clockOf(context.now) }),
    liveBadge(context),
    buttonRow([start], linkLine([start])),
  ].join('\n\n')
}

/**
 * The buttons of a first review message after Edit REVIEW.md, in the approved order: Repository
 * settings, My review preferences, Live progress and, with a signing secret while automatic review
 * is on, the signed No auto-review for this MR.
 */
export function introButtonsFor(context: {
  publicUrl: string
  repo: RepoRef
  mergeRequest: number
  noAutoReview?: { secret: string; now: Date }
}): NoteButton[] {
  const { publicUrl, repo, mergeRequest } = context
  return [
    staticButton(publicUrl, 'repo-settings', repoTabUrl(publicUrl, repo, 'automatic-review')),
    staticButton(publicUrl, 'my-preferences', webUrl(publicUrl, webPaths.account('reviews'))),
    staticButton(publicUrl, 'live-progress', liveProgressUrl(publicUrl, repo, mergeRequest)),
    ...(context.noAutoReview
      ? [
          staticButton(
            publicUrl,
            'no-auto-review',
            actionLink({
              publicUrl,
              secret: context.noAutoReview.secret,
              repo,
              mergeRequest,
              action: 'cancel',
              issuedAt: context.noAutoReview.now.getTime(),
            }),
          ),
        ]
      : []),
  ]
}

/** Public URL of the counter cards image of a review summary; always English. */
export const countersBadgeUrl = (
  publicUrl: string,
  counts: { mustFix: number; shouldFix: number; images?: number },
) =>
  webUrl(
    publicUrl,
    `/badge/counts/${[counts.mustFix, counts.shouldFix, ...(counts.images ? [counts.images] : [])]
      .map((n) => Math.max(0, Math.round(n)))
      .join('-')}.svg`,
  )

/** Public URLs of the release overview's summary badge and Create tag button; always English. */
export const releaseImages = (publicUrl: string): ReleaseImages => ({
  badge: ({ version, mergeRequests, tasks, reviewed }) =>
    webUrl(publicUrl, `/badge/release/${version}/${mergeRequests}-${tasks}-${reviewed}.svg`),
  tagButton: (tag) => webUrl(publicUrl, `/badge/tag/${encodeURIComponent(tag)}.svg`),
})
