import { describe, expect, test } from 'bun:test'

import {
  BUTTON_GEOMETRY,
  BUTTON_ICONS,
  PILL_PADDING,
  buttonBadge,
  buttonWidth,
  countButtonBadge,
  countButtonLayout,
  formatElapsed,
  formatMinutes,
  countersBadge,
  releaseBadge,
  statusBadge,
  timeBadge,
  type ReviewState,
} from './badges.ts'
import { BADGE_FONT, textWidth } from './text.ts'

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
    expect(widthOf(svg)).toBeGreaterThanOrEqual(3 * 92 + 2 * 8)
  })
})
