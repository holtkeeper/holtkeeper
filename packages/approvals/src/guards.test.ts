import { expect, test } from 'bun:test'

import { DEFAULT_BLOCKED_PATHS, RELEASE_CONDITIONS } from './approvals-md.ts'
import { blockedHits, checkRelease, guardReason, hardGuard, withinHours } from './guards.ts'

test('blockedHits matches the default globs at any depth, dotfiles included', () => {
  expect(
    blockedHits(
      [
        'CODEOWNERS',
        'docs/CODEOWNERS',
        '.gitlab-ci.yml',
        '.gitlab/ci/build.yml',
        'config/.env.production',
        'src/environment.ts',
        'src/widget.ts',
        'CODEOWNERS',
      ],
      DEFAULT_BLOCKED_PATHS,
    ),
  ).toEqual([
    'CODEOWNERS',
    'docs/CODEOWNERS',
    '.gitlab-ci.yml',
    '.gitlab/ci/build.yml',
    'config/.env.production',
  ])
  expect(blockedHits(['src/a.ts'], [])).toEqual([])
})

test('withinHours reads the window in its time zone', () => {
  const hours = { days: 'weekdays' as const, from: '09:00', to: '17:00', timeZone: 'Europe/Berlin' }
  expect(withinHours(hours, new Date('2026-12-07T08:30:00Z'))).toBe(true)
  expect(withinHours(hours, new Date('2026-12-07T07:30:00Z'))).toBe(false)
  expect(withinHours(hours, new Date('2026-12-05T10:00:00Z'))).toBe(false)
  expect(withinHours({ ...hours, days: 'all' }, new Date('2026-12-05T10:00:00Z'))).toBe(true)
  expect(withinHours({ ...hours, timeZone: 'Nowhere/Land' }, new Date())).toBe(false)
})

test('checkRelease checks each asked condition', () => {
  const facts = {
    pipelinePassed: true,
    mergeRequests: 3,
    reviewed: 3,
    openFindings: 0,
    criticalVulnerabilities: 0,
    blockedPaths: [],
  }
  const config = { enabled: true, conditions: [...RELEASE_CONDITIONS] }
  expect(checkRelease(config, facts, new Date()).ok).toBe(true)
  const failing = checkRelease(
    config,
    { ...facts, reviewed: 2, criticalVulnerabilities: undefined },
    new Date(),
  )
  expect(failing.ok).toBe(false)
  expect(failing.conditions.filter((each) => !each.ok).map((each) => each.id)).toEqual([
    'reviewed',
    'vulnerabilities',
  ])
  expect(
    checkRelease({ ...config, conditions: ['pipeline'] }, { ...facts, reviewed: 0 }, new Date()).ok,
  ).toBe(true)
})

test('hardGuard names the first guard that blocks', () => {
  const clean = {
    botAuthored: false,
    askedOnly: false,
    openFindings: 0,
    blockedPaths: [],
    paths: ['docs/APPROVALS.md'],
  }
  expect(hardGuard(clean)).toBeUndefined()
  expect(hardGuard({ ...clean, paths: ['APPROVALS.md'], openFindings: 1 })).toBe('approvals-file')
  expect(hardGuard({ ...clean, botAuthored: true, openFindings: 2 })).toBe('bot-author')
  expect(hardGuard({ ...clean, openFindings: 1 })).toBe('open-findings')
  expect(hardGuard({ ...clean, askedOnly: true, botAuthored: true })).toBe('asked-only')
  expect(guardReason('blocked-paths', { openFindings: 0, blockedPaths: ['CODEOWNERS'] })).toBe(
    'It touches blocked paths: CODEOWNERS.',
  )
})
