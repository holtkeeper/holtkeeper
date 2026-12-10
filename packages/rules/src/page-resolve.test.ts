import { describe, expect, test } from 'bun:test'

import { type ResolvedInclude, resolvePageRules } from './page-resolve.ts'
import { parseRulesPage } from './page.ts'
import { parseRuleFile, type RepoRuleFile } from './repo-files.ts'

const self = 'gitlab:shapes/widget-shop'

const file = (path: string, text: string): RepoRuleFile => {
  const parsed = parseRuleFile(path, text)
  if (!parsed) throw new Error(path)
  return parsed
}

const repoFiles = [
  file('REVIEW.md', '# Review\n## Errors\n- Wrap errors.\n## Ignore\n- `gen/**`'),
  file('AGENTS.md', '- Use tabs.'),
  file('src/api/REVIEW.md', '## Paths\n- `handlers/*.ts`: return typed errors.'),
  file('web/REVIEW.md', '- Use design tokens.'),
]

const blocks = { defaults: 'Default practice.', 'image-checks': 'Image checks run.' }

describe('resolvePageRules', () => {
  test('background, then the page top to bottom, then implicit nested REVIEW.md', () => {
    const resolved = resolvePageRules({
      self,
      nodes: parseRulesPage('@@defaults\n\n@./REVIEW.md\n\n## Widgets\n- Keep widgets small.\n'),
      includes: [],
      repoFiles,
      files: ['src/api/handlers/widget.ts'],
      blocks,
    })
    expect(resolved.sources.map((source) => [source.label, source.kind, source.position])).toEqual([
      ['Image checks', 'image-checks', 'before'],
      ['AGENTS.md', 'context', 'before'],
      ['Holtkeeper defaults', 'defaults', 'page'],
      ['REVIEW.md', 'review', 'page'],
      ['rules page', 'page', 'page'],
      ['src/api/REVIEW.md', 'nested-review', 'after'],
    ])
    expect(resolved.text).toStartWith('## Review rules')
    expect(resolved.text).toContain('the later one wins')
    expect(resolved.text).toContain('<rules source="AGENTS.md" background>')
    expect(resolved.text.indexOf('source="REVIEW.md"')).toBeLessThan(
      resolved.text.indexOf('source="rules page"'),
    )
    expect(resolved.reviewMd).toBe('repo')
    expect(resolved.hasRules).toBe(true)
    expect(resolved.ignore).toEqual(['gen/**'])
    expect(resolved.pathInstructions).toEqual([
      { glob: 'src/api/handlers/*.ts', text: 'return typed errors.' },
    ])
    expect(resolved.sourceTexts['rules page']).toContain('## Widgets')
    expect(resolved.sources.find((source) => source.label === 'rules page')?.line).toBe(4)
  })

  test('defaults are read first when the page does not place them', () => {
    const resolved = resolvePageRules({
      self,
      nodes: parseRulesPage('- One rule.\n'),
      includes: [],
      repoFiles: [],
      blocks,
    })
    expect(resolved.sources.slice(0, 2)).toMatchObject([
      { label: 'Holtkeeper defaults', implicit: true },
      { label: 'Image checks', implicit: true },
    ])
    expect(resolved.reviewMd).toBe('virtual')
  })

  test('a placed nested REVIEW.md moves; an untouched scoped one is only listed', () => {
    const resolved = resolvePageRules({
      self,
      nodes: parseRulesPage('@./web/REVIEW.md\n- Page rule.\n'),
      includes: [],
      repoFiles,
      files: ['src/api/a.ts'],
      blocks: {},
    })
    expect(
      resolved.sources.map((source) => [source.label, source.skipped, source.chars > 0]),
    ).toEqual([
      ['AGENTS.md', undefined, true],
      ['web/REVIEW.md', 'not-touched', false],
      ['rules page', undefined, true],
      ['src/api/REVIEW.md', undefined, true],
    ])
  })

  test('includes of other repositories, pages expanded, statuses warned', () => {
    const includes: ResolvedInclude[] = [
      {
        line: 1,
        target: { kind: 'remote', repo: 'gitlab:shapes/widget-core', path: 'REVIEW.md' },
        status: 'ok',
        text: '## Ignore\n- `x/**`',
      },
      {
        line: 2,
        target: { kind: 'page', repo: 'gitlab:shapes/widget-base' },
        status: 'ok',
        page: {
          nodes: parseRulesPage('@@defaults\n- Base rule.\n@./docs/a.md\n'),
          includes: [
            {
              line: 3,
              target: { kind: 'local', path: 'docs/a.md' },
              status: 'ok',
              text: '- Doc rule.',
            },
          ],
        },
      },
      {
        line: 3,
        target: { kind: 'remote', repo: 'gitlab:shapes/gone', path: 'REVIEW.md' },
        status: 'missing',
      },
      { line: 4, target: { kind: 'page', repo: 'gitlab:shapes/widget-shop' }, status: 'cycle' },
    ]
    const resolved = resolvePageRules({
      self,
      nodes: parseRulesPage(
        '@gitlab:shapes/widget-core//REVIEW.md\n@gitlab:shapes/widget-base\n@gitlab:shapes/gone//REVIEW.md\n@gitlab:shapes/widget-shop\n',
      ),
      includes,
      repoFiles: [],
      blocks: {},
    })
    expect(
      resolved.sources.map((source) => [source.label, source.status, source.otherRepo]),
    ).toEqual([
      ['shapes/widget-core › REVIEW.md', 'ok', true],
      ['shapes/widget-base › rules page', undefined, true],
      ['shapes/widget-base › docs/a.md', 'ok', true],
      ['shapes/gone › REVIEW.md', 'missing', true],
      ['shapes/widget-shop › rules page', 'cycle', true],
    ])
    expect(resolved.ignore).toEqual(['x/**'])
    expect(resolved.warnings).toEqual([
      'shapes/gone › REVIEW.md was not found; skipped.',
      'shapes/widget-shop › rules page is already included above (cycle); skipped.',
    ])
    expect(resolved.text).not.toContain('Default practice')
  })

  test('the budget cuts the weakest review source first and keeps page order', () => {
    const resolved = resolvePageRules({
      self,
      nodes: parseRulesPage(`- ${'a'.repeat(900)}\n@./REVIEW.md\n`),
      includes: [],
      repoFiles: [file('REVIEW.md', `- ${'r'.repeat(900)}`)],
      blocks: { defaults: 'x'.repeat(5_000) },
      budget: { total: 1_500, review: 1_500 },
    })
    expect(resolved.sources.map((source) => [source.label, source.cut ?? false])).toEqual([
      ['Holtkeeper defaults', false],
      ['rules page', true],
      ['REVIEW.md', false],
    ])
    expect(resolved.text.indexOf('rules page')).toBeLessThan(
      resolved.text.indexOf('source="REVIEW.md"'),
    )
    expect(resolved.warnings).toHaveLength(1)
  })

  test('nothing to read', () => {
    const resolved = resolvePageRules({ self, nodes: [], includes: [], repoFiles: [], blocks: {} })
    expect(resolved).toMatchObject({ text: '', hasRules: false, reviewMd: 'none', page: 'stored' })
  })
})
