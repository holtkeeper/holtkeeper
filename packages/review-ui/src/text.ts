/** Weights {@link textWidth} has advance widths for. */
export type Weight = 400 | 500 | 600 | 700

/**
 * Font stack of every badge label. An SVG shown through `<img>` cannot load web fonts, so GitLab
 * users see their system UI font: San Francisco, Segoe UI, Roboto or Helvetica/Arial.
 */
export const BADGE_FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans',sans-serif`

/** Font stack of monospaced badge texts (versions, elapsed time). */
export const BADGE_MONO_FONT = `ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace`

// Thousandths of an em: per character the widest of San Francisco and Arial at 11–13 px (CoreText
// advances), which leaves a margin of a few percent over either. Arial has no 500, so browsers draw
// 500 as 400 and 600 as 700.
const CHARS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~·•…—–›‹×−✓→’“”'

const ADVANCES: Record<Weight, readonly number[]> = {
  400: [
    288, 317, 484, 636, 636, 932, 718, 303, 388, 388, 478, 636, 303, 478, 303, 311, 636, 557, 610,
    633, 650, 625, 643, 576, 645, 643, 303, 303, 636, 636, 636, 557, 1016, 680, 667, 723, 733, 667,
    611, 778, 749, 278, 544, 667, 574, 880, 749, 778, 667, 778, 723, 667, 640, 744, 680, 974, 685,
    667, 668, 388, 311, 388, 636, 590, 506, 558, 621, 566, 621, 578, 368, 616, 595, 253, 253, 549,
    259, 876, 590, 597, 617, 616, 387, 530, 370, 590, 548, 781, 531, 549, 545, 388, 265, 388, 636,
    334, 478, 1000, 1000, 590, 452, 452, 636, 636, 873, 1000, 303, 465, 465,
  ],
  500: [
    279, 334, 517, 651, 651, 972, 730, 322, 405, 405, 483, 651, 322, 483, 322, 322, 656, 557, 624,
    649, 666, 641, 660, 589, 665, 660, 322, 322, 651, 651, 651, 557, 1016, 702, 677, 731, 741, 667,
    611, 778, 764, 293, 568, 684, 584, 892, 758, 783, 667, 783, 723, 667, 650, 752, 698, 989, 704,
    681, 673, 405, 322, 405, 651, 606, 506, 572, 634, 576, 634, 588, 385, 629, 611, 268, 268, 571,
    275, 899, 606, 608, 630, 630, 407, 546, 388, 606, 563, 807, 551, 569, 555, 405, 280, 405, 651,
    334, 483, 1000, 1000, 606, 456, 456, 651, 651, 889, 1000, 322, 500, 500,
  ],
  600: [
    278, 346, 542, 663, 663, 1002, 739, 335, 418, 418, 486, 663, 335, 486, 335, 330, 671, 557, 635,
    660, 677, 653, 673, 598, 680, 673, 335, 335, 663, 663, 663, 611, 976, 723, 723, 738, 746, 667,
    611, 778, 775, 306, 584, 723, 611, 901, 765, 787, 667, 787, 723, 668, 657, 758, 710, 1000, 717,
    695, 677, 418, 330, 418, 663, 618, 506, 582, 644, 584, 644, 596, 397, 638, 622, 279, 278, 586,
    286, 916, 618, 615, 640, 640, 422, 557, 401, 618, 574, 827, 566, 584, 563, 418, 291, 418, 663,
    335, 486, 1000, 1000, 618, 459, 459, 663, 663, 901, 1000, 335, 525, 525,
  ],
  700: [
    278, 363, 575, 678, 678, 1042, 751, 354, 435, 435, 491, 678, 354, 491, 354, 341, 691, 557, 649,
    675, 693, 670, 690, 611, 700, 690, 354, 354, 678, 678, 678, 611, 976, 739, 723, 748, 754, 667,
    611, 778, 790, 325, 607, 723, 611, 913, 774, 793, 680, 793, 723, 681, 667, 767, 728, 1016, 736,
    714, 682, 435, 341, 435, 678, 634, 506, 596, 658, 594, 658, 607, 414, 652, 638, 293, 293, 608,
    301, 938, 634, 626, 653, 654, 441, 573, 419, 634, 589, 854, 587, 604, 573, 435, 306, 435, 678,
    354, 491, 1000, 1000, 634, 463, 463, 678, 678, 917, 1000, 354, 560, 560,
  ],
}

const MONO_ADVANCE = 0.61

const isWide = (code: number) =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe4f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  code >= 0x1f300

// Cyrillic letters (U+0400–U+04FF) measure as the Latin letter of the same or a slightly larger
// width in the same weight: close to San Francisco and Arial, never narrower.
const CYRILLIC_UPPER = 'EEDFECIIJWWHKIUDABBFDEWBNNKNMHOHPCTYOXHUWWDMBCWR'
const CYRILLIC_LOWER = 'aoncoemcuuknwnonpcnymxdummomoemu'
const CYRILLIC_EXTRA: Record<string, string> = {
  ё: 'e',
  ђ: 'h',
  ѓ: 'r',
  є: 'e',
  ѕ: 's',
  і: 'i',
  ї: 'i',
  ј: 'j',
  љ: 'm',
  њ: 'm',
  ћ: 'h',
  ќ: 'k',
  ў: 'y',
  џ: 'u',
  ґ: 'r',
  Ґ: 'F',
}

const cyrillicTwin = (char: string): string | undefined => {
  const code = char.codePointAt(0) ?? 0
  if (code < 0x400 || code > 0x4ff) return undefined
  if (code <= 0x40f) return CYRILLIC_UPPER[code - 0x400]
  if (code <= 0x42f) return CYRILLIC_UPPER[code - 0x410 + 16]
  if (code <= 0x44f) return CYRILLIC_LOWER[code - 0x430]
  return CYRILLIC_EXTRA[char] ?? (code % 2 === 0 ? 'W' : 'm')
}

const advanceOf = (char: string, table: readonly number[]): number => {
  const at = CHARS.indexOf(cyrillicTwin(char) ?? char)
  if (at >= 0) return (table[at] ?? 0) / 1000
  const base = char.normalize('NFD')[0] ?? ''
  const baseAt = base && base !== char ? CHARS.indexOf(base) : -1
  if (baseAt >= 0) return (table[baseAt] ?? 0) / 1000
  const code = char.codePointAt(0) ?? 0
  return isWide(code) ? 1 : code > 0x7f ? 0.68 : 0.62
}

/** Font face {@link textWidth} measures for. */
export interface TextStyle {
  size: number
  weight?: Weight
  mono?: boolean
}

/**
 * Rendered width in pixels of `text` in {@link BADGE_FONT} (or {@link BADGE_MONO_FONT}), rounded
 * up to a tenth of a pixel. For Latin text it is at least the width San Francisco and Arial give
 * and only a few percent wider than the wider of them, so a box sized from it hugs its label without
 * clipping it. Cyrillic letters measure like the Latin letter of the same width; other scripts get a
 generous estimate. The width only grows as characters are added.
 */
export function textWidth(text: string, style: TextStyle): number {
  const table = ADVANCES[style.weight ?? 400]
  let em = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    em += style.mono ? (isWide(code) ? 2 * MONO_ADVANCE : MONO_ADVANCE) : advanceOf(char, table)
  }
  return Math.ceil(em * style.size * 10) / 10
}

/** A piece of text in one face, for {@link wrapRuns}. */
export interface TextRun {
  text: string
  weight?: Weight
  mono?: boolean
}

/** One wrapped line of {@link wrapRuns}: its runs and their measured width. */
export interface RunLine {
  runs: TextRun[]
  width: number
}

const runStyle = (run: TextRun, size: number): TextStyle => ({
  size,
  ...(run.weight && { weight: run.weight }),
  ...(run.mono && { mono: true }),
})

/**
 * `runs` broken into lines no wider than `maxWidth` at font `size`, measured with
 * {@link textWidth}: breaks fall between words (runs keep their face across lines, a space at a
 * break is dropped), and a word wider than a whole line is cut between characters. Every character
 * but the dropped spaces appears once, in order.
 */
export function wrapRuns(runs: readonly TextRun[], maxWidth: number, size: number): RunLine[] {
  const lines: RunLine[] = []
  let line: TextRun[] = []
  let width = 0
  const push = (piece: TextRun) => {
    const last = line.at(-1)
    if (last && last.weight === piece.weight && last.mono === piece.mono) last.text += piece.text
    else line.push({ ...piece })
    width += textWidth(piece.text, runStyle(piece, size))
  }
  const breakLine = () => {
    const last = line.at(-1)
    if (last) {
      const trimmed = last.text.replace(/ +$/, '')
      width -= textWidth(last.text, runStyle(last, size)) - textWidth(trimmed, runStyle(last, size))
      last.text = trimmed
      if (!trimmed) line.pop()
    }
    if (line.length) lines.push({ runs: line, width: Math.max(0, width) })
    line = []
    width = 0
  }
  for (const run of runs) {
    for (const word of run.text.split(/(?<= )/)) {
      if (!word) continue
      const piece = { ...run, text: word }
      const wordWidth = textWidth(word.trimEnd(), runStyle(piece, size))
      if (width > 0 && width + wordWidth > maxWidth) breakLine()
      if (wordWidth <= maxWidth || width > 0) {
        if (width === 0) piece.text = piece.text.replace(/^ +/, '')
        if (piece.text) push(piece)
        continue
      }
      let chunk = ''
      for (const char of word) {
        if (chunk && textWidth(chunk + char, runStyle(piece, size)) > maxWidth) {
          push({ ...run, text: chunk })
          breakLine()
          chunk = ''
        }
        chunk += char
      }
      if (chunk) push({ ...run, text: chunk })
    }
  }
  breakLine()
  return lines
}

/** `text` in one face broken into lines no wider than `maxWidth`, as {@link wrapRuns} does. */
export function wrapText(text: string, maxWidth: number, style: TextStyle): string[] {
  return wrapRuns(
    [{ text, ...(style.weight && { weight: style.weight }), ...(style.mono && { mono: true }) }],
    maxWidth,
    style.size,
  ).map((line) => line.runs.map((run) => run.text).join(''))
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
