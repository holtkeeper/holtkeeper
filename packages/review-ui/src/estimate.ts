import type { TimeBand } from './badges.ts'

/** One changed file of a merge request. */
export interface ChangedFile {
  path: string
  additions: number
  deletions: number
  isNew: boolean
  isDeleted: boolean
  isBinary: boolean
}

/** What a file counts as for review time. `excluded` files are not read at all. */
export type FileKind = 'code' | 'tests' | 'config' | 'styles' | 'docs' | 'excluded'

/** Readable file kinds, the ones that cost reading time. */
export type AreaKind = Exclude<FileKind, 'excluded'>

/** Past review speed of the repository, used to calibrate the estimate. */
export interface ReviewHistory {
  medianMinutesPerReadableLine?: number
}

/** Input of {@link estimateReview}. */
export interface EstimateInput {
  files: readonly ChangedFile[]
  history?: ReviewHistory
}

/** Reading time spent on one kind of file. */
export interface EstimateArea {
  kind: AreaKind
  minutes: number
  files: number
}

/** How closely a file deserves reading. */
export type ReadingHint = 'look-closely' | 'new-code' | 'skim'

/** One step of the suggested reading order. */
export interface ReadingStep {
  path: string
  why: ReadingHint
  additions: number
  deletions: number
  kind: AreaKind
  /** This file's share of `minutes`, spread penalty and calibration included, unrounded. */
  minutes: number
  isNew: boolean
  isDeleted: boolean
}

/** Result of {@link estimateReview}. */
export interface ReviewEstimate {
  minutes: number
  band: TimeBand
  /** Changed lines (additions + deletions) in files a person reads. */
  readableLines: number
  /** Changed lines in excluded files: lockfiles, snapshots, generated, vendored, binary. */
  excludedLines: number
  /** Number of files a person reads. */
  files: number
  /** Number of excluded files. */
  excludedFiles: number
  areas: EstimateArea[]
  order: ReadingStep[]
}

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'go.sum',
  'go.work.sum',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock',
  'pipfile.lock',
  'uv.lock',
  'composer.lock',
  'mix.lock',
  'pubspec.lock',
  'podfile.lock',
  'packages.lock.json',
  'flake.lock',
  'gradle.lockfile',
])

const EXCLUDED_DIRS = /(^|\/)(__snapshots__|__generated__|generated|dist|vendor|node_modules)\//
const EXCLUDED_NAMES =
  /(\.snap|\.min\.(js|css|mjs)|\.map|\.pb\.go|_pb2\.py|_pb2_grpc\.py|\.pb\.(ts|js))$|\.gen\.[a-z]+$|_gen\.go$|\.generated\.[a-z]+$/

const TEST_DIRS = /(^|\/)(__tests__|__mocks__|tests?|e2e|spec|fixtures|testdata)\//
const TEST_NAMES = /\.(test|spec|e2e)\.[a-z]+$|_test\.(go|py|rb|exs?)$|^test_[^/]*\.py$/

const CONFIG_NAMES = new Set([
  'package.json',
  'go.mod',
  'go.work',
  'cargo.toml',
  'pyproject.toml',
  'gemfile',
  'pipfile',
  'dockerfile',
  'makefile',
  'justfile',
  'mise.toml',
  'renovate.json',
])
const CONFIG_EXT = /\.(ya?ml|toml|ini|cfg|conf|properties|env|lock|json|jsonc|json5|xml|gradle)$/
const CONFIG_NAME_PATTERNS =
  /^(tsconfig[^/]*\.json|requirements[^/]*\.txt|dockerfile\..+|docker-compose[^/]*|[^/]+\.config\.(js|cjs|mjs|ts|cts|mts))$/

const STYLE_EXT = /\.(css|scss|sass|less|styl|pcss)$/
const DOC_EXT = /\.(md|mdx|markdown|rst|adoc|txt)$/
const DOC_DIRS = /(^|\/)docs?\//

/**
 * What kind of file `path` is for review time. Binary files, lockfiles, snapshots, generated and
 * minified files and vendored code are `excluded`; then tests, config and dependency manifests,
 * styles and docs; everything else is `code`.
 */
export function classifyFile(file: Pick<ChangedFile, 'path' | 'isBinary'>): FileKind {
  if (file.isBinary) return 'excluded'
  const path = file.path.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (LOCKFILES.has(name) || EXCLUDED_DIRS.test(path) || EXCLUDED_NAMES.test(name)) {
    return 'excluded'
  }
  if (TEST_NAMES.test(name) || TEST_DIRS.test(path)) return 'tests'
  if (STYLE_EXT.test(name)) return 'styles'
  if (DOC_EXT.test(name) || (DOC_DIRS.test(path) && !/\.[cm]?[jt]sx?$/.test(name))) return 'docs'
  if (
    CONFIG_NAMES.has(name) ||
    CONFIG_NAME_PATTERNS.test(name) ||
    CONFIG_EXT.test(name) ||
    name.startsWith('.') ||
    path.startsWith('.github/')
  ) {
    return 'config'
  }
  return 'code'
}

/** Minutes per changed line by kind, for edits to existing files. */
export const MINUTES_PER_LINE: Readonly<Record<AreaKind, number>> = {
  code: 0.07,
  tests: 0.03,
  config: 0.03,
  styles: 0.025,
  docs: 0.02,
}

const NEW_FILE_FACTOR = 1.25
const DELETION_WEIGHT = 0.4
const DELETED_FILE_WEIGHT = 0.1
const PER_EXTRA_FILE = 0.5
const PER_EXTRA_DIR = 1
const MIN_MINUTES = 2
const HISTORY_WEIGHT = 0.5

/** Band of a review time: Quick under 10 minutes, Medium 10–30, Long 30–60, Split over 60. */
export function bandFor(minutes: number): TimeBand {
  if (minutes < 10) return 'quick'
  if (minutes <= 30) return 'medium'
  if (minutes <= 60) return 'long'
  return 'split'
}

const KIND_RANK: Record<AreaKind, number> = { code: 0, styles: 1, docs: 2, config: 3, tests: 4 }

const dirOf = (path: string) => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

const weightedLines = (file: ChangedFile) => {
  if (file.isDeleted) return (file.additions + file.deletions) * DELETED_FILE_WEIGHT
  const added = file.additions * (file.isNew ? NEW_FILE_FACTOR : 1)
  return added + file.deletions * DELETION_WEIGHT
}

/**
 * Estimates how long a person needs to review the changed files, deterministically: the same
 * input always gives the same estimate. Never below 2 minutes. `areas` lists readable kinds by
 * time spent (their minutes are rounded separately and need not add up to `minutes`); `order` lists
 * readable files, code first and tests and config last, with the riskiest edits marked
 * `look-closely`.
 */
export function estimateReview(input: EstimateInput): ReviewEstimate {
  let excludedLines = 0
  let excludedFiles = 0
  const readable: { file: ChangedFile; kind: AreaKind; minutes: number; weight: number }[] = []
  for (const file of input.files) {
    const kind = classifyFile(file)
    const lines = file.additions + file.deletions
    if (kind === 'excluded') {
      excludedLines += lines
      excludedFiles++
      continue
    }
    const weight = weightedLines(file)
    readable.push({ file, kind, weight, minutes: weight * MINUTES_PER_LINE[kind] })
  }

  const readableLines = readable.reduce((sum, r) => sum + r.file.additions + r.file.deletions, 0)
  const dirs = new Set(readable.map((r) => dirOf(r.file.path))).size
  const filePenalty = Math.max(0, readable.length - 1) * PER_EXTRA_FILE
  const dirPenalty = Math.max(0, dirs - 1) * PER_EXTRA_DIR
  const spread = filePenalty + dirPenalty
  const reading = readable.reduce((sum, r) => sum + r.minutes, 0)
  let raw = reading + spread
  const perLine = input.history?.medianMinutesPerReadableLine
  if (perLine !== undefined && Number.isFinite(perLine) && perLine > 0) {
    raw = (1 - HISTORY_WEIGHT) * raw + HISTORY_WEIGHT * (readableLines * perLine + spread)
  }
  const scale = reading + spread > 0 ? raw / (reading + spread) : 1
  const minutes = Math.max(MIN_MINUTES, Math.round(raw))

  const byKind = new Map<AreaKind, { minutes: number; files: number }>()
  const spreadPerFile = readable.length > 0 ? spread / readable.length : 0
  for (const r of readable) {
    const area = byKind.get(r.kind) ?? { minutes: 0, files: 0 }
    area.minutes += (r.minutes + spreadPerFile) * scale
    area.files++
    byKind.set(r.kind, area)
  }
  const areas = [...byKind]
    .map(([kind, a]) => ({ kind, minutes: Math.max(1, Math.round(a.minutes)), files: a.files }))
    .toSorted((a, b) => b.minutes - a.minutes || KIND_RANK[a.kind] - KIND_RANK[b.kind])

  const sorted = readable.toSorted(
    (a, b) =>
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      Number(a.file.isDeleted) - Number(b.file.isDeleted) ||
      b.weight - a.weight ||
      a.file.path.localeCompare(b.file.path),
  )
  const edits = sorted.filter(
    (r) => r.kind === 'code' && !r.file.isNew && !r.file.isDeleted && r.weight >= 10,
  )
  const closely = new Set(
    edits
      .toSorted((a, b) => b.weight - a.weight)
      .slice(0, Math.min(3, Math.max(1, Math.ceil(edits.length / 4))))
      .map((r) => r.file.path),
  )
  const order = sorted.map((r): ReadingStep => ({
    path: r.file.path,
    why: closely.has(r.file.path)
      ? 'look-closely'
      : r.kind === 'code' && r.file.isNew
        ? 'new-code'
        : 'skim',
    additions: r.file.additions,
    deletions: r.file.deletions,
    kind: r.kind,
    minutes: Math.round((r.minutes + spreadPerFile) * scale * 100) / 100,
    isNew: r.file.isNew,
    isDeleted: r.file.isDeleted,
  }))

  return {
    minutes,
    band: bandFor(minutes),
    readableLines,
    excludedLines,
    files: readable.length,
    excludedFiles,
    areas,
    order,
  }
}
