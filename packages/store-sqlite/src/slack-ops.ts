import type { Database } from 'bun:sqlite'

import type {
  SlackOpsChannelMode,
  SlackOpsChannelRecord,
  SlackOpsMemoryKind,
  SlackOpsMemoryRecord,
  SlackOpsRunOutcome,
  SlackOpsRunRecord,
  SlackOpsStore,
  SlackOpsThreadRecord,
  SlackOpsTriggerMode,
  SlackOpsWatcherKind,
  SlackOpsWatcherRecord,
  SlackOpsWatcherStatus,
} from '@holtkeeper/store'

interface ChannelRow {
  channel_id: string
  name: string
  is_private: number
  is_member: number
  enabled: number
  mode: SlackOpsChannelMode | null
  scope: string
  board_ids: string | null
  trigger_mode: SlackOpsTriggerMode
  allow_channel_members: number
  playbook: string
  notable_job_patterns: string
  language: string | null
  updated_at: string
  updated_by: string | null
}

interface ThreadRow {
  id: string
  channel_id: string
  thread_ts: string
  started_by_slack_id: string | null
  started_by_name: string | null
  repos: string
  state: string
  last_message_at: string
  created_at: string
}

interface WatcherRow {
  id: string
  channel_id: string
  thread_ts: string
  status: SlackOpsWatcherStatus
  kind: SlackOpsWatcherKind
  repo: string
  target: string
  status_message_ts: string | null
  created_by: string | null
  error: string | null
  created_at: string
  updated_at: string
  finished_at: string | null
}

interface MemoryRow {
  id: string
  channel_id: string | null
  repo: string | null
  kind: SlackOpsMemoryKind
  key: string
  value: string
  source: 'manual' | 'learned'
  thread_ts: string | null
  created_by: string | null
  updated_at: string
}

interface RunRow {
  id: string
  channel_id: string
  thread_ts: string
  actor_name: string
  trigger_text: string
  outcome: SlackOpsRunOutcome
  actions: string
  transcript: string
  model: string | null
  cost_usd: number | null
  created_at: string
}

const toChannel = (row: ChannelRow): SlackOpsChannelRecord => ({
  channelId: row.channel_id,
  name: row.name,
  isPrivate: row.is_private !== 0,
  isMember: row.is_member !== 0,
  enabled: row.enabled !== 0,
  ...(row.mode !== null && { mode: row.mode }),
  scope: JSON.parse(row.scope),
  ...(row.board_ids !== null && { boardIds: JSON.parse(row.board_ids) }),
  triggerMode: row.trigger_mode,
  allowChannelMembers: row.allow_channel_members !== 0,
  playbook: row.playbook,
  notableJobPatterns: JSON.parse(row.notable_job_patterns),
  ...(row.language !== null && { language: row.language }),
  updatedAt: row.updated_at,
  ...(row.updated_by !== null && { updatedBy: row.updated_by }),
})

const toThread = (row: ThreadRow): SlackOpsThreadRecord => ({
  id: row.id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  ...(row.started_by_slack_id !== null && { startedBySlackId: row.started_by_slack_id }),
  ...(row.started_by_name !== null && { startedByName: row.started_by_name }),
  repos: JSON.parse(row.repos),
  state: JSON.parse(row.state),
  lastMessageAt: row.last_message_at,
  createdAt: row.created_at,
})

const toWatcher = (row: WatcherRow): SlackOpsWatcherRecord => ({
  id: row.id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  status: row.status,
  kind: row.kind,
  repo: row.repo,
  target: JSON.parse(row.target),
  ...(row.status_message_ts !== null && { statusMessageTs: row.status_message_ts }),
  ...(row.created_by !== null && { createdBy: row.created_by }),
  ...(row.error !== null && { error: row.error }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.finished_at !== null && { finishedAt: row.finished_at }),
})

const toMemory = (row: MemoryRow): SlackOpsMemoryRecord => ({
  id: row.id,
  ...(row.channel_id !== null && { channelId: row.channel_id }),
  ...(row.repo !== null && { repo: row.repo }),
  kind: row.kind,
  key: row.key,
  value: row.value,
  source: row.source,
  ...(row.thread_ts !== null && { threadTs: row.thread_ts }),
  ...(row.created_by !== null && { createdBy: row.created_by }),
  updatedAt: row.updated_at,
})

const toRun = (row: RunRow): SlackOpsRunRecord => ({
  id: row.id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  actorName: row.actor_name,
  triggerText: row.trigger_text,
  outcome: row.outcome,
  actions: JSON.parse(row.actions),
  transcript: JSON.parse(row.transcript),
  ...(row.model !== null && { model: row.model }),
  ...(row.cost_usd !== null && { costUsd: row.cost_usd }),
  createdAt: row.created_at,
})

export function sqliteSlackOps(db: Database): SlackOpsStore {
  const q = {
    listChannels: db.query<ChannelRow, []>(
      'SELECT * FROM slack_ops_channels ORDER BY name ASC, channel_id ASC',
    ),
    getChannel: db.query<ChannelRow, [string]>(
      'SELECT * FROM slack_ops_channels WHERE channel_id = ?',
    ),
    putChannel: db.query(
      `INSERT INTO slack_ops_channels (
        channel_id, name, is_private, is_member, enabled, mode, scope, board_ids, trigger_mode,
        allow_channel_members, playbook, notable_job_patterns, language, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id) DO UPDATE SET
        name = excluded.name,
        is_private = excluded.is_private,
        is_member = excluded.is_member,
        enabled = excluded.enabled,
        mode = excluded.mode,
        scope = excluded.scope,
        board_ids = excluded.board_ids,
        trigger_mode = excluded.trigger_mode,
        allow_channel_members = excluded.allow_channel_members,
        playbook = excluded.playbook,
        notable_job_patterns = excluded.notable_job_patterns,
        language = excluded.language,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by`,
    ),
    getThread: db.query<ThreadRow, [string, string]>(
      'SELECT * FROM slack_ops_threads WHERE channel_id = ? AND thread_ts = ?',
    ),
    putThread: db.query(
      `INSERT INTO slack_ops_threads (
        id, channel_id, thread_ts, started_by_slack_id, started_by_name,
        repos, state, last_message_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id, thread_ts) DO UPDATE SET
        started_by_slack_id = excluded.started_by_slack_id,
        started_by_name = excluded.started_by_name,
        repos = excluded.repos,
        state = excluded.state,
        last_message_at = excluded.last_message_at`,
    ),
    listWatchers: db.query<WatcherRow, [string | null, string | null, string | null, number]>(
      `SELECT * FROM slack_ops_watchers
       WHERE (?1 IS NULL OR status = ?1)
         AND (?2 IS NULL OR channel_id = ?2)
         AND (?3 IS NULL OR repo = ?3)
       ORDER BY updated_at DESC, id DESC
       LIMIT ?4`,
    ),
    getWatcher: db.query<WatcherRow, [string]>('SELECT * FROM slack_ops_watchers WHERE id = ?'),
    putWatcher: db.query(
      `INSERT INTO slack_ops_watchers (
        id, channel_id, thread_ts, status, kind, repo, target,
        status_message_ts, created_by, error, created_at, updated_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        kind = excluded.kind,
        target = excluded.target,
        status_message_ts = excluded.status_message_ts,
        error = excluded.error,
        updated_at = excluded.updated_at,
        finished_at = excluded.finished_at`,
    ),
    listMemories: db.query<MemoryRow, [string | null, string | null, string | null]>(
      `SELECT * FROM slack_ops_memories
       WHERE (?1 IS NULL OR channel_id IS NULL OR channel_id = ?1)
         AND (?2 IS NULL OR repo IS NULL OR repo = ?2)
         AND (?3 IS NULL OR kind = ?3)
       ORDER BY updated_at DESC, key ASC`,
    ),
    putMemory: db.query(
      `INSERT INTO slack_ops_memories (
        id, channel_id, repo, kind, key, value, source, thread_ts, created_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        channel_id = excluded.channel_id,
        repo = excluded.repo,
        kind = excluded.kind,
        key = excluded.key,
        value = excluded.value,
        source = excluded.source,
        thread_ts = excluded.thread_ts,
        created_by = excluded.created_by,
        updated_at = excluded.updated_at`,
    ),
    deleteMemory: db.query('DELETE FROM slack_ops_memories WHERE id = ?'),
    addRun: db.query(
      `INSERT INTO slack_ops_runs (
        id, channel_id, thread_ts, actor_name, trigger_text, outcome,
        actions, transcript, model, cost_usd, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    listRuns: db.query<RunRow, [string | null, number]>(
      `SELECT * FROM slack_ops_runs
       WHERE (?1 IS NULL OR channel_id = ?1)
       ORDER BY created_at DESC, id DESC
       LIMIT ?2`,
    ),
  }

  return {
    listChannels: async () => q.listChannels.all().map(toChannel),
    getChannel: async (channelId) => {
      const row = q.getChannel.get(channelId)
      return row ? toChannel(row) : undefined
    },
    async putChannel(channel) {
      q.putChannel.run(
        channel.channelId,
        channel.name,
        channel.isPrivate ? 1 : 0,
        channel.isMember ? 1 : 0,
        channel.enabled ? 1 : 0,
        channel.mode ?? null,
        JSON.stringify(channel.scope),
        channel.boardIds !== undefined ? JSON.stringify(channel.boardIds) : null,
        channel.triggerMode,
        channel.allowChannelMembers ? 1 : 0,
        channel.playbook,
        JSON.stringify(channel.notableJobPatterns),
        channel.language ?? null,
        channel.updatedAt,
        channel.updatedBy ?? null,
      )
    },
    getThread: async (channelId, threadTs) => {
      const row = q.getThread.get(channelId, threadTs)
      return row ? toThread(row) : undefined
    },
    async putThread(thread) {
      q.putThread.run(
        thread.id,
        thread.channelId,
        thread.threadTs,
        thread.startedBySlackId ?? null,
        thread.startedByName ?? null,
        JSON.stringify(thread.repos),
        JSON.stringify(thread.state),
        thread.lastMessageAt,
        thread.createdAt,
      )
    },
    listWatchers: async (filter = {}) =>
      q.listWatchers
        .all(
          filter.status ?? null,
          filter.channelId ?? null,
          filter.repo ?? null,
          filter.limit ?? 100,
        )
        .map(toWatcher),
    getWatcher: async (id) => {
      const row = q.getWatcher.get(id)
      return row ? toWatcher(row) : undefined
    },
    async putWatcher(watcher) {
      q.putWatcher.run(
        watcher.id,
        watcher.channelId,
        watcher.threadTs,
        watcher.status,
        watcher.kind,
        watcher.repo,
        JSON.stringify(watcher.target),
        watcher.statusMessageTs ?? null,
        watcher.createdBy ?? null,
        watcher.error ?? null,
        watcher.createdAt,
        watcher.updatedAt,
        watcher.finishedAt ?? null,
      )
    },
    listMemories: async (filter = {}) =>
      q.listMemories
        .all(filter.channelId ?? null, filter.repo ?? null, filter.kind ?? null)
        .map(toMemory),
    async putMemory(memory) {
      q.putMemory.run(
        memory.id,
        memory.channelId ?? null,
        memory.repo ?? null,
        memory.kind,
        memory.key,
        memory.value,
        memory.source,
        memory.threadTs ?? null,
        memory.createdBy ?? null,
        memory.updatedAt,
      )
    },
    async deleteMemory(id) {
      return q.deleteMemory.run(id).changes > 0
    },
    async addRun(run) {
      q.addRun.run(
        run.id,
        run.channelId,
        run.threadTs,
        run.actorName,
        run.triggerText,
        run.outcome,
        JSON.stringify(run.actions),
        JSON.stringify(run.transcript),
        run.model ?? null,
        run.costUsd ?? null,
        run.createdAt,
      )
    },
    listRuns: async (filter = {}) =>
      q.listRuns.all(filter.channelId ?? null, filter.limit ?? 50).map(toRun),
  }
}
