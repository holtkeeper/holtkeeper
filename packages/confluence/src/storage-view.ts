import { decodeEntities, escapeAttribute, escapeText, safeHref } from './xml.ts'

export interface ConfluenceHeading {
  level: number
  title: string
  slug: string
}

const stripTags = (html: string): string =>
  decodeEntities(html.replace(/<[^>]+>/gu, ' '))
    .replace(/\s+/gu, ' ')
    .trim()

export function slugifyHeading(text: string): string {
  return decodeEntities(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, '')
    .trim()
    .replace(/[\s_-]+/gu, '-')
}

export function extractHeadingList(storageXhtml: string): ConfluenceHeading[] {
  const out: ConfluenceHeading[] = []
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu
  for (const match of storageXhtml.matchAll(re)) {
    const level = Number(match[1])
    const title = stripTags(match[2]!)
    if (!title) continue
    out.push({ level, title, slug: slugifyHeading(title) })
  }
  return out
}

const parseParamMap = (xml: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const ownOnly = xml
    .replace(/<ac:rich-text-body\b[^>]*>[\s\S]*?<\/ac:rich-text-body>/giu, '')
    .replace(/<ac:plain-text-body\b[^>]*>[\s\S]*?<\/ac:plain-text-body>/giu, '')
  const re = /<ac:parameter\b[^>]*\bac:name="([^"]*)"[^>]*>([\s\S]*?)<\/ac:parameter>/giu
  for (const match of ownOnly.matchAll(re)) {
    out[match[1]!.toLowerCase()] = stripTags(match[2]!)
  }
  return out
}

const unwrapCdata = (raw: string): string => {
  const cdataMatch = /<!\[CDATA\[([\s\S]*?)\]\]>/u.exec(raw)
  return cdataMatch ? cdataMatch[1]! : decodeEntities(raw)
}

const extractRichBody = (xml: string): string => {
  const body = /<ac:rich-text-body\b[^>]*>([\s\S]*?)<\/ac:rich-text-body>/iu.exec(xml)
  return body ? body[1]! : ''
}

const extractPlainBody = (xml: string): string => {
  const body = /<ac:plain-text-body\b[^>]*>([\s\S]*?)<\/ac:plain-text-body>/iu.exec(xml)
  return body ? unwrapCdata(body[1]!) : ''
}

function replaceBalancedMacros(
  input: string,
  replacer: (name: string, inner: string) => string,
): string {
  let out = ''
  let cursor = 0
  const openRe = /<ac:structured-macro\b[^>]*\bac:name="([^"]+)"[^>]*>/giu
  while (cursor < input.length) {
    openRe.lastIndex = cursor
    const open = openRe.exec(input)
    if (!open) {
      out += input.slice(cursor)
      break
    }
    const start = open.index
    const name = open[1]!.toLowerCase()
    const tagEnd = start + open[0].length
    if (open[0].endsWith('/>')) {
      out += input.slice(cursor, start) + replacer(name, '')
      cursor = tagEnd
      continue
    }
    let depth = 1
    let scan = tagEnd
    const tokenRe = /<\/?ac:structured-macro\b[^>]*>/giu
    let closeStart = -1
    let closeEnd = input.length
    while (depth > 0) {
      tokenRe.lastIndex = scan
      const tok = tokenRe.exec(input)
      if (!tok) break
      if (tok[0].startsWith('</')) {
        depth -= 1
        if (depth === 0) {
          closeStart = tok.index
          closeEnd = tok.index + tok[0].length
        }
      } else if (!tok[0].endsWith('/>')) {
        depth += 1
      }
      scan = tok.index + tok[0].length
    }
    if (closeStart === -1) {
      out += input.slice(cursor, tagEnd)
      cursor = tagEnd
      continue
    }
    out += input.slice(cursor, start) + replacer(name, input.slice(tagEnd, closeStart))
    cursor = closeEnd
  }
  return out
}

function tableToMarkdown(tableHtml: string): string {
  const rows: string[][] = []
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells: string[] = []
    for (const cellMatch of rowMatch[1]!.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/giu)) {
      cells.push(
        storageInlineToMarkdown(cellMatch[1]!)
          .replace(/\s*\n+\s*/gu, ' ')
          .replaceAll('|', '\\|')
          .trim(),
      )
    }
    if (cells.length) rows.push(cells)
  }
  if (!rows.length) return ''
  const cols = Math.max(...rows.map((r) => r.length))
  const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? '')
  const header = pad(rows[0]!)
  const sep = header.map(() => '---')
  const lines = [`| ${header.join(' | ')} |`, `| ${sep.join(' | ')} |`]
  for (const row of rows.slice(1)) lines.push(`| ${pad(row).join(' | ')} |`)
  return `\n\n${lines.join('\n')}\n\n`
}

function storageInlineToMarkdown(input: string): string {
  let text = input
  text = text.replace(/<br\s*\/?>/giu, '\n')
  text = text.replace(
    /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/giu,
    (_, href: string, inner: string) => {
      const label = storageInlineToMarkdown(inner).trim() || href
      const safe = safeHref(decodeEntities(href))
      return safe ? `[${label}](${safe})` : label
    },
  )
  text = text.replace(
    /<code\b[^>]*>([\s\S]*?)<\/code>/giu,
    (_, inner: string) => `\`${stripTags(inner)}\``,
  )
  text = text.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/giu, (_, inner: string) => {
    const trimmed = storageInlineToMarkdown(inner).trim()
    return trimmed ? `**${trimmed}**` : ''
  })
  text = text.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/giu, (_, inner: string) => {
    const trimmed = storageInlineToMarkdown(inner).trim()
    return trimmed ? `*${trimmed}*` : ''
  })
  text = text.replace(
    /<(?:del|s|strike)\b[^>]*>([\s\S]*?)<\/(?:del|s|strike)>/giu,
    (_, inner: string) => {
      const trimmed = storageInlineToMarkdown(inner).trim()
      return trimmed ? `~~${trimmed}~~` : ''
    },
  )
  text = text.replace(/<ac:link\b[^>]*>([\s\S]*?)<\/ac:link>/giu, (_, inner: string) => {
    const pageTitle = /<ri:page\b[^>]*\bri:content-title="([^"]+)"/iu.exec(inner)?.[1]
    const userKey = /<ri:user\b[^>]*\bri:(?:account-id|username|userkey)="([^"]+)"/iu.exec(
      inner,
    )?.[1]
    const label =
      /<ac:(?:plain-text-link-body|link-body)\b[^>]*>([\s\S]*?)<\/ac:(?:plain-text-link-body|link-body)>/iu.exec(
        inner,
      )?.[1]
    if (label) return stripTags(unwrapCdata(label))
    if (pageTitle) return decodeEntities(pageTitle)
    if (userKey) return `@${decodeEntities(userKey)}`
    return ''
  })
  text = text.replace(/<ac:image\b[^>]*>([\s\S]*?)<\/ac:image>/giu, (_, inner: string) => {
    const filename = /<ri:attachment\b[^>]*\bri:filename="([^"]+)"/iu.exec(inner)?.[1]
    const url = /<ri:url\b[^>]*\bri:value="([^"]+)"/iu.exec(inner)?.[1]
    if (filename) return `![${decodeEntities(filename)}](attachment:${decodeEntities(filename)})`
    if (url) return `![image](${decodeEntities(url)})`
    return ''
  })
  return decodeEntities(text.replace(/<[^>]+>/gu, '')).replace(/[ \t]+\n/gu, '\n')
}

export function storageToMarkdown(storageXhtml: string): string {
  const codeBlocks: string[] = []
  const stashCode = (block: string) => {
    const id = codeBlocks.length
    codeBlocks.push(block)
    return `\n\n__HK_CODE_${id}__\n\n`
  }

  const sanitized = storageXhtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, '')

  let work = replaceBalancedMacros(sanitized, (name, inner) => {
    const params = parseParamMap(inner)
    if (name === 'code' || name === 'noformat') {
      const lang = name === 'code' ? (params['language'] ?? '') : ''
      const content = extractPlainBody(inner)
      return stashCode(`\`\`\`${lang}\n${content.replace(/\n$/u, '')}\n\`\`\``)
    }
    if (name === 'toc' || name === 'anchor') return ''
    if (name === 'status') {
      return params['title'] ? `[STATUS: ${params['title'].toUpperCase()}]` : ''
    }
    if (name === 'jira') {
      return params['key'] ? `\`${params['key']}\`` : ''
    }
    if (
      name === 'info' ||
      name === 'note' ||
      name === 'warning' ||
      name === 'tip' ||
      name === 'panel'
    ) {
      const body = storageToMarkdown(extractRichBody(inner)).trim()
      const label = params['title'] || name.toUpperCase()
      const quoted = body
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      return `\n\n> **${label}**\n${quoted}\n\n`
    }
    if (name === 'expand') {
      const title = params['title'] || 'Details'
      const body = storageToMarkdown(extractRichBody(inner)).trim()
      return `\n\n**${title}**\n\n${body}\n\n`
    }
    if (name === 'drawio' || name === 'gliffy') {
      const rawDiagram = (
        params['diagramname'] ??
        params['name'] ??
        params['diagramdisplayname']
      )?.trim()
      if (rawDiagram) {
        const pngName = /\.(?:png|jpe?g|webp|gif)$/iu.test(rawDiagram)
          ? rawDiagram
          : `${rawDiagram}.png`
        return `\n\n![${rawDiagram}](attachment:${pngName})\n\n`
      }
    }
    const rich = extractRichBody(inner)
    return rich ? storageToMarkdown(rich) : extractPlainBody(inner)
  })

  work = work.replace(/<ac:task-list\b[^>]*>([\s\S]*?)<\/ac:task-list>/giu, (_, inner: string) => {
    const items: string[] = []
    for (const task of inner.matchAll(/<ac:task\b[^>]*>([\s\S]*?)<\/ac:task>/giu)) {
      const status = /<ac:task-status>([\s\S]*?)<\/ac:task-status>/iu
        .exec(task[1]!)?.[1]
        ?.trim()
        .toLowerCase()
      const body = /<ac:task-body>([\s\S]*?)<\/ac:task-body>/iu.exec(task[1]!)?.[1] ?? ''
      items.push(`- [${status === 'complete' ? 'x' : ' '}] ${storageInlineToMarkdown(body).trim()}`)
    }
    return `\n\n${items.join('\n')}\n\n`
  })

  work = work.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/giu, (_, inner: string) =>
    stashCode(
      `\`\`\`\n${decodeEntities(inner.replace(/<[^>]+>/gu, '')).replace(/\n$/u, '')}\n\`\`\``,
    ),
  )
  work = work.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/giu, (whole) => tableToMarkdown(whole))
  work = work.replace(/<hr\s*\/?>/giu, '\n\n---\n\n')
  work = work.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu, (_, lvl: string, inner: string) => {
    const title = storageInlineToMarkdown(inner).replace(/\s+/gu, ' ').trim()
    return title ? `\n\n${'#'.repeat(Number(lvl))} ${title}\n\n` : ''
  })
  work = work.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/giu, (_, inner: string) => {
    const quoted = storageToMarkdown(inner)
      .trim()
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    return `\n\n${quoted}\n\n`
  })
  work = work.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/giu, (_, inner: string) => {
    let idx = 0
    const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)].map((m) => {
      idx += 1
      return `${idx}. ${storageInlineToMarkdown(m[1]!).replace(/\n+/gu, ' ').trim()}`
    })
    return `\n\n${items.join('\n')}\n\n`
  })
  work = work.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/giu, (_, inner: string) => {
    const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)].map(
      (m) => `- ${storageInlineToMarkdown(m[1]!).replace(/\n+/gu, ' ').trim()}`,
    )
    return `\n\n${items.join('\n')}\n\n`
  })
  work = work.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/giu, (_, inner: string) => {
    const content = storageInlineToMarkdown(inner).trim()
    return content ? `\n\n${content}\n\n` : '\n'
  })

  let md = storageInlineToMarkdown(work)
  md = md.replace(/__HK_CODE_(\d+)__/gu, (_, id: string) => codeBlocks[Number(id)] ?? '')
  return md.replace(/\n{3,}/gu, '\n\n').trim()
}

const ALLOWED_HTML = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'em',
  'u',
  's',
  'del',
  'sub',
  'sup',
  'code',
  'pre',
  'blockquote',
  'a',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'br',
  'hr',
])

const DROP_HTML = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'noscript',
  'template',
  'head',
  'title',
])

const STATUS_TONE: Record<string, string> = {
  green: 'ok',
  yellow: 'warn',
  red: 'bad',
  blue: 'info',
  grey: '',
  purple: 'code',
}

const CALLOUT_TONE: Record<string, string> = {
  info: 'info',
  note: 'note',
  warning: 'warn',
  tip: 'ok',
  panel: '',
}

const htmlAttr = (raw: string, attrName: string): string | undefined => {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'iu')
  const match = re.exec(raw)
  return match ? decodeEntities(match[1] ?? match[2] ?? '') : undefined
}

const stashBlock = (blocks: string[], html: string): string => {
  const id = blocks.length
  blocks.push(html)
  return `__HK_HTML_${id}__`
}

export function storageToRichHtml(
  storageXhtml: string,
  options: { attachmentUrls?: Readonly<Record<string, string>> } = {},
): string {
  const stashed: string[] = []
  const attachmentUrls = options.attachmentUrls ?? {}

  let work = replaceBalancedMacros(storageXhtml, (name, inner) => {
    const params = parseParamMap(inner)
    if (name === 'toc' || name === 'anchor') return ''
    if (name === 'code' || name === 'noformat') {
      const lang = name === 'code' ? (params['language'] ?? '') : ''
      const content = escapeText(extractPlainBody(inner).replace(/\n$/u, ''))
      const header = lang
        ? `<div class="cf-code-head"><span class="mono">${escapeText(lang)}</span></div>`
        : ''
      return stashBlock(
        stashed,
        `<div class="cf-code-wrap">${header}<pre class="code">${content}</pre></div>`,
      )
    }
    if (name === 'status') {
      const title = params['title']
      if (!title) return ''
      const tone = STATUS_TONE[(params['colour'] ?? '').toLowerCase()] ?? ''
      return stashBlock(
        stashed,
        `<span class="badge${tone ? ` ${tone}` : ''}">${escapeText(title.toUpperCase())}</span>`,
      )
    }
    if (name === 'jira') {
      const key = params['key']
      return key
        ? stashBlock(stashed, `<span class="badge info mono">${escapeText(key)}</span>`)
        : ''
    }
    if (
      name === 'info' ||
      name === 'note' ||
      name === 'warning' ||
      name === 'tip' ||
      name === 'panel'
    ) {
      const tone = CALLOUT_TONE[name] ?? ''
      const title = params['title'] || name.toUpperCase()
      const body = storageToRichHtml(extractRichBody(inner), options)
      return stashBlock(
        stashed,
        `<div class="cf-callout${tone ? ` ${tone}` : ''}"><div class="cf-callout-title">${escapeText(title)}</div><div>${body}</div></div>`,
      )
    }
    if (name === 'expand') {
      const title = params['title'] || 'Details'
      const body = storageToRichHtml(extractRichBody(inner), options)
      return stashBlock(
        stashed,
        `<details class="cf-expand"><summary>${escapeText(title)}</summary><div class="cf-expand-body">${body}</div></details>`,
      )
    }
    if (name === 'drawio' || name === 'gliffy') {
      const rawDiagram = (
        params['diagramname'] ??
        params['name'] ??
        params['diagramdisplayname']
      )?.trim()
      if (rawDiagram) {
        const pngName = /\.(?:png|jpe?g|webp|gif)$/iu.test(rawDiagram)
          ? rawDiagram
          : `${rawDiagram}.png`
        const mappedUrl = attachmentUrls[pngName] ?? attachmentUrls[rawDiagram]
        if (mappedUrl) {
          return stashBlock(
            stashed,
            `<img class="cf-inline-img" src="${escapeAttribute(mappedUrl)}" alt="${escapeAttribute(rawDiagram)}" data-zoom-src="${escapeAttribute(mappedUrl)}" data-zoom-title="${escapeAttribute(rawDiagram)}" />`,
          )
        }
        return stashBlock(stashed, `<span class="badge mono">${escapeText(pngName)}</span>`)
      }
    }
    const rich = extractRichBody(inner)
    return rich ? storageToRichHtml(rich, options) : escapeText(extractPlainBody(inner))
  })

  work = work.replace(/<ac:task-list\b[^>]*>([\s\S]*?)<\/ac:task-list>/giu, (_, inner: string) => {
    const items: string[] = []
    for (const task of inner.matchAll(/<ac:task\b[^>]*>([\s\S]*?)<\/ac:task>/giu)) {
      const status = /<ac:task-status>([\s\S]*?)<\/ac:task-status>/iu
        .exec(task[1]!)?.[1]
        ?.trim()
        .toLowerCase()
      const done = status === 'complete'
      const body = /<ac:task-body>([\s\S]*?)<\/ac:task-body>/iu.exec(task[1]!)?.[1] ?? ''
      items.push(
        `<li class="cf-task${done ? ' done' : ''}"><span class="cf-check">${done ? '✓' : ''}</span><span>${storageToRichHtml(body, options)}</span></li>`,
      )
    }
    return stashBlock(stashed, `<ul class="cf-tasks">${items.join('')}</ul>`)
  })

  work = work.replace(/<ac:link\b[^>]*>([\s\S]*?)<\/ac:link>/giu, (_, inner: string) => {
    const pageTitle = /<ri:page\b[^>]*\bri:content-title="([^"]+)"/iu.exec(inner)?.[1]
    const userKey = /<ri:user\b[^>]*\bri:(?:account-id|username|userkey)="([^"]+)"/iu.exec(
      inner,
    )?.[1]
    const label =
      /<ac:(?:plain-text-link-body|link-body)\b[^>]*>([\s\S]*?)<\/ac:(?:plain-text-link-body|link-body)>/iu.exec(
        inner,
      )?.[1]
    const text = label
      ? stripTags(unwrapCdata(label))
      : pageTitle
        ? decodeEntities(pageTitle)
        : userKey
          ? `@${decodeEntities(userKey)}`
          : ''
    if (!text) return ''
    return stashBlock(stashed, `<span class="badge">${escapeText(text)}</span>`)
  })

  work = work.replace(/<ac:image\b[^>]*>([\s\S]*?)<\/ac:image>/giu, (_, inner: string) => {
    const filename = /<ri:attachment\b[^>]*\bri:filename="([^"]+)"/iu.exec(inner)?.[1]
    const decoded = filename ? decodeEntities(filename) : undefined
    const mappedUrl = decoded ? attachmentUrls[decoded] : undefined
    if (mappedUrl) {
      return stashBlock(
        stashed,
        `<img class="cf-inline-img" src="${escapeAttribute(mappedUrl)}" alt="${escapeAttribute(decoded ?? 'image')}" data-zoom-src="${escapeAttribute(mappedUrl)}" data-zoom-title="${escapeAttribute(decoded ?? 'image')}" />`,
      )
    }
    if (decoded) {
      return stashBlock(stashed, `<span class="badge mono">${escapeText(decoded)}</span>`)
    }
    return ''
  })

  work = work.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu, (_, lvl: string, inner: string) => {
    const title = stripTags(inner)
    const id = slugifyHeading(title)
    return stashBlock(
      stashed,
      `<h${lvl}${id ? ` id="${escapeAttribute(id)}"` : ''}>${escapeText(title)}</h${lvl}>`,
    )
  })

  const tokenRe =
    /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<(\/?)([a-zA-Z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gu
  let out = ''
  let last = 0
  let dropping: string | undefined
  let dropDepth = 0

  for (const match of work.matchAll(tokenRe)) {
    const rawText = work.slice(last, match.index)
    if (!dropping && rawText) out += escapeText(decodeEntities(rawText))
    last = match.index + match[0].length

    if (match[1] !== undefined) {
      if (!dropping) out += escapeText(match[1])
      continue
    }
    const closing = match[2] === '/'
    const rawName = match[3]
    if (!rawName) continue
    let tag = rawName.toLowerCase()
    if (tag === 'b') tag = 'strong'
    if (tag === 'i') tag = 'em'
    if (tag === 'strike') tag = 'del'
    const attrs = match[4] ?? ''
    const selfClosing = match[0].endsWith('/>') || tag === 'br' || tag === 'hr'

    if (dropping) {
      if (tag === dropping) {
        if (closing) {
          dropDepth -= 1
          if (dropDepth <= 0) dropping = undefined
        } else if (!selfClosing) {
          dropDepth += 1
        }
      }
      continue
    }

    if (DROP_HTML.has(tag)) {
      if (!closing && !selfClosing) {
        dropping = tag
        dropDepth = 1
      }
      continue
    }

    if (!ALLOWED_HTML.has(tag)) continue

    if (closing) {
      out += `</${tag}>`
      continue
    }

    if (tag === 'a') {
      const href = htmlAttr(attrs, 'href')
      const safe = href ? safeHref(href) : undefined
      out += safe ? `<a href="#" data-link="${escapeAttribute(safe)}">` : '<a>'
      continue
    }
    if (tag === 'td' || tag === 'th') {
      let span = ''
      for (const attr of ['colspan', 'rowspan']) {
        const val = htmlAttr(attrs, attr)
        if (val && /^\d{1,3}$/u.test(val) && Number(val) > 0) span += ` ${attr}="${val}"`
      }
      out += `<${tag}${span}>`
      continue
    }
    if (tag === 'br' || tag === 'hr') {
      out += `<${tag} />`
      continue
    }
    out += `<${tag}>`
  }

  const tail = work.slice(last)
  if (!dropping && tail) out += escapeText(decodeEntities(tail))

  return out.replace(/__HK_HTML_(\d+)__/gu, (_, id: string) => stashed[Number(id)] ?? '')
}

export function extractConfluenceExcerpt(
  markdown: string,
  options: { anchor?: string; maxChars?: number } = {},
): string {
  const maxChars = options.maxChars ?? 240
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  let slice = lines

  if (options.anchor) {
    const targetSlug = slugifyHeading(options.anchor)
    const idx = lines.findIndex((line) => {
      const heading = /^#{1,6}\s+(.+)$/u.exec(line.trim())
      return heading ? slugifyHeading(heading[1]!) === targetSlug : false
    })
    if (idx !== -1) slice = lines.slice(idx + 1)
  }

  const plain = slice
    .filter((line) => {
      const t = line.trim()
      return t && !t.startsWith('```') && !/^\|[-:\s|]+\|$/u.test(t)
    })
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/u, '')
        .replace(/^>\s?/u, '')
        .replace(/!\[[^\]]*\]\([^)]+\)/gu, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
        .replace(/[*_`~]/gu, '')
        .replace(/^[-*]\s+/u, '')
        .replace(/^\|\s*|\s*\|$/gu, '')
        .replace(/\s*\|\s*/gu, ' · ')
        .trim(),
    )
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()

  if (plain.length <= maxChars) return plain
  return `${plain.slice(0, maxChars).trimEnd()}…`
}
