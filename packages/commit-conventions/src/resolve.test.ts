import { describe, expect, test } from 'bun:test'

import type { BranchRecord, CommitRecord, PushRulesResult } from '@holtkeeper/forge'

import { renderCommitConventions, renderProblems } from './render.ts'
import { type ConventionsForge, commitConventions } from './resolve.ts'

const record = (title: string, i: number): CommitRecord => ({
  sha: `s${i}`,
  parents: ['p'],
  authorName: 'A',
  authorEmail: 'a@example.com',
  authoredAt: `2026-10-${String(30 - i).padStart(2, '0')}T00:00:00Z`,
  title,
  message: title,
})

const branch = (name: string, day: number): BranchRecord => ({
  name,
  sha: name,
  committedAt: `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`,
  merged: false,
  protected: false,
  default: false,
})

const titles = [
  'feat(web): [ABC-1] add the board',
  'fix(server): [ABC-2] retry snapshots',
  'feat(core): [ABC-3] read push rules',
  'fix(web): [ABC-4] keep scroll',
  'refactor(web): [ABC-5] split the view',
  'feat(server): [ABC-6] knowledge tools',
  'chore(deps): [ABC-7] bump zod',
  'fix(core): [ABC-8] handle null',
  'feat(cli): [ABC-9] release command',
  'Docs(core): [ABC-10] Describe the contract.',
]

function fakeForge(options: { pushRules?: PushRulesResult }): ConventionsForge {
  return {
    getRepository: async (path) => ({
      path,
      name: path,
      defaultBranch: 'main',
      webUrl: '',
      cloneUrl: '',
      archived: false,
    }),
    listCommits: async (_repo, query) => titles.map(record).slice(0, query.limit),
    listBranches: async () => [
      { ...branch('main', 30), default: true, protected: true },
      branch('feat/ABC-1-board', 29),
      branch('fix/ABC-2-snapshots', 28),
      branch('feat/ABC-3-push-rules', 27),
      branch('fix/ABC-4-scroll', 26),
      branch('feat/Wrong_Name', 25),
    ],
    getPushRules: async () => options.pushRules ?? { status: 'none' },
  }
}

describe('commitConventions', () => {
  test('combines push rules and history', async () => {
    const conventions = await commitConventions({
      forge: fakeForge({
        pushRules: {
          status: 'read',
          rules: { commitMessage: '^(feat|fix|chore|refactor|docs)', branchName: '^(feat|fix)/' },
        },
      }),
      repo: 'g/app',
      label: 'gitlab:g/app',
    })

    expect(conventions.pushRules).toBe('read')
    expect(conventions.commit.sources).toMatchObject({
      conventional: 'history',
      ticket: 'history',
      subjectCase: 'history',
    })
    expect(conventions.commit.rules.template).toBe('<type>(<scope>): [<TICKET>] <subject>')
    expect(conventions.commit.patterns).toEqual([
      { source: 'push-rules', pattern: '^(feat|fix|chore|refactor|docs)' },
    ])
    expect(conventions.commit.examples).not.toContain(titles[9])
    expect(conventions.branch.examples).toEqual([
      'feat/ABC-1-board',
      'fix/ABC-2-snapshots',
      'feat/ABC-3-push-rules',
      'fix/ABC-4-scroll',
    ])
    expect(conventions.consulted.map((item) => item.detail)).toEqual([
      'push rules of the forge',
      'last 10 commits on main',
      '5 branches',
    ])

    const text = renderCommitConventions(conventions)
    expect(text).toContain('# Commit conventions of gitlab:g/app')
    expect(text).toContain('Template: `<type>(<scope>): [<TICKET>] <subject>`')
    expect(text).toContain(
      '- The whole message must match `^(feat|fix|chore|refactor|docs)` _(push rule, enforced by the forge)_',
    )
    expect(text).toContain('push rules read')
  })

  test('says when push rules are absent or not readable', async () => {
    const none = await commitConventions({ forge: fakeForge({}), repo: 'g/app' })
    expect(none.pushRules).toBe('none')
    expect(none.commit.patterns).toEqual([])
    const denied = await commitConventions({
      forge: fakeForge({ pushRules: { status: 'denied' } }),
      repo: 'g/app',
    })
    expect(denied.pushRules).toBe('denied')
    expect(renderCommitConventions(denied)).toContain('needs Maintainer')
    const failing = await commitConventions({
      forge: {
        ...fakeForge({}),
        getPushRules: async () => {
          throw new Error('down')
        },
      },
      repo: 'g/app',
    })
    expect(failing.pushRules).toBe('unknown')
    const { getPushRules: _, ...without } = fakeForge({})
    expect((await commitConventions({ forge: without, repo: 'g/app' })).pushRules).toBe('unknown')
  })

  test('renders an empty result and check verdicts', async () => {
    const forge = fakeForge({})
    const conventions = await commitConventions({
      forge: { ...forge, listCommits: async () => [], listBranches: async () => [] },
      repo: 'g/app',
    })
    expect(renderCommitConventions(conventions)).toContain('No rules found')
    expect(
      renderProblems([
        { what: 'Message', problems: [] },
        {
          what: 'Branch',
          problems: [
            {
              message: 'Use lowercase words joined by `-`',
              source: 'history',
              severity: 'warning',
            },
          ],
        },
      ]),
    ).toBe(
      'Message: follows every known rule.\n\nBranch: unusual for this repository\n- warning: Use lowercase words joined by `-` _(history)_',
    )
  })
})
