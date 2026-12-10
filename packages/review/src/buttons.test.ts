import { expect, test } from 'bun:test'

import { BUTTON_SEPARATOR, buttonMarkdown, buttonRow, linkLine } from './buttons.ts'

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
  const row = buttonRow([open, sync], [linkLine([open, sync]), '', '<sub>Shown once.</sub>'])
  expect(row.split('<br>\n')).toEqual([
    `${buttonMarkdown(open)}${BUTTON_SEPARATOR}${buttonMarkdown(sync)}`,
    '<sub>[Open widget](https://panel.test/w) · [Sync shapes](https://panel.test/s)</sub>',
    '<sub>Shown once.</sub>',
  ])
  expect(row).not.toContain('\n\n')
})

test('a button without an image is a bold link; nothing to show is empty', () => {
  expect(buttonMarkdown({ label: 'Go', href: 'https://panel.test/go' })).toBe(
    '**[Go](https://panel.test/go)**',
  )
  expect(buttonRow([])).toBe('')
  expect(linkLine([])).toBe('')
  expect(buttonRow([], '<sub>Only this.</sub>')).toBe('<sub>Only this.</sub>')
})
