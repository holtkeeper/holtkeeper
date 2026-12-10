import { expect, test } from 'bun:test'

import {
  BUTTON_SEPARATOR,
  buttonMarkdown,
  buttonRow,
  hintMarkdown,
  imageMarkdown,
  linkedImage,
  versionedUrl,
} from './buttons.ts'

const open = {
  label: 'Open widget',
  href: 'https://panel.test/w',
  image: 'https://panel.test/w.svg',
}
const sync = {
  label: 'Sync shapes',
  href: 'https://panel.test/s',
  image: 'https://panel.test/s.svg',
}

test('buttons sit in one paragraph about 8 px apart, wrapping after the separator', () => {
  expect(BUTTON_SEPARATOR).toBe('&nbsp; ')
  expect(buttonRow([open, sync])).toBe(
    '[![Open widget](https://panel.test/w.svg)](https://panel.test/w)&nbsp; [![Sync shapes](https://panel.test/s.svg)](https://panel.test/s)',
  )
  expect(buttonRow([open, sync])).not.toContain('\n')
})

test('the lines under a row stay in its paragraph after <br>', () => {
  const row = buttonRow([open, sync], ['', '<sub>Shown once.</sub>'])
  expect(row.split('<br>\n')).toEqual([
    `${buttonMarkdown(open)}${BUTTON_SEPARATOR}${buttonMarkdown(sync)}`,
    '<sub>Shown once.</sub>',
  ])
  expect(row).not.toContain('\n\n')
})

test('each hint follows its own button as small raised text that wraps as a whole', () => {
  expect(hintMarkdown(' Opens the widget form. ')).toBe(
    '<sup>Opens\u00a0the\u00a0widget\u00a0form.</sup>',
  )
  const row = buttonRow([
    { ...open, hint: 'or write `/widget open`' },
    sync,
    { label: 'Go', href: 'https://panel.test/go', hint: 'Leaves now.' },
  ])
  expect(row).toBe(
    [
      `${buttonMarkdown(open)} <sup>or\u00a0write\u00a0\`/widget\u00a0open\`</sup>`,
      buttonMarkdown(sync),
      '**[Go](https://panel.test/go)** <sup>Leaves\u00a0now.</sup>',
    ].join(BUTTON_SEPARATOR),
  )
  expect(row).not.toContain('\n')
  expect(buttonRow([{ ...open, hint: ' ' }])).toBe(buttonMarkdown(open))
})

test('a button without an image is a bold link; nothing to show is empty', () => {
  expect(buttonMarkdown({ label: 'Go', href: 'https://panel.test/go' })).toBe(
    '**[Go](https://panel.test/go)**',
  )
  expect(buttonRow([])).toBe('')
  expect(buttonRow([], '<sub>Only this.</sub>')).toBe('<sub>Only this.</sub>')
})

test('an image is markdown, linked when it has a target', () => {
  expect(imageMarkdown('Widget', 'https://panel.test/w.svg')).toBe(
    '![Widget](https://panel.test/w.svg)',
  )
  expect(linkedImage('Widget', 'https://panel.test/w.svg', 'https://panel.test')).toBe(
    '[![Widget](https://panel.test/w.svg)](https://panel.test)',
  )
})

test('a versioned URL follows the state it names and nothing else', () => {
  const first = versionedUrl('https://panel.test/w.svg', 'dr ~6')
  expect(first).toMatch(/^https:\/\/panel\.test\/w\.svg\?v=[0-9a-z]+$/)
  expect(versionedUrl('https://panel.test/w.svg', 'dr ~6')).toBe(first)
  expect(versionedUrl('https://panel.test/w.svg', 'dr ~5')).not.toBe(first)
  expect(versionedUrl('https://panel.test/w.svg?x=1', 'dr ~6')).toMatch(/\?x=1&v=/)
})
