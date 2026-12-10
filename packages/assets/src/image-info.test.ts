import { describe, expect, test } from 'bun:test'

import { imageInfo } from './image-info.ts'

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === 'string'
        ? Array.from({ length: part.length }, (_, i) => part.charCodeAt(i))
        : part,
    ),
  )

const be32 = (value: number) => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
]
const le16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff]
const le24 = (value: number) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff]
const le32 = (value: number) => [...le16(value & 0xffff), ...le16(value >>> 16)]

const zeros = (length: number) => Array.from({ length }, () => 0)

const png = (colorType: number) =>
  bytes([0x89], 'PNG\r\n\x1a\n', be32(13), 'IHDR', be32(640), be32(480), [8, colorType, 0, 0, 0])

describe('imageInfo', () => {
  test('PNG reads IHDR and the palette colour type', () => {
    expect(imageInfo(png(6))).toEqual({ format: 'png', width: 640, height: 480, palette: false })
    expect(imageInfo(png(3))?.palette).toBe(true)
  })

  test('GIF', () => {
    expect(imageInfo(bytes('GIF89a', le16(32), le16(16), [0, 0, 0]))).toEqual({
      format: 'gif',
      width: 32,
      height: 16,
      palette: true,
    })
  })

  test('JPEG skips segments until a frame header', () => {
    const app0 = [0xff, 0xe0, 0, 16, ...zeros(14)]
    const sof2 = [0xff, 0xc2, 0, 17, 8, 0x04, 0x38, 0x07, 0x80, 3, ...zeros(9)]
    expect(imageInfo(bytes([0xff, 0xd8], app0, sof2))).toEqual({
      format: 'jpeg',
      width: 1920,
      height: 1080,
      palette: false,
    })
  })

  test('WebP lossy, lossless and extended', () => {
    const riff = (chunk: string, body: number[]) => bytes('RIFF', le32(100), 'WEBP', chunk, body)
    const vp8 = riff('VP8 ', [...le32(50), 0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(300), ...le16(200)])
    expect(imageInfo(vp8)).toMatchObject({ format: 'webp', width: 300, height: 200 })
    const w = 99
    const h = 49
    const vp8l = riff('VP8L', [
      ...le32(50),
      0x2f,
      w & 0xff,
      ((w >> 8) & 0x3f) | ((h & 0x3) << 6),
      (h >> 2) & 0xff,
      (h >> 10) & 0x0f,
    ])
    expect(imageInfo(vp8l)).toMatchObject({ width: 100, height: 50 })
    const vp8x = riff('VP8X', [...le32(10), 0, 0, 0, 0, ...le24(3999), ...le24(2999)])
    expect(imageInfo(vp8x)).toMatchObject({ width: 4000, height: 3000 })
  })

  test('BMP with a top-down height', () => {
    expect(imageInfo(bytes('BM', zeros(16), le32(12), le32(-8 >>> 0)))).toEqual({
      format: 'bmp',
      width: 12,
      height: 8,
      palette: false,
    })
  })

  test('unknown, truncated and broken files give nothing', () => {
    expect(imageInfo(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined()
    expect(imageInfo(bytes([0x89], 'PNG\r\n\x1a\n', be32(13)))).toBeUndefined()
    expect(imageInfo(bytes([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeUndefined()
    expect(imageInfo(new Uint8Array())).toBeUndefined()
  })
})
