import { describe, expect, test } from 'bun:test'

import { docPaths, parseRuleFile, readRepoRules, ruleFilePaths } from './repo-files.ts'

describe('ruleFilePaths', () => {
  test('keeps rules files, root ones first, skipping vendored folders', () => {
    expect(
      ruleFilePaths([
        'src/widgets/AGENTS.md',
        'src/widgets/REVIEW.md',
        '.agents/rules/style.md',
        'CONTRIBUTING.md',
        'AGENTS.md',
        'REVIEW.md',
        'node_modules/some-lib/AGENTS.md',
        '.cursor/rules/forms.mdc',
        '.github/instructions/api.instructions.md',
        'README.md',
        'src/index.ts',
      ]),
    ).toEqual([
      'REVIEW.md',
      'AGENTS.md',
      'CONTRIBUTING.md',
      'src/widgets/REVIEW.md',
      '.agents/rules/style.md',
      '.cursor/rules/forms.mdc',
      '.github/instructions/api.instructions.md',
      'src/widgets/AGENTS.md',
    ])
  })
})

describe('parseRuleFile', () => {
  test('root files always apply', () => {
    expect(parseRuleFile('AGENTS.md', '# Rules\n- Use tabs.')).toEqual({
      path: 'AGENTS.md',
      text: '# Rules\n- Use tabs.',
      kind: 'context',
      activation: 'always',
      globs: [],
    })
    expect(parseRuleFile('REVIEW.md', '- Check sizes.')).toMatchObject({
      kind: 'review',
      activation: 'always',
    })
  })

  test('nested REVIEW.md is a folder-scoped review file', () => {
    expect(parseRuleFile('src/api/REVIEW.md', '- Validate input.')).toMatchObject({
      kind: 'review',
      activation: 'files',
      globs: ['src/api/**'],
    })
  })

  test('.agents/rules follow the directory format', () => {
    expect(parseRuleFile('.agents/rules/a.md', '---\nalwaysApply: true\n---\nA')).toMatchObject({
      kind: 'context',
      activation: 'always',
    })
    expect(parseRuleFile('.agents/rules/b.mdc', '---\nglobs: web/**\n---\nB')).toMatchObject({
      activation: 'files',
      globs: ['web/**'],
    })
  })

  test('nested AGENTS.md applies under its folder', () => {
    expect(parseRuleFile('pkg/widgets/AGENTS.md', '- Keep shapes pure.')).toMatchObject({
      activation: 'files',
      globs: ['pkg/widgets/**'],
    })
  })

  test('Copilot instructions follow applyTo; code-review exclusion skips the file', () => {
    expect(
      parseRuleFile(
        '.github/instructions/api.instructions.md',
        '---\napplyTo: "api/**/*.ts,lib/**"\nexcludeAgent: "coding-agent"\n---\nValidate input.',
      ),
    ).toMatchObject({ activation: 'files', globs: ['api/**/*.ts', 'lib/**'] })
    expect(
      parseRuleFile(
        '.github/instructions/api.instructions.md',
        '---\napplyTo: "api/**"\nexcludeAgent: "code-review"\n---\nValidate input.',
      ),
    ).toBeUndefined()
    expect(
      parseRuleFile(
        '.github/instructions/all.instructions.md',
        '---\napplyTo: "**"\n---\nBe brief.',
      ),
    ).toMatchObject({ activation: 'always' })
  })

  test('Cursor rules: always, globs; description-only and manual are skipped', () => {
    expect(parseRuleFile('.cursor/rules/a.mdc', '---\nalwaysApply: true\n---\nA')).toMatchObject({
      activation: 'always',
    })
    expect(parseRuleFile('.cursor/rules/b.mdc', '---\nglobs: src/*.ts\n---\nB')).toMatchObject({
      activation: 'files',
      globs: ['src/*.ts'],
    })
    expect(
      parseRuleFile('.cursor/rules/c.mdc', '---\ndescription: Shape math\n---\nC'),
    ).toBeUndefined()
    expect(parseRuleFile('.cursor/rules/d.mdc', '---\nalwaysApply: false\n---\nD')).toBeUndefined()
  })

  test('Claude Code rules follow paths and otherwise always apply', () => {
    expect(
      parseRuleFile('.claude/rules/ui.md', '---\npaths:\n  - "web/**"\n---\nUse tokens.'),
    ).toMatchObject({ activation: 'files', globs: ['web/**'] })
    expect(parseRuleFile('.claude/rules/general.md', 'Be brief.')).toMatchObject({
      activation: 'always',
    })
  })

  test('Windsurf triggers', () => {
    expect(
      parseRuleFile('.windsurf/rules/a.md', '---\ntrigger: glob\nglobs: "*.go"\n---\nA'),
    ).toMatchObject({ activation: 'files', globs: ['*.go'] })
    expect(parseRuleFile('.windsurf/rules/b.md', '---\ntrigger: manual\n---\nB')).toBeUndefined()
  })

  test('blank bodies are skipped', () => {
    expect(parseRuleFile('AGENTS.md', '---\nx: 1\n---\n  \n')).toBeUndefined()
  })
})

describe('readRepoRules', () => {
  test('reads only rules files that exist', async () => {
    const files: Record<string, string> = {
      'AGENTS.md': '- Root rule.',
      'pkg/AGENTS.md': '- Package rule.',
    }
    const read: string[] = []
    const rules = await readRepoRules({
      paths: ['AGENTS.md', 'pkg/AGENTS.md', 'CLAUDE.md', 'pkg/index.ts'],
      read: async (path) => {
        read.push(path)
        return files[path]
      },
    })
    expect(read).toEqual(['AGENTS.md', 'CLAUDE.md', 'pkg/AGENTS.md'])
    expect(rules.map((rule) => rule.path)).toEqual(['AGENTS.md', 'pkg/AGENTS.md'])
  })
})

describe('docPaths', () => {
  test('lists documents that are not rules files, root and docs first', () => {
    expect(
      docPaths([
        'src/widget/notes.md',
        'docs/guide.md',
        'README.md',
        'REVIEW.md',
        'node_modules/some-lib/README.md',
        'src/index.ts',
        'CHANGES.txt',
      ]),
    ).toEqual({
      paths: ['CHANGES.txt', 'README.md', 'docs/guide.md', 'src/widget/notes.md'],
      total: 4,
    })
  })
})
