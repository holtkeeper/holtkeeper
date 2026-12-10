import { describe, expect, test } from 'bun:test'

import {
  BUTTON_ICONS,
  PILL_PADDING,
  buttonBadge,
  countButtonBadge,
  countButtonLayout,
  formatElapsed,
  formatMinutes,
  releaseBadge,
  statusBadge,
  timeBadge,
  type ReviewState,
} from './badges.ts'
import { textWidth } from './text.ts'

const widthOf = (svg: string) => Number(/ width="([\d.]+)"/.exec(svg)?.[1])

const expectAccessible = (svg: string, label: string) => {
  expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" role="img"')
  expect(svg).toContain(`aria-label="${label}"`)
  expect(svg).toContain(`<title>${label}</title>`)
  expect(svg).toContain('@media (prefers-color-scheme: dark)')
}

describe('textWidth', () => {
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
    expect(textWidth('ab', { size: 10, mono: true })).toBe(12)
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
    const translated = statusBadge({
      state: 'reviewing',
      agentsRunning: 1,
      agentsTotal: 2,
      elapsedMs: 0,
      findings: 1,
      labels: { state: 'Prüfung', agents: '1 von 2 Agenten', findings: '1 Befund' },
    })
    expect(translated).toContain(
      'aria-label="Review status: prüfung, 1 von 2 Agenten, 0m 00s, 1 Befund"',
    )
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
    expect(ok).toContain('fill:#0f8a5a')
    const partial = releaseBadge({
      label: 'Suggested',
      version: '2.14.0',
      counts: '6 MRs · 5 tasks',
      status: '4 of 6 reviewed',
      ok: false,
    })
    expect(partial).toContain('fill:#9a5b00')
    expect(partial).toMatchSnapshot()
  })
})
