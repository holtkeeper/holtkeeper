import { describe, expect, test } from 'bun:test'

import { createFakeRunner } from '@holtkeeper/exec/testing'
import type { Discussion, GitForge } from '@holtkeeper/forge'
import { memoryMessageStore } from '@holtkeeper/messages'
import type { AnalysisStore } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import { addedFile, fakeAgent, fakeForge } from '../test/fakes.ts'
import { createReviewAnalyzer, reviewLocale, reviewOptionsSchema } from './analyzer.ts'
import type { ReviewIntro } from './format.ts'
import { boxSteps, stepsLine } from './live.ts'
import { englishReviewMessages, reviewMessageCatalog } from './messages.ts'
import {
  PROGRESS_MARKER,
  STAGE_MINUTES,
  minutesLeft,
  progressText,
  startProgress,
} from './progress.ts'

const repo = { forge: 'work', path: 'toys/shelf' }

/** A forge with editable standalone notes on top of `fakeForge`. */
function noteForge(options: { discussions?: Discussion[]; canDelete?: boolean } = {}) {
  const base = fakeForge({
    files: [
      {
        oldPath: 'src/widget.ts',
        newPath: 'src/widget.ts',
        status: 'added',
        diff: addedFile(['export const widget = 1']),
      },
    ],
    discussions: options.discussions ?? [],
  })
  const notes = new Map<number, string>()
  const deleted: number[] = []
  const events: string[] = []
  let next = 100
  const forge: GitForge = {
    ...base.forge,
    getCurrentUser: async () => ({ username: 'shelf-bot', name: 'Shelf bot' }),
    postMergeRequestNote: async (_repo, _id, body) => {
      const noteId = next++
      notes.set(noteId, body)
      events.push('post')
      return { noteId }
    },
    updateMergeRequestNote: async (_repo, _id, noteId, body) => {
      notes.set(noteId, body)
      events.push('update')
    },
    submitReview: async (...args) => {
      events.push('review')
      return base.forge.submitReview?.(...args) ?? { posted: 0, failed: [] }
    },
    ...(options.canDelete !== false && {
      deleteMergeRequestNote: async (_repo: string, _id: number, noteId: number) => {
        notes.delete(noteId)
        deleted.push(noteId)
        events.push('delete')
      },
    }),
  }
  return { ...base, forge, notes, deleted, events }
}

const leftover = (author: string, id: number): Discussion => ({
  id: `d${id}`,
  resolvable: false,
  resolved: false,
  notes: [
    {
      id,
      author,
      body: `Still running\n\n${PROGRESS_MARKER}`,
      createdAt: '',
      system: false,
    },
  ],
})

describe('startProgress', () => {
  test('posts the note, deletes our leftovers first and removes it when done', async () => {
    const { forge, notes, deleted } = noteForge({
      discussions: [leftover('Shelf-Bot', 5), leftover('someone', 6)],
    })
    const progress = await startProgress({
      forge,
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
      owner: 'shelf-bot',
    })
    expect(deleted).toEqual([5])
    expect([...notes.values()][0]).toContain('Holtkeeper is reviewing this merge request')
    expect([...notes.values()][0]).toContain(PROGRESS_MARKER)
    await progress.finish()
    expect(notes.size).toBe(0)
  })

  test('says the review finished or failed where notes cannot be deleted', async () => {
    const { forge, notes } = noteForge({ canDelete: false })
    const done = await startProgress({
      forge,
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
    })
    await done.finish()
    expect([...notes.values()][0]).toContain('has finished')
    const failed = await startProgress({
      forge,
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
    })
    await failed.fail()
    expect([...notes.values()][1]).toContain('Mention Holtkeeper in a comment to try again.')
  })

  test('shows the stage, edits only when the text changes and stops editing once done', async () => {
    const { forge, notes, events } = noteForge({ canDelete: false })
    const progress = await startProgress({
      forge,
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
    })
    progress.update({ stage: 'review', parts: 3, done: 0, deep: true })
    progress.update({ stage: 'review', parts: 3, done: 0, deep: true })
    progress.update({ stage: 'review', parts: 3, done: 1, deep: true })
    await Bun.sleep(0)
    expect([...notes.values()][0]).toContain('🔵 **Review** — 1 of 3 parts, ~')
    // An edit still queued when the review ends is dropped.
    progress.update({ stage: 'cross', parts: 3, deep: true })
    await progress.finish()
    progress.update({ stage: 'post' })
    await Bun.sleep(0)
    expect(events).toEqual(['post', 'update', 'update', 'update'])
    expect([...notes.values()][0]).toContain('has finished')
  })

  test('time passing alone never edits the note; a new part or finding count does', async () => {
    const { forge, events, notes } = noteForge({ canDelete: false })
    const realNow = Date.now
    let clock = realNow()
    Date.now = () => clock
    try {
      const progress = await startProgress({
        forge,
        repo: repo.path,
        mergeRequest: 7,
        messages: englishReviewMessages,
        intro: {
          liveStatus: 'https://hk.example/badge/review/t.svg',
        },
      })
      const review = { stage: 'review', parts: 3, done: 1, deep: false } as const
      progress.update(review)
      await Bun.sleep(0)
      const first = [...notes.values()][0]
      for (const minutes of [1, 2, 3]) {
        clock += 60_000 * minutes
        progress.update(review)
      }
      await Bun.sleep(0)
      expect(events).toEqual(['post', 'update'])
      expect([...notes.values()][0]).toBe(first)
      progress.update({ ...review, done: 2 })
      progress.update({ stage: 'verify', findings: 2 })
      progress.update({ stage: 'verify', findings: 2 })
      progress.update({ stage: 'verify', findings: 3 })
      await Bun.sleep(0)
      expect(events).toEqual(['post', 'update', 'update', 'update', 'update'])
      expect([...notes.values()][0]).toContain('🔵 **Verify** — 3 findings, ~')
      await progress.finish()
    } finally {
      Date.now = realNow
    }
  })

  test('shows one MCP banner from the start and in every edit', async () => {
    const { forge, notes } = noteForge()
    const banner = 'https://hk.example/badge/card/en/mcp-compact.svg'
    const progress = await startProgress({
      forge,
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
      intro: { mcpPromo: { url: 'https://hk.example/account/agents', banner } },
    })
    const count = () => ([...notes.values()][0] ?? '').split(banner).length - 1
    expect(count()).toBe(1)
    progress.update({ stage: 'verify', findings: 2 })
    await Bun.sleep(0)
    expect([...notes.values()][0]).toContain('🔵 **Verify** — 2 findings')
    expect(count()).toBe(1)
    await progress.finish()
  })

  test('a failed edit is tried again by the next update of the same stage', async () => {
    const { forge, events } = noteForge({ canDelete: false })
    let failing = 1
    const logs: string[] = []
    const progress = await startProgress({
      forge: {
        ...forge,
        updateMergeRequestNote: async (...args) => {
          if (failing-- > 0) throw new Error('gateway timeout')
          await forge.updateMergeRequestNote?.(...args)
        },
      },
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
      log: (line) => logs.push(line),
    })
    const review = { stage: 'review', parts: 3, done: 1, deep: false } as const
    progress.update(review)
    await Bun.sleep(0)
    expect(logs[0]).toContain('gateway timeout')
    expect(events).toEqual(['post'])
    progress.update(review)
    await Bun.sleep(0)
    progress.update(review)
    await Bun.sleep(0)
    expect(events).toEqual(['post', 'update'])
    await progress.finish()
  })

  test('a forge that refuses notes does not stop the review', async () => {
    const { forge } = noteForge()
    const logs: string[] = []
    const progress = await startProgress({
      forge: {
        ...forge,
        postMergeRequestNote: async () => {
          throw new Error('comments are off')
        },
      },
      repo: repo.path,
      mergeRequest: 7,
      messages: englishReviewMessages,
      log: (line) => logs.push(line),
    })
    await progress.finish()
    expect(logs[0]).toContain('comments are off')
  })
})

/** Runs the review analyzer on `forge` with a fake agent. */
const run = async (
  forge: GitForge,
  options: Record<string, unknown> = {},
  deps: Parameters<typeof createReviewAnalyzer>[0] = {},
  agentOutputs: Record<string, unknown[]> = {},
  history?: { analyses: AnalysisStore },
) => {
  const { agent, tasks } = fakeAgent(agentOutputs)
  const analyzer = createReviewAnalyzer(deps)
  const result = await analyzer.run({
    repo,
    forge,
    runner: createFakeRunner().runner,
    agent,
    ...(history && { history }),
    options: reviewOptionsSchema.parse({ mergeRequest: 7, includeChecks: false, ...options }),
  })
  return { result, tasks }
}

/** The first note the analyzer posts when `introFor` gives `intro`. */
const firstNoteWith = async (intro: ReviewIntro) => {
  const { forge } = noteForge()
  const bodies: string[] = []
  await run(
    {
      ...forge,
      postMergeRequestNote: async (_repo, _id, body) => {
        bodies.push(body)
        return { noteId: 100 + bodies.length }
      },
    },
    {},
    { introFor: async () => intro },
  )
  return bodies[0] ?? ''
}

describe('review analyzer texts', () => {
  test('posts the progress note before the review and deletes it after', async () => {
    const { forge, events, submissions, notes } = noteForge()
    await run(forge)
    // The note says it is posting, then goes away.
    expect(events).toEqual(['post', 'review', 'update', 'delete'])
    expect(notes.size).toBe(0)
    expect(submissions[0]?.summary).toStartWith('### Review of `')
  })

  test('progressNote never posts no progress note', async () => {
    const { forge, events } = noteForge()
    await run(forge, { progressNote: 'never' })
    expect(events).toEqual(['review'])
  })

  test('by default only the first review of a merge request gets the note', async () => {
    const store = memoryStore()
    const history = { analyses: store.analyses }
    const first = noteForge()
    const { result } = await run(first.forge, {}, {}, {}, history)
    expect(first.events[0]).toBe('post')
    await store.analyses.add({
      repo,
      kind: 'review',
      ref: '!7',
      createdAt: '2026-10-30T00:00:00Z',
      data: result.data,
    })
    const later = noteForge()
    await run(later.forge, {}, {}, {}, history)
    expect(later.events).not.toContain('post')
    const always = noteForge()
    await run(always.forge, { progressNote: 'always' }, {}, {}, history)
    expect(always.events[0]).toBe('post')
  })

  test('the MCP banner goes in the progress note unless the started note of a request has it', async () => {
    const mcpPromo = { url: 'https://hk.example/agents', banner: 'https://hk.example/mcp.svg' }
    expect(await firstNoteWith({ mcpPromo })).toContain('https://hk.example/mcp.svg')
    expect(await firstNoteWith({ mcpPromo, requested: { bot: 'shelf-bot' } })).not.toContain(
      'mcp.svg',
    )
  })

  test('marks the note failed when the review throws', async () => {
    const { forge, notes } = noteForge()
    const failing: GitForge = {
      ...forge,
      getMergeRequestDiff: async () => {
        throw new Error('forge down')
      },
    }
    const error = await run(failing).then(
      () => undefined,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(Error)
    expect([...notes.values()][0]).toContain('could not finish')
  })

  test('translates the fixed texts once into the description language and uses them', async () => {
    const { forge, submissions, notes } = noteForge()
    const store = memoryMessageStore()
    const translation = Object.entries(reviewMessageCatalog.messages).map(([key, message]) => ({
      key,
      text: `RU ${message.text}`,
    }))
    const { result, tasks } = await run(
      forge,
      { language: 'Russian' },
      { messages: store },
      { translate: [{ items: translation }] },
    )
    expect(tasks.map((task) => task.taskKind)).toEqual(['translate'])
    expect(submissions[0]?.summary).toContain('RU Holtkeeper reviewed with general practices only.')
    expect(submissions[0]?.summary).toContain('**Must fix** 0 · **Should fix** 0')
    expect(notes.size).toBe(0)
    expect(result.data.usage?.turns).toBe(2)
    expect(await store.locales('review')).toEqual(['ru'])
  })

  test('reviewLocale prefers the option, then the description', () => {
    expect(reviewLocale('de', 'Добавляет виджеты на полку и кеширует их')).toBe('de')
    expect(reviewLocale(undefined, 'Добавляет виджеты на полку и кеширует их')).toBe('ru')
    expect(reviewLocale(undefined, '')).toBe('en')
  })
})

const RUNNING =
  '**Holtkeeper is reviewing this merge request.** Its comments and the summary appear here when it finishes.'

describe('progressText', () => {
  test('lists the steps as one text line with the current one and the time left', () => {
    const text = progressText(
      { stage: 'review', parts: 3, done: 1, deep: true },
      1,
      englishReviewMessages,
    )
    expect(text.split('\n\n')).toEqual([
      RUNNING,
      '✅ Prepare · 🔵 **Review** — 1 of 3 parts, ~6 min left · ⚪ Cross-check · ⚪ Verify · ⚪ Post',
    ])
    expect(progressText({ stage: 'verify', findings: 20 }, 0, englishReviewMessages)).toContain(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · 🔵 **Verify** — 20 findings, ~2 min left · ⚪ Post',
    )
    expect(progressText({ stage: 'post' }, 0, englishReviewMessages)).toContain(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · ✅ Verify · 🔵 **Post** — ~1 min left',
    )
  })

  test('a single pass skips the cross-part step, and without verification the verify step', () => {
    const text = progressText(
      { stage: 'review', parts: 1, done: 0, deep: false },
      0,
      englishReviewMessages,
      false,
    )
    expect(text).toContain(
      '✅ Prepare · 🔵 **Review** — ~4 min left · ~~Cross-check~~ · ~~Verify~~ · ⚪ Post',
    )
  })

  test('with decor it shows the linked live badge, the step line, Cancel review and the MCP banner', () => {
    const decor = {
      liveStatus: 'https://hk.example/badge/review/t.svg',
      liveProgress: 'https://hk.example/reviews?mr=x',
      cancel: {
        label: 'Cancel review',
        href: 'https://hk.example/act/c',
        image: 'https://hk.example/badge/button/cancel-review.svg',
        hint: 'Stops the agents now.',
      },
      mcpPromo: {
        url: 'https://hk.example/account/agents',
        banner: 'https://hk.example/badge/card/en/mcp-compact.svg',
      },
    }
    const text = progressText(
      { stage: 'review', parts: 3, done: 1, deep: true },
      1,
      englishReviewMessages,
      true,
      decor,
    )
    expect(text.split('\n\n')).toEqual([
      RUNNING,
      '[![Live status: review running](https://hk.example/badge/review/t.svg?v=855ak)](https://hk.example/reviews?mr=x)',
      '✅ Prepare · 🔵 **Review** — 1 of 3 parts, ~6 min left · ⚪ Cross-check · ⚪ Verify · ⚪ Post',
      '[![Cancel review](https://hk.example/badge/button/cancel-review.svg)](https://hk.example/act/c) <sup>Stops\u00a0the\u00a0agents\u00a0now.</sup>',
      '[![Holtkeeper can answer your coding agent too: packages, docs, usage, vulnerabilities. Connect MCP ›](https://hk.example/badge/card/en/mcp-compact.svg)](https://hk.example/account/agents)',
    ])
    expect(text).not.toContain('/badge/steps/')
  })
})

const live = (text: string) => /badge\/review\/t\.svg\?v=\w+/.exec(text)?.[0]

describe('progressText in another review language', () => {
  const decor = {
    liveStatus: 'https://hk.example/badge/review/t.svg',
    mcpPromo: {
      url: 'https://hk.example/account/agents',
      banner: 'https://hk.example/badge/card/ru/mcp-compact.svg',
    },
  }
  const translated = {
    locale: 'ru',
    t: (key: Parameters<typeof englishReviewMessages.t>[0], params?: Record<string, unknown>) =>
      `RU ${englishReviewMessages.t(key, params as never)}`,
  }
  const at = (stage: Parameters<typeof progressText>[0], elapsed: number) =>
    progressText(stage, elapsed, translated, true, decor)

  test('the live status URL changes with what the note shows and stays put otherwise', () => {
    const review = { stage: 'review', parts: 3, done: 1, deep: true } as const
    expect(live(at(review, 1))).toBe(live(at(review, 1)))
    expect(live(at(review, 1))).toBe(live(at(review, 3)))
    expect(live(at(review, 1))).not.toBe(live(at({ ...review, done: 2 }, 1)))
    expect(live(at({ stage: 'verify', findings: 2 }, 0))).not.toBe(
      live(at({ stage: 'verify', findings: 3 }, 0)),
    )
  })

  test('the step line stays English, the MCP banner is in the review language', () => {
    const text = at({ stage: 'verify', findings: 20 }, 0)
    expect(text).toContain(
      '\n\n✅ Prepare · ✅ Review · ~~Cross-check~~ · 🔵 **Verify** — 20 findings, ~2 min left · ⚪ Post\n\n',
    )
    expect(text).toContain('[![RU Holtkeeper can answer your coding agent too')
    expect(text).toContain('(https://hk.example/badge/card/ru/mcp-compact.svg)')
  })
})

describe('boxSteps and stepsLine', () => {
  test('always five boxes; missing steps pending before the review, skipped after', () => {
    expect(boxSteps([]).map((box) => box.state)).toEqual([
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
    ])
    const single = [
      { id: 'prepare', label: 'Prepare', status: 'done' as const },
      { id: 'review', label: 'Review', status: 'running' as const },
      { id: 'post', label: 'Post', status: 'pending' as const },
    ]
    expect(boxSteps(single).map((box) => box.state)).toEqual([
      'done',
      'running',
      'skipped',
      'skipped',
      'pending',
    ])
    expect(boxSteps(single, 'done').map((box) => box.state)).toEqual([
      'done',
      'done',
      'skipped',
      'skipped',
      'done',
    ])
    expect(boxSteps(single, 'failed').map((box) => box.state)).toEqual([
      'done',
      'failed',
      'pending',
      'pending',
      'pending',
    ])
  })

  test('marks each state', () => {
    const single = [
      { id: 'prepare', label: 'Prepare', status: 'done' as const },
      { id: 'review', label: 'Review', status: 'running' as const },
      { id: 'post', label: 'Post', status: 'pending' as const },
    ]
    expect(stepsLine([])).toBe('⚪ Prepare · ⚪ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post')
    expect(stepsLine(single)).toBe(
      '✅ Prepare · 🔵 **Review** · ~~Cross-check~~ · ~~Verify~~ · ⚪ Post',
    )
    expect(stepsLine(single, { left: '~3 min left' })).toBe(
      '✅ Prepare · 🔵 **Review** — ~3 min left · ~~Cross-check~~ · ~~Verify~~ · ⚪ Post',
    )
    expect(stepsLine(single, { end: 'done', left: '~3 min left' })).toBe(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · ~~Verify~~ · ✅ Post',
    )
    expect(stepsLine(single, { end: 'failed' })).toBe(
      '✅ Prepare · ❌ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post',
    )
    expect(stepsLine(single, { end: 'canceled' })).toBe(
      '✅ Prepare · ⏹️ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post',
    )
  })
})

describe('minutesLeft', () => {
  test('counts what is left of the stage, at least a minute, plus the steps after it', () => {
    const split = { stage: 'review', parts: 4, done: 0, deep: true } as const
    expect(minutesLeft(split, 0, true)).toBe(
      STAGE_MINUTES.part + STAGE_MINUTES.cross.deep + STAGE_MINUTES.verify + STAGE_MINUTES.post,
    )
    expect(minutesLeft(split, 30, true)).toBe(
      1 + STAGE_MINUTES.cross.deep + STAGE_MINUTES.verify + STAGE_MINUTES.post,
    )
    expect(minutesLeft({ stage: 'review', parts: 1, done: 0, deep: false }, 0, false)).toBe(
      STAGE_MINUTES.single.main + STAGE_MINUTES.post,
    )
    expect(minutesLeft({ stage: 'review', parts: 7, done: 0, deep: false }, 0, false)).toBe(
      2 * STAGE_MINUTES.part + STAGE_MINUTES.cross.main + STAGE_MINUTES.post,
    )
    expect(minutesLeft({ stage: 'post' }, 0, true)).toBe(1)
  })
})
