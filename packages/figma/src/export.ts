import sharp from 'sharp'
import { optimize } from 'svgo'

export type RasterFormat = 'webp' | 'avif' | 'png'
export type ExportFormat = 'svg' | 'png' | 'webp' | 'avif' | 'original'

export type ParsedExportSize =
  | { kind: 'scale'; scale: number; label: string }
  | { kind: 'width'; width: number; label: string }
  | { kind: 'height'; height: number; label: string }
  | { kind: 'box'; width: number; height: number; label: string }

export interface SvgOptimizationResult {
  svg: string
  originalBytes: number
  optimizedBytes: number
  savedPercent: number
  hasEmbeddedRaster: boolean
  rasterSuggestion?: string
}

export interface RasterTransformResult {
  bytes: Uint8Array
  mimeType: string
  extension: string
  width?: number
  height?: number
  hasAlpha?: boolean
  originalBytes: number
  outputBytes: number
}

export interface RasterMetadata {
  format?: string
  width?: number
  height?: number
  hasAlpha?: boolean
}

const MIN_SCALE = 0.5
const MAX_SCALE = 4
const MIN_DIMENSION = 1
const MAX_DIMENSION = 4096
const LARGE_SVG_BYTES = 50 * 1024

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
}

export function extensionForMime(mimeType: string | undefined): string {
  if (!mimeType) return 'bin'
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  return MIME_TO_EXT[normalized] ?? 'bin'
}

function assertDimension(value: number, raw: string): number {
  if (!Number.isInteger(value) || value < MIN_DIMENSION || value > MAX_DIMENSION) {
    throw new Error(
      `Invalid export size "${raw}": pixel dimensions must be whole numbers between ${MIN_DIMENSION} and ${MAX_DIMENSION}.`,
    )
  }
  return value
}

export function parseExportSize(raw?: string, fallbackScale = 2): ParsedExportSize {
  if (!raw || !raw.trim()) {
    const scale = Math.max(MIN_SCALE, Math.min(fallbackScale, MAX_SCALE))
    return { kind: 'scale', scale, label: `${scale}x` }
  }
  const trimmed = raw.trim().toLowerCase()

  const scaleMatch = /^(\d+(?:\.\d+)?)x$/.exec(trimmed)
  if (scaleMatch) {
    const scale = Number.parseFloat(scaleMatch[1]!)
    if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) {
      throw new Error(
        `Invalid export size "${raw}": scale must be between ${MIN_SCALE}x and ${MAX_SCALE}x.`,
      )
    }
    return { kind: 'scale', scale, label: `${scale}x` }
  }

  const widthMatch = /^(\d+)w$/.exec(trimmed)
  if (widthMatch) {
    const width = assertDimension(Number.parseInt(widthMatch[1]!, 10), raw)
    return { kind: 'width', width, label: `${width}w` }
  }

  const heightMatch = /^(\d+)h$/.exec(trimmed)
  if (heightMatch) {
    const height = assertDimension(Number.parseInt(heightMatch[1]!, 10), raw)
    return { kind: 'height', height, label: `${height}h` }
  }

  const boxMatch = /^(\d+)x(\d+)$/.exec(trimmed)
  if (boxMatch) {
    const width = assertDimension(Number.parseInt(boxMatch[1]!, 10), raw)
    const height = assertDimension(Number.parseInt(boxMatch[2]!, 10), raw)
    return { kind: 'box', width, height, label: `${width}x${height}` }
  }

  throw new Error(
    `Invalid export size "${raw}". Use a scale ("1x", "2x", "3x", "4x"), width ("800w"), height ("512h"), or bounding box ("512x512").`,
  )
}

export function optimalFigmaScale(
  size: ParsedExportSize,
  nodeBounds?: { width: number; height: number },
): number {
  if (size.kind === 'scale') return size.scale
  if (!nodeBounds || nodeBounds.width <= 0 || nodeBounds.height <= 0) return 2
  let needed = 2
  if (size.kind === 'width') {
    needed = size.width / nodeBounds.width
  } else if (size.kind === 'height') {
    needed = size.height / nodeBounds.height
  } else {
    needed = Math.min(size.width / nodeBounds.width, size.height / nodeBounds.height)
  }
  const rounded = Math.ceil(needed * 2) / 2
  return Math.max(1, Math.min(MAX_SCALE, rounded))
}

export function optimizeFigmaSvg(svg: string): SvgOptimizationResult {
  const originalBytes = Buffer.byteLength(svg, 'utf8')
  let optimized = svg
  try {
    const out = optimize(svg, {
      multipass: true,
      plugins: [{ name: 'preset-default' }, 'removeDimensions'],
    })
    if (out.data) optimized = out.data
  } catch {
    optimized = svg
  }
  const optimizedBytes = Buffer.byteLength(optimized, 'utf8')
  const savedPercent =
    originalBytes > 0
      ? Math.max(0, Math.round(((originalBytes - optimizedBytes) / originalBytes) * 100))
      : 0
  const hasEmbeddedRaster = /<image\b/i.test(optimized) || /data:image\//i.test(optimized)
  const rasterSuggestion = hasEmbeddedRaster
    ? 'This SVG embeds raster image data (<image>). Prefer exporting as webp/avif/png or original image fill.'
    : optimizedBytes > LARGE_SVG_BYTES
      ? `Optimized SVG is ${Math.round(optimizedBytes / 1024)} KB (>50 KB). Consider exporting as webp/avif/png for smaller delivery.`
      : undefined

  return {
    svg: optimized,
    originalBytes,
    optimizedBytes,
    savedPercent,
    hasEmbeddedRaster,
    ...(rasterSuggestion ? { rasterSuggestion } : {}),
  }
}

export async function inspectRasterMetadata(input: Uint8Array): Promise<RasterMetadata> {
  try {
    const meta = await sharp(input).metadata()
    return {
      ...(meta.format ? { format: meta.format } : {}),
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.hasAlpha !== undefined ? { hasAlpha: meta.hasAlpha } : {}),
    }
  } catch {
    return {}
  }
}

export async function transformRasterImage(
  input: Uint8Array,
  options: { format: RasterFormat; size: ParsedExportSize; quality?: number },
): Promise<RasterTransformResult> {
  const originalBytes = input.byteLength
  let pipeline = sharp(input)
  const { size } = options

  if (size.kind === 'width') {
    pipeline = pipeline.resize({ width: size.width, withoutEnlargement: true })
  } else if (size.kind === 'height') {
    pipeline = pipeline.resize({ height: size.height, withoutEnlargement: true })
  } else if (size.kind === 'box') {
    pipeline = pipeline.resize({
      width: size.width,
      height: size.height,
      fit: 'inside',
      withoutEnlargement: true,
    })
  }

  let mimeType: string
  let extension: string
  if (options.format === 'webp') {
    const quality = Math.max(1, Math.min(100, options.quality ?? 82))
    pipeline = pipeline.webp({ quality, effort: 4 })
    mimeType = 'image/webp'
    extension = 'webp'
  } else if (options.format === 'avif') {
    const quality = Math.max(1, Math.min(100, options.quality ?? 60))
    pipeline = pipeline.avif({ quality, effort: 4 })
    mimeType = 'image/avif'
    extension = 'avif'
  } else {
    pipeline = pipeline.png({ compressionLevel: 9 })
    mimeType = 'image/png'
    extension = 'png'
  }

  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true })
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return {
    bytes,
    mimeType,
    extension,
    width: info.width,
    height: info.height,
    hasAlpha: info.channels === 4 || info.channels === 2,
    originalBytes,
    outputBytes: bytes.byteLength,
  }
}
