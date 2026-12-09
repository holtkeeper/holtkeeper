import { describe, expect, test } from 'bun:test'

import type { EnvironmentSummary, ReleaseSettings, ReleaseVersion } from '@holtkeeper/api'

import {
  attemptLine,
  changesText,
  filterVersions,
  flowSummary,
  liveOn,
  versionDeployCell,
  versionTicks,
} from './release-timeline.ts'

const version = (tag: string, extra: Partial<ReleaseVersion> = {}): ReleaseVersion => ({
  tag,
  version: tag.replace(/^v/, ''),
  sha: `${tag}-sha`,
  commitCount: 2,
  capped: false,
  tickets: [],
  bump: 'patch',
  ...extra,
})

const settings = (extra: Partial<ReleaseSettings['flow']> = {}) =>
  ({
    flow: { mode: 'trunk', source: 'develop', ...extra },
    version: { scheme: 'semver', tagFormat: 'v{version}', prerelease: false },
  }) as ReleaseSettings

describe('header', () => {
  test('summarizes the flow', () => {
    expect(flowSummary({ settings: settings(), row: { target: 'main' } as never })).toBe(
      'Trunk flow · versions are tagged on main as v1.4.0',
    )
    expect(
      flowSummary({
        settings: settings({ mode: 'merge-request' }),
        row: { target: 'main' } as never,
      }),
    ).toBe('develop → main through a release merge request · tagged as v1.4.0')
    expect(flowSummary({ settings: settings({ mode: 'external' }), row: {} as never })).toBe(
      'Released by another tool',
    )
  })
})

describe('environments', () => {
  test('describes attempts', () => {
    expect(attemptLine({ jobId: 3, status: 'success', webUrl: 'u', durationSeconds: 192 })).toEqual(
      { status: 'Deployed', tone: 'success', duration: '3 min 12 s' },
    )
    expect(attemptLine({ jobId: 1, status: 'failed', webUrl: 'u' })).toEqual({
      status: 'Failed',
      tone: 'danger',
    })
  })

  test('lists what runs a tag now', () => {
    expect(
      liveOn(
        [
          { name: 'staging', tag: 'v2.0.0', status: 'success' },
          { name: 'production', tag: 'v1.9.0', status: 'success' },
        ],
        'v2.0.0',
      ),
    ).toEqual(['staging'])
  })
})

describe('versions', () => {
  const live: EnvironmentSummary[] = [
    { name: 'staging', tag: 'v1.1.0', status: 'success' },
    { name: 'production', tag: 'v1.0.1', status: 'success' },
    { name: 'qa', status: 'missing' },
  ]
  const latest = version('v1.1.0', { bump: 'minor', tickets: ['ABC-12'] })
  const plain = version('v1.0.1')

  test('says where a version runs now', () => {
    expect(versionDeployCell(latest, live[0])).toEqual({ label: 'Live', tone: 'success' })
    expect(versionDeployCell(latest, live[1])).toEqual({ label: 'Not live', tone: 'none' })
    expect(versionDeployCell(latest, undefined)).toEqual({ label: 'Not live', tone: 'none' })
    expect(versionTicks(latest, live).map((tick) => [tick.tone, tick.label])).toEqual([
      ['success', 'staging: live'],
      ['skipped', 'production: not live'],
      ['skipped', 'qa: not live'],
    ])
  })

  test('counts changes', () => {
    expect(changesText(latest)).toBe('2 commits · 1 task')
    expect(changesText(version('v1', { commitCount: 300, capped: true }))).toBe(
      '300+ commits · 0 tasks',
    )
    expect(changesText(version('v1', { commitCount: 1 }))).toBe('1 commit · 0 tasks')
  })

  test('filters by text, bump and live environment', () => {
    const all = [latest, plain]
    const none = { query: '', bumps: [], environments: [] }
    expect(filterVersions(all, none)).toEqual(all)
    expect(filterVersions(all, { ...none, query: 'abc-12' })).toEqual([latest])
    expect(filterVersions(all, { ...none, query: 'v1.0' })).toEqual([plain])
    expect(filterVersions(all, { ...none, query: 'V1.0.1-SHA' })).toEqual([plain])
    expect(filterVersions(all, { ...none, bumps: ['patch'] })).toEqual([plain])
    expect(filterVersions(all, { ...none, environments: ['staging'] }, live)).toEqual([latest])
    expect(filterVersions(all, { ...none, environments: ['qa'] }, live)).toEqual([])
  })
})
