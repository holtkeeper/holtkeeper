import { BADGE_FONT, BADGE_MONO_FONT, escapeXml, textWidth } from './text.ts'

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
] as const

/** One of {@link BUTTON_ICONS}. */
export type ButtonIcon = (typeof BUTTON_ICONS)[number]

/** Color scheme of a button: neutral, amber call to action, or red for destructive actions. */
export type ButtonTone = 'default' | 'accent' | 'danger'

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
}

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

/** Stages of a review run, in order, plus its three end states. */
export type ReviewState =
  | 'queued'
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
      ['#f4f4f6', '#d6d6dc', '#8a8a93', '#45454d', '#6a6a72', '#2b2b31'],
      ['#1d1d22', '#3a3a42', '#93939b', '#dcdce0', '#a9a9b1', '#dcdce0'],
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
  preparing: 'purple',
  reviewing: 'blue',
  verifying: 'blue',
  posting: 'blue',
  done: 'green',
  failed: 'red',
  canceled: 'gray',
}

const ACTIVE: ReadonlySet<ReviewState> = new Set(['preparing', 'reviewing', 'verifying', 'posting'])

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
  const height = 30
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

  let body = `<circle class="dot" cx="16" cy="15" r="5"/>`
  if (active)
    body += `<circle class="halo" cx="16" cy="15" r="8" fill="none" stroke-opacity=".35"/>`
  body += text(30, 19.5, label, 'lb', 12.5, { weight: 600 })
  let x = 30 + textWidth(label, { size: 12.5, weight: 600 })
  for (const segment of segments) {
    const divider = x + 12
    body += `<path class="dv" d="M${num(divider)} 8v14"/>`
    let textX = divider + 12
    if (segment.icon) {
      body += `<g class="ic" fill="none" stroke-width="1.5" stroke-linecap="round" transform="translate(${num(divider + 10)} 8)">${segment.icon}</g>`
      textX = divider + 30
    }
    body += segment.mono
      ? text(textX, 19.5, segment.value, 'tx', 12, { mono: true })
      : text(textX, 19.5, segment.value, 'tx', 12.5)
    x =
      textX +
      (segment.mono
        ? textWidth(segment.value, { size: 12, mono: true })
        : textWidth(segment.value, { size: 12.5 }))
  }
  const width = Math.ceil(x + 32)
  body += text(width - 20, 19.5, '›', 'lb', 13, { anchor: 'end' })
  const aria = `Review status: ${[label.toLowerCase(), ...segments.map((s) => s.value)].join(', ')}`
  return svg(width, height, aria, statusRules(input.state), rect(width, height, 8, 'bg') + body)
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
 * fit its text. Colors follow the band and `prefers-color-scheme`.
 */
export function timeBadge(input: TimeBadge): string {
  const height = 34
  const level = BANDS.indexOf(input.band)
  const headline = `${formatMinutes(input.minutes)} to review`
  const bandLabel = BAND_LABELS[input.band]
  const colors = BAND_COLORS[level] ?? BAND_COLORS[0]!
  const rules: Rule[] = [
    ...TONES.default,
    ['.se', 'fill:#e4e4e8', 'fill:#2f2f36'],
    ['.bl', `fill:${colors[2]}`, `fill:${colors[3]}`],
    ...BAND_COLORS.map(([l, d], i): Rule => [`.s${i}`, `fill:${l}`, `fill:${d}`]),
  ]
  let body =
    `<g class="ic" fill="none" stroke-width="1.6" stroke-linecap="round" transform="translate(12 9)"><circle cx="8" cy="8" r="7"/><path d="M8 4v4l3 2"/></g>` +
    text(36, 22, headline, 'fg', 13, { weight: 600 })
  let x = 36 + textWidth(headline, { size: 13, weight: 600 }) + 12
  for (let i = 0; i < BANDS.length; i++) {
    body += `<rect class="${i <= level ? `s${i}` : 'se'}" x="${num(x)}" y="8" width="13" height="18" rx="3"/>`
    x += 16
  }
  x += 8
  body += text(x, 22, bandLabel, 'bl', 12.5)
  const width = Math.ceil(x + textWidth(bandLabel, { size: 12.5 }) + 12)
  const aria = `Review time for a person: ${formatMinutes(input.minutes)}, ${bandLabel.toLowerCase()}`
  return svg(width, height, aria, rules, rect(width, height, 9, 'bg') + body)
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

/** Input of {@link countersBadge}: the counter cards of a review summary, in order. */
export interface CountersBadge {
  counters: readonly { label: string; count: number; tone: 'red' | 'amber' | 'green' }[]
}

const COUNTER_TONES: Record<CountersBadge['counters'][number]['tone'], readonly [string, string]> =
  {
    red: ['#c9362d', '#f2665f'],
    amber: ['#a86400', '#f0b03a'],
    green: ['#0f8a5a', '#3ecf8e'],
  }

const CARD_HEIGHT = 52
const CARD_PADDING = 12
const CARD_GAP = 8
const CARD_MIN = 92

/**
 * Counter cards side by side ("Must fix 1", "Should fix 1", "Images checked 3"): each a rounded
 * card with a small label over a large number colored by its tone, as one standalone SVG document
 * whose width fits the cards. `aria-label` and `<title>` read "Must fix 1 · Should fix 1 · …".
 * Light and dark palettes follow `prefers-color-scheme`. The same input always gives the same
 * string.
 */
export function countersBadge(input: CountersBadge): string {
  const rules: Rule[] = [
    ['.cd', 'fill:#fafafb;stroke:#e1e1e6', 'fill:#19181e;stroke:#2c2b33'],
    ['.cl', 'fill:#6b6b75', 'fill:#93939b'],
    ...Object.entries(COUNTER_TONES).map(([tone, [light, dark]]): Rule => [
      `.n-${tone}`,
      `fill:${light}`,
      `fill:${dark}`,
    ]),
  ]
  let x = 0
  let body = ''
  for (const counter of input.counters) {
    const value = String(counter.count)
    const width = Math.max(
      CARD_MIN,
      Math.ceil(
        Math.max(
          textWidth(counter.label, { size: 11 }),
          textWidth(value, { size: 20, weight: 600 }),
        ) +
          2 * CARD_PADDING,
      ),
    )
    body += `<rect class="cd" x="${num(x + 0.5)}" y=".5" width="${num(width - 1)}" height="${CARD_HEIGHT - 1}" rx="8"/>`
    body += text(x + CARD_PADDING, 21, counter.label, 'cl', 11)
    body += text(x + CARD_PADDING, 42, value, `n-${counter.tone}`, 20, { weight: 600 })
    x += width + CARD_GAP
  }
  const width = Math.max(1, x - CARD_GAP)
  const label = input.counters.map((counter) => `${counter.label} ${counter.count}`).join(' · ')
  return svg(width, CARD_HEIGHT, label, rules, body)
}
