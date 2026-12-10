import { expect, test } from 'bun:test'

import {
  BUTTON_SEPARATOR,
  buttonMarkdown,
  buttonRow,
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
