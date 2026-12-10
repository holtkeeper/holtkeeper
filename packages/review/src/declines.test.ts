import { describe, expect, test } from 'bun:test'

import type { Discussion } from '@holtkeeper/forge'

import { fakeAgent } from '../test/fakes.ts'
import { classifyDeclines, collectDeclines, declineCandidates } from './declines.ts'
import { findingMarker } from './dedupe.ts'
import { DISMISSED_MARKER, fixedFindingBody } from './format.ts'
import type { ReviewUsage } from './schema.ts'

let nextNote = 1
const thread = (id: string, notes: [author: string, body: string][]): Discussion => ({
  id,
  resolvable: true,
  resolved: false,
  notes: notes.map(([author, body]) => ({
    id: nextNote++,
    author,
    body,
    createdAt: '',
    system: false,
  })),
  position: { path: 'src/shape.ts', line: 3, side: 'new', headSha: 'h' },
})

const finding = (id: string) =>
  `**Minor** · style — **Widget names**\n\nUse full names.\n\n${findingMarker(id)}`

describe('declineCandidates', () => {
  test('keeps finding threads people answered without mentioning the bot', () => {
    const discussed = thread('a', [
      ['bot', finding('f1')],
      ['ann', 'We use short names on purpose here.'],
      ['ben', 'Agreed, it is our convention.'],
    ])
    const asked = thread('b', [
      ['bot', finding('f2')],
      ['ann', '@bot why is this wrong?'],
    ])
    const fixed = thread('c', [
      ['bot', fixedFindingBody(finding('f3'), 'a'.repeat(40))],
      ['ann', 'Not needed.'],
    ])
    const dismissed = thread('d', [
      ['bot', `${finding('f4')}\n\n${DISMISSED_MARKER}`],
      ['ann', 'Wrong.'],
    ])
    const quiet = thread('e', [['bot', finding('f5')]])
    const theirs = thread('f', [
      ['ann', 'A question'],
      ['ben', 'An answer'],
    ])
    const candidates = declineCandidates([discussed, asked, fixed, dismissed, quiet, theirs], 'bot')
    expect(candidates).toEqual([
      {
        discussionId: 'a',
        findingId: 'f1',
        finding: '**Minor** · style — **Widget names**\n\nUse full names.',
        path: 'src/shape.ts',
        replies: [
          {
            noteId: discussed.notes[1]!.id,
            author: 'ann',
            text: 'We use short names on purpose here.',
          },
          { noteId: discussed.notes[2]!.id, author: 'ben', text: 'Agreed, it is our convention.' },
        ],
        key: `a@${String(discussed.notes[2]!.id)}`,
      },
    ])
  })
})

describe('classifyDeclines', () => {
  const candidates = declineCandidates(
    [
      thread('a', [
        ['bot', finding('f1')],
        ['ann', 'We use short names on purpose.'],
      ]),
      thread('b', [
        ['bot', finding('f2')],
        ['ann', 'Will fix tomorrow.'],
      ]),
    ],
    'bot',
  )

  test('one fast call; only clear declines with a reason become proposals', async () => {
    const { agent, tasks } = fakeAgent({
      review: [
        {
          threads: [
            { id: 1, declines: true, proposal: 'Allow short widget names.' },
            { id: 2, declines: false },
          ],
        },
      ],
    })
    const usage: ReviewUsage = { turns: 0 }
    const proposals = await classifyDeclines({ agent, dir: '/tmp', candidates, usage })
    expect(tasks.map((task) => task.tier)).toEqual(['fast'])
    expect(proposals).toEqual([
      {
        text: 'Allow short widget names.',
        path: 'src/shape.ts',
        noteId: candidates[0]!.replies[0]!.noteId,
        excerpt: 'We use short names on purpose.',
      },
    ])
    expect(usage.turns).toBe(2)
  })

  test('a failed call proposes nothing', async () => {
    const agent = {
      name: 'broken',
      run: async () => {
        throw new Error('down')
      },
    }
    const usage: ReviewUsage = { turns: 0 }
    expect(await classifyDeclines({ agent, dir: '/tmp', candidates, usage })).toBeUndefined()
  })
})

const claimsOf = () => {
  const held = new Set<string>()
  return {
    held,
    claim: async (key: string) => (held.has(key) ? false : (held.add(key), true)),
    release: async (key: string) => void held.delete(key),
  }
}

describe('collectDeclines', () => {
  const discussions = [
    thread('a', [
      ['bot', finding('f1')],
      ['ann', 'We use short names on purpose.'],
    ]),
  ]
  test('classifies each thread state once and adds its proposals', async () => {
    const claims = claimsOf()
    const added: string[] = []
    const { agent, tasks } = fakeAgent({
      review: [{ threads: [{ id: 1, declines: true, proposal: 'Allow short widget names.' }] }],
    })
    const run = () =>
      collectDeclines({
        agent,
        dir: '/tmp',
        claims,
        keyPrefix: 'k:',
        discussions: async () => discussions,
        botUsername: 'bot',
        add: async (proposal) => void added.push(proposal.text),
      })
    expect(await run()).toMatchObject({ turns: 2 })
    expect(await run()).toBeUndefined()
    expect(added).toEqual(['Allow short widget names.'])
    expect(tasks).toHaveLength(1)
  })

  test('a failed classification frees its threads for the next run', async () => {
    const claims = claimsOf()
    const agent = {
      name: 'broken',
      run: async () => {
        throw new Error('down')
      },
    }
    await collectDeclines({
      agent,
      dir: '/tmp',
      claims,
      keyPrefix: 'k:',
      discussions: async () => discussions,
      botUsername: 'bot',
      add: async () => undefined,
    })
    expect(claims.held.size).toBe(0)
  })
})
