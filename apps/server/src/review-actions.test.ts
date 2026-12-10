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
  dismissFooter,
  dismissedBlock,
  noAutoReviewButtons,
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
    expect(footer).toContain('Mention @holtkeeper-bot.')
    const token = /\/act\/([\w.-]+)\)/.exec(footer)?.[1] ?? ''
    const verified = verifyAction(secret, token, now.getTime())
    expect(verified).toMatchObject({
      ok: true,
      payload: { forge: 'work', repo: 'shapes/circle', mr: 7, action: 'dismiss', finding: 'f1' },
    })
  })

  test('the dismissed block replaces it and links the live suggestions badge', () => {
    const body = `**Major** · bug — **Widget**\n\nBody\n\n${ACTIONS_START}\nold\n${ACTIONS_END}\n\n<!-- holtkeeper:review id=f1 -->`
    const block = dismissedBlock({ publicUrl: 'https://hk.example', secret, repo })
    const edited = replaceActions(body, block)
    expect(edited).not.toContain('old')
    expect(edited).toContain('Dismissed via link')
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
      ...noAutoReviewButtons(context).map((button) => button.image ?? ''),
    ]
    for (const url of urls) {
      expect(url).toStartWith('https://hk.example/badge/')
      expect(url).not.toContain('?')
    }
    const notes = [
      startReviewActions({ ...context, messages: german, settingsUrl: 'https://hk.example/s' }),
      startedActions({ ...context, messages: german, mcpUrl: 'https://hk.example/agents' }),
      dismissFooter({ ...context, finding: 'f1', messages: german }),
      dismissedBlock({ ...context, messages: german }),
    ]
    for (const note of notes) expect(note).not.toContain('lang=')
  })

  test('a row keeps its buttons together and its small print right under them', () => {
    const actions = startReviewActions({ ...context, settingsUrl: 'https://hk.example/s' })
    expect(actions).not.toContain('\n\n')
    const [row, links] = actions.split('<br>\n')
    expect(row).toMatch(
      /^\[!\[Start review\]\(https:\/\/hk\.example\/badge\/button\/start-review\.svg\)\]\([^)]+\)&nbsp; \[!\[Repository settings\]/,
    )
    expect(links).toStartWith('<sub>[Start review](')
    const started = startedActions({ ...context, mcpUrl: 'https://hk.example/agents' })
    const blocks = started.split('\n\n')
    expect(blocks).toHaveLength(3)
    expect(blocks[2]?.split('<br>\n')).toHaveLength(3)
    const footer = dismissFooter({ ...context, finding: 'f1' })
    expect(footer.split('\n\n')).toHaveLength(3)
    expect(footer).toContain('/badge/dismiss.svg)](https://hk.example/act/')
  })
})
