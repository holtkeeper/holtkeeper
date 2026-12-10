import { describe, expect, test } from 'bun:test'

import {
  ACTIONS_END,
  ACTIONS_START,
  type ReviewMessages,
  englishReviewMessages,
  replaceActions,
} from '@holtkeeper/review'
import { verifyAction } from '@holtkeeper/review-ui'

import {
  badgeToken,
  canceledActions,
  countersBadgeUrl,
  dismissFooter,
  dismissedBlock,
  finishedActions,
  introButtonsFor,
  releaseImages,
  reviewBadgeUrl,
  startReviewActions,
  startedActions,
  timeBadgeUrl,
  verifyBadgeToken,
} from './review-actions.ts'

const repo = { forge: 'work', path: 'shapes/circle' }
const secret = 's'.repeat(32)
const now = new Date('2026-12-01T10:00:00.000Z')

describe('badge tokens', () => {
  test('name one repository and fail with another secret or an edit', () => {
    const token = badgeToken(secret, repo)
    expect(verifyBadgeToken(secret, token)).toBe('work:shapes/circle')
    expect(verifyBadgeToken('t'.repeat(32), token)).toBeUndefined()
    expect(verifyBadgeToken(secret, `${token}x`)).toBeUndefined()
  })
})

describe('dismiss footer', () => {
  test('carries a signed dismiss link, the reply note and a plain link', () => {
    const footer = dismissFooter({
      publicUrl: 'https://hk.example/',
      secret,
      repo,
      mergeRequest: 7,
      finding: 'f1',
      now,
      bot: 'holtkeeper-bot',
    })
    expect(footer.startsWith(ACTIONS_START)).toBe(true)
    expect(footer.endsWith(ACTIONS_END)).toBe(true)
    expect(footer).toContain('(https://hk.example/badge/dismiss.svg)')
    expect(footer).toContain('`@holtkeeper-bot`')
    expect(footer).toContain('Resolves the thread and suggests a REVIEW.md change to maintainers.')
    const token = /\/act\/([\w.-]+)\)/.exec(footer)?.[1] ?? ''
    const verified = verifyAction(secret, token, now.getTime())
    expect(verified).toMatchObject({
      ok: true,
      payload: { forge: 'work', repo: 'shapes/circle', mr: 7, action: 'dismiss', finding: 'f1' },
    })
  })

  test('the dismissed block replaces it and links the live suggestions badge', () => {
    const body = `**Major** · bug — **Widget**\n\nBody\n\n${ACTIONS_START}\nold\n${ACTIONS_END}\n\n<!-- holtkeeper:review id=f1 -->`
    const block = dismissedBlock({
      publicUrl: 'https://hk.example',
      secret,
      repo,
      rule: '[`REVIEW.md › Errors`](https://forge.test/r)',
    })
    const edited = replaceActions(body, block)
    expect(edited).not.toContain('old')
    expect(edited).toContain(
      'Dismissed via link. A suggestion to adjust [`REVIEW.md › Errors`](https://forge.test/r) is waiting for maintainers.',
    )
    expect(edited).toContain(`/badge/suggestions/${badgeToken(secret, repo)}.svg`)
    expect(edited).toContain('/repos/work/shapes/circle?tab=rules&section=suggestions')
    expect(edited.endsWith('<!-- holtkeeper:review id=f1 -->')).toBe(true)
    expect(replaceActions('Text\n\n<!-- marker -->', 'B')).toBe('Text\n\nB\n\n<!-- marker -->')
  })
})

/** German texts as a review would resolve them: every message prefixed, labels left alone. */
const german: ReviewMessages = {
  locale: 'de',
  t: (key, params) => `DE ${englishReviewMessages.t(key, params)}`,
}

describe('review buttons', () => {
  const context = { publicUrl: 'https://hk.example', secret, repo, mergeRequest: 7, now }

  test('badge and button images never carry a language', () => {
    const urls = [
      timeBadgeUrl('https://hk.example', { minutes: 25, band: 'medium' }),
      reviewBadgeUrl('https://hk.example', secret, repo, 7),
      releaseImages('https://hk.example').badge({
        version: '1.2.0',
        mergeRequests: 3,
        tasks: 2,
        reviewed: 3,
      }),
      releaseImages('https://hk.example').tagButton('v1.2.0'),
      countersBadgeUrl('https://hk.example', { mustFix: 1, shouldFix: 2, images: 3 }),
      ...introButtonsFor({ ...context, noAutoReview: { secret, now } }).map(
        (button) => button.image ?? '',
      ),
    ]
    for (const url of urls) {
      expect(url).toStartWith('https://hk.example/badge/')
      expect(url).not.toContain('?')
    }
    const notes = [
      startReviewActions({ ...context, messages: german, personal: true }),
      startedActions({ ...context, messages: german, mcpUrl: 'https://hk.example/agents' }),
      dismissFooter({ ...context, finding: 'f1', messages: german }),
      dismissedBlock({ ...context, messages: german }),
    ]
    for (const note of notes) expect(note).not.toContain('lang=')
  })

  test('the first message buttons come in the approved order', () => {
    expect(introButtonsFor(context).map((button) => button.label)).toEqual([
      'Repository settings',
      'My review preferences',
      'Live progress',
    ])
    expect(
      introButtonsFor({ ...context, noAutoReview: { secret, now } }).map((b) => b.label),
    ).toEqual([
      'Repository settings',
      'My review preferences',
      'Live progress',
      'No auto-review for this MR',
    ])
    expect(countersBadgeUrl('https://hk.example', { mustFix: 1, shouldFix: 0 })).toBe(
      'https://hk.example/badge/counts/1-0.svg',
    )
  })

  test('the off note puts Start review next to the command and the settings in a second row', () => {
    const actions = startReviewActions({ ...context, bot: 'shape-bot', personal: true })
    const [first, second] = actions.split('\n\n')
    expect(first).toMatch(
      /^\[!\[Start review\]\(https:\/\/hk\.example\/badge\/button\/start-review\.svg\)\]\([^)]+\)&nbsp; or write `@shape-bot review` in a comment$/,
    )
    const [row, links] = second?.split('<br>\n') ?? []
    expect(row).toContain('[![Change my preference]')
    expect(row).toContain('[![Repository settings]')
    expect(links).toStartWith('<sub>[Start review](')
  })

  test('the started, finished and canceled blocks link the live badge and show the steps', () => {
    const started = startedActions({ ...context, by: 'ann', mcpUrl: 'https://hk.example/agents' })
    const blocks = started.split('\n\n')
    expect(blocks[0]).toBe(
      '**Review requested by @ann at 10:00 UTC.** Findings appear as threads on the diff.',
    )
    expect(blocks[1]).toMatch(
      /^\[!\[Live status\]\(https:\/\/hk\.example\/badge\/review\/.+\)\]\(https:\/\/hk\.example\/reviews/,
    )
    expect(blocks[2]).toContain('Prepare')
    expect(blocks[3]).toContain('[![Cancel review')
    expect(blocks[3]).toContain('<sub>Stops the agents now')
    expect(blocks[4]?.split('<br>\n')).toHaveLength(2)
    const done = finishedActions({ ...context, end: 'done' })
    expect(done).toStartWith('**Review finished at 10:00 UTC.**')
    expect(done).not.toContain('Start review]')
    expect(finishedActions({ ...context, end: 'failed' })).toContain('[![Start review]')
    expect(canceledActions(context)).toStartWith('**Review canceled at 10:00 UTC via link.**')
    const footer = dismissFooter({ ...context, finding: 'f1' })
    expect(footer.split('\n\n')).toHaveLength(4)
    expect(footer).toContain('/badge/dismiss.svg)](https://hk.example/act/')
  })
})
