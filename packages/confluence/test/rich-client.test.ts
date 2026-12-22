import { describe, expect, test } from 'bun:test'

import {
  ConfluenceApiError,
  type ConfluenceCache,
  VersionConflictError,
  createConfluenceRichClient,
  decodeTinyLinkPageId,
  extractConfluenceExcerpt,
  extractConfluenceUrls,
  parseConfluenceUrl,
  replaceHeadingSectionInStorage,
  storageToMarkdown,
  storageToRichHtml,
} from '../src/index.ts'

function memoryCache(): ConfluenceCache {
  const map = new Map<string, unknown>()
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value)
    },
    delete: async (key) => {
      map.delete(key)
    },
  }
}

describe('Confluence URL parser, storage view & heading edits', () => {
  test('parses Cloud page, edit, blog, Data Center, display, space and tiny URLs', () => {
    expect(
      parseConfluenceUrl(
        'https://winfinity.atlassian.net/wiki/spaces/PD/pages/3447488522/Game+Lobby+-+BRD#Localization-requirements-by-game',
        'winfinity.atlassian.net',
      ),
    ).toMatchObject({
      kind: 'page',
      spaceKey: 'PD',
      pageId: '3447488522',
      titleHint: 'Game Lobby - BRD',
      anchor: 'Localization-requirements-by-game',
    })

    expect(
      parseConfluenceUrl('https://winfinity.atlassian.net/wiki/x/AQAA', 'winfinity.atlassian.net'),
    ).toMatchObject({
      kind: 'tiny',
      tinyCode: 'AQAA',
    })
    expect(decodeTinyLinkPageId('AQAA')).toBe('1')

    expect(
      parseConfluenceUrl('https://wiki.example.com/pages/viewpage.action?pageId=4242'),
    ).toMatchObject({ kind: 'page', pageId: '4242' })

    expect(parseConfluenceUrl('https://wiki.example.com/display/ENG/Runbook')).toMatchObject({
      kind: 'display',
      spaceKey: 'ENG',
      titleHint: 'Runbook',
    })

    const extracted = extractConfluenceUrls(
      'Check https://winfinity.atlassian.net/wiki/spaces/PD/pages/101/Spec and https://winfinity.atlassian.net/wiki/x/AQAA.',
      'winfinity.atlassian.net',
    )
    expect(extracted).toHaveLength(2)
  })

  test('converts Confluence storage macros to Markdown and safe HTML, and extracts anchor excerpts', () => {
    const storage =
      '<h2>Overview</h2><p>Main intro.</p>' +
      '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">Heads up</ac:parameter><ac:rich-text-body><p>Check <ac:structured-macro ac:name="status"><ac:parameter ac:name="title">READY</ac:parameter><ac:parameter ac:name="colour">Green</ac:parameter></ac:structured-macro></p></ac:rich-text-body></ac:structured-macro>' +
      '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">ts</ac:parameter><ac:plain-text-body><![CDATA[const x = 1]]></ac:plain-text-body></ac:structured-macro>' +
      '<h2>Localization requirements by game</h2><p>Support long betting grid labels for Dragon Tiger and Top Card.</p>' +
      '<ac:task-list><ac:task><ac:task-status>complete</ac:task-status><ac:task-body>Verify mobile</ac:task-body></ac:task></ac:task-list>' +
      '<ac:image><ri:attachment ri:filename="grid.png"/></ac:image>' +
      '<script>alert(1)</script>'

    const md = storageToMarkdown(storage)
    expect(md).toContain('## Overview')
    expect(md).toContain('> **Heads up**')
    expect(md).toContain('[STATUS: READY]')
    expect(md).toContain('```ts\nconst x = 1\n```')
    expect(md).toContain('- [x] Verify mobile')
    expect(md).not.toContain('alert(1)')

    const html = storageToRichHtml(storage, {
      attachmentUrls: { 'grid.png': 'data:image/png;base64,AAAA' },
    })
    expect(html).toContain('class="cf-callout info"')
    expect(html).toContain('id="localization-requirements-by-game"')
    expect(html).toContain('src="data:image/png;base64,AAAA"')
    expect(html).not.toContain('<script')

    const excerpt = extractConfluenceExcerpt(md, {
      anchor: 'Localization-requirements-by-game',
      maxChars: 80,
    })
    expect(excerpt).toContain('Support long betting grid labels')
  })

  test('replaces a single heading section while preserving macros outside it', () => {
    const storage =
      '<h2>Intro</h2><ac:structured-macro ac:name="warning"><ac:rich-text-body><p>Keep me</p></ac:rich-text-body></ac:structured-macro>' +
      '<h2>Release Notes</h2><p>Old text</p>' +
      '<h2>Appendix</h2><p>Untouched</p>'

    const updated = replaceHeadingSectionInStorage(storage, 'Release Notes', '<p>New text</p>')
    expect(updated.changed).toBe(true)
    expect(updated.matchedHeading).toBe('Release Notes')
    expect(updated.body).toContain('<p>Keep me</p>')
    expect(updated.body).toContain('<p>New text</p>')
    expect(updated.body).not.toContain('Old text')
    expect(updated.body).toContain('<p>Untouched</p>')
  })
})

describe('createConfluenceRichClient', () => {
  test('resolves tiny links, searches via CQL, edits sections with version lock, and isolates viewer cache', async () => {
    let pageCalls = 0
    let version = 3
    let body =
      '<h2>Summary</h2><ac:structured-macro ac:name="info"><ac:rich-text-body><p>Macro stays</p></ac:rich-text-body></ac:structured-macro><h2>Notes</h2><p>Old</p>'
    const cache = memoryCache()

    const fakeFetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      const auth = new Headers(init.headers).get('authorization')

      if (url.pathname === '/wiki/x/AbCd') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://winfinity.atlassian.net/wiki/spaces/PD/pages/555/Spec',
          },
        })
      }
      if (url.pathname === '/wiki/rest/api/search') {
        return Response.json({
          results: [
            {
              excerpt: '@@@hl@@@Spec@@@endhl@@@ excerpt',
              content: {
                id: '555',
                title: 'Spec',
                space: { key: 'PD', name: 'Product' },
                version: { number: version },
                _links: { webui: '/spaces/PD/pages/555/Spec' },
              },
            },
          ],
        })
      }
      if (url.pathname === '/wiki/rest/api/content/555' && init.method === 'GET') {
        if (auth === 'Basic ' + btoa('bob@example.com:tok-b')) {
          return Response.json({ message: 'Forbidden' }, { status: 403 })
        }
        pageCalls += 1
        return Response.json({
          id: '555',
          title: 'Spec',
          space: { key: 'PD', name: 'Product' },
          version: { number: version, when: '2026-12-22T10:00:00Z' },
          body: { storage: { value: body } },
          ancestors: [],
          metadata: { labels: { results: [{ name: 'brd' }] } },
          _links: { webui: '/spaces/PD/pages/555/Spec' },
        })
      }
      if (url.pathname === '/wiki/rest/api/content/555' && init.method === 'PUT') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}'
        const parsed = JSON.parse(rawBody) as {
          version: { number: number }
          body: { storage: { value: string } }
        }
        version = parsed.version.number
        body = parsed.body.storage.value
        return Response.json({
          id: '555',
          title: 'Spec',
          space: { key: 'PD', name: 'Product' },
          version: { number: version },
          body: { storage: { value: body } },
          ancestors: [],
          metadata: { labels: { results: [] } },
          _links: { webui: '/spaces/PD/pages/555/Spec' },
        })
      }
      return Response.json({ message: 'Not found' }, { status: 404 })
    }

    const alice = createConfluenceRichClient({
      url: 'https://winfinity.atlassian.net',
      auth: { kind: 'basic', email: 'alice@example.com', token: 'tok-a' },
      cache,
      viewerId: 'alice',
      fetch: fakeFetch,
    })
    const bob = createConfluenceRichClient({
      url: 'https://winfinity.atlassian.net',
      auth: { kind: 'basic', email: 'bob@example.com', token: 'tok-b' },
      cache,
      viewerId: 'bob',
      fetch: fakeFetch,
    })

    const found = await alice.searchPages({ query: 'Spec', space: 'PD' })
    expect(found[0]).toMatchObject({ id: '555', title: 'Spec', excerpt: 'Spec excerpt' })

    const tinyId = await alice.resolveRef('https://winfinity.atlassian.net/wiki/x/AbCd')
    expect(tinyId).toBe('555')

    const sum1 = await alice.getPageSummary('555')
    expect(sum1.title).toBe('Spec')
    expect(pageCalls).toBe(1)

    const sum2 = await alice.getPageSummary('555')
    expect(sum2.title).toBe('Spec')
    expect(pageCalls).toBe(1)

    let bobErr: unknown
    try {
      await bob.getPageSummary('555')
    } catch (error) {
      bobErr = error
    }
    expect(bobErr).toBeInstanceOf(ConfluenceApiError)

    let conflictErr: unknown
    try {
      await alice.updatePage({
        pageId: '555',
        content: '# Conflict',
        format: 'markdown',
        expectedVersion: 1,
      })
    } catch (error) {
      conflictErr = error
    }
    expect(conflictErr).toBeInstanceOf(VersionConflictError)

    const edited = await alice.replaceHeadingSection({
      pageId: '555',
      heading: 'Notes',
      content: 'Updated note',
      format: 'markdown',
      expectedVersion: 3,
    })
    expect(edited.changed).toBe(true)
    expect(edited.page.version).toBe(4)
    expect(edited.page.bodyStorage).toContain('Macro stays')
    expect(edited.page.bodyStorage).toContain('Updated note')
  })
})
