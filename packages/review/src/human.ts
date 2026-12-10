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

const ORDER_KEPT = 40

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

const areaKey = {
  code: 'area.code',
  tests: 'area.tests',
  config: 'area.config',
  styles: 'area.styles',
  docs: 'area.docs',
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

/** A path as reading notes may spell it: no `./` or leading slash, any case. */
export const normalizePath = (path: string) =>
  path.trim().replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase()

type Step = HumanEstimate['order'][number]

const kindOf = (step: Step) => step.kind ?? 'code'

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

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
