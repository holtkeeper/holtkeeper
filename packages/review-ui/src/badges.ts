import {
  BADGE_FONT,
  BADGE_MONO_FONT,
  type TextRun,
  escapeXml,
  textWidth,
  wrapRuns,
  wrapText,
} from './text.ts'

/** Icons {@link buttonBadge} can draw. */
export const BUTTON_ICONS = [
  'edit-file',
  'settings',
  'user',
  'pulse',
  'play',
  'stop',
  'dismiss',
  'list-check',
  'image-settings',
  'plus',
  'doc',
  'tag',
  'check',
  'undo',
  'shield-check',
  'link',
  'sparkle',
  'warning',
  'eye-off',
  'power',
] as const

/** One of {@link BUTTON_ICONS}. */
export type ButtonIcon = (typeof BUTTON_ICONS)[number]

/**
 * Color scheme of a button: neutral, amber call to action, red for destructive actions, a calm
 * blue tint (`soft`) that stands out without alarming, violet for the MCP and auto-approve
 * suggestions, the green and gray state chips (`success`, `muted`) and a soft red tint (`off`) for
 * a switch that is off and turns back on when clicked.
 */
export type ButtonTone =
  | 'default'
  | 'accent'
  | 'danger'
  | 'soft'
  | 'violet'
  | 'success'
  | 'muted'
  | 'off'

const ICON_PATHS: Record<ButtonIcon, string> = {
  'edit-file':
    '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M9 14h6M9 17h4"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  stop: '<circle cx="12" cy="12" r="9"/><path d="M9 9h6v6H9z"/>',
  dismiss: '<circle cx="12" cy="12" r="9"/><path d="M8 8l8 8M16 8l-8 8"/>',
  'list-check': '<path d="M3 6h14M3 12h10M3 18h7"/><path d="M15 17l2.5 2.5L22 14.5"/>',
  'image-settings': '<path d="M4 6h16M4 12h10M4 18h6"/><circle cx="18" cy="16" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  doc: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  'shield-check': '<path d="M12 3l7 3v6c0 4-3 7.5-7 9-4-1.5-7-5-7-9V6z"/><path d="m9 12 2 2 4-4"/>',
  link: '<path d="M9 7H6a4 4 0 0 0 0 8h3M15 7h3a4 4 0 0 1 0 8h-3M8 11h8"/>',
  sparkle:
    '<path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/>',
  warning: '<path d="M12 3 2 21h20z"/><path d="M12 10v5M12 18h.01"/>',
  'eye-off':
    '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.6 3.2M6.6 6.6C4.2 8.2 3 12 3 12s4 6 9 6a8.8 8.8 0 0 0 4.4-1.2"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>',
}

type Rule = readonly [selector: string, light: string, dark: string]

const style = (rules: readonly Rule[]) => {
  const light = rules.map(([s, l]) => `${s}{${l}}`).join('')
  const dark = rules.map(([s, , d]) => `${s}{${d}}`).join('')
  return `<style>${light}@media (prefers-color-scheme: dark){${dark}}</style>`
}

const num = (n: number) => String(Math.round(n * 10) / 10)

const svg = (
  width: number,
  height: number,
  label: string,
  rules: readonly Rule[],
  body: string,
) => {
  const w = num(width)
  const text = escapeXml(label)
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${text}" width="${w}" height="${height}" viewBox="0 0 ${w} ${height}"><title>${text}</title>${style(rules)}${body}</svg>`
}

const rect = (width: number, height: number, radius: number, cls: string) =>
  `<rect class="${cls}" x=".5" y=".5" width="${num(width - 1)}" height="${height - 1}" rx="${radius}"/>`

const text = (
  x: number,
  y: number,
  value: string,
  cls: string,
  size: number,
  options: { weight?: number; mono?: boolean; anchor?: 'middle' | 'end' } = {},
) => {
  const weight = options.weight && options.weight !== 400 ? ` font-weight="${options.weight}"` : ''
  const anchor = options.anchor ? ` text-anchor="${options.anchor}"` : ''
  return `<text class="${cls}" x="${num(x)}" y="${y}" font-family="${options.mono ? BADGE_MONO_FONT : BADGE_FONT}" font-size="${size}"${weight}${anchor}>${escapeXml(value)}</text>`
}

const icon = (name: ButtonIcon, x: number, y: number, size: number, cls: string) =>
  `<g class="${cls}" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" transform="translate(${x} ${y}) scale(${(size / 24).toFixed(4)})">${ICON_PATHS[name]}</g>`

const TONES: Record<ButtonTone, readonly Rule[]> = {
  default: [
    ['.bg', 'fill:#ffffff;stroke:#d6d6dc', 'fill:#1d1d22;stroke:#3a3a42'],
    ['.fg', 'fill:#2b2b31', 'fill:#ededef'],
    ['.ic', 'stroke:#2b2b31', 'stroke:#ededef'],
  ],
  accent: [
    ['.bg', 'fill:#fdf3e3;stroke:#e7c48a', 'fill:#2a2318;stroke:#7a5a2a'],
    ['.fg', 'fill:#8a5300', 'fill:#f5c27a'],
    ['.ic', 'stroke:#8a5300', 'stroke:#f5c27a'],
  ],
  danger: [
    ['.bg', 'fill:#fdeeed;stroke:#eaa9a5', 'fill:#2a1718;stroke:#7a3532'],
    ['.fg', 'fill:#a32a22', 'fill:#f59e99'],
    ['.ic', 'stroke:#a32a22', 'stroke:#f59e99'],
  ],
  soft: [
    ['.bg', 'fill:#eef2fb;stroke:#b8c6e6', 'fill:#1b2233;stroke:#3b4f7a'],
    ['.fg', 'fill:#34548a', 'fill:#b3c7ef'],
    ['.ic', 'stroke:#34548a', 'stroke:#b3c7ef'],
  ],
  violet: [
    ['.bg', 'fill:#f6f4ff;stroke:#b9adf0', 'fill:#1f1b33;stroke:#5d50a8'],
    ['.fg', 'fill:#4b37b8', 'fill:#cfc6ff'],
    ['.ic', 'stroke:#4b37b8', 'stroke:#cfc6ff'],
  ],
  success: [
    ['.bg', 'fill:#ecf8f1;stroke:#9fd8b9', 'fill:#16241d;stroke:#2c6b4c'],
    ['.fg', 'fill:#146c43', 'fill:#7fe0b2'],
    ['.ic', 'stroke:#146c43', 'stroke:#7fe0b2'],
  ],
  muted: [
    ['.bg', 'fill:#f4f4f6;stroke:#d6d6dc', 'fill:#1d1d22;stroke:#3a3a42'],
    ['.fg', 'fill:#45454d', 'fill:#c2c2c8'],
    ['.ic', 'stroke:#45454d', 'stroke:#c2c2c8'],
  ],
  off: [
    ['.bg', 'fill:#fdf5f4;stroke:#efc4c0', 'fill:#241a1b;stroke:#633836'],
    ['.fg', 'fill:#a3362c', 'fill:#f2aca6'],
    ['.ic', 'stroke:#a3362c', 'stroke:#f2aca6'],
  ],
}

/**
 * Width of the panel images (counter cards, step row, cards): narrower than a merge request
 * note's text column with the sidebar open, so GitLab rarely scales them down.
 */
export const PANEL_WIDTH = 640

/** A mid gray that reads on white and on GitLab's dark comment background alike. */
const CAPTION_RULES: readonly Rule[] = [['.ct', 'fill:#7b7b84', 'fill:#8f8f98']]

const BUTTON_HEIGHT = 28
const BUTTON_RADIUS = 7
const BUTTON_SIZE = 12.5
const BUTTON_PADDING = 11
const BUTTON_ICON = 14
const BUTTON_ICON_GAP = 7
const BUTTON_TEXT_X = BUTTON_PADDING + BUTTON_ICON + BUTTON_ICON_GAP
const PILL_GAP = 8
const PILL_END = 8

/** Geometry every button shares, exposed for layout checks. */
export const BUTTON_GEOMETRY = {
  height: BUTTON_HEIGHT,
  radius: BUTTON_RADIUS,
  padding: BUTTON_PADDING,
  icon: BUTTON_ICON,
  iconGap: BUTTON_ICON_GAP,
  textX: BUTTON_TEXT_X,
  fontSize: BUTTON_SIZE,
} as const

const buttonIcon = (name: ButtonIcon) =>
  icon(name, BUTTON_PADDING, (BUTTON_HEIGHT - BUTTON_ICON) / 2, BUTTON_ICON, 'ic')

const buttonLabel = (label: string) =>
  text(BUTTON_TEXT_X, 18, label, 'fg', BUTTON_SIZE, { weight: 500 })

const labelWidth = (label: string) => textWidth(label, { size: BUTTON_SIZE, weight: 500 })

/** Width of the {@link buttonBadge} with `label`: padding, icon, gap, label, padding. */
export const buttonWidth = (label: string) =>
  Math.ceil(BUTTON_TEXT_X + labelWidth(label) + BUTTON_PADDING)

/** Input of {@link buttonBadge}. */
export interface ButtonBadge {
  label: string
  icon: ButtonIcon
  tone?: ButtonTone
}

/**
 * A 28 px tall button with an icon and a label, as a standalone SVG document. Every button has the
 * same height, corner radius, 11 px side padding and 7 px gap between the 14 px icon and the label
 * ({@link BUTTON_GEOMETRY}); its width is {@link buttonWidth}, so the box hugs the label.
 * `aria-label` and `<title>` repeat it. Light and dark palettes follow `prefers-color-scheme`.
 * The same input always gives the same string.
 */
export function buttonBadge(input: ButtonBadge): string {
  const width = buttonWidth(input.label)
  const body =
    rect(width, BUTTON_HEIGHT, BUTTON_RADIUS, 'bg') +
    buttonIcon(input.icon) +
    buttonLabel(input.label)
  return svg(width, BUTTON_HEIGHT, input.label, TONES[input.tone ?? 'default'], body)
}

/** Input of {@link hintButtonBadge}: a button and the hint that explains it. */
export interface HintButtonBadge extends ButtonBadge {
  hint: string
  /** Widest the image may be; the hint wraps to fit. Default 420, for diff threads. */
  maxWidth?: number
}

const HINT_SIZE = 12
const HINT_LINE = 16
const HINT_GAP = 10

/**
 * A {@link buttonBadge} with its hint beside it as plain dim text (no box, so it never reads as a
 * second control), both vertically centered, as one standalone SVG document; the hint wraps (with
 * {@link textWidth}) to keep the image within `maxWidth`. Kept for notes posted by older versions:
 * new notes put the hint under the button as text, outside the button's link. `aria-label` and
 * `<title>` read "label: hint".
 */
export function hintButtonBadge(input: HintButtonBadge): string {
  const button = buttonWidth(input.label)
  const maxWidth = input.maxWidth ?? 420
  const textX = button + HINT_GAP
  const textMax = Math.max(80, maxWidth - textX)
  const lines = wrapRuns([{ text: input.hint }], textMax, HINT_SIZE)
  const textWidest = Math.max(0, ...lines.map((line) => line.width))
  const height = Math.max(BUTTON_HEIGHT, lines.length * HINT_LINE + 4)
  const buttonY = (height - BUTTON_HEIGHT) / 2
  const width = Math.ceil(textX + textWidest + 2)
  const firstBaseline = (height - lines.length * HINT_LINE) / 2 + 12
  const body =
    `<g transform="translate(0 ${num(buttonY)})">${rect(button, BUTTON_HEIGHT, BUTTON_RADIUS, 'bg')}${buttonIcon(input.icon)}${buttonLabel(input.label)}</g>` +
    lines
      .map((line, index) =>
        text(
          textX,
          firstBaseline + index * HINT_LINE,
          line.runs.map((run) => run.text).join(''),
          'ct',
          HINT_SIZE,
        ),
      )
      .join('')
  return svg(
    width,
    height,
    `${input.label}: ${input.hint}`,
    [...TONES[input.tone ?? 'default'], ...CAPTION_RULES],
    body,
  )
}

/** Color schemes of {@link chipBadge}. */
export type ChipTone = 'neutral' | 'red' | 'amber' | 'green' | 'violet' | 'blue' | 'off'

const CHIP_TONES: Record<ChipTone, readonly [light: string, dark: string]> = {
  neutral: [
    'fill:#f1f1f4;stroke:#d0d0d7|#45454d|#8a8a93',
    'fill:#26262c;stroke:#45454f|#d4d4da|#8a8a93',
  ],
  red: [
    'fill:#fdeceb;stroke:#efb4b0|#a32a22|#d93a31',
    'fill:#2e1a1b;stroke:#7a3532|#f59e99|#f2665f',
  ],
  amber: [
    'fill:#fdf3e1;stroke:#ebc98f|#8a5300|#d99a1e',
    'fill:#2c2416;stroke:#7a5a2a|#f5c27a|#f0b03a',
  ],
  green: [
    'fill:#e8f6ee;stroke:#a3d9bc|#146c43|#1f9d63',
    'fill:#16271f;stroke:#2c6b4c|#7fe0b2|#3ecf8e',
  ],
  violet: [
    'fill:#f1eeff;stroke:#c6bcf5|#4b37b8|#6b55e0',
    'fill:#211c38;stroke:#4a3f8c|#cfc6ff|#9d8cff',
  ],
  blue: [
    'fill:#eaf1ff;stroke:#a9c3f0|#1d4fa8|#2f6fe0',
    'fill:#17203a;stroke:#34508c|#a9c7ff|#6aa2ff',
  ],
  off: [
    'fill:#f4f4f6;stroke:#9a9aa3|#45454d|#8a8a93',
    'fill:#222227;stroke:#6a6a73|#c2c2c8|#93939b',
  ],
}

/** Input of {@link chipBadge}: a state or a tag, never an action. */
export interface ChipBadge {
  label: string
  tone: ChipTone
}

const CHIP_HEIGHT = 22
const CHIP_SIZE = 11.5

/**
 * A small fully rounded chip with a colored dot and a label, for a state ("Auto-review off for
 * this MR", "Approval revoked 14:02 UTC") or a tag ("must fix", "look closely"), as a standalone
 * SVG document. It looks unlike a {@link buttonBadge} on purpose: shorter, pill shaped, a dot
 * instead of an icon, and the `off` tone's dashed border marks a switched-off state. Opaque fills
 * keep it readable on light and dark comment backgrounds in both `prefers-color-scheme` palettes.
 */
export function chipBadge(input: ChipBadge): string {
  const [light, dark] = CHIP_TONES[input.tone]
  const [lightBox, lightText, lightDot] = light.split('|')
  const [darkBox, darkText, darkDot] = dark.split('|')
  const rules: Rule[] = [
    ['.cp', lightBox ?? '', darkBox ?? ''],
    ['.cpt', `fill:${lightText}`, `fill:${darkText}`],
    ['.cpd', `fill:${lightDot}`, `fill:${darkDot}`],
  ]
  const width = Math.ceil(22 + textWidth(input.label, { size: CHIP_SIZE, weight: 600 }) + 10)
  const dash = input.tone === 'off' ? ' stroke-dasharray="3 2"' : ''
  const body =
    `<rect class="cp" x=".5" y=".5" width="${width - 1}" height="${CHIP_HEIGHT - 1}" rx="${(CHIP_HEIGHT - 1) / 2}"${dash}/>` +
    `<circle class="cpd" cx="12" cy="11" r="3.5"/>` +
    text(22, 15, input.label, 'cpt', CHIP_SIZE, { weight: 600 })
  return svg(width, CHIP_HEIGHT, input.label, rules, body)
}

const PILL_SIZE = 11
/** Horizontal padding inside the count pill, the same on both sides of its text. */
export const PILL_PADDING = 10

/** Input of {@link countButtonBadge}. */
export interface CountButtonBadge {
  label: string
  count: number
  /** Pill text; default is the count itself. */
  countLabel?: string
  icon?: ButtonIcon
}

/** Geometry of the pill in a {@link countButtonBadge}, exposed for layout checks. */
export interface PillLayout {
  width: number
  pillX: number
  pillWidth: number
  textWidth: number
}

/** Where {@link countButtonBadge} places its pill for the given input. */
export function countButtonLayout(input: CountButtonBadge): PillLayout {
  const pillText = input.countLabel ?? String(input.count)
  const pillTextWidth = textWidth(pillText, { size: PILL_SIZE, weight: 600 })
  const pillX = BUTTON_TEXT_X + labelWidth(input.label) + PILL_GAP
  const pillWidth = pillTextWidth + 2 * PILL_PADDING
  return {
    width: Math.ceil(pillX + pillWidth + PILL_END),
    pillX,
    pillWidth,
    textWidth: pillTextWidth,
  }
}

/**
 * A button like {@link buttonBadge} with an amber count pill after the label (for example
 * "View suggestions" + "7 waiting"). The pill's padding is symmetric and its width grows with its
 * text, so it never clips.
 */
export function countButtonBadge(input: CountButtonBadge): string {
  const pillText = input.countLabel ?? String(input.count)
  const layout = countButtonLayout(input)
  const body =
    rect(layout.width, BUTTON_HEIGHT, BUTTON_RADIUS, 'bg') +
    buttonIcon(input.icon ?? 'list-check') +
    buttonLabel(input.label) +
    `<rect class="pill" x="${num(layout.pillX + 0.5)}" y="5.5" width="${num(layout.pillWidth - 1)}" height="17" rx="8.5"/>` +
    text(layout.pillX + layout.pillWidth / 2, 17.5, pillText, 'pt', PILL_SIZE, {
      weight: 600,
      anchor: 'middle',
    })
  const rules: Rule[] = [
    ...TONES.default,
    ['.pill', 'fill:#fdf0d9;stroke:#e0b56a', 'fill:#3a2c17;stroke:#8a6428'],
    ['.pt', 'fill:#8a5300', 'fill:#f5c27a'],
  ]
  return svg(layout.width, BUTTON_HEIGHT, `${input.label}, ${pillText}`, rules, body)
}

/**
 * Stages of a review run, in order, plus its three end states; `starting` is a review whose job
 * is not known yet or reported nothing so far.
 */
export type ReviewState =
  | 'queued'
  | 'starting'
  | 'preparing'
  | 'reviewing'
  | 'verifying'
  | 'posting'
  | 'done'
  | 'failed'
  | 'canceled'

/** Input of {@link statusBadge}. */
export interface StatusBadge {
  state: ReviewState
  agentsRunning: number
  agentsTotal: number
  elapsedMs: number
  findings: number
  images?: number
}

const STATE_LABELS: Record<ReviewState, string> = {
  queued: 'Queued',
  starting: 'Starting',
  preparing: 'Preparing',
  reviewing: 'Reviewing',
  verifying: 'Verifying',
  posting: 'Posting',
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
}

type Palette = readonly [
  bg: string,
  border: string,
  dot: string,
  label: string,
  icon: string,
  text: string,
]

const PALETTES: Record<'gray' | 'purple' | 'blue' | 'green' | 'red', readonly [Palette, Palette]> =
  {
    gray: [
      ['#f4f4f6', '#c4c4cc', '#8a8a93', '#45454d', '#6a6a72', '#2b2b31'],
      ['#1d1d22', '#4a4a53', '#93939b', '#dcdce0', '#a9a9b1', '#dcdce0'],
    ],
    purple: [
      ['#f3f0ff', '#c6bcf5', '#6b55e0', '#4b37b8', '#5d5680', '#2e2a45'],
      ['#1f1b33', '#4a3f8c', '#9d8cff', '#cfc6ff', '#c2bcd9', '#e0dcf0'],
    ],
    blue: [
      ['#edf3ff', '#a9c3f0', '#2f6fe0', '#1d4fa8', '#50607e', '#263247'],
      ['#17203a', '#34508c', '#6aa2ff', '#a9c7ff', '#bcc6da', '#dbe3f2'],
    ],
    green: [
      ['#ecf8f1', '#9fd8b9', '#1f9d63', '#146c43', '#4f6b5d', '#2b3a33'],
      ['#16241d', '#2c6b4c', '#3ecf8e', '#7fe0b2', '#b9c4bf', '#d7dfdb'],
    ],
    red: [
      ['#fdeeed', '#eaa9a5', '#d93a31', '#a32a22', '#7a5553', '#3f2a29'],
      ['#2a1718', '#7a3532', '#f2665f', '#f59e99', '#d4bcbb', '#f0dcdb'],
    ],
  }

const STATE_PALETTE: Record<ReviewState, keyof typeof PALETTES> = {
  queued: 'gray',
  starting: 'purple',
  preparing: 'purple',
  reviewing: 'blue',
  verifying: 'blue',
  posting: 'blue',
  done: 'green',
  failed: 'red',
  canceled: 'gray',
}

const ACTIVE: ReadonlySet<ReviewState> = new Set([
  'starting',
  'preparing',
  'reviewing',
  'verifying',
  'posting',
])

const ROW_HEIGHT = 30
const ROW_RADIUS = 8
const ROW_SIZE = 12.5
const ROW_BASELINE = 19.5
const ROW_PADDING = 12
const ROW_DOT_X = 16
const ROW_DOT_RADIUS = 4.5
const ROW_TEXT_X = 29

/**
 * Geometry every badge of a summary's badge lines shares (live status, review time, count chips),
 * exposed for layout checks: the same height, corner radius, 1 px border, font size, text baseline,
 * right padding, leading dot (or icon) center and radius, and text start.
 */
export const ROW_GEOMETRY = {
  height: ROW_HEIGHT,
  radius: ROW_RADIUS,
  border: 1,
  fontSize: ROW_SIZE,
  baseline: ROW_BASELINE,
  padding: ROW_PADDING,
  dotX: ROW_DOT_X,
  dotRadius: ROW_DOT_RADIUS,
  textX: ROW_TEXT_X,
} as const

const ROW_BOX: readonly Rule[] = [
  ['.bg', 'fill:#ffffff;stroke:#c4c4cc', 'fill:#26262c;stroke:#4a4a53'],
  ['.fg', 'fill:#2b2b31', 'fill:#ededef'],
  ['.ic', 'stroke:#2b2b31', 'stroke:#ededef'],
]

const rowDot = (cls: string) =>
  `<circle class="${cls}" cx="${ROW_DOT_X}" cy="${ROW_HEIGHT / 2}" r="${ROW_DOT_RADIUS}"/>`

const rowSvg = (width: number, label: string, rules: readonly Rule[], body: string) =>
  svg(width, ROW_HEIGHT, label, rules, rect(width, ROW_HEIGHT, ROW_RADIUS, 'bg') + body)

const statusRules = (state: ReviewState): Rule[] => {
  const [light, dark] = PALETTES[STATE_PALETTE[state]]
  const pick = (i: number, prop: string) => [`${prop}:${light[i]}`, `${prop}:${dark[i]}`] as const
  const bg = `fill:${light[0]};stroke:${light[1]}`
  const bgDark = `fill:${dark[0]};stroke:${dark[1]}`
  return [
    ['.bg', bg, bgDark],
    ['.dv', ...pick(1, 'stroke')],
    ['.dot', ...pick(2, 'fill')],
    ['.halo', ...pick(2, 'stroke')],
    ['.lb', ...pick(3, 'fill')],
    ['.ic', ...pick(4, 'stroke')],
    ['.tx', ...pick(5, 'fill')],
  ]
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `elapsedMs` as the status badge shows it: `0m 48s`, `12m 05s`, `1h 03m`. */
export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000))
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)}h ${pad(Math.floor(seconds / 60) % 60)}m`
  return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const AGENTS_ICON =
  '<circle cx="4" cy="3.5" r="2.4"/><circle cx="10" cy="3.5" r="2.4"/><path d="M0 12a4 4 0 0 1 8 0M6 12a4 4 0 0 1 8 0"/>'
const CLOCK_ICON = '<circle cx="7" cy="7" r="6"/><path d="M7 3.5V7l2.5 1.5"/>'

/**
 * The live review status line: state with a colored dot, agents, elapsed time, findings (and
 * images), and a chevron. Segments without data are left out; the width fits what is shown.
 * Colors follow the state and `prefers-color-scheme`.
 */
export function statusBadge(input: StatusBadge): string {
  const active = ACTIVE.has(input.state)
  const label = STATE_LABELS[input.state]
  const segments: { icon?: string; value: string; mono?: boolean }[] = []
  if (input.agentsTotal > 0) {
    segments.push({
      icon: AGENTS_ICON,
      value: active
        ? `${input.agentsRunning} of ${plural(input.agentsTotal, 'agent', 'agents')}`
        : plural(input.agentsTotal, 'agent', 'agents'),
    })
  }
  segments.push({ icon: CLOCK_ICON, value: formatElapsed(input.elapsedMs), mono: true })
  const images = input.images ?? 0
  const results: string[] = []
  if (input.findings > 0 || input.state === 'done') {
    results.push(input.findings > 0 ? plural(input.findings, 'finding', 'findings') : 'No findings')
  }
  if (images > 0) results.push(plural(images, 'image', 'images'))
  if (results.length > 0) segments.push({ value: results.join(' · ') })

  let body = rowDot('dot')
  if (active)
    body += `<circle class="halo" cx="${ROW_DOT_X}" cy="${ROW_HEIGHT / 2}" r="${ROW_DOT_RADIUS + 3}" fill="none" stroke-opacity=".35"/>`
  body += text(ROW_TEXT_X, ROW_BASELINE, label, 'lb', ROW_SIZE, { weight: 600 })
  let x = ROW_TEXT_X + textWidth(label, { size: ROW_SIZE, weight: 600 })
  for (const segment of segments) {
    const divider = x + 12
    body += `<path class="dv" d="M${num(divider)} 8v14"/>`
    let textX = divider + 12
    if (segment.icon) {
      body += `<g class="ic" fill="none" stroke-width="1.5" stroke-linecap="round" transform="translate(${num(divider + 10)} 8)">${segment.icon}</g>`
      textX = divider + 30
    }
    body += segment.mono
      ? text(textX, ROW_BASELINE, segment.value, 'tx', 12, { mono: true })
      : text(textX, ROW_BASELINE, segment.value, 'tx', ROW_SIZE)
    x =
      textX +
      (segment.mono
        ? textWidth(segment.value, { size: 12, mono: true })
        : textWidth(segment.value, { size: ROW_SIZE }))
  }
  const chevron = x + 14
  const width = Math.ceil(chevron + textWidth('›', { size: 13 }) + ROW_PADDING)
  body += text(chevron, ROW_BASELINE, '›', 'lb', 13)
  const aria = `Review status: ${[label.toLowerCase(), ...segments.map((s) => s.value)].join(', ')}`
  return rowSvg(width, aria, statusRules(input.state), body)
}

/** Review time bands, from a quick look to "split this merge request". */
export type TimeBand = 'quick' | 'medium' | 'long' | 'split'

const BANDS: readonly TimeBand[] = ['quick', 'medium', 'long', 'split']

const BAND_LABELS: Record<TimeBand, string> = {
  quick: 'Quick',
  medium: 'Medium',
  long: 'Long',
  split: 'Split it',
}

const BAND_COLORS: readonly (readonly [
  segLight: string,
  segDark: string,
  textLight: string,
  textDark: string,
])[] = [
  ['#1f9d63', '#3ecf8e', '#146c43', '#7fe0b2'],
  ['#d99a1e', '#f0b03a', '#8a5300', '#f5c27a'],
  ['#e07a2a', '#f08a3a', '#9a4a0c', '#f7b27a'],
  ['#d93a31', '#f2665f', '#a32a22', '#f59e99'],
]

/** Review time as the time badge words it: `~25 min`, `~1 h 15 min`. */
export function formatMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  if (total < 60) return `~${total} min`
  const rest = total % 60
  return rest === 0 ? `~${total / 60} h` : `~${Math.floor(total / 60)} h ${rest} min`
}

/** Input of {@link timeBadge}. */
export interface TimeBadge {
  minutes: number
  band: TimeBand
}

/**
 * "~25 min to review" with a four-step meter filled up to the band and the band's name, sized to
 * fit its text and drawn with {@link ROW_GEOMETRY} like the live status badge above it. Colors
 * follow the band and `prefers-color-scheme`.
 */
export function timeBadge(input: TimeBadge): string {
  const level = BANDS.indexOf(input.band)
  const headline = `${formatMinutes(input.minutes)} to review`
  const bandLabel = BAND_LABELS[input.band]
  const colors = BAND_COLORS[level] ?? BAND_COLORS[0]!
  const rules: Rule[] = [
    ...ROW_BOX,
    ['.se', 'fill:#e4e4e8', 'fill:#3a3a42'],
    ['.bl', `fill:${colors[2]}`, `fill:${colors[3]}`],
    ...BAND_COLORS.map(([l, d], i): Rule => [`.s${i}`, `fill:${l}`, `fill:${d}`]),
  ]
  let body =
    `<g class="ic" fill="none" stroke-width="1.5" stroke-linecap="round"><circle cx="${ROW_DOT_X}" cy="${ROW_HEIGHT / 2}" r="${ROW_DOT_RADIUS + 1}"/><path d="M${ROW_DOT_X} 12.5V15l1.8 1.2"/></g>` +
    text(ROW_TEXT_X, ROW_BASELINE, headline, 'fg', ROW_SIZE, { weight: 600 })
  let x = ROW_TEXT_X + textWidth(headline, { size: ROW_SIZE, weight: 600 }) + 12
  for (let i = 0; i < BANDS.length; i++) {
    body += `<rect class="${i <= level ? `s${i}` : 'se'}" x="${num(x)}" y="8" width="12" height="14" rx="3"/>`
    x += 15
  }
  x += 8
  body += text(x, ROW_BASELINE, bandLabel, 'bl', ROW_SIZE)
  const width = Math.ceil(x + textWidth(bandLabel, { size: ROW_SIZE }) + ROW_PADDING)
  const aria = `Review time for a person: ${formatMinutes(input.minutes)}, ${bandLabel.toLowerCase()}`
  return rowSvg(width, aria, rules, body)
}

/** Input of {@link countChipBadge}: one counter of a review summary. */
export interface CountChipBadge {
  label: string
  count: number
  /** The dot and the count; draw a zero count `neutral`. */
  tone: CounterTone
}

/**
 * A thin counter chip ("● Must fix 3") drawn with {@link ROW_GEOMETRY} like the live status and
 * time badges: a dot and the count in the tone's color after the label, sized to fit, for the
 * summary's counter line under the time badge. `aria-label` and `<title>` read
 * "Must fix 3". Light and dark palettes follow `prefers-color-scheme`. The same input always gives
 * the same string.
 */
export function countChipBadge(input: CountChipBadge): string {
  const [light, dark] = COUNTER_TONES[input.tone]
  const rules: Rule[] = [...ROW_BOX, ['.cn', `fill:${light}`, `fill:${dark}`]]
  const value = String(Math.max(0, Math.round(input.count)))
  let body = rowDot('cn')
  body += text(ROW_TEXT_X, ROW_BASELINE, input.label, 'fg', ROW_SIZE, { weight: 600 })
  const countX = ROW_TEXT_X + textWidth(input.label, { size: ROW_SIZE, weight: 600 }) + 7
  body += text(countX, ROW_BASELINE, value, 'cn', ROW_SIZE, { weight: 700 })
  const width = Math.ceil(countX + textWidth(value, { size: ROW_SIZE, weight: 700 }) + ROW_PADDING)
  return rowSvg(width, `${input.label} ${value}`, rules, body)
}

/** Input of {@link releaseBadge}. */
export interface ReleaseBadge {
  /** Words before the version, e.g. `Suggested`. */
  label: string
  version: string
  /** Middle part, e.g. `6 MRs · 5 tasks`. */
  counts: string
  /** Last part, e.g. `all reviewed ✓`, in a pill: green when `ok`, amber otherwise. */
  status: string
  ok: boolean
}

const TAG_ICON = '<path d="M2 8 8 2h6v6l-6 6z"/><circle cx="11" cy="5" r="1"/>'

/**
 * The 34 px tall summary pill of a release overview: a tag icon, the label and the suggested
 * version, the counts and the review status in a colored pill, as a standalone SVG document whose
 * width fits the texts. Light and dark palettes follow `prefers-color-scheme`. The same input
 * always gives the same string.
 */
export function releaseBadge(input: ReleaseBadge): string {
  const height = 34
  const rules: Rule[] = [
    ...TONES.default,
    ['.mu', 'fill:#6b6b75', 'fill:#93939b'],
    ['.tg', 'stroke:#6b55e0', 'stroke:#b9adff'],
    ['.sp', 'fill:#d6d6dc', 'fill:#3a3a42'],
    ['.pb', input.ok ? 'fill:#e3f5ec' : 'fill:#fdf0d9', input.ok ? 'fill:#17302a' : 'fill:#3a2c17'],
    ['.st', input.ok ? 'fill:#0f7a4f' : 'fill:#8a5300', input.ok ? 'fill:#7fe0b2' : 'fill:#f5c27a'],
  ]
  let body = `<g class="tg" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" transform="translate(12 9)">${TAG_ICON}</g>`
  let x = 36
  body += text(x, 22, input.label, 'mu', 13)
  x += textWidth(input.label, { size: 13 }) + 5
  body += text(x, 22, input.version, 'fg', 13, { weight: 600 })
  x += textWidth(input.version, { size: 13, weight: 600 }) + 12
  body += `<rect class="sp" x="${num(x)}" y="9" width="1" height="16"/>`
  x += 12
  body += text(x, 22, input.counts, 'mu', 12.5)
  x += textWidth(input.counts, { size: 12.5 }) + 12
  const pillWidth = textWidth(input.status, { size: 11.5, weight: 600 }) + 24
  body += `<rect class="pb" x="${num(x)}" y="7" width="${num(pillWidth)}" height="20" rx="10"/>`
  body += text(x + pillWidth / 2, 21, input.status, 'st', 11.5, { weight: 600, anchor: 'middle' })
  const width = Math.ceil(x + pillWidth + 7)
  return svg(
    width,
    height,
    `${input.label} ${input.version} · ${input.counts} · ${input.status}`,
    rules,
    rect(width, height, 9, 'bg') + body,
  )
}

const clip = (value: string, max: number, font: { size: number; weight?: 600 }) => {
  if (textWidth(value, font) <= max) return value
  let cut = value
  while (cut && textWidth(`${cut}…`, font) > max) cut = cut.slice(0, -1)
  return `${cut.trimEnd()}…`
}

/** Tones of a counter card's value; `neutral` for zeros and plain values. */
export type CounterTone = 'red' | 'amber' | 'green' | 'violet' | 'neutral'

/** Input of {@link countersBadge}: the counter cards of a review summary, in order. */
export interface CountersBadge {
  /** A card's value is a count or a short text such as `1.8 MB → ~200 kB`. */
  counters: readonly { label: string; count: number | string; tone: CounterTone }[]
  /** Default {@link PANEL_WIDTH}. */
  width?: number
}

const COUNTER_TONES: Record<CounterTone, readonly [string, string]> = {
  red: ['#c9362d', '#f2665f'],
  amber: ['#a86400', '#f0b03a'],
  green: ['#0e8054', '#3ecf8e'],
  violet: ['#5a43d6', '#a796ff'],
  neutral: ['#6b6b75', '#a9a9b1'],
}

const CARD_HEIGHT = 46
const CARD_PADDING = 12
const CARD_GAP = 8

/**
 * Counter cards side by side ("Must fix 1", "Should fix 1", "Suggestions 2"): each a rounded card
 * with a small label over a large value colored by its tone, as one standalone SVG document
 * `width` wide. The cards share the width equally, so the row always spans the panel like the
 * other panels; a text value too wide for its card is drawn smaller. Opaque, bordered cards stay
 * distinct on light and dark comment backgrounds. `aria-label` and `<title>` read
 * "Must fix 1 · Should fix 1 · …". Light and dark palettes follow `prefers-color-scheme`. The same
 * input always gives the same string.
 */
export function countersBadge(input: CountersBadge): string {
  const width = input.width ?? PANEL_WIDTH
  const rules: Rule[] = [
    ['.cd', 'fill:#fafafb;stroke:#d9d9df', 'fill:#1b1a20;stroke:#3a3a42'],
    ['.cl', 'fill:#5b5b64', 'fill:#a9a9b1'],
    ...Object.entries(COUNTER_TONES).map(([tone, [light, dark]]): Rule => [
      `.n-${tone}`,
      `fill:${light}`,
      `fill:${dark}`,
    ]),
  ]
  const count = Math.max(1, input.counters.length)
  const card = (width - (count - 1) * CARD_GAP) / count
  let body = ''
  input.counters.forEach((counter, index) => {
    const x = index * (card + CARD_GAP)
    const value = String(counter.count)
    const numeric = typeof counter.count === 'number'
    const room = card - 2 * CARD_PADDING
    const size = numeric
      ? 19
      : ([15, 13, 12, 11].find((each) => textWidth(value, { size: each, weight: 600 }) <= room) ??
        11)
    body += `<rect class="cd" x="${num(x + 0.5)}" y=".5" width="${num(card - 1)}" height="${CARD_HEIGHT - 1}" rx="8"/>`
    body += text(x + CARD_PADDING, 18, clip(counter.label, room, { size: 11 }), 'cl', 11)
    body += text(
      x + CARD_PADDING,
      38,
      clip(value, room, { size, weight: 600 }),
      `n-${counter.tone}`,
      size,
      {
        weight: 600,
      },
    )
  })
  const label = input.counters.map((counter) => `${counter.label} ${counter.count}`).join(' · ')
  return svg(width, CARD_HEIGHT, label, rules, body)
}

/** States of one step of {@link stepsBadge}. */
export type StepState = 'done' | 'running' | 'pending' | 'failed' | 'canceled' | 'skipped'

/** Input of {@link stepsBadge}: the review steps in order and the time left. */
export interface StepsBadge {
  steps: readonly { label: string; state: StepState; detail?: string }[]
  /** Time left, e.g. `~5 min left`, drawn as one more line in the running step's box. */
  left?: string
  /** Default {@link PANEL_WIDTH}. */
  width?: number
  /** Words for the states in `aria-label`; English by default. */
  words?: Partial<Record<StepState, string>>
  /** Start of `aria-label`; default `Review steps`. */
  title?: string
}

const STEP_RULES: readonly Rule[] = [
  ['.s-done', 'fill:#e9f7ef;stroke:#a8dcc0', 'fill:#15261e;stroke:#2c6b4c'],
  ['.t-done', 'fill:#146c43', 'fill:#7fe0b2'],
  ['.g-done', 'stroke:#146c43', 'stroke:#7fe0b2'],
  ['.s-running', 'fill:#eaf1ff;stroke:#a9c3f0', 'fill:#17203a;stroke:#34508c'],
  ['.t-running', 'fill:#1d4fa8', 'fill:#a9c7ff'],
  ['.g-running', 'fill:#2f6fe0', 'fill:#6aa2ff'],
  ['.s-pending', 'fill:#f6f6f8;stroke:#dcdce2', 'fill:#19181e;stroke:#3a3a42'],
  ['.t-pending', 'fill:#5b5b64', 'fill:#a9a9b1'],
  ['.g-pending', 'stroke:#8a8a93', 'stroke:#85858e'],
  ['.s-failed', 'fill:#fdeeed;stroke:#eaa9a5', 'fill:#2a1718;stroke:#7a3532'],
  ['.t-failed', 'fill:#a32a22', 'fill:#f59e99'],
  ['.g-failed', 'stroke:#a32a22', 'stroke:#f59e99'],
  ['.s-canceled', 'fill:#fbf1e4;stroke:#d9b98c', 'fill:#2a2219;stroke:#7a6243'],
  ['.t-canceled', 'fill:#7a4e12', 'fill:#e8c393'],
  ['.g-canceled', 'fill:#9a6a2a', 'fill:#e0b57a'],
  ['.s-skipped', 'fill:#f6f6f8;stroke:#e1e1e6', 'fill:#19181e;stroke:#36363e'],
  ['.t-skipped', 'fill:#8a8a93', 'fill:#7d7d86'],
  ['.l-skipped', 'stroke:#8a8a93', 'stroke:#7d7d86'],
]

const STEP_WORD: Record<StepState, string> = {
  done: 'done',
  running: 'running',
  pending: 'to do',
  failed: 'failed',
  canceled: 'canceled',
  skipped: 'skipped',
}

const STEP_GAP = 6
const STEP_SIZE = 12
const DETAIL_SIZE = 11
const DETAIL_LINE = 15
const GLYPH_SPACE = 15

/** The state marker drawn before a step's label, centered on `(x, y)`. */
const stepGlyph = (state: StepState, x: number, y: number) => {
  const at = (path: string, cls: string, extra = '') =>
    `<path class="${cls}" transform="translate(${num(x)} ${num(y)})" d="${path}"${extra}/>`
  if (state === 'done')
    return at(
      'M-4 0l2.8 2.8L4.2-3',
      'g-done',
      ' fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"',
    )
  if (state === 'failed')
    return at(
      'M-3.2-3.2l6.4 6.4M3.2-3.2l-6.4 6.4',
      'g-failed',
      ' fill="none" stroke-width="1.8" stroke-linecap="round"',
    )
  if (state === 'running') return `<circle class="g-running" cx="${num(x)}" cy="${num(y)}" r="4"/>`
  if (state === 'pending')
    return `<circle class="g-pending" cx="${num(x)}" cy="${num(y)}" r="3.6" fill="none" stroke-width="1.6"/>`
  if (state === 'canceled')
    return `<rect class="g-canceled" x="${num(x - 3.5)}" y="${num(y - 3.5)}" width="7" height="7" rx="1.5"/>`
  return ''
}

/**
 * The review's steps as a row of equal boxes spanning `width`: `done` green with a check,
 * `running` blue with a dot, its detail ("2 of 5 parts", "4 findings") and the time left as lines
 * under the label, `pending` neutral with an empty circle, `failed` red with a cross, `canceled` amber-gray with a stop
 * square, `skipped` dimmed and struck through, as one standalone SVG document. Every box's label
 * sits on the same top line. Opaque, bordered boxes stay readable on light
 * and dark comment backgrounds. `aria-label` and `<title>` read the steps with their states.
 */
export function stepsBadge(input: StepsBadge): string {
  const width = input.width ?? PANEL_WIDTH
  const count = Math.max(1, input.steps.length)
  const box = (width - (count - 1) * STEP_GAP) / count
  const room = box - 18 - GLYPH_SPACE
  const linesOf = (step: StepsBadge['steps'][number]) => [
    ...(step.detail ? [step.detail] : []),
    ...(step.state === 'running' && input.left ? [input.left] : []),
  ]
  const drawnLines = (step: StepsBadge['steps'][number]) =>
    linesOf(step)
      .flatMap((line) => wrapText(line, room, { size: DETAIL_SIZE }))
      .slice(0, 3)
  const most = Math.max(0, ...input.steps.map((step) => drawnLines(step).length))
  const height = most ? 30 + most * DETAIL_LINE : 32
  let body = ''
  input.steps.forEach((step, index) => {
    const x = index * (box + STEP_GAP)
    const lines = drawnLines(step)
    const labelY = 19
    const glyph = stepGlyph(step.state, x + 15, labelY - 4.2)
    const textX = x + (glyph ? 10 + GLYPH_SPACE : 10)
    const label = clip(step.label, x + box - 8 - textX, { size: STEP_SIZE, weight: 600 })
    body += `<rect class="s-${step.state}" x="${num(x + 0.5)}" y=".5" width="${num(box - 1)}" height="${height - 1}" rx="7"/>`
    body += glyph
    body += text(textX, labelY, label, `t-${step.state}`, STEP_SIZE, {
      weight: step.state === 'running' ? 600 : 500,
    })
    if (step.state === 'skipped') {
      const lineWidth = textWidth(label, { size: STEP_SIZE, weight: 500 }) * 0.94
      body += `<path class="l-skipped" d="M${num(textX)} ${labelY - 4}h${num(lineWidth)}"/>`
    }
    lines.forEach((line, at) => {
      body += text(
        textX,
        labelY + 15 + at * DETAIL_LINE,
        clip(line, x + box - 8 - textX, { size: DETAIL_SIZE }),
        `t-${step.state}`,
        DETAIL_SIZE,
      )
    })
  })
  const words = { ...STEP_WORD, ...input.words }
  const aria = input.steps
    .map((step) => {
      const lines = linesOf(step)
      return `${step.label} ${words[step.state]}${lines.length ? ` (${lines.join(', ')})` : ''}`
    })
    .join(', ')
  return svg(width, height, `${input.title ?? 'Review steps'}: ${aria}`, STEP_RULES, body)
}

/** Color schemes of {@link cardBadge}. */
export type CardTone = 'violet' | 'amber'

/** Input of {@link cardBadge}: a callout drawn as one image. */
export interface CardBadge {
  tone: CardTone
  icon: ButtonIcon
  /** Bold start of the first paragraph, or its own title line with `title`. */
  lead: string
  /** Draw `lead` as a title line of its own, `body` under it. */
  title?: boolean
  /** The rest of the first paragraph; `` `code` `` spans are drawn monospaced. */
  body?: string
  /** Tool chips with call counts, e.g. `package_usage ×4`. */
  chips?: readonly { name: string; count: number }[]
  /** A dimmer last paragraph, e.g. an example; `` `code` `` spans are drawn monospaced. */
  note?: string
  /** A button drawn inside the card, in the card's tone, on a row of its own at the left. */
  button?: { label: string; icon: ButtonIcon }
  /** Default {@link PANEL_WIDTH}. */
  width?: number
}

const CARD_TONES: Record<CardTone, readonly Rule[]> = {
  violet: [
    ['.k', 'fill:#f6f4ff;stroke:#cfc6f5', 'fill:#1c1a26;stroke:#4a3f8c'],
    ['.kl', 'fill:#2e2a45', 'fill:#ededef'],
    ['.kt', 'fill:#45405e', 'fill:#cfcfd6'],
    ['.kn', 'fill:#5d5875', 'fill:#a9a9b1'],
    ['.ki', 'stroke:#6b55e0', 'stroke:#b9adff'],
    ['.kc', 'fill:#ffffff;stroke:#cfc6f5', 'fill:#1b1a24;stroke:#4a3f8c'],
    ['.kcn', 'fill:#3d2fa0', 'fill:#d9d2ff'],
    ['.kcc', 'fill:#6b55e0', 'fill:#b9adff'],
    ['.bg', 'fill:#ffffff;stroke:#b9adf0', 'fill:#1f1b33;stroke:#5d50a8'],
    ['.fg', 'fill:#4b37b8', 'fill:#cfc6ff'],
    ['.ic', 'stroke:#4b37b8', 'stroke:#cfc6ff'],
  ],
  amber: [
    ['.k', 'fill:#fdf7ec;stroke:#e7c48a', 'fill:#221d14;stroke:#6b5226'],
    ['.kl', 'fill:#8a5300', 'fill:#f5c27a'],
    ['.kt', 'fill:#4a3f2e', 'fill:#d8d0c2'],
    ['.kn', 'fill:#6b5f4c', 'fill:#b3a991'],
    ['.ki', 'stroke:#c27c0e', 'stroke:#f0b03a'],
    ['.kc', 'fill:#ffffff;stroke:#e7c48a', 'fill:#2a2318;stroke:#7a5a2a'],
    ['.kcn', 'fill:#8a5300', 'fill:#f5c27a'],
    ['.kcc', 'fill:#8a5300', 'fill:#f5c27a'],
    ['.bg', 'fill:#fdf3e3;stroke:#e7c48a', 'fill:#2a2318;stroke:#7a5a2a'],
    ['.fg', 'fill:#8a5300', 'fill:#f5c27a'],
    ['.ic', 'stroke:#8a5300', 'stroke:#f5c27a'],
  ],
}

/** `text` with `` `code` `` spans as monospaced runs. */
const codeRuns = (value: string, weight?: 600): TextRun[] =>
  value
    .split(/(`[^`]+`)/)
    .filter(Boolean)
    .map((part) =>
      part.startsWith('`') && part.endsWith('`') && part.length > 2
        ? { text: part.slice(1, -1), mono: true }
        : { text: part, ...(weight && { weight }) },
    )

const plainOf = (value: string) => value.replace(/`([^`]+)`/g, '$1')

const runsText = (runs: readonly TextRun[], x: number, y: number, cls: string, size: number) =>
  `<text class="${cls}" x="${num(x)}" y="${y}" font-family="${BADGE_FONT}" font-size="${size}">${runs
    .map((run) =>
      run.mono
        ? `<tspan font-family="${BADGE_MONO_FONT}" font-size="${size - 1}">${escapeXml(run.text)}</tspan>`
        : run.weight
          ? `<tspan class="kl" font-weight="${run.weight}">${escapeXml(run.text)}</tspan>`
          : escapeXml(run.text),
    )
    .join('')}</text>`

const CARD_TEXT = 13
const CARD_LINE = 18
const CARD_NOTE = 12.5
const CARD_NOTE_LINE = 17
const TAG_HEIGHT = 24

const cardButton = (label: string, iconName: ButtonIcon, x: number, y: number) =>
  `<g transform="translate(${num(x)} ${num(y)})">${rect(buttonWidth(label), BUTTON_HEIGHT, BUTTON_RADIUS, 'bg')}${buttonIcon(iconName)}${buttonLabel(label)}</g>`

/**
 * A callout drawn as one standalone SVG document `width` wide, for boxes markdown cannot draw: a
 * tinted, bordered card (violet for suggestions, amber for warnings) with an icon, a paragraph
 * starting with a bold `lead` (or `lead` as a title line and `body` under it), optional tool chips
 * with call counts, a dimmer `note` and a button in the card's tone. Texts wrap with
 * {@link wrapRuns}, so translated texts fit; the card grows downwards. `aria-label` and `<title>`
 * carry the whole text. Opaque fills and borders keep it readable on light and dark comment
 * backgrounds in both `prefers-color-scheme` palettes.
 */
export function cardBadge(input: CardBadge): string {
  const width = input.width ?? PANEL_WIDTH
  const left = 40
  const right = width - 14
  const max = right - left
  let y = 12
  let body = `<g class="ki" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" transform="translate(14 ${input.title ? 13 : 14}) scale(0.75)">${ICON_PATHS[input.icon]}</g>`
  const paragraphs: TextRun[][] = input.title
    ? [codeRuns(input.lead, 600), ...(input.body ? [codeRuns(input.body)] : [])]
    : [
        [
          ...codeRuns(input.lead, 600),
          ...(input.body ? [{ text: ' ' }, ...codeRuns(input.body)] : []),
        ],
      ]
  paragraphs.forEach((paragraph, index) => {
    if (index) y += 4
    for (const line of wrapRuns(paragraph, max, CARD_TEXT)) {
      body += runsText(line.runs, left, y + 13, index === 0 && input.title ? 'kl' : 'kt', CARD_TEXT)
      y += CARD_LINE
    }
  })
  const button = input.button
  if (input.chips?.length) {
    y += 7
    let x = left
    const rowHeight = TAG_HEIGHT
    for (const chip of input.chips) {
      const count = `×${chip.count}`
      const nameWidth = textWidth(chip.name, { size: 12, mono: true })
      const chipWidth = Math.ceil(nameWidth + 6 + textWidth(count, { size: 11, weight: 600 }) + 18)
      if (x > left && x + chipWidth > right) {
        x = left
        y += rowHeight + 6
      }
      const top = y
      body += `<rect class="kc" x="${num(x + 0.5)}" y="${num(top + 0.5)}" width="${chipWidth - 1}" height="${TAG_HEIGHT - 1}" rx="6"/>`
      body += `<text class="kcn" x="${num(x + 9)}" y="${num(top + 16)}" font-family="${BADGE_MONO_FONT}" font-size="12">${escapeXml(chip.name)}</text>`
      body += `<text class="kcc" x="${num(x + 9 + nameWidth + 6)}" y="${num(top + 16)}" font-family="${BADGE_FONT}" font-size="11" font-weight="600">${escapeXml(count)}</text>`
      x += chipWidth + 6
    }
    y += rowHeight
  }
  if (input.note) {
    y += 7
    for (const line of wrapRuns(codeRuns(input.note), max, CARD_NOTE)) {
      body += runsText(line.runs, left, y + 12, 'kn', CARD_NOTE)
      y += CARD_NOTE_LINE
    }
  }
  if (button) {
    y += 9
    body += cardButton(button.label, button.icon, left, y)
    y += BUTTON_HEIGHT
  }
  const height = Math.ceil(y + 12)
  const label = [
    input.title
      ? input.body
        ? `${plainOf(input.lead)}${/[.!?:…]$/.test(input.lead) ? '' : '.'} ${plainOf(input.body)}`
        : plainOf(input.lead)
      : `${plainOf(input.lead)}${input.body ? ` ${plainOf(input.body)}` : ''}`,
    input.chips?.length ? input.chips.map((chip) => `${chip.name} ×${chip.count}`).join(', ') : '',
    input.note ? plainOf(input.note) : '',
    input.button?.label ?? '',
  ]
    .filter(Boolean)
    .join(' ')
  return svg(
    width,
    height,
    label,
    CARD_TONES[input.tone],
    `<rect class="k" x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="9"/>${body}`,
  )
}

/** Input of {@link bannerBadge}: a one-line callout with a link label on the right. */
export interface BannerBadge {
  tone: CardTone
  icon: ButtonIcon
  text: string
  /** Draw `text` bold. */
  strong?: boolean
  /** A dimmer second line, cut to one line; `` `code` `` spans are drawn monospaced. */
  note?: string
  /** Bold label at the right end, e.g. `Connect MCP ›`. */
  action: string
  /** Default {@link PANEL_WIDTH}. */
  width?: number
}

/**
 * A compact callout in a {@link cardBadge} palette: icon, text (wrapped onto more lines when it
 * does not fit), an optional dimmer note line and a bold action label at the right, as one
 * standalone SVG document. `aria-label` and `<title>` read the text, the note and the action.
 */
export function bannerBadge(input: BannerBadge): string {
  const width = input.width ?? PANEL_WIDTH
  const actionWidth = textWidth(input.action, { size: 12.5, weight: 600 })
  const max = width - 38 - actionWidth - 28
  const lines = wrapRuns([{ text: input.text, ...(input.strong && { weight: 600 }) }], max, 12.5)
  const noteLines = input.note ? wrapRuns(codeRuns(input.note), max - 12, 12) : []
  const note = noteLines
    .slice(0, 1)
    .map((line) => (noteLines.length > 1 ? { ...line, runs: [...line.runs, { text: '…' }] } : line))
  const rows = lines.length + note.length
  const height = Math.max(36, rows * 17 + 18)
  let body = `<rect class="k" x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="8"/>`
  body += `<g class="ki" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" transform="translate(13 ${num(height / 2 - 7.5)}) scale(0.625)">${ICON_PATHS[input.icon]}</g>`
  const first = (height - rows * 17) / 2 + 12.5
  lines.forEach((line, index) => {
    body += runsText(line.runs, 38, first + index * 17, 'fg', 12.5)
  })
  note.forEach((line) => {
    body += runsText(line.runs, 38, first + lines.length * 17, 'kn', 12)
  })
  body += text(width - 14, height / 2 + 4.5, input.action, 'fg', 12.5, {
    weight: 600,
    anchor: 'end',
  })
  const label = [input.text, input.note && plainOf(input.note), input.action]
    .filter(Boolean)
    .join(' ')
  return svg(width, height, label, CARD_TONES[input.tone], body)
}

/** Input of {@link splitBadge}: where a review's time goes, largest share first. */
export interface SplitBadge {
  rows: readonly { name: string; minutes: number; detail: string }[]
  /** Default {@link PANEL_WIDTH}. */
  width?: number
}

const SPLIT_COLORS: readonly (readonly [light: string, dark: string])[] = [
  ['#2f6fe0', '#6aa2ff'],
  ['#6b55e0', '#9d8cff'],
  ['#1f9d63', '#3ecf8e'],
  ['#8a8a93', '#93939b'],
  ['#d99a1e', '#f0b03a'],
  ['#d93a31', '#f2665f'],
]

const SPLIT_COLUMNS = 4

/**
 * Where a review's time goes as one standalone SVG document `width` wide: a stacked bar with one
 * colored segment per row, sized by its minutes, and a legend under it (a dot in the segment's
 * color, the name and the detail such as `12 min · 3 files`), four columns to a line. Names wrap
 * into the column with {@link textWidth}-based clipping. `aria-label` and `<title>` list the rows.
 * Opaque, bordered background; light and dark palettes follow `prefers-color-scheme`.
 */
export function splitBadge(input: SplitBadge): string {
  const width = input.width ?? PANEL_WIDTH
  const rows = input.rows.filter((row) => row.minutes > 0)
  const total = rows.reduce((sum, row) => sum + row.minutes, 0) || 1
  const rules: Rule[] = [
    ['.sb', 'fill:#fafafb;stroke:#d9d9df', 'fill:#1b1a20;stroke:#3a3a42'],
    ['.sn', 'fill:#2b2b31', 'fill:#ededef'],
    ['.sd', 'fill:#6b6b75', 'fill:#a9a9b1'],
    ...SPLIT_COLORS.map(([light, dark], index): Rule => [
      `.c${index}`,
      `fill:${light}`,
      `fill:${dark}`,
    ]),
  ]
  const inner = width - 28
  let body = ''
  let x = 14
  rows.forEach((row, index) => {
    const segment = Math.max(3, (row.minutes / total) * inner - 2)
    body += `<rect class="c${index % SPLIT_COLORS.length}" x="${num(x)}" y="14" width="${num(segment)}" height="10" rx="3"/>`
    x += segment + 2
  })
  const column = inner / SPLIT_COLUMNS
  const lines = Math.ceil(rows.length / SPLIT_COLUMNS)
  rows.forEach((row, index) => {
    const col = index % SPLIT_COLUMNS
    const top = 38 + Math.floor(index / SPLIT_COLUMNS) * 38
    const left = 14 + col * column
    body += `<circle class="c${index % SPLIT_COLORS.length}" cx="${num(left + 4)}" cy="${top + 4}" r="4"/>`
    body += text(
      left + 13,
      top + 8.5,
      clip(row.name, column - 18, { size: 12, weight: 600 }),
      'sn',
      12,
      {
        weight: 600,
      },
    )
    body += text(left + 13, top + 24, clip(row.detail, column - 18, { size: 11 }), 'sd', 11)
  })
  const height = 38 + lines * 38
  const label = rows.map((row) => `${row.name} ${row.detail}`).join(', ')
  return svg(
    width,
    height,
    label,
    rules,
    `<rect class="sb" x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="9"/>${body}`,
  )
}
