import { type NoteButton, buttonRow, linkLine } from './buttons.ts'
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

const buttonsWithLinks = (buttons: readonly NoteButton[], extra = '') =>
  buttonRow(buttons, [linkLine(buttons), extra])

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
 * The note Holtkeeper posts when it approved a merge request: bold "Approved automatically", the
 * rule and the APPROVALS.md it is kept in (linked to `fileUrl` when given; `virtual` adds
 * "(virtual)"), each condition that held, the footer and the Revoke approval and Edit approval
 * rules buttons. Starts with `APPROVAL_MARKER`.
 */
export function approvalNote(input: {
  rule: string
  virtual: boolean
  fileUrl?: string
  conditions: readonly ApprovalNoteCondition[]
  buttons: readonly NoteButton[]
  messages: ReviewMessages
}): string {
  const { t } = input.messages
  const name = '`APPROVALS.md`'
  const linked = input.fileUrl ? `[${name}](${input.fileUrl})` : name
  const file = `${linked}${input.virtual ? ` (${t('approve.virtual')})` : ''}`
  return [
    APPROVAL_MARKER,
    `✅ **${t('approve.lead')}** ${t('approve.byRule', { rule: input.rule, file })}`,
    input.conditions
      .map((condition) => `- ✓ ${conditionText(condition, input.messages)}`)
      .join('\n'),
    `<sub>${t('approve.footer')}</sub>`,
    buttonsWithLinks(input.buttons),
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
    buttonsWithLinks(input.buttons),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The banner on release merge requests of repositories without auto-approve, posted only when the
 * release meets the release conditions: the bold lead, the facts and what a maintainer can turn
 * on, the Set up auto-approve button and who sees it.
 */
export function approvalBanner(input: {
  buttons: readonly NoteButton[]
  messages: ReviewMessages
}): string {
  const { t } = input.messages
  return [
    APPROVAL_BANNER_MARKER,
    `💡 **${t('banner.autoApproveLead')}** ${t('banner.autoApprove')}`,
    buttonsWithLinks(input.buttons, `<sub>${t('banner.autoApproveNote')}</sub>`),
  ]
    .filter(Boolean)
    .join('\n\n')
}
