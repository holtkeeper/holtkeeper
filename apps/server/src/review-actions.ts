import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type { RepoRef } from '@holtkeeper/forge'
import {
  ACTIONS_END,
  ACTIONS_START,
  DISMISSED_MARKER,
  type BoxState,
  type CounterKind,
  type NoteButton,
  type ReleaseImages,
  type ReviewMessageKey,
  type ReviewMessages,
  type SeverityGroup,
  boxSteps,
  buttonMarkdown,
  buttonRow,
  englishReviewMessages,
  linkedImage,
  liveBadgeMarkdown,
  liveSteps,
  localBoxes,
  reviewCommand,
  stepDetailText,
  stepStateWords,
  stepsAlt,
  stepsLeftText,
} from '@holtkeeper/review'
import {
  type Action,
  type ButtonIcon,
  type ButtonTone,
  type ChipTone,
  bannerBadge,
  signAction,
  stepsBadge,
} from '@holtkeeper/review-ui'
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
  webUrl(
    publicUrl,
    `/badge/time/${Math.max(0, Math.min(9999, Math.round(estimate.minutes)))}-${estimate.band}.svg`,
  )

/**
 * A static button: its English label key, icon, tone and, for buttons with one, its alt text when
 * it differs from the label and its hint.
 */
interface ButtonSpec {
  label: ReviewMessageKey
  alt?: ReviewMessageKey
  icon: ButtonIcon
  tone: ButtonTone
  /** The hint after the button, English like the label; `{command}` for Start review. */
  hint?: ReviewMessageKey
}

/**
 * Static buttons served at `/badge/button/<name>.svg`. Notes put a button's hint right after it as
 * small raised text; `/badge/hint/<locale>/<name>.svg` (the button with its hint drawn beside
 * it), the button-styled chips (`auto-review-off`, `auto-review-off-here`, `approved`),
 * `turn-back-on` and `live-progress` stay for notes posted by older versions.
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
  'resume-auto-review': {
    label: 'button.autoReviewOff',
    alt: 'button.autoReviewOffAlt',
    icon: 'power',
    tone: 'off',
  },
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
  'set-up-auto-approve': { label: 'button.setUpAutoApprove', icon: 'settings', tone: 'violet' },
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
 * The static button `name` linking to `href`, its alt text in English like its image (the label,
 * or the longer alt text of a button that has one). With `messages`
 * a button that has a hint carries it (English in every review language; `buttonRow` puts it right
 * after the button); Start review's hint names `bot` in its command.
 */
export function staticButton(
  publicUrl: string,
  name: ButtonName,
  href: string,
  messages?: ReviewMessages,
  options: { bot?: string } = {},
): NoteButton {
  const spec = specOf(name)
  const label = englishReviewMessages.t(spec.alt ?? spec.label)
  const image = webUrl(publicUrl, `/badge/button/${name}.svg`)
  if (!messages || !spec.hint) return { label, image, href }
  const bot = options.bot && BOT_NAME.test(options.bot) ? options.bot : undefined
  return {
    label,
    image,
    href,
    hint: messages.t(spec.hint, { command: `\`${reviewCommand(bot)}\`` }),
  }
}

/** A state chip: what it says (in the review language for prose) and its tone. */
interface ChipSpec {
  label: ReviewMessageKey
  tone: ChipTone
}

/**
 * State and tag chips served at `/badge/chip/<locale>/<name>.svg`, drawn unlike buttons: states
 * (auto-review off, approved, suggestion hidden, auto-approve on), the severity labels that lead
 * a finding and the reading hints of the reading order. `revoked` takes the time as
 * `/badge/chip/<locale>/revoked/<HHMM>.svg`.
 */
export const CHIPS = {
  'auto-review-off': { label: 'button.autoReviewOff', tone: 'off' },
  'auto-review-off-here': { label: 'button.autoReviewOffHere', tone: 'off' },
  approved: { label: 'approve.lead', tone: 'green' },
  'banner-hidden': { label: 'chip.bannerHidden', tone: 'off' },
  'auto-approve-on': { label: 'chip.autoApproveOn', tone: 'green' },
  revoked: { label: 'chip.revoked', tone: 'neutral' },
  must: { label: 'label.mustFix', tone: 'red' },
  should: { label: 'label.shouldFix', tone: 'amber' },
  suggestion: { label: 'label.suggestion', tone: 'blue' },
  'look-closely': { label: 'hint.lookClosely', tone: 'red' },
  'new-code': { label: 'hint.newCode', tone: 'amber' },
  skim: { label: 'hint.skim', tone: 'neutral' },
} as const satisfies Record<string, ChipSpec>

/** Name of a chip. */
export type ChipName = keyof typeof CHIPS

/** Whether `name` names a chip. */
export const isChip = (name: string): name is ChipName => Object.hasOwn(CHIPS, name)

const localeOf = (messages: ReviewMessages | undefined) =>
  messages && LOCALE.test(messages.locale) ? messages.locale : 'en'

/** Public URL of chip `name` in `messages`' language; `time` (`HHMM`) for `revoked`. */
export const chipUrl = (
  publicUrl: string,
  name: ChipName,
  messages?: ReviewMessages,
  time?: string,
) =>
  webUrl(
    publicUrl,
    `/badge/chip/${localeOf(messages)}/${name}${name === 'revoked' && time ? `/${time}` : ''}.svg`,
  )

/** Chip `name` linking to `href`, its alt text the chip's words in `messages`' language. */
export function stateChip(
  publicUrl: string,
  name: ChipName,
  href: string,
  messages: ReviewMessages = englishReviewMessages,
  time?: string,
): NoteButton {
  const spec: ChipSpec = CHIPS[name]
  const label = messages.t(spec.label, {
    time: time ? `${time.slice(0, 2)}:${time.slice(2)} UTC` : '',
  })
  return { label, image: chipUrl(publicUrl, name, messages, time), href }
}

const SEVERITY_CHIPS: Record<SeverityGroup, ChipName> = {
  must: 'must',
  should: 'should',
  suggestion: 'suggestion',
}

/** The chip that leads a finding comment of `group`, linking to `href`. */
export const severityChip = (
  publicUrl: string,
  group: SeverityGroup,
  href: string,
  messages?: ReviewMessages,
) => stateChip(publicUrl, SEVERITY_CHIPS[group], href, messages)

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
 * The action block under a finding, between `ACTIONS_START` and `ACTIONS_END`: the signed Dismiss
 * button (calm blue tint) and, right after it when `bot` is set, "Need the bot? Mention `@bot`."
 * as its hint (small raised English text with no-break spaces, so it wraps as a whole).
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
  const button = staticButton(input.publicUrl, 'dismiss', webUrl(input.publicUrl, `/act/${token}`))
  const bot = input.bot && BOT_NAME.test(input.bot) ? input.bot : undefined
  const hint = bot ? messages.t('finding.mentionBot', { bot: `\`@${bot}\`` }) : undefined
  return [ACTIONS_START, buttonRow([{ ...button, ...(hint && { hint }) }]), ACTIONS_END].join(
    '\n\n',
  )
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

/** The signed red Auto-review off for this MR button, which turns it back on (`resume`). */
const turnBackOn = (context: ReviewActionContext) =>
  staticButton(
    context.publicUrl,
    'resume-auto-review',
    actionLink({ ...context, action: 'resume', issuedAt: context.now.getTime() }),
  )

/** The signed Start review button with "or write `@bot review` in a comment" as its hint. */
const startButton = (context: ReviewActionContext & { bot?: string }) =>
  staticButton(
    context.publicUrl,
    'start-review',
    actionLink({ ...context, action: 'review', issuedAt: context.now.getTime() }),
    context.messages ?? englishReviewMessages,
    { ...(context.bot && { bot: context.bot }) },
  )

/** How automatic review is off for a merge request, for the buttons that change it. */
export interface OffState {
  /** Turned off for this merge request alone (No auto-review for this MR, Cancel review). */
  optedOut?: boolean
  /** Turned off by the author's preference. */
  personal?: boolean
}

/**
 * The settings row of an off note, whose heading already says why it is off: for a merge request
 * turned off alone (`optedOut`), the red Auto-review off button that turns it back on, else
 * Change my preference (when the author's preference turned it off) and Repository settings.
 */
function offRow(context: ReviewActionContext & OffState): NoteButton[] {
  if (context.optedOut) return [turnBackOn(context)]
  return [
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
}

/**
 * The buttons of an off note, whose heading already says why it is off: Start review with "or
 * write `@bot review` in a comment" right after it, then the red Auto-review off button
 * that turns it back on for a merge request turned off alone (`optedOut`), else Change my
 * preference (when the author's preference turned it off) and Repository settings.
 */
export function startReviewActions(
  context: ReviewActionContext & OffState & { bot?: string },
): string {
  return [buttonRow([startButton(context)]), buttonRow(offRow(context))].join('\n\n')
}

/**
 * The buttons of an off note once automatic review was turned back on: Start review (with its
 * hint) and the signed No auto-review for this MR.
 */
export function resumedActions(context: ReviewActionContext & { bot?: string }): string {
  return [
    (context.messages ?? englishReviewMessages).t('off.resumed'),
    buttonRow([startButton(context)]),
    buttonRow([noAutoReviewButton(context)]),
  ].join('\n\n')
}

const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * A token naming one merge request, with `head` one reviewed commit and with `job` the run that
 * reviewed it, for its status badge.
 */
function reviewBadgeToken(
  secret: string,
  repo: RepoRef,
  mergeRequest: number,
  head?: string,
  job?: string,
): string {
  const at = head && /^[0-9a-f]{7,64}$/.test(head) ? `@${head}` : ''
  const run = job && JOB_ID.test(job) ? `~${job}` : ''
  const body = Buffer.from(`${repoKey(repo)}!${mergeRequest}${at}${run}`).toString('base64url')
  return `${body}.${mac(secret, `review:${body}`)}`
}

/**
 * Public URL of the live status image of merge request `mergeRequest`: of its newest review,
 * following whatever runs next, with `head` of the newest review of that commit, and with `head`
 * and `job` of that job's run alone, so a note about one run keeps showing that run even when a
 * later run reviews the same commit.
 */
export const reviewBadgeUrl = (
  publicUrl: string,
  secret: string,
  repo: RepoRef,
  mergeRequest: number,
  head?: string,
  job?: string,
) =>
  webUrl(publicUrl, `/badge/review/${reviewBadgeToken(secret, repo, mergeRequest, head, job)}.svg`)

/**
 * The merge request (and reviewed commit and job) a review badge token names, or `undefined` when
 * it was not signed with `secret`.
 */
export function verifyReviewBadgeToken(
  secret: string,
  token: string,
): { repo: string; mergeRequest: number; head?: string; job?: string } | undefined {
  const [body, signature, ...rest] = token.split('.')
  if (!body || !signature || rest.length || token.length > 512) return undefined
  const expected = Buffer.from(mac(secret, `review:${body}`))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  const decoded = Buffer.from(body, 'base64url').toString()
  const match = /^(.+)!(\d+)(?:@([0-9a-f]{7,64}))?(?:~([A-Za-z0-9_-]{1,64}))?$/.exec(decoded)
  const mergeRequest = Number(match?.[2])
  if (!match?.[1] || !Number.isInteger(mergeRequest) || mergeRequest <= 0) return undefined
  return {
    repo: match[1],
    mergeRequest,
    ...(match[3] && { head: match[3] }),
    ...(match[4] && { job: match[4] }),
  }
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

/**
 * Images drawn from a stored review: the "no review rules" callout. `/badge/card/mcp/…` and
 * `/badge/card/split/…` still answer for notes posted by older versions.
 */
export type CardKind = 'no-rules'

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

/** The file name of a step panel image: one letter per box, details, then the minutes left. */
const STEPS_FILE = /^((?:[drpfcs](?:-\d{1,3}of\d{1,3}|-\d{1,4}f)?){5})(?:~(\d{1,3}))?\.svg$/
const STEP_BOX = /([drpfcs])(?:-(\d{1,3})of(\d{1,3})|-(\d{1,4})f)?/g

/** The file name `stepsBadgeUrl` gives the step panel of `steps`. */
function stepsFile(
  steps: readonly Pick<JobProgressStep, 'id' | 'status' | 'detail'>[],
  options: { minutesLeft?: number; end?: 'done' | 'failed' | 'canceled' },
): string {
  const code = boxSteps(steps, options.end)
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
  return `${code}${left}.svg`
}

/**
 * The step panel SVG a `/badge/steps/…` file name describes, always English; `undefined` for a
 * name that is not one.
 */
export function stepsPanelSvg(file: string): string | undefined {
  const match = STEPS_FILE.exec(file)
  if (!match?.[1]) return undefined
  const codes = [...match[1].matchAll(STEP_BOX)]
  const boxes = localBoxes([], undefined).map((box, index) => {
    const code = codes[index]
    const detail = code?.[2]
      ? `${code[2]} of ${code[3]} parts`
      : code?.[4]
        ? `${code[4]} ${code[4] === '1' ? 'finding' : 'findings'}`
        : undefined
    return {
      label: box.label,
      state: STATE_OF_CODE[code?.[1] ?? ''] ?? 'pending',
      ...(detail && { detail: stepDetailText(detail) }),
    }
  })
  const left = match[2] ? stepsLeftText(Number(match[2])) : undefined
  return stepsBadge({
    steps: boxes,
    ...(left && { left }),
    words: stepStateWords,
    title: englishReviewMessages.t('steps.title'),
  })
}

/**
 * Public URL of the step panel image of `steps` (as `liveSteps` gives them) with `minutesLeft`,
 * or ended (`end`), English in every review language; the state travels in the path, so the
 * image is cacheable like other badges and an edited note showing other steps gets another URL:
 * `/badge/steps/<one letter per box>[-<done>of<parts>|-<n>f][~<minutes>].svg`, e.g.
 * `dr-2of5ppp~6.svg`.
 */
export function stepsBadgeUrl(
  publicUrl: string,
  steps: readonly Pick<JobProgressStep, 'id' | 'status' | 'detail'>[],
  options: { minutesLeft?: number; end?: 'done' | 'failed' | 'canceled' } = {},
): string {
  return webUrl(publicUrl, `/badge/steps/${stepsFile(steps, options)}`)
}

/** The step panel of `steps` as markdown: the image linked to live progress, its alt text the steps. */
const stepsImage = (
  context: ReviewActionContext,
  steps: readonly JobProgressStep[],
  options: { minutesLeft?: number; end?: 'done' | 'failed' | 'canceled' } = {},
) => {
  const left =
    options.minutesLeft !== undefined && !options.end
      ? stepsLeftText(options.minutesLeft)
      : undefined
  const alt = stepsAlt(steps, {
    ...(options.end && { end: options.end }),
    ...(left && { left }),
  })
  return linkedImage(
    alt,
    stepsBadgeUrl(context.publicUrl, steps, options),
    liveProgressUrl(context.publicUrl, context.repo, context.mergeRequest),
  )
}

/** `HH:MM UTC` of `date`, as the edited notes say it. */
const clockOf = (date: Date) => `${date.toISOString().slice(11, 16)} UTC`

/**
 * The live status image of the merge request's newest review (with `head` of that commit's
 * review, with `run` too of that job's run), linked to its live progress; `version` names what a
 * note still being edited shows, so each edit gets a new image URL (`liveBadgeMarkdown`).
 */
function liveBadge(
  context: ReviewActionContext,
  state: string,
  head?: string,
  version?: string,
  run?: string,
): string {
  return liveBadgeMarkdown(
    {
      liveStatus: reviewBadgeUrl(
        context.publicUrl,
        context.secret,
        context.repo,
        context.mergeRequest,
        head,
        run,
      ),
      liveProgress: liveProgressUrl(context.publicUrl, context.repo, context.mergeRequest),
    },
    context.messages ?? englishReviewMessages,
    state,
    version,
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

/** The compact MCP banner in `messages`' language, as `/badge/card/<locale>/mcp-compact.svg` draws it. */
export const mcpCompactSvg = (messages: ReviewMessages) =>
  bannerBadge({
    tone: 'violet',
    icon: 'link',
    text: messages.t('mcp.compact'),
    action: `${englishReviewMessages.t('button.connectMcp')} ›`,
  })

/** The Cancel review button with its hint, for a review of merge request `mergeRequest`. */
export const cancelButton = (context: ReviewActionContext) =>
  staticButton(
    context.publicUrl,
    'cancel-review',
    actionLink({ ...context, action: 'stop', issuedAt: context.now.getTime() }),
    context.messages ?? englishReviewMessages,
  )

/**
 * The block that replaces an off note once a review started: who started it and when (bold), the
 * linked live status image, the step panel linked to live progress (`steps`, which the note is
 * edited with as stages finish; Prepare running before any progress, the time left in the running
 * step), the Cancel button with its hint after it and, when `mcpUrl` is set, the compact MCP
 * banner image linked to it. The live status image's URL carries a version naming the steps,
 * minutes left, `findings`, `agents` and `tick`, so every edit of the note redraws it.
 */
export function startedActions(
  context: ReviewActionContext & {
    by?: string
    mcpUrl?: string
    steps?: readonly JobProgressStep[]
    minutesLeft?: number
    findings?: number
    agents?: { running: number; total: number }
    /** The whole minute the shown progress was reported in, so the elapsed time redraws too. */
    tick?: number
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
  const minutes = context.minutesLeft !== undefined && { minutesLeft: context.minutesLeft }
  const version = [
    stepsFile(steps, { ...minutes }),
    context.findings ?? '',
    context.agents ? `${context.agents.running}/${context.agents.total}` : '',
    context.tick ?? '',
  ].join(':')
  return [
    line,
    liveBadge(context, context.steps ? 'review running' : 'starting', undefined, version),
    stepsImage(context, steps, { ...minutes }),
    buttonRow([cancelButton(context)]),
    context.mcpUrl
      ? linkedImage(
          `${t('mcp.compact')} ${t('button.connectMcp')} ›`,
          cardBannerUrl(context.publicUrl, messages.locale, 'mcp-compact'),
          context.mcpUrl,
        )
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** How a requested review ended, as the started note says it. */
export type ReviewEnd = 'done' | 'failed' | 'canceled'

/**
 * The block that replaces a started note once its review ended: when (bold), the live status
 * image of that run (`head` and the job `run`) linked to live progress (its URL versioned by the end and `run`,
 * fixed once written, so a later run edited into the same note does not show this one's picture),
 * the step panel in its final state (every
 * step checked when it finished; the step it stopped at marked failed or canceled, from the job's
 * last `steps`), then the buttons of the merge request's off state (the note's heading already
 * says it is off): Start review (with its hint) and, for one turned off alone, the red Auto-review
 * off button, else Change my preference (personal) and Repository settings.
 */
export function finishedActions(
  context: ReviewActionContext &
    OffState & {
      end: ReviewEnd
      steps?: readonly JobProgressStep[]
      head?: string
      /** The job id of the run that ended. */
      run?: string
      bot?: string
    },
): string {
  const { t } = context.messages ?? englishReviewMessages
  const time = clockOf(context.now)
  const line =
    context.end === 'done'
      ? t('started.done', { time })
      : context.end === 'failed'
        ? t('started.failed', { time })
        : t('started.canceled', { time })
  return [
    line,
    liveBadge(
      context,
      context.end,
      context.head,
      `${context.end}:${context.run ?? ''}`,
      context.run,
    ),
    stepsImage(context, context.steps ?? [], { end: context.end }),
    buttonRow([startButton(context)]),
    buttonRow(offRow(context)),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The block that replaces the buttons once someone canceled a running review via link: when and
 * that auto-review stays off (bold line), the live status image of that run (`head` and `run`, versioned
 * by `run` like `finishedActions`), the step
 * panel with the step it stopped at canceled, then Start review (with its hint) and the red
 * Auto-review off button that turns it back on.
 */
export function canceledActions(
  context: ReviewActionContext & {
    steps?: readonly JobProgressStep[]
    head?: string
    /** The job id of the run that was canceled. */
    run?: string
    bot?: string
  },
): string {
  const { t } = context.messages ?? englishReviewMessages
  return [
    t('canceled.link', { time: clockOf(context.now) }),
    liveBadge(context, 'canceled', context.head, `canceled:${context.run ?? ''}`, context.run),
    stepsImage(context, context.steps ?? [], { end: 'canceled' }),
    buttonRow([startButton(context)]),
    buttonRow([turnBackOn(context)]),
  ].join('\n\n')
}

/**
 * The first message's buttons after Edit REVIEW.md, in one row: Repository settings, the signed
 * No auto-review for this MR while automatic review is on (with a signing secret), My review
 * preferences and Auto-approve rules. Live progress has no button: the linked live status badge
 * opens it.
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
    staticButton(publicUrl, 'my-preferences', webUrl(publicUrl, webPaths.account('reviews'))),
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
const AUTO_OFF = /\[!\[[^\]]*\]\([^)\s]*\/badge\/button\/resume-auto-review\.svg\)\]\([^)\s]*\)/
const LEGACY_AUTO_OFF =
  /\[!\[[^\]]*\]\([^)\s]*\/badge\/(?:button|chip\/[\w-]+)\/auto-review-off\.svg\)\]\([^)\s]*\)(?:&nbsp; )?\[!\[[^\]]*\]\([^)\s]*\/badge\/button\/turn-back-on\.svg\)\]\([^)\s]*\)/

/**
 * A summary note with its No auto-review for this MR button swapped for the red Auto-review off
 * for this MR button that turns it back on (`off`), or back (`on`, also from the off chip and
 * Turn back on pair of notes posted by older versions); `undefined` when the note has no such
 * button to swap.
 */
export function withAutoReviewState(
  body: string,
  state: 'on' | 'off',
  context: ReviewActionContext,
): string | undefined {
  if (state === 'off') {
    const to = buttonMarkdown(turnBackOn(context))
    return NO_AUTO_REVIEW.test(body) ? body.replace(NO_AUTO_REVIEW, () => to) : undefined
  }
  const to = buttonMarkdown(noAutoReviewButton(context))
  const from = [LEGACY_AUTO_OFF, AUTO_OFF].find((pattern) => pattern.test(body))
  return from ? body.replace(from, () => to) : undefined
}

/**
 * Public URL of the thin count chip of one counter of a review summary:
 * `/badge/count/<must|should|suggestions|images>/<count>.svg`; labels are always English.
 */
export const countChipUrl = (publicUrl: string, kind: CounterKind, count: number) =>
  webUrl(publicUrl, `/badge/count/${kind}/${Math.max(0, Math.min(9999, Math.round(count)))}.svg`)

const pathNumber = (value: number | undefined) => String(Math.max(0, Math.round(value ?? 0)))
const pathWord = (value: string | undefined) =>
  value && /^[a-z0-9]{1,8}$/.test(value.toLowerCase()) ? value.toLowerCase() : '_'

/**
 * Public URL of the Size / Dimensions / Format cards of an image finding, drawn in `locale`:
 * `/badge/image/<locale>/<bytes>-<after>/<w>x<h>-<tw>x<th>/<format>-<suggested>.svg`, `0` and `_`
 * for unknown parts. Only measured numbers and format names travel in the path.
 */
export function imageStatsUrl(
  publicUrl: string,
  locale: string,
  stats: {
    bytes: number
    after?: number
    width?: number
    height?: number
    targetWidth?: number
    targetHeight?: number
    format: string
    suggested?: string
  },
): string {
  return webUrl(
    publicUrl,
    `/badge/image/${LOCALE.test(locale) ? locale : 'en'}/${pathNumber(stats.bytes)}-${pathNumber(stats.after)}/${pathNumber(stats.width)}x${pathNumber(stats.height)}-${pathNumber(stats.targetWidth)}x${pathNumber(stats.targetHeight)}/${pathWord(stats.format)}-${pathWord(stats.suggested)}.svg`,
  )
}

/** Public URLs of the release overview's summary badge and Create tag button. */
export const releaseImages = (publicUrl: string): ReleaseImages => ({
  badge: ({ version, mergeRequests, tasks, reviewed }) =>
    webUrl(publicUrl, `/badge/release/${version}/${mergeRequests}-${tasks}-${reviewed}.svg`),
  tagButton: (tag) => webUrl(publicUrl, `/badge/tag/${encodeURIComponent(tag)}.svg`),
})
