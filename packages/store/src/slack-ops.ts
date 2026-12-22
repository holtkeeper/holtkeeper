import type {
  SlackOpsChannelRecord,
  SlackOpsMemoryRecord,
  SlackOpsRunRecord,
  SlackOpsStore,
  SlackOpsThreadRecord,
  SlackOpsWatcherRecord,
} from './types.ts'

const clone = <T>(value: T): T => structuredClone(value)

const threadKey = (channelId: string, threadTs: string) => `${channelId}\u0000${threadTs}`

export function memorySlackOps(): SlackOpsStore {
  const channels = new Map<string, SlackOpsChannelRecord>()
  const threads = new Map<string, SlackOpsThreadRecord>()
  const watchers = new Map<string, SlackOpsWatcherRecord>()
  const memories = new Map<string, SlackOpsMemoryRecord>()
  const runs: SlackOpsRunRecord[] = []

  return {
    listChannels: async () =>
      [...channels.values()]
        .toSorted((a, b) => a.name.localeCompare(b.name) || a.channelId.localeCompare(b.channelId))
        .map(clone),
    getChannel: async (channelId) => clone(channels.get(channelId)),
    async putChannel(channel) {
      channels.set(channel.channelId, clone(channel))
    },
    getThread: async (channelId, threadTs) => clone(threads.get(threadKey(channelId, threadTs))),
    async putThread(thread) {
      threads.set(threadKey(thread.channelId, thread.threadTs), clone(thread))
    },
    listWatchers: async (filter = {}) =>
      [...watchers.values()]
        .filter(
          (w) =>
            (!filter.status || w.status === filter.status) &&
            (!filter.channelId || w.channelId === filter.channelId) &&
            (!filter.repo || w.repo === filter.repo),
        )
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
        .slice(0, filter.limit ?? 100)
        .map(clone),
    getWatcher: async (id) => clone(watchers.get(id)),
    async putWatcher(watcher) {
      watchers.set(watcher.id, clone(watcher))
    },
    listMemories: async (filter = {}) =>
      [...memories.values()]
        .filter(
          (m) =>
            (!filter.channelId || !m.channelId || m.channelId === filter.channelId) &&
            (!filter.repo || !m.repo || m.repo === filter.repo) &&
            (!filter.kind || m.kind === filter.kind),
        )
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key))
        .map(clone),
    async putMemory(memory) {
      memories.set(memory.id, clone(memory))
    },
    async deleteMemory(id) {
      return memories.delete(id)
    },
    async addRun(run) {
      runs.push(clone(run))
    },
    listRuns: async (filter = {}) =>
      runs
        .filter((r) => !filter.channelId || r.channelId === filter.channelId)
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, filter.limit ?? 50)
        .map(clone),
  }
}
