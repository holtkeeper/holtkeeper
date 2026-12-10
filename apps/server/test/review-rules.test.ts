import { beforeEach, describe, expect, test } from 'bun:test'

import type {
  ReviewDraftState,
  ReviewProposalList,
  ReviewRulesBulkLinkResult,
  ReviewRulesEffective,
  ReviewRulesView,
} from '@holtkeeper/api'
import { noAuth } from '@holtkeeper/auth-none'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Discussion } from '@holtkeeper/forge'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store, VirtualReviewFile } from '@holtkeeper/store'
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
  listFiles: async (repo: string) =>
    Object.keys(files[repo] ?? {}).map((path) => ({ path, type: 'file' })),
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

describe('GET /api/review-rules', () => {
  test('shows the real REVIEW.md, nested and context files and who may manage them', async () => {
    const view = await json<ReviewRulesView>(call('GET', `/review-rules?repo=${repo}`, 'reader'))
    expect(view).toMatchObject({
      repo,
      canManage: false,
      reviewMd: 'repo',
      useVirtual: false,
      realFile: {
        path: 'REVIEW.md',
        url: 'https://forge.test/shapes/circle/-/blob/HEAD/REVIEW.md',
      },
      nested: [{ path: 'src/api/REVIEW.md' }],
      context: [{ path: 'AGENTS.md' }],
      links: [],
      openProposals: 0,
      assetsInherited: true,
    })
    expect(view.assets.enabled).toBe(true)
    const managed = await json<ReviewRulesView>(
      call('GET', `/review-rules?repo=${repo}`, 'maintainer'),
    )
    expect(managed.canManage).toBe(true)
    expect((await call('GET', '/review-rules?repo=work:colors/red', 'reader')).status).toBe(403)
  })

  test('effective rules are what the bot gets for the changed files', async () => {
    const effective = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}&files=src/api/a.ts`, 'reader'),
    )
    expect(effective.reviewMd).toBe('repo')
    expect(effective.text).toContain('Widgets keep their size.')
    expect(effective.text).toContain('API widgets are versioned.')
    expect(effective.sources.map((source) => source.label)).toContain('src/api/REVIEW.md')
  })
})

describe('virtual REVIEW.md', () => {
  test('writing needs settings:write, checks the version and switching seeds from the repository', async () => {
    expect(
      (await call('PUT', '/review-rules/virtual', 'reader', { repo, text: '- x' })).status,
    ).toBe(403)
    const seeded = await json<VirtualReviewFile>(
      call('PUT', '/review-rules/mode', 'maintainer', {
        repo,
        useVirtual: true,
        seedFromRepo: true,
      }),
    )
    expect(seeded).toMatchObject({ useVirtual: true, version: 1 })
    expect(seeded.text).toContain('Widgets keep their size.')
    const written = await json<VirtualReviewFile>(
      call('PUT', '/review-rules/virtual', 'maintainer', {
        repo,
        text: '- Widgets are round.',
        expectedVersion: 1,
      }),
    )
    expect(written).toMatchObject({ useVirtual: true, version: 2 })
    expect(
      (
        await call('PUT', '/review-rules/virtual', 'maintainer', {
          repo,
          text: '- stale',
          expectedVersion: 1,
        })
      ).status,
    ).toBe(409)
    const effective = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'reader'),
    )
    expect(effective.reviewMd).toBe('virtual')
    expect(effective.text).toContain('Widgets are round.')
    const history = await json<{ revisions: unknown[] }>(
      call('GET', `/review-rules/history?repo=${repo}`, 'reader'),
    )
    expect(history.revisions).toHaveLength(2)
    const events = await store.audit.list({ action: 'review-rules' })
    expect(events.events.map((event) => event.action).toSorted()).toEqual([
      'review-rules.mode',
      'review-rules.virtual.update',
    ])
  })
})

describe('links', () => {
  test('a linked file of another repository is read with the rules; bulk skips what the caller may not manage', async () => {
    const source = { repo: 'work:shapes/base', kind: 'file', path: 'docs/widgets.md' }
    const link = await json<{ id: string }>(
      call('POST', '/review-rules/links', 'maintainer', { repo, source }),
      201,
    )
    const effective = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'reader'),
    )
    expect(effective.text).toContain('Prefer round widgets.')
    const view = await json<ReviewRulesView>(call('GET', `/review-rules?repo=${repo}`, 'reader'))
    expect(view.links).toMatchObject([{ id: link.id, status: 'ok' }])

    const bulk = await json<ReviewRulesBulkLinkResult>(
      call('POST', '/review-rules/links/bulk', 'maintainer', {
        source,
        repos: ['work:shapes/square', 'work:colors/red', 'work:shapes/base'],
      }),
    )
    expect(bulk.linked.map((item) => item.repo)).toEqual(['work:shapes/square'])
    expect(bulk.skipped.map((item) => item.repo)).toEqual(['work:colors/red', 'work:shapes/base'])

    expect(
      (await call('DELETE', `/review-rules/links/${link.id}?repo=${repo}`, 'maintainer')).status,
    ).toBe(204)
    expect(await store.reviewRules.links(repo)).toEqual([])
  })

  test('linking needs settings:write on the source; effective rules hide sources the reader cannot read', async () => {
    const source = { repo: 'work:colors/red', kind: 'file', path: 'src/palette.ts' }
    const headers = { ...as('maintainer'), 'x-forwarded-groups': 'maintainer,guest' }
    const linkAs = (path: string, body: unknown) =>
      app.request(`/api${path}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    expect((await linkAs('/review-rules/links', { repo, source })).status).toBe(403)
    expect((await linkAs('/review-rules/links/bulk', { source, repos: [repo] })).status).toBe(403)
    expect(await store.reviewRules.links(repo)).toEqual([])

    await json(
      call('POST', '/review-rules/links', 'admin', {
        repo,
        source: { repo: 'work:colors/red', kind: 'file', path: 'REVIEW.md' },
      }),
      201,
    )
    const hidden = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'reader'),
    )
    expect(hidden.text).not.toContain('Red widgets glow.')
    const shown = await json<ReviewRulesEffective>(
      call('GET', `/review-rules/effective?repo=${repo}`, 'admin'),
    )
    expect(shown.text).toContain('Red widgets glow.')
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

  test('apply writes a virtual REVIEW.md and marks suggestions applied; a real file is refused', async () => {
    await seedProposal('p1')
    expect(
      (
        await call('POST', '/review-rules/apply', 'maintainer', {
          repo,
          text: '- new',
          proposalIds: ['p1'],
        })
      ).status,
    ).toBe(409)
    await call('PUT', '/review-rules/mode', 'maintainer', { repo, useVirtual: true })
    const file = await json<VirtualReviewFile>(
      call('POST', '/review-rules/apply', 'maintainer', {
        repo,
        text: '- Do not flag p1.',
        proposalIds: ['p1'],
        baseVersion: 1,
      }),
    )
    expect(file).toMatchObject({ text: '- Do not flag p1.', version: 2 })
    expect((await store.reviewRules.getProposal('p1'))?.status).toBe('applied')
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
