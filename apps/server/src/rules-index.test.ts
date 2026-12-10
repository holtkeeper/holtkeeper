import { describe, expect, test } from 'bun:test'

import type { GitForge } from '@holtkeeper/forge'
import { memoryStore } from '@holtkeeper/store/memory'

import { readRulesIndex, readRulesSummaries } from './review-rules.ts'
import { rulesIndex } from './rules-index.ts'

describe('rulesIndex', () => {
  test('indexes missing repositories once and refreshes only stale ones', async () => {
    const kv = memoryStore().kv
    if (!kv) throw new Error('no kv')
    let head = 'abc123'
    let listings = 0
    const forge = {
      readFile: async (_repo: string, path: string) =>
        path === 'REVIEW.md' ? '- One.\n- Two.\n' : '# Notes\n',
      listFiles: async () => {
        listings++
        return ['REVIEW.md', 'src/widget/REVIEW.md', 'docs/guide.md'].map((path) => ({
          path,
          type: 'file' as const,
        }))
      },
      headCommit: async () => head,
    } as unknown as GitForge
    let now = new Date('2026-12-10T10:00:00.000Z')
    const index = rulesIndex({
      kv,
      config: { forges: { work: { kind: 'fake', create: () => forge } as never } },
      now: () => now,
    })
    const widget = { forge: 'work', path: 'shapes/widget' }
    await Promise.all([index.ensure([widget]), index.ensure([widget])])
    expect(listings).toBe(1)
    expect(await readRulesIndex(kv, 'work:shapes/widget')).toMatchObject({
      head: 'abc123',
      reviewMd: true,
      rules: 2,
      docs: ['docs/guide.md'],
      docsTotal: 1,
    })
    await index.refresh([widget])
    expect(listings).toBe(1)
    now = new Date('2026-12-12T10:00:00.000Z')
    await index.refresh([widget])
    expect(listings).toBe(1)
    expect((await readRulesIndex(kv, 'work:shapes/widget'))?.checkedAt).toBe(now.toISOString())
    head = 'def456'
    await index.forget(widget)
    await index.refresh([widget])
    expect(listings).toBe(2)
    expect((await readRulesIndex(kv, 'work:shapes/widget'))?.head).toBe('def456')
    expect((await readRulesSummaries(kv, 'work')).get('shapes/widget')).toMatchObject({
      head: 'def456',
      reviewMd: true,
      rules: 2,
      docsTotal: 1,
    })
  })

  test('a push that adds REVIEW.md shows at once; missing repositories are all indexed', async () => {
    const kv = memoryStore().kv
    if (!kv) throw new Error('no kv')
    let files = ['docs/guide.md']
    let head = 'a1'
    const forge = {
      readFile: async (_repo: string, path: string) =>
        files.includes(path) ? '- One.\n' : undefined,
      listFiles: async () => files.map((path) => ({ path, type: 'file' as const })),
      headCommit: async () => head,
    } as unknown as GitForge
    const now = new Date('2026-12-10T10:00:00.000Z')
    const index = rulesIndex({
      kv,
      config: { forges: { work: { kind: 'fake', create: () => forge } as never } },
      now: () => now,
    })
    const repos = Array.from({ length: 60 }, (_, i) => ({ forge: 'work', path: `shapes/w${i}` }))
    await index.refresh(repos)
    expect((await readRulesSummaries(kv, 'work')).size).toBe(60)
    const [first] = repos
    if (!first) throw new Error('no repo')
    expect((await readRulesSummaries(kv, 'work')).get(first.path)?.reviewMd).toBe(false)
    files = ['REVIEW.md', 'docs/guide.md']
    head = 'b2'
    await index.forget(first)
    await index.ensure([first])
    expect((await readRulesSummaries(kv, 'work')).get(first.path)?.reviewMd).toBe(true)
  })
})
