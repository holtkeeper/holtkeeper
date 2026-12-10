import { createHash } from 'node:crypto'

import type { DiffFile } from '@holtkeeper/forge'
import {
  type ChangedFile,
  type ReviewHistory,
  classifyFile,
  estimateReview,
} from '@holtkeeper/review-ui'

import { imageMarkdown } from './buttons.ts'
import { parseHunks } from './diff.ts'
import { type ReviewMessages, englishReviewMessages } from './messages.ts'
import type { HumanBrief, HumanEstimate } from './schema.ts'

/** Changed files of a merge request diff with their added and removed line counts. */
export function changedFilesOf(files: readonly DiffFile[]): ChangedFile[] {
  return files.map((file) => {
    let additions = 0
    let deletions = 0
    for (const hunk of parseHunks(file.diff))
      for (const line of hunk.lines) {
        if (line.kind === 'add') additions++
        else if (line.kind === 'remove') deletions++
      }
    return {
      path: file.newPath,
      additions,
      deletions,
      isNew: file.status === 'added',
      isDeleted: file.status === 'deleted',
      isBinary: file.binary === true,
    }
  })
}

const leftOutKindOf = (file: ChangedFile): HumanEstimate['leftOut'][number] => {
  const path = file.path.toLowerCase()
  if (file.isBinary) return 'binary'
  if (/(^|\/)(vendor|node_modules)\//.test(path)) return 'vendored'
  if (/(^|\/)__snapshots__\/|\.snap$/.test(path)) return 'snapshots'
  if (/(\.lock|\.lockb|lock\.ya?ml|lock\.json|\.sum|\.lockfile)$/.test(path)) return 'lockfile'
  return 'generated'
}

const ORDER_KEPT = 40
const ROWS_SHOWN = 8

/**
 * The deterministic human review estimate of a merge request diff (`estimateReview`), with the
 * kinds of files left out and at most 40 files in the reading order, each with its share of the
 * minutes. `history` scales it by the
 * repository's past review speed when it holds one.
 */
export function humanEstimate(files: readonly DiffFile[], history?: ReviewHistory): HumanEstimate {
  const changed = changedFilesOf(files)
  const estimate = estimateReview({ files: changed, ...(history && { history }) })
  const leftOut = [
    ...new Set(
      changed
        .filter((file) => classifyFile(file) === 'excluded')
        .map((file) => leftOutKindOf(file)),
    ),
  ]
  return {
    minutes: estimate.minutes,
    band: estimate.band,
    readableLines: estimate.readableLines,
    excludedLines: estimate.excludedLines,
    files: estimate.files,
    excludedFiles: estimate.excludedFiles,
    leftOut,
    areas: estimate.areas,
    order: estimate.order.slice(0, ORDER_KEPT),
    ...(history?.medianMinutesPerReadableLine && { calibrated: true }),
  }
}

const bandKey = {
  quick: 'band.quick',
  medium: 'band.medium',
  long: 'band.long',
  split: 'band.split',
} as const

const hintKey = {
  'look-closely': 'hint.lookClosely',
  'new-code': 'hint.newCode',
  skim: 'hint.skim',
} as const

const areaKey = {
  code: 'area.code',
  tests: 'area.tests',
  config: 'area.config',
  styles: 'area.styles',
  docs: 'area.docs',
} as const

const leftOutKey = {
  lockfile: 'leftOut.lockfile',
  snapshots: 'leftOut.snapshots',
  generated: 'leftOut.generated',
  vendored: 'leftOut.vendored',
  binary: 'leftOut.binary',
} as const

/** The review time and band in the summary's words, e.g. `~25 min to review` and `Medium`. */
export function humanTimeTexts(
  estimate: Pick<HumanEstimate, 'minutes' | 'band'>,
  messages: ReviewMessages = englishReviewMessages,
): { headline: string; band: string } {
  return {
    headline: messages.t('human.time', { minutes: estimate.minutes }),
    band: messages.t(bandKey[estimate.band]),
  }
}

const section = (heading: string, body: string) => (body ? `**${heading}**\n\n${body}` : '')

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

const list = (items: readonly string[] | undefined) =>
  (items ?? [])
    .map(oneLine)
    .filter(Boolean)
    .map((item) => `- ${item}`)
    .join('\n')

/** A path as reading notes may spell it: no `./` or leading slash, any case. */
export const normalizePath = (path: string) =>
  path.trim().replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase()

type Step = HumanEstimate['order'][number]

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const dirName = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const stemOf = (path: string) => baseName(path).toLowerCase().replace(/\..*$/, '')

const kindOf = (step: Step) => step.kind ?? 'code'

/** GitLab's anchor of a file in a merge request's Changes tab: the SHA-1 of its path. */
export const diffAnchor = (path: string) => createHash('sha1').update(path).digest('hex')

const codeLabel = (text: string) => `\`${text.replace(/`/g, "'")}\``

interface Row {
  steps: Step[]
  /** Files the row links, in order. */
  named: Step[]
  /** A group label before the links, e.g. `Tests (3 files)`. */
  label?: string
}

const cell = (text: string) => text.replace(/\|/g, '\\|')

/**
 * The reading order folded into rows: files of one folder that share a name (`Widget.tsx` and
 * `widget.css`) share a row, and test and config files come last as one row ("Tests (3 files)
 * and `package.json`"), with config files named when there are at most two of them.
 */
function readingRows(order: readonly Step[], messages: ReviewMessages): Row[] {
  const { t } = messages
  const rows: Row[] = []
  const byStem = new Map<string, Row>()
  const tests = order.filter((step) => kindOf(step) === 'tests')
  const config = order.filter((step) => kindOf(step) === 'config')
  for (const step of order) {
    const kind = kindOf(step)
    if (kind === 'tests' || kind === 'config') continue
    const key = `${dirName(step.path)}/${stemOf(step.path)}`
    const row = byStem.get(key)
    if (row) {
      row.steps.push(step)
      row.named.push(step)
    } else {
      const fresh = { steps: [step], named: [step] }
      byStem.set(key, fresh)
      rows.push(fresh)
    }
  }
  const group = (steps: Step[], kind: 'tests' | 'config') =>
    t('human.group', { label: t(areaKey[kind]), count: steps.length })
  if (tests.length || config.length) {
    const configNamed = config.length <= 2
    const label = [
      tests.length ? group(tests, 'tests') : '',
      configNamed ? '' : group(config, 'config'),
    ].filter(Boolean)
    rows.push({
      steps: [...tests, ...config],
      named: configNamed ? config : [],
      ...(label.length && {
        label:
          label.length === 2
            ? t('human.and', { first: label[0] ?? '', second: label[1] ?? '' })
            : (label[0] ?? ''),
      }),
    })
  }
  return rows
}

const reasonOf = (row: Row, notes: ReadonlyMap<string, string>, messages: ReviewMessages) => {
  for (const step of row.steps) {
    const note = notes.get(normalizePath(step.path))
    if (note) return oneLine(note)
  }
  if (row.label) return ''
  const [first] = row.steps
  if (!first) return ''
  if (first.isNew) return messages.t('why.new')
  if (first.isDeleted) return messages.t('why.deleted')
  const kind = kindOf(first)
  if (kind === 'styles') return messages.t('why.styles')
  if (kind === 'docs') return messages.t('why.docs')
  return ''
}

const HINT_RANK = { 'look-closely': 0, 'new-code': 1, skim: 2 } as const

/** How closely to read a row of the reading order. */
export type ReadingHintName = 'look-closely' | 'new-code' | 'skim'

/**
 * The "Read in this order" table: one numbered row per `readingRows` row, with the file links into
 * the merge request's Changes tab (plain code without `mergeRequestUrl`) and the reason when there
 * is one, the added and removed lines in GitLab's green and red inline diff, and the reading hint
 * (the `hintChip` image, else text). Never an empty column.
 */
function readingList(
  estimate: HumanEstimate,
  brief: HumanBrief | undefined,
  messages: ReviewMessages,
  mergeRequestUrl?: string,
  hintChip?: (hint: ReadingHintName) => string,
): string {
  const { t } = messages
  const notes = new Map(
    (brief?.notes ?? []).map((note) => [normalizePath(note.path), note.note] as const),
  )
  const rows = readingRows(estimate.order, messages).slice(0, ROWS_SHOWN)
  const link = (path: string, text: string) =>
    mergeRequestUrl
      ? `[${codeLabel(text)}](${mergeRequestUrl.replace(/\/+$/, '')}/diffs#${diffAnchor(path)})`
      : codeLabel(text)
  const items = rows.map((row, index) => {
    const files = row.named
      .map((step, at) => link(step.path, at === 0 && !row.label ? step.path : baseName(step.path)))
      .join(', ')
    const head =
      row.label && files ? t('human.and', { first: row.label, second: files }) : row.label || files
    const why = reasonOf(row, notes, messages)
    const added = row.steps.reduce((sum, step) => sum + step.additions, 0)
    const removed = row.steps.reduce((sum, step) => sum + step.deletions, 0)
    const lines = [added ? `{+ +${added} +}` : '', removed ? `[- −${removed} -]` : '']
      .filter(Boolean)
      .join(' ')
    const hint =
      row.steps.map((step) => step.why).toSorted((a, b) => HINT_RANK[a] - HINT_RANK[b])[0] ?? 'skim'
    const first = row.named[0]?.path ?? row.steps[0]?.path
    const target =
      mergeRequestUrl && first
        ? `${mergeRequestUrl.replace(/\/+$/, '')}/diffs#${diffAnchor(first)}`
        : undefined
    const chip = hintChip ? imageMarkdown(t(hintKey[hint]), hintChip(hint)) : ''
    const hintText = chip
      ? target
        ? `[${chip}](${target})`
        : chip
      : hint === 'look-closely'
        ? `**${t(hintKey[hint])}**`
        : `_${t(hintKey[hint])}_`
    return `| ${index + 1} | ${cell(head)}${why ? ` · ${cell(why)}` : ''} | ${lines || '—'} | ${hintText} |`
  })
  if (!items.length) return ''
  return section(
    t('human.readOrder'),
    [
      `| # | ${t('human.col.file')} | ${t('human.col.lines')} | ${t('human.col.hint')} |`,
      '| ---: | --- | --- | --- |',
      ...items,
    ].join('\n'),
  )
}

/** One row of "Where the time goes": an area, its minutes and how many files it covers. */
export interface TimeAreaRow {
  name: string
  minutes: number
  files: number
}

/**
 * The rows of "Where the time goes", most minutes first: the agent's areas named for this merge
 * request (files matched like reading notes), each with the summed minutes of its files from the
 * estimate, files no area names grouped by kind; without areas, the kinds of files. `[]` when only
 * one area would be listed, since a single line says nothing.
 */
export function timeAreaRows(
  estimate: HumanEstimate,
  brief: HumanBrief | undefined,
  messages: ReviewMessages = englishReviewMessages,
): TimeAreaRow[] {
  const { t } = messages
  const perFile = estimate.order.every((step) => step.minutes !== undefined)
  const rows: TimeAreaRow[] = []
  if (perFile && brief?.areas?.length) {
    const left = new Map(estimate.order.map((step) => [normalizePath(step.path), step] as const))
    for (const area of brief.areas) {
      const steps = area.files.flatMap((file) => {
        const step = left.get(normalizePath(file))
        if (!step) return []
        left.delete(normalizePath(file))
        return [step]
      })
      const name = oneLine(area.name)
      if (steps.length && name)
        rows.push({
          name,
          minutes: steps.reduce((sum, step) => sum + (step.minutes ?? 0), 0),
          files: steps.length,
        })
    }
    const rest = new Map<ReturnType<typeof kindOf>, { minutes: number; files: number }>()
    for (const step of left.values()) {
      const kind = kindOf(step)
      const entry = rest.get(kind) ?? { minutes: 0, files: 0 }
      entry.minutes += step.minutes ?? 0
      entry.files += 1
      rest.set(kind, entry)
    }
    for (const [kind, entry] of rest) rows.push({ name: t(areaKey[kind]), ...entry })
  } else
    rows.push(
      ...estimate.areas.map((area) => ({
        name: t(areaKey[area.kind]),
        minutes: area.minutes,
        files: area.files,
      })),
    )
  if (rows.length < 2) return []
  return rows.toSorted((a, b) => b.minutes - a.minutes)
}

/** A row's minutes and files as "Where the time goes" says them: `12 min · 3 files`. */
export const timeAreaDetail = (
  row: TimeAreaRow,
  messages: ReviewMessages = englishReviewMessages,
) =>
  messages.t('human.areaTime', { minutes: Math.max(1, Math.round(row.minutes)), files: row.files })

/** "Where the time goes" as the `image` (its alt text the rows, linked to `href`) or, without one, a list. */
function timeAreas(
  estimate: HumanEstimate,
  brief: HumanBrief | undefined,
  messages: ReviewMessages,
  image?: string,
  href?: string,
): string {
  const rows = timeAreaRows(estimate, brief, messages)
  if (!rows.length) return ''
  const heading = messages.t('human.whereTimeGoes')
  if (image) {
    const alt = rows
      .map((row) => `${row.name} ${timeAreaDetail(row, messages)}`)
      .join(', ')
      .replace(/[[\]]/g, '')
    return section(heading, href ? `[![${alt}](${image})](${href})` : `![${alt}](${image})`)
  }
  return section(
    heading,
    rows.map((row) => `- **${row.name}** · ${timeAreaDetail(row, messages)}`).join('\n'),
  )
}

/** Options of {@link humanSummaryBlock}. */
export interface HumanSummaryOptions {
  /** The time badge image; without it the time is bold text. */
  timeBadge?: string
  /** The merge request's web URL; reading order files link into its Changes tab. */
  mergeRequestUrl?: string
  /** The "Where the time goes" bar image; without it a list. */
  timeSplit?: string
  /** The chip image of a reading hint; without it the hint is text. */
  hintChip?: (hint: ReadingHintName) => string
}

/**
 * The human review summary of the first review message as one collapsed block, "Where the time
 * goes, read in this order". Inside: the review time (the `timeBadge` image, else bold text) with
 * its band and, on the line under it, the lines to read and left out; what the merge request does,
 * where the time goes (the `timeSplit` bar, else a list), the reading order table, places worth a
 * human look, changes outside code and, collapsed on its own, how the estimate is made. Parts the
 * agent did not write and sections with nothing to show are left out; the numbers always come from
 * `estimate`.
 */
export function humanSummaryBlock(
  estimate: HumanEstimate,
  brief: HumanBrief | undefined,
  messages: ReviewMessages = englishReviewMessages,
  options: HumanSummaryOptions = {},
): string {
  const { t } = messages
  const texts = humanTimeTexts(estimate, messages)
  const diffs = options.mergeRequestUrl
    ? `${options.mergeRequestUrl.replace(/\/+$/, '')}/diffs`
    : undefined
  const badge = options.timeBadge
    ? imageMarkdown(`${texts.headline} · ${texts.band}`, options.timeBadge)
    : undefined
  const time = badge
    ? diffs
      ? `[${badge}](${diffs})`
      : badge
    : `**${texts.headline}** · ${texts.band}`
  const lines = [
    t('human.linesToRead', { lines: estimate.readableLines, files: estimate.files }),
    estimate.excludedLines > 0
      ? t('human.linesLeftOut', {
          lines: estimate.excludedLines,
          what: estimate.leftOut.map((kind) => t(leftOutKey[kind])).join(', '),
        })
      : '',
  ]
  const order = estimate.order.length
    ? readingList(estimate, brief, messages, options.mergeRequestUrl, options.hintChip)
    : ''
  const how = `<details><summary>${t('human.howEstimate')}</summary>\n\n${t(
    'human.howEstimateBody',
    {
      quick: t('band.quick'),
      medium: t('band.medium'),
      long: t('band.long'),
      split: t('band.split'),
    },
  )}\n\n</details>`
  const body = [
    `${time}<br>\n${lines.filter(Boolean).join(' · ')}`,
    section(t('human.whatItDoes'), oneLine(brief?.does ?? '')),
    timeAreas(estimate, brief, messages, options.timeSplit, diffs),
    order,
    section(t('human.worthLook'), list(brief?.worthALook)),
    section(t('human.outsideCode'), list(brief?.outsideCode)),
    how,
  ]
    .filter(Boolean)
    .join('\n\n')
  return `<details><summary>${t('details.human')}</summary>\n\n${body}\n\n</details>`
}
