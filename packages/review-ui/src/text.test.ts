import { expect, test } from 'bun:test'

import { escapeXml } from './text.ts'

test('escapeXml escapes markup and drops characters XML forbids', () => {
  expect(escapeXml(`<a b="c">&'</a>`)).toBe('&lt;a b=&quot;c&quot;&gt;&amp;&apos;&lt;/a&gt;')
  expect(escapeXml('a\u0000b\u0007c\ud800d\tok')).toBe('abcd\tok')
  expect(escapeXml('Größe 😀')).toBe('Größe 😀')
})
