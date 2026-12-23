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
import { selectTargetDeployJobs } from '../src/slack-ops/deploy-jobs.ts'
import { executeProposal } from '../src/slack-ops/executor.ts'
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

  test('shows in-progress state on Confirm, ignores double-clicks, syncs executed outcome to thread history, and reverts on failure', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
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
      scope: { repos: ['gl:acme/web'] },
      triggerMode: 'smart',
      allowChannelMembers: true,
      playbook: '',
      notableJobPatterns: [],
      updatedAt: NOW_ISO,
    })

    const cardUpdates: { ts: string; text: string; blocks?: readonly Record<string, unknown>[] }[] =
      []
    const posted: { ts: string; threadTs?: string; text: string }[] = []
    let seq = 0
    const slackPoster = {
      post: async (input: { channel: string; threadTs?: string; text: string }) => {
        const ts = `${NOW_SEC}.${++seq}`
        posted.push({
          ts,
          ...(input.threadTs ? { threadTs: input.threadTs } : {}),
          text: input.text,
        })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: {
        channel: string
        ts: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        cardUpdates.push({
          ts: input.ts,
          text: input.text,
          ...(input.blocks ? { blocks: input.blocks } : {}),
        })
        return { ok: true, ts: input.ts, channel: input.channel }
      },
    }

    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/users.info')) {
        return json({
          ok: true,
          user: { id: 'U_ALICE', name: 'alice', real_name: 'Alice Release', is_bot: false },
        })
      }
      return json({ ok: true })
    }) as typeof fetch

    let releaseCreateMr: (() => void) | undefined
    let mrStartedResolve: (() => void) | undefined
    const mrStarted = new Promise<void>((resolve) => {
      mrStartedResolve = resolve
    })
    let failMr = false
    let createMrCalls = 0

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {
        yield {
          id: 'acme/web',
          name: 'web',
          path: 'acme/web',
          defaultBranch: 'main',
          webUrl: 'https://git.example.com/acme/web',
          cloneUrl: 'https://git.example.com/acme/web.git',
          archived: false,
        }
      },
      repoWebUrl: (path) => `https://git.example.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: 'web',
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async () => [
        {
          sha: 'abc123',
          parents: [],
          title: 'feat(game): BAC-101 fix bet button',
          message: 'feat(game): BAC-101 fix bet button',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: '2026-12-21T14:25:00.000Z',
        },
      ],
      listTags: async () => [
        {
          name: 'v3.53.0',
          sha: 'abc123',
          committedAt: '2026-12-21T14:30:00.000Z',
          createdAt: '2026-12-21T14:30:00.000Z',
        },
      ],
      listDeployments: async () => [
        {
          id: 901,
          environment: 'prod',
          status: 'success',
          sha: 'abc123',
          ref: 'v3.53.0',
          createdAt: '2026-12-21T15:00:00.000Z',
          finishedAt: '2026-12-21T15:05:00.000Z',
        },
      ],
      findMergeRequest: async () => undefined,
      createMergeRequest: async (_repo, input) => {
        createMrCalls += 1
        if (failMr) throw new Error('GitLab 500')
        mrStartedResolve?.()
        await new Promise<void>((resolve) => {
          releaseCreateMr = resolve
        })
        return {
          id: 451,
          title: input.title,
          description: input.description ?? '',
          sourceBranch: input.sourceBranch,
          targetBranch: input.targetBranch,
          state: 'open',
          draft: false,
          labels: [],
          author: 'alice',
          webUrl: 'https://git.example.com/acme/web/-/merge_requests/451',
          headSha: 'abc123',
        }
      },
      setMergeRequestAutoMerge: async () => ({ state: 'auto-merge-armed' }),
      updateMergeRequest: async () => {
        throw new Error('unused')
      },
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
    }

    const promptsSeen: string[] = []
    const fakeAgent: Agent = {
      name: 'fake',
      run: async ({ prompt }) => {
        promptsSeen.push(prompt)
        return { text: 'Got it.', turns: 1 }
      },
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-alice',
        name: 'Alice Release',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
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
        forges: { gl: { create: () => forge } },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      slackFetch,
      automaticAgentFor: async () => fakeAgent,
      now: () => new Date(NOW_ISO),
    }

    await store.slackOps!.putThread({
      id: 'st-1',
      channelId: 'C_REL',
      threadTs: '20.1',
      repos: ['gl:acme/web'],
      state: {
        messages: [
          { role: 'user', author: 'Alice Release', text: 'release web', at: NOW_ISO },
          { role: 'assistant', text: 'Please confirm the card.', at: NOW_ISO },
        ],
        proposals: [
          {
            id: 'sp-confirm-1',
            kind: 'create-release-mr',
            status: 'pending',
            createdAt: NOW_ISO,
            requestedByName: 'Alice Release',
            items: [
              {
                repo: 'gl:acme/web',
                sourceBranch: 'development',
                targetBranch: 'main',
                squash: false,
                autoMerge: true,
                tasks: [],
              },
            ],
            notablePatterns: [],
            messageTs: '20.2',
          },
        ],
      },
      lastMessageAt: NOW_ISO,
      createdAt: NOW_ISO,
    })

    const service = slackOpsServiceFor(deps)
    const approvePayload = {
      type: 'block_actions',
      user: { id: 'U_ALICE', name: 'alice' },
      channel: { id: 'C_REL' },
      message: { ts: '20.2', thread_ts: '20.1' },
      actions: [{ action_id: 'slack_ops:approve:sp-confirm-1', value: 'sp-confirm-1' }],
    }

    const firstClick = service.handleInteraction(approvePayload)
    await mrStarted

    expect(cardUpdates).toHaveLength(1)
    expect(cardUpdates[0]?.text).toContain('In progress')
    expect(cardUpdates[0]?.blocks?.some((b) => b.type === 'actions')).toBe(false)

    const secondClick = service.handleInteraction(approvePayload)
    releaseCreateMr?.()
    await Promise.all([firstClick, secondClick])

    expect(createMrCalls).toBe(1)
    expect(cardUpdates).toHaveLength(2)
    expect(cardUpdates[1]?.text).toContain('Executed')
    expect(cardUpdates[1]?.blocks?.some((b) => b.type === 'actions')).toBe(false)

    await service.handleSlackMessage({
      channel: 'C_REL',
      ts: '20.3',
      threadTs: '20.1',
      user: 'U_ALICE',
      text: 'nice!',
    })
    expect(promptsSeen).toHaveLength(1)
    expect(promptsSeen[0]).toContain('Already handled proposals in this thread')
    expect(promptsSeen[0]).toContain('sp-confirm-1 (create-release-mr) [executed by Alice Release]')
    expect(promptsSeen[0]).toContain(
      'Created <https://git.example.com/acme/web/-/merge_requests/451|!451>',
    )
    expect(promptsSeen[0]).not.toContain('Pending confirmation proposals:')

    // Failure with no watchers reverts card back to pending so buttons reappear
    failMr = true
    await store.slackOps!.putThread({
      id: 'st-2',
      channelId: 'C_REL',
      threadTs: '30.1',
      repos: ['gl:acme/web'],
      state: {
        messages: [],
        proposals: [
          {
            id: 'sp-fail-1',
            kind: 'create-release-mr',
            status: 'pending',
            createdAt: NOW_ISO,
            requestedByName: 'Alice Release',
            items: [{ repo: 'gl:acme/web', tasks: [] }],
            notablePatterns: [],
            messageTs: '30.2',
          },
        ],
      },
      lastMessageAt: NOW_ISO,
      createdAt: NOW_ISO,
    })

    cardUpdates.length = 0
    await service.handleInteraction({
      type: 'block_actions',
      user: { id: 'U_ALICE', name: 'alice' },
      channel: { id: 'C_REL' },
      message: { ts: '30.2', thread_ts: '30.1' },
      actions: [{ action_id: 'slack_ops:approve:sp-fail-1', value: 'sp-fail-1' }],
    })
    expect(cardUpdates).toHaveLength(2)
    expect(cardUpdates[0]?.text).toContain('In progress')
    expect(cardUpdates[1]?.text).not.toContain('Executed')
    expect(cardUpdates[1]?.text).not.toContain('In progress')
    expect(cardUpdates[1]?.blocks?.some((b) => b.type === 'actions')).toBe(true)
  })

  test('inspects failed pipeline jobs with log tail and retries only latest failed jobs on Confirm', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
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
      scope: { repos: ['gl:acme/web'] },
      triggerMode: 'smart',
      allowChannelMembers: true,
      playbook: '',
      notableJobPatterns: [],
      updatedAt: NOW_ISO,
    })

    const posted: { ts: string; threadTs?: string; text: string }[] = []
    let seq = 0
    const slackPoster = {
      post: async (input: { channel: string; threadTs?: string; text: string }) => {
        const ts = `${NOW_SEC}.${++seq}`
        posted.push({
          ts,
          ...(input.threadTs ? { threadTs: input.threadTs } : {}),
          text: input.text,
        })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: { channel: string; ts: string; text: string }) => ({
        ok: true,
        ts: input.ts,
        channel: input.channel,
      }),
    }

    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/users.info')) {
        return json({
          ok: true,
          user: { id: 'U_ALICE', name: 'alice', real_name: 'Alice Release', is_bot: false },
        })
      }
      return json({ ok: true })
    }) as typeof fetch

    const retriedIds: number[] = []
    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {
        yield {
          id: 'acme/web',
          name: 'web',
          path: 'acme/web',
          defaultBranch: 'main',
          webUrl: 'https://git.example.com/acme/web',
          cloneUrl: 'https://git.example.com/acme/web.git',
          archived: false,
        }
      },
      repoWebUrl: (path) => `https://git.example.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: 'web',
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async () => [
        {
          sha: 'abc123',
          parents: [],
          title: 'feat(game): BAC-101 fix bet button',
          message: 'feat(game): BAC-101 fix bet button',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: '2026-12-21T14:25:00.000Z',
        },
      ],
      listTags: async () => [
        {
          name: 'v3.53.0',
          sha: 'abc123',
          committedAt: '2026-12-21T14:30:00.000Z',
          createdAt: '2026-12-21T14:30:00.000Z',
        },
      ],
      listDeployments: async () => [
        {
          id: 901,
          environment: 'prod',
          status: 'success',
          sha: 'abc123',
          ref: 'v3.53.0',
          createdAt: '2026-12-21T15:00:00.000Z',
          finishedAt: '2026-12-21T15:05:00.000Z',
        },
      ],
      findMergeRequest: async () => undefined,
      updateMergeRequest: async () => {
        throw new Error('unused')
      },
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [
        {
          id: 500,
          ref: 'main',
          sha: 'abc123',
          status: 'failed',
          webUrl: 'https://git.example.com/acme/web/-/pipelines/500',
        },
      ],
      listJobs: async () => [
        {
          id: 10,
          pipelineId: 500,
          name: 'build',
          stage: 'build',
          status: 'failed',
          webUrl: 'https://git.example.com/acme/web/-/jobs/10',
        },
        {
          id: 11,
          pipelineId: 500,
          name: 'build',
          stage: 'build',
          status: 'success',
          webUrl: 'https://git.example.com/acme/web/-/jobs/11',
        },
        {
          id: 12,
          pipelineId: 500,
          name: 'deploy-prod',
          stage: 'deploy',
          status: 'failed',
          webUrl: 'https://git.example.com/acme/web/-/jobs/12',
        },
      ],
      getJobLogTail: async (_repo, jobId) =>
        jobId === 12 ? 'ERROR: transient network timeout' : undefined,
      retryJob: async (_repo, jobId) => {
        retriedIds.push(jobId)
        return {
          id: jobId + 100,
          pipelineId: 500,
          name: 'deploy-prod',
          stage: 'deploy',
          status: 'pending',
          manual: false,
          webUrl: `https://git.example.com/acme/web/-/jobs/${jobId + 100}`,
        }
      },
    }

    let inspectedOutput = ''
    let releaseStateOutput = ''
    const fakeAgent: Agent = {
      name: 'fake',
      run: async ({ toolsets }) => {
        const tools = toolsets?.[0]?.tools ?? []
        const inspectTool = tools.find((t) => t.name === 'inspect_pipeline_status')!
        const releaseTool = tools.find((t) => t.name === 'inspect_release_state')!
        const proposeTool = tools.find((t) => t.name === 'propose_operation')!
        const ctx = { dir: process.cwd(), signal: new AbortController().signal }
        inspectedOutput = await inspectTool.run({ repo: 'acme/web', includeLogTail: true }, ctx)
        releaseStateOutput = await releaseTool.run({ repo: 'acme/web' }, ctx)
        await proposeTool.run(
          {
            kind: 'retry-pipeline',
            items: [{ repo: 'acme/web', pipelineId: 500, targetBranch: 'main' }],
          },
          ctx,
        )
        return { text: 'Found failed job deploy-prod. Confirm to retry.', turns: 2 }
      },
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-alice',
        name: 'Alice Release',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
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
        forges: { gl: { create: () => forge } },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      slackFetch,
      automaticAgentFor: async () => fakeAgent,
      now: () => new Date(NOW_ISO),
    }

    const service = slackOpsServiceFor(deps)
    await service.handleSlackMessage({
      channel: 'C_REL',
      ts: '40.1',
      user: 'U_ALICE',
      text: 'retry failed pipeline for web',
      isMention: true,
    })

    expect(inspectedOutput).toContain('transient network timeout')
    expect(inspectedOutput).toContain('"deploy-prod"')
    expect(releaseStateOutput).toContain('"currentVersionCreatedAt": "2026-12-21T14:30:00.000Z"')
    expect(releaseStateOutput).toContain('"recentVersions"')
    expect(releaseStateOutput).toContain('"environment": "prod"')
    expect(releaseStateOutput).toContain('"deployedAt": "2026-12-21T15:05:00.000Z"')
    expect(posted).toHaveLength(1)
    expect(posted[0]?.text).toContain('Confirm pipeline retry')

    const thread = await store.slackOps!.getThread('C_REL', '40.1')
    const state = thread?.state as { proposals: { id: string; messageTs?: string }[] }
    const proposal = state.proposals[0]!

    await service.handleInteraction({
      type: 'block_actions',
      user: { id: 'U_ALICE', name: 'alice' },
      channel: { id: 'C_REL' },
      message: { ts: proposal.messageTs ?? '40.2', thread_ts: '40.1' },
      actions: [{ action_id: `slack_ops:approve:${proposal.id}`, value: proposal.id }],
    })

    expect(retriedIds).toEqual([12])
    expect(posted.some((p) => p.text.includes('Retried 1 job') && p.text.includes('#112'))).toBe(
      true,
    )
    const watchers = await store.slackOps!.listWatchers({ channelId: 'C_REL', status: 'active' })
    expect(watchers).toHaveLength(1)
    expect(watchers[0]?.kind).toBe('branch-pipeline')
    expect((watchers[0]?.target as { pipelineId?: number } | undefined)?.pipelineId).toBe(500)
  })

  test('filters notable jobs by target environment and posts completion summary with tasks even when pipeline status stays manual', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test-token'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-alice',
    })

    const posted: { channel: string; threadTs?: string; text: string }[] = []
    let seq = 0
    const slackPoster = {
      post: async (input: { channel: string; threadTs?: string; text: string }) => {
        posted.push(input)
        return { ok: true, ts: `${NOW_SEC}.${++seq}`, channel: input.channel }
      },
      update: async (input: { channel: string; ts: string; text: string }) => ({
        ok: true,
        ts: input.ts,
        channel: input.channel,
      }),
    }

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      repoWebUrl: (path) => `https://git.example.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: 'game-frontend',
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async () => [],
      listTags: async () => [],
      findMergeRequest: async () => undefined,
      updateMergeRequest: async () => {
        throw new Error('unused')
      },
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [
        {
          id: 3233295450,
          ref: 'v3.53.0',
          sha: 'abc123',
          status: 'manual',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend/-/pipelines/3233295450',
        },
      ],
      listJobs: async () => [
        {
          id: 19216698548,
          pipelineId: 3233295450,
          name: 'cleanup:cloudflare:cache:preprod: [CF_GENERIC_TOKEN, wnf.rocks]',
          stage: 'cleanup',
          status: 'success',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend/-/jobs/19216698548',
        },
        {
          id: 19216698547,
          pipelineId: 3233295450,
          name: 'deploy:prod',
          stage: 'deploy',
          status: 'success',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend/-/jobs/19216698547',
        },
        {
          id: 19216698550,
          pipelineId: 3233295450,
          name: 'cleanup:cloudflare:cache:prod: [CF_GENERIC_TOKEN, winfinity.live]',
          stage: 'cleanup',
          status: 'success',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend/-/jobs/19216698550',
        },
        {
          id: 19216698551,
          pipelineId: 3233295450,
          name: 'cleanup:cloudflare:cache:prod: [CF_TLD_TOKEN, fastgame.am]',
          stage: 'cleanup',
          status: 'success',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend/-/jobs/19216698551',
        },
      ],
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-alice',
        name: 'Alice Release',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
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
        forges: { gl: { create: () => forge } },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      now: () => new Date(NOW_ISO),
    }

    await store.slackOps!.putWatcher({
      id: 'sw-prod-1',
      channelId: 'C_REL',
      threadTs: '50.1',
      status: 'active',
      kind: 'tag-deploy',
      repo: 'gl:wnf3/baccarat/game-frontend',
      target: {
        ref: 'v3.53.0',
        sha: 'abc123',
        targetEnvironment: 'prod',
        pipelineId: 3233295450,
        pipelineUrl: 'https://git.example.com/wnf3/baccarat/game-frontend/-/pipelines/3233295450',
        playedJobIds: [19216698547],
        notableReported: {},
        notablePatterns: ['*cloudflare*', '*cache*'],
        tasks: [{ key: 'BAC-101', title: 'Fix bet button' }],
      },
      createdBy: 'Jonas Otter',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    })

    const res = await advanceSlackWatchers(deps)
    expect(res.advanced).toBe(1)

    const allText = posted.map((p) => p.text).join('\n')
    expect(allText).not.toContain('preprod')
    expect(allText).toContain('cleanup:cloudflare:cache:prod')
    expect(allText).toContain(':large_green_circle:')
    expect(posted).toHaveLength(2)
    expect(posted[1]?.text).toContain('Deploy of `v3.53.0` to *prod* completed')
    expect(posted[1]?.text).toContain('Notable steps: 2/2 succeeded.')
    expect(posted[1]?.text).toContain('BAC-101')

    const updated = await store.slackOps!.getWatcher('sw-prod-1')
    expect(updated?.status).toBe('done')

    // Playbook templates CRUD
    const app = createApp(deps)
    const list1 = await app.request('http://localhost/api/slack/ops/templates')
    expect(list1.status).toBe(200)
    const body1 = (await list1.json()) as {
      templates: { id: string; name: string; builtIn?: boolean }[]
    }
    expect(body1.templates.some((t) => t.builtIn)).toBe(true)

    const createdRes = await app.request('http://localhost/api/slack/ops/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Release with jokes', playbook: 'Crack a joke.' }),
    })
    expect(createdRes.status).toBe(201)
    const created = (await createdRes.json()) as { id: string; name: string; playbook: string }
    expect(created.name).toBe('Release with jokes')

    const updatedRes = await app.request(`http://localhost/api/slack/ops/templates/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Release & deploy (with jokes)', playbook: 'Updated text.' }),
    })
    expect(updatedRes.status).toBe(200)
    expect(((await updatedRes.json()) as { name: string }).name).toBe(
      'Release & deploy (with jokes)',
    )

    const deletedRes = await app.request(`http://localhost/api/slack/ops/templates/${created.id}`, {
      method: 'DELETE',
    })
    expect(deletedRes.status).toBe(200)
  })

  test('mentions configured Slack user group when release MR needs developer approval before auto-merge', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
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
      scope: { repos: ['gl:acme/web'] },
      triggerMode: 'smart',
      allowChannelMembers: true,
      playbook:
        'If a release MR needs developer approval before auto-merge, tag @bct_frontend to approve it.',
      notableJobPatterns: [],
      updatedAt: NOW_ISO,
    })

    const posted: { ts: string; threadTs?: string; text: string }[] = []
    let seq = 0
    const slackPoster = {
      post: async (input: { channel: string; threadTs?: string; text: string }) => {
        const ts = `${NOW_SEC}.${++seq}`
        posted.push({
          ts,
          ...(input.threadTs ? { threadTs: input.threadTs } : {}),
          text: input.text,
        })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: { channel: string; ts: string; text: string }) => ({
        ok: true,
        ts: input.ts,
        channel: input.channel,
      }),
    }

    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/users.info')) {
        return json({
          ok: true,
          user: { id: 'U_ALICE', name: 'alice', real_name: 'Alice Release', is_bot: false },
        })
      }
      if (url.pathname.endsWith('/usergroups.list')) {
        return json({
          ok: true,
          usergroups: [{ id: 'S_BCT', handle: 'bct_frontend', name: 'BCT Frontend' }],
        })
      }
      return json({ ok: true })
    }) as typeof fetch

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      repoWebUrl: (path) => `https://git.example.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: 'web',
        path,
        defaultBranch: 'release',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async () => [],
      listTags: async () => [],
      findMergeRequest: async () => undefined,
      createMergeRequest: async (_repo, input) => ({
        id: 77,
        title: input.title,
        description: input.description ?? '',
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        state: 'open',
        draft: false,
        labels: [],
        author: 'alice',
        webUrl: 'https://git.example.com/acme/web/-/merge_requests/77',
        headSha: 'abc123',
      }),
      setMergeRequestAutoMerge: async () => ({
        state: 'auto-merge-armed',
        blockers: ['needs 1 approval from a developer'],
      }),
      updateMergeRequest: async () => {
        throw new Error('unused')
      },
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-alice',
        name: 'Alice Release',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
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
        forges: { gl: { create: () => forge } },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      slackFetch,
      now: () => new Date(NOW_ISO),
    }

    await store.slackOps!.putThread({
      id: 'st-approval',
      channelId: 'C_REL',
      threadTs: '60.1',
      repos: ['gl:acme/web'],
      state: {
        messages: [],
        proposals: [
          {
            id: 'sp-approval-1',
            kind: 'create-release-mr',
            status: 'pending',
            createdAt: NOW_ISO,
            requestedByName: 'Alice Release',
            items: [
              {
                repo: 'gl:acme/web',
                sourceBranch: 'dev',
                targetBranch: 'release',
                squash: false,
                autoMerge: true,
                tasks: [],
              },
            ],
            notablePatterns: [],
            messageTs: '60.2',
          },
        ],
      },
      lastMessageAt: NOW_ISO,
      createdAt: NOW_ISO,
    })

    const service = slackOpsServiceFor(deps)
    await service.handleInteraction({
      type: 'block_actions',
      user: { id: 'U_ALICE', name: 'alice' },
      channel: { id: 'C_REL' },
      message: { ts: '60.2', thread_ts: '60.1' },
      actions: [{ action_id: 'slack_ops:approve:sp-approval-1', value: 'sp-approval-1' }],
    })

    const summary = posted.find((p) => p.text.includes('!77'))
    expect(summary?.text).toContain('<!subteam^S_BCT|@bct_frontend>')
    expect(summary?.text).toContain('needs 1 approval from a developer')
  })

  test('restricts memory and activity routes to global settings:read while allowing channels', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })
    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-member',
        name: 'Regular Member',
        provider: 'test',
        grants: [
          {
            scope: { repos: ['gl:acme/web'] },
            actions: ['releases:read', 'settings:read'],
          },
        ],
      }),
    }
    const app = createApp({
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
      now: () => new Date(NOW_ISO),
    })

    expect((await app.request('/api/slack/ops/overview')).status).toBe(200)
    expect((await app.request('/api/slack/ops/channels')).status).toBe(200)
    expect((await app.request('/api/slack/ops/memories')).status).toBe(403)
    expect((await app.request('/api/slack/ops/activity')).status).toBe(403)
  })

  test('shows non-admins only Slack channels where they are a member, while admins see all channels', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.users.putUser({
      id: 'u-bob',
      name: 'Bob Member',
      email: 'bob@example.com',
      grants: [
        {
          scope: { repos: ['gl:acme/web'] },
          actions: ['releases:read', 'analyses:run'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: NOW_ISO,
    })

    await store.users.putUser({
      id: 'u-carol',
      name: 'Carol Unlinked',
      email: 'carol@example.com',
      grants: [
        {
          scope: { repos: ['gl:acme/web'] },
          actions: ['releases:read'],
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
      connectedBy: 'u-admin',
    })

    await Promise.all(
      [
        { id: 'C_FRONTEND', name: 'frontend', enabled: true },
        { id: 'C_BACKEND', name: 'backend', enabled: true },
        { id: 'C_RANDOM', name: 'random', enabled: false },
      ].map((ch) =>
        store.slackOps!.putChannel({
          channelId: ch.id,
          name: ch.name,
          isPrivate: false,
          isMember: true,
          enabled: ch.enabled,
          scope: { repos: ['gl:acme/web'] },
          triggerMode: 'smart',
          allowChannelMembers: false,
          playbook: '',
          notableJobPatterns: [],
          updatedAt: NOW_ISO,
        }),
      ),
    )

    await store.slackOps!.putWatcher({
      id: 'sw-fe',
      channelId: 'C_FRONTEND',
      threadTs: '1.1',
      repo: 'gl:acme/web',
      kind: 'mr-merge',
      status: 'active',
      target: { mrIid: 1 },
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    })
    await store.slackOps!.putWatcher({
      id: 'sw-be',
      channelId: 'C_BACKEND',
      threadTs: '2.1',
      repo: 'gl:acme/web',
      kind: 'mr-merge',
      status: 'active',
      target: { mrIid: 2 },
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    })

    let currentPrincipal:
      | {
          id: string
          name: string
          email?: string
          provider: string
          grants: {
            scope: { all?: boolean; repos?: string[] }
            actions: ('*' | 'releases:read' | 'analyses:run' | 'settings:read')[]
          }[]
        }
      | undefined

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => currentPrincipal,
    }

    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/auth.test')) {
        return json({ ok: true, bot_id: 'B1', user_id: 'U_BOT', team: 'Acme', team_id: 'T1' })
      }
      if (url.pathname.endsWith('/users.lookupByEmail')) {
        const email = url.searchParams.get('email')
        if (email === 'bob@example.com') {
          return json({
            ok: true,
            user: {
              id: 'U_BOB',
              name: 'bob',
              real_name: 'Bob Member',
              is_bot: false,
              profile: { email: 'bob@example.com' },
            },
          })
        }
        return json({ ok: false, error: 'users_not_found' })
      }
      if (url.pathname.endsWith('/users.conversations')) {
        const userId = url.searchParams.get('user')
        if (userId === 'U_BOB') {
          return json({
            ok: true,
            channels: [{ id: 'C_FRONTEND', name: 'frontend', is_private: false }],
          })
        }
        return json({ ok: true, channels: [] })
      }
      return json({ ok: true })
    }) as typeof fetch

    const app = createApp({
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
      slackFetch,
      now: () => new Date(NOW_ISO),
    })

    currentPrincipal = {
      id: 'u-bob',
      name: 'Bob Member',
      provider: 'test',
      grants: [{ scope: { repos: ['gl:acme/web'] }, actions: ['releases:read', 'analyses:run'] }],
    }

    const bobChannelsRes = await app.request('/api/slack/ops/channels')
    expect(bobChannelsRes.status).toBe(200)
    const bobChannels = (await bobChannelsRes.json()) as { channels: { channelId: string }[] }
    expect(bobChannels.channels.map((c) => c.channelId)).toEqual(['C_FRONTEND'])

    const bobOverviewRes = await app.request('/api/slack/ops/overview')
    expect(bobOverviewRes.status).toBe(200)
    const bobOverview = (await bobOverviewRes.json()) as {
      manifestYaml: string
      totals: { channels: number; activeChannels: number; activeWatchers: number; memories: number }
    }
    expect(bobOverview.totals).toEqual({
      channels: 1,
      activeChannels: 1,
      activeWatchers: 1,
      memories: 0,
    })
    expect(bobOverview.manifestYaml).toBe('')

    expect((await app.request('/api/slack/ops/channels/C_FRONTEND')).status).toBe(200)
    expect((await app.request('/api/slack/ops/channels/C_FRONTEND/inspect')).status).toBe(200)
    expect((await app.request('/api/slack/ops/channels/C_BACKEND')).status).toBe(403)
    expect((await app.request('/api/slack/ops/channels/C_BACKEND/inspect')).status).toBe(403)
    expect(
      (
        await app.request('/api/slack/ops/simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channelId: 'C_BACKEND', text: 'status' }),
        })
      ).status,
    ).toBe(403)

    currentPrincipal = {
      id: 'u-carol',
      name: 'Carol Unlinked',
      email: 'carol@example.com',
      provider: 'test',
      grants: [{ scope: { repos: ['gl:acme/web'] }, actions: ['releases:read'] }],
    }
    const carolChannels = (await (await app.request('/api/slack/ops/channels')).json()) as {
      channels: { channelId: string }[]
    }
    expect(carolChannels.channels).toEqual([])

    currentPrincipal = {
      id: 'u-admin',
      name: 'Admin User',
      email: 'admin-not-in-slack@example.com',
      provider: 'test',
      grants: [{ scope: { all: true }, actions: ['settings:read'] }],
    }
    const adminChannels = (await (await app.request('/api/slack/ops/channels')).json()) as {
      channels: { channelId: string }[]
    }
    expect(adminChannels.channels.map((c) => c.channelId).toSorted()).toEqual([
      'C_BACKEND',
      'C_FRONTEND',
      'C_RANDOM',
    ])
    const adminOverview = (await (await app.request('/api/slack/ops/overview')).json()) as {
      manifestYaml: string
      totals: { channels: number; activeChannels: number; activeWatchers: number }
    }
    expect(adminOverview.totals).toMatchObject({
      channels: 3,
      activeChannels: 2,
      activeWatchers: 2,
    })
    expect(adminOverview.manifestYaml).toContain('display_information:')
  })

  test('selects exact deploy jobs over auxiliary post-deploy steps, auto-plays after upstream build, and deduplicates watchers without duplicate completion posts', async () => {
    const reverseOrderedJobs: PipelineJob[] = [
      {
        id: 19252630160,
        pipelineId: 3238369351,
        name: 'slack:changelog:preprod',
        stage: 'notify',
        status: 'pending',
        manual: false,
        webUrl: 'https://git.example.com/j/19252630160',
      },
      {
        id: 19252630159,
        pipelineId: 3238369351,
        name: 'deploy:prod-gcp',
        stage: 'deploy',
        status: 'manual',
        manual: true,
        webUrl: 'https://git.example.com/j/19252630159',
      },
      {
        id: 19252630158,
        pipelineId: 3238369351,
        name: 'deploy:prod',
        stage: 'deploy',
        status: 'manual',
        manual: true,
        webUrl: 'https://git.example.com/j/19252630158',
      },
      {
        id: 19252630156,
        pipelineId: 3238369351,
        name: 'cleanup:cloudflare:cache:preprod: [CF_TLD_TOKEN, CF_TLD_ACCOUNT]',
        stage: 'cleanup',
        status: 'pending',
        manual: false,
        webUrl: 'https://git.example.com/j/19252630156',
      },
      {
        id: 19252630155,
        pipelineId: 3238369351,
        name: 'cleanup:cloudflare:cache:preprod: [CF_GENERIC_TOKEN, CF_GENERIC_ACCOUNT, wnf.rocks]',
        stage: 'cleanup',
        status: 'pending',
        manual: false,
        webUrl: 'https://git.example.com/j/19252630155',
      },
      {
        id: 19252630153,
        pipelineId: 3238369351,
        name: 'deploy:preprod',
        stage: 'deploy',
        status: 'pending',
        manual: true,
        webUrl: 'https://git.example.com/j/19252630153',
      },
      {
        id: 19252630151,
        pipelineId: 3238369351,
        name: 'build:branch',
        stage: 'build',
        status: 'running',
        manual: false,
        webUrl: 'https://git.example.com/j/19252630151',
      },
      {
        id: 19252630150,
        pipelineId: 3238369351,
        name: 'deploy:cache:values',
        stage: 'prepare',
        status: 'success',
        manual: false,
        webUrl: 'https://git.example.com/j/19252630150',
      },
    ]

    expect(
      selectTargetDeployJobs(reverseOrderedJobs, { targetEnvironment: 'preprod' }).map((j) => j.id),
    ).toEqual([19252630153])
    expect(
      selectTargetDeployJobs(reverseOrderedJobs, { targetEnvironment: 'prod' }).map((j) => j.id),
    ).toEqual([19252630158])
    expect(
      selectTargetDeployJobs(reverseOrderedJobs, { targetEnvironment: 'prod-gcp' }).map(
        (j) => j.id,
      ),
    ).toEqual([19252630159])
    expect(
      selectTargetDeployJobs(
        reverseOrderedJobs.filter((j) => j.name !== 'deploy:prod'),
        { targetEnvironment: 'prod' },
      ),
    ).toEqual([])

    const multiStepJobs: PipelineJob[] = [
      {
        id: 502,
        pipelineId: 900,
        name: 'deploy:preprod:app',
        stage: 'deploy',
        status: 'pending',
        manual: true,
        webUrl: 'https://git.example.com/j/502',
      },
      {
        id: 501,
        pipelineId: 900,
        name: 'deploy:preprod:migrate',
        stage: 'deploy',
        status: 'manual',
        manual: true,
        webUrl: 'https://git.example.com/j/501',
      },
    ]
    expect(
      selectTargetDeployJobs(multiStepJobs, { targetEnvironment: 'preprod' }).map((j) => j.id),
    ).toEqual([501, 502])

    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test-token'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-varvara',
    })

    const channel = {
      channelId: 'C_SKY',
      name: 'sky-jumper',
      isPrivate: false,
      isMember: true,
      enabled: true,
      scope: { repos: ['gl:wnf3/sky-jumper/game-frontend'] },
      triggerMode: 'smart' as const,
      allowChannelMembers: true,
      playbook: '',
      notableJobPatterns: ['*cloudflare*', '*cache*'],
      updatedAt: NOW_ISO,
    }
    await store.slackOps!.putChannel(channel)

    const posted: { ts: string; channel: string; threadTs?: string; text: string }[] = []
    let seq = 0
    const slackPoster = {
      post: async (input: { channel: string; threadTs?: string; text: string }) => {
        const ts = `${NOW_SEC}.${++seq}`
        posted.push({ ts, ...input })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: { channel: string; ts: string; text: string }) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        const existing = posted.find((p) => p.ts === input.ts)
        if (existing) existing.text = input.text
        return { ok: true, ts: input.ts, channel: input.channel }
      },
    }

    let pipelineStatus: Pipeline['status'] = 'running'
    const liveJobs: PipelineJob[] = reverseOrderedJobs.map((j) => ({ ...j }))
    const playedJobIds: number[] = []

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      repoWebUrl: (path) => `https://git.example.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: 'game-frontend',
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async () => [],
      listTags: async () => [],
      findMergeRequest: async () => undefined,
      updateMergeRequest: async () => {
        throw new Error('unused')
      },
      commentOnMergeRequest: async () => {},
      createTag: async (_repo, input) => ({
        name: input.tag,
        sha: 'sha-v1.9.0',
        committedAt: NOW_ISO,
      }),
      listPipelines: async () => [
        {
          id: 3238369351,
          ref: 'v1.9.0',
          sha: 'sha-v1.9.0',
          status: pipelineStatus,
          webUrl: 'https://git.example.com/wnf3/sky-jumper/game-frontend/-/pipelines/3238369351',
        },
      ],
      listJobs: async () => liveJobs,
      playJob: async (_repo, jobId) => {
        playedJobIds.push(jobId)
        const found = liveJobs.find((j) => j.id === jobId)
        if (!found) throw new Error(`missing job ${jobId}`)
        found.status = 'running'
        return { ...found }
      },
    }

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async () => ({
        id: 'u-varvara',
        name: 'Varvara Leuhina',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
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
        forges: { gl: { create: () => forge } },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      now: () => new Date(NOW_ISO),
    }

    const threadTs = '77.1'
    const tagOutcome = await executeProposal(deps, {
      channel,
      threadTs,
      actor: { slackUserId: 'U_VARVARA', name: 'Varvara Leuhina' },
      poster: slackPoster,
      proposal: {
        id: 'sp-tag-v190',
        kind: 'create-version-tag',
        status: 'pending',
        createdAt: NOW_ISO,
        requestedByName: 'Varvara Leuhina',
        notablePatterns: ['*cloudflare*', '*cache*'],
        items: [
          {
            repo: 'gl:wnf3/sky-jumper/game-frontend',
            targetBranch: 'main',
            tag: 'v1.9.0',
            nextVersion: '1.9.0',
            currentVersion: '1.8.0',
            bump: 'minor',
            targetEnvironment: 'preprod',
            tasks: [{ key: 'SKY-933' }, { key: 'SKY-923' }],
          },
        ],
      },
    })

    expect(tagOutcome.errors).toEqual([])
    expect(playedJobIds).toEqual([])
    expect(tagOutcome.watchers).toHaveLength(1)
    const initialWatcherId = tagOutcome.watchers[0]!.id

    const tick1 = await advanceSlackWatchers(deps)
    expect(tick1.advanced).toBe(1)
    expect(playedJobIds).toEqual([])
    const statusAfterTick1 = posted.find((p) => p.ts === tagOutcome.watchers[0]!.statusMessageTs)!
    expect(statusAfterTick1.text).toContain('waiting for build before deploy')
    expect(statusAfterTick1.text).toContain('`deploy:preprod`')
    expect(statusAfterTick1.text).not.toContain('`slack:changelog:preprod`')
    expect(statusAfterTick1.text).not.toContain('`deploy:prod`')

    const retriggerOutcome = await executeProposal(deps, {
      channel,
      threadTs,
      actor: { slackUserId: 'U_JONAS', name: 'Jonas Otter' },
      poster: slackPoster,
      proposal: {
        id: 'sp-deploy-v190',
        kind: 'trigger-deploy',
        status: 'pending',
        createdAt: NOW_ISO,
        requestedByName: 'Jonas Otter',
        notablePatterns: ['*cloudflare*', '*cache*'],
        items: [
          {
            repo: 'gl:wnf3/sky-jumper/game-frontend',
            tag: 'v1.9.0',
            targetEnvironment: 'preprod',
            tasks: [{ key: 'SKY-933' }, { key: 'SKY-923' }],
          },
        ],
      },
    })
    expect(retriggerOutcome.errors).toEqual([])
    expect(retriggerOutcome.lines[0]).toContain('Queued auto-trigger for `deploy:preprod`')

    const activeWatchers = await store.slackOps!.listWatchers({
      channelId: 'C_SKY',
      status: 'active',
    })
    expect(activeWatchers).toHaveLength(1)
    expect(activeWatchers[0]?.id).toBe(initialWatcherId)

    liveJobs.find((j) => j.name === 'build:branch')!.status = 'success'
    liveJobs.find((j) => j.name === 'deploy:preprod')!.status = 'manual'
    pipelineStatus = 'manual'

    const tick2 = await advanceSlackWatchers(deps)
    expect(tick2.advanced).toBe(1)
    expect(playedJobIds).toEqual([19252630153])

    liveJobs.find((j) => j.name === 'deploy:preprod')!.status = 'success'
    for (const job of liveJobs) {
      if (job.name.startsWith('cleanup:cloudflare:cache:preprod')) {
        job.status = 'running'
      }
    }
    await advanceSlackWatchers(deps)
    expect((await store.slackOps!.getWatcher(initialWatcherId))?.status).toBe('active')

    for (const job of liveJobs) {
      if (job.name.startsWith('cleanup:cloudflare:cache:preprod')) {
        job.status = 'success'
      }
    }
    await Promise.all([
      advanceSlackWatchers(deps),
      advanceSlackWatchers(deps, { repo: 'gl:wnf3/sky-jumper/game-frontend' }),
      advanceSlackWatchers(deps),
    ])

    const completionPosts = posted.filter((p) =>
      p.text.includes('Deploy of `v1.9.0` to *preprod* completed'),
    )
    expect(completionPosts).toHaveLength(1)
    expect(completionPosts[0]?.text).toContain('Notable steps: 3/3 succeeded.')
    expect(completionPosts[0]?.text).toContain('`SKY-933`')
    expect((await store.slackOps!.getWatcher(initialWatcherId))?.status).toBe('done')
    expect(
      await store.slackOps!.listWatchers({ channelId: 'C_SKY', status: 'active' }),
    ).toHaveLength(0)
  })

  test('resolves subteam mentions from channel history when usergroups:read is missing, enforces mention-only inside threads, and posts New release card on MR merge', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    await store.kv!.set(SLACK_CONNECTION_KEY, {
      botToken: await vault.seal('xoxb-test-token'),
      signingSecret: await vault.seal(SIGNING_SECRET),
      connectedAt: NOW_ISO,
      connectedBy: 'u-admin',
    })

    const channel = {
      channelId: 'C_BCT_REL',
      name: 'baccarat-release',
      isPrivate: true,
      isMember: true,
      enabled: true,
      mode: 'playbook' as const,
      scope: { repos: ['gl:wnf3/andar-bahar/game-frontend'] },
      triggerMode: 'mention' as const,
      allowChannelMembers: true,
      playbook: 'If a release MR needs approval, tag @bct_frontend to approve it.',
      notableJobPatterns: [],
      updatedAt: NOW_ISO,
    }
    await store.slackOps!.putChannel(channel)

    const posted: {
      ts: string
      channel: string
      threadTs?: string
      text: string
      blocks?: readonly Record<string, unknown>[]
    }[] = []
    let seq = 0
    const slackPoster = {
      post: async (input: {
        channel: string
        threadTs?: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        const ts = `${NOW_SEC}.${++seq}`
        posted.push({ ts, ...input })
        return { ok: true, ts, channel: input.channel }
      },
      update: async (input: {
        channel: string
        ts: string
        text: string
        blocks?: readonly Record<string, unknown>[]
      }) => {
        const existing = posted.find((p) => p.ts === input.ts)
        if (existing) {
          existing.text = input.text
          if (input.blocks) existing.blocks = input.blocks
        }
        return { ok: true, ts: input.ts, channel: input.channel }
      },
    }

    const slackFetch: typeof fetch = (async (input) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(rawUrl)
      if (url.pathname.endsWith('/auth.test')) {
        return json({ ok: true, bot_id: 'B1', user_id: 'U_BOT', team: 'Wnf', team_id: 'T1' })
      }
      if (url.pathname.endsWith('/usergroups.list')) {
        return json({ ok: false, error: 'missing_scope' })
      }
      if (url.pathname.endsWith('/users.list')) {
        return json({
          ok: true,
          members: [
            { id: 'U_JONAS', name: 'jonas.otter', real_name: 'Jonas Otter', is_bot: false },
          ],
        })
      }
      if (url.pathname.endsWith('/users.info')) {
        return json({
          ok: true,
          user: { id: 'U_JONAS', name: 'jonas.otter', real_name: 'Jonas Otter', is_bot: false },
        })
      }
      if (url.pathname.endsWith('/conversations.history')) {
        return json({
          ok: true,
          messages: [
            {
              ts: '1797411163.1',
              user: 'U_VARVARA',
              text: '<!subteam^S056VFAQY0P> please release DragonTiger',
            },
            ...posted
              .filter((p) => !p.threadTs)
              .map((p) => ({ ts: p.ts, bot_id: 'B1', text: p.text })),
          ],
        })
      }
      return json({ ok: true })
    }) as typeof fetch

    let mrMerged = false
    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      repoWebUrl: (path) => `https://gitlab.com/${path}`,
      getRepository: async (path) => ({
        id: path,
        name: 'game-frontend',
        path,
        defaultBranch: 'main',
        webUrl: `https://gitlab.com/${path}`,
        cloneUrl: `https://gitlab.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      listCommits: async (_repo, { since }) =>
        since
          ? [
              {
                sha: '3b3b41a9b2ba584c78867821ad67050393706131',
                parents: ['d45160d4bb80a28ed198da2c93fa2b6f566a02e3'],
                title: 'feat: [ABH-885] spectator view for demo sessions',
                message: 'feat: [ABH-885] spectator view for demo sessions',
                authorName: 'Dev',
                authorEmail: 'dev@example.com',
                authoredAt: NOW_ISO,
              },
              {
                sha: '2a2b41a9b2ba584c78867821ad67050393706132',
                parents: ['d45160d4bb80a28ed198da2c93fa2b6f566a02e3'],
                title: 'fix: [ABH-710] rollback declined bets on unprocessable entity error',
                message: 'fix: [ABH-710] rollback declined bets on unprocessable entity error',
                authorName: 'Dev',
                authorEmail: 'dev@example.com',
                authoredAt: NOW_ISO,
              },
            ]
          : [
              {
                sha: '3b3b41a9b2ba584c78867821ad67050393706131',
                parents: [],
                title: 'feat: [ABH-885] spectator view for demo sessions',
                message: 'feat: [ABH-885] spectator view for demo sessions',
                authorName: 'Dev',
                authorEmail: 'dev@example.com',
                authoredAt: NOW_ISO,
              },
            ],
      listTags: async () => [
        {
          name: 'v1.27.0',
          sha: 'd45160d4bb80a28ed198da2c93fa2b6f566a02e3',
          committedAt: '2026-12-14T10:31:08.000Z',
        },
      ],
      findMergeRequest: async () => undefined,
      createMergeRequest: async (_repo, input) => ({
        id: 397,
        title: input.title,
        description: input.description ?? '',
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        state: 'open',
        draft: false,
        labels: [],
        author: 'bot',
        webUrl: 'https://gitlab.com/wnf3/andar-bahar/game-frontend/-/merge_requests/397',
        headSha: '3395de4b62c6a80c683db09b2e1514710ab324fe',
      }),
      getMergeRequest: async () => ({
        id: 397,
        title: 'Release',
        description: '',
        sourceBranch: 'development',
        targetBranch: 'main',
        state: mrMerged ? 'merged' : 'open',
        draft: false,
        labels: [],
        author: 'bot',
        webUrl: 'https://gitlab.com/wnf3/andar-bahar/game-frontend/-/merge_requests/397',
        headSha: '3395de4b62c6a80c683db09b2e1514710ab324fe',
      }),
      setMergeRequestAutoMerge: async () => ({
        state: 'auto-merge-armed',
        blockers: ['needs 1 approval from a developer'],
      }),
      updateMergeRequest: async () => {
        throw new Error('unused')
      },
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
    }

    let agentRuns = 0
    const fakeAgent: Agent = {
      name: 'test-agent',
      async run(task) {
        if (task.output) {
          return {
            text: '',
            turns: 1,
            output: {
              packages: [
                {
                  name: 'wnf3/andar-bahar/game-frontend',
                  overview:
                    'Adds spectator mode for demo sessions and fixes declined bet rollback.',
                  highlights: [
                    'Demo sessions now have a spectator view.',
                    'Declined bets are rolled back on unprocessable entity errors.',
                  ],
                  breaking: [],
                },
              ],
            } as never,
          }
        }
        agentRuns += 1
        return {
          text: 'Ping @bct_frontend and @jonas.otter to review `@wnf3/pkg`.',
          turns: 1,
        }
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
      authenticate: async () => ({
        id: 'u-admin',
        name: 'Admin',
        provider: 'test',
        grants: [{ scope: { all: true }, actions: ['*'] }],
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
        forges: { gl: { kind: 'gitlab', url: 'https://gitlab.com', create: () => forge } },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      analyzers: [],
      slackPoster: () => slackPoster,
      slackFetch,
      automaticAgentFor: async () => fakeAgent,
      onBackground: (w) => background.push(w),
      now: () => new Date(NOW_ISO),
    }

    const app = createApp(deps)
    const sendSlackEvent = async (event: Record<string, unknown>, id: string) => {
      const body = JSON.stringify({ type: 'event_callback', event_id: id, team_id: 'T1', event })
      const res = await app.request('http://localhost/api/slack/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signSlack(body) },
        body,
      })
      expect(res.status).toBe(200)
      await flushBackground()
    }

    await sendSlackEvent(
      {
        type: 'app_mention',
        channel: 'C_BCT_REL',
        user: 'U_JONAS',
        ts: '500.1',
        text: '<@U_BOT> how is it going?',
      },
      'ev-m1',
    )
    expect(agentRuns).toBe(1)
    expect(posted).toHaveLength(1)
    expect(posted[0]?.text).toContain('<!subteam^S056VFAQY0P|@bct_frontend>')
    expect(posted[0]?.text).toContain('<@U_JONAS>')
    expect(posted[0]?.text).toContain('`@wnf3/pkg`')

    await sendSlackEvent(
      {
        type: 'message',
        channel: 'C_BCT_REL',
        channel_type: 'channel',
        user: 'U_JONAS',
        ts: '500.2',
        thread_ts: '500.1',
        text: 'Follow-up without tagging the bot',
      },
      'ev-m2',
    )
    expect(agentRuns).toBe(1)
    expect(posted).toHaveLength(1)

    await sendSlackEvent(
      {
        type: 'app_mention',
        channel: 'C_BCT_REL',
        user: 'U_JONAS',
        ts: '500.3',
        thread_ts: '500.1',
        text: '<@U_BOT> explicit follow-up in thread',
      },
      'ev-m3',
    )
    expect(agentRuns).toBe(2)

    const clients = {
      poster: slackPoster,
      directory: {
        authTest: async () => ({ userId: 'U_BOT' }),
        listChannels: async () => [],
        userInfo: async () => undefined,
        listUserGroups: async () => [],
        listChannelHistory: async () => [
          { ts: '1797411163.1', user: 'U_VARVARA', text: '<!subteam^S056VFAQY0P> release' },
        ],
      },
    }
    const execRes = await executeProposal(deps, {
      channel,
      threadTs: '600.1',
      actor: { slackUserId: 'U_VARVARA', name: 'Varvara Leuhina' },
      poster: clients.poster,
      directory: clients.directory,
      proposal: {
        id: 'sp-abh-mr',
        kind: 'create-release-mr',
        status: 'pending',
        createdAt: NOW_ISO,
        requestedByName: 'Varvara Leuhina',
        notablePatterns: [],
        items: [
          {
            repo: 'gl:wnf3/andar-bahar/game-frontend',
            sourceBranch: 'development',
            targetBranch: 'main',
            currentVersion: '1.27.0',
            nextVersion: '1.28.0',
            tag: 'v1.28.0',
            bump: 'minor',
            squash: false,
            autoMerge: true,
            tasks: [
              { key: 'ABH-885', url: 'https://winfinity.atlassian.net/browse/ABH-885' },
              { key: 'ABH-710', url: 'https://winfinity.atlassian.net/browse/ABH-710' },
            ],
          },
        ],
      },
    })
    expect(execRes.lines[0]).toContain('<!subteam^S056VFAQY0P|@bct_frontend>')

    mrMerged = true
    await advanceSlackWatchers(deps)

    const releaseCard = posted.find((p) => !p.threadTs && p.text.includes('New release:'))
    expect(releaseCard).toBeDefined()
    expect(releaseCard?.text).toContain('Andar Bahar game-frontend v1.28.0')
    const blocksJson = JSON.stringify(releaseCard?.blocks)
    expect(blocksJson).toContain('~v1.27.0~ → *v1.28.0*')
    expect(blocksJson).toContain('Demo sessions now have a spectator view.')
    expect(blocksJson).toContain('ABH-885')
    expect(blocksJson).toContain('Create tag v1.28.0')
    expect(blocksJson).toContain('tags/new?ref=main&tag_name=v1.28.0')
  })
})
