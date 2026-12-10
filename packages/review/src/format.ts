import { type NoteButton, buttonRow, linkLine } from './buttons.ts'
import { findingMarker, findingMeta, MARKER_PREFIX, markerOf } from './dedupe.ts'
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

const legacySeverityLabel: Record<ReviewSeverity, string> = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
  info: 'Info',
}

/** How a finding reads to people: critical and major must be fixed, minor should be, info is optional. */
export type SeverityGroup = 'must' | 'should' | 'suggestion'

/** The group of `severity`: critical and major → `must`, minor → `should`, info → `suggestion`. */
export const severityGroup = (severity: ReviewSeverity): SeverityGroup =>
  severity === 'critical' || severity === 'major'
    ? 'must'
    : severity === 'minor'
      ? 'should'
      : 'suggestion'

const groupLabel: Record<SeverityGroup, ReviewMessageKey> = {
  must: 'label.mustFix',
  should: 'label.shouldFix',
  suggestion: 'label.suggestion',
}

/** The English label of `severity`'s group: `Must fix`, `Should fix` or `Suggestion`. */
export const severityLabel = (
  severity: ReviewSeverity,
  messages: ReviewMessages = englishReviewMessages,
) => messages.t(groupLabel[severityGroup(severity)])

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

const sentence = (text: string) => {
  const trimmed = text.trim()
  return /[.!?:…]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/**
 * The note body of one inline finding: its label (`Must fix`, `Should fix`, `Suggestion`), the
 * bold title running into the body, the REVIEW.md rule it applies when it names one, then `footer`
 * (e.g. action buttons) when given, and the marker later runs recognize, which also carries the
 * severity, category and source.
 */
export function commentBody(
  finding: Pick<ReviewFinding, 'id' | 'severity' | 'category' | 'title' | 'body' | 'source'> &
    Partial<Pick<ReviewFinding, 'rule'>>,
  options: { footer?: string; messages?: ReviewMessages } = {},
): string {
  const messages = options.messages ?? englishReviewMessages
  return [
    `**${severityLabel(finding.severity, messages)}**`,
    `**${sentence(finding.title)}** ${finding.body.trim()}`.trim(),
    finding.rule ? ruleLine(finding.rule, messages.t('finding.rule')) : '',
    options.footer?.trim() ?? '',
    findingMarker(finding.id, {
      severity: finding.severity,
      category: finding.category,
      source: finding.source,
    }),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The title of a finding comment `commentBody` wrote, old layouts included; `undefined` otherwise. */
export function findingTitle(body: string): string | undefined {
  const legacy = /— \*\*(.+?)\*\*/.exec(body)?.[1]
  if (legacy) return legacy.trim()
  const paragraphs = body.trimStart().split(/\n\s*\n/)
  const title = /^\*\*(.+?)\*\*/.exec(paragraphs[1] ?? '')?.[1]
  return title?.trim().replace(/\.$/, '') || undefined
}

/**
 * A dismissed finding comment: only its title, struck through, then `block` (what replaced the
 * buttons), and every hidden marker of `body`, so the finding is still recognized.
 */
export function dismissedFindingBody(body: string, block: string): string {
  const title = findingTitle(body)
  const markers = [...body.matchAll(/<!--[\s\S]*?-->/g)]
    .map((match) => match[0])
    .filter((marker) => marker !== ACTIONS_START && marker !== ACTIONS_END)
  return [title ? `~~${title}~~` : '', block.trim(), ...markers].filter(Boolean).join('\n\n')
}

const isContextSource = (source: StoredRuleSource) =>
  source.kind === 'context' || source.background === true

const isOtherRepoSource = (source: StoredRuleSource) =>
  source.kind === 'linked' || source.otherRepo === true

/** The pieces of a rules list entry a source becomes. */
const ruleLabel = (source: StoredRuleSource) => {
  const name =
    source.kind === 'virtual'
      ? 'REVIEW.md'
      : source.kind === 'linked'
        ? (source.path ?? source.label)
        : source.label
  const label = `\`${name.replace(/`/g, '')}\``
  return source.href ? `[${label}](${source.href})` : label
}

const ruleKindOf = (source: StoredRuleSource): ReviewMessageKey | undefined => {
  if (isOtherRepoSource(source)) return 'rules.kind.linked'
  if (source.kind === 'review') return 'rules.kind.review'
  if (source.kind === 'nested-review') return 'rules.kind.nested'
  if (source.kind === 'virtual') return 'rules.kind.virtual'
  if (source.kind === 'page') return 'rules.kind.page'
  if (source.kind === 'include') return 'rules.kind.include'
  return undefined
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

const ruleExtras = (source: StoredRuleSource, messages: ReviewMessages) => {
  const { t } = messages
  if (source.status && source.status !== 'ok')
    return [t('rules.skipped', { reason: SKIP_REASONS[source.status] })]
  const count = source.rules
    ? source.topics?.length
      ? `${t('rules.count', { count: source.rules })}: ${source.topics.join(', ')}`
      : t('rules.count', { count: source.rules })
    : ''
  return [count, source.targetBranch ? t('rules.targetBranch') : ''].filter(Boolean)
}

/**
 * The "Rules used" block of the first review message, in the order the bot read them: one list
 * item per review source (the rules page text, included files, REVIEW.md files of the repository
 * and nested ones, sources of other repositories), each linked with its kind, rule count and first
 * topics, then the context files on one line, then links of older records; MR-changed REVIEW files
 * and includes that could not be read are marked. The Holtkeeper defaults and image checks blocks
 * and files scoped to untouched folders are left out. When no review rule reached the prompt
 * (`hasRules`; older records only have `reviewMd`), an amber callout instead: no review rules, the
 * context files that were used, and `noRules` buttons (write rules in Holtkeeper, how to write
 * them) with their plain links. `''` when there is nothing to say.
 */
export function rulesNotice(
  input: {
    sources: readonly StoredRuleSource[]
    /** Whether any review rule reached the prompt; older records only have `reviewMd`. */
    hasRules?: boolean
    reviewMd?: 'repo' | 'virtual' | 'none'
    noRules?: readonly NoteButton[]
  },
  messages: ReviewMessages = englishReviewMessages,
): string {
  const { t } = messages
  const seen = new Set<string>()
  const shown = input.sources.filter((source) => {
    if (source.kind === 'defaults' || source.kind === 'image-checks' || source.skipped) return false
    if (seen.has(source.label)) return false
    seen.add(source.label)
    return true
  })
  const context = shown.filter(isContextSource)
  const review = shown.filter((source) => !isContextSource(source) && source.kind !== 'linked')
  const linked = shown.filter((source) => !isContextSource(source) && source.kind === 'linked')
  const contextNames = context.map(ruleLabel).join(', ')
  const noRules =
    input.hasRules === undefined
      ? input.reviewMd === 'none' && !linked.length && !review.length
      : !input.hasRules
  if (noRules) {
    const body = context.length
      ? t('rules.noneBody', { files: contextNames })
      : t('rules.noneBodyBare')
    const buttons = input.noRules ?? []
    return quoted([
      `⚠️ **${t('rules.noneTitle')}**`,
      body,
      buttons.length ? buttonRow(buttons, linkLine(buttons)) : '',
    ])
  }
  const items = [
    ...review.map((source) => {
      const kind = ruleKindOf(source)
      return [ruleLabel(source), kind ? t(kind) : '', ...ruleExtras(source, messages)]
        .filter(Boolean)
        .join(' · ')
    }),
    contextNames ? `${contextNames} · ${t('rules.kind.context')}` : '',
    ...linked.map((source) =>
      [
        `${t('rules.linked')} ${ruleLabel(source)}`,
        t('rules.kind.linked'),
        ...ruleExtras(source, messages),
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  ].filter(Boolean)
  return items.length
    ? `**${t('rules.title')}**\n\n${items.map((item) => `- ${item}`).join('\n')}`
    : ''
}

const cellOf = (from: string, to: string) => (from && to ? `${from} → ${to}` : from || '—')

const formatName = (format: string) =>
  format.toLowerCase() === 'webp' ? 'WebP' : format.toUpperCase()

/**
 * Image check results of one image as the finding comment on that image says them: its label
 * (`Must fix` for errors, `Should fix` for warnings, `Suggestion` for info), a bold sentence on
 * the measured problem, a Size / Dimensions / Format table with the measured value and what the
 * suggestion would make of it, the agent's note, `also` (lines about other small images), and
 * `footer` (e.g. the image check settings button). Texts come from the catalog, so they follow
 * the review language; the table headers stay English.
 */
export function imageFindingBody(
  results: readonly AssetResult[],
  options: {
    messages?: ReviewMessages
    footer?: string
    also?: readonly string[]
    id?: string
  } = {},
): string {
  const messages = options.messages ?? englishReviewMessages
  const { t } = messages
  const [first] = results
  if (!first) return ''
  const severity = imageSeverity(results)
  const bytes = first.bytes
  const format = formatName(first.format ?? first.path.slice(first.path.lastIndexOf('.') + 1))
  const dims = first.width && first.height ? `${first.width}×${first.height}` : ''
  const dimensionRule = results.find((r) => r.rule === 'dimensions')
  const scale =
    dimensionRule?.limit && first.width && first.height
      ? Math.min(1, dimensionRule.limit / Math.max(first.width, first.height))
      : 1
  const target =
    scale < 1 && first.width && first.height
      ? `${Math.round(first.width * scale)}×${Math.round(first.height * scale)}`
      : ''
  const suggested = results.find((r) => r.suggestedFormat)?.suggestedFormat
  const saving = results.find((r) => r.rule === 'legacy-format')?.estimatedSaving
  const after =
    bytes && (scale < 1 || saving) ? Math.round((bytes - (saving ?? 0)) * scale * scale) : undefined
  const size = bytes ? formatBytes(bytes) : ''
  const measured = size
    ? dims
      ? t('assets.measured', { format, size, dimensions: dims })
      : t('assets.measuredSize', { format, size })
    : ''
  const sentences = results.map((result) => {
    const params = {
      suggested: formatName(result.suggestedFormat ?? 'webp'),
      limit:
        result.rule === 'oversized' && result.limit
          ? formatBytes(result.limit)
          : String(result.limit ?? ''),
    }
    if (!result.bytes) return result.message
    if (result.rule === 'oversized') return t('assets.oversized', params)
    if (result.rule === 'dimensions') return t('assets.dimensionsTooLarge', params)
    if (result.rule === 'legacy-format') return t('assets.legacyFormat', params)
    return t('assets.couldBeSvg', params)
  })
  const lead = [
    measured,
    ...new Set(sentences),
    after !== undefined ? t('assets.saving', { size: formatBytes(after) }) : '',
  ]
    .filter(Boolean)
    .join(' ')
  const table = bytes
    ? [
        `| ${t('assets.size')} | ${t('assets.dimensions')} | ${t('assets.format')} |`,
        '| --- | --- | --- |',
        `| ${cellOf(size, after !== undefined ? `~${formatBytes(after)}` : '')} | ${cellOf(dims, target)} | ${cellOf(format, suggested ? formatName(suggested) : '')} |`,
      ].join('\n')
    : ''
  const notes = [...new Set(results.map((r) => r.note?.trim()).filter(Boolean))].join(' ')
  return [
    `**${severityLabel(severity, messages)}**`,
    lead,
    table,
    notes,
    ...(options.also ?? []),
    options.footer?.trim() ?? '',
    options.id
      ? findingMarker(options.id, { severity, category: 'performance', source: 'assets' })
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The finding severity of one image's check results: errors → major, warnings → minor, else info. */
const imageSeverity = (results: readonly Pick<AssetResult, 'severity'>[]): ReviewSeverity =>
  results.some((r) => r.severity === 'error')
    ? 'major'
    : results.some((r) => r.severity === 'warning')
      ? 'minor'
      : 'info'

/**
 * One finding per image the image check flagged (its kept results), with the severity its comment
 * shows, so titles, counters and badges count image findings like the agent's.
 */
export function imageFindingsOf(
  assets: readonly AssetResult[] | undefined,
): Pick<ReviewFinding, 'severity'>[] {
  const byPath = new Map<string, AssetResult[]>()
  for (const asset of assets ?? [])
    if (asset.kept) byPath.set(asset.path, [...(byPath.get(asset.path) ?? []), asset])
  return [...byPath.values()].map((results) => ({ severity: imageSeverity(results) }))
}

/** `bytes` as an image size: `1.8 MB`, `190 kB`. */
export const formatBytes = (bytes: number) =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1000))} kB`

/**
 * The line of the summary for an image whose finding could not be posted on the image itself
 * (no dimensions, or a forge without image comments).
 */
export function assetSummaryLines(
  assets: readonly AssetResult[],
  messages: ReviewMessages = englishReviewMessages,
): string {
  return assets
    .map(
      (asset) =>
        `- ${messages.t('assets.inSummary', {
          path: `\`${asset.path}\``,
          message: imageFindingBody([asset], { messages }).split('\n\n')[1] ?? asset.message,
        })}`,
    )
    .join('\n')
}

/** Marker of the note that says automatic review is off for a merge request. */
export const REVIEW_OFF_MARKER = `<!-- ${MARKER_PREFIX} review-off -->`

/** Whether `body` is a note `offNote` wrote. */
export const isOffNote = (body: string) => body.includes(REVIEW_OFF_MARKER)

/** The action block of an off note: its kind decides what text stays above it. */
export interface OffNoteActions {
  /**
   * `start`: the Start review button row (`start`, the "or write …" text goes next to it) and the
   * settings row; `review`: a started, finished or canceled review block, which replaces the
   * whole note but its marker.
   */
  kind: 'start' | 'review'
  markdown: string
}

/**
 * The single note on a merge request automatic review leaves alone. Before a review: why
 * (repository setting, the author's preference or this merge request's opt-out, with the reason
 * when given), "Anyone can start one:" and the buttons. Once a review was started (`actions.kind`
 * `review`) the note is only that block. Actions sit between `ACTIONS_START` and `ACTIONS_END`, so
 * a later edit can replace them; without actions the note says how to ask the bot.
 */
export function offNote(
  input: {
    level: 'repository' | 'personal' | 'merge-request'
    reason?: string
    bot?: string
    actions?: string | OffNoteActions
  },
  messages: ReviewMessages = englishReviewMessages,
): string {
  const { t } = messages
  const actions =
    typeof input.actions === 'string'
      ? { kind: 'start' as const, markdown: input.actions }
      : input.actions
  const block = actions?.markdown.trim()
    ? [ACTIONS_START, actions.markdown.trim(), ACTIONS_END].join('\n\n')
    : ''
  if (actions?.kind === 'review' && block) return [block, REVIEW_OFF_MARKER].join('\n\n')
  const heading =
    input.level === 'personal'
      ? `**${t('off.personal')}** ${t('off.personalReason')}`
      : `**${input.level === 'merge-request' ? t('off.mergeRequest') : t('off.repository')}**`
  const reason = input.reason
    ? ` ${sentence(t('off.reason', { reason: input.reason.trim() }))}`
    : ''
  const command = `\`${reviewCommand(input.bot)}\``
  return [
    `${heading}${reason}${block ? ` ${t('off.howTo')}` : ''}`,
    block ? '' : t('off.howToNoButton', { command }),
    block,
    REVIEW_OFF_MARKER,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The comment that asks the bot for a review: `@bot review`, or `/holtkeeper review` without a bot. */
export const reviewCommand = (bot?: string) => (bot ? `@${bot} review` : '/holtkeeper review')

/**
 * What the first review message of a merge request adds after the rules: the button row in the
 * mockup order (Edit REVIEW.md, Repository settings, My review preferences, Live progress, No
 * auto-review for this MR) with the same actions as plain links under it, and the MCP banner.
 * Every review uses `liveStatus` / `liveProgress` for the linked status badge, `timeBadge` and
 * `countersBadge` for the images, and `requested` for the line under a review someone asked for
 * while automatic review is off.
 */
export interface ReviewIntro {
  /** The panel page of the author's review preferences, for the "Shown because…" line. */
  preferencesUrl?: string
  /** Buttons after Edit REVIEW.md, in order. */
  buttons?: readonly NoteButton[]
  /**
   * The Edit REVIEW.md button, pointing at the rules page; when the page reads nothing but the
   * repository's REVIEW.md, `editFileUrl` replaces its target with the forge's edit page of it.
   */
  editReview?: NoteButton & { editFileUrl?: (path: string) => string | undefined }
  /** The buttons of the "no review rules" callout: write rules in Holtkeeper, how to write them. */
  noRules?: readonly NoteButton[]
  /**
   * The MCP suggestion. `tools` names the public MCP tools; the review lists how often its agents
   * called them when that adds up to at least 3. `button` is the image button to `url`.
   */
  mcpPromo?: { url: string; tools?: readonly string[]; button?: NoteButton }
  /** The live status image of the merge request's newest review, under the title. */
  liveStatus?: string
  /** Where the live status image links: the review's live progress in the panel. */
  liveProgress?: string
  /** The time badge image of the human review summary for a review time and band. */
  timeBadge?: (estimate: { minutes: number; band: string }) => string
  /** The counter cards image for the posted findings and checked images. */
  countersBadge?: (counts: { mustFix: number; shouldFix: number; images?: number }) => string
  /** The image check settings button under image findings. */
  imageSettings?: NoteButton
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
    .flatMap((line, index) => {
      const body = line.split('\n').map((part) => `> ${part}`)
      return index ? ['>', ...body] : body
    })
    .join('\n')

/**
 * The first message's buttons as one row with their plain links under it; `editReview` comes
 * first and points at the rules page, or at the forge's edit page of `REVIEW.md` when that file
 * is all the page reads (no page text, no other include; nested and context files aside).
 * Without review rules it is left out (the rules callout has its own buttons).
 */
export function introButtons(
  intro: ReviewIntro | undefined,
  rules: Pick<ReviewData, 'reviewMd' | 'hasRules' | 'ruleSources'>,
): NoteButton[] {
  if (!intro) return []
  const edit = intro.editReview
  const hasRules = rules.hasRules ?? (rules.reviewMd !== undefined && rules.reviewMd !== 'none')
  const onlyReviewMd = (rules.ruleSources ?? []).every(
    (source) =>
      isContextSource(source) ||
      source.skipped !== undefined ||
      source.kind === 'defaults' ||
      source.kind === 'image-checks' ||
      source.kind === 'nested-review' ||
      (source.kind === 'review' &&
        source.path === 'REVIEW.md' &&
        !source.otherRepo &&
        (source.status ?? 'ok') === 'ok'),
  )
  const editHref =
    rules.reviewMd === 'repo' && onlyReviewMd ? edit?.editFileUrl?.('REVIEW.md') : undefined
  const editButton: NoteButton | undefined =
    edit && hasRules
      ? { label: edit.label, href: editHref ?? edit.href, ...(edit.image && { image: edit.image }) }
      : undefined
  return [...(editButton ? [editButton] : []), ...(intro.buttons ?? [])]
}

/**
 * The MCP banner of the first summary note and the "Shown because…" line; `''` without a
 * suggestion. `toolCalls` are the review's calls per tool name: when the public MCP tools
 * (`ReviewIntro.mcpPromo.tools`) add up to at least 3 calls, the banner says how often the review
 * asked Holtkeeper, lists the tools with their counts (most used first) and `example`, the agent's
 * line on what they answered; otherwise a bold lead and the plain suggestion. Both end with the
 * setup button and its plain link.
 */
export function introBlock(
  intro: ReviewIntro | undefined,
  messages: ReviewMessages = englishReviewMessages,
  toolCalls?: Readonly<Record<string, number>>,
  example?: string,
): string {
  if (!intro?.mcpPromo) return ''
  const { t } = messages
  const promo = intro.mcpPromo
  const button: NoteButton = promo.button ?? { label: t('button.setupMcp'), href: promo.url }
  const row = buttonRow([button], linkLine([button]))
  const used = mcpCalls(promo.tools, toolCalls)
  const total = used.reduce((sum, item) => sum + item.count, 0)
  const banner = used.length
    ? quoted([
        `💡 **${t('mcp.statsTitle', { count: total })}** ${t('mcp.statsBody')}`,
        used.map(({ tool, count }) => `\`${tool} ×${count}\``).join(' '),
        example?.trim() ? t('mcp.example', { example: example.replace(/\s+/g, ' ').trim() }) : '',
        row,
      ])
    : quoted([`💡 **${t('mcp.promoLead')}** ${t('mcp.promoBody')}`, row])
  const why = intro.preferencesUrl
    ? `<sub>${t('mcp.whyShown', { url: intro.preferencesUrl })}</sub>`
    : ''
  return [banner, why].filter(Boolean).join('\n\n')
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
 * The category, severity and finding id of an inline comment `commentBody` wrote (read from its
 * marker, or from the heading of older comments); `undefined` for other notes, ours or not.
 */
export function commentFinding(
  body: string,
): { category: ReviewCategory; severity: ReviewSeverity; findingId: string } | undefined {
  const findingId = markerOf(body)
  if (!findingId) return undefined
  const meta = findingMeta(body)
  if (meta) return { ...meta, findingId }
  const match = /^\*\*(\w+)\*\* · (\w+)/.exec(body.trimStart())
  const category = categories.find((name) => name === match?.[2])
  const severity = severities.find((name) => legacySeverityLabel[name] === match?.[1])
  return category && severity ? { category, severity, findingId } : undefined
}

/** The marker of the summary note; carries the reviewed head. */
export const summaryMarker = (head: string) => `<!-- ${MARKER_PREFIX} summary head=${head} -->`

/**
 * Whether `body` is a summary note `summaryNote` wrote, this layout or the older one: it starts
 * with the title heading and carries the summary marker.
 */
export const isSummaryNote = (body: string) =>
  body.trimStart().startsWith('### ') && body.includes(`<!-- ${MARKER_PREFIX} summary head=`)

const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()

/** The walkthrough as a Markdown table: files of each logical change and what changed. */
export function walkthroughTable(walkthrough: ReviewWalkthrough): string {
  const rows = walkthrough.map(
    (step) =>
      `| ${step.files.map((file) => `\`${cell(file)}\``).join('<br>')} | ${cell(step.change)} |`,
  )
  return `| Files | Change |\n| --- | --- |\n${rows.join('\n')}`
}

/** Counts of posted findings per severity, most severe first. */
export function countBySeverity(findings: readonly Pick<ReviewFinding, 'severity'>[]) {
  return severities.toReversed().map((severity) => ({
    severity,
    count: findings.filter((f) => f.severity === severity).length,
  }))
}

/** Posted findings by group: Must fix (critical, major), Should fix (minor) and suggestions (info). */
export function countByGroup(findings: readonly Pick<ReviewFinding, 'severity'>[]) {
  const count = (group: SeverityGroup) =>
    findings.filter((finding) => severityGroup(finding.severity) === group).length
  return { mustFix: count('must'), shouldFix: count('should'), suggestions: count('suggestion') }
}

/**
 * The bold title of a summary: `Review of `<sha>`: 2 findings, 1 suggestion` (7-character sha;
 * findings are Must fix and Should fix, suggestions the optional remarks), `no findings` when
 * nothing was posted, `not reviewed` for a skipped run; `images` are image findings counted with
 * them. Always English.
 */
export function summaryTitle(
  data: Pick<ReviewData, 'head' | 'mode' | 'comments'>,
  messages: ReviewMessages = englishReviewMessages,
  images: readonly Pick<ReviewFinding, 'severity'>[] = [],
): string {
  const { t } = messages
  const counts = countByGroup([...data.comments.filter((c) => c.posted), ...images])
  const findings = counts.mustFix + counts.shouldFix
  const parts =
    data.mode === 'skipped'
      ? [t('title.skipped')]
      : findings || counts.suggestions
        ? [
            findings ? t('title.findings', { count: findings }) : '',
            counts.suggestions ? t('title.suggestions', { count: counts.suggestions }) : '',
          ].filter(Boolean)
        : [t('title.none')]
  return `### ${t('title.review', { head: data.head.slice(0, 7), counts: parts.join(', ') })}`
}

/**
 * The counter cards of a summary: Must fix, Should fix and, when images were checked, Images
 * checked, as the `image` (`ReviewIntro.countersBadge`) with the counts as its alt text, or as
 * bold text without one.
 */
export function countersLine(
  counts: { mustFix: number; shouldFix: number; images?: number },
  messages: ReviewMessages = englishReviewMessages,
  image?: string,
): string {
  const { t } = messages
  const cells = [
    `${t('label.mustFix')} ${counts.mustFix}`,
    `${t('label.shouldFix')} ${counts.shouldFix}`,
    counts.images ? `${t('label.imagesChecked')} ${counts.images}` : '',
  ].filter(Boolean)
  return image
    ? `![${cells.join(' · ')}](${image})`
    : cells.map((text) => text.replace(/^(.*) (\d+)$/, '**$1** $2')).join(' · ')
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
 * The summary note, in the order of the approved layout: the bold title (`summaryTitle`), the live
 * status badge linked to live progress (`extras.live`), the human review summary (`extras.human`)
 * or, when that is missing or the merge request should be split, the review time callout, the
 * agent's summary, the counter cards (`extras.counters`), what happened to earlier threads, image
 * findings that could not be posted on their image (`extras.images`), the rules used
 * (`extras.notice`), the buttons (`extras.buttons`), the MCP banner (`extras.intro`), the
 * requested-review line (`extras.footer`), and one collapsed Details section with the walkthrough
 * (when there is no human summary), what was not reviewed and, when `durationMs` and
 * `usage.costUsd` are set, how long the review took and what it cost. Fixed texts come from
 * `messages` (English by default); labels and markers never change.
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
    Partial<Pick<ReviewData, 'usage' | 'durationMs' | 'assets' | 'assetsChecked'>>,
  messages: ReviewMessages = englishReviewMessages,
  extras: {
    notice?: string
    intro?: string
    buttons?: string
    footer?: string
    /** The linked live status image line, right under the title. */
    live?: string
    /**
     * The human review summary (`humanSummaryBlock`), first under the live status; it replaces
     * the review time callout unless that advises splitting the merge request.
     */
    human?: string
    /** The counter cards image; without it the counts are bold text. */
    counters?: string
    /** Lines about image findings posted nowhere else. */
    images?: string
    /**
     * Whether this review posted the kept image check results (`data.assets`) as findings, which
     * the title and counters then count; default true.
     */
    imageFindings?: boolean
  } = {},
): string {
  const { t } = messages
  const images = extras.imageFindings === false ? [] : imageFindingsOf(data.assets)
  const posted = [...data.comments.filter((c) => c.posted), ...images]
  const callout =
    extras.human && (!data.size || data.size.level === 'ok')
      ? ''
      : sizeCallout(data.size, data.mode, messages, data.effort)
  const counts = countByGroup(posted)
  const lines = [
    summaryTitle(data, messages, images),
    extras.live ?? '',
    extras.human ?? '',
    callout,
    data.summary.trim(),
    data.mode === 'skipped'
      ? ''
      : countersLine(
          {
            mustFix: counts.mustFix,
            shouldFix: counts.shouldFix,
            ...(data.assetsChecked && { images: data.assetsChecked }),
          },
          messages,
          extras.counters,
        ),
  ]
  const resolved = data.threads.filter((thread) => thread.action === 'resolved').length
  const open = data.threads.length - resolved
  if (resolved || open) lines.push(t('threads.earlier', { resolved, open }))
  if (extras.images) lines.push(extras.images)
  if (extras.notice) lines.push(extras.notice)
  if (extras.buttons) lines.push(extras.buttons)
  if (extras.intro) lines.push(extras.intro)
  if (extras.footer) lines.push(extras.footer)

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
  const cost = data.usage?.costUsd
  const details = [
    !extras.human && data.walkthrough?.length
      ? `**${t('details.walkthrough')}**\n\n${walkthroughTable(data.walkthrough)}`
      : '',
    notReviewed.length ? `**${t('notReviewed.title')}**\n\n${notReviewed.join('\n')}` : '',
    data.mode !== 'skipped' && cost !== undefined && data.durationMs !== undefined
      ? t('summary.cost', {
          time: formatDuration(Math.max(1, Math.round(data.durationMs / 60_000)), messages),
          cost: cost.toFixed(2),
        })
      : '',
  ].filter(Boolean)
  if (details.length)
    lines.push(
      `<details><summary>${t('details.title')}</summary>\n\n${details.join('\n\n')}\n\n</details>`,
    )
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
