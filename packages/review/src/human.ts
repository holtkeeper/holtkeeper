import type { DiffFile } from '@holtkeeper/forge'
import {
  type ChangedFile,
  type ReviewHistory,
  classifyFile,
  estimateReview,
} from '@holtkeeper/review-ui'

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

const ORDER_SHOWN = 8

/**
 * The deterministic human review estimate of a merge request diff (`estimateReview`), with the
 * kinds of files left out and at most 8 files in the reading order. `history` scales it by the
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
    order: estimate.order.slice(0, ORDER_SHOWN),
    ...(history?.medianMinutesPerReadableLine && { calibrated: true }),
  }
}

const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()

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

const list = (items: readonly string[] | undefined) =>
  (items ?? [])
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((item) => `- ${item}`)
    .join('\n')

/**
 * The human review summary at the top of the first review message: review time (the image
 * `timeBadge` returns, else bold text) with its band, lines to read and left out, what the merge
 * request does, where the time goes, the reading order, places worth a human look, changes
 * outside code and the collapsed note on how the estimate is made. Parts the agent did not write
 * are left out; the numbers always come from `estimate`.
 */
export function humanSummaryBlock(
  estimate: HumanEstimate,
  brief: HumanBrief | undefined,
  messages: ReviewMessages = englishReviewMessages,
  timeBadge?: string,
): string {
  const { t } = messages
  const texts = humanTimeTexts(estimate, messages)
  const time = timeBadge
    ? `![${texts.headline} · ${texts.band}](${timeBadge})`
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
  const notes = new Map((brief?.notes ?? []).map((note) => [note.path, note.note]))
  const order = estimate.order.length
    ? [
        `**${t('human.readOrder')}**`,
        [
          `| | ${cell(t('human.file'))} | ${cell(t('human.why'))} | +/− | |`,
          '| ---: | --- | --- | --- | --- |',
          ...estimate.order.map(
            (step, index) =>
              `| ${index + 1} | \`${cell(step.path).replace(/`/g, "'")}\` | ${cell(notes.get(step.path) ?? '')} | +${step.additions} −${step.deletions} | ${cell(t(hintKey[step.why]))} |`,
          ),
        ].join('\n'),
      ].join('\n\n')
    : ''
  const areas = estimate.areas.length
    ? [
        `**${t('human.whereTimeGoes')}**`,
        estimate.areas
          .map(
            (area) =>
              `- ${t(areaKey[area.kind])}: ${t('human.areaTime', { minutes: area.minutes, files: area.files })}`,
          )
          .join('\n'),
      ].join('\n\n')
    : ''
  return [
    time,
    lines.filter(Boolean).join(' · '),
    section(t('human.whatItDoes'), brief?.does?.trim() ?? ''),
    areas,
    order,
    section(t('human.worthLook'), list(brief?.worthALook)),
    section(t('human.outsideCode'), list(brief?.outsideCode)),
    `<details><summary>${t('human.howEstimate')}</summary>\n\n${t('human.howEstimateBody')}\n\n</details>`,
  ]
    .filter(Boolean)
    .join('\n\n')
}
