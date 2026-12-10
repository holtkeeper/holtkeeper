import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type { RepoRef } from '@holtkeeper/forge'
import {
  ACTIONS_END,
  ACTIONS_START,
  DISMISSED_MARKER,
  type NoteButton,
  type ReleaseImages,
  type ReviewMessageKey,
  type ReviewMessages,
  buttonRow,
  englishReviewMessages,
  linkLine,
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
 * The action block under a finding: the signed Dismiss button, the note under it and the same
 * link as plain text, between `ACTIONS_START` and `ACTIONS_END`.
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
  return [
    ACTIONS_START,
    buttonRow(
      [{ label, image: webUrl(input.publicUrl, '/badge/dismiss.svg'), href }],
      `<sub>${messages.t('finding.dismissNote', { bot: input.bot ? `@${input.bot}` : 'Holtkeeper' })} · [${label}](${href})</sub>`,
    ),
    ACTIONS_END,
  ].join('\n\n')
}

/** What replaces the action block of a dismissed finding: the note and the live suggestions button. */
export function dismissedBlock(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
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
    `_${messages.t('finding.dismissed')}_`,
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
  'repo-settings': { label: 'button.repoSettings', icon: 'settings', tone: 'default' },
  'my-preferences': { label: 'button.myPreferences', icon: 'user', tone: 'default' },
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
type ButtonName = keyof typeof BUTTONS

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

/** The buttons of an off note: Start review, then the setting that turned it off. */
export function startReviewActions(
  context: ReviewActionContext & { settingsUrl?: string; settingsLabel?: 'repo' | 'personal' },
): string {
  const start = actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() })
  const settingsName: ButtonName =
    context.settingsLabel === 'personal' ? 'my-preferences' : 'repo-settings'
  const buttons = [
    staticButton(context.publicUrl, 'start-review', start),
    ...(context.settingsUrl
      ? [staticButton(context.publicUrl, settingsName, context.settingsUrl)]
      : []),
  ]
  return buttonRow(buttons, linkLine(buttons))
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

/**
 * The block that replaces an off note's buttons once a review started: who started it and when,
 * the live status image, the Cancel button and, when `mcpUrl` is set, the one-line MCP banner.
 */
export function startedActions(
  context: ReviewActionContext & { by?: string; mcpUrl?: string },
): string {
  const { t } = context.messages ?? englishReviewMessages
  const time = clockOf(context.now)
  const line = context.by
    ? t('started.by', { user: `@${context.by}`, time })
    : t('started.button', { time })
  const live = reviewBadgeUrl(context.publicUrl, context.secret, context.repo, context.mergeRequest)
  const cancel = staticButton(
    context.publicUrl,
    'cancel-review',
    actionLink({ ...context, action: 'cancel', issuedAt: context.now.getTime() }),
  )
  return [
    `_${line}_`,
    `![${t('button.liveStatus')}](${live})`,
    buttonRow(
      [cancel],
      [
        linkLine([cancel]),
        context.mcpUrl
          ? `<sub>${t('mcp.compact')} [${t('button.connectMcp')} ›](${context.mcpUrl})</sub>`
          : '',
      ]
        .filter(Boolean)
        .join('<br>\n'),
    ),
  ].join('\n\n')
}

/** How a requested review ended, as the started note says it. */
export type ReviewEnd = 'done' | 'failed' | 'canceled'

/**
 * The block that replaces a started note's buttons once its review ended: when, the live status
 * image (which now shows the result) and, unless it finished, the Start review button.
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
  const live = reviewBadgeUrl(context.publicUrl, context.secret, context.repo, context.mergeRequest)
  const start =
    context.end === 'done'
      ? undefined
      : staticButton(
          context.publicUrl,
          'start-review',
          actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
        )
  return [
    `_${line}_`,
    `![${t('button.liveStatus')}](${live})`,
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
    `_${t('canceled.link', { time: clockOf(context.now) })}_`,
    buttonRow([start], linkLine([start])),
  ].join('\n\n')
}

/**
 * The "No auto-review for this MR" button of a first review message, followed by "Auto-approve
 * rules", which opens the Auto-approve tab of `context.repo`. The caller puts the line under them.
 */
export function noAutoReviewButtons(context: ReviewActionContext): NoteButton[] {
  return [
    staticButton(
      context.publicUrl,
      'no-auto-review',
      actionLink({ ...context, action: 'cancel', issuedAt: context.now.getTime() }),
    ),
    staticButton(
      context.publicUrl,
      'auto-approve-rules',
      repoTabUrl(context.publicUrl, context.repo, 'auto-approve'),
    ),
  ]
}

/** Public URLs of the release overview's summary badge and Create tag button; always English. */
export const releaseImages = (publicUrl: string): ReleaseImages => ({
  badge: ({ version, mergeRequests, tasks, reviewed }) =>
    webUrl(publicUrl, `/badge/release/${version}/${mergeRequests}-${tasks}-${reviewed}.svg`),
  tagButton: (tag) => webUrl(publicUrl, `/badge/tag/${encodeURIComponent(tag)}.svg`),
})
