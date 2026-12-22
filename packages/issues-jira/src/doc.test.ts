import { describe, expect, test } from 'bun:test'

import { type JiraDoc, renderJiraAdf, renderJiraWiki } from './doc.ts'

const sampleDoc: JiraDoc = {
  blocks: [
    {
      kind: 'paragraph',
      content: [
        { kind: 'lozenge', text: 'TEST IT', tone: 'danger' },
        { kind: 'text', text: ' ' },
        { kind: 'text', text: 'Checkout total rounding changed.', strong: true },
      ],
    },
    {
      kind: 'panel',
      tone: 'warning',
      title: 'Attention before testing',
      blocks: [
        {
          kind: 'bullets',
          items: [
            [
              { kind: 'text', text: 'Open merge request ' },
              {
                kind: 'link',
                text: '!42',
                href: 'https://git.example.com/acme/checkout-web/-/merge_requests/42',
                code: true,
              },
            ],
          ],
        },
      ],
    },
    {
      kind: 'table',
      headers: ['Repository', 'Change', 'Scope'],
      rows: [
        [
          [{ kind: 'text', text: 'acme/checkout-web', code: true }],
          [
            {
              kind: 'link',
              text: '!42 Round cart totals',
              href: 'https://git.example.com/acme/checkout-web/-/merge_requests/42',
            },
          ],
          [{ kind: 'text', text: '+48 / -12', muted: true }],
        ],
      ],
    },
    {
      kind: 'expand',
      title: 'Manual test cases (1)',
      blocks: [
        {
          kind: 'ordered',
          items: [
            [{ kind: 'text', text: 'Add three discounted items to the cart' }],
            [{ kind: 'text', text: 'Verify total matches invoice sum' }],
          ],
        },
      ],
    },
  ],
}

describe('renderJiraAdf', () => {
  test('renders status lozenges, panels, tables, links and expand sections', () => {
    const adf = renderJiraAdf(sampleDoc)
    expect(adf.type).toBe('doc')
    expect(adf.version).toBe(1)
    const content = adf.content as Record<string, unknown>[]
    expect(content.map((node) => node.type)).toEqual(['paragraph', 'panel', 'table', 'expand'])
    const firstParagraph = content[0]?.content as Record<string, unknown>[]
    expect(firstParagraph[0]).toEqual({
      type: 'status',
      attrs: { text: 'TEST IT', color: 'red' },
    })
  })

  test('drops unsafe link protocols down to plain text', () => {
    const adf = renderJiraAdf({
      blocks: [
        {
          kind: 'paragraph',
          content: [{ kind: 'link', text: 'bad', href: 'javascript:alert(1)' }],
        },
      ],
    })
    const paragraph = (adf.content as Record<string, unknown>[])[0]
    expect(paragraph?.content).toEqual([{ type: 'text', text: 'bad' }])
  })
})

describe('renderJiraWiki', () => {
  test('renders wiki markup and escapes special characters inside cells and text', () => {
    const wiki = renderJiraWiki(sampleDoc)
    expect(wiki).toContain('{status:colour=Red|title=TEST IT}')
    expect(wiki).toContain(
      '{panel:borderColor=#ffab00|bgColor=#fffae6|title=Attention before testing}',
    )
    expect(wiki).toContain('||Repository||Change||Scope||')
    expect(wiki).toContain(
      '[!42 Round cart totals|https://git.example.com/acme/checkout-web/-/merge_requests/42]',
    )
    expect(wiki).toContain('{expand:Manual test cases (1)}')
  })

  test('neutralizes macro and table injection in untrusted text', () => {
    const wiki = renderJiraWiki({
      blocks: [
        {
          kind: 'table',
          headers: ['Title'],
          rows: [[[{ kind: 'text', text: 'a | b {code} [x]' }]]],
        },
      ],
    })
    expect(wiki).toContain('a \\| b \\{code\\} \\[x\\]')
  })
})
