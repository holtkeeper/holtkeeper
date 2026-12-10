import { describe, expect, test } from 'bun:test'

import { memoryStore } from '@holtkeeper/store/memory'

import {
  MAX_OPEN_PROPOSALS,
  addProposal,
  cleanProposalText,
  setProposalsStatus,
  wordOverlap,
} from './review-proposals.ts'

const repo = { forge: 'work', path: 'shapes/circle' }
const at = '2026-12-01T10:00:00.000Z'
const evidence = { mergeRequest: 4, at }

const setup = () => {
  const store = memoryStore()
  return { store, deps: { store, now: () => new Date(at) } }
}

describe('cleanProposalText', () => {
  test('drops mentions and extra spaces', () => {
    expect(cleanProposalText('  @dev-one   Widgets   keep @bot.name their size ')).toBe(
      'Widgets keep their size',
    )
  })
})

describe('wordOverlap', () => {
  test('counts shared words over the longer text', () => {
    expect(wordOverlap('a b c d', 'a b c d e')).toBe(0.8)
    expect(wordOverlap('', '')).toBe(0)
  })
})

describe('addProposal', () => {
  test('a repeat with the same words is counted up and keeps the newest evidence', async () => {
    const { store, deps } = setup()
    const first = await addProposal(deps, repo, {
      origin: 'dismissal',
      text: 'Do not flag widget sizes in tests',
      evidence,
    })
    expect(first.status).toBe('added')
    for (let index = 0; index < 6; index++)
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      await addProposal(deps, repo, {
        origin: 'downvote',
        text: 'Do not flag widget sizes in tests!',
        evidence: { mergeRequest: 10 + index, at },
      })
    const [stored, ...rest] = await store.reviewRules.proposals({ repo: 'work:shapes/circle' })
    expect(rest).toEqual([])
    expect(stored?.count).toBe(7)
    expect(stored?.evidence.map((item) => item.mergeRequest)).toEqual([11, 12, 13, 14, 15])
  })

  test('near repeats merge, other texts stay apart', async () => {
    const { store, deps } = setup()
    await addProposal(deps, repo, {
      origin: 'miner',
      text: 'Widgets keep their size when the panel resizes',
      evidence: [evidence],
    })
    const merged = await addProposal(deps, repo, {
      origin: 'miner',
      text: 'Widgets keep their size when a panel resizes',
      evidence: [evidence],
    })
    expect(merged.status).toBe('merged')
    await addProposal(deps, repo, { origin: 'miner', text: 'Gadgets are lazy', evidence })
    expect(await store.reviewRules.proposals({ repo: 'work:shapes/circle' })).toHaveLength(2)
  })

  test('past the open cap the oldest proposals seen once are dropped', async () => {
    const { store } = setup()
    let clock = Date.parse(at)
    const deps = { store, now: () => new Date(clock) }
    for (let index = 0; index < MAX_OPEN_PROPOSALS; index++) {
      clock += 1000
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      await addProposal(deps, repo, {
        origin: 'miner',
        text: `rule number ${index} about widget${index}`,
        evidence,
      })
    }
    clock += 1000
    await addProposal(deps, repo, { origin: 'miner', text: 'one more gadget rule', evidence })
    const open = await store.reviewRules.proposals({
      repo: 'work:shapes/circle',
      status: ['open'],
      limit: 1000,
    })
    expect(open).toHaveLength(MAX_OPEN_PROPOSALS)
    expect(open.map((proposal) => proposal.text)).not.toContain('rule number 0 about widget0')
  })

  test('an empty text is refused', async () => {
    const { deps } = setup()
    expect(addProposal(deps, repo, { origin: 'miner', text: ' @dev ', evidence })).rejects.toThrow()
  })
})

describe('setProposalsStatus', () => {
  test('changes proposals of the repository only', async () => {
    const { store, deps } = setup()
    const own = await addProposal(deps, repo, { origin: 'miner', text: 'Own rule', evidence })
    const other = await addProposal(
      deps,
      { forge: 'work', path: 'shapes/square' },
      { origin: 'miner', text: 'Other rule', evidence },
    )
    expect(
      await setProposalsStatus(deps, repo, [own.proposal.id, other.proposal.id], 'dropped', 'u1'),
    ).toBe(1)
    expect((await store.reviewRules.getProposal(other.proposal.id))?.status).toBe('open')
    expect(await store.reviewRules.getProposal(own.proposal.id)).toMatchObject({
      status: 'dropped',
      decidedBy: 'u1',
    })
  })
})
