import { describe, expect, test } from 'bun:test'

import type { RepoReviewSetup } from '@holtkeeper/api'
import { parseConfig } from '@holtkeeper/core'
import type { GitForge } from '@holtkeeper/forge'
import { memoryStore } from '@holtkeeper/store/memory'

import { repoSummaryText } from '../src/repo-summary.ts'
import { checkBotMembership, reviewSetupOf, reviewSetups } from '../src/review-setup.ts'

const NOW = new Date('2026-12-01T12:00:00.000Z')
const repo = { forge: 'work', path: 'toys/shelf' }

describe('reviewSetupOf', () => {
  test('is ready only with automatic review, a member bot and a working webhook', () => {
    const check = { bot: 'member' as const, checkedAt: NOW.toISOString() }
    expect(
      reviewSetupOf({ review: { mode: 'automatic' }, check, updates: { via: 'webhook' } }),
    ).toMatchObject({ state: 'ready', automatic: true, bot: 'member', webhook: 'ok', missing: [] })
    expect(
      reviewSetupOf({
        review: { mode: 'automatic' },
        check: { ...check, bot: 'low-role', botRole: 'reporter' },
        hooks: [],
      }),
    ).toMatchObject({ state: 'incomplete', botRole: 'reporter', missing: ['bot', 'webhook'] })
    expect(reviewSetupOf({ review: { mode: 'automatic' } })).toMatchObject({
      state: 'ready',
      bot: 'unknown',
      webhook: 'unknown',
    })
  })

  test('requested modes say so, with the offer and the reason it was turned off', () => {
    expect(reviewSetupOf({ review: { mode: 'requested', offer: false } })).toMatchObject({
      state: 'off',
      offer: false,
    })
    expect(
      reviewSetupOf({ review: { mode: 'requested', offer: true, reason: 'Widget kit' } }),
    ).toMatchObject({
      state: 'off',
      automatic: false,
      offer: true,
      offReason: 'Widget kit',
      missing: ['automatic'],
    })
  })
})

const config = (forge: Partial<GitForge>) => {
  const parsed = parseConfig({})
  return {
    ...parsed,
    forges: { work: { kind: 'gitlab', create: () => forge as GitForge } },
  } as unknown as typeof parsed
}

describe('checkBotMembership', () => {
  test('reads the role, caches the check and is seen by reviewSetups', async () => {
    const store = memoryStore()
    const deps = {
      store,
      now: () => NOW,
      config: config({
        getCurrentUser: async () => ({ id: '7', username: 'helper-bot', name: 'Helper' }),
        memberAccess: async (_path, userId) => (userId === '7' ? { role: 'developer' } : undefined),
      }),
    }
    expect(await checkBotMembership(deps, repo)).toEqual({
      bot: 'member',
      botRole: 'developer',
      botUsername: 'helper-bot',
      checkedAt: NOW.toISOString(),
    })
    const setup = (await reviewSetups(deps, [repo])).get('work:toys/shelf')
    expect(setup).toMatchObject({ bot: 'member', botUsername: 'helper-bot' })
  })

  test('a repository the bot is not in is missing; a forbidden read is unknown', async () => {
    const missing = await checkBotMembership(
      {
        store: memoryStore(),
        now: () => NOW,
        config: config({
          getCurrentUser: async () => ({ id: '8', username: 'other-bot', name: 'Other' }),
          memberAccess: async () => undefined,
        }),
      },
      repo,
    )
    expect(missing.bot).toBe('missing')
    const forbidden = await checkBotMembership(
      {
        store: memoryStore(),
        now: () => NOW,
        config: config({
          getCurrentUser: async () => ({ id: '9', username: 'third-bot', name: 'Third' }),
          memberAccess: async () => {
            throw Object.assign(new Error('forbidden'), { status: 403 })
          },
        }),
      },
      repo,
    )
    expect(forbidden.bot).toBe('unknown')
  })
})

describe('repoSummaryText', () => {
  const ready: RepoReviewSetup = {
    state: 'ready',
    automatic: true,
    bot: 'member',
    webhook: 'ok',
    missing: [],
  }
  const base = { repo, health: 'healthy' as const, cells: {}, review: ready }

  test('lists at most three facts, worst first', () => {
    expect(
      repoSummaryText({
        ...base,
        review: { ...ready, state: 'incomplete', bot: 'missing', missing: ['bot'] },
        latestAudit: {
          analysisId: 'a1',
          createdAt: NOW.toISOString(),
          severities: { critical: 1, high: 2, medium: 0, low: 0, unknown: 0 },
          active: 3,
          ignored: 0,
          expiredAllowlist: 0,
        },
        reviews: { last30d: 4, findings: 2, resolved: 1 },
      }),
    ).toBe(
      'Automatic review not set up: bot is not a member · 1 critical vulnerability · 2 high vulnerabilities',
    )
  })

  test('says when nothing needs attention or nothing was analysed', () => {
    expect(repoSummaryText(base)).toBe('Not analysed yet')
    expect(repoSummaryText({ ...base, lastAnalysedAt: NOW.toISOString() })).toBe(
      'Nothing needs attention',
    )
    expect(
      repoSummaryText({ ...base, rules: { page: 'computed', reviewMd: false, proposals: 2 } }),
    ).toBe('No review rules · 2 rules suggestions')
  })
})
