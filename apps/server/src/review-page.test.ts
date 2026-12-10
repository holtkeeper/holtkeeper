import { describe, expect, test } from 'bun:test'

import type { GitForge } from '@holtkeeper/forge'
import { parseRulesPage } from '@holtkeeper/rules'
import { memoryStore } from '@holtkeeper/store/memory'

import { effectiveNotes, reviewPageService } from './review-page.ts'

const files: Record<string, Record<string, string>> = {
  'shapes/widget': {
    'REVIEW.md': '- Widgets stay round.\n',
    'docs/sizes.md': '- Sizes are even.\n',
  },
  'shapes/widget-core': { 'REVIEW.md': '- Core widgets are pure.\n' },
}
const reads: string[] = []
const forge = {
  readFile: async (repo: string, path: string, ref?: string) => {
    reads.push(`${repo}:${path}@${ref ?? ''}`)
    return files[repo]?.[path]
  },
  listFiles: async (repo: string) =>
    Object.keys(files[repo] ?? {}).map((path) => ({ path, type: 'file' as const })),
  headCommit: async () => 'abc123',
} as unknown as GitForge

const setup = () => {
  const store = memoryStore()
  const service = reviewPageService({
    store,
    config: { forges: { work: { kind: 'fake', create: () => forge } as never } },
    now: () => new Date('2026-12-10T10:00:00.000Z'),
  })
  return { store, service }
}
const widget = { forge: 'work', path: 'shapes/widget' }
const core = { forge: 'work', path: 'shapes/widget-core' }

const savePage = (store: ReturnType<typeof memoryStore>, repo: string, text: string) =>
  store.reviewRules.putFile({
    repo,
    text,
    kind: 'page',
    useVirtual: false,
    at: '2026-12-10T09:00:00.000Z',
    by: 'jane',
  })

describe('reviewPageService', () => {
  test('reads local files at the target branch and other repositories at their head', async () => {
    const { service } = setup()
    reads.length = 0
    const nodes = parseRulesPage('@./docs/sizes.md\n@work:shapes/widget-core//REVIEW.md\n')
    const includes = await service.resolveIncludes(widget, nodes, {
      repoFiles: [],
      targetBranch: 'main',
    })
    expect(includes.map((include) => [include.line, include.status, include.text])).toEqual([
      [1, 'ok', '- Sizes are even.'],
      [2, 'ok', '- Core widgets are pure.'],
    ])
    expect(reads).toEqual([
      'shapes/widget:docs/sizes.md@main',
      'shapes/widget-core:REVIEW.md@abc123',
    ])
  })

  test('marks other forges, cycles and unreadable viewers', async () => {
    const { store, service } = setup()
    await savePage(store, 'work:shapes/widget-core', '@work:shapes/widget\n')
    const nodes = parseRulesPage('@other:shapes/widget-core\n@work:shapes/widget-core\n')
    const [other, page] = await service.resolveIncludes(widget, nodes)
    expect(other?.status).toBe('other-forge')
    expect(page?.status).toBe('ok')
    expect(page?.page?.includes.map((include) => include.status)).toEqual(['cycle'])
    const [forbidden] = await service.resolveIncludes(
      widget,
      parseRulesPage('@work:shapes/widget-core\n'),
      {
        canRead: () => false,
      },
    )
    expect(forbidden?.status).toBe('forbidden')
  })

  test('a page of another repository is expanded in place, later wins', async () => {
    const { store, service } = setup()
    await savePage(
      store,
      'work:shapes/widget',
      '@work:shapes/widget-core\n\n- Widget rules come last.\n',
    )
    const resolved = await service.resolveForReview(widget, { repoFiles: [] })
    expect(resolved.page).toBe('stored')
    expect(resolved.sources.map((source) => source.label)).toEqual([
      'Holtkeeper defaults',
      'Image checks',
      'shapes/widget-core › REVIEW.md',
      'rules page',
    ])
    expect(resolved.text.indexOf('Core widgets are pure.')).toBeLessThan(
      resolved.text.indexOf('Widget rules come last.'),
    )
    expect(await service.pageOf(core)).toMatchObject({ computed: true })
  })

  test('notes say the defaults come first only when the page leaves them out', () => {
    expect(effectiveNotes(true)).toHaveLength(3)
    expect(effectiveNotes(false).at(-1)).toBe('Holtkeeper defaults are read first.')
  })
})
