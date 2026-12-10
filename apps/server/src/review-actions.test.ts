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
  STATE_OF_CODE,
  badgeToken,
  canceledActions,
  cardToken,
  countersBadgeUrl,
  dismissFooter,
  dismissedBlock,
  finishedActions,
  introButtonsFor,
  opaqueId,
  releaseImages,
  reviewBadgeUrl,
  startReviewActions,
  startedActions,
  stepsBadgeUrl,
  timeBadgeUrl,
  verifyBadgeTarget,
  verifyBadgeToken,
  verifyCardToken,
  withAutoReviewState,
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
  test('carries one signed Dismiss button with its hint drawn in and the reply note', () => {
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
    expect(footer).toContain('(https://hk.example/badge/hint/en/dismiss.svg)')
    expect(footer).toContain('`@holtkeeper-bot`')
    expect(footer).toContain(
      '[![Not relevant, dismiss: Resolves the thread and suggests a REVIEW.md change to maintainers.]',
    )
    expect(footer.match(/\/act\//g)).toHaveLength(1)
    const token = /\/act\/([\w.-]+)\)/.exec(footer)?.[1] ?? ''
    const verified = verifyAction(secret, token, now.getTime())
    expect(verified).toMatchObject({
      ok: true,
      payload: { forge: 'work', repo: 'shapes/circle', mr: 7, action: 'dismiss', finding: 'f1' },
    })
  })

  test('the dismissed block replaces it and links the live suggestions badge of its file', () => {
    const body = `**Major** · bug — **Widget**\n\nBody\n\n${ACTIONS_START}\nold\n${ACTIONS_END}\n\n<!-- holtkeeper:review id=f1 -->`
    const block = dismissedBlock({
      publicUrl: 'https://hk.example',
      secret,
      repo,
      rule: '[`REVIEW.md › Errors`](https://forge.test/r)',
      source: 'REVIEW.md',
    })
    const edited = replaceActions(body, block)
    expect(edited).not.toContain('old')
    expect(edited).not.toContain('_Dismissed')
    expect(edited).toContain(
      'Dismissed via link. A suggestion to adjust [`REVIEW.md › Errors`](https://forge.test/r) is waiting for maintainers.',
    )
    const token = badgeToken(secret, repo, 'REVIEW.md')
    expect(token).not.toContain('REVIEW')
    expect(edited).toContain(`/badge/suggestions/${token}.svg`)
    expect(verifyBadgeTarget(secret, token)).toEqual({
      repo: 'work:shapes/circle',
      source: opaqueId('REVIEW.md'),
    })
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

  test('badge and button images carry no query; hints name their locale in the path', () => {
    const urls = [
      timeBadgeUrl('https://hk.example', { minutes: 25, band: 'medium' }),
      reviewBadgeUrl('https://hk.example', secret, repo, 7),
      releaseImages('https://hk.example').badge({
        version: '1.2.0',
        mergeRequests: 3,
        tasks: 2,
        reviewed: 3,
      }),
      releaseImages('https://hk.example', 'de').tagButton('v1.2.0', 'main'),
      countersBadgeUrl('https://hk.example', { mustFix: 1, shouldFix: 2, images: 3 }),
      stepsBadgeUrl('https://hk.example', [], { minutesLeft: 4 }),
      ...introButtonsFor({ ...context, noAutoReview: { secret, now } }).map(
        (button) => button.image ?? '',
      ),
    ]
    for (const url of urls) {
      expect(url).toStartWith('https://hk.example/badge/')
      expect(url).not.toContain('?')
    }
    expect(releaseImages('https://hk.example', 'de').tagButton('v1.2.0', 'main')).toBe(
      'https://hk.example/badge/tag/de/bWFpbg/v1.2.0.svg',
    )
    const notes = [
      startReviewActions({ ...context, messages: german, personal: true }),
      startedActions({ ...context, messages: german, mcpUrl: 'https://hk.example/agents' }),
      dismissFooter({ ...context, finding: 'f1', messages: german }),
      dismissedBlock({ ...context, messages: german }),
    ]
    for (const note of notes) expect(note).not.toContain('lang=')
    expect(startReviewActions({ ...context, messages: german })).toContain('/badge/hint/de/')
  })

  test('the first message buttons come in the approved order, without Live progress', () => {
    expect(introButtonsFor(context).map((button) => button.label)).toEqual([
      'Repository settings',
      'My review preferences',
      'Auto-approve rules',
    ])
    expect(
      introButtonsFor({ ...context, noAutoReview: { secret, now } }).map((b) => b.label),
    ).toEqual([
      'Repository settings',
      'My review preferences',
      'No auto-review for this MR',
      'Auto-approve rules',
    ])
    expect(countersBadgeUrl('https://hk.example', { mustFix: 1, shouldFix: 0 })).toBe(
      'https://hk.example/badge/counts/1-0.svg',
    )
  })

  test('the off note draws the command into Start review and puts the settings in a second row', () => {
    const actions = startReviewActions({ ...context, bot: 'shape-bot', personal: true })
    const [first, second] = actions.split('\n\n')
    expect(first).toMatch(
      /^\[!\[Start review: or write @shape-bot review in a comment\]\(https:\/\/hk\.example\/badge\/hint\/en\/start-review\/shape-bot\.svg\)\]\([^)]+\)$/,
    )
    expect(second).toContain('[![Change my preference]')
    expect(second).toContain('[![Repository settings]')
    expect(second).not.toContain('<sub>')
    const optedOut = startReviewActions({ ...context, optedOut: true })
    expect(optedOut).toContain('/badge/button/auto-review-off.svg')
    expect(optedOut).toContain('/badge/button/turn-back-on.svg')
  })

  test('the started, finished and canceled blocks link the live badge and show the step panel', () => {
    const started = startedActions({ ...context, by: 'ann', mcpUrl: 'https://hk.example/agents' })
    const blocks = started.split('\n\n')
    expect(blocks[0]).toBe(
      '**Review requested by @ann at 10:00 UTC.** Findings appear as threads on the diff.',
    )
    expect(blocks[1]).toMatch(
      /^\[!\[Live status: starting\]\(https:\/\/hk\.example\/badge\/review\/.+\)\]\(https:\/\/hk\.example\/reviews/,
    )
    expect(blocks[2]).toBe(
      '![Review steps: Prepare running, Review pending, Cross-check pending, Verify pending, Post pending](https://hk.example/badge/steps/rpppp.svg)',
    )
    expect(blocks[3]).toContain(
      '[![Cancel review, no auto-review for this MR: Stops the agents now',
    )
    expect(blocks[3]).toContain('/badge/hint/en/cancel-review.svg')
    expect(blocks[4]).toContain('/badge/card/en/mcp-compact.svg)](https://hk.example/agents)')
    expect(started).not.toContain('<sub>')
    expect(started).not.toContain('Live progress')
    const done = finishedActions({ ...context, end: 'done' })
    expect(done).toStartWith('**Review finished at 10:00 UTC.**')
    expect(done).toContain('/badge/steps/ddddd.svg')
    expect(done).not.toContain('Start review]')
    expect(finishedActions({ ...context, end: 'failed' })).toContain('[![Start review]')
    expect(
      finishedActions({
        ...context,
        end: 'failed',
        steps: [
          { id: 'prepare', label: 'Prepare', status: 'done' },
          { id: 'review', label: 'Review', status: 'running', detail: '2 of 5 parts' },
        ],
      }),
    ).toContain('/badge/steps/df-2of5sss.svg')
    const canceled = canceledActions(context)
    expect(canceled).toStartWith('**Review canceled at 10:00 UTC via link.**')
    expect(canceled).toContain('/badge/button/turn-back-on.svg')
    expect(canceled).toContain('[![Auto-review off for this MR]')
  })

  test('the summary swaps No auto-review for the off chip and back', () => {
    const row = introButtonsFor({ ...context, noAutoReview: { secret, now } })
    const body = `### Review\n\n${row.map((button) => `[![${button.label}](${button.image})](${button.href})`).join('&nbsp; ')}`
    const off = withAutoReviewState(body, 'off', context) ?? ''
    expect(off).toContain('/badge/button/auto-review-off.svg')
    expect(off).not.toContain('no-auto-review.svg')
    expect(withAutoReviewState(off, 'off', context)).toBeUndefined()
    const on = withAutoReviewState(off, 'on', context) ?? ''
    expect(on).toContain('no-auto-review.svg')
    expect(on).toContain('Auto-approve rules')
  })

  test('step panel URLs carry box states, details and minutes', () => {
    const steps = [
      { id: 'prepare', label: 'Prepare', status: 'done' as const },
      { id: 'review', label: 'Review', status: 'running' as const, detail: '2 of 5 parts' },
      { id: 'cross', label: 'Cross-check', status: 'pending' as const },
      { id: 'verify', label: 'Verify', status: 'pending' as const },
      { id: 'post', label: 'Post', status: 'pending' as const },
    ]
    expect(stepsBadgeUrl('https://hk.example', steps, { minutesLeft: 6 })).toBe(
      'https://hk.example/badge/steps/dr-2of5ppp~6.svg',
    )
    expect(STATE_OF_CODE['s']).toBe('skipped')
  })

  test('card tokens name the review without any text of it and fail when edited', () => {
    const token = cardToken(secret, { repo, mergeRequest: 7, head: 'abc1234', locale: 'ru' })
    expect(verifyCardToken(secret, token)).toEqual({
      repo: 'work:shapes/circle',
      mergeRequest: 7,
      head: 'abc1234',
      locale: 'ru',
    })
    expect(verifyCardToken(secret, `${token}x`)).toBeUndefined()
    expect(verifyCardToken('t'.repeat(32), token)).toBeUndefined()
  })
})
