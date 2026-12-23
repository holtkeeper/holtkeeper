/** Tone of a Jira status lozenge. */
export type JiraLozengeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

/** Tone of a Jira callout panel. */
export type JiraPanelTone = 'info' | 'warning' | 'note'

/** Inline content within a Jira paragraph, list item or table cell. */
export type JiraInline =
  | { kind: 'text'; text: string; strong?: boolean; code?: boolean; muted?: boolean }
  | { kind: 'link'; text: string; href: string; code?: boolean }
  | { kind: 'lozenge'; text: string; tone: JiraLozengeTone }
  | { kind: 'mention'; id: string; text: string }

/** Block-level content of a structured Jira comment. */
export type JiraBlock =
  | { kind: 'paragraph'; content: readonly JiraInline[] }
  | { kind: 'heading'; level: 3 | 4; text: string }
  | { kind: 'bullets'; items: readonly (readonly JiraInline[])[] }
  | { kind: 'ordered'; items: readonly (readonly JiraInline[])[] }
  | {
      kind: 'panel'
      tone: JiraPanelTone
      title?: string
      blocks: readonly JiraBlock[]
    }
  | {
      kind: 'table'
      headers: readonly string[]
      rows: readonly (readonly (readonly JiraInline[])[])[]
    }
  | { kind: 'expand'; title: string; blocks: readonly JiraBlock[] }
  | { kind: 'rule' }

/** Provider-neutral structured document for Jira Cloud (ADF) and Data Center (Wiki markup). */
export interface JiraDoc {
  blocks: readonly JiraBlock[]
}

const HTTP_URL = /^https?:\/\/\S+$/u

const adfLozengeColor: Record<JiraLozengeTone, string> = {
  neutral: 'neutral',
  info: 'blue',
  success: 'green',
  warning: 'yellow',
  danger: 'red',
}

const wikiLozengeColor: Record<JiraLozengeTone, string> = {
  neutral: 'Grey',
  info: 'Blue',
  success: 'Green',
  warning: 'Yellow',
  danger: 'Red',
}

const wikiPanelColor: Record<JiraPanelTone, { border: string; bg: string }> = {
  info: { border: '#4c9aff', bg: '#deebff' },
  warning: { border: '#ffab00', bg: '#fffae6' },
  note: { border: '#6554c0', bg: '#eae6ff' },
}

function renderAdfInline(node: JiraInline): Record<string, unknown>[] {
  if (node.kind === 'mention') {
    const id = node.id.trim()
    if (!id) return []
    const label = node.text.trim()
    return [
      {
        type: 'mention',
        attrs: {
          id,
          ...(label ? { text: label.startsWith('@') ? label : `@${label}` } : {}),
        },
      },
    ]
  }
  if (node.kind === 'lozenge') {
    const label = node.text.trim()
    if (!label) return []
    return [
      {
        type: 'status',
        attrs: { text: label.slice(0, 80), color: adfLozengeColor[node.tone] },
      },
    ]
  }
  if (node.kind === 'link') {
    if (!node.text) return []
    if (!HTTP_URL.test(node.href)) {
      return renderAdfInline({
        kind: 'text',
        text: node.text,
        ...(node.code ? { code: true } : {}),
      })
    }
    const marks: Record<string, unknown>[] = [{ type: 'link', attrs: { href: node.href } }]
    if (node.code) marks.push({ type: 'code' })
    return [{ type: 'text', text: node.text, marks }]
  }
  if (!node.text) return []
  const marks: Record<string, unknown>[] = []
  if (node.code) {
    marks.push({ type: 'code' })
  } else {
    if (node.strong) marks.push({ type: 'strong' })
    if (node.muted) marks.push({ type: 'textColor', attrs: { color: '#6b778c' } })
  }
  return [
    marks.length ? { type: 'text', text: node.text, marks } : { type: 'text', text: node.text },
  ]
}

const renderAdfInlines = (nodes: readonly JiraInline[]) => nodes.flatMap(renderAdfInline)

function adfParagraph(nodes: readonly JiraInline[]): Record<string, unknown> {
  const content = renderAdfInlines(nodes)
  return { type: 'paragraph', content: content.length ? content : [{ type: 'text', text: ' ' }] }
}

function renderAdfBlock(block: JiraBlock, nested = false): Record<string, unknown>[] {
  switch (block.kind) {
    case 'paragraph': {
      const content = renderAdfInlines(block.content)
      return content.length ? [{ type: 'paragraph', content }] : []
    }
    case 'heading':
      return block.text.trim()
        ? [
            {
              type: 'heading',
              attrs: { level: block.level },
              content: [{ type: 'text', text: block.text.trim() }],
            },
          ]
        : []
    case 'bullets':
      return block.items.length
        ? [
            {
              type: 'bulletList',
              content: block.items.map((item) => ({
                type: 'listItem',
                content: [adfParagraph(item)],
              })),
            },
          ]
        : []
    case 'ordered':
      return block.items.length
        ? [
            {
              type: 'orderedList',
              content: block.items.map((item) => ({
                type: 'listItem',
                content: [adfParagraph(item)],
              })),
            },
          ]
        : []
    case 'panel': {
      const inner = [
        ...(block.title ? [adfParagraph([{ kind: 'text', text: block.title, strong: true }])] : []),
        ...block.blocks.flatMap((child) => renderAdfBlock(child, true)),
      ]
      if (!inner.length) return []
      return nested ? inner : [{ type: 'panel', attrs: { panelType: block.tone }, content: inner }]
    }
    case 'table': {
      if (!block.headers.length || !block.rows.length) return []
      const cols = block.headers.length
      const headerRow = {
        type: 'tableRow',
        content: block.headers.map((header) => ({
          type: 'tableHeader',
          content: [adfParagraph([{ kind: 'text', text: header, strong: true }])],
        })),
      }
      const bodyRows = block.rows.map((row) => ({
        type: 'tableRow',
        content: Array.from({ length: cols }, (_, index) => ({
          type: 'tableCell',
          content: [adfParagraph(row[index] ?? [])],
        })),
      }))
      return [{ type: 'table', content: [headerRow, ...bodyRows] }]
    }
    case 'expand': {
      const inner = block.blocks.flatMap((child) => renderAdfBlock(child, true))
      if (!inner.length) return []
      if (nested) {
        return [adfParagraph([{ kind: 'text', text: block.title, strong: true }]), ...inner]
      }
      return [{ type: 'expand', attrs: { title: block.title }, content: inner }]
    }
    case 'rule':
      return [{ type: 'rule' }]
    default:
      return block
  }
}

/** Renders `doc` as an Atlassian Document Format v1 object for Jira Cloud REST v3. */
export function renderJiraAdf(doc: JiraDoc): Record<string, unknown> {
  const content = doc.blocks.flatMap((block) => renderAdfBlock(block))
  return {
    version: 1,
    type: 'doc',
    content: content.length ? content : [{ type: 'paragraph', content: [] }],
  }
}

const escapeWikiText = (text: string) =>
  text
    .replaceAll('\\', '\\\\')
    .replaceAll('{', '\\{')
    .replaceAll('}', '\\}')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('|', '\\|')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('~', '\\~')
    .replaceAll('^', '\\^')

const singleLine = (text: string) => text.replaceAll(/\s+/gu, ' ').trim()

function renderWikiInline(node: JiraInline, inTable = false): string {
  const clean = (value: string) => (inTable ? singleLine(value) : value.replaceAll('\r\n', '\n'))
  if (node.kind === 'mention') {
    const id = singleLine(node.id).replaceAll(/[\]|{}]/gu, '')
    return id ? `[~${id}]` : ''
  }
  if (node.kind === 'lozenge') {
    const label = singleLine(node.text).replaceAll(/[|}[\]{}]/gu, '')
    return label ? `{status:colour=${wikiLozengeColor[node.tone]}|title=${label}}` : ''
  }
  if (node.kind === 'link') {
    const label = escapeWikiText(singleLine(node.text))
    if (!label) return ''
    if (!HTTP_URL.test(node.href)) return node.code ? `{{${label}}}` : label
    const safeHref = node.href.replaceAll(/[\]|{}]/gu, encodeURIComponent)
    return `[${label}|${safeHref}]`
  }
  const value = clean(node.text)
  if (!value) return ''
  const escaped = escapeWikiText(value)
  if (node.code) return `{{${escaped}}}`
  if (node.strong) return `*${escaped}*`
  if (node.muted) return `{color:#6b778c}${escaped}{color}`
  return escaped
}

const renderWikiInlines = (nodes: readonly JiraInline[], inTable = false) =>
  nodes.map((node) => renderWikiInline(node, inTable)).join('')

function renderWikiBlock(block: JiraBlock): string {
  switch (block.kind) {
    case 'paragraph':
      return renderWikiInlines(block.content).trim()
    case 'heading':
      return block.text.trim() ? `h${block.level}. ${escapeWikiText(singleLine(block.text))}` : ''
    case 'bullets':
      return block.items.map((item) => `* ${renderWikiInlines(item, true)}`).join('\n')
    case 'ordered':
      return block.items.map((item) => `# ${renderWikiInlines(item, true)}`).join('\n')
    case 'panel': {
      const inner = block.blocks.map(renderWikiBlock).filter(Boolean).join('\n\n')
      if (!inner) return ''
      const colors = wikiPanelColor[block.tone]
      const title = block.title ? `|title=${singleLine(block.title).replaceAll(/[|{}]/gu, '')}` : ''
      return `{panel:borderColor=${colors.border}|bgColor=${colors.bg}${title}}\n${inner}\n{panel}`
    }
    case 'table': {
      if (!block.headers.length || !block.rows.length) return ''
      const cols = block.headers.length
      const head = `||${block.headers.map((h) => escapeWikiText(singleLine(h)) || ' ').join('||')}||`
      const rows = block.rows.map((row) => {
        const cells = Array.from({ length: cols }, (_, index) => {
          const text = renderWikiInlines(row[index] ?? [], true).trim()
          return text || ' '
        })
        return `|${cells.join('|')}|`
      })
      return [head, ...rows].join('\n')
    }
    case 'expand': {
      const inner = block.blocks.map(renderWikiBlock).filter(Boolean).join('\n\n')
      if (!inner) return ''
      const title = singleLine(block.title).replaceAll(/[|{}]/gu, '')
      return `{expand:${title || 'Details'}}\n${inner}\n{expand}`
    }
    case 'rule':
      return '----'
    default:
      return block
  }
}

/** Renders `doc` as Jira Wiki Markup for Jira Data Center / Server REST v2. */
export function renderJiraWiki(doc: JiraDoc): string {
  return doc.blocks.map(renderWikiBlock).filter(Boolean).join('\n\n')
}
