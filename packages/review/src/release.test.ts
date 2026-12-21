import { describe, expect, test } from 'bun:test'

import type { Discussion, GitForge, MergeRequestRecord } from '@holtkeeper/forge'
import { memoryStore } from '@holtkeeper/store/memory'

import { fakeAgent } from '../test/fakes.ts'
import { matchApprovalRules } from './approval-match.ts'
import {
  approvalBanner,
  approvalBannerState,
  approvalNote,
  bannerStateOf,
  revokedApprovalNote,
} from './approval-note.ts'
import { englishReviewMessages } from './messages.ts'
import {
  RELEASE_MARKER,
  buildReleaseOverview,
  openFindingsOf,
  releaseOverviewNote,
  releaseTexts,
  upsertMarkedNote,
} from './release.ts'

const repo = { forge: 'work', path: 'shop/storefront' }
const web = 'https://forge.example/shop/storefront'

const record = (id: number, title: string, sha: string): MergeRequestRecord => ({
  id,
  title,
  description: `Body of ${id}`,
  sourceBranch: `feature/ABC-${id}`,
  targetBranch: 'develop',
  state: 'merged',
  draft: false,
  labels: [],
  author: 'dev',
  webUrl: `${web}/-/merge_requests/${id}`,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  mergedAt: `2026-12-0${id % 9}T00:00:00Z`,
  squashCommitSha: sha,
})

const finding = (id: string, resolved: boolean): Discussion => ({
  id,
  resolvable: true,
  resolved,
  notes: [
    {
      id: 1,
      author: 'holtkeeper-bot',
      body: '<!-- holtkeeper:review id=f1 -->\n**major** · bug',
      createdAt: '2026-12-01T00:00:00Z',
      system: false,
    },
  ],
})

function releaseForge(posted: string[]) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the reads under test
  return {
    kind: 'gitlab',
    listCommits: async () => [
      {
        sha: 's1',
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        authoredAt: '2026-12-02T00:00:00Z',
        title: 'feat: widget sharing',
        message: 'feat: widget sharing',
      },
      {
        sha: 's2',
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        authoredAt: '2026-12-01T00:00:00Z',
        title: 'fix: round totals',
        message: 'fix: round totals',
      },
    ],
    listMergeRequests: async () => [
      record(1, 'fix: round totals', 's2'),
      record(2, 'feat: widget | sharing', 's1'),
    ],
    listTags: async () => [{ name: 'v2.13.2', sha: 't', committedAt: '2026-11-28T00:00:00Z' }],
    listPipelines: async () => [{ id: 9, status: 'success', ref: 'develop', sha: 'h', webUrl: '' }],
    getMergeRequestDiff: async (_repo: string, id: number) => ({
      refs: { baseSha: 'b', startSha: 'b', headSha: 'h' },
      files:
        id === 50
          ? [
              { oldPath: 'CODEOWNERS', newPath: 'CODEOWNERS', status: 'modified', diff: '+x' },
              {
                oldPath: '.env.example',
                newPath: '.env.example',
                status: 'modified',
                diff: '+WIDGET_TTL=30d',
              },
            ]
          : [{ oldPath: 'a.ts', newPath: 'a.ts', status: 'modified', diff: '+a\n+b\n-c' }],
    }),
    listDiscussions: async (_repo: string, id: number) =>
      id === 1 ? [finding('d1', false), finding('d2', true)] : [],
    postMergeRequestNote: async (_repo: string, _id: number, body: string) => {
      posted.push(body)
      return { noteId: 77 }
    },
  } as unknown as GitForge
}

const mr = {
  id: 50,
  title: 'Release',
  description: '',
  sourceBranch: 'develop',
  targetBranch: 'main',
  state: 'open' as const,
  draft: false,
  labels: [],
  author: 'dev',
  webUrl: `${web}/-/merge_requests/50`,
  headSha: 'h',
}

describe('release overview', () => {
  test('builds the version, the tag link, reviews and blocked paths', async () => {
    const store = memoryStore()
    await store.analyses.add({
      repo,
      kind: 'review',
      ref: '!2',
      createdAt: '2026-12-02T00:00:00Z',
      data: {
        mergeRequest: {
          id: 2,
          title: 'x',
          webUrl: `${web}/-/merge_requests/2`,
          sourceBranch: 'a',
          targetBranch: 'develop',
          author: 'dev',
        },
        head: 'h',
        mode: 'full',
        verdict: 'looks-good',
        summary: '',
        comments: [],
        threads: [],
        skipped: [],
        stats: {
          files: 1,
          changedLines: 1,
          dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
        },
        approved: false,
        checks: [],
      },
    })
    const { overview, descriptions } = await buildReleaseOverview({
      forge: releaseForge([]),
      repo,
      mr,
      analyses: store.analyses,
      defaultBranch: 'main',
      webUrl: web,
      blocked: ['**/CODEOWNERS'],
      botUsername: 'holtkeeper-bot',
      criticalVulnerabilities: async () => 0,
    })
    expect(overview).toMatchObject({
      version: '2.14.0',
      tag: 'v2.14.0',
      bump: 'minor',
      tagUrl: `${web}/-/tags/new?ref=main&tag_name=v2.14.0`,
      pipeline: 'success',
      latest: { tag: 'v2.13.2' },
      blockedPaths: ['CODEOWNERS'],
      criticalVulnerabilities: 0,
    })
    expect(
      overview.mergeRequests.map((item) => [
        item.id,
        item.reviewed,
        item.openFindings,
        item.additions,
      ]),
    ).toEqual([
      [1, false, 1, 2],
      [2, true, 0, 2],
    ])
    expect(overview.outside.envVars).toEqual([
      { name: 'WIDGET_TTL', value: '30d', file: '.env.example' },
    ])
    expect(descriptions.get(2)).toBe('Body of 2')
    expect(overview.unchecked).toBeUndefined()

    const note = releaseOverviewNote({
      overview,
      texts: {
        users: 'Widgets can be shared. Totals round per line.',
        notes: '### Features\n\n- Sharing',
      },
      messages: englishReviewMessages,
      images: {
        badge: () => 'https://hk.example/badge/release.svg',
        tagButton: () => 'https://hk.example/badge/tag.svg',
      },
      now: new Date('2026-12-10T00:00:00Z'),
    })
    expect(note.startsWith(RELEASE_MARKER)).toBe(true)
    expect(note).toContain(
      '![Suggested 2.14.0 · 2 MRs · 2 tasks · 1 of 2 reviewed](https://hk.example/badge/release.svg)<br>\n<sub>`develop` → `main` · since v2.13.2 (12 days) · pipeline passed</sub>',
    )
    expect(note).toContain('Minor bump: 1 feature, 1 fix, no breaking changes.')
    expect(note).toContain(
      `[![Create tag v2.14.0](https://hk.example/badge/tag.svg)](${web}/-/tags/new?ref=main&tag_name=v2.14.0) <sup>${"Opens GitLab's new-tag form with the name and the branch main filled in.".replaceAll(' ', '\u00a0')}</sup>`,
    )
    expect(note).toContain('```markdown\n### Features\n\n- Sharing\n```')
    expect(note).toContain(
      `**Features · 1**\n\n- ABC-2 feat: widget | sharing · [!2](${web}/-/merge_requests/2) \`+2 −1\``,
    )
    expect(note).toContain('1 of 2 MRs reviewed by Holtkeeper (!1 not); 1 open finding')
    expect(note).toContain(
      'Touches protected paths, so it cannot be approved automatically: `CODEOWNERS`',
    )
    expect(note).not.toContain('(s)')
    expect(note).toContain('Set `WIDGET_TTL` in production if `30d` is not right')
    expect(note).toContain('<details><summary>Draft release notes</summary>')
    expect(note).toContain(
      '<details><summary>Tasks and merge requests: 1 feature, 1 fix, 0 internal</summary>',
    )
    expect(note).toContain('<details><summary>Changes outside code: 1</summary>')
    expect(note.indexOf('#### Before you merge')).toBeLessThan(
      note.indexOf('<summary>Tasks and merge requests'),
    )
    const linked = releaseOverviewNote({
      overview: {
        ...overview,
        mergeRequests: overview.mergeRequests.map((item) => ({
          ...item,
          reviewed: true,
          openFindings: 0,
        })),
        blockedPaths: [],
        criticalVulnerabilities: 0,
        outside: { ...overview.outside, envVars: [] },
      },
      messages: englishReviewMessages,
      images: {
        badge: () => 'https://hk.example/badge/release.svg',
        tagButton: () => 'https://hk.example/badge/tag.svg',
      },
      mergeRequestUrl: `${web}/-/merge_requests/9`,
      now: new Date('2026-12-10T00:00:00Z'),
    })
    expect(linked).toContain(
      `[![Suggested 2.14.0 · 2 MRs · 2 tasks · all reviewed ✓](https://hk.example/badge/release.svg)](${web}/-/merge_requests/9/commits)<br>`,
    )
    expect(linked).toContain('<details><summary>Before you merge: all checks pass</summary>')
    expect(linked).not.toContain('#### Before you merge')
  })

  test('without texts the notes come from the titles and nothing is said for users', async () => {
    const { overview } = await buildReleaseOverview({
      forge: releaseForge([]),
      repo,
      mr,
      defaultBranch: 'main',
      blocked: [],
    })
    const note = releaseOverviewNote({ overview, messages: englishReviewMessages, now: new Date() })
    expect(note).not.toContain('What changes for users')
    expect(note).toContain('**Suggested 2.14.0')
    expect(note).toContain('Critical vulnerabilities unknown')
    expect(note).toContain('- fix: round totals (ABC-1)')
    expect(overview.tagUrl).toBeUndefined()
  })

  test('releaseTexts asks the fast tier in the language and keeps both parts', async () => {
    const { agent, tasks } = fakeAgent({
      review: [{ users: 'Two. Sentences.', notes: '### Fixes\n\n- x' }],
    })
    const { overview } = await buildReleaseOverview({
      forge: releaseForge([]),
      repo,
      mr,
      defaultBranch: 'main',
      blocked: [],
    })
    const usage = { turns: 0 }
    const texts = await releaseTexts({
      agent,
      overview,
      descriptions: new Map(),
      language: 'German',
      usage,
    })
    expect(texts).toEqual({ users: 'Two. Sentences.', notes: '### Fixes\n\n- x' })
    expect(tasks[0]).toMatchObject({ tier: 'fast', phase: 'release' })
    expect(String(tasks[0]?.system)).toContain('German')
    expect(usage.turns).toBe(2)
  })

  test('upsertMarkedNote edits the earlier overview', async () => {
    const edited: number[] = []
    const posted: string[] = []
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the calls under test
    const forge = {
      listDiscussions: async () => [
        {
          id: 'x',
          resolvable: false,
          resolved: false,
          notes: [
            { id: 5, author: 'bot', body: `${RELEASE_MARKER}\nold`, createdAt: '', system: false },
          ],
        },
      ],
      updateMergeRequestNote: async (_repo: string, _id: number, noteId: number) => {
        edited.push(noteId)
      },
      postMergeRequestNote: async (_repo: string, _id: number, body: string) => {
        posted.push(body)
        return { noteId: 6 }
      },
    } as unknown as GitForge
    expect(await upsertMarkedNote(forge, 'a', 1, 'new', RELEASE_MARKER, 'bot')).toBe(5)
    expect(await upsertMarkedNote(forge, 'a', 1, 'new', RELEASE_MARKER, 'someone')).toBe(6)
    expect(edited).toEqual([5])
    expect(posted).toEqual(['new'])
  })

  test('openFindingsOf counts unresolved finding threads of the bot', async () => {
    expect(await openFindingsOf(releaseForge([]), 'a', 1, 'holtkeeper-bot')).toBe(1)
    expect(await openFindingsOf(releaseForge([]), 'a', 2)).toBe(0)
  })
})

describe('approval notes', () => {
  test('list the rule, conditions and buttons', () => {
    const note = approvalNote({
      rule: 'Release MRs',
      virtual: true,
      conditions: [
        { id: 'release', source: 'develop', target: 'main' },
        { id: 'pipeline' },
        { id: 'reviewed', count: 6, findings: 0 },
        { id: 'rule', reason: 'Only the lockfile changed.' },
      ],
      buttons: [
        {
          label: 'Revoke approval',
          href: 'https://hk.example/act/t',
          image: 'https://hk.example/b.svg',
        },
        { label: 'Edit approval rules', href: 'https://hk.example/rules' },
      ],
      messages: englishReviewMessages,
    })
    expect(note).toContain(
      '✅ **Approved automatically** by the rule “Release MRs” in `APPROVALS.md` (virtual)',
    )
    expect(note).toContain('✓ Release MR: `develop` → `main`<br>\n✓ Pipeline passed<br>')
    expect(note).toContain('✓ All 6 MRs inside were reviewed, 0 open findings')
    expect(note).toContain('✓ Matches the rule: Only the lockfile changed.')
    expect(note).not.toContain('- ✓')
    expect(note).toContain(
      '[![Revoke approval](https://hk.example/b.svg)](https://hk.example/act/t)',
    )
    expect(note).not.toContain('<sub>[Revoke approval]')
    const chipped = approvalNote({
      rule: 'Release MRs',
      virtual: false,
      conditions: [],
      buttons: [],
      messages: englishReviewMessages,
      chip: {
        label: 'Approved automatically',
        href: 'https://hk.example/rules',
        image: 'https://hk.example/badge/chip/en/approved.svg',
      },
    })
    expect(chipped).toContain(
      '[![Approved automatically](https://hk.example/badge/chip/en/approved.svg)](https://hk.example/rules)<br>\nby the rule “Release MRs”',
    )
    expect(
      revokedApprovalNote({
        why: 'push',
        time: '10:00 UTC',
        buttons: [],
        messages: englishReviewMessages,
      }),
    ).toContain('new commits arrived')
    const revoked = revokedApprovalNote({
      why: 'link',
      time: '10:00 UTC',
      buttons: [{ label: 'Edit approval rules', href: 'https://hk.example/rules' }],
      messages: englishReviewMessages,
      chip: {
        label: 'Approval revoked 10:00 UTC',
        href: 'https://hk.example/rules',
        image: 'https://hk.example/badge/chip/en/revoked/1000.svg',
      },
    })
    expect(revoked).toContain(
      '[![Approval revoked 10:00 UTC](https://hk.example/badge/chip/en/revoked/1000.svg)](https://hk.example/rules)&nbsp; **[Edit approval rules](https://hk.example/rules)**',
    )
    expect(approvalBanner({ buttons: [], messages: englishReviewMessages })).toContain(
      'A maintainer can turn on auto-approve',
    )
    const hidden = approvalBannerState({
      state: 'hidden',
      messages: englishReviewMessages,
      chip: {
        label: 'Suggestion hidden',
        href: 'https://hk.example/rules',
        image: 'https://hk.example/badge/chip/en/banner-hidden.svg',
      },
    })
    expect(bannerStateOf(hidden)).toBe('hidden')
    expect(hidden).toContain('banner-hidden.svg')
    expect(bannerStateOf(approvalBanner({ buttons: [], messages: englishReviewMessages }))).toBe(
      undefined,
    )
  })
})

test('lists what it could not read, so auto-approve declines', async () => {
  const forge = releaseForge([])
  const { overview } = await buildReleaseOverview({
    forge: {
      ...forge,
      getMergeRequestDiff: async (repoPath: string, id: number) =>
        id === 50 ? Promise.reject(new Error('down')) : forge.getMergeRequestDiff!(repoPath, id),
      listDiscussions: async () => Promise.reject(new Error('down')),
    },
    repo,
    mr,
    defaultBranch: 'main',
    blocked: ['**/CODEOWNERS'],
  })
  expect(overview.paths).toEqual([])
  expect(overview.unchecked).toEqual(['findings', 'paths'])
})

describe('matchApprovalRules', () => {
  const rules = [
    { heading: 'Dependency updates', text: 'Only versions.', never: false },
    { heading: 'Never', text: 'No payments.', never: true },
  ]
  const input = {
    mergeRequest: { title: 'chore: bump some-lib', description: '' },
    files: [
      { oldPath: 'package.json', newPath: 'package.json', status: 'modified' as const, diff: '+x' },
    ],
    review: { verdict: 'looks-good', summary: 'Fine.', findings: 0 },
  }

  test('approves only a clear match of an allowing rule', async () => {
    const { agent } = fakeAgent({
      review: [
        { decision: 'approve', rule: 'dependency updates', reason: 'Only versions moved.' },
        { decision: 'approve', rule: 'Never', reason: 'x' },
        { decision: 'unsure', reason: 'Cannot tell.' },
      ],
    })
    const usage = { turns: 0 }
    expect(await matchApprovalRules({ agent, rules, ...input, usage })).toEqual({
      approve: true,
      rule: 'Dependency updates',
      reason: 'Only versions moved.',
    })
    expect((await matchApprovalRules({ agent, rules, ...input, usage })).approve).toBe(false)
    expect(await matchApprovalRules({ agent, rules, ...input, usage })).toEqual({
      approve: false,
      reason: 'Cannot tell.',
    })
  })

  test('declines without an allowing rule or when the call fails', async () => {
    const failing = { name: 'x', run: async () => Promise.reject(new Error('down')) }
    const usage = { turns: 0 }
    expect((await matchApprovalRules({ agent: failing, rules, ...input, usage })).reason).toBe(
      'The rule check failed.',
    )
    expect(
      (await matchApprovalRules({ agent: failing, rules: [rules[1]!], ...input, usage })).reason,
    ).toBe('No rule allows approval.')
  })

  test('passes full changed file list and truncated diff to the model when diff exceeds limit', async () => {
    const { agent, tasks } = fakeAgent({
      review: [
        { decision: 'approve', rule: 'Dependency updates', reason: 'Only lockfile changed.' },
      ],
    })
    const files = [
      { ...input.files[0]!, diff: `+${'x'.repeat(35_000)}` },
      {
        oldPath: 'package-lock.json',
        newPath: 'package-lock.json',
        status: 'modified' as const,
        diff: '+y',
      },
    ]
    const usage = { turns: 0 }
    expect(await matchApprovalRules({ agent, rules, ...input, files, usage })).toEqual({
      approve: true,
      rule: 'Dependency updates',
      reason: 'Only lockfile changed.',
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.prompt).toContain('Changed files (2):')
    expect(tasks[0]?.prompt).toContain('- package.json (modified)')
    expect(tasks[0]?.prompt).toContain('- package-lock.json (modified)')
    expect(tasks[0]?.prompt).toContain(
      'Diff (truncated at 30000 characters; 1 remaining file(s) omitted',
    )
  })
})
