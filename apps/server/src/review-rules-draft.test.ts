import { describe, expect, test } from 'bun:test'

import type { Agent, AgentTask } from '@holtkeeper/agent'
import type { ReviewProposal } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import {
  REVIEW_DRAFT_COST_CAP_USD,
  REVIEW_DRAFT_TASK_KIND,
  draftPrompt,
  reviewDrafts,
  writeReviewDraft,
} from './review-rules-draft.ts'

const repo = { forge: 'work', path: 'shapes/circle' }
const at = '2026-12-01T10:00:00.000Z'

const proposal = (id: string, text: string): ReviewProposal => ({
  id,
  repo: 'work:shapes/circle',
  key: id,
  status: 'open',
  origin: 'dismissal',
  text,
  count: 2,
  evidence: [{ mergeRequest: 3, findingTitle: 'Widget size changes', at }],
  createdAt: at,
  updatedAt: at,
})

const input = {
  current: '# Review\n\n- Widgets keep their size.\n',
  base: { kind: 'virtual' as const, version: 3 },
  proposals: [proposal('p1', 'Do not flag widget sizes in tests')],
  others: [{ label: 'AGENTS.md', text: '# Setup\n\nRun it.\n\n## Style\n' }],
}

const fixedDraft = (text: string) => async () => ({
  text,
  changes: [],
  proposalIds: [],
  base: { kind: 'repo' as const },
})

describe('draftPrompt', () => {
  test('carries the file, the suggestions and only the headings of other files', () => {
    const prompt = draftPrompt(input)
    expect(prompt).toContain('- Widgets keep their size.')
    expect(prompt).toContain('"id": "p1"')
    expect(prompt).toContain('Widget size changes')
    expect(prompt).toContain('- AGENTS.md: Setup; Style')
    expect(prompt).not.toContain('Run it.')
  })
})

describe('writeReviewDraft', () => {
  test('one capped tool-less call; unknown suggestion ids are dropped', async () => {
    const tasks: AgentTask[] = []
    const agent: Agent = {
      name: 'fake',
      run: (async (task: AgentTask) => {
        tasks.push(task)
        return {
          text: '',
          turns: 1,
          output: {
            text: '# Review\n\n- Widgets keep their size.\n- Sizes in tests are fine.',
            changes: [{ kind: 'add', summary: 'Sizes in tests', proposalIds: ['p1', 'zz'] }],
          },
        }
      }) as Agent['run'],
    }
    const draft = await writeReviewDraft(agent, input)
    expect(draft.changes).toEqual([{ kind: 'add', summary: 'Sizes in tests', proposalIds: ['p1'] }])
    expect(draft.base).toEqual({ kind: 'virtual', version: 3 })
    expect(draft.text.endsWith('fine.\n')).toBe(true)
    expect(tasks[0]).toMatchObject({
      taskKind: REVIEW_DRAFT_TASK_KIND,
      tier: 'main',
      maxCostUsd: REVIEW_DRAFT_COST_CAP_USD,
      capabilities: [],
      toolsets: [],
    })
  })
})

describe('reviewDrafts', () => {
  test('keeps one draft per repository and a new start replaces a finished one', async () => {
    const store = memoryStore()
    const background: Promise<unknown>[] = []
    const drafts = reviewDrafts({
      kv: store.kv!,
      now: () => new Date(at),
      onBackground: (work) => void background.push(work),
    })
    expect(await drafts.read(repo)).toEqual({ status: 'none' })
    expect((await drafts.start(repo, fixedDraft('first'))).status).toBe('running')
    await Promise.all(background)
    expect(await drafts.read(repo)).toMatchObject({ status: 'done', text: 'first' })
    await drafts.start(repo, fixedDraft('second'))
    await Promise.all(background)
    expect(await drafts.read(repo)).toMatchObject({ status: 'done', text: 'second' })
  })
})
