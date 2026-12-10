import { describe, expect, test } from 'bun:test'

import { parseRuleFile, type RepoRuleFile } from './repo-files.ts'
import { resolveReviewRules } from './review-rules.ts'

const file = (path: string, text: string): RepoRuleFile => {
  const parsed = parseRuleFile(path, text)
  if (!parsed) throw new Error(path)
  return parsed
}

const repoFiles = [
  file('REVIEW.md', '# Review\n## Error handling\n- Wrap errors.\n## Ignore\n- `gen/**`'),
  file('AGENTS.md', '- Use tabs.'),
  file('src/api/REVIEW.md', '## Paths\n- `handlers/*.ts`: return typed errors.'),
  file('web/REVIEW.md', '- Use design tokens.'),
  file('src/api/AGENTS.md', '- Keep handlers thin.'),
]

describe('resolveReviewRules', () => {
  test('real root, nested for touched folders, context files, stable labels', () => {
    const resolved = resolveReviewRules({
      files: ['src/api/handlers/widget.ts'],
      repoFiles,
      useVirtual: false,
    })
    expect(resolved.reviewMd).toBe('repo')
    expect(resolved.sources.map((source) => [source.label, source.kind])).toEqual([
      ['REVIEW.md', 'review'],
      ['src/api/REVIEW.md', 'nested-review'],
      ['AGENTS.md', 'context'],
      ['src/api/AGENTS.md', 'context'],
    ])
    expect(resolved.text).toContain('<rules source="REVIEW.md">')
    expect(resolved.text).toContain('<rules source="src/api/REVIEW.md" applies-to="src/api/**">')
    expect(resolved.ignore).toEqual(['gen/**'])
    expect(resolved.pathInstructions).toEqual([
      { glob: 'src/api/handlers/*.ts', text: 'return typed errors.' },
    ])
  })

  test('virtual is used when the repository has no root REVIEW.md', () => {
    const resolved = resolveReviewRules({
      files: ['a.ts'],
      repoFiles: repoFiles.filter((item) => item.path !== 'REVIEW.md'),
      virtual: { text: '- Check widget sizes.' },
      useVirtual: false,
    })
    expect(resolved.reviewMd).toBe('virtual')
    expect(resolved.sources[0]).toMatchObject({ label: 'virtual REVIEW.md', kind: 'virtual' })
  })

  test('useVirtual ignores the real root but keeps nested REVIEW.md', () => {
    const resolved = resolveReviewRules({
      files: ['web/app.ts'],
      repoFiles,
      virtual: { text: '- Check widget sizes.' },
      useVirtual: true,
    })
    expect(resolved.sources.map((source) => source.label)).toEqual([
      'virtual REVIEW.md',
      'web/REVIEW.md',
      'AGENTS.md',
    ])
    expect(resolved.ignore).toEqual([])
  })

  test('no REVIEW.md anywhere', () => {
    const resolved = resolveReviewRules({
      files: ['a.ts'],
      repoFiles: [file('AGENTS.md', '- Use tabs.')],
      virtual: { text: '  ' },
      useVirtual: false,
    })
    expect(resolved.reviewMd).toBe('none')
    expect(resolved.sources.map((source) => source.label)).toEqual(['AGENTS.md'])
  })

  test('linked files come after the root, in order, with statuses', () => {
    const resolved = resolveReviewRules({
      files: ['a.ts'],
      repoFiles,
      useVirtual: false,
      linked: [
        {
          repo: 'gitlab:acme/shared',
          path: 'REVIEW.md',
          kind: 'file',
          text: '## Ignore\n- `x/**`',
          status: 'ok',
        },
        { repo: 'gitlab:acme/other', kind: 'virtual', status: 'unreadable' },
        { repo: 'gitlab:acme/third', kind: 'virtual', text: '- Be brief.', status: 'ok' },
      ],
    })
    expect(resolved.sources.map((source) => [source.label, source.status])).toEqual([
      ['REVIEW.md', undefined],
      ['linked: gitlab:acme/shared REVIEW.md', 'ok'],
      ['linked: gitlab:acme/other virtual REVIEW.md', 'unreadable'],
      ['linked: gitlab:acme/third virtual REVIEW.md', 'ok'],
      ['AGENTS.md', undefined],
    ])
    expect(resolved.ignore).toEqual(['gen/**', 'x/**'])
    expect(resolved.warnings).toEqual([
      'linked: gitlab:acme/other virtual REVIEW.md is not readable; skipped.',
    ])
  })

  test('budget cuts context files before REVIEW sources', () => {
    const resolved = resolveReviewRules({
      files: ['a.ts'],
      repoFiles: [
        file('REVIEW.md', `- ${'r'.repeat(900)}`),
        file('AGENTS.md', `- ${'a'.repeat(900)}`),
        file('CLAUDE.md', `- ${'c'.repeat(900)}`),
      ],
      useVirtual: false,
      budget: { total: 2_000, review: 1_200 },
    })
    expect(resolved.sources.map((source) => [source.label, source.cut ?? false])).toEqual([
      ['REVIEW.md', false],
      ['AGENTS.md', false],
      ['CLAUDE.md', true],
    ])
    expect(resolved.warnings).toHaveLength(1)
  })

  test('the review reservation caps REVIEW sources', () => {
    const resolved = resolveReviewRules({
      files: [],
      repoFiles: [file('REVIEW.md', `- ${'r\n'.repeat(1000)}`), file('AGENTS.md', '- Use tabs.')],
      useVirtual: false,
      budget: { total: 3_000, review: 1_000 },
    })
    expect(resolved.sources[0]).toMatchObject({ label: 'REVIEW.md', cut: true })
    expect(resolved.sources[0]?.chars).toBeLessThanOrEqual(1_000)
    expect(resolved.sources[1]).toMatchObject({ label: 'AGENTS.md' })
    expect(resolved.sources[1]?.cut).toBeUndefined()
  })

  test('target-branch versions are marked', () => {
    const resolved = resolveReviewRules({
      files: ['a.ts'],
      repoFiles: [{ ...file('REVIEW.md', '- Be brief.'), targetBranch: true }],
      useVirtual: false,
    })
    expect(resolved.sources[0]).toMatchObject({ targetBranch: true })
  })
})
