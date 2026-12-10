import { SUGGESTION_SLOT } from '@holtkeeper/forge'
import type { JobProgressStep } from '@holtkeeper/store'

import { BUTTON_SEPARATOR, type NoteButton, buttonMarkdown, buttonRow } from './buttons.ts'
import { findingMarker, findingMeta, MARKER_PREFIX, markerOf } from './dedupe.ts'
import { diffAnchor } from './human.ts'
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
 * The note body of one inline finding: its label (the `chip` image, else bold `Must fix`,
 * `Should fix` or `Suggestion`) and the bold title running into the body on one line, the
 * `SUGGESTION_SLOT` the forge fills with the suggested change when the finding has one, the
 * REVIEW.md rule it applies when it names one, then `footer` (e.g. action buttons) when given, and
 * the marker later runs recognize, which also carries the severity, category and source.
 */
export function commentBody(
  finding: Pick<ReviewFinding, 'id' | 'severity' | 'category' | 'title' | 'body' | 'source'> &
    Partial<Pick<ReviewFinding, 'rule' | 'suggestion'>>,
  options: { footer?: string; messages?: ReviewMessages; chip?: NoteButton } = {},
): string {
  const messages = options.messages ?? englishReviewMessages
  const label = options.chip?.image
    ? buttonMarkdown(options.chip)
    : `**${severityLabel(finding.severity, messages)}** ·`
  return [
    `${label} **${sentence(finding.title)}** ${finding.body.trim()}`.trim(),
    finding.suggestion ? SUGGESTION_SLOT : '',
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

const CHIP_LEAD = /^\[!\[[^\]]*\]\([^)\s]*\)\]\([^)\s]*\) +/

/** The title of a finding comment `commentBody` wrote, old layouts included; `undefined` otherwise. */
export function findingTitle(body: string): string | undefined {
  const legacy = /— \*\*(.+?)\*\*/.exec(body)?.[1]
  if (legacy) return legacy.trim()
  const paragraphs = body.trimStart().split(/\n\s*\n/)
  const first = paragraphs[0] ?? ''
  const title =
    (CHIP_LEAD.test(first)
      ? /^\*\*(.+?)\*\*/.exec(first.replace(CHIP_LEAD, ''))?.[1]
      : undefined) ??
    /^\*\*[^*]+\*\* · \*\*(.+?)\*\*/.exec(first)?.[1] ??
    /^\*\*(.+?)\*\*/.exec(paragraphs[1] ?? '')?.[1]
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

/** `widget-shop/design-kit` → `design-kit`, from a `forge:path` or a plain path. */
const repoName = (repo: string) => repo.slice(repo.lastIndexOf('/') + 1).replace(/^.*:/, '')

/** The name a rules list entry shows for a source. */
const ruleName = (source: StoredRuleSource) => {
  if (source.kind === 'virtual' || source.kind === 'page') return 'REVIEW.md'
  if (isOtherRepoSource(source) && source.repo) {
    const path = source.path ?? source.label
    return `${repoName(source.repo)}/${path}`
  }
  return source.kind === 'linked' ? (source.path ?? source.label) : source.label
}

/**
 * A rules list entry's name as a code span, linked to the source file; Holtkeeper's own text stays
 * unlinked, since the Edit REVIEW.md button already opens it.
 */
const ruleLabel = (source: StoredRuleSource) => {
  const label = `\`${ruleName(source).replace(/`/g, '')}\``
  const href = source.kind === 'page' || source.kind === 'virtual' ? undefined : source.href
  return href ? `[${label}](${href})` : label
}

const ruleKindOf = (source: StoredRuleSource): ReviewMessageKey | undefined => {
  if (isOtherRepoSource(source)) return 'rules.kind.linked'
  if (source.kind === 'review') return 'rules.kind.review'
  if (source.kind === 'nested-review') return 'rules.kind.nested'
  if (source.kind === 'virtual' || source.kind === 'page') return 'rules.kind.virtual'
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
 * The rules used by the first review message, in the order the bot read them, as one collapsed
 * block whose summary names the first two sources ("Rules used: `REVIEW.md`, … + 3 more"): one
 * list item per review source (Holtkeeper's own text as `REVIEW.md`, virtual and unlinked, since
 * the Edit REVIEW.md button opens it; included files, REVIEW.md files of the repository and nested
 * ones, sources of other repositories as `repo/path`), each linked with its kind, rule count and
 * first topics, then the context files on one line, then links of older records; MR-changed REVIEW
 * files and includes that could not be read are marked. The Holtkeeper defaults and image checks
 * blocks and files scoped to untouched folders are left out. When no review rule reached the
 * prompt (`hasRules`; older records only have `reviewMd`), a visible callout instead: the amber
 * `noRulesCard` image (title, the context files used, how to add a REVIEW.md and the Write
 * REVIEW.md button drawn inside; its alt text says it all) linked where the first `noRules` button
 * goes, or, without a card, a quote with the `noRules` buttons. `''` when there is nothing to say.
 */
export function rulesNotice(
  input: {
    sources: readonly StoredRuleSource[]
    /** Whether any review rule reached the prompt; older records only have `reviewMd`. */
    hasRules?: boolean
    reviewMd?: 'repo' | 'virtual' | 'none'
    noRules?: readonly NoteButton[]
    /** The amber "no review rules" card image. */
    noRulesCard?: string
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
  const label = ruleLabel
  const context = shown.filter(isContextSource)
  const review = shown.filter((source) => !isContextSource(source) && source.kind !== 'linked')
  const linked = shown.filter((source) => !isContextSource(source) && source.kind === 'linked')
  const contextNames = context.map(label).join(', ')
  const noRules =
    input.hasRules === undefined
      ? input.reviewMd === 'none' && !linked.length && !review.length
      : !input.hasRules
  if (noRules) {
    const body = noRulesBody(input.sources, messages)
    const buttons = input.noRules ?? []
    const [write] = buttons
    if (input.noRulesCard) {
      const alt = altText(
        [`${t('rules.noneTitle')}.`, body, write?.label ?? ''].filter(Boolean).join(' '),
      )
      return write
        ? `[![${alt}](${input.noRulesCard})](${write.href})`
        : `![${alt}](${input.noRulesCard})`
    }
    return quoted([
      `⚠️ **${t('rules.noneTitle')}**`,
      body,
      buttons.length ? buttonRow(buttons) : '',
    ])
  }
  const items = [
    ...review.map((source) => {
      const kind = ruleKindOf(source)
      return [label(source), kind ? t(kind) : '', ...ruleExtras(source, messages)]
        .filter(Boolean)
        .join(' · ')
    }),
    contextNames ? `${contextNames} · ${t('rules.kind.context')}` : '',
    ...linked.map((source) =>
      [
        `${t('rules.linked')} ${label(source)}`,
        t('rules.kind.linked'),
        ...ruleExtras(source, messages),
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  ].filter(Boolean)
  if (!items.length) return ''
  const names = [...review, ...context, ...linked].map(ruleName)
  const listed =
    names.length > 2
      ? t('details.rulesMore', { names: names.slice(0, 2).join(', '), count: names.length - 2 })
      : names.join(', ')
  return collapsed(
    t('details.rules', { names: listed }),
    items.map((item) => `- ${item}`).join('\n'),
  )
}

/** A collapsed block with a one-line plain-text `summary`; `''` without a body. */
export const collapsed = (summary: string, body: string) =>
  body.trim()
    ? `<details><summary>${summary.replace(/[<>]/g, '')}</summary>\n\n${body.trim()}\n\n</details>`
    : ''

const cellOf = (from: string, to: string) => (from && to ? `${from} → ${to}` : from || '—')

const formatName = (format: string) =>
  format.toLowerCase() === 'webp' ? 'WebP' : format.toUpperCase()

/**
 * What an image measured and what the suggestion would make of it, for the Size / Dimensions /
 * Format cards of an image finding: sizes in bytes, `after` the likely size, `target` the scaled
 * dimensions, `suggested` the better format (lower case).
 */
export interface ImageStats {
  bytes: number
  after?: number
  width?: number
  height?: number
  targetWidth?: number
  targetHeight?: number
  format: string
  suggested?: string
}

/** The three cards of `stats`, label and value each: `Size` `1.8 MB → ~200 kB`, and so on. */
export function imageStatsCells(
  stats: ImageStats,
  messages: ReviewMessages = englishReviewMessages,
): { label: string; value: string }[] {
  const { t } = messages
  const dims = stats.width && stats.height ? `${stats.width}×${stats.height}` : ''
  const target =
    stats.targetWidth && stats.targetHeight ? `${stats.targetWidth}×${stats.targetHeight}` : ''
  return [
    {
      label: t('assets.size'),
      value: cellOf(formatBytes(stats.bytes), stats.after ? `~${formatBytes(stats.after)}` : ''),
    },
    { label: t('assets.dimensions'), value: cellOf(dims, target) },
    {
      label: t('assets.format'),
      value: cellOf(formatName(stats.format), stats.suggested ? formatName(stats.suggested) : ''),
    },
  ]
}

const linkedImage = (image: string, href: string | undefined) =>
  href ? `[${image}](${href})` : image

/**
 * Image check results of one image as the finding comment on that image says them, short: its
 * label (the `chip` image, else bold `Must fix` for errors, `Should fix` for warnings,
 * `Suggestion` for info) and a sentence on what was measured, the limit it is over and one
 * recommendation with the likely size on one line, the Size / Dimensions / Format cards (the
 * `statsImage` of the measured values, its alt text the cards, linked to `statsHref`; else a
 * table), the agent's note,
 * `also` (lines about other small images), and `footer` (e.g. the image check settings button).
 * Texts come from the catalog, so they follow the review language.
 */
export function imageFindingBody(
  results: readonly AssetResult[],
  options: {
    messages?: ReviewMessages
    footer?: string
    also?: readonly string[]
    id?: string
    chip?: NoteButton
    statsImage?: (stats: ImageStats) => string
    statsHref?: string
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
  const oversized = results.find((r) => r.rule === 'oversized')?.limit
  const sizeLimit = oversized ? formatBytes(oversized) : ''
  const pixelLimit = dimensionRule?.limit ? String(dimensionRule.limit) : ''
  const limit =
    sizeLimit && pixelLimit
      ? t('assets.limitBoth', { size: sizeLimit, dimensions: pixelLimit })
      : sizeLimit
        ? t('assets.limitSize', { size: sizeLimit })
        : pixelLimit
          ? t('assets.limitDimensions', { dimensions: pixelLimit })
          : ''
  const suggestedName = suggested ? formatName(suggested) : ''
  const fix =
    after === undefined
      ? ''
      : target && suggestedName
        ? t('assets.fixScaleFormat', {
            dimensions: target,
            format: suggestedName,
            size: formatBytes(after),
          })
        : target
          ? t('assets.fixScale', { dimensions: target, size: formatBytes(after) })
          : suggestedName
            ? t('assets.fixFormat', { format: suggestedName, size: formatBytes(after) })
            : t('assets.saving', { size: formatBytes(after) })
  const others = results
    .filter(
      (result) =>
        !result.bytes ||
        (result.rule !== 'oversized' &&
          result.rule !== 'dimensions' &&
          !(result.rule === 'legacy-format' && fix)),
    )
    .map((result) =>
      result.bytes
        ? result.rule === 'legacy-format'
          ? t('assets.legacyFormat', { suggested: formatName(result.suggestedFormat ?? 'webp') })
          : t('assets.couldBeSvg')
        : result.message,
    )
  const lead = [measured, limit, ...new Set(others), fix].filter(Boolean).join(' ')
  const stats: ImageStats | undefined = bytes
    ? {
        bytes,
        ...(after !== undefined && { after }),
        ...(first.width && first.height && { width: first.width, height: first.height }),
        ...(target &&
          first.width &&
          first.height && {
            targetWidth: Math.round(first.width * scale),
            targetHeight: Math.round(first.height * scale),
          }),
        format: (first.format ?? first.path.slice(first.path.lastIndexOf('.') + 1)).toLowerCase(),
        ...(suggested && { suggested: suggested.toLowerCase() }),
      }
    : undefined
  const cells = stats ? imageStatsCells(stats, messages) : []
  const table = !stats
    ? ''
    : options.statsImage
      ? linkedImage(
          `![${cells.map((cell) => `${cell.label} ${cell.value}`).join(' · ')}](${options.statsImage(stats)})`,
          options.statsHref,
        )
      : [
          `| ${cells.map((cell) => cell.label).join(' | ')} |`,
          '| --- | --- | --- |',
          `| ${cells.map((cell) => cell.value).join(' | ')} |`,
        ].join('\n')
  const notes = [...new Set(results.map((r) => r.note?.trim()).filter(Boolean))].join(' ')
  const label = options.chip?.image
    ? `${buttonMarkdown(options.chip)} `
    : `**${severityLabel(severity, messages)}** · `
  return [
    `${label}${lead}`,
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

/** One image finding as the summary's findings list shows it. */
export interface ImageFindingItem {
  path: string
  severity: ReviewSeverity
  /** The first sentence of the finding: what was measured, or the check's message. */
  title: string
}

/** The image findings of `assets` (kept results, one per image) for the summary's findings list. */
export function imageFindingItems(
  assets: readonly AssetResult[] | undefined,
  messages: ReviewMessages = englishReviewMessages,
): ImageFindingItem[] {
  const byPath = new Map<string, AssetResult[]>()
  for (const asset of assets ?? [])
    if (asset.kept) byPath.set(asset.path, [...(byPath.get(asset.path) ?? []), asset])
  return [...byPath.entries()].map(([path, results]) => {
    const lead = (imageFindingBody(results, { messages }).split('\n\n')[0] ?? '').replace(
      /^\*\*[^*]+\*\* · /,
      '',
    )
    const title = clampSentences(lead, 1).head || results[0]?.message || path
    return { path, severity: imageSeverity(results), title }
  })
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
          message:
            imageFindingBody([asset], { messages })
              .split('\n\n')[0]
              ?.replace(/^\*\*[^*]+\*\* · /, '') || asset.message,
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
 * What a review summary adds besides the review itself: on the first review the button row (Edit
 * REVIEW.md, then `buttons`), the less used settings (`moreButtons`, collapsed) and the MCP card;
 * on every review the linked live status badge (`liveStatusFor` the reviewed head, else
 * `liveStatus`, linked to `liveProgress`), the `countersBadge` image and, for a review someone
 * asked for while automatic review is off, the `requested` state chip.
 */
export interface ReviewIntro {
  /** Buttons after Edit REVIEW.md, in order. */
  buttons?: readonly NoteButton[]
  /** Settings buttons the summary keeps in a collapsed block of their own. */
  moreButtons?: readonly NoteButton[]
  /**
   * The Edit REVIEW.md button, pointing at the rules page; when the page reads nothing but the
   * repository's REVIEW.md, `editFileUrl` replaces its target with the forge's edit page of it.
   */
  editReview?: NoteButton & { editFileUrl?: (path: string) => string | undefined }
  /** The "no review rules" callout's button: write REVIEW.md in Holtkeeper (drawn in the card). */
  noRules?: readonly NoteButton[]
  /** The amber "no review rules" card image of the review of `head`. */
  noRulesCard?: (head: string) => string
  /**
   * The MCP suggestion. `tools` names the public MCP tools; the review lists how often its agents
   * called them when that adds up to at least 3. `card` is the image of the whole suggestion for
   * the review of `head` (`stats`: with the calls), linked to `url`.
   */
  mcpPromo?: {
    url: string
    tools?: readonly string[]
    button?: NoteButton
    card?: (input: { head: string; stats: boolean }) => string
  }
  /** The live status image of the merge request's newest review: follows whatever runs next. */
  liveStatus?: string
  /** The live status image of the review of `head` alone, for notes about one run. */
  liveStatusFor?: (head: string) => string
  /** Where the live status image links: the review's live progress in the panel. */
  liveProgress?: string
  /** The step panel image of `steps` with the minutes left, for the progress note. */
  stepsBadge?: (steps: readonly JobProgressStep[], minutesLeft?: number) => string
  /** The Cancel review button of the progress note, its hint under it. */
  cancel?: NoteButton
  /** The time badge image of the human review summary for a review time and band. */
  timeBadge?: (estimate: { minutes: number; band: string }) => string
  /** The "Where the time goes" bar image of the review of `head`. */
  timeSplit?: (head: string) => string
  /** The chip image of a reading hint of the reading order. */
  hintChip?: (hint: 'look-closely' | 'new-code' | 'skim') => string
  /** The counter cards image for the posted findings, suggestions and checked images. */
  countersBadge?: (counts: CounterCounts) => string
  /** The label chip that leads a finding comment, by severity group. */
  severityChip?: (group: SeverityGroup) => NoteButton
  /** The Size / Dimensions / Format cards image of an image finding. */
  imageStats?: (stats: ImageStats) => string
  /** The image check settings button under image findings, its hint under it. */
  imageSettings?: NoteButton
  /**
   * The review was requested and automatic review is off: the state chip (`chip`) with a small
   * line under the button row saying how to review new commits, or only that line.
   */
  requested?: { bot?: string; chip?: NoteButton }
}

/** What the counter cards of a summary count. */
export interface CounterCounts {
  mustFix: number
  shouldFix: number
  suggestions: number
  images?: number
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

/**
 * The public MCP tools the review's agents called, most used first, when they add up to at least
 * 3 calls; `[]` otherwise. `tools` names the public MCP tools.
 */
export const mcpToolCalls = mcpCalls

const quoted = (lines: readonly string[]) =>
  lines
    .filter(Boolean)
    .flatMap((line, index) => {
      const body = line.split('\n').map((part) => `> ${part}`)
      return index ? ['>', ...body] : body
    })
    .join('\n')

const altText = (text: string) =>
  text
    .replace(/\*\*|`/g, '')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * The first message's buttons as one row; `editReview` comes first and points at the rules page, or at the forge's edit page of `REVIEW.md` when that file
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
 * The MCP suggestion of the first summary note of the review of `head`; `''` without one.
 * `toolCalls` are the review's calls per tool name: when the public MCP tools
 * (`ReviewIntro.mcpPromo.tools`) add up to at least 3 calls, it says how often the review asked
 * Holtkeeper, lists the tools with their counts (most used first) and `example`, the agent's line
 * on what they answered, always in English whatever the review language; otherwise a bold lead
 * and the plain suggestion in the review language. With `mcpPromo.card` it is that card image
 * linked to the setup page, its alt text what the card says; without one, a quote with the setup
 * button.
 */
export function introBlock(
  intro: ReviewIntro | undefined,
  messages: ReviewMessages = englishReviewMessages,
  toolCalls?: Readonly<Record<string, number>>,
  example?: string,
  head?: string,
): string {
  if (!intro?.mcpPromo) return ''
  const { t } = messages
  const promo = intro.mcpPromo
  const button: NoteButton = promo.button ?? { label: t('button.setupMcp'), href: promo.url }
  const used = mcpCalls(promo.tools, toolCalls)
  const total = used.reduce((sum, item) => sum + item.count, 0)
  const en = englishReviewMessages.t
  const exampleText = example?.trim()
    ? en('mcp.example', { example: example.replace(/\s+/g, ' ').trim() })
    : ''
  const chips = used.map(({ tool, count }) => `\`${tool} ×${count}\``).join(' ')
  if (promo.card && head) {
    const alt = altText(
      (used.length
        ? [en('mcp.statsTitle', { count: total }), chips.replaceAll('`', ''), exampleText]
        : [t('mcp.promoLead')]
      )
        .concat(t('button.setupMcp'))
        .filter(Boolean)
        .join(' '),
    )
    return `[![${alt}](${promo.card({ head, stats: used.length > 0 })})](${promo.url})`
  }
  const lines = used.length
    ? [`**${en('mcp.statsTitle', { count: total })}** ${en('mcp.statsBody')}`, chips, exampleText]
    : [`**${t('mcp.promoLead')}** ${t('mcp.promoBody')}`]
  return quoted([...lines.map((line, index) => (index ? line : `💡 ${line}`)), buttonRow([button])])
}

/**
 * What a requested review's summary shows while automatic review is off: the `requested.chip`
 * state chip (for the button row) and the small line under the row saying how to review new
 * commits.
 */
export function requestedFooter(
  intro: ReviewIntro | undefined,
  messages: ReviewMessages = englishReviewMessages,
): { chip?: string; line: string } | undefined {
  if (!intro?.requested) return undefined
  const bot = intro.requested.bot ? `\`@${intro.requested.bot}\`` : 'Holtkeeper'
  const line = `<sub>${messages.t('requested.footer', { bot })}</sub>`
  const chip = intro.requested.chip
  return chip?.image ? { chip: buttonMarkdown(chip), line } : { line }
}

/**
 * The body of the "no review rules" callout for a review that read `sources`: general practices
 * and the context files it used (`AGENTS.md`, …), and how to add a REVIEW.md.
 */
export function noRulesBody(
  sources: readonly StoredRuleSource[],
  messages: ReviewMessages = englishReviewMessages,
): string {
  const names = [
    ...new Set(
      sources
        .filter((source) => !source.skipped && isContextSource(source))
        .map((source) => `\`${ruleName(source)}\``),
    ),
  ]
  return names.length
    ? messages.t('rules.noneBody', { files: names.join(', ') })
    : messages.t('rules.noneBodyBare')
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
  const text = data.mode === 'skipped' ? t('title.skipped') : countsText(counts, messages)
  return `### ${t('title.review', { head: data.head.slice(0, 7), counts: text })}`
}

/** Findings and suggestions as the summary title counts them: `4 findings, 2 suggestions`. */
export function countsText(
  counts: { mustFix: number; shouldFix: number; suggestions: number },
  messages: ReviewMessages = englishReviewMessages,
): string {
  const { t } = messages
  const findings = counts.mustFix + counts.shouldFix
  if (!findings && !counts.suggestions) return t('title.none')
  return [
    findings ? t('title.findings', { count: findings }) : '',
    counts.suggestions ? t('title.suggestions', { count: counts.suggestions }) : '',
  ]
    .filter(Boolean)
    .join(', ')
}

/**
 * The counter cards of a summary: Must fix, Should fix, then Suggestions and Images checked when
 * there are any, as the `image` (`ReviewIntro.countersBadge`) with the counts as its alt text,
 * linked to `href` when given, or as bold text without an image.
 */
export function countersLine(
  counts: CounterCounts,
  messages: ReviewMessages = englishReviewMessages,
  image?: string,
  href?: string,
): string {
  const { t } = messages
  const cells = [
    `${t('label.mustFix')} ${counts.mustFix}`,
    `${t('label.shouldFix')} ${counts.shouldFix}`,
    counts.suggestions ? `${t('label.suggestions')} ${counts.suggestions}` : '',
    counts.images ? `${t('label.imagesChecked')} ${counts.images}` : '',
  ].filter(Boolean)
  if (!image) return cells.map((text) => text.replace(/^(.*) (\d+)$/, '**$1** $2')).join(' · ')
  const md = `![${cells.join(' · ')}](${image})`
  return href ? `[${md}](${href})` : md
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

/** Splits `text` after its first `count` sentences, never inside a code span. */
export function clampSentences(text: string, count: number): { head: string; rest: string } {
  const trimmed = text.trim()
  let inCode = false
  let found = 0
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i]
    if (char === '`') inCode = !inCode
    if (inCode || !char || !'.!?…'.includes(char)) continue
    const next = trimmed.slice(i + 1)
    if (next && !/^["'”»)]*\s+\S/.test(next)) continue
    found++
    if (found === count) {
      const end = i + 1 + (/^["'”»)]*/.exec(next)?.[0].length ?? 0)
      return { head: trimmed.slice(0, end).trim(), rest: trimmed.slice(end).trim() }
    }
  }
  return { head: trimmed, rest: '' }
}

/** Sentences the verdict of a summary shows; the rest goes into a collapsed block. */
const VERDICT_SENTENCES = 2

/**
 * The posted findings as one collapsed block whose summary counts them in the title's words, "4
 * findings, 2 suggestions in 5 files": grouped by file, each with its label, title (linked to the
 * file's diff when `mergeRequestUrl` is known) and line; `images` (image findings) are listed
 * under their image files the same way, so the numbers add up with the title and the counters.
 * `''` without findings.
 */
export function findingsDetails(
  findings: readonly Pick<ReviewFinding, 'path' | 'line' | 'severity' | 'title' | 'posted'>[],
  messages: ReviewMessages = englishReviewMessages,
  options: { mergeRequestUrl?: string; lead?: string; images?: readonly ImageFindingItem[] } = {},
): string {
  const { t } = messages
  const posted = findings.filter((finding) => finding.posted)
  const images = options.images ?? []
  const byPath = new Map<string, string[]>()
  const base = options.mergeRequestUrl?.replace(/\/+$/, '')
  const item = (path: string, severity: ReviewSeverity, title: string, where: string) => {
    const plain = title.trim().replace(/\.$/, '').replace(/[[\]]/g, '')
    const linked = base ? `[${plain}](${base}/diffs#${diffAnchor(path)})` : plain
    byPath.set(path, [
      ...(byPath.get(path) ?? []),
      `- ${findingListItem(severityLabel(severity, messages), linked, where)}`,
    ])
  }
  for (const finding of posted.toSorted((a, b) => a.line - b.line))
    item(finding.path, finding.severity, finding.title, t('details.line', { line: finding.line }))
  for (const image of images) item(image.path, image.severity, image.title, t('details.image'))
  const groups = [...byPath.entries()].map(([path, lines]) => `\`${path}\`\n\n${lines.join('\n')}`)
  if (!groups.length && !options.lead) return ''
  const counts = countByGroup([...posted, ...images])
  return collapsed(
    groups.length
      ? t('details.findingsIn', { counts: countsText(counts, messages), files: byPath.size })
      : t('details.more'),
    [options.lead ?? '', ...groups].filter(Boolean).join('\n\n'),
  )
}

const findingListItem = (label: string, title: string, line: string) =>
  `**${label}** · ${title} · ${line}`

/**
 * A summary note edited after the finding titled `title` was dismissed: its item in the findings
 * list is struck through. `body` unchanged when it lists no such finding or it is struck already.
 */
export function strikeFinding(body: string, title: string): string {
  const plain = title.trim().replace(/\.$/, '').replace(/[[\]]/g, '')
  return body
    .split('\n')
    .map((line) => {
      if (!line.startsWith('- **') || line.startsWith('- ~~')) return line
      const at = line.indexOf(' · ')
      const rest = line.slice(at + 3)
      const named = rest.startsWith(`[${plain}](`) || rest.startsWith(`${plain} · `)
      return at > 0 && named ? `- ~~${line.slice(2)}~~` : line
    })
    .join('\n')
}

/**
 * The summary note, short and scannable. Visible: the bold title (`summaryTitle`), the live status
 * badge linked to live progress (`extras.live`), the review time callout when the merge request
 * should be split (or no human summary exists), the verdict cut to its first two sentences, the
 * counter cards (`extras.counters`, linked to `extras.countersHref`), what happened to earlier
 * threads, a "no review rules" card (`extras.notice` when it is not collapsed), the button row
 * (`extras.buttons`, then the requested-review chip `extras.footer.chip` with its line under the
 * row) and the MCP card (`extras.intro`). Everything else sits in collapsed blocks with one-line
 * summaries: the human review summary (`extras.human`), the findings by file in the title's words
 * (image findings and the rest of the verdict included), the rules used, the walkthrough (without
 * a human summary), what was not reviewed, the cost (when `durationMs` and `usage.costUsd` are
 * set) and the less used settings buttons (`extras.settings`). Fixed texts come from `messages`
 * (English by default); labels and markers never change.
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
    footer?: { chip?: string; line: string }
    /** The linked live status image line, right under the title. */
    live?: string
    /**
     * The human review summary (`humanSummaryBlock`), collapsed; it replaces the review time
     * callout unless that advises splitting the merge request.
     */
    human?: string
    /** The counter cards image; without it the counts are bold text. */
    counters?: string
    /** Where the counter cards link, e.g. the merge request's diff with the finding threads. */
    countersHref?: string
    /** The less used settings buttons as one markdown row, collapsed at the end. */
    settings?: string
    /** Where finding titles link: the merge request, whose diff anchors name the files. */
    mergeRequestUrl?: string
    /**
     * Whether this review posted the kept image check results (`data.assets`) as findings, which
     * the title, counters and findings list then count; default true.
     */
    imageFindings?: boolean
  } = {},
): string {
  const { t } = messages
  const imageItems = extras.imageFindings === false ? [] : imageFindingItems(data.assets, messages)
  const posted = [...data.comments.filter((c) => c.posted), ...imageItems]
  const callout =
    extras.human && (!data.size || data.size.level === 'ok')
      ? ''
      : sizeCallout(data.size, data.mode, messages, data.effort)
  const counts = countByGroup(posted)
  const verdict = clampSentences(data.summary, VERDICT_SENTENCES)
  const resolved = data.threads.filter((thread) => thread.action === 'resolved').length
  const open = data.threads.length - resolved
  const collapsedNotice = extras.notice?.startsWith('<details>') ? extras.notice : ''
  const row = [extras.buttons ?? '', extras.footer?.chip ?? '']
    .filter(Boolean)
    .join(BUTTON_SEPARATOR)
  const buttons = [row, extras.footer?.line ?? ''].filter(Boolean).join('<br>\n')
  const visible = [
    summaryTitle(data, messages, imageItems),
    extras.live ?? '',
    callout,
    verdict.head,
    data.mode === 'skipped'
      ? ''
      : countersLine(
          {
            ...counts,
            ...(data.assetsChecked && { images: data.assetsChecked }),
          },
          messages,
          extras.counters,
          extras.countersHref,
        ),
    resolved || open ? t('threads.earlier', { resolved, open }) : '',
    collapsedNotice ? '' : (extras.notice ?? ''),
    buttons,
    extras.intro ?? '',
  ]

  const skippedFiles = data.skipped.filter((s) => s.reason !== 'unchanged')
  const notReviewed: string[] = skippedFiles.map(
    (s) => `- \`${s.path}\` — ${t(skipLabel[s.reason])}`,
  )
  const { belowSeverity, overLimit } = data.stats.dropped
  if (belowSeverity)
    notReviewed.push(`- ${t('notReviewed.belowSeverity', { count: belowSeverity })}`)
  if (overLimit) notReviewed.push(`- ${t('notReviewed.overLimit', { count: overLimit })}`)
  const failedChecks = data.checks.filter((c) => !c.ok)
  for (const check of failedChecks)
    notReviewed.push(
      `- ${t('notReviewed.checkFailed', { name: check.name, error: check.error ?? 'unknown error' })}`,
    )
  const failed = data.comments.filter((c) => !c.posted).length
  if (failed) notReviewed.push(`- ${t('notReviewed.rejected', { count: failed })}`)
  const notReviewedSummary = [
    skippedFiles.length ? t('details.files', { count: skippedFiles.length }) : '',
    belowSeverity ? t('details.below', { count: belowSeverity }) : '',
    overLimit ? t('details.overLimit', { count: overLimit }) : '',
    failedChecks.length ? t('details.checks', { count: failedChecks.length }) : '',
    failed ? t('details.rejected', { count: failed }) : '',
  ]
    .filter(Boolean)
    .join(', ')
  const cost = data.usage?.costUsd
  const time =
    data.durationMs === undefined
      ? ''
      : formatDuration(Math.max(1, Math.round(data.durationMs / 60_000)), messages)
  const costBlock =
    data.mode !== 'skipped' && cost !== undefined && time
      ? collapsed(
          t('details.cost', { time, cost: cost.toFixed(2) }),
          t('summary.cost', { time, cost: cost.toFixed(2) }),
        )
      : ''
  const details = [
    extras.human ?? '',
    findingsDetails(data.comments, messages, {
      ...(extras.mergeRequestUrl && { mergeRequestUrl: extras.mergeRequestUrl }),
      ...(verdict.rest && { lead: verdict.rest }),
      images: imageItems,
    }),
    collapsedNotice,
    !extras.human && data.walkthrough?.length
      ? collapsed(t('details.walkthrough'), walkthroughTable(data.walkthrough))
      : '',
    notReviewed.length
      ? collapsed(t('details.notReviewed', { items: notReviewedSummary }), notReviewed.join('\n'))
      : '',
    costBlock,
    extras.settings ? collapsed(t('details.settings'), extras.settings) : '',
  ]
  return [...visible, ...details, summaryMarker(data.head)].filter(Boolean).join('\n\n')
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
