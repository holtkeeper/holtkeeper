import { describe, expect, test } from 'bun:test'

import { ACTIONS_END, ACTIONS_START, replaceActions } from '@holtkeeper/review'
import { verifyAction } from '@holtkeeper/review-ui'

import { badgeToken, dismissFooter, dismissedBlock, verifyBadgeToken } from './review-actions.ts'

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
