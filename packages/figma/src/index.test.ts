import { describe, expect, test } from 'bun:test'

import sharp from 'sharp'

import {
  buildFileSearchIndex,
  collectSpecAssets,
  collectSpecComponents,
  collectSpecCssNotes,
  collectSpecInteractions,
  createFigmaClient,
  diffSmartAnimateNodes,
  diffVariantSpecs,
  extractDesignSpec,
  extractFigmaUrls,
  FigmaApiError,
  figmaNodeUrl,
  inspectRasterMetadata,
  optimalFigmaScale,
  optimizeFigmaSvg,
  parseExportSize,
  parseFigmaProjectId,
  parseFigmaScopeRef,
  parseFigmaTeamId,
  parseFigmaUrl,
  parseVariantNameProps,
  transformRasterImage,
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

  test('extracts sizing, absolute positioning, gradients, strokes, variables, image fills, text segments, and assets', () => {
    const root: FigmaRawNode = {
      id: '20:0',
      name: 'Card',
      type: 'FRAME',
      absoluteBoundingBox: { x: 100, y: 200, width: 320, height: 180 },
      layoutMode: 'VERTICAL',
      clipsContent: true,
      minWidth: 280,
      maxWidth: 480,
      fills: [
        {
          type: 'GRADIENT_LINEAR',
          gradientHandlePositions: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
          ],
          gradientStops: [
            { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
            { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
          ],
        },
      ],
      strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
      individualStrokeWeights: { top: 1, right: 2, bottom: 3, left: 4 },
      strokeDashes: [4, 2],
      boundVariables: {
        paddingLeft: { type: 'VARIABLE_ALIAS', id: 'VariableID:1:2' },
      },
      children: [
        {
          id: '20:1',
          name: 'Badge',
          type: 'FRAME',
          layoutPositioning: 'ABSOLUTE',
          absoluteBoundingBox: { x: 112, y: 208, width: 48, height: 24 },
          layoutSizingHorizontal: 'HUG',
          layoutSizingVertical: 'FIXED',
        },
        {
          id: '20:2',
          name: 'Hero Photo',
          type: 'RECTANGLE',
          absoluteBoundingBox: { x: 100, y: 200, width: 320, height: 120 },
          layoutSizingHorizontal: 'FILL',
          fills: [{ type: 'IMAGE', imageRef: 'img_abc', scaleMode: 'FILL' }],
        },
        {
          id: '20:3',
          name: 'Star Icon',
          type: 'FRAME',
          absoluteBoundingBox: { x: 100, y: 320, width: 24, height: 24 },
          children: [{ id: '20:4', name: 'Path', type: 'VECTOR' }],
        },
        {
          id: '20:5',
          name: 'Rich Text',
          type: 'TEXT',
          characters: 'Hello World',
          style: { fontFamily: 'Inter', fontSize: 14, fontWeight: 400 },
          characterStyleOverrides: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
          styleOverrideTable: {
            '1': { fontWeight: 700, fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] },
          },
        },
        {
          id: '20:6',
          name: 'Banner',
          type: 'FRAME',
          absoluteBoundingBox: { x: 100, y: 340, width: 300, height: 80 },
          exportSettings: [{ format: 'PNG', suffix: '@2x' }],
        },
      ],
    }

    const spec = extractDesignSpec(root)
    expect(spec.css.position).toBe('relative')
    expect(spec.css.overflow).toBe('hidden')
    expect(spec.css['min-width']).toBe('280px')
    expect(spec.css['max-width']).toBe('480px')
    expect(spec.css.background).toBe('linear-gradient(90deg, #ff0000 0%, #0000ff 100%)')
    expect(spec.css['border-style']).toBe('dashed')
    expect(spec.css['border-width']).toBe('1px 2px 3px 4px')
    expect(spec.variableRefs).toEqual({ paddingLeft: 'VariableID:1:2' })

    const badge = spec.children?.[0]
    expect(badge?.css.position).toBe('absolute')
    expect(badge?.css.left).toBe('12px')
    expect(badge?.css.top).toBe('8px')
    expect(badge?.css.width).toBe('fit-content')

    const photo = spec.children?.[1]
    expect(photo?.css['align-self']).toBe('stretch')
    expect(photo?.css.width).toBe('100%')
    expect(photo?.css['object-fit']).toBe('cover')
    expect(photo?.imageRef).toBe('img_abc')
    expect(photo?.assetKind).toBe('raster-image')

    const icon = spec.children?.[2]
    expect(icon?.assetKind).toBe('svg-icon')

    const text = spec.children?.[3]
    expect(text?.textSegments).toHaveLength(2)
    expect(text?.textSegments?.[1]?.text).toBe('World')
    expect(text?.textSegments?.[1]?.css['font-weight']).toBe('700')
    expect(text?.textSegments?.[1]?.css.color).toBe('#ff0000')

    const assets = collectSpecAssets(spec)
    expect(assets.map((a) => `${a.nodeId}:${a.assetKind}`)).toEqual([
      '20:2:raster-image',
      '20:3:svg-icon',
      '20:6:export-setting',
    ])
  })

  test('extracts native Figma properties and CSS fidelity notes', () => {
    const root: FigmaRawNode = {
      id: '30:0',
      name: 'Squircle Card',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 240, height: 120 },
      layoutMode: 'HORIZONTAL',
      itemReverseZIndex: true,
      cornerRadius: 20,
      cornerSmoothing: 0.6,
      strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
      strokeWeight: 2,
      strokeAlign: 'OUTSIDE',
      isMask: true,
      relativeTransform: [
        [0, -1, 0],
        [1, 0, 0],
      ],
      children: [
        {
          id: '30:1',
          name: 'Photo Title',
          type: 'TEXT',
          characters: 'Jackpot',
          fills: [{ type: 'IMAGE', imageRef: 'img_gold', scaleMode: 'FILL' }],
          style: {
            fontFamily: 'Inter',
            fontSize: 32,
            fontWeight: 800,
            paragraphSpacing: 12,
          },
          textTruncation: 'ENDING',
          maxLines: 2,
        },
        {
          id: '30:2',
          name: 'Gradient Subtitle',
          type: 'TEXT',
          characters: 'Win Big',
          fills: [
            {
              type: 'GRADIENT_LINEAR',
              gradientHandlePositions: [
                { x: 0, y: 0 },
                { x: 1, y: 0 },
              ],
              gradientStops: [
                { position: 0, color: { r: 1, g: 0.8, b: 0, a: 1 } },
                { position: 1, color: { r: 1, g: 0.2, b: 0, a: 1 } },
              ],
            },
          ],
          style: { fontFamily: 'Inter', fontSize: 16, fontWeight: 600 },
        },
      ],
    }

    const spec = extractDesignSpec(root)
    expect(spec.figma?.corners?.smoothing).toBe(0.6)
    expect(spec.figma?.strokes?.align).toBe('OUTSIDE')
    expect(spec.figma?.mask).toEqual({ isMask: true, maskType: 'ALPHA' })
    expect(spec.figma?.transform?.rotationDeg).toBe(90)
    expect(spec.css.transform).toContain('rotate(90deg)')
    expect(spec.cssNotes?.some((n) => n.includes('iOS squircle'))).toBe(true)
    expect(spec.cssNotes?.some((n) => n.includes('strokeAlign="OUTSIDE"'))).toBe(true)
    expect(spec.cssNotes?.some((n) => n.includes('ALPHA mask'))).toBe(true)
    expect(spec.cssNotes?.some((n) => n.includes('itemReverseZIndex=true'))).toBe(true)

    const photoTitle = spec.children?.[0]
    expect(photoTitle?.css['background-clip']).toBe('text')
    expect(photoTitle?.css.color).toBe('transparent')
    expect(photoTitle?.css['object-fit']).toBeUndefined()
    expect(photoTitle?.css['-webkit-line-clamp']).toBe('2')
    expect(photoTitle?.figma?.fills?.[0]?.imageRef).toBe('img_gold')
    expect(photoTitle?.cssNotes?.some((n) => n.includes('img_gold'))).toBe(true)
    expect(photoTitle?.cssNotes?.some((n) => n.includes('paragraphSpacing=12px'))).toBe(true)

    const gradientSubtitle = spec.children?.[1]
    expect(gradientSubtitle?.css['background-clip']).toBe('text')
    expect(gradientSubtitle?.css.color).toBe('transparent')
    expect(gradientSubtitle?.css.background).toContain('linear-gradient(')
    expect(gradientSubtitle?.cssNotes?.some((n) => n.includes('gradient/multi-layer fill'))).toBe(
      true,
    )

    const allNotes = collectSpecCssNotes(spec)
    expect(allNotes.length).toBeGreaterThanOrEqual(7)
    expect(allNotes.some((n) => n.nodeId === '30:0' && n.note.includes('iOS squircle'))).toBe(true)
    expect(allNotes.some((n) => n.nodeId === '30:1' && n.note.includes('img_gold'))).toBe(true)
  })
})

describe('Export helpers (sizes, SVGO, sharp)', () => {
  test('parses scale, width, height, and box sizes and computes optimal Figma scale', () => {
    expect(parseExportSize('2x')).toEqual({ kind: 'scale', scale: 2, label: '2x' })
    expect(parseExportSize('512h')).toEqual({ kind: 'height', height: 512, label: '512h' })
    expect(parseExportSize('800w')).toEqual({ kind: 'width', width: 800, label: '800w' })
    expect(parseExportSize('512X256')).toEqual({
      kind: 'box',
      width: 512,
      height: 256,
      label: '512x256',
    })
    expect(() => parseExportSize('999px')).toThrow()
    expect(() => parseExportSize('8x')).toThrow()
    expect(optimalFigmaScale(parseExportSize('512h'), { width: 200, height: 200 })).toBe(3)
    expect(optimalFigmaScale(parseExportSize('800w'), { width: 100, height: 100 })).toBe(4)
  })

  test('optimizes SVG via SVGO and flags embedded rasters and large SVGs', () => {
    const clean = optimizeFigmaSvg(
      '<!-- comment --><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g><path d="M0 0 L10 10" fill="#ff0000"/></g></svg>',
    )
    expect(clean.svg).not.toContain('<!--')
    expect(clean.svg).not.toContain('width="24"')
    expect(clean.svg).toContain('viewBox="0 0 24 24"')
    expect(clean.hasEmbeddedRaster).toBe(false)
    expect(clean.rasterSuggestion).toBeUndefined()
    expect(clean.optimizedBytes).toBeLessThan(clean.originalBytes)

    const embedded = optimizeFigmaSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image href="data:image/png;base64,AAAA" width="10" height="10"/></svg>',
    )
    expect(embedded.hasEmbeddedRaster).toBe(true)
    expect(embedded.rasterSuggestion).toContain('webp/avif/png')

    const segments = Array.from(
      { length: 4000 },
      (_, i) =>
        `C${i * 3},${(i % 17) * 5} ${i * 3 + 1},${(i % 19) * 7} ${i * 3 + 2},${(i % 13) * 11}`,
    ).join(' ')
    const largeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12000 200"><path d="M0 0 ${segments}"/></svg>`
    const large = optimizeFigmaSvg(largeSvg)
    expect(large.optimizedBytes).toBeGreaterThan(50 * 1024)
    expect(large.rasterSuggestion).toContain('>50 KB')
  })

  test('transforms raster images to webp, avif, and png with dimension constraints', async () => {
    const sample = await sharp({
      create: {
        width: 400,
        height: 200,
        channels: 4,
        background: { r: 20, g: 120, b: 220, alpha: 1 },
      },
    })
      .png()
      .toBuffer()
    const input = new Uint8Array(sample)
    const meta = await inspectRasterMetadata(input)
    expect(meta.width).toBe(400)
    expect(meta.height).toBe(200)

    const webp = await transformRasterImage(input, {
      format: 'webp',
      size: parseExportSize('100h'),
    })
    expect(webp.mimeType).toBe('image/webp')
    expect(webp.width).toBe(200)
    expect(webp.height).toBe(100)

    const avif = await transformRasterImage(input, {
      format: 'avif',
      size: parseExportSize('160w'),
    })
    expect(avif.mimeType).toBe('image/avif')
    expect(avif.width).toBe(160)
    expect(avif.height).toBe(80)

    const png = await transformRasterImage(input, {
      format: 'png',
      size: parseExportSize('100x100'),
    })
    expect(png.mimeType).toBe('image/png')
    expect(png.width).toBe(100)
    expect(png.height).toBe(50)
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
            return new Response(
              `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" data-v="${version}"></svg>`,
              {
                headers: { 'content-type': 'image/svg+xml' },
              },
            )
          }
          const pngBuf = await sharp({
            create: {
              width: 120,
              height: 60,
              channels: 4,
              background: { r: 255, g: 0, b: 0, alpha: 1 },
            },
          })
            .png()
            .toBuffer()
          return new Response(new Uint8Array(pngBuf), {
            headers: { 'content-type': 'image/png' },
          })
        }
        if (url.pathname === '/v1/files/FileA/images') {
          return Response.json({
            meta: {
              images: {
                img_hero: `https://cdn.figma.com/orig-hero-v${version}.png`,
              },
            },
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
    expect(svgFirst[0]?.svg).toContain('data-v="100"')
    expect(svgFirst[0]?.originalBytes).toBeGreaterThan(0)
    const pngFirst = await client.exportPngBase64('FileA', ['1:2'], { scale: 1 })
    expect(pngFirst[0]?.base64).toBeTruthy()
    const webpAsset = await client.renderRasterAsset(
      'FileA',
      { nodeId: '1:2', nodeBounds: { width: 120, height: 60 } },
      { format: 'webp', size: '30h' },
    )
    expect(webpAsset.mimeType).toBe('image/webp')
    expect(webpAsset.height).toBe(30)
    expect(webpAsset.cached).toBe(false)
    const webpCached = await client.renderRasterAsset(
      'FileA',
      { nodeId: '1:2', nodeBounds: { width: 120, height: 60 } },
      { format: 'webp', size: '30h' },
    )
    expect(webpCached.cached).toBe(true)

    const orig = await client.fetchOriginalImage('FileA', 'img_hero')
    expect(orig.mimeType).toBe('image/png')
    expect(orig.width).toBe(120)
    expect(orig.height).toBe(60)
    const origAsset = await client.renderRasterAsset(
      'FileA',
      { imageRef: 'img_hero' },
      { format: 'original' },
    )
    expect(origAsset.source).toBe('original')
    expect(origAsset.mimeType).toBe('image/png')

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
    expect(deletes).toContain('figma:node2:FileA:100:1:2:d5')
    expect(deletes).toContain('figma:svg:FileA:100:1:2')
    expect(deletes).toContain('figma:png:FileA:100:1:2:1')
    expect(deletes).toContain('figma:image-fills:FileA:100')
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

  test('downscales oversized inline PNG previews to WebP base64 instead of dropping them', async () => {
    const width = 2000
    const height = 1000
    const noise = Buffer.alloc(width * height * 4)
    for (let i = 0; i < noise.length; i += 4) {
      noise[i] = (i * 37) % 256
      noise[i + 1] = (i * 73) % 256
      noise[i + 2] = (i * 19) % 256
      noise[i + 3] = 255
    }
    const bigPng = await sharp(noise, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 0 })
      .toBuffer()
    expect(bigPng.byteLength).toBeGreaterThan(1536 * 1024)

    const fakeFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const url = new URL(rawUrl)
        if (url.hostname === 'cdn.figma.com') {
          return new Response(new Uint8Array(bigPng), {
            headers: { 'content-type': 'image/png' },
          })
        }
        if (url.pathname === '/v1/files/BigFile' && url.searchParams.get('depth') === '1') {
          return Response.json({
            name: 'Big Design',
            version: '1',
            lastModified: '2026-12-22T12:00:00Z',
            document: { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [] },
          })
        }
        if (url.pathname === '/v1/images/BigFile') {
          return Response.json({ images: { '9:1': 'https://cdn.figma.com/big.png' } })
        }
        return Response.json({ err: 'Not found' }, { status: 404 })
      },
      { preconnect: () => {} },
    )

    const { cache } = memoryCache()
    const client = createFigmaClient({ token: 'figd_test', cache, fetch: fakeFetch })
    const items = await client.exportPngBase64('BigFile', ['9:1'], {
      scale: 0.5,
      maxDimension: 1200,
    })
    expect(items[0]?.base64).toBeTruthy()
    expect(items[0]?.mimeType).toBe('image/webp')
    const decoded = await sharp(Buffer.from(items[0]!.base64!, 'base64')).metadata()
    expect(decoded.format).toBe('webp')
    expect(decoded.width).toBeLessThanOrEqual(1200)
    expect(decoded.height).toBeLessThanOrEqual(1200)
  })

  test('reuses cached file indexes across authorized viewers and blocks unauthorized access', async () => {
    let depth3Calls = 0
    const { cache } = memoryCache()

    const fakeFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const url = new URL(rawUrl)
        const token = new Headers(init?.headers).get('x-figma-token')
        if (url.pathname === '/v1/projects/77/files') {
          return Response.json({
            name: 'Shared Project',
            files: [
              { key: 'FileShared', name: 'Shared UI', last_modified: '2026-12-22T10:00:00Z' },
            ],
          })
        }
        if (url.pathname === '/v1/files/FileSecret') {
          if (token === 'tok-b') {
            return Response.json({ err: 'Forbidden' }, { status: 403 })
          }
          return Response.json({
            name: 'Secret UI',
            version: '1',
            lastModified: '2026-12-22T10:00:00Z',
            document: { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [] },
          })
        }
        if (url.pathname === '/v1/files/FileShared' && url.searchParams.get('depth') === '1') {
          return Response.json({
            name: 'Shared UI',
            version: '3',
            lastModified: '2026-12-22T10:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [{ id: '0:1', name: 'Page', type: 'CANVAS' }],
            },
          })
        }
        if (url.pathname === '/v1/files/FileShared' && url.searchParams.get('depth') === '3') {
          depth3Calls += 1
          return Response.json({
            name: 'Shared UI',
            version: '3',
            lastModified: '2026-12-22T10:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [
                {
                  id: '0:1',
                  name: 'Page',
                  type: 'CANVAS',
                  children: [{ id: '1:1', name: 'Header', type: 'FRAME' }],
                },
              ],
            },
          })
        }
        return Response.json({ err: 'Not found' }, { status: 404 })
      },
      { preconnect: () => {} },
    )

    const userA = createFigmaClient({ token: 'tok-a', viewerId: 'user-a', cache, fetch: fakeFetch })
    const userB = createFigmaClient({ token: 'tok-b', viewerId: 'user-b', cache, fetch: fakeFetch })

    await userA.getFileIndex('FileShared')
    await userA.getFileIndex('FileSecret')
    expect(depth3Calls).toBe(1)

    expect(await userB.getCachedFileIndex('FileShared')).toBeUndefined()
    expect(await userB.getCachedFileIndex('FileSecret')).toBeUndefined()

    await userB.listProjectFiles('77')
    const sharedCached = await userB.getCachedFileIndex('FileShared')
    expect(sharedCached?.entries.some((e) => e.name === 'Header')).toBe(true)

    const sharedFromIndex = await userB.getFileIndex('FileShared')
    expect(sharedFromIndex.cached).toBe(true)
    expect(depth3Calls).toBe(1)

    let caught: unknown
    try {
      await userB.getFileIndex('FileSecret')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(FigmaApiError)
    if (caught instanceof FigmaApiError) {
      expect(caught.status).toBe(403)
    }
  })

  test('extracts relative x/y coordinates, GIF fills, component variants (incl. external library), and prototype animations with Smart Animate diffs', async () => {
    const rawFrame: FigmaRawNode = {
      id: '10:1',
      name: 'SpotSection',
      type: 'FRAME',
      absoluteBoundingBox: { x: 100, y: 200, width: 400, height: 300 },
      children: [
        {
          id: '10:2',
          name: 'SpotCard',
          type: 'INSTANCE',
          componentId: '99:1',
          componentProperties: {
            'Variant#1:1': { type: 'VARIANT', value: 'Lose' },
            'Spot#1:2': { type: 'VARIANT', value: 'Dragon' },
          },
          absoluteBoundingBox: { x: 124, y: 240, width: 180, height: 120 },
          fills: [{ type: 'GIF', imageRef: 'gif_sparkle', scaleMode: 'FILL' }],
          interactions: [
            {
              trigger: { type: 'ON_HOVER' },
              actions: [
                {
                  type: 'NODE',
                  navigation: 'CHANGE_TO',
                  destinationId: '10:3',
                  transition: {
                    type: 'SMART_ANIMATE',
                    duration: 0.25,
                    easing: {
                      type: 'CUSTOM_CUBIC_BEZIER',
                      easingFunctionCubicBezier: { x1: 0.2, y1: 0.8, x2: 0.2, y2: 1 },
                    },
                  },
                },
              ],
            },
          ],
          children: [],
        },
        {
          id: '10:3',
          name: 'SpotCardHover',
          type: 'FRAME',
          absoluteBoundingBox: { x: 124, y: 240, width: 180, height: 120 },
          opacity: 0.9,
          fills: [{ type: 'SOLID', color: { r: 1, g: 0.65, b: 0.2, a: 1 } }],
          children: [],
        },
      ],
    }

    const spec = extractDesignSpec(rawFrame, {
      components: {
        '99:1': {
          key: 'comp-lose-key',
          name: 'Variant=Lose, Spot=Dragon',
          remote: true,
          componentSetId: '99:0',
        },
      },
      componentSets: {
        '99:0': {
          key: 'set-spot-key',
          name: 'SpotCard',
          description: 'Interactive betting spot card',
          remote: true,
        },
      },
    })

    const inst = spec.children?.[0]
    expect(inst?.bounds).toEqual({ x: 24, y: 40, width: 180, height: 120 })
    expect(inst?.css.position).toBe('absolute')
    expect(inst?.css.left).toBe('24px')
    expect(inst?.css.top).toBe('40px')
    expect(inst?.imageFills?.[0]?.animated).toBe(true)
    expect(inst?.cssNotes?.some((n) => n.includes('GIF'))).toBe(true)
    expect(inst?.componentInfo?.componentSetName).toBe('SpotCard')
    expect(inst?.componentInfo?.properties).toEqual({ Variant: 'Lose', Spot: 'Dragon' })
    expect(inst?.interactions?.[0]?.transition?.cssEasing).toBe('cubic-bezier(0.2, 0.8, 0.2, 1)')

    const refs = collectSpecComponents(spec)
    expect(refs).toHaveLength(1)
    expect(refs[0]?.componentSetKey).toBe('set-spot-key')
    expect(collectSpecInteractions(spec)).toHaveLength(1)

    const smartDiff = diffSmartAnimateNodes(inst!, spec.children![1]!, {
      durationMs: 250,
      cssEasing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    })
    expect(smartDiff.cssTransition).toContain('250ms cubic-bezier(0.2, 0.8, 0.2, 1)')

    const loseNode = extractDesignSpec({
      id: 'v1',
      name: 'Variant=Lose, Spot=Dragon',
      type: 'COMPONENT',
      children: [{ id: 't1', name: 'Title', type: 'TEXT', characters: 'DRAGÓN' }],
    })
    const winNode = extractDesignSpec({
      id: 'v2',
      name: 'Variant=Win, Spot=Dragon',
      type: 'COMPONENT',
      children: [
        { id: 't1', name: 'Title', type: 'TEXT', characters: 'YOU WIN' },
        { id: 't2', name: 'Payout', type: 'TEXT', characters: '€50' },
      ],
    })
    expect(parseVariantNameProps(winNode.name)).toEqual({ Variant: 'Win', Spot: 'Dragon' })
    const diff = diffVariantSpecs(loseNode, winNode)
    expect(diff.addedText).toEqual(['€50'])
    expect(diff.changedText).toEqual([{ layer: 'Title', from: 'DRAGÓN', to: 'YOU WIN' }])

    const fakeFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const url = new URL(rawUrl)
        if (url.pathname === '/v1/component_sets/set-spot-key') {
          return Response.json({
            meta: {
              key: 'set-spot-key',
              file_key: 'LibFile',
              node_id: '500:0',
              name: 'SpotCard',
              description: 'Shared library card',
            },
          })
        }
        if (url.pathname === '/v1/files/GameFile' && url.searchParams.get('depth') === '1') {
          return Response.json({
            name: 'Game',
            version: '1',
            lastModified: '2026-12-22T00:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [{ id: '0:1', name: 'P1', type: 'CANVAS' }],
            },
          })
        }
        if (url.pathname === '/v1/files/LibFile' && url.searchParams.get('depth') === '1') {
          return Response.json({
            name: 'Design System',
            version: '9',
            lastModified: '2026-12-22T00:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [{ id: '0:1', name: 'Cards', type: 'CANVAS' }],
            },
          })
        }
        if (url.pathname === '/v1/files/GameFile/nodes') {
          return Response.json({
            name: 'Game',
            version: '1',
            lastModified: '2026-12-22T00:00:00Z',
            nodes: {
              '10:2': {
                document: rawFrame.children![0],
                components: {
                  '99:1': {
                    key: 'comp-lose-key',
                    name: 'Variant=Lose, Spot=Dragon',
                    remote: true,
                    componentSetId: '99:0',
                  },
                },
                componentSets: {
                  '99:0': { key: 'set-spot-key', name: 'SpotCard', remote: true },
                },
              },
            },
          })
        }
        if (url.pathname === '/v1/files/LibFile/nodes') {
          return Response.json({
            name: 'Design System',
            version: '9',
            lastModified: '2026-12-22T00:00:00Z',
            nodes: {
              '500:0': {
                document: {
                  id: '500:0',
                  name: 'SpotCard',
                  type: 'COMPONENT_SET',
                  componentPropertyDefinitions: {
                    Variant: {
                      type: 'VARIANT',
                      variantOptions: ['Lose', 'Win'],
                      defaultValue: 'Lose',
                    },
                  },
                  children: [
                    {
                      id: '500:1',
                      name: 'Variant=Lose, Spot=Dragon',
                      type: 'COMPONENT',
                      interactions: [
                        {
                          trigger: { type: 'ON_PRESS' },
                          actions: [
                            {
                              type: 'NODE',
                              navigation: 'CHANGE_TO',
                              destinationId: '500:2',
                              transition: {
                                type: 'SMART_ANIMATE',
                                duration: 0.3,
                                easing: {
                                  type: 'CUSTOM_SPRING',
                                  easingFunctionSpring: { mass: 1, stiffness: 300, damping: 20 },
                                },
                              },
                            },
                          ],
                        },
                      ],
                      children: [{ id: 't1', name: 'Title', type: 'TEXT', characters: 'DRAGÓN' }],
                    },
                    {
                      id: '500:2',
                      name: 'Variant=Win, Spot=Dragon',
                      type: 'COMPONENT',
                      children: [
                        { id: 't1', name: 'Title', type: 'TEXT', characters: 'YOU WIN' },
                        { id: 't2', name: 'Payout', type: 'TEXT', characters: '€50' },
                      ],
                    },
                  ],
                },
              },
            },
          })
        }
        if (url.pathname.startsWith('/v1/images/')) {
          return Response.json({ images: {} })
        }
        return Response.json({ err: 'Not found' }, { status: 404 })
      },
      { preconnect: () => {} },
    )

    const client = createFigmaClient({ token: 'tok', fetch: fakeFetch })
    const compResult = await client.inspectComponent('GameFile', { nodeId: '10:2' })
    expect(compResult.fileKey).toBe('LibFile')
    expect(compResult.nodeId).toBe('500:0')
    expect(compResult.remote).toBe(true)
    expect(compResult.propertyDefinitions?.Variant?.variantOptions).toEqual(['Lose', 'Win'])
    expect(compResult.variants).toHaveLength(2)
    expect(compResult.variants[1]?.diff?.addedText).toEqual(['€50'])
    expect(compResult.variants[1]?.diff?.changedText).toEqual([
      { layer: 'Title', from: 'DRAGÓN', to: 'YOU WIN' },
    ])
    expect(compResult.animations[0]?.interaction.transition?.spring).toEqual({
      mass: 1,
      stiffness: 300,
      damping: 20,
    })
    expect(compResult.animations[0]?.interaction.transition?.cssEasing).toContain('linear(')
  })
})
