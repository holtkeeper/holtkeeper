import { type NoteButton, buttonRow } from './buttons.ts'
import { findingMarker, MARKER_PREFIX, markerOf } from './dedupe.ts'
import { type ReviewMessageKey, type ReviewMessages, englishReviewMessages } from './messages.ts'
import { ruleLine } from './rule-refs.ts'
import {
  type AssetResult,
  type ReviewCategory,
  type ReviewData,
  type ReviewFinding,
  type ReviewSeverity,
  type ReviewSize,
  type ReviewWalkthrough,
  type SkippedFile,
  type StoredRuleSource,
  type ThreadAction,
  categories,
  severities,
} from './schema.ts'
import { formatDuration } from './size.ts'

const severityLabel: Record<ReviewSeverity, string> = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
  info: 'Info',
}

const skipLabel: Record<SkippedFile['reason'], ReviewMessageKey> = {
  ignored: 'notReviewed.ignored',
  binary: 'notReviewed.binary',
  collapsed: 'notReviewed.collapsed',
  deleted: 'notReviewed.deleted',
  unchanged: 'notReviewed.unchanged',
  'too-large': 'notReviewed.tooLarge',
}

/** Start of the action block of a finding comment (Dismiss button and its note). */
export const ACTIONS_START = '<!-- holtkeeper:actions -->'
/** End of the action block of a finding comment. */
export const ACTIONS_END = '<!-- /holtkeeper:actions -->'

/** `body` with its action block replaced by `block`; `block` added before the marker when it has none. */
export function replaceActions(body: string, block: string): string {
  const start = body.indexOf(ACTIONS_START)
  const end = body.indexOf(ACTIONS_END)
  if (start >= 0 && end > start)
    return body.slice(0, start) + block + body.slice(end + ACTIONS_END.length)
  const marker = body.lastIndexOf('<!--')
  return marker >= 0
    ? `${body.slice(0, marker).trimEnd()}\n\n${block}\n\n${body.slice(marker)}`
    : `${body.trimEnd()}\n\n${block}`
}

/** Marks a finding comment a later push fixed; replies in its thread are ignored. */
export const FIXED_MARKER = '<!-- holtkeeper:actions-fixed -->'
/** Marks a finding comment someone dismissed with its button. */
export const DISMISSED_MARKER = '<!-- holtkeeper:actions-dismissed -->'

/** Whether finding comment `body` was edited to say a later push fixed it. */
export const isFixedFinding = (body: string) => body.includes(FIXED_MARKER)

/** Whether finding comment `body` was dismissed with its button. */
export const isDismissedFinding = (body: string) => body.includes(DISMISSED_MARKER)

/** A finding comment edited after a later push fixed it: its actions give way to "Fixed in `<sha>`". */
export function fixedFindingBody(
  body: string,
  head: string,
  messages: ReviewMessages = englishReviewMessages,
): string {
  const block = [
    ACTIONS_START,
    `_${messages.t('finding.fixedIn', { head: head.slice(0, 8) })}_`,
    FIXED_MARKER,
    ACTIONS_END,
  ].join('\n\n')
  return replaceActions(body, block)
}

/**
 * The note body of one inline finding, with the marker later runs recognize: the finding, the
 * REVIEW.md rule it applies when it names one, then `footer` (e.g. action buttons) when given.
 */
export function commentBody(
  finding: Pick<ReviewFinding, 'id' | 'severity' | 'category' | 'title' | 'body' | 'source'> &
    Partial<Pick<ReviewFinding, 'rule'>>,
  options: { footer?: string; messages?: ReviewMessages } = {},
): string {
  const source = finding.source === 'agent' ? '' : ` · ${finding.source}`
  const messages = options.messages ?? englishReviewMessages
  return [
    `**${severityLabel[finding.severity]}** · ${finding.category}${source} — **${finding.title}**`,
    finding.body.trim(),
    finding.rule ? ruleLine(finding.rule, messages.t('finding.rule')) : '',
    options.footer?.trim() ?? '',
    findingMarker(finding.id),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The short rules line of the first review summary, after the findings: every source the review read
 * ("Rules: REVIEW.md · src/api/REVIEW.md · AGENTS.md"), MR-changed REVIEW files and unreadable
 * links marked; with no REVIEW.md, a warning pointing at the panel's rules page.
 */
export function rulesNotice(
  input: {
    sources: readonly StoredRuleSource[]
    /** Whether any review rule was read; older records only have `reviewMd`. */
    hasRules?: boolean
    reviewMd?: 'repo' | 'virtual' | 'none'
    rulesPageUrl?: string
  },
  messages: ReviewMessages = englishReviewMessages,
): string {
  const { t } = messages
  const labels = input.sources.flatMap((source) => {
    if (source.kind === 'defaults' || source.kind === 'image-checks' || source.skipped) return []
    const label = `\`${source.label.replace(/`/g, '')}\``
    if (source.status && source.status !== 'ok')
      return [t('rules.skipped', { label, reason: SKIP_REASONS[source.status] })]
    return [source.targetBranch ? t('rules.targetBranch', { label }) : label]
  })
  const used = labels.length ? `<sub>${t('rules.used', { sources: labels.join(' · ') })}</sub>` : ''
  const noRules = input.hasRules === undefined ? input.reviewMd === 'none' : !input.hasRules
  const none = noRules
    ? input.rulesPageUrl
      ? t('rules.none', { url: input.rulesPageUrl })
      : t('rules.noneNoLink')
    : ''
  return [none, used].filter(Boolean).join('\n\n')
}

const SKIP_REASONS: Record<Exclude<NonNullable<StoredRuleSource['status']>, 'ok'>, string> = {
  missing: 'missing',
  unreadable: 'not readable',
  forbidden: 'no access',
  'other-forge': 'other forge',
  'unknown-repo': 'unknown repository',
  cycle: 'cycle',
  'too-deep': 'too deep',
}

/**
 * The "Images" block of the summary: image check results the review kept, each with its
 * message, and a link to the image check settings.
 */
export function assetsBlock(
  assets: readonly AssetResult[] | undefined,
  options: { configureUrl?: string; messages?: ReviewMessages } = {},
): string {
  const kept = (assets ?? []).filter((asset) => asset.kept)
  if (!kept.length) return ''
  const { t } = options.messages ?? englishReviewMessages
  const icon = { error: '🛑', warning: '⚠️', info: 'ℹ️' } as const
  const rows = kept.map(
    (asset) =>
      `- ${icon[asset.severity]} \`${asset.path}\`: ${asset.message}${asset.note ? ` ${asset.note}` : ''}`,
  )
  const link = options.configureUrl
    ? `\n\n<sub>[${t('assets.configure')}](${options.configureUrl})</sub>`
    : ''
  return `**${t('assets.title')}**\n\n${rows.join('\n')}${link}`
}

/** Marker of the note that says automatic review is off for a merge request. */
export const REVIEW_OFF_MARKER = `<!-- ${MARKER_PREFIX} review-off -->`

/** Whether `body` is a note `offNote` wrote. */
export const isOffNote = (body: string) => body.includes(REVIEW_OFF_MARKER)

/**
 * The single note on a merge request automatic review leaves alone: why (repository setting,
 * the author's preference or this merge request's opt-out, with the reason when given), how to
 * ask for a review, and `actions` (e.g. the signed Start review button and settings links)
 * between `ACTIONS_START` and `ACTIONS_END`, so a later edit can replace them.
 */
export function offNote(
  input: {
    level: 'repository' | 'personal' | 'merge-request'
    reason?: string
    bot?: string
    actions?: string
  },
  messages: ReviewMessages = englishReviewMessages,
): string {
  const { t } = messages
  const heading =
    input.level === 'personal'
      ? t('off.personal')
      : input.level === 'merge-request'
        ? t('off.mergeRequest')
        : t('off.repository')
  const reason = input.reason ? ` ${t('off.reason', { reason: input.reason.trim() })}` : ''
  const bot = input.bot ? `@${input.bot}` : 'Holtkeeper'
  return [
    `**${heading}**${reason}`,
    input.actions ? t('off.howTo', { bot }) : t('off.howToNoButton', { bot }),
    input.actions ? [ACTIONS_START, input.actions.trim(), ACTIONS_END].join('\n\n') : '',
    REVIEW_OFF_MARKER,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * What the first review message of a merge request adds under the rules line: `buttons` (e.g. the
 * signed "No auto-review for this MR" button) with the links to the repository's review setting
 * and the author's preference right under them, and the MCP suggestion. Later reviews only get
 * `requested`: the line under a review someone asked for while automatic review is off.
 */
export interface ReviewIntro {
  settings?: { personal: string; repository: string }
  buttons?: readonly NoteButton[]
  /**
   * The MCP suggestion. `tools` names the public MCP tools; the review lists how often its agents
   * called them when that adds up to at least 3.
   */
  mcpPromo?: { url: string; tools?: readonly string[] }
  /** The live status image of the merge request's newest review, under the first heading. */
  liveStatus?: string
  /** The time badge image of the human review summary for a review time and band. */
  timeBadge?: (estimate: { minutes: number; band: string }) => string
  /** The review was requested and automatic review is off: say how to review new commits. */
  requested?: { bot?: string }
}

const MCP_CALLS_SHOWN = 3

const mcpCalls = (
  tools: readonly string[] | undefined,
  calls: Readonly<Record<string, number>> | undefined,
) => {
  const used = (tools ?? [])
    .flatMap((tool) => (calls?.[tool] ? [{ tool, count: calls[tool] }] : []))
    .toSorted((a, b) => b.count - a.count || (a.tool < b.tool ? -1 : 1))
  return used.reduce((sum, item) => sum + item.count, 0) >= MCP_CALLS_SHOWN ? used : []
}

const quoted = (lines: readonly string[]) =>
  lines
    .filter(Boolean)
    .flatMap((line, index) => (index ? ['>', `> ${line}`] : [`> ${line}`]))
    .join('\n')

/**
 * The lines `intro` adds to the first summary note; `''` when it has none. `toolCalls` are the
 * review's calls per tool name: when the public MCP tools (`ReviewIntro.mcpPromo.tools`) add up
 * to at least 3 calls, the MCP suggestion says how often the review asked Holtkeeper, lists the
 * tools with their counts (most used first) and `example`, the agent's line on what they answered;
 * otherwise it is the plain suggestion.
 */
export function introBlock(
  intro: ReviewIntro | undefined,
  messages: ReviewMessages = englishReviewMessages,
  toolCalls?: Readonly<Record<string, number>>,
  example?: string,
): string {
  if (!intro) return ''
  const { t } = messages
  const settings = intro.settings
    ? `<sub>${t('intro.settings')} [${t('button.repoSettings')}](${intro.settings.repository}) · [${t('button.myPreferences')}](${intro.settings.personal})</sub>`
    : ''
  const used = mcpCalls(intro.mcpPromo?.tools, toolCalls)
  const total = used.reduce((sum, item) => sum + item.count, 0)
  const promo = !intro.mcpPromo
    ? ''
    : used.length
      ? quoted([
          `💡 **${t('mcp.statsTitle', { count: total })}** ${t('mcp.statsBody')}`,
          used.map(({ tool, count }) => `\`${tool} ×${count}\``).join(' '),
          example?.trim() ? t('mcp.example', { example: example.replace(/\s+/g, ' ').trim() }) : '',
          `[${t('button.setupMcp')} ›](${intro.mcpPromo.url})`,
        ])
      : `> 💡 ${t('mcp.promo')} [${t('button.connectMcp')} ›](${intro.mcpPromo.url})`
  const why =
    intro.mcpPromo && intro.settings
      ? `<sub>${t('mcp.whyShown', { url: intro.settings.personal })}</sub>`
      : ''
  return [buttonRow(intro.buttons ?? [], settings), promo, why].filter(Boolean).join('\n\n')
}

/** The last line of a requested review's summary while automatic review is off. */
export function requestedFooter(
  intro: ReviewIntro | undefined,
  messages: ReviewMessages = englishReviewMessages,
): string {
  if (!intro?.requested) return ''
  const bot = intro.requested.bot ? `@${intro.requested.bot}` : 'Holtkeeper'
  return `<sub>${messages.t('requested.footer', { bot })}</sub>`
}

/**
 * The category, severity and finding id of an inline comment `commentBody` wrote; `undefined` for
 * other notes, ours or not.
 */
export function commentFinding(
  body: string,
): { category: ReviewCategory; severity: ReviewSeverity; findingId: string } | undefined {
  const findingId = markerOf(body)
  if (!findingId) return undefined
  const match = /^\*\*(\w+)\*\* · (\w+)/.exec(body.trimStart())
  const category = categories.find((name) => name === match?.[2])
  const severity = severities.find((name) => severityLabel[name] === match?.[1])
  return category && severity ? { category, severity, findingId } : undefined
}

/** The marker of the summary note; carries the reviewed head. */
export const summaryMarker = (head: string) => `<!-- ${MARKER_PREFIX} summary head=${head} -->`

const SUMMARY_HEADING = '### Holtkeeper review:'

/** Whether `body` is a summary note `summaryNote` wrote: its heading first and its marker. */
export const isSummaryNote = (body: string) =>
  body.trimStart().startsWith(SUMMARY_HEADING) &&
  body.includes(`<!-- ${MARKER_PREFIX} summary head=`)

const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()

/** The walkthrough as a Markdown table: files of each logical change and what changed. */
export function walkthroughTable(
  walkthrough: ReviewWalkthrough,
  messages: ReviewMessages = englishReviewMessages,
): string {
  const rows = walkthrough.map(
    (step) =>
      `| ${step.files.map((file) => `\`${cell(file)}\``).join('<br>')} | ${cell(step.change)} |`,
  )
  return `| ${cell(messages.t('walkthrough.files'))} | ${cell(messages.t('walkthrough.change'))} |\n| --- | --- |\n${rows.join('\n')}`
}

/** Counts of posted findings per severity, most severe first. */
export function countBySeverity(findings: readonly Pick<ReviewFinding, 'severity'>[]) {
  return severities.toReversed().map((severity) => ({
    severity,
    count: findings.filter((f) => f.severity === severity).length,
  }))
}

/**
 * The advice to split a large merge request: the estimate (with `extra` after it), the advice
 * and the note for code an AI agent writes; `''` without advice. When the agent found that
 * splitting would not help, only the estimate and its reason.
 */
export function sizeAdviceBlock(size: ReviewSize | undefined, extra = ''): string {
  const advice = size?.advice
  if (!advice) return ''
  const { texts } = advice
  const lead = [`**${[texts.estimate, texts.limit].filter(Boolean).join(' ')}**`, extra]
    .filter(Boolean)
    .join(' ')
  if (!advice.splittable) return [lead, advice.reason ?? ''].filter(Boolean).join('\n\n')
  return [`${lead} ${texts.split}`, `_${texts.ai}_`].join('\n\n')
}

const sizeEmoji = { ok: '⏱️', large: '⚠️', 'too-large': '🛑' } as const

/**
 * The estimated review time and the review effort as a quoted block that leads with an emoji per
 * level (⏱️ ok, ⚠️ large, 🛑 too large): the advice to split when the size carries one, else one
 * bold line saying the estimate (for the whole merge request when `mode` is incremental), the
 * effort after the estimate when known. `''` without an estimate.
 */
export function sizeCallout(
  size: ReviewSize | undefined,
  mode: ReviewData['mode'],
  messages: ReviewMessages = englishReviewMessages,
  effort?: number,
): string {
  if (!size?.minutes) return ''
  const effortText = effort ? messages.t('scope.effort', { effort }) : ''
  const body =
    sizeAdviceBlock(size, effortText) ||
    [
      `**${messages.t(mode === 'incremental' ? 'scope.timeWhole' : 'scope.time', {
        time: formatDuration(size.minutes, messages),
      })}**`,
      effortText,
    ]
      .filter(Boolean)
      .join(' ')
  return `${sizeEmoji[size.level]} ${body}`
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')
}

/**
 * The summary note: verdict, the live status image and the human review summary (`extras`), the
 * estimated review time (or the advice to split the merge request) as a callout, the agent's
 * summary, a table of findings by severity, what happened to earlier threads, what was not
 * reviewed, after a review how long it took and what it cost (when `durationMs` and
 * `usage.costUsd` are set), then the rules used (`extras.notice`), the buttons and MCP suggestion
 * (`extras.intro`) and the request to answer wrong comments. Fixed texts come from `messages`
 * (English by default); the heading, severity labels and markers never change.
 */
export function summaryNote(
  data: Pick<
    ReviewData,
    | 'head'
    | 'previousHead'
    | 'mode'
    | 'verdict'
    | 'summary'
    | 'walkthrough'
    | 'effort'
    | 'size'
    | 'comments'
    | 'threads'
    | 'skipped'
    | 'stats'
    | 'checks'
  > &
    Partial<Pick<ReviewData, 'usage' | 'durationMs' | 'assets'>>,
  messages: ReviewMessages = englishReviewMessages,
  extras: {
    notice?: string
    intro?: string
    footer?: string
    assetsUrl?: string
    /** The live status image line, right under the heading. */
    live?: string
    /**
     * The human review summary (`humanSummaryBlock`), first under the heading; it replaces the
     * review time callout unless that advises splitting the merge request.
     */
    human?: string
  } = {},
): string {
  const { t } = messages
  const posted = data.comments.filter((c) => c.posted)
  const verdict =
    data.verdict === 'needs-changes'
      ? t('verdict.needsChanges')
      : data.verdict === 'looks-good'
        ? t('verdict.looksGood')
        : t('verdict.notReviewed')
  const scope =
    data.mode === 'incremental'
      ? t('scope.incremental', {
          from: data.previousHead?.slice(0, 8) ?? '',
          to: data.head.slice(0, 8),
        })
      : t('scope.full', { head: data.head.slice(0, 8) })
  const callout =
    extras.human && (!data.size || data.size.level === 'ok')
      ? ''
      : sizeCallout(data.size, data.mode, messages, data.effort)
  const stats = [
    t('scope.stats', { scope, files: data.stats.files, lines: data.stats.changedLines }),
    data.effort && !callout ? t('scope.effort', { effort: data.effort }) : '',
  ]
  const lines = [
    `${SUMMARY_HEADING} ${verdict}`,
    extras.live ?? '',
    extras.human ?? '',
    callout,
    data.summary.trim(),
    stats.filter(Boolean).join(' '),
    assetsBlock(data.assets, {
      messages,
      ...(extras.assetsUrl && { configureUrl: extras.assetsUrl }),
    }),
  ]
  if (data.walkthrough?.length)
    lines.push(
      `<details><summary>Walkthrough</summary>\n\n${walkthroughTable(data.walkthrough, messages)}\n\n</details>`,
    )
  if (data.mode !== 'skipped') {
    lines.push(
      [
        `| Severity | ${cell(t('findings.count'))} |`,
        '| --- | ---: |',
        ...countBySeverity(posted).map(
          ({ severity, count }) => `| ${severityLabel[severity]} | ${count} |`,
        ),
      ].join('\n'),
    )
  }

  const resolved = data.threads.filter((thread) => thread.action === 'resolved').length
  const open = data.threads.length - resolved
  if (resolved || open) lines.push(t('threads.earlier', { resolved, open }))

  const notReviewed: string[] = data.skipped
    .filter((s) => s.reason !== 'unchanged')
    .map((s) => `- \`${s.path}\` — ${t(skipLabel[s.reason])}`)
  const { belowSeverity, overLimit } = data.stats.dropped
  if (belowSeverity)
    notReviewed.push(`- ${t('notReviewed.belowSeverity', { count: belowSeverity })}`)
  if (overLimit) notReviewed.push(`- ${t('notReviewed.overLimit', { count: overLimit })}`)
  for (const check of data.checks.filter((c) => !c.ok))
    notReviewed.push(
      `- ${t('notReviewed.checkFailed', { name: check.name, error: check.error ?? 'unknown error' })}`,
    )
  const failed = data.comments.filter((c) => !c.posted).length
  if (failed) notReviewed.push(`- ${t('notReviewed.rejected', { count: failed })}`)
  if (notReviewed.length)
    lines.push(
      `<details><summary>${t('notReviewed.title')}</summary>\n\n${notReviewed.join('\n')}\n\n</details>`,
    )

  const cost = data.usage?.costUsd
  if (data.mode !== 'skipped' && cost !== undefined && data.durationMs !== undefined)
    lines.push(
      `<sub>${t('summary.cost', {
        time: formatDuration(Math.max(1, Math.round(data.durationMs / 60_000)), messages),
        cost: cost.toFixed(2),
      })}</sub>`,
    )
  if (extras.notice) lines.push(extras.notice)
  if (extras.intro) lines.push(extras.intro)
  if (data.mode !== 'skipped') lines.push(t('summary.feedback'))
  if (extras.footer) lines.push(extras.footer)
  lines.push(summaryMarker(data.head))
  return lines.filter(Boolean).join('\n\n')
}

/** Body of a reply to a thread, with our marker so it is not answered again. */
export const replyBody = (text: string) => `${text.trim()}\n\n<!-- ${MARKER_PREFIX} reply -->`

/** Reply text for a thread we resolve or keep. */
export const threadNote = (
  action: ThreadAction['action'],
  note: string,
  head: string,
  messages: ReviewMessages = englishReviewMessages,
) =>
  replyBody(
    messages.t(action === 'resolved' ? 'thread.resolved' : 'thread.stillApplies', {
      head: head.slice(0, 8),
      note,
    }),
  )
