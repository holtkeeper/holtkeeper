/** What the header of an image file says. */
export interface ImageInfo {
  /** `png`, `gif`, `jpeg`, `webp` or `bmp`. */
  format: string
  width: number
  height: number
  /** Indexed colour (PNG colour type 3, every GIF). */
  palette: boolean
}

/** Most bytes `imageInfo` looks at. */
export const IMAGE_HEADER_BYTES = 64 * 1024

const ascii = (bytes: Uint8Array, at: number, text: string) => {
  for (let index = 0; index < text.length; index++)
    if (bytes[at + index] !== text.charCodeAt(index)) return false
  return true
}

const valid = (info: ImageInfo): ImageInfo | undefined =>
  info.width > 0 && info.height > 0 ? info : undefined

function png(view: DataView, bytes: Uint8Array): ImageInfo | undefined {
  if (bytes.length < 26 || !ascii(bytes, 12, 'IHDR')) return undefined
  return valid({
    format: 'png',
    width: view.getUint32(16),
    height: view.getUint32(20),
    palette: bytes[25] === 3,
  })
}

function jpeg(view: DataView, bytes: Uint8Array): ImageInfo | undefined {
  let at = 2
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined
    const marker = bytes[at + 1] ?? 0
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2
      continue
    }
    const length = view.getUint16(at + 2)
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (frame)
      return valid({
        format: 'jpeg',
        width: view.getUint16(at + 7),
        height: view.getUint16(at + 5),
        palette: false,
      })
    if (length < 2) return undefined
    at += 2 + length
  }
  return undefined
}

function webp(view: DataView, bytes: Uint8Array): ImageInfo | undefined {
  const base = { format: 'webp', palette: false }
  if (ascii(bytes, 12, 'VP8 ') && bytes.length >= 30)
    return valid({
      ...base,
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    })
  if (ascii(bytes, 12, 'VP8L') && bytes.length >= 25 && bytes[20] === 0x2f) {
    const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = bytes.subarray(21, 25)
    return valid({
      ...base,
      width: 1 + (((b1 & 0x3f) << 8) | b0),
      height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
    })
  }
  if (ascii(bytes, 12, 'VP8X') && bytes.length >= 30) {
    const u24 = (at: number) =>
      (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16)
    return valid({ ...base, width: 1 + u24(24), height: 1 + u24(27) })
  }
  return undefined
}

/**
 * Format, size and palette of a PNG, GIF, JPEG, WebP or BMP file from its first
 * `IMAGE_HEADER_BYTES` bytes; `undefined` for anything else, a truncated or a broken header.
 * Never throws.
 */
export function imageInfo(input: Uint8Array): ImageInfo | undefined {
  try {
    const bytes = input.subarray(0, IMAGE_HEADER_BYTES)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG\r\n\x1a\n'))
      return png(view, bytes)
    if (bytes.length >= 10 && (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')))
      return valid({
        format: 'gif',
        width: view.getUint16(6, true),
        height: view.getUint16(8, true),
        palette: true,
      })
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(view, bytes)
    if (bytes.length >= 16 && ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP'))
      return webp(view, bytes)
    if (bytes.length >= 26 && ascii(bytes, 0, 'BM'))
      return valid({
        format: 'bmp',
        width: Math.abs(view.getInt32(18, true)),
        height: Math.abs(view.getInt32(22, true)),
        palette: false,
      })
    return undefined
  } catch {
    return undefined
  }
}
