import { describe, expect, test } from 'bun:test'

import {
  buildFileSearchIndex,
  createFigmaClient,
  extractDesignSpec,
  extractFigmaUrls,
  FigmaApiError,
  figmaNodeUrl,
  parseFigmaProjectId,
  parseFigmaScopeRef,
  parseFigmaTeamId,
  parseFigmaUrl,
  type FigmaCache,
  type FigmaRawNode,
} from './index.ts'

function memoryCache(): { cache: FigmaCache; store: Map<string, unknown>; deletes: string[] } {
  const store = new Map<string, unknown>()
  const deletes: string[] = []
  return {
    store,
    deletes,
    cache: {
      async get(key: string) {
        return store.get(key)
      },
      async set(key: string, value: unknown) {
        store.set(key, value)
      },
      async delete(key: string) {
        deletes.push(key)
        store.delete(key)
      },
    },
  }
}

describe('Figma URL parsing', () => {
  test('parses design, file, branch, and node-id URLs', () => {
    expect(
      parseFigmaUrl(
        'https://www.figma.com/design/AbCdEf123456/Baccarat-Mobile?node-id=123-456&t=xyz',
      ),
    ).toEqual({
      url: 'https://www.figma.com/design/AbCdEf123456/Baccarat-Mobile?node-id=123-456&t=xyz',
      fileKey: 'AbCdEf123456',
      nodeId: '123:456',
      kind: 'design',
      title: 'Baccarat Mobile',
    })

    expect(
      parseFigmaUrl(
        'https://figma.com/file/MainKey1234/branch/BranchKey99/New-Header?node-id=10%3A20',
      ),
    ).toEqual({
      url: 'https://figma.com/file/MainKey1234/branch/BranchKey99/New-Header?node-id=10%3A20',
      fileKey: 'BranchKey99',
      branchKey: 'BranchKey99',
      nodeId: '10:20',
      kind: 'file',
      title: 'New Header',
    })

    expect(parseFigmaUrl('https://example.com/design/abc')).toBeUndefined()
  })

  test('extracts deduplicated Figma URLs and parses team and project refs', () => {
    const urls = extractFigmaUrls(
      'See https://www.figma.com/design/FileOne123/App?node-id=1-2, and again https://figma.com/design/FileOne123/App?node-id=1:2 and https://www.figma.com/proto/FileTwo456/Flow.',
    )
    expect(urls.map((u) => `${u.fileKey}:${u.nodeId ?? ''}`)).toEqual([
      'FileOne123:1:2',
      'FileTwo456:',
    ])
    expect(parseFigmaTeamId('1234567890')).toBe('1234567890')
    expect(parseFigmaTeamId('team:555')).toBe('555')
    expect(parseFigmaTeamId('https://www.figma.com/files/team/987654321/My-Team')).toBe('987654321')
    expect(parseFigmaTeamId('not-a-team')).toBeUndefined()
    expect(parseFigmaProjectId('project:4242')).toBe('4242')
    expect(parseFigmaProjectId('https://www.figma.com/files/project/7777/Lobby')).toBe('7777')
    expect(parseFigmaScopeRef('https://www.figma.com/files/project/7777/Lobby')).toEqual({
      kind: 'project',
      id: '7777',
    })
    expect(parseFigmaScopeRef('987654321')).toEqual({ kind: 'team', id: '987654321' })
    expect(figmaNodeUrl('FileOne123', '12:34', 'My Screen')).toBe(
      'https://www.figma.com/design/FileOne123/My-Screen?node-id=12-34',
    )
  })
})

describe('Design spec extraction & search index', () => {
  test('converts Auto Layout, colors, borders, shadows, and typography to CSS', () => {
    const node: FigmaRawNode = {
      id: '10:1',
      name: 'Primary Button',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 160, height: 44 },
      layoutMode: 'HORIZONTAL',
      primaryAxisAlignItems: 'CENTER',
      counterAxisAlignItems: 'CENTER',
      itemSpacing: 8,
      paddingTop: 10,
      paddingRight: 16,
      paddingBottom: 10,
      paddingLeft: 16,
      cornerRadius: 8,
      fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.4, b: 0.9, a: 1 } }],
      strokes: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 0.5 } }],
      strokeWeight: 1,
      effects: [
        {
          type: 'DROP_SHADOW',
          offset: { x: 0, y: 2 },
          radius: 6,
          spread: 0,
          color: { r: 0, g: 0, b: 0, a: 0.2 },
        },
      ],
      children: [
        {
          id: '10:2',
          name: 'Label',
          type: 'TEXT',
          characters: 'Play Now',
          fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
          style: { fontFamily: 'Inter', fontSize: 14, fontWeight: 600, lineHeightPx: 20 },
        },
        { id: '10:3', name: 'Hidden', type: 'RECTANGLE', visible: false },
      ],
    }

    const spec = extractDesignSpec(node)
    expect(spec.css.display).toBe('flex')
    expect(spec.css['flex-direction']).toBe('row')
    expect(spec.css.gap).toBe('8px')
    expect(spec.css.padding).toBe('10px 16px')
    expect(spec.css['border-radius']).toBe('8px')
    expect(spec.css.background).toBe('#1a66e6')
    expect(spec.css.border).toBe('1px solid rgba(255, 255, 255, 0.5)')
    expect(spec.css['box-shadow']).toBe('0px 2px 6px 0px rgba(0, 0, 0, 0.2)')
    expect(spec.children).toHaveLength(1)
    expect(spec.children?.[0]?.text).toBe('Play Now')
    expect(spec.children?.[0]?.css.color).toBe('#ffffff')
    expect(spec.children?.[0]?.css['font-family']).toBe('Inter')
  })

  test('builds searchable file index across pages and frames', () => {
    const doc: FigmaRawNode = {
      id: '0:0',
      name: 'Document',
      type: 'DOCUMENT',
      children: [
        {
          id: '0:1',
          name: 'Mobile',
          type: 'CANVAS',
          children: [
            {
              id: '1:1',
              name: 'Baccarat Table',
              type: 'FRAME',
              children: [{ id: '1:2', name: 'Bet Button', type: 'TEXT', characters: 'Place Bet' }],
            },
          ],
        },
      ],
    }
    const entries = buildFileSearchIndex(doc)
    expect(entries.some((e) => e.name === 'Baccarat Table' && e.pageName === 'Mobile')).toBe(true)
    expect(entries.some((e) => e.textSnippet === 'Place Bet')).toBe(true)
  })
})

describe('Figma client caching, invalidation, and retries', () => {
  test('caches spec, tokens, svg, and png by version and invalidates all previous keys on change', async () => {
    let version = '100'
    let nodeCalls = 0
    let imageCalls = 0
    const { cache, deletes } = memoryCache()

    const fakeFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const url = new URL(rawUrl)
        if (url.hostname === 'cdn.figma.com') {
          if (url.pathname.endsWith('.svg')) {
            return new Response(`<svg data-v="${version}"></svg>`, {
              headers: { 'content-type': 'image/svg+xml' },
            })
          }
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'content-type': 'image/png' },
          })
        }
        if (url.pathname === '/v1/files/FileA' && url.searchParams.get('depth') === '1') {
          return Response.json({
            name: 'Lobby Design',
            version,
            lastModified: '2026-12-22T12:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [{ id: '0:1', name: 'Page 1', type: 'CANVAS' }],
            },
            styles: { s1: { name: 'Brand/Primary', styleType: 'FILL' } },
          })
        }
        if (url.pathname === '/v1/files/FileA/nodes') {
          nodeCalls += 1
          return Response.json({
            name: 'Lobby Design',
            version,
            lastModified: '2026-12-22T12:00:00Z',
            nodes: {
              '1:2': {
                document: { id: '1:2', name: `Card v${version}`, type: 'FRAME' },
              },
            },
          })
        }
        if (url.pathname === '/v1/images/FileA') {
          imageCalls += 1
          const fmt = url.searchParams.get('format') ?? 'png'
          return Response.json({
            images: { '1:2': `https://cdn.figma.com/1-2-v${version}.${fmt}` },
          })
        }
        if (url.pathname === '/v1/files/FileA/variables/local') {
          return Response.json({ err: 'Requires Enterprise' }, { status: 403 })
        }
        return Response.json({ err: 'Not found' }, { status: 404 })
      },
      { preconnect: () => {} },
    )

    const client = createFigmaClient({ token: 'figd_test', cache, fetch: fakeFetch })

    const first = await client.inspectNode('FileA', '1:2')
    expect(first.cached).toBe(false)
    expect(first.nodeName).toBe('Card v100')
    expect(nodeCalls).toBe(1)

    const second = await client.inspectNode('FileA', '1:2')
    expect(second.cached).toBe(true)
    expect(nodeCalls).toBe(1)

    const svgFirst = await client.exportSvgText('FileA', ['1:2'])
    expect(svgFirst[0]?.svg).toBe('<svg data-v="100"></svg>')
    const pngFirst = await client.exportPngBase64('FileA', ['1:2'], { scale: 1 })
    expect(pngFirst[0]?.base64).toBe(Buffer.from([137, 80, 78, 71]).toString('base64'))
    const callsBeforeRepeat = imageCalls
    await client.exportSvgText('FileA', ['1:2'])
    await client.exportPngBase64('FileA', ['1:2'], { scale: 1 })
    expect(imageCalls).toBe(callsBeforeRepeat)

    const tokens = await client.getTokens('FileA')
    expect(tokens.styles).toHaveLength(1)
    expect(tokens.variablesScopeError).toContain('Enterprise')

    version = '101'
    const third = await client.inspectNode('FileA', '1:2', { refresh: true })
    expect(third.cached).toBe(false)
    expect(third.nodeName).toBe('Card v101')
    expect(nodeCalls).toBe(2)
    expect(deletes).toContain('figma:node:FileA:100:1:2:d5')
    expect(deletes).toContain('figma:svg:FileA:100:1:2')
    expect(deletes).toContain('figma:png:FileA:100:1:2:1')
    expect(deletes).toContain('figma:tokens:FileA:100')
  })

  test('retries on 429 and propagates 403 as FigmaApiError', async () => {
    let attempts = 0
    const retryFetch: typeof fetch = Object.assign(
      async () => {
        attempts += 1
        if (attempts === 1) {
          return new Response(JSON.stringify({ err: 'Rate limited' }), {
            status: 429,
            headers: { 'retry-after': '0.01' },
          })
        }
        return Response.json({ id: 'u1', handle: 'Designer' })
      },
      { preconnect: () => {} },
    )
    const retryClient = createFigmaClient({ token: 'figd_test', fetch: retryFetch })
    const user = await retryClient.me()
    expect(user.handle).toBe('Designer')
    expect(attempts).toBe(2)

    const deniedFetch: typeof fetch = Object.assign(
      async () => Response.json({ err: 'Forbidden' }, { status: 403 }),
      { preconnect: () => {} },
    )
    const deniedClient = createFigmaClient({ token: 'figd_test', fetch: deniedFetch })
    let caught: unknown
    try {
      await deniedClient.getFileHead('LockedFile')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(FigmaApiError)
  })
})
