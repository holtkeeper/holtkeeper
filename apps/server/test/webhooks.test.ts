import { beforeEach, describe, expect, test } from 'bun:test'

import type { AuthProvider } from '@holtkeeper/auth'
import { noAuth } from '@holtkeeper/auth-none'
import { commandOptions, parseCommandLine } from '@holtkeeper/chat'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Discussion, GitForge } from '@holtkeeper/forge'
import { builtinSettings } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import type { JobAnalyzerInfo } from '../src/context.ts'

const HEAD = 'c'.repeat(40)

let store: Store
let discussions: Discussion[]
let notes: { discussionId?: string; body: string }[]
let marks: { noteId: number | string; mark: string }[]

const fakeForge = {
  kind: 'gitlab',
  listDiscussions: async () => discussions,
  replyToDiscussion: async (_r: string, _id: number, discussionId: string, body: string) => {
    notes.push({ discussionId, body })
  },
  commentOnMergeRequest: async (_r: string, _id: number, body: string) => {
    notes.push({ body })
  },
  addNoteMark: async (_r: string, _id: number, noteId: number | string, mark: string) => {
    marks.push({ noteId, mark })
  },
} as unknown as GitForge

const config = parseConfig({
  forges: { work: { kind: 'gitlab', url: 'https://gitlab.test', create: () => fakeForge } },
  fleet: { work: { include: ['games/*', 'tools/*'], exclude: [] } },
  jobs: {
    webhookSecret: 'hook-secret',
    botUsernames: { work: 'holtkeeper' },
    onMergeRequest: { analyzers: ['review', 'fleet'], repos: ['work:games/*'] },
    onLabel: { 'needs-port': ['port'], 'deep-review': ['review'] },
    commands: {
      review: { analyzer: 'review' },
      port: { analyzer: 'port', args: ['targets'] },
      legacy: { analyzer: 'retired-kind' },
    },
  },
})

const analyzers: JobAnalyzerInfo[] = [
  {
    kind: 'review',
    scope: 'repo',
    options: z.object({
      mergeRequest: z.coerce.number(),
      mode: z.enum(['auto', 'full', 'incremental']).optional(),
      replies: z.boolean().optional(),
    }),
  },
  {
    kind: 'port',
    scope: 'repo',
    options: z.object({
      mergeRequest: z.coerce.number(),
      targets: z.union([z.string(), z.array(z.string())]).optional(),
    }),
  },
  { kind: 'fleet', scope: 'fleet', options: z.object({}) },
]

const auth: AuthProvider = noAuth()

const setup = () => {
  const vault = aesVault('v'.repeat(32))
  return createApp({
    config,
    auth,
    store,
    vault,
    credentials: createCredentialService({
      credentials: store.credentials,
      vault,
    }),
    settings: builtinSettings,
    analyses: [],
    analyzers,
    now: () => new Date('2026-10-30T12:00:00.000Z'),
  })
}

const hook = (event: string, body: unknown) =>
  setup().request('/api/webhooks/gitlab', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gitlab-token': 'hook-secret',
      'x-gitlab-event': event,
    },
    body: JSON.stringify(body),
  })

const project = (path = 'games/a') => ({
  id: 1,
  name: path.split('/')[1],
  path_with_namespace: path,
  web_url: `https://gitlab.test/${path}`,
})

/** Shaped after GitLab's documented "Merge request events" payload. */
const mergeRequestEvent = (
  attributes: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  object_kind: 'merge_request',
  event_type: 'merge_request',
  user: { id: 2, name: 'Jane', username: 'jane' },
  project: project(),
  object_attributes: {
    id: 99,
    iid: 7,
    title: 'Add pricing',
    state: 'opened',
    draft: false,
    work_in_progress: false,
    last_commit: { id: HEAD, message: 'feat: price', author: { name: 'Jane' } },
    ...attributes,
  },
  labels: [],
  changes: {},
  ...extra,
})

/** Shaped after GitLab's documented "Comment on a merge request" payload. */
const noteEvent = (note: string, attributes: Record<string, unknown> = {}, user = 'jane') => ({
  object_kind: 'note',
  event_type: 'note',
  user: { id: 2, name: user, username: user },
  project: project(),
  object_attributes: {
    id: 1244,
    note,
    noteable_type: 'MergeRequest',
    discussion_id: 'disc-1',
    type: null,
    ...attributes,
  },
  merge_request: { id: 99, iid: 7, state: 'opened', last_commit: { id: HEAD } },
})

const ourThread = (id: string): Discussion => ({
  id,
  resolvable: true,
  resolved: false,
  notes: [
    {
      id: 1,
      author: 'holtkeeper',
      body: 'Bug <!-- holtkeeper:review id=x -->',
      createdAt: '',
      system: false,
    },
    { id: 2, author: 'jane', body: 'Why?', createdAt: '', system: false },
  ],
})

const replyHook = (discussion: string, id: number) =>
  hook(
    'Note Hook',
    noteEvent('Why is this a bug, @holtkeeper?', {
      type: 'DiffNote',
      discussion_id: discussion,
      id,
    }),
  )

const jobs = async () =>
  (await store.jobs.list()).map((j) => ({
    analyzer: j.analyzer,
    ref: j.ref,
    options: j.options,
    trigger: j.trigger,
  }))

const ignored = async (response: Response) => {
  expect(response.status).toBe(200)
  return ((await response.json()) as { ignored: string }).ignored
}

beforeEach(() => {
  store = memoryStore()
  discussions = []
  notes = []
  marks = []
})

describe('parsing commands', () => {
  test('parseCommandLine finds the first command line', () => {
    expect(parseCommandLine('Please\n/holtkeeper port web  api\nthanks')).toEqual({
      name: 'port',
      args: ['web', 'api'],
    })
    expect(parseCommandLine('/holtkeeper review')).toEqual({ name: 'review', args: [] })
    expect(parseCommandLine('see /holtkeeper review')).toBeUndefined()
  })

  test('commandOptions maps positional and key=value arguments', () => {
    expect(commandOptions(['web'], ['targets'])).toEqual({ targets: 'web' })
    expect(commandOptions(['web', 'api', 'mode=full'], ['targets'])).toEqual({
      targets: ['web', 'api'],
      mode: 'full',
    })
    expect(commandOptions(['a', 'b'], ['first', 'second'])).toEqual({ first: 'a', second: 'b' })
    expect(commandOptions(['stray'])).toEqual({})
  })
})

describe('merge request events', () => {
  test('open queues repo analyzers with the merge request and head', async () => {
    const response = await hook('Merge Request Hook', mergeRequestEvent({ action: 'open' }))
    expect(response.status).toBe(202)
    expect(await jobs()).toEqual([
      { analyzer: 'review', ref: HEAD, options: { mergeRequest: 7 }, trigger: 'webhook' },
    ])
    await hook('Merge Request Hook', mergeRequestEvent({ action: 'reopen' }))
    expect(await jobs()).toHaveLength(1)
    expect(await store.audit.count({ action: 'job' })).toBe(0)
  })

  test('update runs only with new commits or when leaving draft', async () => {
    expect(
      await ignored(await hook('Merge Request Hook', mergeRequestEvent({ action: 'update' }))),
    ).toContain('no new commits')
    await hook(
      'Merge Request Hook',
      mergeRequestEvent({ action: 'update', oldrev: 'a'.repeat(40) }),
    )
    expect(await jobs()).toHaveLength(1)

    store = memoryStore()
    await hook(
      'Merge Request Hook',
      mergeRequestEvent(
        { action: 'update' },
        { changes: { draft: { previous: true, current: false } } },
      ),
    )
    expect(await jobs()).toHaveLength(1)
  })

  test('skips drafts, closed merge requests, bot events and other repositories', async () => {
    expect(
      await ignored(
        await hook('Merge Request Hook', mergeRequestEvent({ action: 'open', draft: true })),
      ),
    ).toContain('draft')
    expect(
      await ignored(
        await hook('Merge Request Hook', mergeRequestEvent({ action: 'close', state: 'closed' })),
      ),
    ).toContain('closed')
    expect(
      await ignored(
        await hook('Merge Request Hook', {
          ...mergeRequestEvent({ action: 'open' }),
          user: { username: 'holtkeeper' },
        }),
      ),
    ).toContain('bot')
    expect(
      await ignored(
        await hook('Merge Request Hook', {
          ...mergeRequestEvent({ action: 'open' }),
          project: project('other/x'),
        }),
      ),
    ).toContain('not tracked')
    expect((await hook('Merge Request Hook', { object_kind: 'merge_request' })).status).toBe(400)
    expect(await jobs()).toEqual([])
  })

  test('added labels queue onLabel analyzers', async () => {
    await hook(
      'Merge Request Hook',
      mergeRequestEvent(
        { action: 'update' },
        {
          changes: {
            labels: {
              previous: [{ id: 1, title: 'bug' }],
              current: [
                { id: 1, title: 'bug' },
                { id: 2, title: 'needs-port' },
              ],
            },
          },
        },
      ),
    )
    expect((await jobs()).map((j) => j.analyzer)).toEqual(['port'])
  })

  test('new commits and closing cancel superseded automatic merge request jobs', async () => {
    await hook('Merge Request Hook', mergeRequestEvent({ action: 'open' }))
    const [first] = await store.jobs.list()
    expect(first?.status).toBe('queued')
    await store.jobs.claim('worker-1', '2026-10-30T12:00:05.000Z')
    expect((await store.jobs.get(first!.id))?.status).toBe('running')

    const nextHead = 'd'.repeat(40)
    await hook(
      'Merge Request Hook',
      mergeRequestEvent({
        action: 'update',
        oldrev: HEAD,
        last_commit: { id: nextHead, message: 'fix: price', author: { name: 'Jane' } },
      }),
    )
    expect((await store.jobs.get(first!.id))?.status).toBe('canceled')
    const active = await store.jobs.list({ status: ['queued'] })
    expect(active).toHaveLength(1)
    expect(active[0]?.ref).toBe(nextHead)

    await hook(
      'Merge Request Hook',
      mergeRequestEvent({
        action: 'merge',
        state: 'merged',
        last_commit: { id: nextHead, message: 'fix: price', author: { name: 'Jane' } },
      }),
    )
    expect((await store.jobs.get(active[0]!.id))?.status).toBe('canceled')
  })
})

describe('note events', () => {
  test('a command queues its analyzer with positional options and acknowledges', async () => {
    const response = await hook('Note Hook', noteEvent('/holtkeeper port web api'))
    expect(response.status).toBe(202)
    expect(await jobs()).toEqual([
      {
        analyzer: 'port',
        ref: HEAD,
        options: { mergeRequest: 7, targets: ['web', 'api'] },
        trigger: 'command',
      },
    ])
    expect(notes[0]?.body).toContain('Queued `port`')
    expect(notes[0]?.body).toContain('holtkeeper:chat')
    expect((await store.audit.list({ action: 'job.command' })).events[0]).toMatchObject({
      via: 'webhook',
      target: { type: 'merge_request', repo: 'work:games/a' },
    })
  })

  test('review command with options; unknown and invalid commands are answered', async () => {
    await hook('Note Hook', noteEvent('/holtkeeper review mode=full'))
    expect((await jobs())[0]?.options).toEqual({
      mergeRequest: 7,
      mode: 'full',
      request: { via: 'command', by: 'jane' },
    })

    expect(await ignored(await hook('Note Hook', noteEvent('/holtkeeper deploy')))).toContain(
      'unknown command',
    )
    expect(notes.at(-1)?.body).toContain('Unknown command `deploy`')
    expect(notes.at(-1)?.body).toContain('`/holtkeeper port [targets]`')
    expect(await ignored(await hook('Note Hook', noteEvent('/holtkeeper legacy')))).toContain(
      'unknown command',
    )
    expect(
      await ignored(await hook('Note Hook', noteEvent('/holtkeeper review mode=fast'))),
    ).toContain('invalid')
    expect(notes.at(-1)?.body).toContain('Could not run')
    expect(await jobs()).toHaveLength(1)
  })

  test('a mention of the bot runs a command like the slash prefix', async () => {
    const response = await hook('Note Hook', noteEvent('@Holtkeeper review mode=full'))
    expect(response.status).toBe(202)
    expect((await jobs())[0]?.options).toEqual({
      mergeRequest: 7,
      mode: 'full',
      request: { via: 'command', by: 'jane' },
    })
    expect(notes.at(-1)?.body).toContain('Queued `review`')
    expect(await ignored(await hook('Note Hook', noteEvent('@holtkeeper why?')))).toContain(
      'already queued',
    )
    expect(await jobs()).toHaveLength(1)
  })

  test('a mention that is not a command in our thread is a question for the agent', async () => {
    discussions = [
      {
        id: 'disc-1',
        resolvable: true,
        resolved: false,
        notes: [
          {
            id: 1,
            author: 'holtkeeper',
            body: 'Bug <!-- holtkeeper:review id=x -->',
            createdAt: '',
            system: false,
          },
          { id: 2, author: 'jane', body: '@holtkeeper explain this', createdAt: '', system: false },
        ],
      },
    ]
    const response = await hook(
      'Note Hook',
      noteEvent('@holtkeeper explain this', { type: 'DiffNote' }),
    )
    expect(response.status).toBe(202)
    expect((await jobs())[0]?.options).toEqual({ mergeRequest: 7, replies: true })
    expect(notes).toEqual([])
  })

  test('unknown commands answer with help', async () => {
    expect(await ignored(await hook('Note Hook', noteEvent('/holtkeeper release')))).toBe(
      'unknown command release',
    )
    expect(await ignored(await hook('Note Hook', noteEvent('/holtkeeper verify ABC')))).toContain(
      'unknown command verify',
    )
    expect(notes.at(-1)?.body).toContain('Unknown command `verify`')
  })

  test('replies to command answers are left alone', async () => {
    discussions = [
      {
        id: 'disc-1',
        resolvable: true,
        resolved: false,
        notes: [
          {
            id: 1,
            author: 'holtkeeper',
            body: 'Deploying <!-- holtkeeper:chat -->',
            createdAt: '',
            system: false,
          },
          { id: 2, author: 'jane', body: 'Thanks', createdAt: '', system: false },
        ],
      },
    ]
    expect(
      await ignored(await hook('Note Hook', noteEvent('Thanks', { type: 'DiscussionNote' }))),
    ).toContain('not started by Holtkeeper')
  })

  test('a reply in our thread queues an interactive reply job', async () => {
    discussions = [
      {
        id: 'disc-1',
        resolvable: true,
        resolved: false,
        notes: [
          {
            id: 1,
            author: 'holtkeeper',
            body: 'Bug <!-- holtkeeper:review id=x -->',
            createdAt: '',
            system: false,
          },
          { id: 2, author: 'jane', body: 'Why?', createdAt: '', system: false },
        ],
      },
    ]
    expect(await ignored(await hook('Note Hook', noteEvent('Why?', { type: 'DiffNote' })))).toBe(
      'reply does not mention the bot',
    )
    const response = await hook(
      'Note Hook',
      noteEvent('Why is this a bug, @holtkeeper?', { type: 'DiffNote' }),
    )
    expect(response.status).toBe(202)
    expect(await jobs()).toEqual([
      {
        analyzer: 'review',
        ref: undefined,
        options: { mergeRequest: 7, replies: true },
        trigger: 'command',
      },
    ])
    const [job] = await store.jobs.list()
    expect(job?.runAfter).toBe('2026-10-30T12:01:00.000Z')
    await Bun.sleep(0)
    expect(marks).toEqual([{ noteId: 1244, mark: 'seen' }])
  })

  test('replies in several threads share one waiting job, a running one does not cover them', async () => {
    discussions = [ourThread('disc-1'), ourThread('disc-2')]
    expect((await replyHook('disc-1', 11)).status).toBe(202)
    expect((await replyHook('disc-2', 12)).status).toBe(202)
    expect(await store.jobs.list()).toHaveLength(1)
    const list = store.jobs.list.bind(store.jobs)
    store.jobs.list = async (query) =>
      (await list(query)).map((job) => ({
        ...job,
        options: Object.fromEntries(Object.entries(job.options).toReversed()),
      }))
    expect((await replyHook('disc-2', 14)).status).toBe(202)
    store.jobs.list = list
    expect(await store.jobs.list()).toHaveLength(1)
    await Bun.sleep(0)
    expect(marks.map((mark) => mark.noteId)).toEqual([11, 12, 14])

    const claimed = await store.jobs.claim('worker-1', '2026-10-30T12:05:00.000Z')
    expect(claimed?.options).toEqual({ mergeRequest: 7, replies: true })
    expect((await replyHook('disc-1', 13)).status).toBe(202)
    expect((await store.jobs.list()).map((job) => job.status).toSorted()).toEqual([
      'queued',
      'running',
    ])
  })

  test('ignores other threads, plain comments and our own notes', async () => {
    discussions = [
      {
        id: 'disc-1',
        resolvable: true,
        resolved: false,
        notes: [
          { id: 1, author: 'bob', body: 'Hm', createdAt: '', system: false },
          { id: 2, author: 'jane', body: 'Yes', createdAt: '', system: false },
        ],
      },
    ]
    expect(
      await ignored(await hook('Note Hook', noteEvent('Yes', { type: 'DiffNote' }))),
    ).toContain('not started by Holtkeeper')
    expect(await ignored(await hook('Note Hook', noteEvent('LGTM')))).toContain(
      'does not mention the bot',
    )
    expect(
      await ignored(await hook('Note Hook', noteEvent('/holtkeeper review', {}, 'holtkeeper'))),
    ).toContain('bot')
    expect(
      await ignored(
        await hook(
          'Note Hook',
          noteEvent('Still applies <!-- holtkeeper:review reply -->', { type: 'DiffNote' }),
        ),
      ),
    ).toContain('bot')
    expect(
      await ignored(
        await hook('Note Hook', {
          ...noteEvent('x'),
          object_attributes: { ...noteEvent('x').object_attributes, noteable_type: 'Issue' },
        }),
      ),
    ).toContain('not on a merge request')
    expect(await jobs()).toEqual([])
  })

  test('a repository that offers nothing posts nothing on its own but answers thread replies', async () => {
    await store.settings.put({
      id: 'quiet',
      key: 'mergeRequests.review',
      scope: { repos: ['work:games/*'] },
      value: { mode: 'requested', offer: false, reason: 'Values only' },
      secret: false,
      updatedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(
      await ignored(await hook('Merge Request Hook', mergeRequestEvent({ action: 'open' }))),
    ).toContain('nothing is offered')
    expect(notes).toEqual([])
    discussions = [
      {
        id: 'disc-1',
        resolvable: true,
        resolved: false,
        notes: [
          {
            id: 1,
            author: 'holtkeeper',
            body: 'Bug <!-- holtkeeper:review id=x -->',
            createdAt: '',
            system: false,
          },
          { id: 2, author: 'jane', body: 'Why?', createdAt: '', system: false },
        ],
      },
    ]
    await hook('Note Hook', noteEvent('Why, @holtkeeper?', { type: 'DiffNote' }))
    expect((await jobs()).map((job) => job.analyzer)).toEqual(['review'])
  })

  test('repo.analyzers cannot turn the review off', async () => {
    await store.settings.put({
      id: 'off',
      key: 'repo.analyzers',
      scope: { repos: ['work:games/*'] },
      value: { off: ['review'] },
      secret: false,
      updatedAt: '2026-10-01T00:00:00.000Z',
    })
    await hook('Merge Request Hook', mergeRequestEvent({ action: 'open' }))
    expect((await jobs()).map((job) => job.analyzer)).toEqual(['review'])
  })
})
