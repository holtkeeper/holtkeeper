import { describe, expect, test } from 'bun:test'

import type { Principal } from '@holtkeeper/access'
import { createFigmaClient } from '@holtkeeper/figma'
import { jiraClient } from '@holtkeeper/issues-jira'
import { memoryStore } from '@holtkeeper/store/memory'

import { serveToolsets } from '../src/api-surface/mcp.ts'
import { figmaToolset } from '../src/tools/figma.ts'
import { jiraToolset } from '../src/tools/jira.ts'
import { createVisualDescriber } from '../src/vision/describe.ts'

const SAMPLE_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 31, 0, 5, 0,
  1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
])

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const principal: Principal = { id: 'u1', name: 'Alice', provider: 'test', grants: [] }

const jiraEpicFakeFetch = async (input: string, init: RequestInit): Promise<Response> => {
  const url = new URL(input)
  if (url.pathname === '/rest/api/3/issue/DGT-1072') {
    return json({
      key: 'DGT-1072',
      fields: {
        summary: 'First letter above spot',
        description: 'Keep first letter above translated title.',
        project: { key: 'DGT', name: 'Dragon Tiger' },
        issuetype: { name: 'Task' },
        status: { id: '1', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        parent: {
          key: 'DGT-959',
          fields: {
            summary: 'Localization Rollout',
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          },
        },
        attachment: [
          {
            id: '962497',
            filename: 'spot.png',
            mimeType: 'image/png',
            size: SAMPLE_PNG.byteLength,
          },
        ],
      },
    })
  }
  if (url.pathname === '/rest/api/3/issue/DGT-959') {
    return json({
      key: 'DGT-959',
      fields: {
        summary: 'Localization Rollout',
        description: 'Roll out spot label rules across Baccarat, Dragon Tiger, and Top Card.',
        project: { key: 'DGT', name: 'Dragon Tiger' },
        issuetype: { name: 'Epic' },
        status: { id: '1', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        issuelinks: [
          {
            id: 'l1',
            type: { name: 'Relates', outward: 'relates to', inward: 'relates to' },
            outwardIssue: {
              key: 'BCT-4950',
              fields: {
                summary: 'Baccarat first letter spec',
                status: { name: 'Done', statusCategory: { key: 'done' } },
              },
            },
          },
        ],
      },
    })
  }
  if (url.pathname === '/rest/api/3/search/jql' && init.method === 'GET') {
    return json({
      issues: [
        {
          key: 'DGT-1072',
          fields: {
            summary: 'First letter above spot',
            project: { key: 'DGT' },
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          },
        },
        {
          key: 'DGT-1073',
          fields: {
            summary: 'Top Card localization',
            project: { key: 'DGT' },
            status: { name: 'Done', statusCategory: { key: 'done' } },
          },
        },
      ],
    })
  }
  if (url.pathname.endsWith('/transitions')) return json({ transitions: [] })
  if (url.pathname.endsWith('/properties')) return json({ keys: [] })
  if (url.pathname.endsWith('/comment')) return json({ comments: [] })
  if (url.pathname.endsWith('/remotelink')) return json([])
  if (url.pathname === '/rest/api/3/issueLinkType') return json({ issueLinkTypes: [] })
  if (url.pathname === '/rest/api/3/attachment/962497') {
    return json({
      id: '962497',
      filename: 'spot.png',
      mimeType: 'image/png',
      size: SAMPLE_PNG.byteLength,
      content: 'https://example.atlassian.net/att/962497',
    })
  }
  if (url.pathname === '/att/962497') {
    return new Response(SAMPLE_PNG, { headers: { 'content-type': 'image/png' } })
  }
  return json({}, 404)
}

describe('MCP Figma & Jira enhancements', () => {
  test('visual describer caches OCR text in kv and skips model on repeated calls', async () => {
    const store = memoryStore()
    let calls = 0
    const describer = createVisualDescriber({
      store,
      agentFor: async () => ({
        name: 'fake',
        run: async (task) => {
          calls += 1
          expect(task.images).toHaveLength(1)
          expect(task.capabilities).toEqual([])
          return { text: '- Button displays "YOU WIN €50"', turns: 1 }
        },
      }),
    })

    const first = await describer.describe({
      kind: 'jira-attachment',
      bytes: SAMPLE_PNG,
      mimeType: 'image/png',
      label: 'win.png',
    })
    const second = await describer.describe({
      kind: 'jira-attachment',
      bytes: SAMPLE_PNG,
      mimeType: 'image/png',
      label: 'win.png',
    })
    expect(first).toBe('- Button displays "YOU WIN €50"')
    expect(second).toBe('- Button displays "YOU WIN €50"')
    expect(calls).toBe(1)
  })

  test('jira_read returns parent epic excerpt, sibling tasks, and screenshot OCR', async () => {
    const store = memoryStore()
    const describer = createVisualDescriber({
      store,
      agentFor: async () => ({
        name: 'fake',
        run: async () => ({ text: '- Spot shows "DRAGÓN" with red header', turns: 1 }),
      }),
    })

    const client = jiraClient({
      url: 'https://example.atlassian.net',
      flavor: 'cloud',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok' },
      fetch: jiraEpicFakeFetch,
    })

    const toolset = jiraToolset({
      resolveCaller: async () => ({
        mode: 'personal',
        client,
        siteUrl: 'https://example.atlassian.net',
        flavor: 'cloud',
        tokenHelpUrl: 'https://example.com/tokens',
      }),
      prepareAttachments: async (_caller, atts) =>
        Promise.all(
          atts.map(async (att) => ({
            ...att,
            visualDescription: await describer.describe({
              kind: 'jira-attachment',
              bytes: SAMPLE_PNG,
              mimeType: 'image/png',
              label: att.filename,
            }),
          })),
        ),
      describeAttachmentImage: (input) => describer.describe({ kind: 'jira-attachment', ...input }),
    })

    const res = await serveToolsets(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'jira_read', arguments: { key: 'DGT-1072' } },
        }),
      }),
      [toolset],
      { principal, usage: { record: () => {} }, now: () => new Date() },
    )
    const payload = (await res.json()) as {
      result: {
        content: Array<{ text: string }>
        structuredContent: {
          relatedContext?: { parent?: { key: string }; epicIssues?: Array<{ key: string }> }
        }
      }
    }
    const text = payload.result.content[0]?.text ?? ''
    expect(text).toContain('Parent context (DGT-959: Localization Rollout [In Progress])')
    expect(text).toContain('Roll out spot label rules')
    expect(text).toContain('BCT-4950')
    expect(text).toContain('Sibling tasks in DGT-959 (1)')
    expect(text).toContain('DGT-1073')
    expect(text).toContain('Spot shows "DRAGÓN" with red header')
    expect(payload.result.structuredContent.relatedContext?.parent?.key).toBe('DGT-959')
    expect(payload.result.structuredContent.relatedContext?.epicIssues?.map((i) => i.key)).toEqual([
      'DGT-1073',
    ])
  })

  test('figma_inspect prints per-node coordinates, typography, referenced components, animations, and mode="component"', async () => {
    const fakeFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const url = new URL(rawUrl)
        if (url.pathname === '/v1/files/F1' && url.searchParams.get('depth') === '1') {
          return json({
            name: 'Dragon Tiger',
            version: '3',
            lastModified: '2026-12-22T00:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [{ id: '0:1', name: 'Spots', type: 'CANVAS' }],
            },
          })
        }
        if (url.pathname === '/v1/files/F1/nodes') {
          const ids = url.searchParams.get('ids')
          if (ids === '20:1') {
            return json({
              name: 'Dragon Tiger',
              version: '3',
              lastModified: '2026-12-22T00:00:00Z',
              nodes: {
                '20:1': {
                  document: {
                    id: '20:1',
                    name: 'SpotSection',
                    type: 'FRAME',
                    absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 200 },
                    children: [
                      {
                        id: '20:2',
                        name: 'SpotCard',
                        type: 'INSTANCE',
                        componentId: '30:1',
                        componentProperties: {
                          'Variant#1:0': { type: 'VARIANT', value: 'Lose' },
                        },
                        absoluteBoundingBox: { x: 16, y: 24, width: 180, height: 100 },
                        interactions: [
                          {
                            trigger: { type: 'ON_HOVER' },
                            actions: [
                              {
                                type: 'NODE',
                                navigation: 'CHANGE_TO',
                                destinationId: '30:2',
                                transition: {
                                  type: 'SMART_ANIMATE',
                                  duration: 0.2,
                                  easing: { type: 'EASE_OUT' },
                                },
                              },
                            ],
                          },
                        ],
                        children: [
                          {
                            id: '20:3',
                            name: 'Label',
                            type: 'TEXT',
                            characters: 'DRAGÓN',
                            absoluteBoundingBox: { x: 32, y: 40, width: 120, height: 32 },
                            style: {
                              fontFamily: 'Stolzl',
                              fontWeight: 700,
                              fontSize: 24,
                              lineHeightPx: 32,
                              letterSpacing: 1.5,
                              textAlignHorizontal: 'CENTER',
                            },
                            fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
                          },
                        ],
                      },
                    ],
                  },
                  components: {
                    '30:1': {
                      key: 'k-lose',
                      name: 'Variant=Lose',
                      componentSetId: '30:0',
                    },
                  },
                  componentSets: {
                    '30:0': { key: 'k-set', name: 'SpotCard' },
                  },
                },
              },
            })
          }
          if (ids === '30:0' || ids === '30:2') {
            return json({
              name: 'Dragon Tiger',
              version: '3',
              lastModified: '2026-12-22T00:00:00Z',
              nodes: {
                '30:0': {
                  document: {
                    id: '30:0',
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
                        id: '30:1',
                        name: 'Variant=Lose',
                        type: 'COMPONENT',
                        children: [{ id: 't1', name: 'Label', type: 'TEXT', characters: 'DRAGÓN' }],
                      },
                      {
                        id: '30:2',
                        name: 'Variant=Win',
                        type: 'COMPONENT',
                        children: [
                          { id: 't1', name: 'Label', type: 'TEXT', characters: 'YOU WIN' },
                          { id: 't2', name: 'Amount', type: 'TEXT', characters: '€50' },
                        ],
                      },
                    ],
                  },
                },
                '30:2': {
                  document: {
                    id: '30:2',
                    name: 'Variant=Win',
                    type: 'COMPONENT',
                    opacity: 1,
                    children: [
                      { id: 't1', name: 'Label', type: 'TEXT', characters: 'YOU WIN' },
                      { id: 't2', name: 'Amount', type: 'TEXT', characters: '€50' },
                    ],
                  },
                },
              },
            })
          }
        }
        if (url.pathname.startsWith('/v1/images/')) {
          return json({ images: {} })
        }
        return json({ err: 'not found' }, 404)
      },
      { preconnect: () => {} },
    )

    const figma = createFigmaClient({ token: 'fig', fetch: fakeFetch })
    const toolset = figmaToolset({
      resolveCaller: async () => ({
        connected: true,
        client: figma,
        teamIds: [],
        projectIds: [],
        recentFiles: [],
        cachedCatalogFiles: [],
        tokenHelpUrl: 'https://help.figma.com',
      }),
      stageExport: async (input) => ({
        token: 'tok-1',
        filename: `${input.filename}.${input.extension}`,
        mimeType: input.mimeType,
        bytes: input.bytes.byteLength,
        expiresAt: new Date('2026-12-23T00:00:00Z').toISOString(),
        downloadUrl: 'https://example.com/dl',
      }),
      rememberFile: async () => {},
      rememberKnownFile: async () => {},
      getKnownFile: async () => undefined,
    })

    const callTool = async (args: Record<string, unknown>) => {
      const res = await serveToolsets(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'figma_inspect', arguments: args },
          }),
        }),
        [toolset],
        { principal, usage: { record: () => {} }, now: () => new Date() },
      )
      return (await res.json()) as { result: { content: Array<{ text: string }> } }
    }

    const specRes = await callTool({ fileKey: 'F1', nodeId: '20:1' })
    const specText = specRes.result.content[0]?.text ?? ''
    expect(specText).toContain('(180×100 @ 16,24)')
    expect(specText).toContain('font: Stolzl 700 24px/32px ls:1.5px align:center color:#ffffff')
    expect(specText).toContain('{SpotCard [Variant=Lose]}')
    expect(specText).toContain('Referenced Components & Variant Sets (1)')
    expect(specText).toContain('Variant: Lose | Win')
    expect(specText).toContain('Prototype Animations & Transitions (1)')
    expect(specText).toContain('SMART_ANIMATE 200ms')

    const compRes = await callTool({ fileKey: 'F1', nodeId: '30:0', mode: 'component' })
    const compText = compRes.result.content[0]?.text ?? ''
    expect(compText).toContain('## Component: SpotCard (COMPONENT_SET)')
    expect(compText).toContain('Added text: "€50"')
    expect(compText).toContain('Label: "DRAGÓN" → "YOU WIN"')
  })
})
