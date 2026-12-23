import type { Scope } from '@holtkeeper/access'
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

import { type PgTimestamp, iso } from './rows.ts'
import type { Db } from './tables.ts'

interface ChannelRow {
  channel_id: string
  name: string
  is_private: boolean
  is_member: boolean
  enabled: boolean
  mode: SlackOpsChannelMode | null
  scope: Scope | string
  board_ids: number[] | string | null
  trigger_mode: SlackOpsTriggerMode
  allow_channel_members: boolean
  playbook: string
  notable_job_patterns: string[] | string
  language: string | null
  updated_at: PgTimestamp
  updated_by: string | null
}

interface ThreadRow {
  id: string
  channel_id: string
  thread_ts: string
  started_by_slack_id: string | null
  started_by_name: string | null
  repos: string[] | string
  state: unknown
  last_message_at: PgTimestamp
  created_at: PgTimestamp
}

interface WatcherRow {
  id: string
  channel_id: string
  thread_ts: string
  status: SlackOpsWatcherStatus
  kind: SlackOpsWatcherKind
  repo: string
  target: unknown
  status_message_ts: string | null
  created_by: string | null
  error: string | null
  created_at: PgTimestamp
  updated_at: PgTimestamp
  finished_at: PgTimestamp | null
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
  updated_at: PgTimestamp
}

interface RunRow {
  id: string
  channel_id: string
  thread_ts: string
  actor_name: string
  trigger_text: string
  outcome: SlackOpsRunOutcome
  actions: unknown[] | string
  transcript: unknown[] | string
  model: string | null
  cost_usd: number | null
  created_at: PgTimestamp
}

const toChannel = (row: ChannelRow): SlackOpsChannelRecord => ({
  channelId: row.channel_id,
  name: row.name,
  isPrivate: row.is_private,
  isMember: row.is_member,
  enabled: row.enabled,
  ...(row.mode !== null && { mode: row.mode }),
  scope: typeof row.scope === 'string' ? JSON.parse(row.scope) : row.scope,
  ...(row.board_ids !== null && {
    boardIds: typeof row.board_ids === 'string' ? JSON.parse(row.board_ids) : row.board_ids,
  }),
  triggerMode: row.trigger_mode,
  allowChannelMembers: row.allow_channel_members,
  playbook: row.playbook,
  notableJobPatterns:
    typeof row.notable_job_patterns === 'string'
      ? JSON.parse(row.notable_job_patterns)
      : row.notable_job_patterns,
  ...(row.language !== null && { language: row.language }),
  updatedAt: iso(row.updated_at),
  ...(row.updated_by !== null && { updatedBy: row.updated_by }),
})

const toThread = (row: ThreadRow): SlackOpsThreadRecord => ({
  id: row.id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  ...(row.started_by_slack_id !== null && { startedBySlackId: row.started_by_slack_id }),
  ...(row.started_by_name !== null && { startedByName: row.started_by_name }),
  repos: typeof row.repos === 'string' ? JSON.parse(row.repos) : row.repos,
  state: typeof row.state === 'string' ? JSON.parse(row.state) : row.state,
  lastMessageAt: iso(row.last_message_at),
  createdAt: iso(row.created_at),
})

const toWatcher = (row: WatcherRow): SlackOpsWatcherRecord => ({
  id: row.id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  status: row.status,
  kind: row.kind,
  repo: row.repo,
  target: typeof row.target === 'string' ? JSON.parse(row.target) : row.target,
  ...(row.status_message_ts !== null && { statusMessageTs: row.status_message_ts }),
  ...(row.created_by !== null && { createdBy: row.created_by }),
  ...(row.error !== null && { error: row.error }),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  ...(row.finished_at !== null && { finishedAt: iso(row.finished_at) }),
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
  updatedAt: iso(row.updated_at),
})

const toRun = (row: RunRow): SlackOpsRunRecord => ({
  id: row.id,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  actorName: row.actor_name,
  triggerText: row.trigger_text,
  outcome: row.outcome,
  actions: typeof row.actions === 'string' ? JSON.parse(row.actions) : row.actions,
  transcript: typeof row.transcript === 'string' ? JSON.parse(row.transcript) : row.transcript,
  ...(row.model !== null && { model: row.model }),
  ...(row.cost_usd !== null && { costUsd: row.cost_usd }),
  createdAt: iso(row.created_at),
})

export function postgresSlackOps(db: () => Promise<Db>): SlackOpsStore {
  return {
    async listChannels() {
      const { sql, t } = await db()
      const rows: ChannelRow[] = await sql`
        SELECT * FROM ${t.slackOpsChannels} ORDER BY name ASC, channel_id ASC`
      return rows.map(toChannel)
    },
    async getChannel(channelId) {
      const { sql, t } = await db()
      const [row]: ChannelRow[] = await sql`
        SELECT * FROM ${t.slackOpsChannels} WHERE channel_id = ${channelId}`
      return row ? toChannel(row) : undefined
    },
    async putChannel(channel) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.slackOpsChannels} (
          channel_id, name, is_private, is_member, enabled, mode, scope, board_ids, trigger_mode,
          allow_channel_members, playbook, notable_job_patterns, language, updated_at, updated_by
        ) VALUES (
          ${channel.channelId}, ${channel.name}, ${channel.isPrivate}, ${channel.isMember},
          ${channel.enabled}, ${channel.mode ?? null}, ${sql.json(channel.scope)},
          ${channel.boardIds !== undefined ? sql.json(channel.boardIds) : null}, ${channel.triggerMode},
          ${channel.allowChannelMembers}, ${channel.playbook},
          ${sql.json(channel.notableJobPatterns)}, ${channel.language ?? null},
          ${channel.updatedAt}, ${channel.updatedBy ?? null}
        )
        ON CONFLICT (channel_id) DO UPDATE SET
          name = EXCLUDED.name,
          is_private = EXCLUDED.is_private,
          is_member = EXCLUDED.is_member,
          enabled = EXCLUDED.enabled,
          mode = EXCLUDED.mode,
          scope = EXCLUDED.scope,
          board_ids = EXCLUDED.board_ids,
          trigger_mode = EXCLUDED.trigger_mode,
          allow_channel_members = EXCLUDED.allow_channel_members,
          playbook = EXCLUDED.playbook,
          notable_job_patterns = EXCLUDED.notable_job_patterns,
          language = EXCLUDED.language,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by`
    },
    async getThread(channelId, threadTs) {
      const { sql, t } = await db()
      const [row]: ThreadRow[] = await sql`
        SELECT * FROM ${t.slackOpsThreads}
        WHERE channel_id = ${channelId} AND thread_ts = ${threadTs}`
      return row ? toThread(row) : undefined
    },
    async putThread(thread) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.slackOpsThreads} (
          id, channel_id, thread_ts, started_by_slack_id, started_by_name,
          repos, state, last_message_at, created_at
        ) VALUES (
          ${thread.id}, ${thread.channelId}, ${thread.threadTs},
          ${thread.startedBySlackId ?? null}, ${thread.startedByName ?? null},
          ${sql.json(thread.repos)}, ${sql.json(thread.state)},
          ${thread.lastMessageAt}, ${thread.createdAt}
        )
        ON CONFLICT (channel_id, thread_ts) DO UPDATE SET
          started_by_slack_id = EXCLUDED.started_by_slack_id,
          started_by_name = EXCLUDED.started_by_name,
          repos = EXCLUDED.repos,
          state = EXCLUDED.state,
          last_message_at = EXCLUDED.last_message_at`
    },
    async listWatchers(filter = {}) {
      const { sql, t } = await db()
      const status = filter.status ?? null
      const channelId = filter.channelId ?? null
      const repo = filter.repo ?? null
      const limit = filter.limit ?? 100
      const rows: WatcherRow[] = await sql`
        SELECT * FROM ${t.slackOpsWatchers}
        WHERE (${status}::text IS NULL OR status = ${status})
          AND (${channelId}::text IS NULL OR channel_id = ${channelId})
          AND (${repo}::text IS NULL OR repo = ${repo})
        ORDER BY updated_at DESC, id DESC
        LIMIT ${limit}`
      return rows.map(toWatcher)
    },
    async getWatcher(id) {
      const { sql, t } = await db()
      const [row]: WatcherRow[] = await sql`
        SELECT * FROM ${t.slackOpsWatchers} WHERE id = ${id}`
      return row ? toWatcher(row) : undefined
    },
    async putWatcher(watcher) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.slackOpsWatchers} (
          id, channel_id, thread_ts, status, kind, repo, target,
          status_message_ts, created_by, error, created_at, updated_at, finished_at
        ) VALUES (
          ${watcher.id}, ${watcher.channelId}, ${watcher.threadTs}, ${watcher.status},
          ${watcher.kind}, ${watcher.repo}, ${sql.json(watcher.target)},
          ${watcher.statusMessageTs ?? null}, ${watcher.createdBy ?? null},
          ${watcher.error ?? null}, ${watcher.createdAt}, ${watcher.updatedAt},
          ${watcher.finishedAt ?? null}
        )
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          kind = EXCLUDED.kind,
          target = EXCLUDED.target,
          status_message_ts = EXCLUDED.status_message_ts,
          error = EXCLUDED.error,
          updated_at = EXCLUDED.updated_at,
          finished_at = EXCLUDED.finished_at`
    },
    async listMemories(filter = {}) {
      const { sql, t } = await db()
      const channelId = filter.channelId ?? null
      const repo = filter.repo ?? null
      const kind = filter.kind ?? null
      const rows: MemoryRow[] = await sql`
        SELECT * FROM ${t.slackOpsMemories}
        WHERE (${channelId}::text IS NULL OR channel_id IS NULL OR channel_id = ${channelId})
          AND (${repo}::text IS NULL OR repo IS NULL OR repo = ${repo})
          AND (${kind}::text IS NULL OR kind = ${kind})
        ORDER BY updated_at DESC, key ASC`
      return rows.map(toMemory)
    },
    async putMemory(memory) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.slackOpsMemories} (
          id, channel_id, repo, kind, key, value, source, thread_ts, created_by, updated_at
        ) VALUES (
          ${memory.id}, ${memory.channelId ?? null}, ${memory.repo ?? null}, ${memory.kind},
          ${memory.key}, ${memory.value}, ${memory.source}, ${memory.threadTs ?? null},
          ${memory.createdBy ?? null}, ${memory.updatedAt}
        )
        ON CONFLICT (id) DO UPDATE SET
          channel_id = EXCLUDED.channel_id,
          repo = EXCLUDED.repo,
          kind = EXCLUDED.kind,
          key = EXCLUDED.key,
          value = EXCLUDED.value,
          source = EXCLUDED.source,
          thread_ts = EXCLUDED.thread_ts,
          created_by = EXCLUDED.created_by,
          updated_at = EXCLUDED.updated_at`
    },
    async deleteMemory(id) {
      const { sql, t } = await db()
      const rows: { id: string }[] = await sql`
        DELETE FROM ${t.slackOpsMemories} WHERE id = ${id} RETURNING id`
      return rows.length > 0
    },
    async addRun(run) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.slackOpsRuns} (
          id, channel_id, thread_ts, actor_name, trigger_text, outcome,
          actions, transcript, model, cost_usd, created_at
        ) VALUES (
          ${run.id}, ${run.channelId}, ${run.threadTs}, ${run.actorName}, ${run.triggerText},
          ${run.outcome}, ${sql.json(run.actions)}, ${sql.json(run.transcript)},
          ${run.model ?? null}, ${run.costUsd ?? null}, ${run.createdAt}
        )`
    },
    async listRuns(filter = {}) {
      const { sql, t } = await db()
      const channelId = filter.channelId ?? null
      const limit = filter.limit ?? 50
      const rows: RunRow[] = await sql`
        SELECT * FROM ${t.slackOpsRuns}
        WHERE (${channelId}::text IS NULL OR channel_id = ${channelId})
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit}`
      return rows.map(toRun)
    },
  }
}
