import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type { RepoRef } from '@holtkeeper/forge'
import {
  ACTIONS_END,
  ACTIONS_START,
  DISMISSED_MARKER,
  type BoxState,
  type NoteButton,
  type ReleaseImages,
  type ReviewMessageKey,
  type ReviewMessages,
  boxSteps,
  buttonMarkdown,
  buttonRow,
  englishReviewMessages,
  liveBadgeMarkdown,
  liveSteps,
  reviewCommand,
  stepsAlt,
} from '@holtkeeper/review'
import { type Action, type ButtonIcon, type ButtonTone, signAction } from '@holtkeeper/review-ui'
import type { JobProgressStep } from '@holtkeeper/store'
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

/** Twelve hex characters naming `text` without spelling it, e.g. a REVIEW.md path in a URL. */
export const opaqueId = (text: string) =>
  createHmac('sha256', 'holtkeeper:opaque').update(text).digest('hex').slice(0, 12)

/**
 * A token naming one repository for the public suggestions badge and, with `source`, the REVIEW.md
 * file whose suggestions the badge counts apart (by `opaqueId`, never the path itself).
 */
export function badgeToken(secret: string, repo: RepoRef, source?: string): string {
  const body = Buffer.from(repoKey(repo)).toString('base64url')
  const file = source ? `~${opaqueId(source)}` : ''
  return `${body}${file}.${mac(secret, `${body}${file}`)}`
}

/** The repository a badge token names, or `undefined` when it was not signed with `secret`. */
export function verifyBadgeToken(secret: string, token: string): string | undefined {
  return verifyBadgeTarget(secret, token)?.repo
}

/** The repository and the `opaqueId` of the REVIEW.md file a badge token names. */
export function verifyBadgeTarget(
  secret: string,
  token: string,
): { repo: string; source?: string } | undefined {
  const [signed, signature, ...rest] = token.split('.')
  if (!signed || !signature || rest.length || token.length > 512) return undefined
  const expected = Buffer.from(mac(secret, signed))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  const [body = '', source] = signed.split('~')
  return { repo: Buffer.from(body, 'base64url').toString(), ...(source && { source }) }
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

/** A static button: its English label key, icon, tone and, for buttons drawn with one, its hint. */
interface ButtonSpec {
  label: ReviewMessageKey
  icon: ButtonIcon
  tone: ButtonTone
  /** The hint drawn next to the button, in the review language; `{command}` for Start review. */
  hint?: ReviewMessageKey
}

/**
 * Static buttons served at `/badge/button/<name>.svg` and, with their hint drawn in the review
 * language, at `/badge/hint/<locale>/<name>.svg`; chips (`auto-review-off`, `approved`) are
 * buttons that show a state. `live-progress` stays for notes posted by older versions.
 */
export const BUTTONS = {
  'start-review': {
    label: 'button.startReview',
    icon: 'play',
    tone: 'accent',
    hint: 'off.orWrite',
  },
  'cancel-review': {
    label: 'button.cancelReview',
    icon: 'stop',
    tone: 'danger',
    hint: 'started.cancelHint',
  },
  'no-auto-review': { label: 'button.noAutoReview', icon: 'stop', tone: 'default' },
  'turn-back-on': { label: 'button.turnBackOn', icon: 'play', tone: 'default' },
  'auto-review-off': { label: 'button.autoReviewOff', icon: 'stop', tone: 'muted' },
  'auto-review-off-here': { label: 'button.autoReviewOffHere', icon: 'stop', tone: 'muted' },
  dismiss: { label: 'finding.dismiss', icon: 'dismiss', tone: 'soft', hint: 'finding.dismissHint' },
  'edit-review': { label: 'button.editReview', icon: 'edit-file', tone: 'accent' },
  'repo-settings': { label: 'button.repoSettings', icon: 'settings', tone: 'default' },
  'my-preferences': { label: 'button.myPreferences', icon: 'user', tone: 'default' },
  'live-progress': { label: 'button.liveProgress', icon: 'pulse', tone: 'default' },
  'change-preference': { label: 'button.changePreference', icon: 'user', tone: 'default' },
  'write-review': { label: 'button.writeReview', icon: 'plus', tone: 'accent' },
  'how-to-review': { label: 'button.howToWrite', icon: 'doc', tone: 'default' },
  'image-settings': {
    label: 'button.imageSettings',
    icon: 'image-settings',
    tone: 'default',
    hint: 'assets.settingsHint',
  },
  'setup-mcp': { label: 'button.setupMcp', icon: 'link', tone: 'violet' },
  'connect-mcp': { label: 'button.connectMcp', icon: 'link', tone: 'violet' },
  'auto-approve-rules': { label: 'button.autoApproveRules', icon: 'shield-check', tone: 'default' },
  'revoke-approval': { label: 'button.revokeApproval', icon: 'undo', tone: 'danger' },
  'edit-approval-rules': { label: 'button.editApprovalRules', icon: 'edit-file', tone: 'default' },
  'set-up-auto-approve': {
    label: 'button.setUpAutoApprove',
    icon: 'settings',
    tone: 'violet',
    hint: 'banner.autoApproveNote',
  },
  'hide-banner': { label: 'button.hideBanner', icon: 'eye-off', tone: 'default' },
  approved: { label: 'approve.lead', icon: 'check', tone: 'success' },
} as const satisfies Record<string, ButtonSpec>

/** Name of a static button. */
export type ButtonName = keyof typeof BUTTONS

/** Locales a badge path may name: `en`, `ru`, `pt-BR`. */
export const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/

/** Bot usernames a hint image may name. */
export const BOT_NAME = /^[\w.-]{1,64}$/

const specOf = (name: ButtonName): ButtonSpec => BUTTONS[name]

/**
 * The static button `name` linking to `href`, labeled in English like its image. With `messages`
 * a button that has a hint is drawn with it, in the review language
 * (`/badge/hint/<locale>/<name>.svg`, plus `/<bot>` for Start review), and its alt text is
 * "label: hint".
 */
export function staticButton(
  publicUrl: string,
  name: ButtonName,
  href: string,
  messages?: ReviewMessages,
  options: { bot?: string } = {},
): NoteButton {
  const spec = specOf(name)
  const label = englishReviewMessages.t(spec.label)
  if (!messages || !spec.hint || !LOCALE.test(messages.locale))
    return { label, image: webUrl(publicUrl, `/badge/button/${name}.svg`), href }
  const bot = options.bot && BOT_NAME.test(options.bot) ? options.bot : undefined
  const hint = messages.t(spec.hint, { command: `\`${reviewCommand(bot)}\`` })
  return {
    label: `${label}: ${hint.replace(/`/g, '')}`,
    image: webUrl(
      publicUrl,
      `/badge/hint/${messages.locale}/${name}${bot && name === 'start-review' ? `/${bot}` : ''}.svg`,
    ),
    href,
  }
}

/** The signed `/act/<token>` link of a review action on merge request `mergeRequest`. */
export function actionLink(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  mergeRequest: number
  action: Exclude<Action, 'dismiss' | 'unapprove'>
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

/**
 * The action block under a finding: the signed Dismiss button (calm blue tint) with its hint drawn
 * in the same image, then the note on explaining why, between `ACTIONS_START` and `ACTIONS_END`.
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
  const button = staticButton(
    input.publicUrl,
    'dismiss',
    webUrl(input.publicUrl, `/act/${token}`),
    messages,
  )
  return [
    ACTIONS_START,
    buttonMarkdown(button),
    `<sub>${messages.t('finding.dismissNote', { bot: input.bot ? `\`@${input.bot}\`` : 'Holtkeeper' })}</sub>`,
    ACTIONS_END,
  ].join('\n\n')
}

/**
 * What replaces a dismissed finding's buttons: the note naming the rule the suggestion is for
 * (`rule`, markdown such as a link to the REVIEW.md section; `REVIEW.md` when unknown) and the live
 * View suggestions button, which also counts the suggestions for `source` (the REVIEW.md file).
 */
export function dismissedBlock(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  rule?: string
  source?: string
  messages?: ReviewMessages
}): string {
  const messages = input.messages ?? englishReviewMessages
  const label = messages.t('finding.viewSuggestions')
  const href = rulesPageUrl(input.publicUrl, input.repo, 'suggestions')
  const image = webUrl(
    input.publicUrl,
    `/badge/suggestions/${badgeToken(input.secret, input.repo, input.source)}.svg`,
  )
  return [
    ACTIONS_START,
    messages.t('finding.dismissed', { rule: input.rule ?? '`REVIEW.md`' }),
    DISMISSED_MARKER,
    buttonRow([{ label, image, href }]),
    ACTIONS_END,
  ].join('\n\n')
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

/** Turn back on (signed `resume`) with the Auto-review off chip before it. */
function offButtons(context: ReviewActionContext): NoteButton[] {
  return [
    staticButton(
      context.publicUrl,
      'auto-review-off',
      repoTabUrl(context.publicUrl, context.repo, 'automatic-review'),
    ),
    staticButton(
      context.publicUrl,
      'turn-back-on',
      actionLink({ ...context, action: 'resume', issuedAt: context.now.getTime() }),
    ),
  ]
}

/**
 * The buttons of an off note: Start review with "or write `@bot review` in a comment" drawn in its
 * image; then, for a merge request turned off alone (`optedOut`), the Auto-review off chip with
 * Turn back on, else Change my preference (when the author's preference turned it off) and
 * Repository settings.
 */
export function startReviewActions(
  context: ReviewActionContext & { personal?: boolean; bot?: string; optedOut?: boolean },
): string {
  const start = staticButton(
    context.publicUrl,
    'start-review',
    actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
    context.messages ?? englishReviewMessages,
    { ...(context.bot && { bot: context.bot }) },
  )
  const settings = context.optedOut
    ? offButtons(context)
    : [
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
  return [buttonMarkdown(start), buttonRow(settings)].join('\n\n')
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

/** What a review card token names: the review of `head` on a merge request, drawn in `locale`. */
export interface CardTarget {
  repo: string
  mergeRequest: number
  head: string
  locale: string
}

/**
 * A token naming the review of `head` on merge request `mergeRequest` and the language its card
 * is drawn in; the card route reads everything else (tool calls, the example, rules files) from
 * the stored review, so no text written by people or models travels in the URL.
 */
export function cardToken(
  secret: string,
  target: Omit<CardTarget, 'repo'> & { repo: RepoRef },
): string {
  const text = `${repoKey(target.repo)}!${target.mergeRequest}@${target.head}~${target.locale}`
  const body = Buffer.from(text).toString('base64url')
  return `${body}.${mac(secret, `card:${body}`)}`
}

/** The review a card token names, or `undefined` when it was not signed with `secret`. */
export function verifyCardToken(secret: string, token: string): CardTarget | undefined {
  const [body, signature, ...rest] = token.split('.')
  if (!body || !signature || rest.length || token.length > 600) return undefined
  const expected = Buffer.from(mac(secret, `card:${body}`))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  const match = /^(.+)!(\d+)@([0-9a-f]{7,64})~([\w-]+)$/.exec(
    Buffer.from(body, 'base64url').toString(),
  )
  if (!match?.[1] || !LOCALE.test(match[4] ?? '')) return undefined
  return {
    repo: match[1],
    mergeRequest: Number(match[2]),
    head: match[3] ?? '',
    locale: match[4] ?? 'en',
  }
}

/** Cards drawn from a stored review: the MCP suggestion and the "no review rules" callout. */
export type CardKind = 'mcp' | 'no-rules'

/** Public URL of the `kind` card of the review a `cardToken` names. */
export const cardUrl = (
  publicUrl: string,
  secret: string,
  kind: CardKind,
  target: Omit<CardTarget, 'repo'> & { repo: RepoRef },
) => webUrl(publicUrl, `/badge/card/${kind}/${cardToken(secret, target)}.svg`)

const STATE_CODES: Record<BoxState, string> = {
  done: 'd',
  running: 'r',
  pending: 'p',
  failed: 'f',
  canceled: 'c',
  skipped: 's',
}

/** Box states by their one-letter code in a step panel path. */
export const STATE_OF_CODE: Readonly<Record<string, BoxState>> = {
  d: 'done',
  r: 'running',
  p: 'pending',
  f: 'failed',
  c: 'canceled',
  s: 'skipped',
}

/**
 * Public URL of the step panel image of `steps` (as `liveSteps` gives them) with `minutesLeft`,
 * or ended (`end`); the state travels in the path, so the image is cacheable like other badges:
 * `/badge/steps/<one letter per box>[-<done>of<parts>|-<n>f][~<minutes>].svg`, e.g.
 * `dr-2of5ppp~6.svg`.
 */
export function stepsBadgeUrl(
  publicUrl: string,
  steps: readonly Pick<JobProgressStep, 'id' | 'status' | 'detail'>[],
  options: { minutesLeft?: number; end?: 'done' | 'failed' | 'canceled' } = {},
): string {
  const boxes = boxSteps(steps, options.end)
  const code = boxes
    .map((box) => {
      const parts = /^(\d+) of (\d+) parts$/.exec(box.detail ?? '')
      const found = /^(\d+) findings?$/.exec(box.detail ?? '')
      const detail = parts ? `-${parts[1]}of${parts[2]}` : found ? `-${found[1]}f` : ''
      return `${STATE_CODES[box.state]}${detail}`
    })
    .join('')
  const left =
    options.minutesLeft !== undefined && !options.end
      ? `~${Math.max(1, Math.min(999, Math.round(options.minutesLeft)))}`
      : ''
  return webUrl(publicUrl, `/badge/steps/${code}${left}.svg`)
}

/** The step panel of `steps` as markdown: the image, its alt text the step row. */
const stepsImage = (
  publicUrl: string,
  steps: readonly JobProgressStep[],
  options: { minutesLeft?: number; end?: 'done' | 'failed' | 'canceled' } = {},
) => {
  const left =
    options.minutesLeft !== undefined && !options.end
      ? `~${Math.max(1, Math.round(options.minutesLeft))} min left`
      : undefined
  const alt = stepsAlt(steps, {
    ...(options.end && { end: options.end }),
    ...(left && { left }),
  })
  return `![${alt}](${stepsBadgeUrl(publicUrl, steps, options)})`
}

/** `HH:MM UTC` of `date`, as the edited notes say it. */
const clockOf = (date: Date) => `${date.toISOString().slice(11, 16)} UTC`

/** The live status image of the merge request's newest review, linked to its live progress. */
function liveBadge(context: ReviewActionContext, state: string): string {
  return liveBadgeMarkdown(
    {
      liveStatus: reviewBadgeUrl(
        context.publicUrl,
        context.secret,
        context.repo,
        context.mergeRequest,
      ),
      liveProgress: liveProgressUrl(context.publicUrl, context.repo, context.mergeRequest),
    },
    context.messages ?? englishReviewMessages,
    state,
  )
}

/** Panel URL of the live progress of merge request `mergeRequest`'s reviews. */
export const liveProgressUrl = (publicUrl: string, repo: RepoRef, mergeRequest: number) =>
  webUrl(publicUrl, webPaths.reviews({ mr: `${repoKey(repo)}!${mergeRequest}` }))

/** Cards whose text comes from the catalog alone, drawn per locale. */
export type BannerCard = 'mcp-compact' | 'auto-approve'

/** Public URL of the `card` drawn in `locale` (English when `locale` is not a locale). */
export const cardBannerUrl = (publicUrl: string, locale: string, card: BannerCard) =>
  webUrl(publicUrl, `/badge/card/${LOCALE.test(locale) ? locale : 'en'}/${card}.svg`)

/** The Cancel review button, its hint drawn in the image, for a review of merge request `mergeRequest`. */
export const cancelButton = (context: ReviewActionContext) =>
  staticButton(
    context.publicUrl,
    'cancel-review',
    actionLink({ ...context, action: 'stop', issuedAt: context.now.getTime() }),
    context.messages ?? englishReviewMessages,
  )

/**
 * The block that replaces an off note once a review started: who started it and when (bold), the
 * linked live status image, the step panel (`steps`, which the note is edited with as stages
 * finish; Prepare running before any progress), the Cancel button with its hint drawn in the image
 * and, when `mcpUrl` is set, the compact MCP banner image linked to it.
 */
export function startedActions(
  context: ReviewActionContext & {
    by?: string
    mcpUrl?: string
    steps?: readonly JobProgressStep[]
    minutesLeft?: number
    at?: Date
  },
): string {
  const messages = context.messages ?? englishReviewMessages
  const { t } = messages
  const time = clockOf(context.at ?? context.now)
  const line = context.by
    ? t('started.by', { user: `@${context.by}`, time })
    : t('started.button', { time })
  const steps = context.steps ?? liveSteps('prepare', { verify: true, split: false })
  return [
    line,
    liveBadge(context, context.steps ? 'review running' : 'starting'),
    stepsImage(context.publicUrl, steps, {
      ...(context.minutesLeft !== undefined && { minutesLeft: context.minutesLeft }),
    }),
    buttonMarkdown(cancelButton(context)),
    context.mcpUrl
      ? `[![${t('mcp.compact')} ${t('button.connectMcp')} ›](${cardBannerUrl(context.publicUrl, messages.locale, 'mcp-compact')})](${context.mcpUrl})`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** How a requested review ended, as the started note says it. */
export type ReviewEnd = 'done' | 'failed' | 'canceled'

/**
 * The block that replaces a started note once its review ended: when (bold), the linked live
 * status image (which now shows the result), the step panel in its final state (every step checked
 * when it finished; the step it stopped at marked failed or canceled, from the job's last
 * `steps`) and, unless it finished, the Start review button.
 */
export function finishedActions(
  context: ReviewActionContext & { end: ReviewEnd; steps?: readonly JobProgressStep[] },
): string {
  const { t } = context.messages ?? englishReviewMessages
  const time = clockOf(context.now)
  const line =
    context.end === 'done'
      ? t('started.done', { time })
      : context.end === 'failed'
        ? t('started.failed', { time })
        : t('started.canceled', { time })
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
    liveBadge(context, context.end),
    stepsImage(context.publicUrl, context.steps ?? [], { end: context.end }),
    start ? buttonMarkdown(start) : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The block that replaces the buttons once someone canceled a running review via link: when, the
 * linked live status image, the step panel with the step it stopped at canceled, then Start review,
 * the Auto-review off chip and Turn back on.
 */
export function canceledActions(
  context: ReviewActionContext & { steps?: readonly JobProgressStep[] },
): string {
  const { t } = context.messages ?? englishReviewMessages
  const start = staticButton(
    context.publicUrl,
    'start-review',
    actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
  )
  return [
    t('canceled.link', { time: clockOf(context.now) }),
    liveBadge(context, 'canceled'),
    stepsImage(context.publicUrl, context.steps ?? [], { end: 'canceled' }),
    buttonRow([start, ...offButtons(context)]),
  ].join('\n\n')
}

/**
 * The first message's buttons after Edit REVIEW.md, in the approved order: Repository settings,
 * My review preferences, then with a signing secret the signed No auto-review for this MR while
 * automatic review is on (or, once used, the Auto-review off chip and Turn back on), and Auto-approve
 * rules. Live progress has no button: the linked live status badge opens it.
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
    ...(context.noAutoReview
      ? [
          noAutoReviewButton({
            publicUrl,
            secret: context.noAutoReview.secret,
            repo,
            mergeRequest,
            now: context.noAutoReview.now,
          }),
        ]
      : []),
    staticButton(publicUrl, 'auto-approve-rules', repoTabUrl(publicUrl, repo, 'auto-approve')),
  ]
}

/** The signed No auto-review for this MR button. */
const noAutoReviewButton = (context: ReviewActionContext) =>
  staticButton(
    context.publicUrl,
    'no-auto-review',
    actionLink({ ...context, action: 'cancel', issuedAt: context.now.getTime() }),
  )

const NO_AUTO_REVIEW = /\[!\[[^\]]*\]\([^)\s]*\/badge\/button\/no-auto-review\.svg\)\]\([^)\s]*\)/
const AUTO_OFF =
  /\[!\[[^\]]*\]\([^)\s]*\/badge\/button\/auto-review-off\.svg\)\]\([^)\s]*\)(?:&nbsp; )?\[!\[[^\]]*\]\([^)\s]*\/badge\/button\/turn-back-on\.svg\)\]\([^)\s]*\)/

/**
 * A summary note with its No auto-review for this MR button swapped for the Auto-review off chip
 * and Turn back on (`off`), or back (`on`); `undefined` when the note has no such button to swap.
 */
export function withAutoReviewState(
  body: string,
  state: 'on' | 'off',
  context: ReviewActionContext,
): string | undefined {
  const [from, to] =
    state === 'off'
      ? [NO_AUTO_REVIEW, buttonRow(offButtons(context))]
      : [AUTO_OFF, buttonMarkdown(noAutoReviewButton(context))]
  return from.test(body) ? body.replace(from, () => to) : undefined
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

/**
 * Public URLs of the release overview's summary badge and Create tag button (its hint, naming the
 * branch, drawn in `locale`).
 */
export const releaseImages = (publicUrl: string, locale = 'en'): ReleaseImages => ({
  badge: ({ version, mergeRequests, tasks, reviewed }) =>
    webUrl(publicUrl, `/badge/release/${version}/${mergeRequests}-${tasks}-${reviewed}.svg`),
  tagButton: (tag, branch) =>
    webUrl(
      publicUrl,
      `/badge/tag/${LOCALE.test(locale) ? locale : 'en'}/${Buffer.from(branch).toString('base64url')}/${encodeURIComponent(tag)}.svg`,
    ),
})
