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
}

/** The fixed limits the recommendations use. */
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

const rasterFormats = new Set([...Object.keys(webpRatios), 'webp', 'avif'])

const formatOf = (image: ChangedImage) =>
  (image.format ?? image.path.slice(image.path.lastIndexOf('.') + 1)).toLowerCase()

const kb = (bytes: number) =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} kB`

const worthSaving = (bytes: number, saving: number) =>
  saving >= imageLimits.minSaving.bytes && saving * 100 >= bytes * imageLimits.minSaving.pct

function recommendOne(image: ChangedImage): ImageRecommendation[] {
  const format = formatOf(image)
  const out: ImageRecommendation[] = []
  const { path, bytes } = image
  if (bytes > imageLimits.warnBytes)
    out.push({
      path,
      rule: 'oversized',
      severity: bytes > imageLimits.errorBytes ? 'error' : 'warning',
      message: `${kb(bytes)} is above ${kb(bytes > imageLimits.errorBytes ? imageLimits.errorBytes : imageLimits.warnBytes)}.`,
    })
  const largest = Math.max(image.width ?? 0, image.height ?? 0)
  if (format !== 'svg' && largest > imageLimits.maxDimension)
    out.push({
      path,
      rule: 'dimensions',
      severity: 'warning',
      message: `${image.width ?? '?'} × ${image.height ?? '?'} px is larger than ${imageLimits.maxDimension} px; scale it down or ship sized variants.`,
    })
  const ratio = webpRatios[format]
  if (ratio !== undefined && bytes >= imageLimits.legacyMinBytes) {
    const saving = Math.round(bytes * (1 - ratio))
    if (worthSaving(bytes, saving))
      out.push({
        path,
        rule: 'legacy-format',
        severity: 'info',
        message: `${format.toUpperCase()} as WebP would save about ${kb(saving)}.`,
        suggestedFormat: 'webp',
        estimatedSaving: saving,
      })
  }
  if (image.vectorLike && rasterFormats.has(format))
    out.push({
      path,
      rule: 'could-be-svg',
      severity: 'info',
      message: 'Flat artwork usually draws sharper and smaller as SVG.',
      suggestedFormat: 'svg',
    })
  return out
}

/**
 * Static recommendations for changed images: above the size limits, larger than the dimension
 * limit, a legacy format a WebP would shrink (saving estimated from fixed ratios, at least 5% and
 * 1 kB), or flat artwork that could be SVG. Deterministic, reads no files and runs no encoder;
 * results keep the input order, then the order of the rules above.
 */
export function recommendImageOptimizations(
  images: readonly ChangedImage[],
): ImageRecommendation[] {
  return images.flatMap(recommendOne)
}
