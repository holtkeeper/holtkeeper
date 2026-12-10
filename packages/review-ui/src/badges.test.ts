import { describe, expect, test } from 'bun:test'

import {
  BUTTON_GEOMETRY,
  BUTTON_ICONS,
  PANEL_WIDTH,
  PILL_PADDING,
  ROW_GEOMETRY,
  bannerBadge,
  buttonBadge,
  buttonWidth,
  countButtonBadge,
  countButtonLayout,
  formatElapsed,
  formatMinutes,
  cardBadge,
  chipBadge,
  countChipBadge,
  countersBadge,
  hintButtonBadge,
  releaseBadge,
  splitBadge,
  statusBadge,
  stepsBadge,
  timeBadge,
  type ButtonTone,
  type ReviewState,
} from './badges.ts'
import { BADGE_FONT, textWidth, wrapRuns, wrapText } from './text.ts'

const widthOf = (svg: string) => Number(/ width="([\d.]+)"/.exec(svg)?.[1])

const expectAccessible = (svg: string, label: string) => {
  expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" role="img"')
  expect(svg).toContain(`aria-label="${label}"`)
  expect(svg).toContain(`<title>${label}</title>`)
  expect(svg).toContain('@media (prefers-color-scheme: dark)')
}

// Advance widths CoreText reports for these labels in San Francisco and Arial (bold for 600).
const MEASURED = [
  { text: 'Open widget panel', size: 12.5, weight: 500, sf: 112.42, arial: 104.24 },
  { text: 'Sync gadgets', size: 12.5, weight: 500, sf: 81.93, arial: 75.74 },
  { text: 'Archive 12 shapes', size: 12.5, weight: 500, sf: 108.58, arial: 102.84 },
  { text: 'Widget settings', size: 12.5, weight: 500, sf: 94.95, arial: 85.46 },
  { text: 'Hide', size: 12.5, weight: 500, sf: 27.72, arial: 25.71 },
  { text: '3 of 5 agents', size: 12.5, weight: 400, sf: 77.45, arial: 72.28 },
  { text: 'Shape count', size: 12.5, weight: 400, sf: 73.61, arial: 70.2 },
  { text: '~25 min to review', size: 13, weight: 600, sf: 112.4, arial: 108.74 },
] as const

describe('textWidth', () => {
  test('hugs the system UI fonts: never narrower, at most 4% wider than the widest', () => {
    for (const { text, size, weight, sf, arial } of MEASURED) {
      const widest = Math.max(sf, arial)
      const width = textWidth(text, { size, weight })
      expect(width).toBeGreaterThanOrEqual(widest)
      expect(width).toBeLessThanOrEqual(widest * 1.04)
    }
  })

  test('accented letters measure like their base letter', () => {
    expect(textWidth('Café', { size: 12 })).toBe(textWidth('Cafe', { size: 12 }))
  })

  test('grows with every character and with weight', () => {
    let previous = 0
    for (const text of ['7', '7 ', '7 w', '7 wa', '7 waiting', '77 waiting', '777 waiting']) {
      const w = textWidth(text, { size: 11, weight: 600 })
      expect(w).toBeGreaterThan(previous)
      previous = w
    }
    expect(textWidth('Mmm', { size: 12, weight: 600 })).toBeGreaterThan(
      textWidth('Mmm', { size: 12 }),
    )
    expect(textWidth('WWW', { size: 12 })).toBeGreaterThan(textWidth('iii', { size: 12 }))
    expect(textWidth('ab', { size: 10, mono: true })).toBe(12.2)
  })
})

describe('buttonBadge', () => {
  test('matches the snapshot for each tone', () => {
    expect(
      buttonBadge({ label: 'Edit REVIEW.md', icon: 'edit-file', tone: 'accent' }),
    ).toMatchSnapshot()
    expect(buttonBadge({ label: 'Repository settings', icon: 'settings' })).toMatchSnapshot()
    expect(buttonBadge({ label: 'Cancel review', icon: 'stop', tone: 'danger' })).toMatchSnapshot()
  })

  test('draws every icon and is deterministic', () => {
    for (const icon of BUTTON_ICONS) {
      const svg = buttonBadge({ label: 'Go', icon })
      expect(svg).toContain('<g class="ic"')
      expect(buttonBadge({ label: 'Go', icon })).toBe(svg)
    }
  })

  test('every button shares height, radius, padding and the icon gap', () => {
    const { height, radius, padding, icon, iconGap, textX } = BUTTON_GEOMETRY
    for (const label of ['Go', 'Open widget panel', 'Sync gadgets and shapes']) {
      const svg = buttonBadge({ label, icon: 'play' })
      expect(svg).toContain(` height="${height}" viewBox="0 0 ${widthOf(svg)} ${height}"`)
      expect(svg).toContain(`rx="${radius}"`)
      expect(svg).toContain(`transform="translate(${padding} ${(height - icon) / 2}) scale(`)
      expect(svg).toContain(`<text class="fg" x="${padding + icon + iconGap}" y="18"`)
      expect(svg).toContain(`font-family="${BADGE_FONT}"`)
      const right = widthOf(svg) - textX - textWidth(label, { size: 12.5, weight: 500 })
      expect(right).toBeGreaterThanOrEqual(padding)
      expect(right).toBeLessThan(padding + 1)
      expect(widthOf(svg)).toBe(buttonWidth(label))
    }
  })

  test('fits the label and escapes it', () => {
    const svg = buttonBadge({ label: `<a href="x">&'</a>`, icon: 'plus' })
    expectAccessible(svg, '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;')
    expect(svg).not.toContain('<a ')
    expect(
      widthOf(buttonBadge({ label: 'Start a much longer review', icon: 'play' })),
    ).toBeGreaterThan(widthOf(buttonBadge({ label: 'Start', icon: 'play' })))
  })
})

describe('countButtonBadge', () => {
  const input = { label: 'View suggestions', count: 7, countLabel: '7 waiting' }

  test('matches the snapshot', () => {
    const svg = countButtonBadge(input)
    expectAccessible(svg, 'View suggestions, 7 waiting')
    expect(svg).toMatchSnapshot()
  })

  test('pill padding is symmetric and the pill grows with its text', () => {
    const short = countButtonLayout(input)
    const long = countButtonLayout({ ...input, count: 127, countLabel: '127 waiting' })
    for (const layout of [short, long]) {
      expect(layout.pillWidth - layout.textWidth).toBeCloseTo(2 * PILL_PADDING, 5)
      expect(layout.pillX + layout.pillWidth).toBeLessThan(layout.width)
    }
    expect(long.pillWidth).toBeGreaterThan(short.pillWidth)
    expect(long.width).toBeGreaterThan(short.width)
    expect(countButtonLayout({ label: 'View', count: 7 }).textWidth).toBe(
      textWidth('7', { size: 11, weight: 600 }),
    )
  })

  test('centers the pill text', () => {
    const layout = countButtonLayout(input)
    const center = Math.round((layout.pillX + layout.pillWidth / 2) * 10) / 10
    expect(countButtonBadge(input)).toContain(`x="${center}" y="17.5"`)
  })
})

describe('statusBadge', () => {
  test('matches the snapshots of the design', () => {
    expect(
      statusBadge({
        state: 'reviewing',
        agentsRunning: 3,
        agentsTotal: 4,
        elapsedMs: 48_000,
        findings: 1,
      }),
    ).toMatchSnapshot()
    expect(
      statusBadge({
        state: 'done',
        agentsRunning: 0,
        agentsTotal: 4,
        elapsedMs: 192_000,
        findings: 2,
        images: 3,
      }),
    ).toMatchSnapshot()
  })

  test('describes the state in the label', () => {
    const svg = statusBadge({
      state: 'done',
      agentsRunning: 0,
      agentsTotal: 4,
      elapsedMs: 192_000,
      findings: 2,
      images: 3,
    })
    expectAccessible(svg, 'Review status: done, 4 agents, 3m 12s, 2 findings · 3 images')
    const queued = statusBadge({
      state: 'queued',
      agentsRunning: 0,
      agentsTotal: 0,
      elapsedMs: 0,
      findings: 0,
    })
    expect(queued).toContain('aria-label="Review status: queued, 0m 00s"')
    expect(queued).not.toContain('class="halo"')
    const done = statusBadge({
      state: 'done',
      agentsRunning: 0,
      agentsTotal: 1,
      elapsedMs: 1000,
      findings: 0,
    })
    expect(done).toContain('1 agent, 0m 01s, No findings')
  })

  test('renders every state with its own palette', () => {
    const states: ReviewState[] = [
      'queued',
      'preparing',
      'reviewing',
      'verifying',
      'posting',
      'done',
      'failed',
      'canceled',
    ]
    for (const state of states) {
      const svg = statusBadge({
        state,
        agentsRunning: 1,
        agentsTotal: 2,
        elapsedMs: 5000,
        findings: 0,
      })
      expect(svg).toContain('.dot{fill:')
    }
    expect(
      statusBadge({ state: 'failed', agentsRunning: 0, agentsTotal: 0, elapsedMs: 0, findings: 0 }),
    ).toContain('#f2665f')
  })

  test('formats elapsed time', () => {
    expect(formatElapsed(48_000)).toBe('0m 48s')
    expect(formatElapsed(725_400)).toBe('12m 05s')
    expect(formatElapsed(3_780_000)).toBe('1h 03m')
    expect(formatElapsed(-5)).toBe('0m 00s')
  })
})

const meterSteps = (svg: string) => (svg.match(/<rect class="s\d"/g) ?? []).length

describe('timeBadge', () => {
  test('matches the snapshot of the design', () => {
    const svg = timeBadge({ minutes: 25, band: 'medium' })
    expectAccessible(svg, 'Review time for a person: ~25 min, medium')
    expect(svg).toMatchSnapshot()
  })

  test('fills the meter up to the band', () => {
    expect(meterSteps(timeBadge({ minutes: 5, band: 'quick' }))).toBe(1)
    expect(meterSteps(timeBadge({ minutes: 45, band: 'long' }))).toBe(3)
    expect(meterSteps(timeBadge({ minutes: 90, band: 'split' }))).toBe(4)
  })

  test('formats minutes', () => {
    expect(formatMinutes(25)).toBe('~25 min')
    expect(formatMinutes(60)).toBe('~1 h')
    expect(formatMinutes(75)).toBe('~1 h 15 min')
  })
})

describe('countChipBadge', () => {
  test('is as tall as the status badge, fits its text and colors the count', () => {
    const svg = countChipBadge({ label: 'Must fix', count: 3, tone: 'red' })
    expectAccessible(svg, 'Must fix 3')
    expect(svg).toContain('height="30"')
    expect(svg).toContain('fill:#c9362d')
    const wide = countChipBadge({ label: 'Suggestions', count: 12, tone: 'violet' })
    expect(widthOf(wide)).toBeGreaterThan(widthOf(svg))
    expect(svg).toMatchSnapshot()
  })

  test('the time badge shares the row height', () => {
    expect(timeBadge({ minutes: 25, band: 'medium' })).toContain('height="30"')
  })
})

const ruleColor = (svg: string, cls: string, prop: 'fill' | 'stroke', dark: boolean) => {
  const css = /<style>(.*)<\/style>/.exec(svg)?.[1] ?? ''
  const [light, darkCss] = css.split('@media (prefers-color-scheme: dark){')
  const block = (dark ? darkCss : light) ?? ''
  const rule = new RegExp(`\\.${cls}\\{([^}]*)\\}`).exec(block)?.[1] ?? ''
  return new RegExp(`${prop}:(#[0-9a-f]{6})`).exec(rule)?.[1] ?? ''
}

describe('summary badge rows', () => {
  const states: ReviewState[] = ['queued', 'starting', 'reviewing', 'done', 'failed', 'canceled']
  const rowBadges = [
    ...states.map((state) =>
      statusBadge({ state, agentsRunning: 1, agentsTotal: 4, elapsedMs: 7000, findings: 15 }),
    ),
    ...(['quick', 'medium', 'long', 'split'] as const).map((band) =>
      timeBadge({ minutes: 25, band }),
    ),
    ...(['red', 'amber', 'violet', 'green', 'neutral'] as const).map((tone) =>
      countChipBadge({ label: 'Must fix', count: 3, tone }),
    ),
  ]

  test('every badge of the status and counter rows shares one geometry', () => {
    const { height, radius, fontSize, baseline, dotX, dotRadius, textX } = ROW_GEOMETRY
    for (const svg of rowBadges) {
      expect(svg).toContain(` height="${height}" viewBox="0 0 ${widthOf(svg)} ${height}"`)
      expect(svg).toContain(`height="${height - 1}" rx="${radius}"/>`)
      expect(svg).not.toContain('stroke-width="2')
      expect(svg).toContain(
        `<text class="${/<text class="(\w+)"/.exec(svg)?.[1]}" x="${textX}" y="${baseline}"`,
      )
      expect(svg).toContain(`font-size="${fontSize}" font-weight="600"`)
      expect(svg).toMatch(
        new RegExp(`cx="${dotX}" cy="${height / 2}" r="(${dotRadius}|${dotRadius + 1})"`),
      )
    }
  })

  test('texts keep 4.5:1 and borders stand out on white and on the dark comment background', () => {
    for (const svg of rowBadges) {
      for (const dark of [false, true]) {
        const page = dark ? '#1f1e24' : '#ffffff'
        const box = ruleColor(svg, 'bg', 'fill', dark)
        expect(contrast(ruleColor(svg, 'bg', 'stroke', dark), page)).toBeGreaterThanOrEqual(1.5)
        for (const cls of ['fg', 'lb', 'tx', 'cn', 'bl']) {
          const color = ruleColor(svg, cls, 'fill', dark)
          if (color) expect(contrast(color, box)).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })
})

describe('releaseBadge', () => {
  test('fits the texts and colors the status', () => {
    const ok = releaseBadge({
      label: 'Suggested',
      version: '2.14.0',
      counts: '6 MRs · 5 tasks',
      status: 'all reviewed ✓',
      ok: true,
    })
    expect(ok).toContain('aria-label="Suggested 2.14.0 · 6 MRs · 5 tasks · all reviewed ✓"')
    expect(ok).toContain('fill:#0f7a4f')
    expect(ok).toContain('class="tg"')
    const partial = releaseBadge({
      label: 'Suggested',
      version: '2.14.0',
      counts: '6 MRs · 5 tasks',
      status: '4 of 6 reviewed',
      ok: false,
    })
    expect(partial).toContain('fill:#8a5300')
    expect(partial).toMatchSnapshot()
  })
})

describe('countersBadge', () => {
  test('draws one card per counter and reads them out', () => {
    const svg = countersBadge({
      counters: [
        { label: 'Must fix', count: 1, tone: 'red' },
        { label: 'Should fix', count: 0, tone: 'amber' },
        { label: 'Images checked', count: 3, tone: 'green' },
      ],
    })
    expectAccessible(svg, 'Must fix 1 · Should fix 0 · Images checked 3')
    expect(svg.match(/class="cd"/g)).toHaveLength(3)
    expect(svg).toContain('class="n-red"')
    expect(widthOf(svg)).toBe(PANEL_WIDTH)
    expect(svg).toMatchSnapshot()
  })
})

const DARK_BG = '#1f1e24'
const LIGHT_BG = '#ffffff'

const luminance = (hex: string) => {
  const channels = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** Every `fill:#…;stroke:#…` box rule of both palettes. */
const boxes = (svg: string) =>
  [...svg.matchAll(/\{fill:(#[0-9a-f]{6});stroke:(#[0-9a-f]{6})\}/g)].map(([, fill, stroke]) => ({
    fill: fill!,
    stroke: stroke!,
  }))

const darkBoxes = (svg: string) => boxes(svg.slice(svg.indexOf('@media')))
const lightBoxes = (svg: string) => boxes(svg.slice(0, svg.indexOf('@media')))
const labelPair = (part: string) => ({
  fill: /\.bg\{fill:(#[0-9a-f]{6})/.exec(part)?.[1] ?? '',
  text: /\.fg\{fill:(#[0-9a-f]{6})/.exec(part)?.[1] ?? '',
})

describe('light and dark palettes', () => {
  const samples: Record<string, string> = {
    ...Object.fromEntries(
      (
        ['default', 'accent', 'danger', 'soft', 'violet', 'success', 'muted', 'off'] as ButtonTone[]
      ).map((tone) => [`button ${tone}`, buttonBadge({ label: 'Widget', icon: 'plus', tone })]),
    ),
    hint: hintButtonBadge({ label: 'Widget', icon: 'plus', hint: 'Opens the widget panel.' }),
    steps: stepsBadge({
      steps: [
        { label: 'One', state: 'done' },
        { label: 'Two', state: 'running', detail: '1 of 2 parts' },
        { label: 'Three', state: 'pending' },
        { label: 'Four', state: 'failed' },
        { label: 'Five', state: 'canceled' },
        { label: 'Six', state: 'skipped' },
      ],
      left: '~5 min left',
    }),
    counters: countersBadge({ counters: [{ label: 'Gadgets', count: 2, tone: 'red' }] }),
    violet: cardBadge({ tone: 'violet', icon: 'sparkle', lead: 'Widgets.', body: 'More.' }),
    amber: cardBadge({ tone: 'amber', icon: 'warning', lead: 'Widgets.', body: 'More.' }),
    banner: bannerBadge({ tone: 'violet', icon: 'link', text: 'Widgets.', action: 'Open ›' }),
  }

  test('every box is opaque and bordered in both palettes', () => {
    for (const [name, svg] of Object.entries(samples)) {
      const found = boxes(svg)
      expect(found.length, name).toBeGreaterThanOrEqual(2)
      for (const box of found) expect(box.fill, name).not.toBe(box.stroke)
    }
  })

  test('the dark palette stays distinct on the dark comment background', () => {
    for (const [name, svg] of Object.entries(samples))
      for (const box of darkBoxes(svg))
        expect(contrast(box.stroke, DARK_BG), `${name} ${box.stroke}`).toBeGreaterThan(1.25)
    for (const [name, svg] of Object.entries(samples))
      for (const box of lightBoxes(svg))
        expect(contrast(box.stroke, LIGHT_BG), `${name} ${box.stroke}`).toBeGreaterThan(1.2)
  })

  test('button labels keep a 4.5:1 contrast on their own fill', () => {
    for (const tone of [
      'default',
      'accent',
      'danger',
      'soft',
      'violet',
      'success',
      'muted',
      'off',
    ]) {
      const svg = buttonBadge({ label: 'Widget', icon: 'plus', tone: tone as ButtonTone })
      const [light, dark] = svg.split('@media')
      for (const { fill, text } of [labelPair(light!), labelPair(dark!)])
        expect(contrast(fill, text), tone).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('hintButtonBadge', () => {
  test('centers the button and its hint and reads both out', () => {
    const svg = hintButtonBadge({
      label: 'Archive gadgets',
      icon: 'dismiss',
      tone: 'soft',
      hint: 'Moves every gadget of this shelf to the archive.',
    })
    expectAccessible(svg, 'Archive gadgets: Moves every gadget of this shelf to the archive.')
    expect(svg).toMatchSnapshot()
  })

  test('wraps a long hint and grows taller instead of wider', () => {
    const hint = 'Moves every gadget of this shelf to the archive. '.repeat(4).trim()
    const svg = hintButtonBadge({ label: 'Archive', icon: 'dismiss', hint, maxWidth: 400 })
    expect(widthOf(svg)).toBeLessThanOrEqual(400)
    expect(Number(/ height="(\d+)"/.exec(svg)?.[1])).toBeGreaterThan(28)
    expect(svg.match(/class="ct"/g)?.length).toBeGreaterThan(1)
  })
})

describe('stepsBadge', () => {
  test('draws equal boxes with the running detail and the time left', () => {
    const svg = stepsBadge({
      steps: [
        { label: 'Prepare', state: 'done' },
        { label: 'Review', state: 'running', detail: '2 of 5 parts' },
        { label: 'Cross-check', state: 'pending' },
        { label: 'Verify', state: 'pending' },
        { label: 'Post', state: 'pending' },
      ],
      left: '~5 min left',
    })
    expectAccessible(
      svg,
      'Review steps: Prepare done, Review running (2 of 5 parts, ~5 min left), Cross-check to do, Verify to do, Post to do',
    )
    expect(widthOf(svg)).toBe(PANEL_WIDTH)
    expect(svg.match(/<rect class="s-/g)).toHaveLength(5)
    expect(svg).toContain('>~5 min left</text>')
    expect(svg).toContain('<circle class="g-running"')
    const widths = [
      ...svg.matchAll(/class="s-(?:done|running|pending)" x="[\d.]+" y=".5" width="([\d.]+)"/g),
    ].map((m) => m[1])
    expect(new Set(widths).size).toBe(1)
    expect(svg).toContain('2 of 5 parts')
    const labelYs = [
      ...svg.matchAll(/<text class="t-\w+" x="[\d.]+" y="([\d.]+)"[^>]*font-size="12"/g),
    ]
    expect(new Set(labelYs.map((m) => m[1]))).toEqual(new Set(['19']))
    expect(svg.match(/<circle class="g-pending"[^>]*fill="none"/g)).toHaveLength(3)
    expect(svg).toMatchSnapshot()
  })

  test('draws failed, canceled and skipped steps', () => {
    const svg = stepsBadge({
      steps: [
        { label: 'Prepare', state: 'done' },
        { label: 'Cross-check', state: 'skipped' },
        { label: 'Verify', state: 'failed' },
        { label: 'Post', state: 'canceled' },
      ],
    })
    expect(svg).toContain('class="l-skipped"')
    expect(svg).toContain('class="g-failed"')
    expect(svg).toContain('<rect class="g-canceled"')
    expect(svg).toContain('.s-canceled{fill:#fbf1e4')
    expect(Number(/ height="(\d+)"/.exec(svg)?.[1])).toBe(32)
    const label = /<text class="t-done" x="[\d.]+" y="([\d.]+)"/.exec(svg)?.[1]
    expect(Number(label)).toBe(19)
  })

  test('speaks the words and title it is given', () => {
    const svg = stepsBadge({
      steps: [{ label: 'Préparer', state: 'canceled' }],
      words: {
        done: 'fait',
        running: 'en cours',
        pending: 'à faire',
        failed: 'échoué',
        canceled: 'annulé',
        skipped: 'sauté',
      },
      title: 'Étapes',
    })
    expectAccessible(svg, 'Étapes: Préparer annulé')
  })
})

describe('chipBadge', () => {
  test('is a pill with a dot, unlike a button, and dashed when off', () => {
    const svg = chipBadge({ label: 'Gadget mode off', tone: 'off' })
    expectAccessible(svg, 'Gadget mode off')
    expect(Number(/ height="(\d+)"/.exec(svg)?.[1])).toBe(22)
    expect(svg).toContain('stroke-dasharray')
    expect(svg).toContain('<circle')
    const on = chipBadge({ label: 'Gadget mode on', tone: 'green' })
    expect(on).not.toContain('stroke-dasharray')
    expect(on).toMatchSnapshot()
  })
})

describe('splitBadge', () => {
  test('draws one bar segment and one legend entry per row', () => {
    const svg = splitBadge({
      rows: [
        { name: 'Widgets', minutes: 6, detail: '6 min · 3 files' },
        { name: 'Shapes', minutes: 3, detail: '3 min · 2 files' },
        { name: 'Tests', minutes: 1, detail: '1 min · 1 file' },
      ],
    })
    expectAccessible(svg, 'Widgets 6 min · 3 files, Shapes 3 min · 2 files, Tests 1 min · 1 file')
    expect(widthOf(svg)).toBe(PANEL_WIDTH)
    expect(svg).toContain('>Widgets<')
  })
})

describe('cardBadge', () => {
  test('draws the lead, chips, note and button and reads them all out', () => {
    const svg = cardBadge({
      tone: 'violet',
      icon: 'sparkle',
      lead: 'This shelf asked for gadgets 9 times.',
      body: 'The widgets used these tools:',
      chips: [
        { name: 'gadget_count', count: 4 },
        { name: 'shape_docs', count: 5 },
      ],
      note: 'For example: how `some-lib` is used.',
      button: { label: 'Open the shelf', icon: 'link' },
    })
    expectAccessible(
      svg,
      'This shelf asked for gadgets 9 times. The widgets used these tools: gadget_count ×4, shape_docs ×5 For example: how some-lib is used. Open the shelf',
    )
    expect(svg).toContain('font-weight="600">This shelf asked for gadgets 9 times.</tspan>')
    const button = /<g transform="translate\(([\d.]+) ([\d.]+)\)"><rect class="bg"/.exec(svg)
    const note = Number(/<text class="kn" x="40" y="([\d.]+)"/.exec(svg)?.[1])
    expect(Number(button?.[1])).toBe(40)
    expect(Number(button?.[2])).toBeGreaterThan(note)
    expect(svg).toMatchSnapshot()
  })

  test('wraps Cyrillic text within the card', () => {
    const body =
      'Подключите сервер, и ваш агент получит пакеты, документацию и уязвимости. '.repeat(3)
    const svg = cardBadge({ tone: 'amber', icon: 'warning', lead: 'Нет правил.', body, width: 400 })
    expect(widthOf(svg)).toBe(400)
    expect(svg.match(/<text class="kt"/g)?.length).toBeGreaterThan(3)
  })
})

describe('bannerBadge', () => {
  test('puts the action on the right', () => {
    const svg = bannerBadge({
      tone: 'violet',
      icon: 'link',
      text: 'Gadgets can help.',
      action: 'Connect ›',
    })
    expectAccessible(svg, 'Gadgets can help. Connect ›')
    expect(svg).toContain('text-anchor="end"')
    expect(svg).toMatchSnapshot()
  })
})

describe('wrapText', () => {
  test('breaks between words and keeps every word', () => {
    const lines = wrapText('one two three four five six seven', 60, { size: 13 })
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join(' ')).toBe('one two three four five six seven')
    for (const line of lines) expect(textWidth(line, { size: 13 })).toBeLessThanOrEqual(60)
  })

  test('cuts a word wider than a line', () => {
    const lines = wrapText('x'.repeat(40), 50, { size: 13 })
    expect(lines.join('')).toBe('x'.repeat(40))
    expect(lines.length).toBeGreaterThan(1)
  })

  test('keeps the face of each run across lines', () => {
    const lines = wrapRuns(
      [{ text: 'Bold lead here. ', weight: 600 }, { text: 'plain words follow' }],
      90,
      13,
    )
    expect(lines[0]?.runs[0]?.weight).toBe(600)
    expect(lines.at(-1)?.runs.at(-1)?.weight).toBeUndefined()
  })

  test('measures Cyrillic letters like Latin ones of the same width', () => {
    expect(textWidth('Ж', { size: 13 })).toBe(textWidth('W', { size: 13 }))
    expect(textWidth('о', { size: 13, weight: 600 })).toBe(
      textWidth('o', { size: 13, weight: 600 }),
    )
    expect(textWidth('Привет', { size: 13 })).toBeLessThan(textWidth('ЖЖЖЖЖЖ', { size: 13 }))
  })
})
