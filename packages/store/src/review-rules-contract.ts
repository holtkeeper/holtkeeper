import { expect, test } from 'bun:test'

import { ReviewFileVersionConflictError } from './review-rules.ts'
import type { ReviewProposal, Store } from './types.ts'

const at = (minute: number) => `2026-11-02T09:${String(minute).padStart(2, '0')}:00.000Z`

const proposal = (id: string, overrides: Partial<ReviewProposal> = {}): ReviewProposal => ({
  id,
  repo: 'work:acme/shop-web',
  key: `key ${id}`,
  status: 'open',
  origin: 'dismissal',
  text: 'Allow magic numbers in widget presets.',
  count: 1,
  evidence: [
    {
      mergeRequest: 7,
      findingTitle: 'Magic number',
      rule: { source: 'rules page', section: 'Numbers' },
      at: at(0),
    },
  ],
  createdAt: at(0),
  updatedAt: at(0),
  ...overrides,
})

/** Shared `ReviewRulesStore` contract tests; `store` returns a fresh, empty store per test. */
const rejection = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => {
      throw new Error('expected a rejection')
    },
    (error: unknown) => error,
  )

export function reviewRulesStoreTests(store: () => Store): void {
  test('review rules: putFile bumps the version and keeps history newest first', async () => {
    const rules = store().reviewRules
    const repo = 'work:acme/shop-web'
    expect(await rules.getFile(repo)).toBeUndefined()
    const first = await rules.putFile({
      repo,
      text: '- One.',
      useVirtual: false,
      at: at(1),
      by: 'u1',
    })
    expect(first).toEqual({
      repo,
      text: '- One.',
      kind: 'virtual',
      useVirtual: false,
      version: 1,
      updatedAt: at(1),
      updatedBy: 'u1',
    })
    await rules.putFile(
      { repo, text: '- Two.', useVirtual: true, at: at(2), by: 'u2', note: 'applied 2 proposals' },
      1,
    )
    expect(await rules.getFile(repo)).toMatchObject({
      text: '- Two.',
      useVirtual: true,
      version: 2,
    })
    expect(await rules.history(repo)).toEqual([
      {
        repo,
        version: 2,
        text: '- Two.',
        kind: 'virtual',
        useVirtual: true,
        author: 'u2',
        at: at(2),
        note: 'applied 2 proposals',
      },
      {
        repo,
        version: 1,
        text: '- One.',
        kind: 'virtual',
        useVirtual: false,
        author: 'u1',
        at: at(1),
      },
    ])
    expect(await rules.history(repo, 1)).toHaveLength(1)
    expect(await rules.history('work:acme/other')).toEqual([])
  })

  test('review rules: expectedVersion guards against concurrent edits, 0 for none', async () => {
    const rules = store().reviewRules
    const repo = 'work:acme/shop-web'
    const input = { repo, text: '- One.', useVirtual: false, at: at(1), by: 'u1' }
    expect(await rejection(rules.putFile(input, 1))).toBeInstanceOf(ReviewFileVersionConflictError)
    await rules.putFile(input, 0)
    expect(await rejection(rules.putFile({ ...input, text: 'x' }, 0))).toMatchObject({ stored: 1 })
    expect((await rules.getFile(repo))?.text).toBe('- One.')
    expect(await rules.history(repo)).toHaveLength(1)
  })

  test('review rules: links are idempotent per repository and source', async () => {
    const rules = store().reviewRules
    const source = { repo: 'work:acme/shared', kind: 'file' as const, path: 'REVIEW.md' }
    const link = {
      id: 'l1',
      repo: 'work:acme/shop-web',
      source,
      createdAt: at(1),
      createdBy: 'u1',
    }
    expect(await rules.addLink(link)).toEqual(link)
    expect(await rules.addLink({ ...link, id: 'l2', createdAt: at(2) })).toEqual(link)
    await rules.addLink({
      ...link,
      id: 'l3',
      repo: 'work:acme/shop-api',
      createdAt: at(3),
    })
    await rules.addLink({
      ...link,
      id: 'l4',
      source: { repo: 'work:acme/shared', kind: 'virtual' },
      createdAt: at(4),
    })
    expect((await rules.links('work:acme/shop-web')).map((item) => item.id)).toEqual(['l1', 'l4'])
    expect((await rules.linkedTo(source)).map((item) => item.id)).toEqual(['l1', 'l3'])
    expect(
      (await rules.linkedTo({ repo: 'work:acme/shared', kind: 'virtual' })).map((item) => item.id),
    ).toEqual(['l4'])
    expect((await rules.links('work:acme/shop-web'))[1]?.source).toEqual({
      repo: 'work:acme/shared',
      kind: 'virtual',
    })
    expect(await rules.removeLink('l1')).toBe(true)
    expect(await rules.removeLink('l1')).toBe(false)
    expect((await rules.linkedTo(source)).map((item) => item.id)).toEqual(['l3'])
  })

  test('review rules: a page continues the versions of the virtual file', async () => {
    const rules = store().reviewRules
    const repo = 'work:acme/shop-web'
    await rules.putFile({ repo, text: '- Old.', useVirtual: true, at: at(1), by: 'u1' })
    const page = await rules.putFile(
      { repo, text: '@@defaults\n', kind: 'page', useVirtual: false, at: at(2), by: 'u2' },
      1,
    )
    expect(page).toMatchObject({ kind: 'page', version: 2, useVirtual: false })
    expect((await rules.history(repo)).map((item) => item.kind)).toEqual(['page', 'virtual'])
  })

  test('review rules: replaceLinks sets the include index and keeps rows that stay', async () => {
    const rules = store().reviewRules
    const core = { repo: 'work:acme/widget-core', kind: 'file' as const, path: 'REVIEW.md' }
    const base = { repo: 'work:acme/widget-base', kind: 'virtual' as const }
    await rules.replaceLinks('work:acme/shop-web', [core, base], at(1), 'u1')
    const first = await rules.links('work:acme/shop-web')
    expect(first.map((link) => link.source)).toEqual(expect.arrayContaining([core, base]))
    const kept = first.find((link) => link.source.repo === core.repo)
    await rules.replaceLinks('work:acme/shop-web', [core], at(2), 'u2')
    expect(await rules.links('work:acme/shop-web')).toEqual(
      [kept].filter((link) => link !== undefined),
    )
    await rules.replaceLinks(
      'work:acme/shop-api',
      [core, { ...core, path: 'docs/a.md' }],
      at(3),
      'u3',
    )
    await rules.replaceLinks('work:acme/widget-core', [core], at(4), 'u4')
    await rules.replaceLinks(
      'work:acme/shop-cli',
      [{ repo: core.repo, kind: 'virtual' }],
      at(5),
      'u5',
    )
    const counts = await rules.includeCounts()
    expect(counts.get(core.repo)?.repos).toBe(3)
    expect(counts.get(core.repo)?.includers).toEqual([
      'work:acme/shop-api',
      'work:acme/shop-cli',
      'work:acme/shop-web',
    ])
    expect(Object.fromEntries(counts.get(core.repo)?.files ?? [])).toEqual({
      'REVIEW.md': 2,
      'docs/a.md': 1,
      '': 1,
    })
    expect(counts.has(base.repo)).toBe(false)
    await rules.replaceLinks('work:acme/shop-web', [], at(6), 'u1')
    expect(await rules.links('work:acme/shop-web')).toEqual([])
  })

  test('review rules: proposals filter, sort, round-trip and change status', async () => {
    const rules = store().reviewRules
    await rules.putProposal(proposal('p1', { category: 'style' }))
    await rules.putProposal(proposal('p2', { updatedAt: at(5), origin: 'miner', count: 3 }))
    await rules.putProposal(proposal('p3', { repo: 'work:acme/other', updatedAt: at(9) }))
    expect((await rules.proposals({})).map((item) => item.id)).toEqual(['p3', 'p2', 'p1'])
    expect((await rules.proposals({ repo: 'work:acme/shop-web' })).map((item) => item.id)).toEqual([
      'p2',
      'p1',
    ])
    expect(await rules.proposals({ repo: 'work:acme/shop-web', limit: 1 })).toHaveLength(1)
    expect(await rules.getProposal('p1')).toEqual(proposal('p1', { category: 'style' }))
    expect(await rules.getProposal('nope')).toBeUndefined()

    expect(await rules.setProposalStatus(['p1', 'p2', 'nope'], 'dropped', 'u1', at(10))).toBe(2)
    expect(await rules.setProposalStatus(['p1'], 'dropped', 'u1', at(11))).toBe(0)
    expect(
      (await rules.proposals({ repo: 'work:acme/shop-web', status: ['open'] })).map((p) => p.id),
    ).toEqual([])
    expect(await rules.getProposal('p1')).toMatchObject({
      status: 'dropped',
      decidedBy: 'u1',
      decidedAt: at(10),
      updatedAt: at(10),
    })
    expect((await rules.proposals({ status: ['open', 'applied'] })).map((item) => item.id)).toEqual(
      ['p3'],
    )
  })
}
