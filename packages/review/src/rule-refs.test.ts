import { describe, expect, test } from 'bun:test'

import type { RuleSourceRef } from '@holtkeeper/rules'

import { type RuleRefContext, resolveRuleRef, ruleLine } from './rule-refs.ts'

const sources: RuleSourceRef[] = [
  { label: 'REVIEW.md', kind: 'review', path: 'REVIEW.md', chars: 40 },
  { label: 'virtual REVIEW.md', kind: 'virtual', chars: 20 },
  {
    label: 'linked: gitlab:acme/shared REVIEW.md',
    kind: 'linked',
    repo: 'gitlab:acme/shared',
    path: 'REVIEW.md',
    linkKind: 'file',
    chars: 10,
  },
  {
    label: 'linked: gitlab:acme/gone REVIEW.md',
    kind: 'linked',
    repo: 'gitlab:acme/gone',
    path: 'REVIEW.md',
    linkKind: 'file',
    chars: 0,
    status: 'unreadable',
  },
]

const context: RuleRefContext = {
  sources,
  textOf: (source) =>
    source.path === 'REVIEW.md' && source.kind === 'review'
      ? '# Rules\n\n## Error handling\n\nNever swallow errors.\n'
      : undefined,
  fileUrl: (source, line) =>
    `https://git.example/${source.repo ?? 'acme/shop-web'}/${source.path}${line ? `#L${line}` : ''}`,
  rulesPageUrl: () => 'https://hk.example/rules',
}

describe('resolveRuleRef', () => {
  test('finds the section line and links the file', () => {
    expect(resolveRuleRef({ source: 'REVIEW.md', section: 'error handling' }, context)).toEqual({
      source: 'REVIEW.md',
      section: 'error handling',
      line: 3,
      href: 'https://git.example/acme/shop-web/REVIEW.md#L3',
    })
  })

  test('virtual sources link to the rules page', () => {
    expect(resolveRuleRef({ source: 'virtual REVIEW.md' }, context)).toEqual({
      source: 'virtual REVIEW.md',
      href: 'https://hk.example/rules',
    })
  })

  test('linked files link into their repository', () => {
    expect(resolveRuleRef({ source: 'linked: gitlab:acme/shared REVIEW.md' }, context)?.href).toBe(
      'https://git.example/gitlab:acme/shared/REVIEW.md',
    )
  })

  test('unknown and unreadable sources are dropped', () => {
    expect(resolveRuleRef({ source: 'team wiki' }, context)).toBeUndefined()
    expect(
      resolveRuleRef({ source: 'linked: gitlab:acme/gone REVIEW.md' }, context),
    ).toBeUndefined()
  })
})

test('ruleLine renders a link with the section', () => {
  expect(ruleLine({ source: 'REVIEW.md', section: 'Errors', href: 'https://x.example/r' })).toBe(
    'Rule: [`REVIEW.md › Errors`](https://x.example/r)',
  )
  expect(ruleLine({ source: 'AGENTS.md' })).toBe('Rule: `AGENTS.md`')
})
