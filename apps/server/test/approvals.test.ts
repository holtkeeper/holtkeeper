import { beforeEach, describe, expect, test } from 'bun:test'

import type { Agent, AgentTask } from '@holtkeeper/agent'
import type { ApprovalsView } from '@holtkeeper/api'
import { defaultApprovalsConfig } from '@holtkeeper/approvals'
import { noAuth } from '@holtkeeper/auth-none'
import { testAuth as headerAuth } from '@holtkeeper/auth/testing'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Discussion } from '@holtkeeper/forge'
import { type ReleaseOverview, type ReviewData, englishReviewMessages } from '@holtkeeper/review'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import { createApp } from '../src/app.ts'
import {
  autoApproveFor,
  checkMergeRequestApproval,
  revokeApproval,
  syncApprovalBanners,
} from '../src/auto-approve.ts'

let realFile: string | undefined
let readFails = false
let discussions: Discussion[] = []
let changed = ['src/widget.ts']
const approved: string[] = []
const unapproved: number[] = []
const notes: string[] = []

const forge = {
  readFile: async (_repo: string, path: string) => {
    if (readFails) throw new Error('forge down')
    return path === 'APPROVALS.md' ? realFile : undefined
  },
  getMergeRequest: async (_repo: string, id: number) => ({
    id,
    title: 'Release',
    description: '',
    author: 'alice',
    webUrl: `https://forge.test/shapes/circle/-/merge_requests/${id}`,
    headSha: 'h1',
  }),
  getMergeRequestDiff: async () => ({
    refs: { baseSha: 'b', startSha: 'b', headSha: 'h1' },
    files: changed.map((path) => ({
      oldPath: path,
      newPath: path,
      status: 'modified',
      diff: '+x',
    })),
  }),
  listDiscussions: async (_repo: string, id: number) =>
    discussions.filter((discussion) => discussion.id.endsWith(`@${id}`)),
  postMergeRequestNote: async (_repo: string, id: number, body: string) => {
    notes.push(body)
    discussions = [
      ...discussions,
      {
        id: `n${notes.length}@${id}`,
        resolvable: false,
        resolved: false,
        notes: [{ id: notes.length, author: 'hk-bot', body, createdAt: '', system: false }],
      },
    ]
    return { noteId: notes.length }
  },
  updateMergeRequestNote: async (_repo: string, _id: number, noteId: number, body: string) => {
    notes.push(body)
    for (const discussion of discussions)
      for (const note of discussion.notes) if (note.id === noteId) note.body = body
  },
  approveMergeRequest: async (_repo: string, id: number, options?: { sha?: string }) =>
    void approved.push(`${id}@${options?.sha}`),
  unapproveMergeRequest: async (_repo: string, id: number) => void unapproved.push(id),
}

const config = parseConfig({
  forges: { work: { kind: 'fake', url: 'https://forge.test', create: () => forge as never } },
  fleet: { work: { include: ['shapes/*'], exclude: [] } },
  jobs: { botUsernames: { work: 'hk-bot' } },
})
const auth = headerAuth({
  roles: {
    maintainer: [
      { scope: { repos: ['work:shapes/*'] }, actions: ['repos:read', 'settings:write'] },
    ],
    reader: [{ scope: { repos: ['work:shapes/*'] }, actions: ['repos:read'] }],
  },
})
const as = (role: string) => ({ 'x-forwarded-user': role, 'x-forwarded-groups': role })
const repo = 'work:shapes/circle'
const ref = { forge: 'work', path: 'shapes/circle' }
const vault = aesVault('v'.repeat(32))
const now = () => new Date('2026-12-09T10:00:00.000Z')

let store: Store
let app: ReturnType<typeof createApp>
let deps: Parameters<typeof autoApproveFor>[0]

const call = async (method: string, path: string, role: string, body?: unknown) =>
  app.request(`/api${path}`, {
    method,
    headers: { ...as(role), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

const overview = (patch: Partial<ReleaseOverview> = {}): ReleaseOverview => ({
  source: 'develop',
  target: 'main',
  version: '1.3.0',
  tag: 'v1.3.0',
  bump: 'minor',
  counts: { features: 1, fixes: 0, internal: 0, breaking: 0 },
  pipeline: 'success',
  mergeRequests: [
    {
      id: 3,
      title: 'feat: round widgets',
      webUrl: 'https://forge.test/shapes/circle/-/merge_requests/3',
      group: 'features',
      breaking: false,
      tickets: ['ABC-3'],
      reviewed: true,
      openFindings: 0,
    },
  ],
  commitsCapped: false,
  criticalVulnerabilities: 0,
  outside: { dependencies: [], envVars: [], migrations: [] },
  blockedPaths: [],
  paths: ['src/widget.ts'],
  ...patch,
})

const mergeRequest = {
  id: 9,
  title: 'Release',
  description: '',
  sourceBranch: 'develop',
  targetBranch: 'main',
  state: 'open' as const,
  draft: false,
  labels: [],
  author: 'dev',
  webUrl: 'https://forge.test/shapes/circle/-/merge_requests/9',
  headSha: 'h1',
}

const releaseInput = (patch: Partial<ReleaseOverview> = {}) => ({
  kind: 'release' as const,
  overview: overview(patch),
  repo: ref,
  mergeRequest,
  messages: englishReviewMessages,
  usage: { turns: 0 },
})

const saveConfig = async (patch: (value: ReturnType<typeof defaultApprovalsConfig>) => void) => {
  const value = defaultApprovalsConfig()
  patch(value)
  return call('PUT', '/approvals', 'maintainer', { repo, config: value })
}

beforeEach(() => {
  store = memoryStore()
  realFile = undefined
  readFails = false
  discussions = []
  changed = ['src/widget.ts']
  approved.length = 0
  unapproved.length = 0
  notes.length = 0
  const server = parseConfig({
    server: { auth: noAuth(), store, vaultKey: 'v'.repeat(32), publicUrl: 'https://hk.example/' },
  }).server
  app = createApp({
    config: { ...config, server },
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [],
    now,
  })
  let tick = 0
  deps = {
    config: { ...config, server },
    store,
    vault,
    now: () => new Date(now().getTime() + tick++ * 1000),
    analyses: [],
  }
})

describe('/api/approvals', () => {
  test('readers see the defaults read-only; only maintainers save, and saving is audited', async () => {
    const view = (await (
      await call('GET', `/approvals?repo=${repo}`, 'reader')
    ).json()) as ApprovalsView
    expect(view).toMatchObject({ canManage: false, source: 'none', bannerHidden: false })
    expect(view.config.blocked).toContain('.gitlab-ci.yml')
    expect(view.templates.map((template) => template.id)).toEqual([
      'small',
      'dependencies',
      'docs',
      'translations',
    ])
    expect((await call('PUT', '/approvals', 'reader', { repo, config: view.config })).status).toBe(
      403,
    )
    expect((await call('PUT', '/approvals/banner', 'reader', { repo, hidden: true })).status).toBe(
      403,
    )

    expect((await saveConfig((value) => void (value.release.enabled = true))).status).toBe(200)
    const saved = (await (
      await call('GET', `/approvals?repo=${repo}`, 'maintainer')
    ).json()) as ApprovalsView
    expect(saved).toMatchObject({ canManage: true, source: 'virtual', virtual: { version: 1 } })
    expect(saved.config.release.enabled).toBe(true)
    expect(
      (
        await call('PUT', '/approvals', 'maintainer', {
          repo,
          config: saved.config,
          expectedVersion: 0,
        })
      ).status,
    ).toBe(409)
    expect(
      (await call('PUT', '/approvals/banner', 'maintainer', { repo, hidden: true })).status,
    ).toBe(200)
    const events = await store.audit.list({ action: 'approvals' })
    expect(events.events.map((event) => event.action).toSorted()).toEqual([
      'approvals.banner',
      'approvals.update',
    ])
  })

  test('refuses rules that would be ignored while the switch is on', async () => {
    const refused = await saveConfig((value) => {
      value.rules = { enabled: true, text: 'Approve widget changes.' }
    })
    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain('has no ## heading')
    expect(await store.approvals.getFile(repo)).toBeUndefined()
    const off = await saveConfig((value) => {
      value.rules = { enabled: false, text: 'Approve widget changes.' }
    })
    expect(off.status).toBe(200)
  })

  test('a real APPROVALS.md at the repository root wins over the virtual one', async () => {
    await saveConfig((value) => void (value.release.enabled = true))
    realFile = '---\nrelease: off\nrules: on\n---\n\n## Docs only\nOnly Markdown.\n'
    await store.kv?.delete('approvals:repo-file:work:shapes/circle')
    const view = (await (
      await call('GET', `/approvals?repo=${repo}`, 'reader')
    ).json()) as ApprovalsView
    expect(view.source).toBe('repo')
    expect(view.config.release.enabled).toBe(false)
    expect(view.config.rules.enabled).toBe(true)
  })
})

const banners = () => discussions.flatMap((discussion) => discussion.notes).map((note) => note.body)

describe('auto-approve', () => {
  test('an unconfigured repository gets the banner once and a would-approve decision', async () => {
    await autoApproveFor(deps)(releaseInput())
    await autoApproveFor(deps)(releaseInput())
    expect(notes.filter((note) => note.includes('A maintainer can turn on'))).toHaveLength(2)
    expect(discussions).toHaveLength(1)
    expect(notes.at(-1)).toContain('/badge/card/en/auto-approve.svg)](https://hk.example/repos/')
    expect(notes.at(-1)).toContain('Set up auto-approve](https://hk.example/badge/card/')
    expect(notes.at(-1)).not.toContain('set-up-auto-approve.svg')
    expect(notes.at(-1)).toContain('/badge/button/hide-banner.svg)](https://hk.example/act/')
    expect(approved).toEqual([])
    const decisions = await store.approvals.decisions({ repo })
    expect(decisions[0]).toMatchObject({ outcome: 'would-approve', kind: 'release' })
  })

  test('hiding the banner or saving APPROVALS.md edits it on every release MR that shows it', async () => {
    await autoApproveFor(deps)(releaseInput())
    await autoApproveFor(deps)({ ...releaseInput(), mergeRequest: { ...mergeRequest, id: 12 } })
    expect(banners()).toHaveLength(2)
    expect(await syncApprovalBanners(deps, ref, 'hidden', 9)).toBe(false)
    for (const body of banners()) {
      expect(body).toContain('/badge/chip/en/banner-hidden.svg')
      expect(body).toContain('/badge/button/set-up-auto-approve.svg')
    }
    expect(await syncApprovalBanners(deps, ref, 'hidden', 9)).toBe(true)
    await autoApproveFor(deps)(releaseInput())
    expect(banners().every((body) => body.includes('banner-hidden.svg'))).toBe(true)
    await syncApprovalBanners(deps, ref, 'set-up')
    for (const body of banners()) {
      expect(body).toContain('/badge/chip/en/auto-approve-on.svg')
      expect(body).toContain('/badge/button/edit-approval-rules.svg')
    }
    await syncApprovalBanners(deps, ref, 'hidden')
    expect(banners().every((body) => body.includes('auto-approve-on.svg'))).toBe(true)
  })

  test('approves a clean release at its head, lists the conditions and revokes on a push', async () => {
    await saveConfig((value) => void (value.release.enabled = true))
    await autoApproveFor(deps)(releaseInput())
    expect(approved).toEqual(['9@h1'])
    const note = notes.at(-1) ?? ''
    expect(note).toContain(
      '[![Approved automatically](https://hk.example/badge/chip/en/approved.svg)](https://hk.example/repos/work/shapes/circle?tab=auto-approve)<br>\nby the rule',
    )
    expect(note).toContain(
      '[`APPROVALS.md`](https://hk.example/repos/work/shapes/circle?tab=auto-approve) (virtual)',
    )
    expect(note).toContain('✓ The MR inside was reviewed, 0 open findings')
    expect(note).toContain('https://hk.example/act/')
    expect(note).not.toContain('A maintainer can turn on')

    expect(await revokeApproval(deps, ref, 9, 'push', { head: 'h1' })).toBe(false)
    expect(await revokeApproval(deps, ref, 9, 'push', { head: 'h2' })).toBe(true)
    expect(unapproved).toEqual([9])
    expect(notes.at(-1)).toContain('new commits arrived')
    expect(notes.at(-1)).toMatch(/\/badge\/chip\/en\/revoked\/\d{4}\.svg/)
    const [last] = await store.approvals.decisions({ repo, mergeRequest: 9 })
    expect(last).toMatchObject({ outcome: 'revoked', head: 'h1' })
    const audit = await store.audit.list({ action: 'approvals' })
    expect(audit.events.map((event) => event.action).toSorted()).toEqual([
      'approvals.approve',
      'approvals.revoke',
      'approvals.update',
    ])
  })

  test('hard guards and failed conditions decline', async () => {
    await saveConfig((value) => void (value.release.enabled = true))
    await autoApproveFor(deps)({
      ...releaseInput({ paths: ['.gitlab-ci.yml'] }),
    })
    await autoApproveFor(deps)({
      ...releaseInput(),
      mergeRequest: { ...mergeRequest, id: 10, author: 'hk-bot' },
    })
    await autoApproveFor(deps)({
      ...releaseInput({ pipeline: 'failed' }),
      mergeRequest: { ...mergeRequest, id: 11 },
    })
    expect(approved).toEqual([])
    const decisions = await store.approvals.decisions({ repo })
    expect(decisions.map((decision) => [decision.mergeRequest, decision.outcome])).toEqual(
      expect.arrayContaining([
        [9, 'declined'],
        [10, 'declined'],
        [11, 'declined'],
      ]),
    )
    expect(decisions.find((decision) => decision.mergeRequest === 11)?.reason).toContain('pipeline')
  })

  test('posts a waiting status note while pipeline runs and edits it into the approval note once it passes', async () => {
    await saveConfig((value) => {
      value.release.enabled = true
      value.release.conditions = ['pipeline']
    })
    await autoApproveFor(deps)(releaseInput({ pipeline: 'running' }))
    expect(approved).toEqual([])
    expect(discussions).toHaveLength(1)
    expect(notes.at(-1)).toContain('<!-- holtkeeper:approval -->')
    expect(notes.at(-1)).toContain('Auto-approve is waiting')
    expect(notes.at(-1)).toContain('⏳ Pipeline has not finished yet')

    await autoApproveFor(deps)(releaseInput({ pipeline: 'success' }))
    expect(approved).toEqual(['9@h1'])
    expect(discussions).toHaveLength(1)
    expect(discussions[0]?.notes[0]?.body).toContain('Approved automatically')
    expect(discussions[0]?.notes[0]?.body).not.toContain('Auto-approve is waiting')
  })

  test('posts a blocked status note when checks fail, and posts nothing when release auto-approve is off', async () => {
    await saveConfig((value) => {
      value.release.enabled = true
      value.release.conditions = ['pipeline', 'findings']
    })
    await autoApproveFor(deps)(
      releaseInput({
        pipeline: 'success',
        mergeRequests: [
          {
            id: 3,
            title: 'feat: round widgets',
            webUrl: 'https://forge.test/shapes/circle/-/merge_requests/3',
            group: 'features',
            breaking: false,
            tickets: ['ABC-3'],
            reviewed: true,
            openFindings: 2,
          },
        ],
      }),
    )
    expect(discussions).toHaveLength(1)
    expect(notes.at(-1)).toContain('⛔ **Not approved automatically**')
    expect(notes.at(-1)).toContain('✗ 2 open findings in the MRs inside')

    discussions = []
    notes.length = 0
    await saveConfig((value) => {
      value.release.enabled = false
    })
    await autoApproveFor(deps)(releaseInput({ pipeline: 'failed' }))
    expect(discussions).toEqual([])
    expect(notes).toEqual([])
  })

  test('declines a release that changes APPROVALS.md or could not be checked in full', async () => {
    await saveConfig((value) => {
      value.release.enabled = true
      value.release.conditions = ['findings']
    })
    await autoApproveFor(deps)(releaseInput({ paths: ['APPROVALS.md'] }))
    await autoApproveFor(deps)({
      ...releaseInput({ unchecked: ['findings'] }),
      mergeRequest: { ...mergeRequest, id: 10 },
    })
    expect(approved).toEqual([])
    const decisions = await store.approvals.decisions({ repo })
    expect(Object.fromEntries(decisions.map((each) => [each.mergeRequest, each.reason]))).toEqual({
      9: 'It changes APPROVALS.md, which auto-approve never approves.',
      10: 'Could not check: findings.',
    })
  })

  test('unticked release conditions do not block release auto-approve, while APPROVALS.md still does', async () => {
    await saveConfig((value) => {
      value.release.enabled = true
      value.release.conditions = ['pipeline']
    })
    await autoApproveFor(deps)(
      releaseInput({
        paths: ['.gitlab-ci.yml'],
        unchecked: ['findings'],
        mergeRequests: [
          {
            id: 3,
            title: 'feat: round widgets',
            webUrl: 'https://forge.test/shapes/circle/-/merge_requests/3',
            group: 'features',
            breaking: false,
            tickets: ['ABC-3'],
            reviewed: false,
            openFindings: 2,
          },
        ],
      }),
    )
    expect(approved).toEqual(['9@h1'])

    await autoApproveFor(deps)({
      ...releaseInput({ paths: ['APPROVALS.md'] }),
      mergeRequest: { ...mergeRequest, id: 10 },
    })
    expect(approved).toEqual(['9@h1'])
    const decisions = await store.approvals.decisions({ repo, mergeRequest: 10 })
    expect(decisions[0]).toMatchObject({
      outcome: 'declined',
      reason: 'It changes APPROVALS.md, which auto-approve never approves.',
    })
  })

  test('decides nothing while the repository APPROVALS.md cannot be read', async () => {
    await saveConfig((value) => void (value.release.enabled = true))
    readFails = true
    await autoApproveFor(deps)(releaseInput())
    expect(approved).toEqual([])
    expect(await store.approvals.decisions({ repo })).toEqual([])
  })

  test('a revoke link issued for an earlier approval leaves a newer one alone', async () => {
    await saveConfig((value) => void (value.release.enabled = true))
    await autoApproveFor(deps)(releaseInput())
    const issuedAt = deps.now().getTime()
    expect(await revokeApproval(deps, ref, 9, 'push', { head: 'h2' })).toBe(true)
    await autoApproveFor(deps)({
      ...releaseInput(),
      mergeRequest: { ...mergeRequest, headSha: 'h2' },
    })
    expect(approved).toEqual(['9@h1', '9@h2'])
    expect(await revokeApproval(deps, ref, 9, 'link', { approvedBy: issuedAt })).toBe(false)
    expect(await revokeApproval(deps, ref, 9, 'link', { approvedBy: deps.now().getTime() })).toBe(
      true,
    )
  })

  test('rules approve reviewed merge requests only on a clear AI match', async () => {
    await saveConfig((value) => {
      value.rules.enabled = true
      value.rules.text = '## Docs only\nOnly Markdown.\n'
    })
    changed = ['docs/widgets.md']
    const answers = [
      { decision: 'approve', rule: 'Docs only', reason: 'Only docs changed.' },
      { decision: 'unsure', reason: 'Hard to tell.' },
    ]
    const agent: Agent = {
      name: 'fake',
      run: async <Output>(task: AgentTask<Output>) => ({
        text: task.prompt ? '' : '-',
        output: answers.shift() as Output,
        turns: 1,
        costUsd: 0,
        model: 'fake',
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    }
    const reviewInput = (id: number) => ({
      kind: 'review' as const,
      data: { verdict: 'looks-good', summary: 'Fine.' } as ReviewData,
      repo: ref,
      mergeRequest: { ...mergeRequest, id, title: 'docs: widgets' },
      messages: englishReviewMessages,
      agent,
      usage: { turns: 0 },
    })
    await autoApproveFor(deps)(reviewInput(20))
    await autoApproveFor(deps)(reviewInput(21))
    await autoApproveFor(deps)({
      ...reviewInput(22),
      data: { verdict: 'needs-changes', summary: 'Fix it.' } as ReviewData,
    })
    expect(approved).toEqual(['20@h1'])
    const [unclean] = await store.approvals.decisions({ repo, mergeRequest: 22 })
    expect(unclean).toMatchObject({
      outcome: 'declined',
      reason: 'The review did not come back clean.',
    })
    expect(notes.at(-1)).toContain('Matches the rule: Only docs changed.')
    const [declined] = await store.approvals.decisions({ repo, mergeRequest: 21 })
    expect(declined).toMatchObject({ outcome: 'declined', reason: 'Hard to tell.' })
  })

  test('records why when the rules are on but the file has none', async () => {
    realFile = '---\nrules: on\n---\n\nApprove widget changes.\n'
    await store.kv?.delete('approvals:repo-file:work:shapes/circle')
    await autoApproveFor(deps)({
      kind: 'review',
      data: { verdict: 'looks-good', summary: 'Fine.' } as ReviewData,
      repo: ref,
      mergeRequest: { ...mergeRequest, id: 23 },
      messages: englishReviewMessages,
      usage: { turns: 0 },
    })
    expect(approved).toEqual([])
    const [decision] = await store.approvals.decisions({ repo, mergeRequest: 23 })
    expect(decision?.outcome).toBe('declined')
    expect(decision?.reason).toContain('No rules found in APPROVALS.md.')
  })

  test('quiet repositories get no banner when unconfigured, but post status and approve when release is on', async () => {
    await store.settings.put({
      id: 'quiet',
      key: 'mergeRequests.review',
      scope: { all: true },
      value: { mode: 'requested', offer: false },
      secret: false,
      updatedAt: '2026-12-09T09:00:00.000Z',
    })
    await autoApproveFor(deps)(releaseInput())
    expect(notes.some((note) => note.includes('A maintainer can turn on'))).toBe(false)
    expect(approved).toEqual([])

    await saveConfig((value) => {
      value.release.enabled = true
      value.release.conditions = ['pipeline']
    })
    await autoApproveFor(deps)(releaseInput({ pipeline: 'running' }))
    expect(notes.at(-1)).toContain('Auto-approve is waiting')
    await autoApproveFor(deps)(releaseInput({ pipeline: 'success' }))
    expect(approved).toEqual(['9@h1'])
  })

  test('approveAll approves immediately without AI, clean review, or blocked-path checks', async () => {
    await saveConfig((value) => {
      value.rules.enabled = true
      value.rules.approveAll = true
      value.rules.text = ''
    })
    changed = ['.gitlab-ci.yml']
    const result = await checkMergeRequestApproval(deps, ref, 30, { onlyApproveAll: true })
    expect(result.status).toBe('approved')
    expect(approved).toEqual(['30@h1'])

    const second = await checkMergeRequestApproval(deps, ref, 30)
    expect(second.status).toBe('already-approved')
    expect(approved).toEqual(['30@h1'])
  })

  test('checkMergeRequestApproval approves after findings are resolved when rules match', async () => {
    await saveConfig((value) => {
      value.rules.enabled = true
      value.rules.text = '## Docs only\nOnly Markdown.\n'
    })
    changed = ['docs/widgets.md']
    const agent: Agent = {
      name: 'fake',
      run: async <Output>(task: AgentTask<Output>) => ({
        text: task.prompt ? '' : '-',
        output: { decision: 'approve', rule: 'Docs only', reason: 'Only docs changed.' } as Output,
        turns: 1,
        costUsd: 0,
        model: 'fake',
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    }
    deps.automaticAgentFor = async () => agent
    const result = await checkMergeRequestApproval(deps, ref, 31)
    expect(result).toMatchObject({ status: 'approved', rule: 'Docs only' })
    expect(approved).toEqual(['31@h1'])
  })
})
