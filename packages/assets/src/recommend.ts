/** An image file a merge request adds or changes. */
export interface ChangedImage {
  path: string
  bytes: number
  width?: number
  height?: number
  /** Lowercase format such as `png`; taken from the extension when absent. */
  format?: string
  /** Flat artwork such as an icon, logo or diagram, which a vector file would draw sharper and smaller. */
  vectorLike?: boolean
}

/** Why an image is worth a second look. */
export type ImageRecommendationRule = 'oversized' | 'dimensions' | 'legacy-format' | 'could-be-svg'

/** One static optimization recommendation for a changed image. */
export interface ImageRecommendation {
  path: string
  rule: ImageRecommendationRule
  severity: 'error' | 'warning' | 'info'
  message: string
  /** Format to convert to, for `legacy-format` and `could-be-svg`. */
  suggestedFormat?: string
  /** Bytes a conversion would save by rule of thumb; never measured. */
  estimatedSaving?: number
  /** The image's size in bytes, as measured. */
  bytes: number
  width?: number
  height?: number
  /** Lowercase format, from the header or the extension. */
  format: string
  /** The limit the image is over: bytes for `oversized`, pixels for `dimensions`. */
  limit?: number
}

/** The default limits the recommendations use. */
export const imageLimits = {
  warnBytes: 500_000,
  errorBytes: 1_000_000,
  maxDimension: 2560,
  legacyMinBytes: 8 * 1024,
  minSaving: { pct: 5, bytes: 1024 },
} as const

const webpRatios: Readonly<Record<string, number>> = {
  png: 0.74,
  apng: 0.74,
  jpg: 0.7,
  jpeg: 0.7,
  gif: 0.36,
  bmp: 0.1,
  tif: 0.1,
  tiff: 0.1,
}

/** Limits and switches of the rules; fields left out take `imageLimits`, rules are on unless disabled. */
export interface ImageCheckConfig {
  oversized?: { enabled?: boolean; warnKb?: number; errorKb?: number }
  dimensions?: { enabled?: boolean; maxPx?: number }
  legacyFormat?: { enabled?: boolean; minSavingPct?: number; minBytes?: number }
  couldBeSvg?: { enabled?: boolean }
}

interface Limits {
  oversized: false | { warnBytes: number; errorBytes: number }
  dimensions: false | number
  legacy: false | { minBytes: number; minSavingPct: number }
  couldBeSvg: boolean
}

const limitsOf = (config: ImageCheckConfig = {}): Limits => ({
  oversized: config.oversized?.enabled !== false && {
    warnBytes: (config.oversized?.warnKb ?? imageLimits.warnBytes / 1000) * 1000,
    errorBytes: (config.oversized?.errorKb ?? imageLimits.errorBytes / 1000) * 1000,
  },
  dimensions:
    config.dimensions?.enabled !== false && (config.dimensions?.maxPx ?? imageLimits.maxDimension),
  legacy: config.legacyFormat?.enabled !== false && {
    minBytes: config.legacyFormat?.minBytes ?? imageLimits.legacyMinBytes,
    minSavingPct: config.legacyFormat?.minSavingPct ?? imageLimits.minSaving.pct,
  },
  couldBeSvg: config.couldBeSvg?.enabled !== false,
})

const rasterFormats = new Set([...Object.keys(webpRatios), 'webp', 'avif'])

const formatOf = (image: ChangedImage) =>
  (image.format ?? image.path.slice(image.path.lastIndexOf('.') + 1)).toLowerCase()

const kb = (bytes: number) =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} kB`

const worthSaving = (bytes: number, saving: number, pct: number) =>
  saving >= imageLimits.minSaving.bytes && saving * 100 >= bytes * pct

function recommendOne(image: ChangedImage, limits: Limits): ImageRecommendation[] {
  const format = formatOf(image)
  const out: ImageRecommendation[] = []
  const { path, bytes } = image
  const measured = {
    bytes,
    format,
    ...(image.width && { width: image.width }),
    ...(image.height && { height: image.height }),
  }
  const { oversized, dimensions, legacy } = limits
  if (oversized && bytes > oversized.warnBytes)
    out.push({
      path,
      rule: 'oversized',
      severity: bytes > oversized.errorBytes ? 'error' : 'warning',
      ...measured,
      limit: bytes > oversized.errorBytes ? oversized.errorBytes : oversized.warnBytes,
      message: `${kb(bytes)} is above ${kb(bytes > oversized.errorBytes ? oversized.errorBytes : oversized.warnBytes)}.`,
    })
  const largest = Math.max(image.width ?? 0, image.height ?? 0)
  if (dimensions && format !== 'svg' && largest > dimensions)
    out.push({
      path,
      rule: 'dimensions',
      severity: 'warning',
      ...measured,
      limit: dimensions,
      message: `${image.width ?? '?'} × ${image.height ?? '?'} px is larger than ${dimensions} px; scale it down or ship sized variants.`,
    })
  const ratio = webpRatios[format]
  if (legacy && ratio !== undefined && bytes >= legacy.minBytes) {
    const saving = Math.round(bytes * (1 - ratio))
    if (worthSaving(bytes, saving, legacy.minSavingPct))
      out.push({
        path,
        rule: 'legacy-format',
        severity: 'info',
        ...measured,
        message: `${format.toUpperCase()} as WebP would save about ${kb(saving)}.`,
        suggestedFormat: 'webp',
        estimatedSaving: saving,
      })
  }
  if (limits.couldBeSvg && image.vectorLike && rasterFormats.has(format))
    out.push({
      path,
      rule: 'could-be-svg',
      severity: 'info',
      ...measured,
      message: 'Flat artwork usually draws sharper and smaller as SVG.',
      suggestedFormat: 'svg',
    })
  return out
}

/**
 * Static recommendations for changed images: above the size limits, larger than the dimension
 * limit, a legacy format a WebP would shrink (saving estimated from fixed ratios, by default at
 * least 5% and 1 kB), or flat artwork that could be SVG. `config` changes the limits and turns
 * rules off. Deterministic, reads no files and runs no encoder; results keep the input order, then
 * the order of the rules above.
 */
export function recommendImageOptimizations(
  images: readonly ChangedImage[],
  config?: ImageCheckConfig,
): ImageRecommendation[] {
  const limits = limitsOf(config)
  return images.flatMap((image) => recommendOne(image, limits))
}
