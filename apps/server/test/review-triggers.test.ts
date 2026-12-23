import { beforeEach, describe, expect, test } from 'bun:test'

import type { AuthProvider } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { GitForge } from '@holtkeeper/forge'
import { DEFAULT_MESSAGE_SETTINGS, kvMessageStore, sourceHash, termsOf } from '@holtkeeper/messages'
import {
  REVIEW_OFF_MARKER,
  englishReviewMessages as messages,
  reviewMessageCatalog,
} from '@holtkeeper/review'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { mcpTokens } from '../src/api-surface/tokens.ts'
import { createApp } from '../src/app.ts'
import type { JobAnalyzerInfo, ServerDeps } from '../src/context.ts'
import {
  cardToken,
  introButtonsFor,
  reviewBadgeUrl,
  signingSecretOf,
} from '../src/review-actions.ts'
import {
  REQUEST_CAP,
  cancelReview,
  noteReviewEnded,
  noteReviewProgress,
  requestReview,
} from '../src/review-gate.ts'
import { isBotAuthor, mcpPromoUrl, reviewIntroFor } from '../src/review-intro.ts'
import { reviewCancelReason, reviewModeFor } from '../src/review-mode.ts'

const HEAD = 'c'.repeat(40)

let store: Store
let posted: { noteId: number; body: string }[]
let edited: { noteId: number; body: string }[]
let failingEdits: number
let comments: string[]
let authorId: string | undefined
let mrState: string
let discussions: {
  id: string
  resolved: boolean
  notes: { id: number; body: string; author: string; system: boolean }[]
}[]

const fakeForge = {
  kind: 'gitlab',
  getMergeRequest: async (_repo: string, id: number) => ({
    id,
    title: 'Round the widgets',
    description: '',
    sourceBranch: 'feature/round',
    targetBranch: 'main',
    state: mrState,
    draft: false,
    labels: [],
    author: 'jane',
    ...(authorId && { authorId }),
    webUrl: `https://gitlab.test/shapes/widget/-/merge_requests/${id}`,
    headSha: HEAD,
  }),
  listDiscussions: async () => discussions,
  postMergeRequestNote: async (_repo: string, _id: number, body: string) => {
    const noteId = 500 + posted.length
    posted.push({ noteId, body })
    return { noteId }
  },
  updateMergeRequestNote: async (_repo: string, _id: number, noteId: number, body: string) => {
    if (failingEdits > 0) {
      failingEdits--
      throw new Error('gateway timeout')
    }
    edited.push({ noteId, body })
  },
  commentOnMergeRequest: async (_repo: string, _id: number, body: string) =>
    void comments.push(body),
  replyToDiscussion: async (_r: string, _id: number, _d: string, body: string) =>
    void comments.push(body),
  addNoteMark: async () => {},
} as unknown as GitForge

const baseConfig = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => fakeForge } },
  fleet: { work: { include: ['shapes/*'], exclude: [] } },
  jobs: { webhookSecret: 'hook-secret', botUsernames: { work: 'holtkeeper' } },
})
const config = {
  ...baseConfig,
  server: parseConfig({
    server: {
      auth: noAuth(),
      store: memoryStore(),
      vaultKey: 'v'.repeat(32),
      publicUrl: 'https://hk.example/',
    },
  }).server,
}

const analyzers: JobAnalyzerInfo[] = [
  {
    kind: 'review',
    scope: 'repo',
    options: z.object({
      mergeRequest: z.coerce.number(),
      mode: z.enum(['auto', 'full', 'incremental']).optional(),
      replies: z.boolean().optional(),
      request: z.object({ via: z.string(), by: z.string() }).optional(),
    }),
  },
]

const auth: AuthProvider = {
  ...noAuth(),
  signIn: { provider: 'gitlab', url: 'https://gitlab.test' },
}

const repo = { forge: 'work', path: 'shapes/widget' }
let clock: Date

const deps = (): ServerDeps => {
  const vault = aesVault('v'.repeat(32))
  return {
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: builtinSettings,
    analyses: [],
    analyzers,
    now: () => clock,
  }
}

const hook = (event: string, body: unknown) =>
  createApp(deps()).request('/api/webhooks/gitlab', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gitlab-token': 'hook-secret',
      'x-gitlab-event': event,
    },
    body: JSON.stringify(body),
  })

const project = {
  id: 1,
  name: 'widget',
  path_with_namespace: 'shapes/widget',
  web_url: 'https://gitlab.test/shapes/widget',
}

const opened = (author = 2) => ({
  object_kind: 'merge_request',
  event_type: 'merge_request',
  user: { id: author, name: 'Jane', username: 'jane' },
  project,
  object_attributes: {
    id: 99,
    iid: 7,
    title: 'Round the widgets',
    description: '',
    state: 'opened',
    action: 'open',
    draft: false,
    work_in_progress: false,
    author_id: author,
    last_commit: { id: HEAD, message: 'feat: round', author: { name: 'Jane' } },
  },
  labels: [],
  changes: {},
})

const mention = (note: string, user = 'kim') => ({
  object_kind: 'note',
  event_type: 'note',
  user: { id: 3, name: user, username: user },
  project,
  object_attributes: {
    id: 1300 + comments.length,
    note,
    noteable_type: 'MergeRequest',
    discussion_id: 'disc-9',
    type: null,
  },
  merge_request: { id: 99, iid: 7, state: 'opened', last_commit: { id: HEAD } },
})

const mode = (value: Record<string, unknown>, scope: { repos?: string[]; all?: boolean }) =>
  store.settings.put({
    id: `review-${JSON.stringify(scope)}`,
    key: 'mergeRequests.review',
    scope,
    value,
    secret: false,
    updatedAt: '2026-12-01T00:00:00.000Z',
  })

const reviewJobs = () => store.jobs.list({ repo, analyzer: 'review', limit: 50 })
const tokenOf = (body: string, label: string) =>
  new RegExp(
    `\\[!\\[${label}(?::[^\\]]*)?\\]\\([^)]*\\)\\]\\(https://hk\\.example/act/([\\w.-]+)\\)`,
  ).exec(body)?.[1]

const summaryOf = (body: string) => ({
  id: 'd-summary',
  resolved: false,
  notes: [{ id: 900, body, author: 'holtkeeper', system: false }],
})

const act = (token: string) => {
  const form = new FormData()
  form.set('token', token)
  return createApp(deps()).request('/act', { method: 'POST', body: form })
}

beforeEach(() => {
  store = memoryStore()
  posted = []
  edited = []
  failingEdits = 0
  comments = []
  authorId = undefined
  mrState = 'open'
  discussions = []
  clock = new Date('2026-12-10T10:00:00.000Z')
})

describe('automatic review', () => {
  test('a new merge request of an automatic repository is reviewed, without a note', async () => {
    expect((await hook('Merge Request Hook', opened())).status).toBe(202)
    expect((await reviewJobs()).map((job) => job.trigger)).toEqual(['webhook'])
    expect(posted).toEqual([])
  })

  test('a requested repository gets one off note with a Start review button', async () => {
    await mode({ mode: 'requested', reason: 'Large generated diffs' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    await hook('Merge Request Hook', {
      ...opened(),
      object_attributes: { ...opened().object_attributes, action: 'reopen' },
    })
    expect(await reviewJobs()).toEqual([])
    expect(posted).toHaveLength(1)
    expect(posted[0]?.body).toContain(REVIEW_OFF_MARKER)
    expect(posted[0]?.body).toContain('Large generated diffs')
    expect(posted[0]?.body).toContain('https://hk.example/badge/button/start-review.svg')
    expect(posted[0]?.body).toContain(
      ') <sup>or\u00a0write\u00a0`@holtkeeper\u00a0review`\u00a0in\u00a0a\u00a0comment</sup>',
    )
    expect(await store.reviewGates.get(repo, 7)).toMatchObject({
      level: 'repository',
      noteId: '500',
      requests: 0,
    })
  })

  test('the author preference turns automatic review off for their merge requests', async () => {
    await store.users.putUser({
      id: 'jane',
      name: 'Jane',
      grants: [],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-11-01T00:00:00.000Z',
    })
    await store.users.putIdentity({ provider: 'gitlab', subject: '2', userId: 'jane' })
    await store.kv?.set('prefs:jane', { reviews: { automatic: false } })
    await hook('Merge Request Hook', opened(2))
    expect(await reviewJobs()).toEqual([])
    expect(posted[0]?.body).toContain('https://hk.example/account/reviews')
    expect(await reviewModeFor(deps(), repo, { id: 8, authorId: '2' })).toEqual({
      mode: 'off',
      level: 'personal',
      offer: true,
    })
    expect(await reviewModeFor(deps(), repo, { id: 8, authorId: '4' })).toEqual({
      mode: 'automatic',
    })
  })

  test('a silent repository posts nothing and queues nothing', async () => {
    await mode({ mode: 'silent' }, { all: true })
    await hook('Merge Request Hook', opened())
    expect(await reviewJobs()).toEqual([])
    expect(posted).toEqual([])
  })
})

describe('review requests', () => {
  test('a mention requests one review and the off note says it started', async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    expect((await hook('Note Hook', mention('@holtkeeper please have a look'))).status).toBe(202)
    const [job] = await reviewJobs()
    expect(job).toMatchObject({
      trigger: 'command',
      ref: HEAD,
      options: { mergeRequest: 7, request: { via: 'mention', by: 'kim' } },
    })
    expect(edited[0]?.noteId).toBe(500)
    expect(edited[0]?.body).toContain('10:00 UTC')
    expect(edited[0]?.body).toContain('/badge/review/')
    expect(await store.reviewGates.get(repo, 7)).toMatchObject({
      requestedBy: 'kim',
      requestedVia: 'mention',
      requests: 1,
    })
    expect((await store.audit.list({ action: 'review.request' })).events).toHaveLength(1)

    await hook('Note Hook', mention('@holtkeeper again?'))
    expect(await reviewJobs()).toHaveLength(1)
  })

  test('quoted or code mentions do not request a review', async () => {
    await hook('Note Hook', mention('> @holtkeeper said so\n\n`@holtkeeper`'))
    expect(await reviewJobs()).toEqual([])
  })

  test(`at most ${REQUEST_CAP} requested reviews a day per merge request`, async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await store.reviewGates.create({
      repo,
      mergeRequest: 7,
      level: 'repository',
      requests: REQUEST_CAP,
      requestsSince: '2026-12-10T08:00:00.000Z',
      createdAt: '2026-12-10T08:00:00.000Z',
      updatedAt: '2026-12-10T08:00:00.000Z',
    })
    await hook('Note Hook', mention('@holtkeeper review it'))
    expect(await reviewJobs()).toEqual([])
    expect(comments.at(-1)).toContain(String(REQUEST_CAP))
    clock = new Date('2026-12-11T09:00:00.000Z')
    expect((await requestReview(deps(), repo, 7, { via: 'mcp', by: 'Kim' })).status).toBe('queued')
  })

  test('a merge request opted out without a note keeps its opt-out on later events', async () => {
    await store.reviewGates.create({
      repo,
      mergeRequest: 7,
      level: 'merge-request',
      optedOutAt: '2026-12-10T08:00:00.000Z',
      requests: 0,
      createdAt: '2026-12-10T08:00:00.000Z',
      updatedAt: '2026-12-10T08:00:00.000Z',
    })
    await hook('Merge Request Hook', {
      ...opened(),
      object_attributes: { ...opened().object_attributes, action: 'reopen' },
    })
    expect(await reviewJobs()).toEqual([])
    expect(posted).toEqual([])
    expect((await store.reviewGates.get(repo, 7))?.optedOutAt).toBe('2026-12-10T08:00:00.000Z')
  })

  test('requests on a merged merge request are refused', async () => {
    mrState = 'merged'
    const outcome = await requestReview(deps(), repo, 7, { via: 'button', by: 'link' })
    expect(outcome).toMatchObject({ status: 'refused', reason: 'the merge request is merged' })
    expect(await reviewJobs()).toEqual([])
  })

  test('MCP requests are audited as the token owner', async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await requestReview(deps(), repo, 7, {
      via: 'mcp',
      by: 'Kim',
      actor: { id: 'user-kim', name: 'Kim', provider: 'gitlab' },
    })
    const [event] = (await store.audit.list({ action: 'review.request' })).events
    expect(event?.actor).toEqual({ id: 'user-kim', name: 'Kim', provider: 'gitlab' })
  })

  test('where nothing is offered, an MCP request still queues a review', async () => {
    await mode({ mode: 'requested', offer: false }, { all: true })
    expect((await requestReview(deps(), repo, 7, { via: 'mcp', by: 'Kim' })).status).toBe('queued')
    expect(posted).toEqual([])
    const [job] = await reviewJobs()
    expect(job?.options.request).toEqual({ via: 'mcp', by: 'Kim' })
    expect(await reviewCancelReason(deps())(job!)).toBeUndefined()
    expect(
      await reviewCancelReason(deps())({
        ...job!,
        options: { mergeRequest: 8 },
        trigger: 'webhook',
      }),
    ).toBeDefined()
    expect(
      await reviewCancelReason(deps())({
        ...job!,
        options: { mergeRequest: 8, releaseOnly: true },
        trigger: 'webhook',
      }),
    ).toBeUndefined()
  })
})

describe('action links', () => {
  test('Start review queues a review; Cancel review stops it and opts the MR out', async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    const start = tokenOf(posted[0]?.body ?? '', 'Start review')
    expect(start).toBeDefined()
    const page = await createApp(deps()).request(`/act/${start}`)
    expect(page.status).toBe(200)
    expect(await reviewJobs()).toEqual([])

    expect((await act(start!)).status).toBe(200)
    const [job] = await reviewJobs()
    expect(job?.options.request).toEqual({ via: 'button', by: 'link' })
    const cancel = tokenOf(edited.at(-1)?.body ?? '', 'Cancel review[^\\]:]*')
    expect(cancel).toBeDefined()

    const stopped = await act(cancel!)
    expect(stopped.status).toBe(200)
    expect(await stopped.json()).toMatchObject({ result: 'done' })
    expect((await store.jobs.get(job!.id))?.status).toBe('canceled')
    expect((await store.reviewGates.get(repo, 7))?.optedOutAt).toBeDefined()
    expect(await reviewModeFor(deps(), repo, { id: 7 })).toEqual({
      mode: 'off',
      level: 'merge-request',
      offer: true,
    })
    expect((await store.audit.list({ action: 'review.cancel' })).events).toHaveLength(1)
    const off = edited.at(-1)?.body ?? ''
    expect(off).toContain('Review canceled at 10:00 UTC via link.')
    expect(off).toContain('\n\n⏹️ Prepare · ⚪ Review · ⚪ Cross-check · ⚪ Verify · ⚪ Post\n\n')
    expect(off).not.toContain('/badge/steps/')
    expect(off).not.toContain('auto-review-off.svg')
    expect(off).toContain('/badge/button/resume-auto-review.svg')
    expect(await (await act(cancel!)).json()).toMatchObject({ result: 'already' })

    const resume = tokenOf(off, 'Auto-review off for this MR')
    expect(resume).toBeDefined()
    expect(await (await act(resume!)).json()).toMatchObject({ result: 'done' })
    expect((await store.reviewGates.get(repo, 7))?.optedOutAt).toBeUndefined()
    const resumed = edited.at(-1)?.body ?? ''
    expect(resumed).toContain('/badge/button/start-review.svg')
    expect(resumed).not.toContain('resume-auto-review.svg')
    expect(await (await act(resume!)).json()).toMatchObject({ result: 'already' })
    expect((await store.audit.list({ action: 'review.resume' })).events).toHaveLength(1)
  })

  test('No auto-review swaps the summary button for the red off button, which swaps it back', async () => {
    const secret = await signingSecretOf(deps())
    const row = introButtonsFor({
      publicUrl: 'https://hk.example',
      repo,
      mergeRequest: 7,
      noAutoReview: { secret: secret!, now: clock },
    })
    const body = `### Review of \`ccccccc\`: no findings\n\n${row.map((b) => `[![${b.label}](${b.image})](${b.href})`).join('&nbsp; ')}\n\n<!-- holtkeeper:review summary head=${HEAD} -->`
    discussions = [summaryOf(body)]
    const noAuto = tokenOf(body, 'No auto-review for this MR')
    expect(await (await act(noAuto!)).json()).toMatchObject({ result: 'done' })
    const swapped = edited.find((each) => each.noteId === 900)?.body ?? ''
    expect(swapped).toMatch(
      /\[!\[Auto-review off for this MR: click to turn it back on\]\(https:\/\/hk\.example\/badge\/button\/resume-auto-review\.svg\)\]\(https:\/\/hk\.example\/act\//,
    )
    expect(swapped).not.toContain('auto-review-off.svg')
    expect(swapped).not.toContain('turn-back-on.svg')
    expect(swapped).not.toContain('no-auto-review.svg')
    discussions = [summaryOf(swapped)]
    expect(
      await (await act(tokenOf(swapped, 'Auto-review off for this MR')!)).json(),
    ).toMatchObject({
      result: 'done',
    })
    expect(edited.at(-1)?.body).toContain('no-auto-review.svg')
    const offNote = edited.findLast((each) => each.body.includes(REVIEW_OFF_MARKER))?.body ?? ''
    expect(offNote).toContain('/badge/button/start-review.svg')
    expect(offNote).toContain('/badge/button/no-auto-review.svg')
    expect(offNote).not.toContain('resume-auto-review.svg')
  })

  test('a review started after No auto-review still edits its note as it runs and ends', async () => {
    await hook('Merge Request Hook', opened())
    await cancelReview(deps(), repo, 7)
    const offNote = posted.at(-1)?.body ?? ''
    expect(offNote).toContain('/badge/button/resume-auto-review.svg')
    clock = new Date('2026-12-10T10:02:00.000Z')
    await act(tokenOf(offNote, 'Start review')!)
    const job = (await reviewJobs()).find((each) => each.status === 'queued')
    expect(job).toBeDefined()
    await noteReviewProgress(deps(), job!, {
      steps: [
        { id: 'prepare', label: 'Prepare', status: 'done' },
        { id: 'review', label: 'Review', status: 'running', detail: '1 of 3 parts' },
      ],
      updatedAt: clock.toISOString(),
    })
    expect(edited.at(-1)?.body).toContain('✅ Prepare · 🔵 **Review** — 1 of 3 parts')
    const progress = (
      minutesLeft: number,
      at: string,
      extra: { detail?: string; findings?: number; agents?: number } = {},
    ) =>
      noteReviewProgress(deps(), job!, {
        steps: [
          { id: 'prepare', label: 'Prepare', status: 'done' },
          {
            id: 'review',
            label: 'Review',
            status: 'running',
            detail: extra.detail ?? '1 of 3 parts',
          },
        ],
        minutesLeft,
        ...(extra.findings !== undefined && { findings: extra.findings }),
        ...(extra.agents !== undefined && { agents: { running: extra.agents, total: 3 } }),
        updatedAt: at,
      })
    const shown = edited.length
    await progress(7, '2026-12-10T10:03:00.000Z')
    await progress(6, '2026-12-10T10:04:00.000Z')
    await progress(5.2, '2026-12-10T10:05:00.000Z')
    expect(edited).toHaveLength(shown)
    await progress(5, '2026-12-10T10:05:30.000Z', { detail: '2 of 3 parts' })
    expect(edited).toHaveLength(shown + 1)
    expect(edited.at(-1)?.body).toContain(
      '\n\n✅ Prepare · 🔵 **Review** — 2 of 3 parts, ~5 min left · ~~Cross-check~~ · ~~Verify~~ · ~~Post~~\n\n',
    )
    expect(edited.at(-1)?.body).toContain('~5 min left')
    await progress(4, '2026-12-10T10:06:00.000Z', { detail: '2 of 3 parts' })
    expect(edited).toHaveLength(shown + 1)
    await progress(4, '2026-12-10T10:06:10.000Z', { detail: '2 of 3 parts', findings: 2 })
    expect(edited).toHaveLength(shown + 2)
    await progress(3, '2026-12-10T10:06:20.000Z', {
      detail: '2 of 3 parts',
      findings: 2,
      agents: 1,
    })
    expect(edited).toHaveLength(shown + 3)
    clock = new Date('2026-12-10T10:09:00.000Z')
    await noteReviewEnded(deps(), { ...job!, status: 'succeeded' })
    expect(edited.at(-1)?.body).toContain('Review finished at 10:09 UTC')
    expect(edited.at(-1)?.body).toContain(
      '\n\n✅ Prepare · ✅ Review · ✅ Cross-check · ✅ Verify · ✅ Post\n\n',
    )
    expect(edited.at(-1)?.body).not.toContain('/badge/steps/')
  })

  test('a failed edit of the started note is retried by the next report of the same step', async () => {
    await hook('Merge Request Hook', opened())
    await cancelReview(deps(), repo, 7)
    await act(tokenOf(posted.at(-1)?.body ?? '', 'Start review')!)
    const job = (await reviewJobs()).find((each) => each.status === 'queued')
    const report = (at: string) =>
      noteReviewProgress(deps(), job!, {
        steps: [
          { id: 'prepare', label: 'Prepare', status: 'done' },
          { id: 'review', label: 'Review', status: 'running' },
        ],
        minutesLeft: 6,
        updatedAt: at,
      })
    const shown = edited.length
    failingEdits = 1
    await report('2026-12-10T10:03:00.000Z')
    expect(edited).toHaveLength(shown)
    await report('2026-12-10T10:04:00.000Z')
    expect(edited).toHaveLength(shown + 1)
    await report('2026-12-10T10:05:00.000Z')
    expect(edited).toHaveLength(shown + 1)
  })

  test('action pages speak the action and answer done or already', async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    const start = tokenOf(posted[0]?.body ?? '', 'Start review')!
    const page = await (await createApp(deps()).request(`/act/${start}`)).text()
    expect(page).toContain('data-done-title="Review started"')
    expect(page).toContain('data-already-title="A review is already running"')
    expect(page).toContain('Click anywhere to close this tab')
    expect(page).toContain('role="status"')
    expect(await (await act(start)).json()).toMatchObject({ result: 'done' })
    expect(await (await act(start)).json()).toMatchObject({ result: 'already' })
  })

  test('the button images and the live status badge render', async () => {
    const app = createApp(deps())
    const button = await app.request('/badge/button/start-review.svg')
    expect(button.headers.get('content-type')).toContain('svg')
    expect(button.headers.get('cache-control')).toContain('max-age')
    expect((await app.request('/badge/button/nope.svg')).status).toBe(404)
    expect((await app.request('/badge/review/forged.svg')).status).toBe(404)

    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    await hook('Note Hook', mention('@holtkeeper review'))
    const badge = /\/badge\/review\/[\w.!-]+\.svg\?v=\w+/.exec(edited[0]?.body ?? '')?.[0] ?? ''
    expect(badge).not.toBe('')
    const live = await app.request(badge)
    expect(live.status).toBe(200)
    expect(live.headers.get('cache-control')).toContain('no-cache')
    expect(await live.text()).toBe(await (await app.request(badge.replace(/\?v=\w+$/, ''))).text())
  })

  test('chips, the English step panel, image cards and counters render', async () => {
    const app = createApp(deps())
    const svgOf = async (path: string) => {
      const response = await app.request(path)
      expect(response.status).toBe(200)
      return response.text()
    }
    expect(await svgOf('/badge/chip/en/auto-review-off.svg')).toContain('stroke-dasharray')
    expect(await svgOf('/badge/chip/en/revoked/1402.svg')).toContain('Approval revoked 14:02 UTC')
    expect((await app.request('/badge/chip/en/revoked.svg')).status).toBe(404)
    expect((await app.request('/badge/chip/en/nope.svg')).status).toBe(404)
    const steps = await svgOf('/badge/steps/en/df-2of5ppp.svg')
    expect(steps).toContain('class="s-failed"')
    expect(steps).toContain('2 of 5 parts')
    expect(await svgOf('/badge/steps/en/dr-1of3ppp~6.svg')).toContain('~6 min left')
    expect(await svgOf('/badge/steps/dr-1of3ppp~6.svg')).toContain('~6 min left')
    expect(await svgOf('/badge/steps/de/dr-1of3ppp~6.svg')).toBe(
      await svgOf('/badge/steps/dr-1of3ppp~6.svg'),
    )
    const image = await svgOf('/badge/image/en/2000000-400000/4000x3000-1600x1200/png-webp.svg')
    expect(image).toContain('Size')
    expect(image).toContain('Dimensions')
    expect(image).toContain('Format')
    const counts = await svgOf('/badge/counts/1-0-2-3.svg')
    expect(counts).toContain('Suggestions 2')
    expect(counts).toContain('Images checked 3')
    expect(await svgOf('/badge/counts/1-0.svg')).toContain('Suggestions 0')
    const secret = await signingSecretOf(deps())
    const token = cardToken(secret!, { repo, mergeRequest: 7, head: HEAD, locale: 'en' })
    const legacyMcp = await svgOf(`/badge/card/mcp/${token}.svg`)
    expect(legacyMcp).toBe(await svgOf('/badge/card/en/mcp-compact.svg'))
    expect(legacyMcp).not.toContain('asked Holtkeeper')
  })
})

const linkJane = async () => {
  await store.users.putUser({
    id: 'jane',
    name: 'Jane',
    grants: [],
    disabled: false,
    sessionVersion: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
  })
  await store.users.putIdentity({ provider: 'gitlab', subject: '2', userId: 'jane' })
}

describe('review intro and MCP suggestion', () => {
  const mr = { author: 'jane', authorId: '2' }

  test('bots never get the suggestion', () => {
    expect(isBotAuthor('project_12_bot_ab12')).toBe(true)
    expect(isBotAuthor('renovate[bot]')).toBe(true)
    expect(isBotAuthor('Holtkeeper', 'holtkeeper')).toBe(true)
    expect(isBotAuthor('jane', 'holtkeeper')).toBe(false)
  })

  test('authors without a recently used MCP token get the setup link, unless it is off', async () => {
    expect(await mcpPromoUrl(deps(), repo, mr)).toBe('https://hk.example/account/agents')
    await linkJane()
    const tokens = mcpTokens({ kv: store.kv!, now: () => clock })
    const { secret } = await tokens.create(
      { id: 'jane', name: 'Jane', provider: 'users', grants: [] },
      { name: 'laptop', expiresInDays: 0 },
    )
    await tokens.authenticate(
      new Request('https://hk.example/mcp', { headers: { authorization: `Bearer ${secret}` } }),
    )
    expect(await mcpPromoUrl(deps(), repo, mr)).toBeUndefined()
    clock = new Date('2027-01-20T10:00:00.000Z')
    expect(await mcpPromoUrl(deps(), repo, mr)).toBe('https://hk.example/account/agents')
    await store.settings.put({
      id: 'promo',
      key: 'mergeRequests.mcpPromo',
      scope: { all: true },
      value: { enabled: false },
      secret: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(await mcpPromoUrl(deps(), repo, mr)).toBeUndefined()
  })

  test('the first review of an automatic MR offers No auto-review; a requested one says so', async () => {
    const intro = reviewIntroFor(deps())
    const mergeRequest = await fakeForge.getMergeRequest!('shapes/widget', 7)
    const automatic = await intro({ repo, mergeRequest, messages })
    expect(automatic?.buttons?.map((button) => [button.label, button.image])).toEqual([
      ['Repository settings', 'https://hk.example/badge/button/repo-settings.svg'],
      ['No auto-review for this MR', 'https://hk.example/badge/button/no-auto-review.svg'],
      ['My review preferences', 'https://hk.example/badge/button/my-preferences.svg'],
      ['Auto-approve rules', 'https://hk.example/badge/button/auto-approve-rules.svg'],
    ])
    expect(automatic?.editReview?.label).toBe('Edit REVIEW.md')
    expect(automatic?.noRules?.map((button) => button.label)).toEqual([
      'Write REVIEW.md in Holtkeeper',
    ])
    expect(automatic?.liveProgress).toStartWith('https://hk.example/reviews')
    expect(automatic?.cancel?.image).toBe('https://hk.example/badge/button/cancel-review.svg')
    expect(automatic?.cancel?.hint).toContain('Stops the agents now')
    expect(automatic?.liveStatusFor?.(HEAD)).toStartWith('https://hk.example/badge/review/')
    expect(automatic?.timeBadge?.({ minutes: 25, band: 'medium' })).toBe(
      'https://hk.example/badge/time/25-medium.svg',
    )
    expect(automatic?.countChip?.('should', 4)).toBe('https://hk.example/badge/count/should/4.svg')
    expect(automatic?.severityChip?.('must').image).toBe(
      'https://hk.example/badge/chip/en/must.svg',
    )
    expect(automatic?.mcpPromo?.banner).toBe('https://hk.example/badge/card/en/mcp-compact.svg')
    expect(automatic?.mcpPromo?.button?.image).toBe(
      'https://hk.example/badge/button/connect-mcp.svg',
    )
    expect(automatic?.noRulesCard?.(HEAD)).toStartWith('https://hk.example/badge/card/no-rules/')
    expect(automatic?.mcpPromo?.url).toBe('https://hk.example/account/agents')
    expect(automatic?.liveStatus).toStartWith('https://hk.example/badge/review/')
    expect(automatic?.requested).toBeUndefined()

    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    const requested = await intro({
      repo,
      mergeRequest,
      request: { via: 'mention', by: 'kim' },
      messages,
    })
    expect(requested?.buttons?.map((button) => button.label)).not.toContain(
      'No auto-review for this MR',
    )
    expect(requested?.requested?.bot).toBe('holtkeeper')
    expect(requested?.requested?.chip?.image).toBe(
      'https://hk.example/badge/chip/en/auto-review-off-here.svg',
    )
  })
})

describe('review lifecycle', () => {
  test('an automatic review queued before the author turned it off is canceled when claimed', async () => {
    await linkJane()
    authorId = '2'
    await hook('Merge Request Hook', opened(2))
    const [job] = await reviewJobs()
    expect(await reviewCancelReason(deps())(job!)).toBeUndefined()
    await store.kv?.set('prefs:jane', { reviews: { automatic: false } })
    expect(await reviewCancelReason(deps())(job!)).toBe(
      'automatic review is off (author preference)',
    )
  })

  test('an automatic review for an outdated commit or closed MR is canceled when claimed', async () => {
    await hook('Merge Request Hook', opened(2))
    const [job] = await reviewJobs()
    expect(await reviewCancelReason(deps())({ ...job!, ref: 'a'.repeat(40) })).toBe(
      `superseded by commit ${HEAD.slice(0, 8)}`,
    )
    mrState = 'merged'
    expect(await reviewCancelReason(deps())(job!)).toBe('merge request is merged')
  })

  test('the started note is edited again when the requested review ends', async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    await act(tokenOf(posted[0]?.body ?? '', 'Start review')!)
    const [job] = await reviewJobs()
    clock = new Date('2026-12-10T10:05:00.000Z')
    await noteReviewEnded(deps(), { ...job!, status: 'succeeded' })
    expect(edited.at(-1)?.body).toContain('Review finished at 10:05 UTC')
    expect(edited.at(-1)?.body).toContain('/badge/review/')
    expect(edited.at(-1)?.body).toContain('/badge/button/start-review.svg')
    expect(edited.at(-1)?.body).toContain('/badge/button/repo-settings.svg')
    await noteReviewEnded(deps(), { ...job!, status: 'failed' })
    expect(edited.at(-1)?.body).toContain('could not finish')
    expect(edited.at(-1)?.body).toContain('/badge/button/start-review.svg')
    const before = edited.length
    await noteReviewEnded(deps(), { ...job!, options: { mergeRequest: 7 }, status: 'succeeded' })
    expect(edited).toHaveLength(before)
  })

  test('the live badge shows the agents and findings a running review reports', async () => {
    await mode({ mode: 'requested' }, { repos: ['work:shapes/*'] })
    await hook('Merge Request Hook', opened())
    await hook('Note Hook', mention('@holtkeeper review'))
    const claimed = await store.jobs.claim('worker-1', '2026-12-10T11:00:00.000Z')
    await store.jobs.progress(claimed!.id, 'worker-1', {
      steps: [
        { id: 'prepare', label: 'Prepare', status: 'done' },
        { id: 'review', label: 'Review', status: 'running' },
      ],
      agents: { running: 3, total: 4 },
      findings: 1,
      updatedAt: clock.toISOString(),
    })
    const badge = /\/badge\/review\/[\w.!-]+\.svg/.exec(edited[0]?.body ?? '')?.[0] ?? ''
    const svg = await (await createApp(deps()).request(badge)).text()
    expect(svg).toContain('Reviewing')
    expect(svg).toContain('3 of 4 agents')
    expect(svg).toContain('1 finding')
  })

  test("a summary's badge names its own run, so a later run on the same commit leaves it alone", async () => {
    const first = await store.jobs.enqueue({
      analyzer: 'review',
      repo,
      ref: HEAD,
      options: { mergeRequest: 7 },
      trigger: 'manual',
      createdAt: '2026-12-10T11:00:00.000Z',
    })
    await store.jobs.claim('worker-1', '2026-12-10T11:00:01.000Z')
    await store.jobs.progress(first.id, 'worker-1', {
      steps: [{ id: 'review', label: 'Review', status: 'running' }],
      agents: { running: 2, total: 4 },
      findings: 15,
      updatedAt: '2026-12-10T11:05:00.000Z',
    })
    await store.jobs.enqueue({
      analyzer: 'review',
      repo,
      ref: HEAD,
      options: { mergeRequest: 7 },
      trigger: 'manual',
      createdAt: '2026-12-10T11:06:00.000Z',
    })
    const secret = (await signingSecretOf(deps()))!
    const app = createApp(deps())
    const svgOf = async (url: string) =>
      (await app.request(url.replace('https://hk.example', ''))).text()
    const ofHead = await svgOf(reviewBadgeUrl('https://hk.example', secret, repo, 7, HEAD))
    expect(ofHead).toContain('Queued')
    expect(ofHead).not.toContain('15 findings')
    const own = await svgOf(reviewBadgeUrl('https://hk.example', secret, repo, 7, HEAD, first.id))
    expect(own).toContain('Reviewing')
    expect(own).toContain('15 findings')
    const other = { forge: 'work', path: 'shapes/other' }
    const foreign = await svgOf(
      reviewBadgeUrl('https://hk.example', secret, other, 7, HEAD, first.id),
    )
    expect(foreign).not.toContain('15 findings')
    const gone = await svgOf(
      reviewBadgeUrl('https://hk.example', secret, repo, 7, HEAD, 'gone-job'),
    )
    expect(gone).toBe(ofHead)
    const intro = await reviewIntroFor(deps())({
      repo,
      mergeRequest: await fakeForge.getMergeRequest!('shapes/widget', 7),
      messages,
      jobId: first.id,
    })
    expect(await svgOf(intro?.liveStatusFor?.(HEAD) ?? '')).toBe(own)
  })

  test('badges stay English and ignore a stored translation and ?lang=', async () => {
    const english = reviewMessageCatalog.messages['button.startReview'].text
    await kvMessageStore(store.kv!).update('review', 'de', () => ({
      entries: {
        'button.startReview': {
          text: 'Review starten',
          sourceHash: sourceHash(english, termsOf(reviewMessageCatalog, DEFAULT_MESSAGE_SETTINGS)),
          origin: 'manual',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      },
    }))
    const app = createApp(deps())
    const response = await app.request('/badge/button/start-review.svg?lang=de')
    const body = await response.text()
    expect(body).toContain('Start review')
    expect(body).not.toContain('Review starten')
    expect(response.headers.get('cache-control')).toBe('public, max-age=86400')
    const dismiss = await app.request('/badge/dismiss.svg?lang=de')
    expect(await dismiss.text()).toContain('Not relevant, dismiss')
    expect(dismiss.headers.get('cache-control')).toBe('public, max-age=86400')
    const time = await app.request('/badge/time/25-medium.svg')
    expect(await time.text()).toContain('~25 min to review')
    expect((await app.request('/badge/time/25-huge.svg')).status).toBe(404)
    const counts = await (await app.request('/badge/counts/1-2-3.svg')).text()
    expect(counts).toContain('Must fix')
    expect(counts).toContain('Images checked')
    expect(await (await app.request('/badge/counts/1-2.svg')).text()).not.toContain('Images')
    expect((await app.request('/badge/counts/x-2.svg')).status).toBe(404)
    const chip = await app.request('/badge/count/must/3.svg')
    const chipSvg = await chip.text()
    expect(chipSvg).toContain('aria-label="Must fix 3"')
    expect(chipSvg).toContain('height="30"')
    expect(chip.headers.get('cache-control')).toBe('public, max-age=86400')
    expect(await (await app.request('/badge/count/images/0.svg')).text()).toContain(
      'Images checked 0',
    )
    expect((await app.request('/badge/count/gadgets/3.svg')).status).toBe(404)
    expect((await app.request('/badge/count/must/x.svg')).status).toBe(404)
    const steps = await app.request('/badge/steps/dr-2of5ppp~6.svg')
    const stepsSvg = await steps.text()
    expect(stepsSvg).toContain('2 of 5 parts')
    expect(stepsSvg).toContain('~6 min left')
    expect(steps.headers.get('cache-control')).toBe('public, max-age=86400')
    expect((await app.request('/badge/steps/dr.svg')).status).toBe(404)
    const hint = await (await app.request('/badge/hint/en/start-review/shape-bot.svg')).text()
    expect(hint).toContain('@shape-bot review')
    expect((await app.request('/badge/hint/en/repo-settings.svg')).status).toBe(404)
    expect((await app.request('/badge/hint/x!/dismiss.svg')).status).toBe(404)
    const compact = await (await app.request('/badge/card/en/mcp-compact.svg')).text()
    expect(compact).toContain('Connect MCP')
    expect((await app.request('/badge/card/mcp/forged.svg')).status).toBe(404)
    const branchTag = await (await app.request('/badge/tag/en/bWFpbg/v1.2.0.svg')).text()
    expect(branchTag).toContain('Create tag v1.2.0')
    expect(branchTag).toContain('main')
    const tag = await app.request(`/badge/tag/${encodeURIComponent('widgets/v1.2.0')}.svg`)
    expect(await tag.text()).toContain('widgets/v1.2.0')
    expect((await app.request('/badge/tag/a%25b.svg')).status).toBe(404)
  })
})
