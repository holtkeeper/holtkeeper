import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import {
  type ChangedImage,
  IMAGE_HEADER_BYTES,
  type ImageCheckConfig,
  type ImageRecommendation,
  imageInfo,
  recommendImageOptimizations,
} from '@holtkeeper/assets'
import type { DiffFile } from '@holtkeeper/forge'

import type { AssetResult } from './schema.ts'
import { matchesAny } from './scope.ts'

/** The `review.assets` setting as the review uses it: the rule limits plus the switch and ignore globs. */
export type ReviewAssetsConfig = ImageCheckConfig & { enabled: boolean; ignore: readonly string[] }

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|bmp|tiff?|svg)$/i
const VECTOR_NAME = /(?:^|[/._-])(icons?|logos?)(?=[/._-]|$)/i
const VECTOR_MAX_PX = 512

/** Paths of images the diff adds or changes, minus `ignore` globs. */
export function changedImagePaths(files: readonly DiffFile[], ignore: readonly string[]): string[] {
  return files
    .filter((file) => file.status !== 'deleted' && IMAGE_EXTENSION.test(file.newPath))
    .map((file) => file.newPath)
    .filter((path) => !matchesAny(path, [...ignore]))
}

async function describe(dir: string, path: string): Promise<ChangedImage | undefined> {
  const full = join(dir, path)
  const stat = await lstat(full).catch(() => undefined)
  if (!stat?.isFile()) return undefined
  const file = Bun.file(full)
  const bytes = file.size
  const format = path.split('.').pop()?.toLowerCase()
  const header = path.toLowerCase().endsWith('.svg')
    ? undefined
    : imageInfo(new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()))
  const small = header !== undefined && Math.max(header.width, header.height) <= VECTOR_MAX_PX
  const vectorLike =
    (header?.palette === true && small && (header.format === 'png' || header.format === 'gif')) ||
    VECTOR_NAME.test(path)
  return {
    path,
    bytes,
    ...(header && { width: header.width, height: header.height, format: header.format }),
    ...(!header && format && { format: format === 'jpg' ? 'jpeg' : format }),
    ...(vectorLike && { vectorLike: true }),
  }
}

/**
 * Deterministic image checks of the images a merge request adds or changes (read from the
 * checkout); `[]` when the config turns them off or no image changed.
 */
export async function checkImages(input: {
  dir: string
  files: readonly DiffFile[]
  ignore: readonly string[]
  config: ReviewAssetsConfig
}): Promise<ImageRecommendation[]> {
  if (!input.config.enabled) return []
  const paths = changedImagePaths(input.files, [...input.ignore, ...input.config.ignore])
  if (!paths.length) return []
  const images = await Promise.all(paths.map((path) => describe(input.dir, path)))
  const { enabled: _enabled, ignore: _ignore, ...limits } = input.config
  return recommendImageOptimizations(
    images.filter((image) => image !== undefined),
    limits,
  )
}

/** The prompt section of the image check results; `''` without any. */
export function assetsSection(results: readonly ImageRecommendation[]): string {
  if (!results.length) return ''
  const rows = results.map(
    (result) => `- \`${result.path}\` ${result.rule} (${result.severity}): ${result.message}`,
  )
  return [
    'Image checks (deterministic): the changed images below were checked for size, dimensions and format. Each item you keep becomes a comment on the image itself, so do not comment on image files in `comments`; answer `assets` with one entry per item (`path`, `rule` as listed, `keep`): keep the ones that matter for this merge request, drop ones the code or the rules explain (a hero image meant to be large, a format a tool requires). Add a short `note` when it helps, for example how wide the code shows the image, in the review language.',
    ...rows,
  ].join('\n')
}

/**
 * The results with the agent's verdicts: an item the agent answered is kept as it said, with its
 * note; without any answer every error and warning is kept.
 */
export function judgeAssets(
  results: readonly ImageRecommendation[],
  verdicts: readonly { path: string; rule: string; keep: boolean; note?: string }[] | undefined,
): AssetResult[] {
  return results.map((result) => {
    const verdict = verdicts?.find((item) => item.path === result.path && item.rule === result.rule)
    const kept = verdicts?.length
      ? (verdict?.keep ?? result.severity === 'error')
      : result.severity !== 'info'
    const note = verdict?.note?.trim()
    return {
      path: result.path,
      rule: result.rule,
      severity: result.severity,
      message: result.message,
      kept,
      ...(note && { note }),
      bytes: result.bytes,
      format: result.format,
      ...(result.width && { width: result.width }),
      ...(result.height && { height: result.height }),
      ...(result.limit && { limit: result.limit }),
      ...(result.suggestedFormat && { suggestedFormat: result.suggestedFormat }),
      ...(result.estimatedSaving && { estimatedSaving: result.estimatedSaving }),
    }
  })
}

/** The four checks of `review.assets`, in display order. */
export const IMAGE_CHECK_IDS = ['oversized', 'dimensions', 'legacyFormat', 'couldBeSvg'] as const

/** How many image checks are on (`on`) of `total`; none when the checks are switched off. */
export function imageChecksCount(assets: Partial<ReviewAssetsConfig>): {
  on: number
  total: number
} {
  const total = IMAGE_CHECK_IDS.length
  if (assets.enabled === false) return { on: 0, total }
  return { on: IMAGE_CHECK_IDS.filter((id) => assets[id]?.enabled !== false).length, total }
}

/**
 * The image checks block of the review rules: one sentence on the checks that run on changed
 * images and their thresholds; empty when every check is off.
 */
export function imageChecksBlock(assets: Partial<ReviewAssetsConfig>): string {
  if (assets.enabled === false) return ''
  const checks = [
    assets.oversized?.enabled !== false &&
      `oversized above ${assets.oversized?.warnKb ?? 500} KB (error ${assets.oversized?.errorKb ?? 1000} KB)`,
    assets.dimensions?.enabled !== false &&
      `wider or taller than ${assets.dimensions?.maxPx ?? 2560} px`,
    assets.legacyFormat?.enabled !== false &&
      `PNG, JPEG, GIF or BMP that would save at least ${assets.legacyFormat?.minSavingPct ?? 5}% as WebP or AVIF`,
    assets.couldBeSvg?.enabled !== false &&
      'small palette images, icons and logos that could be SVG',
  ].filter((check): check is string => typeof check === 'string')
  if (!checks.length) return ''
  const ignore = assets.ignore?.length
    ? ` Images matching ${assets.ignore.join(', ')} are skipped.`
    : ''
  return `Image checks run on changed images: ${checks.join('; ')}. Their results are listed before the diff.${ignore}`
}
