import { describe, expect, test } from 'bun:test'

import { isTranslatable } from '@holtkeeper/messages'
import {
  ACTIONS_END,
  ACTIONS_START,
  type ReviewMessages,
  englishReviewMessages,
  replaceActions,
  reviewMessageCatalog,
} from '@holtkeeper/review'
import { verifyAction } from '@holtkeeper/review-ui'

import {
  STATE_OF_CODE,
  badgeToken,
  canceledActions,
  cardToken,
  chipUrl,
  countChipUrl,
  dismissFooter,
  dismissedBlock,
  finishedActions,
  imageStatsUrl,
  introButtonsFor,
  opaqueId,
  releaseImages,
  resumedActions,
  reviewBadgeUrl,
  startReviewActions,
  startedActions,
  stateChip,
  staticButton,
  stepsPanelSvg,
  timeBadgeUrl,
  verifyBadgeTarget,
  verifyBadgeToken,
  verifyCardToken,
  verifyReviewBadgeToken,
  withAutoReviewState,
} from './review-actions.ts'

const repo = { forge: 'work', path: 'shapes/circle' }
const secret = 's'.repeat(32)
const now = new Date('2026-12-01T10:00:00.000Z')
const rowMarkdown = (buttons: { label: string; image?: string; href: string }[]) =>
  buttons.map((button) => `[![${button.label}](${button.image})](${button.href})`).join('&nbsp; ')

describe('badge tokens', () => {
  test('name one repository and fail with another secret or an edit', () => {
    const token = badgeToken(secret, repo)
    expect(verifyBadgeToken(secret, token)).toBe('work:shapes/circle')
    expect(verifyBadgeToken('t'.repeat(32), token)).toBeUndefined()
    expect(verifyBadgeToken(secret, `${token}x`)).toBeUndefined()
  })
})

describe('dismiss footer', () => {
  test('carries one signed Dismiss button with the bot mention on its line, spaces unbreakable', () => {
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
    expect(footer).toContain('(https://hk.example/badge/button/dismiss.svg)')
    expect(footer.split('\n\n')[1]).toMatch(
      /^\[!\[Not relevant, dismiss\]\(https:\/\/hk\.example\/badge\/button\/dismiss\.svg\)\]\(https:\/\/hk\.example\/act\/[\w.-]+\) <sup>Need\u00a0the\u00a0bot\?\u00a0Mention\u00a0`@holtkeeper-bot`\.<\/sup>$/,
    )
    expect(footer).not.toContain('Resolves the thread')
    expect(footer).not.toContain('Reply in this thread')
    expect(footer).not.toContain('<sub>')
    const silent = dismissFooter({
      publicUrl: 'https://hk.example/',
      secret,
      repo,
      mergeRequest: 7,
      finding: 'f1',
      now,
    })
    expect(silent).not.toContain('Need')
    expect(footer).not.toContain('/badge/hint/')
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

/** German texts as a review would resolve them: translatable messages prefixed, labels and hints left alone. */
const german: ReviewMessages = {
  locale: 'de',
  t: (key, params) => {
    const text = englishReviewMessages.t(key, params)
    return isTranslatable(reviewMessageCatalog.messages[key]) ? `DE ${text}` : text
  },
}

/** Russian texts as a review would resolve them, marked like `german`. */
const russian: ReviewMessages = {
  locale: 'ru',
  t: (key, params) => {
    const text = englishReviewMessages.t(key, params)
    return isTranslatable(reviewMessageCatalog.messages[key]) ? `RU ${text}` : text
  },
}

const liveUrl = (block: string) => /\/badge\/review\/[^)]+/.exec(block)?.[0]

describe('review buttons', () => {
  const context = { publicUrl: 'https://hk.example', secret, repo, mergeRequest: 7, now }

  test('badge and button images carry no query; translated images name their locale in the path', () => {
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
      countChipUrl('https://hk.example', 'must', 3),
      chipUrl('https://hk.example', 'approved', german),
      chipUrl('https://hk.example', 'revoked', german, '1402'),
      imageStatsUrl('https://hk.example', 'de', {
        bytes: 2_000_000,
        after: 400_000,
        width: 4000,
        height: 3000,
        targetWidth: 1600,
        targetHeight: 1200,
        format: 'png',
        suggested: 'webp',
      }),
      ...introButtonsFor({ ...context, noAutoReview: { secret, now } }).map(
        (button) => button.image ?? '',
      ),
    ]
    for (const url of urls) {
      expect(url).toStartWith('https://hk.example/badge/')
      expect(url).not.toContain('?')
    }
    expect(releaseImages('https://hk.example').tagButton('v1.2.0')).toBe(
      'https://hk.example/badge/tag/v1.2.0.svg',
    )
    expect(chipUrl('https://hk.example', 'revoked', german, '1402')).toBe(
      'https://hk.example/badge/chip/de/revoked/1402.svg',
    )
    expect(imageStatsUrl('https://hk.example', 'de', { bytes: 2_000_000, format: 'png' })).toBe(
      'https://hk.example/badge/image/de/2000000-0/0x0-0x0/png-_.svg',
    )
    const notes = [
      startReviewActions({ ...context, messages: german, personal: true }),
      startedActions({ ...context, messages: german, mcpUrl: 'https://hk.example/agents' }),
      dismissFooter({ ...context, finding: 'f1', messages: german }),
      dismissedBlock({ ...context, messages: german }),
    ]
    for (const note of notes) {
      expect(note).not.toContain('lang=')
      expect(note).not.toContain('/badge/hint/')
    }
    expect(startReviewActions({ ...context, messages: german })).toContain(') <sup>or\u00a0write')
    const started = startedActions({ ...context, messages: german })
    expect(started).toContain(') <sup>Stops\u00a0the\u00a0agents\u00a0now')
    expect(started).toContain('DE ')
  })

  test('the step line is text, English in a Russian review, with no step panel image', () => {
    const steps = [
      { id: 'prepare', label: 'Prepare', status: 'done' as const },
      { id: 'review', label: 'Review', status: 'running' as const, detail: '2 of 5 parts' },
    ]
    const started = startedActions({ ...context, messages: russian, steps, minutesLeft: 6 })
    expect(started.split('\n\n')[2]).toBe(
      '✅ Prepare · 🔵 **Review** — 2 of 5 parts, ~6 min left · ~~Cross-check~~ · ~~Verify~~ · ~~Post~~',
    )
    expect(startedActions({ ...context, messages: russian }).split('\n\n')[2]).toBe(
      '🔵 **Prepare** · ⚪ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post',
    )
    const verifying = [
      { id: 'prepare', label: 'Prepare', status: 'done' as const },
      { id: 'review', label: 'Review', status: 'done' as const },
      { id: 'verify', label: 'Verify', status: 'running' as const, detail: '20 findings' },
      { id: 'post', label: 'Post', status: 'pending' as const },
    ]
    const ended = { ...context, messages: russian, steps: verifying, run: 'job-1', optedOut: true }
    const notes = {
      running: startedActions({ ...context, messages: russian, steps: verifying, minutesLeft: 2 }),
      done: finishedActions({ ...ended, end: 'done' }),
      failed: finishedActions({ ...ended, end: 'failed' }),
      canceled: canceledActions({ ...context, messages: russian, steps: verifying }),
    }
    expect(notes.running.split('\n\n')[2]).toBe(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · 🔵 **Verify** — 20 findings, ~2 min left · ⚪ Post',
    )
    expect(notes.done.split('\n\n')[2]).toBe(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · ✅ Verify · ✅ Post',
    )
    expect(notes.failed.split('\n\n')[2]).toBe(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · ❌ Verify · ⚪ Post',
    )
    expect(notes.canceled.split('\n\n')[2]).toBe(
      '✅ Prepare · ✅ Review · ~~Cross-check~~ · ⏹️ Verify · ⚪ Post',
    )
    for (const note of Object.values(notes)) {
      expect(note).not.toContain('/badge/steps/')
      expect(note.split('\n\n')[2]).not.toContain('RU ')
      expect(note.split('\n\n')[0]).toStartWith('RU ')
    }
    const drawn = stepsPanelSvg('dr-2of5sss~6.svg') ?? ''
    expect(drawn).toContain('~6 min left')
    expect(drawn).toContain('2 of 5 parts')
  })

  test('the started note shows one MCP banner in the review language', () => {
    const started = startedActions({
      ...context,
      messages: russian,
      mcpUrl: 'https://hk.example/agents',
    })
    expect(started.match(/\/badge\/card\/ru\/mcp-compact\.svg/g)).toHaveLength(1)
    expect(started).toContain('](https://hk.example/agents)')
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
      'No auto-review for this MR',
      'My review preferences',
      'Auto-approve rules',
    ])
    expect(countChipUrl('https://hk.example', 'suggestions', 2)).toBe(
      'https://hk.example/badge/count/suggestions/2.svg',
    )
  })

  test('the off note puts the command after Start review and the settings in a second row', () => {
    const actions = startReviewActions({ ...context, bot: 'shape-bot', personal: true })
    const [first, second] = actions.split('\n\n')
    expect(first).toMatch(
      /^\[!\[Start review\]\(https:\/\/hk\.example\/badge\/button\/start-review\.svg\)\]\([^)]+\) <sup>or\u00a0write\u00a0`@shape-bot\u00a0review`\u00a0in\u00a0a\u00a0comment<\/sup>$/,
    )
    expect(second).toContain('[![Change my preference]')
    expect(second).toContain('[![Repository settings]')
    expect(second).not.toContain('<sub>')
    const optedOut = startReviewActions({ ...context, optedOut: true })
    expect(optedOut).not.toContain('auto-review-off.svg')
    expect(optedOut).toContain(
      '[![Auto-review off for this MR: click to turn it back on](https://hk.example/badge/button/resume-auto-review.svg)](https://hk.example/act/',
    )
    expect(optedOut).not.toContain('turn-back-on.svg')
    const resumed = resumedActions({ ...context, bot: 'shape-bot' })
    expect(resumed).toContain('[![Start review]')
    expect(resumed).toContain('/badge/button/no-auto-review.svg')
  })

  test('the started, finished and canceled blocks link the live badge and show the step line', () => {
    const started = startedActions({ ...context, by: 'ann', mcpUrl: 'https://hk.example/agents' })
    const blocks = started.split('\n\n')
    expect(blocks[0]).toBe(
      '**Review requested by @ann at 10:00 UTC.** Findings appear as threads on the diff.',
    )
    expect(blocks[1]).toMatch(
      /^\[!\[Live status: starting\]\(https:\/\/hk\.example\/badge\/review\/[\w.-]+\.svg\?v=\w+\)\]\(https:\/\/hk\.example\/reviews/,
    )
    expect(blocks[2]).toBe('🔵 **Prepare** · ⚪ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post')
    expect(blocks[3]).toContain('[![Cancel review, no auto-review for this MR]')
    expect(blocks[3]).toContain('/badge/button/cancel-review.svg')
    expect(blocks[3]).toContain(') <sup>Stops\u00a0the\u00a0agents\u00a0now')
    expect(blocks[4]).toContain('/badge/card/en/mcp-compact.svg)](https://hk.example/agents)')
    expect(started).not.toContain('Live progress')
    const ticking = startedActions({
      ...context,
      steps: [{ id: 'review', label: 'Review', status: 'running' }],
      minutesLeft: 7,
    })
    expect(ticking).not.toContain('/badge/steps/')
    expect(ticking).toContain('~7 min left')
    const moved = startedActions({
      ...context,
      steps: [{ id: 'review', label: 'Review', status: 'running', detail: '1 of 3 parts' }],
      minutesLeft: 6,
    })
    expect(liveUrl(moved)).not.toBe(
      liveUrl(
        startedActions({
          ...context,
          steps: [{ id: 'review', label: 'Review', status: 'running', detail: '2 of 3 parts' }],
          minutesLeft: 6,
        }),
      ),
    )
    const found = startedActions({
      ...context,
      steps: [{ id: 'review', label: 'Review', status: 'running' }],
      minutesLeft: 7,
      findings: 2,
    })
    expect(new Set([started, ticking, moved, found].map(liveUrl)).size).toBe(4)
    expect(
      liveUrl(
        startedActions({
          ...context,
          steps: [{ id: 'review', label: 'Review', status: 'running' }],
          minutesLeft: 3,
        }),
      ),
    ).toBe(liveUrl(ticking))
    const done = finishedActions({ ...context, end: 'done', head: 'abc1234', personal: true })
    expect(done).toStartWith('**Review finished at 10:00 UTC.**')
    expect(done).toContain('\n\n✅ Prepare · ✅ Review · ✅ Cross-check · ✅ Verify · ✅ Post\n\n')
    const ended = (end: 'done' | 'failed', run: string) =>
      liveUrl(finishedActions({ ...context, end, head: 'abc1234', run, personal: true }))
    expect(ended('done', 'job-1')).toBe(ended('done', 'job-1'))
    expect(ended('done', 'job-2')).not.toBe(ended('done', 'job-1'))
    expect(ended('failed', 'job-1')).not.toBe(ended('done', 'job-1'))
    expect(liveUrl(canceledActions({ ...context, head: 'abc1234', run: 'job-1' }))).not.toBe(
      ended('done', 'job-1'),
    )
    expect(done).toContain('[![Start review]')
    expect(done).toContain('[![Change my preference]')
    expect(done).toContain('[![Repository settings]')
    const doneBadge = /\/badge\/review\/([\w.-]+)\.svg/.exec(done)?.[1] ?? ''
    expect(verifyReviewBadgeToken(secret, doneBadge)).toEqual({
      repo: 'work:shapes/circle',
      mergeRequest: 7,
      head: 'abc1234',
    })
    const runBadge =
      /\/badge\/review\/([\w.-]+)\.svg/.exec(
        finishedActions({ ...context, end: 'done', head: 'abc1234', run: 'job-1', personal: true }),
      )?.[1] ?? ''
    expect(verifyReviewBadgeToken(secret, runBadge)).toEqual({
      repo: 'work:shapes/circle',
      mergeRequest: 7,
      head: 'abc1234',
      job: 'job-1',
    })
    const optedOutDone = finishedActions({ ...context, end: 'done', optedOut: true })
    expect(optedOutDone).not.toContain('/auto-review-off.svg')
    expect(optedOutDone).toContain('/badge/button/resume-auto-review.svg')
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
    ).toContain('\n\n✅ Prepare · ❌ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post\n\n')
    const canceled = canceledActions(context)
    expect(canceled).toStartWith('**Review canceled at 10:00 UTC via link.**')
    expect(canceled).toContain('/badge/button/resume-auto-review.svg')
    expect(canceled).not.toContain('auto-review-off.svg')
    expect(canceled).not.toContain('turn-back-on.svg')
  })

  test('the summary swaps No auto-review for the red off button in its place and back', () => {
    const row = introButtonsFor({ ...context, noAutoReview: { secret, now } })
    const body = `### Review\n\n${rowMarkdown(row)}`
    const off = withAutoReviewState(body, 'off', context) ?? ''
    const offRow = off.split('\n\n')[1]?.split('&nbsp; ') ?? []
    expect(offRow).toHaveLength(row.length)
    expect(offRow[1]).toMatch(
      /^\[!\[Auto-review off for this MR: click to turn it back on\]\(https:\/\/hk\.example\/badge\/button\/resume-auto-review\.svg\)\]\(https:\/\/hk\.example\/act\/[\w.-]+\)$/,
    )
    expect(off).not.toContain('no-auto-review.svg')
    expect(off).not.toContain('turn-back-on.svg')
    expect(withAutoReviewState(off, 'off', context)).toBeUndefined()
    const on = withAutoReviewState(off, 'on', context) ?? ''
    expect(on).toBe(body)
    expect(withAutoReviewState(on, 'on', context)).toBeUndefined()
  })

  test('the off chip and Turn back on of older summaries swap back to No auto-review', () => {
    const row = introButtonsFor({ ...context, noAutoReview: { secret, now } })
    const legacy = row.flatMap((button) =>
      button.image?.endsWith('/no-auto-review.svg')
        ? [
            stateChip('https://hk.example', 'auto-review-off', 'https://forge.test/mr/7#note_5'),
            staticButton('https://hk.example', 'turn-back-on', 'https://hk.example/act/old'),
          ]
        : [button],
    )
    const body = `### Review\n\n${rowMarkdown(legacy)}`
    const on = withAutoReviewState(body, 'on', context) ?? ''
    expect(on).toContain('no-auto-review.svg')
    expect(on).not.toContain('auto-review-off.svg')
    expect(on).not.toContain('turn-back-on.svg')
    expect(on).toContain('Auto-approve rules')
  })

  test('step panel paths of older notes still draw', () => {
    expect(stepsPanelSvg('dr-2of5ppp~6.svg')).toContain('~6 min left')
    expect(stepsPanelSvg('dr-2of5ppp~6.json')).toBeUndefined()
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
