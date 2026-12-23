import { expect, test } from 'bun:test'

import type {
  SlackOpsChannelRecord,
  SlackOpsMemoryRecord,
  SlackOpsRunRecord,
  SlackOpsThreadRecord,
  SlackOpsWatcherRecord,
  Store,
} from './types.ts'

const at = (minute: number) => `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`

const channel = (overrides: Partial<SlackOpsChannelRecord> = {}): SlackOpsChannelRecord => ({
  channelId: 'C100',
  name: 'releases',
  isPrivate: false,
  isMember: true,
  enabled: true,
  scope: { repos: ['work:acme/*'] },
  triggerMode: 'smart',
  allowChannelMembers: false,
  playbook: 'Create release MRs with auto-merge and no squash.',
  notableJobPatterns: ['*cloudflare*'],
  updatedAt: at(0),
  ...overrides,
})

const thread = (overrides: Partial<SlackOpsThreadRecord> = {}): SlackOpsThreadRecord => ({
  id: 'thr-1',
  channelId: 'C100',
  threadTs: '1700000000.000100',
  startedBySlackId: 'U1',
  startedByName: 'Alice',
  repos: ['work:acme/storefront-web'],
  state: { proposals: [] },
  lastMessageAt: at(1),
  createdAt: at(1),
  ...overrides,
})

const watcher = (overrides: Partial<SlackOpsWatcherRecord> = {}): SlackOpsWatcherRecord => ({
  id: 'w-1',
  channelId: 'C100',
  threadTs: '1700000000.000100',
  status: 'active',
  kind: 'mr-merge',
  repo: 'work:acme/storefront-web',
  target: { mergeRequest: 14, sourceBranch: 'dev', targetBranch: 'release' },
  createdAt: at(2),
  updatedAt: at(2),
  ...overrides,
})

const memory = (overrides: Partial<SlackOpsMemoryRecord> = {}): SlackOpsMemoryRecord => ({
  id: 'm-1',
  channelId: 'C100',
  repo: 'work:acme/storefront-web',
  kind: 'alias',
  key: 'storefront',
  value: 'work:acme/storefront-web',
  source: 'manual',
  updatedAt: at(3),
  ...overrides,
})

const run = (overrides: Partial<SlackOpsRunRecord> = {}): SlackOpsRunRecord => ({
  id: 'r-1',
  channelId: 'C100',
  threadTs: '1700000000.000100',
  actorName: 'Alice',
  triggerText: 'release storefront',
  outcome: 'proposed',
  actions: [{ kind: 'propose' }],
  transcript: [{ role: 'tool', name: 'list_channel_projects' }],
  model: 'claude-sonnet',
  costUsd: 0.01,
  createdAt: at(4),
  ...overrides,
})

export function slackOpsStoreTests(store: () => Store): void {
  test('slackOps: upserts and lists channels', async () => {
    const ops = store().slackOps
    if (!ops) return
    expect(await ops.getChannel('C100')).toBeUndefined()
    await ops.putChannel(channel({ channelId: 'C200', name: 'beta' }))
    await ops.putChannel(channel())
    expect(await ops.getChannel('C100')).toEqual(channel())
    expect((await ops.listChannels()).map((c) => c.name)).toEqual(['beta', 'releases'])
    await ops.putChannel(channel({ enabled: false, playbook: 'Updated' }))
    expect((await ops.getChannel('C100'))?.playbook).toBe('Updated')
    await ops.putChannel(
      channel({
        channelId: 'C300',
        name: 'baccarat-team',
        mode: 'assistant',
        boardIds: [12, -10233],
      }),
    )
    expect(await ops.getChannel('C300')).toEqual(
      channel({
        channelId: 'C300',
        name: 'baccarat-team',
        mode: 'assistant',
        boardIds: [12, -10233],
      }),
    )
  })

  test('slackOps: stores threads, watchers, memories and runs', async () => {
    const ops = store().slackOps
    if (!ops) return
    await ops.putThread(thread())
    expect(await ops.getThread('C100', '1700000000.000100')).toEqual(thread())
    await ops.putThread(thread({ repos: ['work:acme/storefront-web', 'work:acme/checkout-api'] }))
    expect((await ops.getThread('C100', '1700000000.000100'))?.repos).toHaveLength(2)

    await ops.putWatcher(watcher())
    await ops.putWatcher(watcher({ id: 'w-2', status: 'done', updatedAt: at(5) }))
    expect((await ops.listWatchers({ status: 'active' })).map((w) => w.id)).toEqual(['w-1'])
    expect((await ops.listWatchers()).map((w) => w.id)).toEqual(['w-2', 'w-1'])

    await ops.putMemory(memory())
    expect(await ops.listMemories({ channelId: 'C100', kind: 'alias' })).toEqual([memory()])
    expect(await ops.deleteMemory('m-1')).toBe(true)
    expect(await ops.deleteMemory('m-1')).toBe(false)

    await ops.addRun(run())
    expect((await ops.listRuns({ channelId: 'C100' }))[0]).toEqual(run())
  })
}
