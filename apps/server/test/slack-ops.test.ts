import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'

import type { Agent } from '@holtkeeper/agent'
import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { GitForge, MergeRequest, Pipeline, PipelineJob } from '@holtkeeper/forge'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import type { ServerDeps } from '../src/context.ts'
import { slackOpsServiceFor } from '../src/slack-ops/service.ts'
import { advanceSlackWatchers } from '../src/slack-ops/watchers.ts'
import { SLACK_CONNECTION_KEY } from '../src/slack/connection.ts'

const SIGNING_SECRET = 'slack-ops-signing-secret'
const NOW_ISO = '2026-12-22T10:00:00.000Z'
const NOW_SEC = Math.floor(Date.parse(NOW_ISO) / 1000)

const signSlack = (body: string) => ({
  'x-slack-request-timestamp': String(NOW_SEC),
  'x-slack-signature': `v0=${createHmac('sha256', SIGNING_SECRET)
    .update(`v0:${NOW_SEC}:${body}`)
    .digest('hex')}`,
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const makeRepoKey = (path: string, ref: string) => `${path}:${ref}`

describe('Slack release and deploy agent', () => {
  test('handles colloquial multi-project release MR, watcher promotion, minor bump button, tag deploy and notable job reporting', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Release',
      email: 'alice@example.com',
      grants: [
        {
          scope: { all: true },
          actions: [
            'repos:read',
            'analyses:read',
            'analyses:run',
            'releases:read',
            'releases:run',
            'settings:read',
            'settings:write',
          ],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: NOW_ISO,
    })

    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test-token'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-alice',
    })

    const posted: {
      channel: string
      threadTs?: string
      ts: string
      text: string
      blocks?: readonly Record<string, unknown>[]
    }[] = []
    let msgSeq = 100

    const slackPoster = {
      post: async (input: {
        channel: string
        threadTs?: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        const ts = `${NOW_SEC}.${++msgSeq}`
        posted.push({ ...input, ts })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: {
        channel: string
        ts: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        const found = posted.find((p) => p.ts === input.ts)
        if (found) {
          found.text = input.text
          if (input.blocks) found.blocks = input.blocks
        }
        return { ok: true, ts: input.ts, channel: input.channel }
      },
    }

    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/auth.test')) {
        return json({ ok: true, bot_id: 'B1', user_id: 'U_BOT', team: 'Acme', team_id: 'T1' })
      }
      if (url.pathname.endsWith('/conversations.list')) {
        return json({
          ok: true,
          channels: [{ id: 'C_REL', name: 'releases', is_private: false, is_member: true }],
        })
      }
      if (url.pathname.endsWith('/users.info')) {
        return json({
          ok: true,
          user: {
            id: 'U_ALICE',
            name: 'alice',
            real_name: 'Alice Release',
            is_bot: false,
            profile: { email: 'alice@example.com' },
          },
        })
      }
      return json({ ok: false, error: 'unknown_endpoint' }, 404)
    }) as typeof fetch

    const mrState = new Map<string, MergeRequest & { headSha?: string }>()
    const createdMrs: { repo: string; squash?: boolean; autoMerge?: boolean }[] = []
    const createdTags: { repo: string; tag: string; ref: string }[] = []
    const playedJobs: string[] = []
    const pipelinesByRef = new Map<string, Pipeline[]>()
    const jobsByPipeline = new Map<string, PipelineJob[]>()

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {
        for (const path of ['acme/storefront-web', 'acme/checkout-api']) {
          yield {
            id: path,
            name: path.split('/')[1]!,
            path,
            defaultBranch: 'release',
            webUrl: `https://git.example.com/${path}`,
            cloneUrl: `https://git.example.com/${path}.git`,
            archived: false,
          }
        }
      },
      repoWebUrl: (path) => `https://git.example.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: path.split('/')[1]!,
        path,
        defaultBranch: 'release',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async (_repo, { ref }) => [
        {
          sha: `sha-${ref}-1`,
          parents: [],
          title: 'feat(cart): ABC-101 support promo codes',
          message: 'feat(cart): ABC-101 support promo codes',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: NOW_ISO,
        },
      ],
      listTags: async () => [{ name: 'v1.2.3', sha: 'tag-sha-1', committedAt: NOW_ISO }],
      findMergeRequest: async (repo) => mrState.get(repo),
      getMergeRequest: async (repo) => {
        const mr = mrState.get(repo)
        if (!mr) throw new Error(`missing MR for ${repo}`)
        return { ...mr, headSha: mr.headSha ?? '' }
      },
      createMergeRequest: async (repo, input) => {
        const mr: MergeRequest & { headSha?: string } = {
          id: createdMrs.length + 10,
          title: input.title,
          description: input.description ?? '',
          sourceBranch: input.sourceBranch,
          targetBranch: input.targetBranch,
          state: 'open',
          draft: false,
          labels: [],
          author: 'holtkeeper-bot',
          webUrl: `https://git.example.com/${repo}/-/merge_requests/${createdMrs.length + 10}`,
          headSha: `head-${repo}`,
        }
        mrState.set(repo, mr)
        createdMrs.push({ repo, squash: input.squash })
        return mr
      },
      setMergeRequestAutoMerge: async (repo) => {
        const rec = createdMrs.find((m) => m.repo === repo)
        if (rec) rec.autoMerge = true
        return { state: 'auto-merge-armed' }
      },
      createTag: async (repo, input) => {
        createdTags.push({ repo, tag: input.tag, ref: input.ref })
        return { name: input.tag, sha: `sha-${input.tag}`, committedAt: NOW_ISO }
      },
      listPipelines: async (repo, { ref }) =>
        pipelinesByRef.get(makeRepoKey(repo, ref ?? '')) ?? [],
      listJobs: async (repo, pipelineId) => jobsByPipeline.get(`${repo}#${pipelineId}`) ?? [],
      playJob: async (repo, jobId) => {
        const list = [...jobsByPipeline.entries()].find(([k]) => k.startsWith(`${repo}#`))?.[1]
        const job = list?.find((j) => j.id === jobId)
        if (!job) throw new Error(`missing job ${jobId}`)
        job.status = 'success'
        playedJobs.push(`${repo}:${job.name}`)
        return job
      },
      getJobLogTail: async (repo) =>
        repo === 'acme/checkout-api'
          ? 'Cloudflare purge failed: Bearer super-secret-token-value\nHTTP 502 Bad Gateway'
          : 'ok',
      updateMergeRequest: async (repo) => mrState.get(repo)!,
      commentOnMergeRequest: async () => {},
    }

    let agentMode: 'release-mr' | 'promote-tag' = 'release-mr'
    const testAgent: Agent = {
      name: 'test-slack-ops',
      async run(task) {
        const tools = new Map(task.toolsets!.flatMap((ts) => ts.tools).map((t) => [t.name, t]))
        const ctx = { dir: task.dir, signal: new AbortController().signal }
        if (agentMode === 'release-mr') {
          await tools.get('list_channel_projects')!.run({}, ctx)
          await tools.get('save_memory')!.run(
            {
              kind: 'alias',
              key: 'shopfront',
              value: 'work:acme/storefront-web',
              repo: 'work:acme/storefront-web',
            },
            ctx,
          )
          await tools.get('propose_operation')!.run(
            {
              kind: 'create-release-mr',
              items: [
                { repo: 'work:acme/storefront-web', sourceBranch: 'dev', targetBranch: 'release' },
                { repo: 'work:acme/checkout-api', sourceBranch: 'dev', targetBranch: 'release' },
              ],
            },
            ctx,
          )
        } else {
          await tools.get('propose_operation')!.run(
            {
              kind: 'create-version-tag',
              items: [
                {
                  repo: 'work:acme/storefront-web',
                  targetBranch: 'release',
                  bump: 'patch',
                  targetEnvironment: 'prod',
                },
                {
                  repo: 'work:acme/checkout-api',
                  targetBranch: 'release',
                  bump: 'patch',
                  targetEnvironment: 'prod',
                },
              ],
            },
            ctx,
          )
        }
        return { text: 'Please confirm the proposal card.', turns: 1 }
      },
    }

    const background: Promise<unknown>[] = []
    const flushBackground = async () => {
      while (background.length > 0) {
        const batch = background.splice(0)
        // oxlint-disable-next-line no-await-in-loop
        await Promise.all(batch)
      }
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => {
        const user = await store.users.getUser('u-alice')
        if (!user) return undefined
        return {
          id: user.id,
          name: user.name,
          ...(user.email ? { email: user.email } : {}),
          provider: 'test',
          grants: user.grants,
        }
      },
    }

    const config = parseConfig({
      server: {
        publicUrl: 'https://holtkeeper.example.com',
        auth,
        store,
        vaultKey: '0123456789abcdef0123456789abcdef',
      },
      forges: {
        work: {
          kind: 'gitlab',
          url: 'https://git.example.com',
          create: () => forge,
        },
      },
      fleet: {
        work: {
          include: ['acme/*'],
        },
      },
    })

    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      slackFetch,
      automaticAgentFor: async () => testAgent,
      onBackground: (work) => background.push(work),
      now: () => new Date(NOW_ISO),
    }

    const app = createApp(deps)

    const refreshRes = await app.request('http://localhost/api/slack/ops/channels/refresh', {
      method: 'POST',
    })
    expect(refreshRes.status).toBe(200)

    const patchRes = await app.request('http://localhost/api/slack/ops/channels/C_REL', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        scope: { repos: ['work:acme/*'] },
        notableJobPatterns: ['*cloudflare*'],
        playbook: 'Create release MRs with squash=false and promote with version tags.',
      }),
    })
    expect(patchRes.status).toBe(200)

    const sendEvent = async (event: Record<string, unknown>, eventId: string) => {
      const body = JSON.stringify({ type: 'event_callback', event_id: eventId, event })
      const res = await app.request('http://localhost/api/slack/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signSlack(body) },
        body,
      })
      expect(res.status).toBe(200)
      await flushBackground()
    }

    const sendInteraction = async (actionId: string, threadTs: string, messageTs: string) => {
      const payload = JSON.stringify({
        type: 'block_actions',
        user: { id: 'U_ALICE', name: 'alice' },
        channel: { id: 'C_REL' },
        message: { ts: messageTs, thread_ts: threadTs },
        actions: [{ action_id: actionId }],
      })
      const body = new URLSearchParams({ payload }).toString()
      const res = await app.request('http://localhost/api/slack/interactions', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...signSlack(body),
        },
        body,
      })
      expect(res.status).toBe(200)
      await flushBackground()
    }

    const rootTs = `${NOW_SEC}.1`
    await sendEvent(
      {
        type: 'message',
        channel: 'C_REL',
        channel_type: 'channel',
        user: 'U_ALICE',
        ts: rootTs,
        text: 'Please release shopfront and checkout API to release',
      },
      'ev-1',
    )

    const memories = await store.slackOps!.listMemories({ channelId: 'C_REL' })
    expect(memories.some((m) => m.kind === 'alias' && m.key === 'shopfront')).toBe(true)

    const mrCard = posted.at(-1)!
    const mrActionsBlock = mrCard.blocks!.find((b) => b.type === 'actions') as {
      elements: { action_id: string }[]
    }
    const mrApproveId = mrActionsBlock.elements.find((e) =>
      e.action_id.startsWith('slack_ops:approve:'),
    )!.action_id

    await sendInteraction(mrApproveId, rootTs, mrCard.ts)
    expect(createdMrs).toEqual([
      { repo: 'acme/storefront-web', squash: false, autoMerge: true },
      { repo: 'acme/checkout-api', squash: false, autoMerge: true },
    ])

    mrState.get('acme/storefront-web')!.state = 'merged'
    mrState.get('acme/checkout-api')!.state = 'merged'
    const mergeStep = await advanceSlackWatchers(deps)
    expect(mergeStep.advanced).toBe(2)

    pipelinesByRef.set(makeRepoKey('acme/storefront-web', 'release'), [
      {
        id: 101,
        ref: 'release',
        sha: 's1',
        status: 'success',
        webUrl: 'https://git.example.com/p/101',
      },
    ])
    pipelinesByRef.set(makeRepoKey('acme/checkout-api', 'release'), [
      {
        id: 102,
        ref: 'release',
        sha: 's2',
        status: 'success',
        webUrl: 'https://git.example.com/p/102',
      },
    ])
    const pipeStep = await advanceSlackWatchers(deps)
    expect(pipeStep.advanced).toBe(2)
    expect(posted.some((p) => p.text.includes('Next suggested version'))).toBe(true)

    agentMode = 'promote-tag'
    await sendEvent(
      {
        type: 'app_mention',
        channel: 'C_REL',
        user: 'U_ALICE',
        ts: `${NOW_SEC}.2`,
        thread_ts: rootTs,
        text: '<@U_BOT> promote both to prod',
      },
      'ev-2',
    )

    const tagCard = posted.at(-1)!
    const tagActionsBlock = tagCard.blocks!.find((b) => b.type === 'actions') as {
      elements: { action_id: string }[]
    }
    const minorBtn = tagActionsBlock.elements.find((e) => e.action_id.endsWith(':minor'))!.action_id
    const tagApproveBtn = tagActionsBlock.elements.find((e) =>
      e.action_id.startsWith('slack_ops:approve:'),
    )!.action_id

    await sendInteraction(minorBtn, rootTs, tagCard.ts)
    expect(JSON.stringify(tagCard.blocks)).toContain('v1.3.0')

    await sendInteraction(tagApproveBtn, rootTs, tagCard.ts)
    expect(createdTags).toEqual([
      { repo: 'acme/storefront-web', tag: 'v1.3.0', ref: 'release' },
      { repo: 'acme/checkout-api', tag: 'v1.3.0', ref: 'release' },
    ])

    pipelinesByRef.set(makeRepoKey('acme/storefront-web', 'v1.3.0'), [
      {
        id: 201,
        ref: 'v1.3.0',
        sha: 't1',
        status: 'running',
        webUrl: 'https://git.example.com/p/201',
      },
    ])
    jobsByPipeline.set('acme/storefront-web#201', [
      {
        id: 301,
        pipelineId: 201,
        name: 'deploy_prod',
        stage: 'deploy',
        status: 'manual',
        manual: true,
        webUrl: 'https://git.example.com/j/301',
      },
      {
        id: 302,
        pipelineId: 201,
        name: 'purge_cloudflare',
        stage: 'post',
        status: 'success',
        manual: false,
        webUrl: 'https://git.example.com/j/302',
      },
    ])
    pipelinesByRef.set(makeRepoKey('acme/checkout-api', 'v1.3.0'), [
      {
        id: 202,
        ref: 'v1.3.0',
        sha: 't2',
        status: 'running',
        webUrl: 'https://git.example.com/p/202',
      },
    ])
    jobsByPipeline.set('acme/checkout-api#202', [
      {
        id: 401,
        pipelineId: 202,
        name: 'deploy_prod',
        stage: 'deploy',
        status: 'manual',
        manual: true,
        webUrl: 'https://git.example.com/j/401',
      },
      {
        id: 402,
        pipelineId: 202,
        name: 'purge_cloudflare',
        stage: 'post',
        status: 'failed',
        manual: false,
        webUrl: 'https://git.example.com/j/402',
      },
    ])

    const deployStep = await advanceSlackWatchers(deps)
    expect(deployStep.advanced).toBe(2)
    expect(playedJobs.toSorted()).toEqual([
      'acme/checkout-api:deploy_prod',
      'acme/storefront-web:deploy_prod',
    ])

    const allText = posted.map((p) => p.text).join('\n')
    expect(allText).toContain('purge_cloudflare')
    expect(allText).toContain('succeeded')
    expect(allText).toContain('failed')
    expect(allText).not.toContain('super-secret-token-value')

    const activityRes = await app.request('http://localhost/api/slack/ops/activity')
    expect(activityRes.status).toBe(200)
    const activity = z
      .object({
        watchers: z.array(z.record(z.string(), z.unknown())),
        runs: z.array(z.record(z.string(), z.unknown())),
      })
      .parse(await activityRes.json())
    expect(activity.watchers.length).toBeGreaterThanOrEqual(4)
    expect(activity.runs.length).toBeGreaterThanOrEqual(4)
  })

  test('tracks processing emoji reactions, deduplicates message/mention pairs, coalesces burst replies on one thread, and streams simulator SSE progress', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Release',
      email: 'alice@example.com',
      grants: [
        {
          scope: { all: true },
          actions: [
            'repos:read',
            'analyses:read',
            'analyses:run',
            'releases:read',
            'releases:run',
            'settings:read',
            'settings:write',
          ],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: NOW_ISO,
    })
    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test-token'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-alice',
    })
    await store.slackOps!.putChannel({
      channelId: 'C_REL',
      name: 'releases',
      isPrivate: false,
      isMember: true,
      enabled: true,
      scope: { all: true },
      triggerMode: 'smart',
      allowChannelMembers: true,
      playbook: 'Release helper',
      notableJobPatterns: [],
      updatedAt: NOW_ISO,
    })

    const reactionLog: string[] = []
    const posted: { channel: string; threadTs?: string; text: string }[] = []
    let msgSeq = 0
    const slackApi = {
      addReaction: async ({ ts, name }: { channel: string; ts: string; name: string }) => {
        reactionLog.push(`+${name}@${ts}`)
        return { ok: true }
      },
      removeReaction: async ({ ts, name }: { channel: string; ts: string; name: string }) => {
        reactionLog.push(`-${name}@${ts}`)
        return { ok: true }
      },
    }
    const removedMessages: string[] = []
    const slackPoster = {
      post: async (input: { channel: string; threadTs?: string; text: string }) => {
        posted.push(input)
        return { ok: true, ts: `${NOW_SEC}.${++msgSeq}`, channel: input.channel }
      },
      update: async (input: { channel: string; ts: string; text: string }) => ({
        ok: true,
        ts: input.ts,
        channel: input.channel,
      }),
      remove: async (input: { channel: string; ts: string }) => {
        removedMessages.push(input.ts)
        return { ok: true }
      },
    }
    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/users.info')) {
        return json({
          ok: true,
          user: {
            id: 'U_ALICE',
            name: 'alice',
            real_name: 'Alice Release',
            is_bot: false,
            profile: { email: 'alice@example.com' },
          },
        })
      }
      return json({ ok: false, error: 'unknown_endpoint' }, 404)
    }) as typeof fetch

    let firstGateResolve: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      firstGateResolve = resolve
    })
    let firstStartedResolve: (() => void) | undefined
    const firstStarted = new Promise<void>((resolve) => {
      firstStartedResolve = resolve
    })
    let agentRuns = 0
    const promptsSeen: string[] = []

    const fakeAgent: Agent = {
      name: 'fake-coalesce',
      run: async (input) => {
        agentRuns += 1
        promptsSeen.push(input.prompt)
        const listTool = input.toolsets?.[0]?.tools.find((t) => t.name === 'list_channel_projects')
        await listTool?.run({}, { dir: input.dir, signal: new AbortController().signal })
        if (input.prompt.includes('lunch')) {
          const ignoreTool = input.toolsets?.[0]?.tools.find((t) => t.name === 'ignore_message')
          await ignoreTool?.run(
            { reason: 'Colleagues are talking, nothing for me here.' },
            { dir: input.dir, signal: new AbortController().signal },
          )
          return { text: '', turns: 1 }
        }
        if (agentRuns === 1) {
          firstStartedResolve?.()
          await firstGate
          return { text: '**Stale first reply**', turns: 1 }
        }
        return {
          text: [
            '**Updated status**',
            '| Repo | Version |',
            '|---|---|',
            '| `acme/web` | `1.2.0` |',
          ].join('\n'),
          turns: 1,
        }
      },
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-alice',
        name: 'Alice Release',
        email: 'alice@example.com',
        provider: 'test',
        grants: [
          {
            scope: { all: true },
            actions: [
              'repos:read',
              'analyses:read',
              'analyses:run',
              'releases:read',
              'releases:run',
              'settings:read',
              'settings:write',
            ],
          },
        ],
      }),
    }

    const deps: ServerDeps = {
      config: parseConfig({
        server: {
          publicUrl: 'https://holtkeeper.example.com',
          auth,
          store,
          vaultKey: '0123456789abcdef0123456789abcdef',
        },
        forges: {},
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackApi: () => slackApi,
      slackPoster: () => slackPoster,
      slackFetch,
      automaticAgentFor: async () => fakeAgent,
      now: () => new Date(NOW_ISO),
    }

    const service = slackOpsServiceFor(deps)
    await service.handleSlackMessage({
      channel: 'C_REL',
      ts: '1.1',
      user: 'U_ALICE',
      text: 'ok',
    })
    expect(reactionLog).toEqual([])

    const p1 = service.handleSlackMessage({
      channel: 'C_REL',
      ts: '10.1',
      user: 'U_ALICE',
      text: 'release web please',
      isMention: true,
    })
    const dup = service.handleSlackMessage({
      channel: 'C_REL',
      ts: '10.1',
      user: 'U_ALICE',
      text: 'release web please',
      isMention: false,
    })
    await firstStarted
    const p2 = service.handleSlackMessage({
      channel: 'C_REL',
      ts: '10.2',
      threadTs: '10.1',
      user: 'U_ALICE',
      text: 'actually only staging',
    })
    firstGateResolve?.()
    await Promise.all([p1, dup, p2])

    expect(agentRuns).toBe(2)
    expect(promptsSeen[1]).toContain('release web please')
    expect(promptsSeen[1]).toContain('actually only staging')
    expect(posted).toHaveLength(1)
    expect(posted[0]?.text).not.toContain('Stale first reply')
    expect(posted[0]?.text).not.toContain('|---|')
    expect(posted[0]?.text).toContain('*Updated status*')
    expect(posted[0]?.text).toContain('• `acme/web` — Version: `1.2.0`')
    expect(reactionLog).toContain('+hk-reviewing@10.1')
    expect(reactionLog).toContain('+hk-reviewing@10.2')
    expect(reactionLog).toContain('-hk-reviewing@10.1')
    expect(reactionLog).toContain('-hk-reviewing@10.2')
    expect(reactionLog.some((entry) => entry.includes('white_check_mark'))).toBe(false)

    await service.handleSlackMessage({
      channel: 'C_REL',
      ts: '10.3',
      threadTs: '10.1',
      user: 'U_ALICE',
      text: '<@U_BOB> lunch at noon?',
    })
    await service.handleSlackMessage({
      channel: 'C_REL',
      ts: '10.4',
      threadTs: '10.1',
      user: 'U_ALICE',
      text: '<@U_BOB> lunch then?',
    })
    const notes = posted.filter((p) => p.text.includes('Colleagues are talking'))
    expect(notes).toHaveLength(2)
    expect(notes[0]?.threadTs).toBe('10.1')
    expect(removedMessages).toEqual([`${NOW_SEC}.2`])
    expect(reactionLog).toContain('-hk-reviewing@10.4')

    const app = createApp(deps)
    const sseRes = await app.request('http://localhost/api/slack/ops/simulate/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelId: 'C_REL', text: 'check web' }),
    })
    expect(sseRes.status).toBe(200)
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream')
    const sseBody = await sseRes.text()
    expect(sseBody).toContain('event: progress')
    expect(sseBody).toContain('Checking 0 channel projects and aliases')
    expect(sseBody).toContain('event: result')
    expect(sseBody).toContain('• `acme/web` — Version: `1.2.0`')
  })
})
