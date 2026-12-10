import { beforeEach, describe, expect, test } from 'bun:test'

import type {
  PickerFilesAnswer,
  PickerReposAnswer,
  ReviewDefaultsView,
  ReviewDraftState,
  ReviewProposalList,
  ReviewRulesEffective,
  ReviewRulesPageProblems,
  ReviewRulesPageView,
  ReviewRulesPreview,
} from '@holtkeeper/api'
import { noAuth } from '@holtkeeper/auth-none'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Discussion } from '@holtkeeper/forge'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'
import { actionSecret, dismissFooter } from '../src/review-actions.ts'
import { harvestReviewSignals } from '../src/review-signals.ts'

const files: Record<string, Record<string, string>> = {
  'shapes/circle': {
    'REVIEW.md': '# Review\n\n## Widgets\n\n- Widgets keep their size.\n',
    'AGENTS.md': '# Agents\n\nUse the shared canvas.\n',
    'src/api/REVIEW.md': '- API widgets are versioned.\n',
  },
  'shapes/base': { 'docs/widgets.md': '# Shared widgets\n\n- Prefer round widgets.\n' },
  'colors/red': { 'REVIEW.md': '- Red widgets glow.\n', 'src/palette.ts': 'export {}\n' },
}

let discussions: Discussion[] = []
const resolved: string[] = []
const edited: { noteId: number; body: string }[] = []

const forge = {
  readFile: async (repo: string, path: string) => files[repo]?.[path],
  listFiles: async (repo: string) => {
    if (repo === 'shapes/broken') throw new Error('forge is down')
    return Object.keys(files[repo] ?? {}).map((path) => ({ path, type: 'file' }))
  },
  headCommit: async () => 'abc123',
  fileWebUrl: (repo: string, path: string, ref: string) =>
    `https://forge.test/${repo}/-/blob/${ref}/${path}`,
  getMergeRequest: async (_repo: string, id: number) => ({
    id,
    title: 'Widgets',
    webUrl: `https://forge.test/shapes/circle/-/merge_requests/${id}`,
    headSha: 'abc123',
  }),
  listDiscussions: async () => discussions,
  resolveDiscussion: async (_repo: string, _id: number, discussion: string) =>
    void resolved.push(discussion),
  updateMergeRequestNote: async (_repo: string, _id: number, noteId: number, body: string) =>
    void edited.push({ noteId, body }),
}

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => forge as never } },
  fleet: { work: { include: ['shapes/*', 'colors/*'], exclude: [] } },
})

const auth = headerAuth({
  roles: {
    admin: [{ scope: { all: true }, actions: ['*'] }],
    maintainer: [
      { scope: { repos: ['work:shapes/*'] }, actions: ['repos:read', 'settings:write'] },
    ],
    reader: [{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }],
    guest: [{ scope: { repos: ['work:colors/*'] }, actions: ['repos:read'] }],
  },
})
const as = (role: string) => ({ 'x-forwarded-user': role, 'x-forwarded-groups': role })

let store: Store
const vault = aesVault('v'.repeat(32))
let app: ReturnType<typeof createApp>

const call = async (method: string, path: string, role: string, body?: unknown) =>
  app.request(`/api${path}`, {
    method,
    headers: { ...as(role), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
  const answer = await response
  expect(answer.status).toBe(status)
  return (await answer.json()) as T
}

const repo = 'work:shapes/circle'

const seedProposal = (id: string) =>
  store.reviewRules.putProposal({
    id,
    repo,
    key: id,
    status: 'open',
    origin: 'dismissal',
    text: `Do not flag ${id}`,
    count: 1,
    evidence: [],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
  })

const findingBody = (footer: string) =>
  `**Major** · bug — **Widget size changes**\n\nThe size moved.\n\n${footer}\n\n<!-- holtkeeper:review id=f1 -->`

beforeEach(() => {
  store = memoryStore()
  discussions = []
  resolved.length = 0
  edited.length = 0
  app = createApp({
    config: {
      ...config,
      server: parseConfig({
        server: {
          auth: noAuth(),
          store,
          vaultKey: 'v'.repeat(32),
          publicUrl: 'https://hk.example/',
        },
      }).server,
    },
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [],
    now: () => new Date('2026-12-01T10:00:00.000Z'),
  })
})

const listFleet = (
  paths = ['shapes/circle', 'shapes/base', 'shapes/square', 'colors/red', 'shapes/broken'],
) =>
  store.kv?.set('poll-fleet:work', {
    repos: paths.map((path) => ({ forge: 'work', path })),
    attempts: [],
  })

describe('GET /api/review-rules/page', () => {
  test('computes the page from the repository until the first save', async () => {
    const view = await json<ReviewRulesPageView>(
      call('GET', `/review-rules/page?repo=${repo}`, 'reader'),
    )
    expect(view).toMatchObject({
      repo,
      canManage: false,
      stored: false,
      version: 0,
      text: '@@defaults\n\n@./REVIEW.md\n\n@@image-checks\n',
      defaults: { on: 13, total: 13 },
      suggestions: [],
      warnings: [],
    })
    expect(view.directives.map((item) => [item.line, item.label, item.kind, item.status])).toEqual([
      [1, 'Holtkeeper defaults', 'block', 'ok'],
      [3, 'REVIEW.md', 'review', 'ok'],
      [5, 'Image checks', 'block', 'ok'],
    ])
    expect(view.directives[1]).toMatchObject({
      rules: 1,
      url: 'https://forge.test/shapes/circle/-/blob/HEAD/REVIEW.md',
    })
    const managed = await json<ReviewRulesPageView>(
      call('GET', `/review-rules/page?repo=${repo}`, 'maintainer'),
    )
    expect(managed.canManage).toBe(true)
    expect((await call('GET', '/review-rules/page?repo=work:colors/red', 'reader')).status).toBe(
      403,
    )
  })

  test('effective rules follow the page and add nested REVIEW.md files of touched folders', async () => {
    const effective = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}&files=src/api/a.ts`, 'reader'),
    )
    expect(effective.text).toContain('Widgets keep their size.')
    expect(effective.text).toContain('API widgets are versioned.')
    expect(effective.order.map((source) => [source.label, source.position])).toEqual([
      ['AGENTS.md', 'before'],
      ['Holtkeeper defaults', 'page'],
      ['REVIEW.md', 'page'],
      ['Image checks', 'page'],
      ['src/api/REVIEW.md', 'after'],
    ])
    expect(effective.notes).toHaveLength(3)
  })
})

describe('PUT /api/review-rules/page', () => {
  test('saves the page, keeps links and checks the version', async () => {
    await listFleet()
    await seedProposal('p1')
    const text =
      '@@defaults\n\n# Widgets\n\n- Widgets are round.\n\n@work:shapes/base//docs/widgets.md\n'
    expect(
      (await call('PUT', '/review-rules/page', 'reader', { repo, text, expectedVersion: 0 }))
        .status,
    ).toBe(403)
    const saved = await json<ReviewRulesPageView>(
      call('PUT', '/review-rules/page', 'maintainer', {
        repo,
        text,
        expectedVersion: 0,
        appliedProposalIds: ['p1'],
      }),
    )
    expect(saved).toMatchObject({ stored: true, version: 1, text })
    expect((await store.reviewRules.getProposal('p1'))?.status).toBe('applied')
    expect((await store.reviewRules.links(repo)).map((link) => link.source)).toEqual([
      { repo: 'work:shapes/base', kind: 'file', path: 'docs/widgets.md' },
    ])
    const effective = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'reader'),
    )
    expect(effective.text).toContain('Prefer round widgets.')
    expect(effective.text).toContain('Widgets are round.')
    expect(effective.text).not.toContain('Widgets keep their size.')
    expect(
      (await call('PUT', '/review-rules/page', 'maintainer', { repo, text, expectedVersion: 0 }))
        .status,
    ).toBe(409)
    const history = await json<{ revisions: { kind: string }[] }>(
      call('GET', `/review-rules/history?repo=${repo}`, 'reader'),
    )
    expect(history.revisions.map((revision) => revision.kind)).toEqual(['page'])
    const events = await store.audit.list({ action: 'review-rules.page' })
    expect(events.events[0]?.details).toMatchObject({
      version: 1,
      added: ['work:shapes/base//docs/widgets.md'],
      applied: 1,
    })
    const preview = await json<ReviewRulesPreview>(
      call('GET', `/review-rules/preview?repo=${repo}&line=7`, 'reader'),
    )
    expect(preview).toMatchObject({
      label: 'shapes/base › docs/widgets.md',
      status: 'ok',
      rules: 1,
    })
    const unsaved = await json<ReviewRulesPreview>(
      call(
        'GET',
        `/review-rules/preview?repo=${repo}&include=${encodeURIComponent('@work:shapes/base//docs/widgets.md')}`,
        'reader',
      ),
    )
    expect(unsaved).toMatchObject({ label: 'shapes/base › docs/widgets.md', status: 'ok' })
    expect(
      (
        await call(
          'GET',
          `/review-rules/preview?repo=${repo}&include=${encodeURIComponent('# Widgets')}`,
          'reader',
        )
      ).status,
    ).toBe(404)
  })

  test('a new include of a repository the saver cannot read is refused; readers see it as forbidden', async () => {
    await listFleet()
    const text = '@./REVIEW.md\n\n@work:colors/red//REVIEW.md\n'
    const refused = await json<ReviewRulesPageProblems>(
      call('PUT', '/review-rules/page', 'maintainer', { repo, text, expectedVersion: 0 }),
      400,
    )
    expect(refused.problems).toEqual([{ line: 3, message: 'You cannot read colors/red' }])
    await json(call('PUT', '/review-rules/page', 'admin', { repo, text, expectedVersion: 0 }))
    const hidden = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'reader'),
    )
    expect(hidden.text).not.toContain('Red widgets glow.')
    expect(hidden.order.find((source) => source.label === 'colors/red › REVIEW.md')?.status).toBe(
      'forbidden',
    )
    const shown = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'admin'),
    )
    expect(shown.text).toContain('Red widgets glow.')
    const unknown = await json<ReviewRulesPageProblems>(
      call('PUT', '/review-rules/page', 'admin', {
        repo,
        text: '@work:shapes/nowhere\n',
        expectedVersion: 1,
      }),
      400,
    )
    expect(unknown.problems).toEqual([
      { line: 1, message: 'Holtkeeper does not know shapes/nowhere.' },
    ])
  })
})

describe('pages of repositories that changed', () => {
  test('an include of a repository that left the listing does not block a save', async () => {
    await listFleet()
    const text = '@work:shapes/square//REVIEW.md\n'
    await json(call('PUT', '/review-rules/page', 'maintainer', { repo, text, expectedVersion: 0 }))
    await listFleet(['shapes/circle', 'shapes/base'])
    await json(
      call('PUT', '/review-rules/page', 'maintainer', {
        repo,
        text: `# Widgets\n\n${text}`,
        expectedVersion: 1,
      }),
    )
  })

  test('a computed page whose files cannot be read warns and is not saved', async () => {
    const broken = 'work:shapes/broken'
    const view = await json<ReviewRulesPageView>(
      call('GET', `/review-rules/page?repo=${broken}`, 'maintainer'),
    )
    expect(view.warnings.map((item) => item.message)).toContainEqual(
      expect.stringContaining('could not be read'),
    )
    const refused = await call('PUT', '/review-rules/page', 'maintainer', {
      repo: broken,
      text: '@@defaults\n',
      expectedVersion: 0,
    })
    expect(refused.status).toBe(503)
  })
})

describe('defaults', () => {
  test('turning an item off is stamped and kept at repository scope', async () => {
    const off = await json<ReviewDefaultsView>(
      call('PUT', '/review-rules/defaults', 'maintainer', {
        repo,
        id: 'concurrency',
        on: false,
        reason: 'Single-threaded widgets',
      }),
    )
    expect(off).toMatchObject({ on: 12, total: 13, source: 'repository', canManage: true })
    const item = off.groups
      .flatMap((group) => group.items)
      .find((each) => each.id === 'concurrency')
    expect(item).toMatchObject({ on: false, off: { reason: 'Single-threaded widgets' } })
    const page = await json<ReviewRulesPageView>(
      call('GET', `/review-rules/page?repo=${repo}`, 'reader'),
    )
    expect(page.defaults).toEqual({ on: 12, total: 13 })
    expect(
      (await call('PUT', '/review-rules/defaults', 'maintainer', { repo, id: 'nope', on: false }))
        .status,
    ).toBe(400)
    const all = await json<ReviewDefaultsView>(
      call('PUT', '/review-rules/defaults', 'maintainer', { repo, allOn: true }),
    )
    expect(all.on).toBe(13)
  })
})

describe('picker', () => {
  test('lists readable repositories of the same forge and the files of one', async () => {
    await listFleet()
    await call('GET', `/review-rules/page?repo=${repo}`, 'reader')
    const answer = await json<PickerReposAnswer>(
      call('GET', `/review-rules/picker/repos?repo=${repo}&hasReviewMd=0`, 'reader'),
    )
    expect(answer.total).toBe(4)
    expect(answer.this?.repo).toBe(repo)
    expect(answer.other.map((row) => row.repo)).toEqual([
      'work:shapes/base',
      'work:shapes/broken',
      'work:shapes/square',
    ])
    const matched = await json<PickerReposAnswer>(
      call('GET', `/review-rules/picker/repos?repo=${repo}&hasReviewMd=0&q=bas`, 'reader'),
    )
    expect(matched.other.map((row) => row.repo)).toEqual(['work:shapes/base'])
    const typed = await json<PickerReposAnswer>(
      call('GET', `/review-rules/picker/repos?repo=${repo}&hasReviewMd=0&q=@base/`, 'reader'),
    )
    expect(typed.jump).toBe('work:shapes/base')
    const filesOf = await json<PickerFilesAnswer>(
      call('GET', `/review-rules/picker/files?repo=${repo}&target=work:shapes/base`, 'reader'),
    )
    expect(filesOf.docs).toEqual([
      { path: 'docs/widgets.md', kind: 'doc', directive: '@work:shapes/base//docs/widgets.md' },
    ])
    expect(
      (
        await call(
          'GET',
          `/review-rules/picker/files?repo=${repo}&target=work:colors/red`,
          'reader',
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await call(
          'GET',
          `/review-rules/picker/files?repo=${repo}&target=work:shapes/unlisted`,
          'reader',
        )
      ).status,
    ).toBe(404)
  })

  test('included in counts only repositories the reader can see', async () => {
    await listFleet()
    const include = '@work:shapes/base//docs/widgets.md\n'
    await json(
      call('PUT', '/review-rules/page', 'admin', { repo, text: include, expectedVersion: 0 }),
    )
    await json(
      call('PUT', '/review-rules/page', 'admin', {
        repo: 'work:colors/red',
        text: include,
        expectedVersion: 0,
      }),
    )
    const rowOf = async (role: string) => {
      const answer = await json<PickerReposAnswer>(
        call('GET', `/review-rules/picker/repos?repo=work:shapes/square&hasReviewMd=0`, role),
      )
      return answer.usedByTeam.find((row) => row.repo === 'work:shapes/base')?.includedIn
    }
    expect(await rowOf('admin')).toBe(2)
    expect(await rowOf('reader')).toBe(1)
  })
})

describe('proposals', () => {
  test('listed to readers, decided by maintainers', async () => {
    await seedProposal('p1')
    await seedProposal('p2')
    const listed = await json<ReviewProposalList>(
      call('GET', `/review-rules/proposals?repo=${repo}`, 'reader'),
    )
    expect(listed.proposals.map((proposal) => proposal.id).toSorted()).toEqual(['p1', 'p2'])
    expect(
      (
        await call('POST', '/review-rules/proposals/status', 'reader', {
          repo,
          ids: ['p1'],
          status: 'dropped',
        })
      ).status,
    ).toBe(403)
    expect(
      await json<{ count: number }>(
        call('POST', '/review-rules/proposals/status', 'maintainer', {
          repo,
          ids: ['p1'],
          status: 'dropped',
        }),
      ),
    ).toEqual({ count: 1 })
    expect((await store.reviewRules.getProposal('p1'))?.status).toBe('dropped')
  })

  test('a draft needs an agent', async () => {
    expect(
      (await call('POST', '/review-rules/draft', 'maintainer', { repo, proposalIds: [] })).status,
    ).toBe(409)
    expect(
      await json<ReviewDraftState>(call('GET', `/review-rules/draft?repo=${repo}`, 'maintainer')),
    ).toEqual({ status: 'none' })
  })
})

describe('review links', () => {
  test('dismiss resolves the thread, edits the comment and adds a suggestion once', async () => {
    const secret = await actionSecret({ store, vault })()
    if (!secret) throw new Error('no secret')
    const footer = dismissFooter({
      publicUrl: 'https://hk.example',
      secret,
      repo: { forge: 'work', path: 'shapes/circle' },
      mergeRequest: 7,
      finding: 'f1',
      now: new Date('2026-12-01T09:00:00.000Z'),
    })
    discussions = [
      {
        id: 'd1',
        resolvable: true,
        resolved: false,
        position: { path: 'src/widget.ts', line: 3, side: 'new', headSha: 'abc123' },
        notes: [
          { id: 41, author: 'holtkeeper', body: findingBody(footer), createdAt: '', system: false },
        ],
      },
    ]
    const token = /\/act\/([\w.-]+)\)/.exec(footer)?.[1] ?? ''
    const page = await app.request(`/act/${token}`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<form')
    expect(resolved).toEqual([])

    const form = new FormData()
    form.set('token', token)
    const done = await app.request('http://evil.test/act', { method: 'POST', body: form })
    expect(done.status).toBe(200)
    expect(resolved).toEqual(['d1'])
    expect(edited[0]?.noteId).toBe(41)
    expect(edited[0]?.body).toStartWith('~~Widget size changes~~\n\n')
    expect(edited[0]?.body).not.toContain('The size moved.')
    expect(edited[0]?.body).toContain('Dismissed via link. A suggestion to adjust `REVIEW.md`')
    expect(edited[0]?.body).toContain('<!-- holtkeeper:review id=f1 -->')
    expect(edited[0]?.body).not.toContain('/act/')
    expect(edited[0]?.body).toContain('https://hk.example/badge/suggestions/')
    expect(edited[0]?.body).not.toContain('evil.test')
    const [proposal] = await store.reviewRules.proposals({ repo })
    expect(proposal).toMatchObject({
      origin: 'dismissal',
      text: 'Do not flag in bug findings: Widget size changes',
      evidence: [
        {
          mergeRequest: 7,
          path: 'src/widget.ts',
          noteUrl: 'https://forge.test/shapes/circle/-/merge_requests/7#note_41',
        },
      ],
    })

    const again = new FormData()
    again.set('token', token)
    await app.request('/act', { method: 'POST', body: again })
    expect(resolved).toEqual(['d1'])

    const badgeUrl = /\/badge\/suggestions\/([\w.-]+\.svg)/.exec(edited[0]?.body ?? '')?.[0] ?? ''
    const badge = await app.request(badgeUrl)
    expect(badge.status).toBe(200)
    expect(badge.headers.get('cache-control')).toContain('no-cache')
    expect(await badge.text()).toContain('1 waiting')
    expect((await app.request('/badge/suggestions/nope.svg')).status).toBe(404)
    expect((await app.request('/badge/dismiss.svg')).headers.get('content-type')).toContain('svg')
  })

  test('a forged token does nothing', async () => {
    const form = new FormData()
    form.set('token', 'abc.def')
    expect((await app.request('/act', { method: 'POST', body: form })).status).toBe(400)
  })
})

describe('harvestReviewSignals', () => {
  test('a down-voted finding on unchanged lines becomes a suggestion once', async () => {
    await store.analyses.add({
      repo: { forge: 'work', path: 'shapes/circle' },
      kind: 'review',
      ref: '!7',
      createdAt: '2026-12-01T08:00:00.000Z',
      data: {},
    })
    const body =
      '**Major** · bug — **Widget size changes**\n\nThe size moved.\n\n<!-- holtkeeper:review id=f1 -->'
    const thread: Discussion = {
      id: 'd1',
      resolvable: true,
      resolved: false,
      notes: [{ id: 41, author: 'holtkeeper', body, createdAt: '', system: false }],
    }
    const harvestForge = {
      listDiscussions: async () => [thread],
      listNoteReactions: async () => [{ name: 'thumbsdown', user: 'dev-one' }],
    }
    const deps = { store, now: () => new Date('2026-12-02T10:00:00.000Z') }
    const target = { forge: 'work', path: 'shapes/circle' }
    expect(
      await harvestReviewSignals(deps, harvestForge as never, target, 7, { state: 'merged' }),
    ).toBe(1)
    await harvestReviewSignals(deps, harvestForge as never, target, 7, { state: 'merged' })
    const proposals = await store.reviewRules.proposals({ repo })
    expect(proposals).toHaveLength(1)
    expect(proposals[0]).toMatchObject({ origin: 'downvote', count: 1, category: 'bug' })
    const [signal] = await store.reviewSignals.reactions({ repo })
    expect(signal).toMatchObject({ down: 1, category: 'bug' })
  })
})
