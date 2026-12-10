import { describe, expect, test } from 'bun:test'

import { checkBranchName, checkCommitMessage, checkConventions } from './check.ts'
import { conventionalShape } from './title.ts'
import type { BranchRules, CommitRules, Ruleset } from './types.ts'

const commits: Ruleset<CommitRules> = {
  rules: {
    conventional: true,
    types: ['feat', 'fix'],
    ticket: { pattern: 'ABC-\\d+', required: true, placement: 'bracket' },
    maxLength: 72,
    subjectCase: 'lower',
    noTrailingPeriod: true,
    body: 'none',
  },
  sources: {
    conventional: 'push-rules',
    types: 'push-rules',
    ticket: 'push-rules',
    maxLength: 'history',
    subjectCase: 'history',
    noTrailingPeriod: 'history',
    body: 'history',
  },
  patterns: [{ source: 'push-rules', pattern: '(?i)^(feat|fix)' }],
  examples: [],
}

const messages = (message: string) =>
  checkCommitMessage(commits, message).map((problem) => `${problem.severity}: ${problem.message}`)

describe('checkCommitMessage', () => {
  test('accepts a message that follows every rule', () => {
    expect(messages('feat(web): [ABC-1] add the board')).toEqual([])
    expect(messages('fix: [ABC-2] API errors keep their status')).toEqual([])
    expect(messages('[ABC-3] fix: retry')).toEqual([
      'error: The message must match `(?i)^(feat|fix)`',
    ])
  })

  test('reports configured rules as errors and learned ones as warnings', () => {
    expect(messages('chore: Bump deps.\n\nBecause.')).toEqual([
      'error: The message must match `(?i)^(feat|fix)`',
      'error: Type `chore` is not one of feat, fix',
      'error: The title needs a ticket key matching `ABC-\\d+`',
      'warning: Start the subject with a lowercase letter',
      'warning: Drop the trailing period',
      'warning: Write the title only, without a body',
    ])
    expect(messages('Add things')).toContain(
      'error: The title must look like `type: [KEY-1] subject`',
    )
  })

  test('lets merge titles git or the forge wrote through, except explicit patterns', () => {
    expect(messages("Merge branch 'main' into development")).toEqual([
      'error: The message must match `(?i)^(feat|fix)`',
    ])
    expect(messages('Merge main into development')).toEqual([
      'error: The message must match `(?i)^(feat|fix)`',
    ])
  })

  test('ignores git trailers when looking for a body', () => {
    expect(messages('fix: [ABC-3] retry\n\nCo-Authored-By: A <a@example.com>')).toEqual([])
  })
})

describe('checkBranchName', () => {
  const branches: Ruleset<BranchRules> = {
    rules: {
      prefixes: ['feat', 'fix'],
      ticket: { pattern: 'ABC-\\d+', required: true },
      case: 'kebab',
    },
    sources: { prefixes: 'history', ticket: 'push-rules', case: 'history' },
    patterns: [{ source: 'push-rules', pattern: '^(feat|fix)/' }],
    examples: [],
  }
  const names = (name: string) => checkBranchName(branches, name).map((p) => p.message)

  test('accepts a conforming name', () => {
    expect(names('feat/ABC-12-release-board')).toEqual([])
  })

  test('reports every broken rule', () => {
    expect(names('Release_Board')).toEqual([
      'The branch name must match `^(feat|fix)/`',
      'Start with one of `feat/`, `fix/`',
      'The name needs a ticket key matching `ABC-\\d+`',
      'Use lowercase words joined by `-` (ticket keys keep their case)',
    ])
  })
})

describe('checkConventions', () => {
  test('checks the texts given, message first, naming the rule each problem breaks', () => {
    const branch: Ruleset<BranchRules> = {
      rules: { prefixes: ['feature'] },
      sources: { prefixes: 'push-rules' },
      patterns: [],
      examples: [],
    }
    const result = checkConventions(
      { commit: commits, branch },
      { message: 'feat: add the widget', branch: 'widget-board' },
    )
    expect(result.map((check) => check.target)).toEqual(['message', 'branch'])
    expect(result[0]?.problems.map((problem) => problem.rule)).toEqual(['ticket'])
    expect(result[1]?.problems).toEqual([
      {
        message: 'Start with one of `feature/`',
        rule: 'prefixes',
        source: 'push-rules',
        severity: 'error',
      },
    ])
    expect(checkConventions({ commit: commits, branch }, { branch: 'feature/x' })).toEqual([
      { target: 'branch', problems: [], unchecked: false },
    ])
  })
})

describe('conventionalShape', () => {
  test('puts the ticket key where the rule about it says', () => {
    expect(conventionalShape()).toBe('type(scope): subject')
    expect(conventionalShape({ required: true, placement: 'lead' })).toBe(
      '[KEY-1] type(scope): subject',
    )
    expect(conventionalShape({ required: true, placement: 'scope' })).toBe('type(KEY-1): subject')
    expect(conventionalShape({ required: false, placement: 'lead' })).toBe('type(scope): subject')
    expect(conventionalShape({ required: true, placement: 'lead' }, false)).toBe(
      '[KEY-1] type: subject',
    )
  })
})

describe('checkConventions without any rule', () => {
  test('marks the text as not checked instead of passing it', () => {
    const empty = { rules: {}, sources: {}, patterns: [], examples: [] }
    expect(
      checkConventions({ commit: empty, branch: empty }, { message: 'whatever', branch: 'x' }),
    ).toEqual([
      { target: 'message', problems: [], unchecked: true },
      { target: 'branch', problems: [], unchecked: true },
    ])
  })
})
