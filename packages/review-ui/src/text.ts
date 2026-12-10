const WIDTHS: Record<string, number> = {}

const assign = (chars: string, width: number) => {
  for (const c of chars) WIDTHS[c] = width
}

assign(' ', 0.28)
assign("il|!.,:;'`", 0.27)
assign('Ijf', 0.3)
assign('tr()[]{}', 0.37)
assign('"-', 0.4)
assign('sczJ*', 0.5)
assign('aekxyv?/\\', 0.55)
assign('bdghnopqu_', 0.58)
assign('0123456789$#', 0.62)
assign('+=<>~^', 0.62)
assign('FLTEPSZ', 0.6)
assign('ABCKRVXY', 0.66)
assign('DGHNOQU&', 0.73)
assign('w', 0.78)
assign('m%@', 0.86)
assign('MW', 0.92)
assign('·•', 0.3)
assign('…', 0.8)
assign('—', 1)
assign('–', 0.55)
assign('›‹', 0.35)
assign('×', 0.55)
assign('−', 0.62)

const WEIGHT_FACTOR: Record<number, number> = { 400: 1, 500: 1.03, 600: 1.06, 700: 1.09 }

const isWide = (code: number) =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe4f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  code >= 0x1f300

/** Font face {@link textWidth} estimates for. */
export interface TextStyle {
  size: number
  weight?: 400 | 500 | 600 | 700
  mono?: boolean
}

/**
 * Estimated rendered width in pixels of `text` in an Inter-like font (or a monospace one), rounded
 * up to a tenth of a pixel. Errs on the wide side so boxes sized from it do not clip their text;
 * the estimate only grows as characters are added.
 */
export function textWidth(text: string, style: TextStyle): number {
  let em = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (style.mono) em += isWide(code) ? 1.2 : 0.6
    else em += WIDTHS[char] ?? (isWide(code) ? 1 : code > 0x7f ? 0.68 : 0.62)
  }
  const factor = style.mono ? 1 : (WEIGHT_FACTOR[style.weight ?? 400] ?? 1)
  return Math.ceil(em * style.size * factor * 10) / 10
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}

const isXmlChar = (code: number) =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  code >= 0x10000

/** Escapes text for XML content and attribute values, dropping characters XML 1.0 forbids. */
export function escapeXml(text: string): string {
  return Array.from(text)
    .filter((c) => isXmlChar(c.codePointAt(0) ?? 0))
    .join('')
    .replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c)
}
