import { expect, test } from 'bun:test'

import type { SettingView } from '@holtkeeper/api'

import {
  type PolicyFocus,
  allowlistRowProblem,
  allowlistRows,
  draftChanges,
  draftCount,
  draftValue,
  focusEntry,
  focusUnknownKeys,
  listOf,
  withEdit,
  withReset,
} from './policy-draft.ts'

const entry = (id: string, key: string, scope: SettingView['scope'], value: unknown) => ({
  id,
  key,
  scope,
  value,
  secret: false,
  updatedAt: '2026-11-01T00:00:00.000Z',
})

const entries: SettingView[] = [
  entry('lic-org', 'analyzers.licenses', { all: true }, { allow: ['MIT'] }),
  entry('lic-web', 'analyzers.licenses', { repos: ['acme/web/**'] }, { allow: ['MIT', 'ISC'] }),
  entry('widgets-org', 'widgets.enabled', { all: true }, true),
]

const org: PolicyFocus = { kind: 'org' }

test('the focus reads the organization entry, else the fallback', () => {
  expect(focusEntry(entries, 'analyzers.licenses', org)?.id).toBe('lic-org')
  expect(draftValue(entries, {}, 'analyzers.licenses', org, {})).toEqual({
    value: { allow: ['MIT'] },
    inherited: false,
    edited: false,
  })
  expect(draftValue(entries, {}, 'widgets.level', org, 'major')).toEqual({
    value: 'major',
    inherited: true,
    edited: false,
  })
})

test('edits, resets and the changes they save at the focus', () => {
  let draft = withEdit(entries, {}, 'widgets.level', org, 'minor')
  draft = withReset(entries, draft, 'analyzers.licenses', org)
  expect(draftCount(draft)).toBe(2)
  expect(draftValue(entries, draft, 'analyzers.licenses', org, {})).toEqual({
    value: {},
    inherited: true,
    edited: true,
  })
  expect(draftChanges(entries, draft, org)).toEqual([
    { op: 'put', key: 'widgets.level', scope: { all: true }, value: 'minor' },
    { op: 'remove', id: 'lic-org' },
  ])
  expect(withEdit(entries, { 'widgets.enabled': false }, 'widgets.enabled', org, true)).toEqual({})
  expect(withReset(entries, {}, 'widgets.level', org)).toEqual({})
  expect(draftChanges(entries, { 'analyzers.licenses': { allow: [] } }, org)).toEqual([
    {
      op: 'put',
      id: 'lic-org',
      key: 'analyzers.licenses',
      scope: { all: true },
      value: { allow: [] },
    },
  ])
})

test('allowlist rows and the rules checked before saving', () => {
  expect(
    allowlistRows([
      { id: 'GHSA-1', reason: 'Not reachable.', expires: '2026-12-01' },
      { id: 'GHSA-2' },
      'junk',
    ]),
  ).toEqual([{ id: 'GHSA-1', reason: 'Not reachable.', expires: '2026-12-01' }])
  const today = '2026-11-12'
  expect(allowlistRowProblem({ requireReason: true }, { reason: ' ' }, today)).toBe('Give a reason')
  expect(allowlistRowProblem({ requireReason: false }, { reason: '' }, today)).toBeUndefined()
  expect(allowlistRowProblem({ maxDays: 30 }, { reason: 'x' }, today)).toBe(
    'Set an expiry within 30 days',
  )
  expect(allowlistRowProblem({ maxDays: 30 }, { reason: 'x', expires: '2026-12-13' }, today)).toBe(
    'Expires after 2026-12-12, past the 30-day limit',
  )
  expect(
    allowlistRowProblem({ maxDays: 30 }, { reason: 'x', expires: '2026-12-12' }, today),
  ).toBeUndefined()
  expect(listOf({ allow: ['MIT', 3] }, 'allow')).toEqual(['MIT'])
  expect(listOf(undefined, 'allow')).toEqual([])
})

test('focusUnknownKeys lists ignored keys of the entries shown at the focus', () => {
  const stale: SettingView[] = [
    {
      ...entry('w-org', 'acme.widget', { all: true }, { size: 1, color: 'red' }),
      unknownKeys: [{ key: 'color', movedTo: 'acme.style › color' }],
    },
    {
      ...entry('w-web', 'acme.widget', { repos: ['acme/web/**'] }, { legacy: true }),
      unknownKeys: [{ key: 'legacy' }],
    },
  ]
  expect(focusUnknownKeys(stale, {}, ['acme.widget'], org)).toEqual([
    { key: 'acme.widget › color', movedTo: 'acme.style › color' },
  ])
  expect(focusUnknownKeys(stale, { 'acme.widget': null }, ['acme.widget'], org)).toEqual([])
  expect(focusUnknownKeys(stale, {}, ['acme.other'], org)).toEqual([])
})
