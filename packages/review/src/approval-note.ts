import { type NoteButton, buttonMarkdown, buttonRow } from './buttons.ts'
import type { ReviewMessages } from './messages.ts'

/** Marks Holtkeeper's auto-approve note on a merge request. */
export const APPROVAL_MARKER = '<!-- holtkeeper:approval -->'

/** Marks the "Set up auto-approve" banner on a release merge request. */
export const APPROVAL_BANNER_MARKER = '<!-- holtkeeper:approval-banner -->'

/** One condition the approval note lists as met. */
export type ApprovalNoteCondition =
  | { id: 'release'; source: string; target: string }
  | { id: 'reviewed'; count: number; findings: number }
  | { id: 'rule'; reason: string }
  | {
      id: 'pipeline' | 'findings' | 'vulnerabilities' | 'paths' | 'hours' | 'reviewClean' | 'notBot'
    }

const conditionText = (condition: ApprovalNoteCondition, { t }: ReviewMessages) => {
  switch (condition.id) {
    case 'release':
      return t('approve.condition.release', {
        source: `\`${condition.source}\``,
        target: `\`${condition.target}\``,
      })
    case 'reviewed':
      return t('approve.condition.reviewed', {
        count: condition.count,
        findings: condition.findings,
      })
    case 'rule':
      return t('approve.condition.rule', {
        reason: condition.reason.replace(/@(?=\w)/g, '@\u200b'),
      })
    default:
      return t(`approve.condition.${condition.id}`)
  }
}

/**
 * The note Holtkeeper posts when it approved a merge request: the green "Approved automatically"
 * `chip` (an image linked like a button, else bold text), the rule and the APPROVALS.md it is kept
 * in (linked to `fileUrl` when given; `virtual` adds "(virtual)"), each condition that held as a
 * checked line, the footer and the Revoke approval and Edit approval rules buttons. Starts with
 * `APPROVAL_MARKER`.
 */
export function approvalNote(input: {
  rule: string
  virtual: boolean
  fileUrl?: string
  conditions: readonly ApprovalNoteCondition[]
  buttons: readonly NoteButton[]
  messages: ReviewMessages
  /** The green "Approved automatically" state chip. */
  chip?: NoteButton
}): string {
  const { t } = input.messages
  const name = '`APPROVALS.md`'
  const linked = input.fileUrl ? `[${name}](${input.fileUrl})` : name
  const file = `${linked}${input.virtual ? ` (${t('approve.virtual')})` : ''}`
  return [
    APPROVAL_MARKER,
    input.chip?.image
      ? `${buttonMarkdown(input.chip)}<br>\n${t('approve.byRule', { rule: input.rule, file })}`
      : `✅ **${t('approve.lead')}** ${t('approve.byRule', { rule: input.rule, file })}`,
    input.conditions
      .map((condition) => `✓ ${conditionText(condition, input.messages)}`)
      .join('<br>\n'),
    `<sub>${t('approve.footer')}</sub>`,
    buttonRow(input.buttons),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The approval note once the approval was taken back, after a push (`push`) or from its link
 * (`link`), at `time`: the "Approval revoked" `chip` with the time (after a push with the short
 * reason under it), else the sentence, then the Edit approval rules button.
 */
export function revokedApprovalNote(input: {
  why: 'push' | 'link'
  time: string
  buttons: readonly NoteButton[]
  messages: ReviewMessages
  chip?: NoteButton
}): string {
  const { t } = input.messages
  const sentence =
    input.why === 'push'
      ? t('approve.revokedPush', { time: input.time })
      : t('approve.revokedLink', { time: input.time })
  const row = input.chip?.image ? [input.chip, ...input.buttons] : input.buttons
  return [
    APPROVAL_MARKER,
    input.chip?.image ? (input.why === 'push' ? `<sub>${sentence}</sub>` : '') : `_${sentence}_`,
    buttonRow(row),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The banner on release merge requests of repositories without auto-approve, posted only when the
 * release meets the release conditions: the violet `card` image (the bold lead, what a maintainer
 * can turn on and the Set up auto-approve button drawn inside; its alt text the whole text) linked
 * to `cardUrl`, else a quote, then `buttons` (Hide).
 */
export function approvalBanner(input: {
  buttons: readonly NoteButton[]
  messages: ReviewMessages
  card?: string
  cardUrl?: string
}): string {
  const { t } = input.messages
  const text = `${t('banner.autoApproveLead')} ${t('banner.autoApprove')} ${t('button.setUpAutoApprove')}`
  const card = input.card
    ? input.cardUrl
      ? `[![${text}](${input.card})](${input.cardUrl})`
      : `![${text}](${input.card})`
    : `> 💡 **${t('banner.autoApproveLead')}** ${t('banner.autoApprove')}`
  return [APPROVAL_BANNER_MARKER, card, buttonRow(input.buttons)].filter(Boolean).join('\n\n')
}

/** State an edited auto-approve banner shows. */
export type BannerState = 'hidden' | 'set-up'

const bannerStateMarker = (state: BannerState) =>
  `<!-- holtkeeper:approval-banner-state ${state} -->`

/** The state an auto-approve banner `body` was edited to; `undefined` while it still offers. */
export function bannerStateOf(body: string): BannerState | undefined {
  if (body.includes(bannerStateMarker('set-up'))) return 'set-up'
  if (body.includes(bannerStateMarker('hidden'))) return 'hidden'
  return undefined
}

/**
 * What replaces the auto-approve banner once a maintainer hid it (`hidden`) or set auto-approve up
 * (`set-up`): the state `chip` ("Suggestion hidden", "Auto-approve on") with `buttons` beside it
 * (Set up auto-approve, Edit approval rules), else the sentence. Keeps the banner marker and marks
 * the state (`bannerStateOf`).
 */
export function approvalBannerState(input: {
  state: BannerState
  buttons?: readonly NoteButton[]
  messages: ReviewMessages
  chip?: NoteButton
}): string {
  const { t } = input.messages
  const buttons = input.buttons ?? []
  return [
    APPROVAL_BANNER_MARKER,
    bannerStateMarker(input.state),
    input.chip?.image ? '' : t(input.state === 'hidden' ? 'banner.hidden' : 'banner.setUp'),
    buttonRow(input.chip?.image ? [input.chip, ...buttons] : buttons),
  ]
    .filter(Boolean)
    .join('\n\n')
}
