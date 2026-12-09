import { expect, test } from 'bun:test'

import { commitPolicyFacts, policiesFor } from './policies.ts'

const repo = { forge: 'work', path: 'acme/round/web', teams: ['widgets'] }

test('commit conventions become plain facts', () => {
  expect(
    commitPolicyFacts({
      commit: {
        conventional: true,
        types: ['feat', 'fix'],
        ticket: { pattern: 'ABC-\\d+', required: true, placement: 'scope' },
        maxLength: 72,
      },
      branch: { prefixes: ['feature', 'fix'] },
      notes: 'Squash before merging.',
      history: true,
    }),
  ).toBe(
    [
      '- Commit messages follow Conventional Commits.',
      '- Allowed commit types: `feat`, `fix`.',
      '- Commit messages must name a ticket matching `ABC-\\d+` (scope).',
      '- Commit titles have at most 72 characters.',
      '- Branch prefixes: `feature`, `fix`.',
      'Squash before merging.',
    ].join('\n'),
  )
  expect(commitPolicyFacts({ history: true })).toBe('')
})

const entry = (scope: object, value: unknown) => ({
  id: JSON.stringify(scope),
  key: 'commits.conventions',
  scope,
  value,
  secret: false,
  updatedAt: '2026-11-01T10:00:00.000Z',
})

test('policiesFor reads the setting that applies to the repository', () => {
  expect(
    policiesFor(
      [
        entry({ all: true }, { commit: { maxLength: 100 } }),
        entry({ teams: ['widgets'] }, { commit: { maxLength: 72 } }),
      ],
      repo,
      'task',
    ),
  ).toEqual([{ title: 'Commit conventions', text: '- Commit titles have at most 72 characters.' }])
  expect(policiesFor([entry({ all: true }, { commit: { maxLength: 'x' } })], repo, 'task')).toEqual(
    [],
  )
  expect(policiesFor([], repo, 'task')).toEqual([])
})

const tests = (scope: object, value: unknown) => ({ ...entry(scope, value), key: 'repo.tests' })

test('a repository with no tests by design gets a tests policy line', () => {
  expect(
    policiesFor(
      [tests({ teams: ['widgets'] }, { expected: false, reason: 'Config only' })],
      repo,
      'task',
    ),
  ).toEqual([
    {
      title: 'Tests',
      text: '- This repository has no tests by design (Config only): do not add test files, test frameworks or test scripts, do not run tests, and do not ask for tests in reviews.',
    },
  ])
  expect(
    policiesFor(
      [
        tests({ teams: ['widgets'] }, { expected: false }),
        tests({ repos: ['work:acme/round/web'] }, { expected: true }),
      ],
      repo,
      'task',
    ),
  ).toEqual([])
})

test('each agent reads only the policies it needs', () => {
  const entries = [entry({ all: true }, { commit: { maxLength: 72 } })]
  expect(policiesFor(entries, repo, 'review')).toEqual([])
  expect(policiesFor(entries, repo, 'release').map((policy) => policy.title)).toEqual([
    'Commit conventions',
  ])
})
