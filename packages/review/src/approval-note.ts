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

/** A linked button of a bot note: label, image (absent: a plain link) and target. */
export interface NoteButton {
  label: string
  href: string
  image?: string
}

const button = (item: NoteButton) =>
  item.image
    ? `[![${item.label}](${item.image})](${item.href})`
    : `**[${item.label}](${item.href})**`

const buttonRow = (buttons: readonly NoteButton[]) =>
  buttons.length
    ? [
        buttons.map(button).join(' '),
        `<sub>${buttons.map((item) => `[${item.label}](${item.href})`).join(' · ')}</sub>`,
      ].join('\n\n')
    : ''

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
 * The note Holtkeeper posts when it approved a merge request: the rule and where it is kept
 * (`virtual` adds "(virtual)" after APPROVALS.md), each condition that held, the footer and the
 * Revoke approval and Edit approval rules buttons. Starts with `APPROVAL_MARKER`.
 */
export function approvalNote(input: {
  rule: string
  virtual: boolean
  conditions: readonly ApprovalNoteCondition[]
  buttons: readonly NoteButton[]
  messages: ReviewMessages
}): string {
  const { t } = input.messages
  const file = `APPROVALS.md${input.virtual ? ` (${t('approve.virtual')})` : ''}`
  return [
    APPROVAL_MARKER,
    `✅ **${t('approve.title', { rule: input.rule, file })}**`,
    input.conditions
      .map((condition) => `- ✓ ${conditionText(condition, input.messages)}`)
      .join('\n'),
    `<sub>${t('approve.footer')}</sub>`,
    buttonRow(input.buttons),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The approval note once the approval was taken back, after a push (`push`) or from its link
 * (`link`), at `time`, with the Edit approval rules button.
 */
export function revokedApprovalNote(input: {
  why: 'push' | 'link'
  time: string
  buttons: readonly NoteButton[]
  messages: ReviewMessages
}): string {
  const { t } = input.messages
  return [
    APPROVAL_MARKER,
    `_${input.why === 'push' ? t('approve.revokedPush', { time: input.time }) : t('approve.revokedLink', { time: input.time })}_`,
    buttonRow(input.buttons),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The banner on release merge requests of repositories without auto-approve. */
export function approvalBanner(input: {
  buttons: readonly NoteButton[]
  messages: ReviewMessages
}): string {
  const { t } = input.messages
  return [
    APPROVAL_BANNER_MARKER,
    `💡 ${t('banner.autoApprove')}`,
    buttonRow(input.buttons),
    `<sub>${t('banner.autoApproveNote')}</sub>`,
  ]
    .filter(Boolean)
    .join('\n\n')
}
