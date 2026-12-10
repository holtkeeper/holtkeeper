import { describe, expect, test } from 'bun:test'

import type { RuleSourceRef } from '@holtkeeper/rules'

import { type RuleRefContext, resolveRuleRef, ruleLine, ruleOfComment } from './rule-refs.ts'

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
  { label: 'rules page', kind: 'page', line: 4, chars: 30 },
  {
    label: 'shapes/widget-core › REVIEW.md',
    kind: 'include',
    repo: 'gitlab:shapes/widget-core',
    path: 'REVIEW.md',
    otherRepo: true,
    status: 'ok',
    chars: 30,
  },
  { label: 'Holtkeeper defaults', kind: 'defaults', chars: 300 },
]

const context: RuleRefContext = {
  sources,
  textOf: (source) =>
    source.path === 'REVIEW.md' && source.kind === 'review'
      ? '# Rules\n\n## Error handling\n\nNever swallow errors.\n'
      : source.kind === 'page'
        ? '@@defaults\n\n## Widgets\n- Keep widgets small.\n'
        : undefined,
  fileUrl: (source, line) =>
    `https://git.example/${source.repo ?? 'acme/shop-web'}/${source.path}${line ? `#L${line}` : ''}`,
  rulesPageUrl: (source, line) =>
    `https://hk.example/${source.repo ?? 'acme/shop-web'}/rules${line ? `?line=${line}` : ''}`,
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
      href: 'https://hk.example/acme/shop-web/rules',
    })
  })

  test('page text links to the page line, blocks to the page, other repositories to their files', () => {
    expect(resolveRuleRef({ source: 'rules page', section: 'Widgets' }, context)).toEqual({
      source: 'rules page',
      section: 'Widgets',
      line: 3,
      href: 'https://hk.example/acme/shop-web/rules?line=3',
    })
    expect(resolveRuleRef({ source: 'Holtkeeper defaults', section: 'Tests' }, context)?.href).toBe(
      'https://hk.example/acme/shop-web/rules',
    )
    expect(resolveRuleRef({ source: 'shapes/widget-core › REVIEW.md' }, context)?.href).toBe(
      'https://git.example/gitlab:shapes/widget-core/REVIEW.md',
    )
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

test('ruleOfComment reads the rule line back', () => {
  expect(ruleOfComment('Body\n\nRule: [rules page › Widgets › Size](https://x.example/r)')).toEqual(
    {
      source: 'rules page',
      section: 'Widgets › Size',
    },
  )
  expect(ruleOfComment('Rule: AGENTS.md')).toEqual({ source: 'AGENTS.md' })
  expect(
    ruleOfComment(
      ruleLine({
        source: 'REVIEW.md',
        section: 'Size',
        headings: ['Widgets', 'Size'],
        href: 'https://x.example/r',
      }),
    ),
  ).toEqual({ source: 'REVIEW.md', section: 'Widgets › Size' })
  expect(ruleOfComment('No rule here')).toBeUndefined()
})
