import { describe, expect, test } from 'bun:test'

import type { Agent, AgentTask } from '@holtkeeper/agent'

import { computeQaDelta, snapshotChanges, summarizeTaskDelta } from './delta.ts'
import type { QaChange } from './model.ts'

const makeChange = (overrides: Partial<QaChange> = {}): QaChange => ({
  repo: { forge: 'work', path: 'acme/checkout-web' },
  kind: 'open-merge-request',
  id: '!42',
  branch: 'main',
  title: 'Round cart totals',
  at: '2026-12-20T10:00:00.000Z',
  authors: ['Alex'],
  keys: ['ABC-123'],
  commits: ['aaa111'],
  head: 'aaa111',
  url: 'https://git.example.com/acme/checkout-web/-/merge_requests/42',
  ...overrides,
})

describe('computeQaDelta', () => {
  test('distinguishes added, code-updated, state-only-updated, removed and unchanged changes', () => {
    const mr42 = makeChange({ id: '!42', head: 'aaa111', kind: 'open-merge-request' })
    const mr19 = makeChange({
      repo: { forge: 'work', path: 'acme/orders-api' },
      id: '!19',
      head: 'bbb222',
      kind: 'merge-request',
    })
    const mr77 = makeChange({ id: '!77', head: 'old777', kind: 'open-merge-request' })
    const snap = snapshotChanges([mr42, mr19, mr77])

    const mr42Updated = makeChange({ id: '!42', head: 'ccc333', kind: 'merge-request' })
    const mr50Added = makeChange({ id: '!50', head: 'ddd444', kind: 'merge-request' })

    const delta = computeQaDelta(snap, [mr42Updated, mr19, mr50Added])
    expect(delta.hasChanges).toBe(true)
    expect(delta.hasCodeChanges).toBe(true)
    expect(delta.added.map((c) => c.id)).toEqual(['!50'])
    expect(delta.updated).toHaveLength(1)
    expect(delta.updated[0]?.codeChanged).toBe(true)
    expect(delta.updated[0]?.previous.head).toBe('aaa111')
    expect(delta.updated[0]?.current.head).toBe('ccc333')
    expect(delta.removed.map((c) => c.id)).toEqual(['!77'])
    expect(delta.unchanged.map((c) => c.id)).toEqual(['!19'])
  })

  test('detects merge without new commits as hasChanges=true, hasCodeChanges=false', () => {
    const open = makeChange({ id: '!42', head: 'aaa111', kind: 'open-merge-request' })
    const merged = makeChange({ id: '!42', head: 'aaa111', kind: 'merge-request' })
    const delta = computeQaDelta(snapshotChanges([open]), [merged])
    expect(delta.hasChanges).toBe(true)
    expect(delta.hasCodeChanges).toBe(false)
    expect(delta.updated[0]?.codeChanged).toBe(false)
  })
})

describe('summarizeTaskDelta', () => {
  test('passes delta diffs, QA comments and language with English terms rule to the agent', async () => {
    const calls: AgentTask[] = []
    const agent: Agent = {
      name: 'fake',
      run: async <Output>(task: AgentTask<Output>) => {
        calls.push(task)
        return {
          text: '',
          turns: 1,
          model: 'sonnet',
          costUsd: 0.02,
          output: {
            overview: 'Updated decimal rounding for three-digit fractions.',
            changes: ['Fractional tax values now use half-even rounding.'],
            feedbackCoverage: [
              {
                feedback: 'Tax rounds up on 0.005',
                status: 'addressed',
                note: 'Updated rounding mode in checkout calculation.',
              },
            ],
            retestFocus: ['Re-check multi-item discount cart at 0.005 boundary.'],
            autotests: [{ level: 'unit', idea: 'Cover half-even tax rounding boundaries.' }],
            risks: ['Invoice export uses the same rounding helper.'],
            questions: [],
          } as Output,
        }
      },
    }

    const change = makeChange({ id: '!42', head: 'ccc333', kind: 'merge-request' })
    const result = await summarizeTaskDelta(agent, {
      key: 'ABC-123',
      title: 'Fix tax rounding',
      round: 2,
      previousRoundAt: '2026-12-21T10:00:00.000Z',
      items: [
        {
          kind: 'updated',
          change,
          previousHead: 'aaa111',
          previousKind: 'open-merge-request',
          excerpt: '--- modified src/tax.ts\n+roundHalfEven(total)',
        },
      ],
      qaComments: [
        {
          author: 'Dana QA',
          at: '2026-12-21T14:00:00.000Z',
          body: 'Tax rounds up on 0.005 instead of half-even.',
        },
      ],
      language: 'Russian',
      keepEnglishTerms: true,
    })

    expect(result.sections.feedbackCoverage).toHaveLength(1)
    expect(calls[0]?.system).toContain('Write every text in Russian.')
    expect(calls[0]?.system).toContain('established technical and QA terms')
    expect(calls[0]?.prompt).toContain('aaa111..ccc333')
    expect(calls[0]?.prompt).toContain('Dana QA')
  })
})
