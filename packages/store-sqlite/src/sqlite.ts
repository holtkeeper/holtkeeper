import { Database } from 'bun:sqlite'

import type {
  AnalysisRecord,
  Identity,
  Job,
  JobSearch,
  JobStatus,
  JobStore,
  LinkToken,
  RepoAccess,
  SettingEntry,
  Store,
  StoredCredential,
  User,
} from '@holtkeeper/store'
import {
  claimDueBy,
  DEFAULT_MAX_ATTEMPTS,
  errorSignature,
  jobCounts,
  likeText,
  STALE_JOB_ERROR,
} from '@holtkeeper/store'

import { sqliteActivity } from './activity.ts'
import { sqliteAiUsage } from './ai-usage.ts'
import { sqliteApprovals } from './approvals.ts'
import { sqliteAtlassianIndex } from './atlassian-index.ts'
import { sqliteAudit } from './audit.ts'
import { sqliteConfig, sqliteKv } from './config.ts'
import { sqliteDatabase } from './database.ts'
import { sqliteJiraQa } from './jira-qa.ts'
import { sqliteLibraries } from './libraries.ts'
import { migrate } from './migrations.ts'
import { sqliteRepoSnapshots } from './repo-snapshots.ts'
import { sqliteReviewGates } from './review-gates.ts'
import { sqliteReviewRules } from './review-rules.ts'
import { sqliteReviewSignals } from './review-signals.ts'
import { sqliteSlackOps } from './slack-ops.ts'
import { sqliteSlackMessages } from './slack.ts'

/** Options for `sqliteStore`. */
export interface SqliteStoreOptions {
  /** Database file path, or `:memory:` for a private in-memory database. Created if missing. */
  path: string
}

const json = (value: unknown) => JSON.stringify(value)
const orNull = <T>(value: T | undefined) => value ?? null

interface AnalysisRow {
  id: string
  repo_forge: string
  repo_path: string
  kind: string
  ref: string | null
  sha: string | null
  created_at: string
  actor: string | null
  data: string
  metrics: string | null
}

const toAnalysis = (r: AnalysisRow): AnalysisRecord => ({
  id: r.id,
  repo: { forge: r.repo_forge, path: r.repo_path },
  kind: r.kind,
  ...(r.ref !== null && { ref: r.ref }),
  ...(r.sha !== null && { sha: r.sha }),
  createdAt: r.created_at,
  ...(r.actor !== null && { actor: r.actor }),
  data: JSON.parse(r.data),
  ...(r.metrics !== null && { metrics: JSON.parse(r.metrics) }),
})

interface CredentialRow {
  id: string
  name: string
  kind: string
  url: string
  scope: string
  secret: string
  expires_at: string | null
  rotation: string | null
  last_rotated_at: string | null
  last_error: string | null
  options: string | null
  capabilities: string | null
  last_used_at: string | null
  created_at: string
  updated_at: string
}

const toCredential = (r: CredentialRow): StoredCredential => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  url: r.url,
  scope: JSON.parse(r.scope),
  secret: r.secret,
  ...(r.expires_at !== null && { expiresAt: r.expires_at }),
  ...(r.rotation !== null && { rotation: JSON.parse(r.rotation) }),
  ...(r.last_rotated_at !== null && { lastRotatedAt: r.last_rotated_at }),
  ...(r.last_error !== null && { lastError: r.last_error }),
  ...(r.options !== null && { options: JSON.parse(r.options) }),
  ...(r.capabilities !== null && { capabilities: JSON.parse(r.capabilities) }),
  ...(r.last_used_at !== null && { lastUsedAt: r.last_used_at }),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

interface SettingRow {
  id: string
  key: string
  scope: string
  value: string
  secret: number
  updated_at: string
  updated_by: string | null
}

const toSetting = (r: SettingRow): SettingEntry => ({
  id: r.id,
  key: r.key,
  scope: JSON.parse(r.scope),
  value: JSON.parse(r.value),
  secret: r.secret === 1,
  updatedAt: r.updated_at,
  ...(r.updated_by !== null && { updatedBy: r.updated_by }),
})

interface UserRow {
  id: string
  name: string
  email: string | null
  grants: string
  disabled: number
  session_version: number
  created_at: string
  created_by: string | null
  avatar_seed: string | null
  last_seen_at: string | null
  legacy: number
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  name: r.name,
  ...(r.email !== null && { email: r.email }),
  grants: JSON.parse(r.grants),
  disabled: r.disabled === 1,
  sessionVersion: r.session_version,
  createdAt: r.created_at,
  ...(r.created_by !== null && { createdBy: r.created_by }),
  ...(r.avatar_seed !== null && { avatarSeed: r.avatar_seed }),
  ...(r.last_seen_at !== null && { lastSeenAt: r.last_seen_at }),
  ...(r.legacy === 1 && { legacy: true }),
})

interface IdentityRow {
  provider: string
  subject: string
  user_id: string
  email: string | null
  username: string | null
  avatar_url: string | null
  updated_at: string | null
}

const toIdentity = (r: IdentityRow): Identity => ({
  provider: r.provider,
  subject: r.subject,
  userId: r.user_id,
  ...(r.email !== null && { email: r.email }),
  ...(r.username !== null && { username: r.username }),
  ...(r.avatar_url !== null && { avatarUrl: r.avatar_url }),
  ...(r.updated_at !== null && { updatedAt: r.updated_at }),
})

interface RepoAccessRow {
  user_id: string
  forge: string
  path: string
  level: number
  source: RepoAccess['source']
  synced_at: string
}

const toRepoAccess = (r: RepoAccessRow): RepoAccess => ({
  userId: r.user_id,
  forge: r.forge,
  path: r.path,
  level: r.level,
  source: r.source,
  syncedAt: r.synced_at,
})

interface LinkTokenRow {
  token_hash: string
  user_id: string
  purpose: LinkToken['purpose']
  expires_at: string
  used_at: string | null
  created_by: string | null
}

const toLinkToken = (r: LinkTokenRow): LinkToken => ({
  tokenHash: r.token_hash,
  userId: r.user_id,
  purpose: r.purpose,
  expiresAt: r.expires_at,
  ...(r.used_at !== null && { usedAt: r.used_at }),
  ...(r.created_by !== null && { createdBy: r.created_by }),
})

/**
 * A `Store` backed by SQLite (`bun:sqlite`). Opens the database in WAL mode with foreign keys on,
 * applies pending schema migrations, and behaves exactly like `memoryStore` for every contract in
 * `describeStoreContract`. One caveat: identities, link tokens and repository access reference their user,
 * so they can only be saved for a user that exists.
 */
export function sqliteStore({ path }: SqliteStoreOptions): Store {
  const db = new Database(path, { create: true, strict: true })
  db.run('PRAGMA journal_mode = WAL')
  db.run('PRAGMA foreign_keys = ON')
  db.run('PRAGMA busy_timeout = 5000')
  migrate(db)

  const sql = {
    analysisInsert: db.prepare(
      `INSERT INTO analyses (id, repo_forge, repo_path, kind, ref, sha, created_at, actor, data, metrics)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    analysisGet: db.query<AnalysisRow, [string]>('SELECT * FROM analyses WHERE id = ?'),
    analysisList: db.query<
      AnalysisRow,
      [string | null, string | null, string | null, string | null, string | null, number]
    >(
      `SELECT * FROM analyses
       WHERE (?1 IS NULL OR (repo_forge = ?1 AND repo_path = ?2)) AND (?3 IS NULL OR kind = ?3)
         AND (?4 IS NULL OR created_at < ?4) AND (?5 IS NULL OR created_at >= ?5)
       ORDER BY created_at DESC, seq DESC LIMIT ?6`,
    ),
    analysisHeads: db.query<
      AnalysisRow,
      [string | null, string | null, string | null, string | null, string | null, number]
    >(
      `SELECT seq, id, repo_forge, repo_path, kind, ref, sha, created_at, actor, 'null' AS data, metrics FROM analyses
       WHERE (?1 IS NULL OR (repo_forge = ?1 AND repo_path = ?2)) AND (?3 IS NULL OR kind = ?3)
         AND (?4 IS NULL OR created_at < ?4) AND (?5 IS NULL OR created_at >= ?5)
       ORDER BY created_at DESC, seq DESC LIMIT ?6`,
    ),
    analysisLatest: db.query<AnalysisRow, [string | null, string | null, string | null]>(
      `SELECT * FROM analyses WHERE seq IN (
         SELECT seq FROM (
           SELECT seq, ROW_NUMBER() OVER (
             PARTITION BY repo_forge, repo_path, kind ORDER BY created_at DESC, seq DESC) AS n
           FROM analyses
           WHERE (?1 IS NULL OR (repo_forge = ?1 AND repo_path = ?2)) AND (?3 IS NULL OR kind = ?3))
         WHERE n = 1)
       ORDER BY created_at DESC, seq DESC`,
    ),
    analysisLatestHeads: db.query<AnalysisRow, [string | null, string | null, string | null]>(
      `SELECT seq, id, repo_forge, repo_path, kind, ref, sha, created_at, actor, 'null' AS data, metrics
       FROM analyses WHERE seq IN (
         SELECT seq FROM (
           SELECT seq, ROW_NUMBER() OVER (
             PARTITION BY repo_forge, repo_path, kind ORDER BY created_at DESC, seq DESC) AS n
           FROM analyses
           WHERE (?1 IS NULL OR (repo_forge = ?1 AND repo_path = ?2)) AND (?3 IS NULL OR kind = ?3))
         WHERE n = 1)
       ORDER BY created_at DESC, seq DESC`,
    ),
    analysisPrune: db.prepare<unknown, [string, string, string, number]>(
      `DELETE FROM analyses
       WHERE repo_forge = ?1 AND repo_path = ?2 AND kind = ?3 AND seq NOT IN (
         SELECT seq FROM analyses WHERE repo_forge = ?1 AND repo_path = ?2 AND kind = ?3
         ORDER BY created_at DESC, seq DESC LIMIT ?4)`,
    ),
    analysisRemoveRepo: db.prepare<unknown, [string, string]>(
      'DELETE FROM analyses WHERE repo_forge = ?1 AND repo_path = ?2',
    ),
    credList: db.query<CredentialRow, []>('SELECT * FROM credentials ORDER BY seq'),
    credGet: db.query<CredentialRow, [string]>('SELECT * FROM credentials WHERE id = ?'),
    credPut: db.prepare(
      `INSERT INTO credentials (id, name, kind, url, scope, secret, expires_at, rotation, last_rotated_at, last_error, options, capabilities, created_at, updated_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, url = excluded.url, scope = excluded.scope,
         secret = excluded.secret, expires_at = excluded.expires_at, rotation = excluded.rotation,
         last_rotated_at = excluded.last_rotated_at, last_error = excluded.last_error, options = excluded.options,
         capabilities = excluded.capabilities, created_at = excluded.created_at, updated_at = excluded.updated_at,
         last_used_at = max(coalesce(last_used_at, excluded.last_used_at), coalesce(excluded.last_used_at, last_used_at))`,
    ),
    credRemove: db.prepare('DELETE FROM credentials WHERE id = ?'),
    credTouch: db.prepare<unknown, [string, string]>(
      'UPDATE credentials SET last_used_at = ?1 WHERE id = ?2 AND (last_used_at IS NULL OR last_used_at < ?1)',
    ),
    settingList: db.query<SettingRow, [string | null]>(
      'SELECT * FROM settings WHERE (?1 IS NULL OR key = ?1) ORDER BY seq',
    ),
    settingGet: db.query<SettingRow, [string]>('SELECT * FROM settings WHERE id = ?'),
    settingPut: db.prepare(
      `INSERT INTO settings (id, key, scope, value, secret, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET key = excluded.key, scope = excluded.scope, value = excluded.value,
         secret = excluded.secret, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ),
    settingRemove: db.prepare('DELETE FROM settings WHERE id = ?'),
    userList: db.query<UserRow, []>('SELECT * FROM users ORDER BY seq'),
    userGet: db.query<UserRow, [string]>('SELECT * FROM users WHERE id = ?'),
    userByEmail: db.query<UserRow, [string]>(
      'SELECT * FROM users WHERE email_lower = ? ORDER BY seq LIMIT 1',
    ),
    userPut: db.prepare(
      `INSERT INTO users (id, name, email, email_lower, grants, disabled, session_version, created_at, created_by, avatar_seed, last_seen_at, legacy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email, email_lower = excluded.email_lower,
         grants = excluded.grants, disabled = excluded.disabled, session_version = excluded.session_version,
         created_at = excluded.created_at, created_by = excluded.created_by, avatar_seed = excluded.avatar_seed,
         legacy = excluded.legacy,
         last_seen_at = max(coalesce(last_seen_at, excluded.last_seen_at), coalesce(excluded.last_seen_at, last_seen_at))`,
    ),
    userRemove: db.prepare('DELETE FROM users WHERE id = ?'),
    userTouch: db.prepare<unknown, [string, string]>(
      'UPDATE users SET last_seen_at = ?1 WHERE id = ?2 AND (last_seen_at IS NULL OR last_seen_at < ?1)',
    ),
    identityGet: db.query<IdentityRow, [string, string]>(
      'SELECT * FROM identities WHERE provider = ? AND subject = ?',
    ),
    identityListByUser: db.query<IdentityRow, [string]>(
      'SELECT * FROM identities WHERE user_id = ? ORDER BY provider, subject',
    ),
    identityByUsername: db.query<IdentityRow, [string, string]>(
      'SELECT * FROM identities WHERE provider = ? AND username = ? COLLATE NOCASE LIMIT 1',
    ),
    identityListByProvider: db.query<IdentityRow, [string]>(
      'SELECT * FROM identities WHERE provider = ? ORDER BY subject',
    ),
    identityPut: db.prepare(
      `INSERT INTO identities (provider, subject, user_id, email, username, avatar_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, subject) DO UPDATE SET user_id = excluded.user_id, email = excluded.email,
         username = excluded.username, avatar_url = excluded.avatar_url, updated_at = excluded.updated_at`,
    ),
    identityRemove: db.prepare('DELETE FROM identities WHERE provider = ? AND subject = ?'),
    accessList: db.query<RepoAccessRow, [string]>(
      'SELECT * FROM repo_access WHERE user_id = ? ORDER BY forge, path',
    ),
    accessByRepo: db.query<RepoAccessRow, [string, string]>(
      'SELECT * FROM repo_access WHERE forge = ? AND path = ? ORDER BY user_id',
    ),
    accessClearUser: db.prepare('DELETE FROM repo_access WHERE user_id = ?'),
    accessClearRepo: db.prepare('DELETE FROM repo_access WHERE forge = ? AND path = ?'),
    accessInsert: db.prepare(
      `INSERT INTO repo_access (user_id, forge, path, level, source, synced_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, forge, path) DO UPDATE SET level = excluded.level, source = excluded.source,
         synced_at = excluded.synced_at`,
    ),
    tokenGet: db.query<LinkTokenRow, [string]>('SELECT * FROM link_tokens WHERE token_hash = ?'),
    tokenConsume: db.prepare(
      'UPDATE link_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL',
    ),
    tokenPut: db.prepare(
      `INSERT INTO link_tokens (token_hash, user_id, purpose, expires_at, used_at, created_by) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (token_hash) DO UPDATE SET user_id = excluded.user_id, purpose = excluded.purpose,
         expires_at = excluded.expires_at, used_at = excluded.used_at, created_by = excluded.created_by`,
    ),
  }

  return {
    analyses: {
      async add(record) {
        const stored: AnalysisRecord = { ...record, id: crypto.randomUUID() }
        sql.analysisInsert.run(
          stored.id,
          record.repo.forge,
          record.repo.path,
          record.kind,
          orNull(record.ref),
          orNull(record.sha),
          record.createdAt,
          orNull(record.actor),
          json(record.data),
          record.metrics === undefined ? null : json(record.metrics),
        )
        return stored
      },
      async get(id) {
        const row = sql.analysisGet.get(id)
        return row ? toAnalysis(row) : undefined
      },
      async list({ repo, kind, before, since, limit = 50 } = {}) {
        return sql.analysisList
          .all(
            orNull(repo?.forge),
            orNull(repo?.path),
            orNull(kind),
            orNull(before),
            orNull(since),
            limit,
          )
          .map(toAnalysis)
      },
      async heads({ repo, kind, before, since, limit = 50 } = {}) {
        return sql.analysisHeads
          .all(
            orNull(repo?.forge),
            orNull(repo?.path),
            orNull(kind),
            orNull(before),
            orNull(since),
            limit,
          )
          .map((row) => {
            const { data: _, ...head } = toAnalysis(row)
            return head
          })
      },
      async latest({ repo, kind } = {}) {
        return sql.analysisLatest
          .all(orNull(repo?.forge), orNull(repo?.path), orNull(kind))
          .map(toAnalysis)
      },
      async latestHeads({ repo, kind } = {}) {
        return sql.analysisLatestHeads
          .all(orNull(repo?.forge), orNull(repo?.path), orNull(kind))
          .map((row) => {
            const { data: _, ...head } = toAnalysis(row)
            return head
          })
      },
      async prune({ repo, kind, keep }) {
        return sql.analysisPrune.run(repo.forge, repo.path, kind, Math.max(keep, 0)).changes
      },
      async removeRepo(repo) {
        return sql.analysisRemoveRepo.run(repo.forge, repo.path).changes
      },
    },
    credentials: {
      async list() {
        return sql.credList.all().map(toCredential)
      },
      async get(id) {
        const row = sql.credGet.get(id)
        return row ? toCredential(row) : undefined
      },
      async put(c) {
        sql.credPut.run(
          c.id,
          c.name,
          c.kind,
          c.url,
          json(c.scope),
          c.secret,
          orNull(c.expiresAt),
          c.rotation ? json(c.rotation) : null,
          orNull(c.lastRotatedAt),
          orNull(c.lastError),
          c.options ? json(c.options) : null,
          c.capabilities ? json(c.capabilities) : null,
          c.createdAt,
          c.updatedAt,
          orNull(c.lastUsedAt),
        )
      },
      async remove(id) {
        sql.credRemove.run(id)
      },
      async touch(id, at) {
        sql.credTouch.run(at, id)
      },
    },
    settings: {
      async list(key) {
        return sql.settingList.all(orNull(key)).map(toSetting)
      },
      async get(id) {
        const row = sql.settingGet.get(id)
        return row ? toSetting(row) : undefined
      },
      async put(e) {
        sql.settingPut.run(
          e.id,
          e.key,
          json(e.scope),
          json(e.value),
          e.secret ? 1 : 0,
          e.updatedAt,
          orNull(e.updatedBy),
        )
      },
      async remove(id) {
        sql.settingRemove.run(id)
      },
    },
    users: {
      async listUsers() {
        return sql.userList.all().map(toUser)
      },
      async getUser(id) {
        const row = sql.userGet.get(id)
        return row ? toUser(row) : undefined
      },
      async findUserByEmail(email) {
        const row = sql.userByEmail.get(email.toLowerCase())
        return row ? toUser(row) : undefined
      },
      async putUser(u) {
        sql.userPut.run(
          u.id,
          u.name,
          orNull(u.email),
          u.email?.toLowerCase() ?? null,
          json(u.grants),
          u.disabled ? 1 : 0,
          u.sessionVersion,
          u.createdAt,
          orNull(u.createdBy),
          orNull(u.avatarSeed),
          orNull(u.lastSeenAt),
          u.legacy ? 1 : 0,
        )
      },
      async touchUser(id, at) {
        sql.userTouch.run(at, id)
      },
      async removeUser(id) {
        sql.userRemove.run(id)
      },
      async findIdentity(provider, subject) {
        const row = sql.identityGet.get(provider, subject)
        return row ? toIdentity(row) : undefined
      },
      async listIdentities(userId) {
        return sql.identityListByUser.all(userId).map(toIdentity)
      },
      async findIdentityByUsername(provider, username) {
        const row = sql.identityByUsername.get(provider, username)
        return row ? toIdentity(row) : undefined
      },
      async listIdentitiesByProvider(provider) {
        return sql.identityListByProvider.all(provider).map(toIdentity)
      },
      async putIdentity(i) {
        sql.identityPut.run(
          i.provider,
          i.subject,
          i.userId,
          orNull(i.email),
          orNull(i.username),
          orNull(i.avatarUrl),
          orNull(i.updatedAt),
        )
      },
      async removeIdentity(provider, subject) {
        sql.identityRemove.run(provider, subject)
      },
      async putLinkToken(t) {
        sql.tokenPut.run(
          t.tokenHash,
          t.userId,
          t.purpose,
          t.expiresAt,
          orNull(t.usedAt),
          orNull(t.createdBy),
        )
      },
      async getLinkToken(hash) {
        const row = sql.tokenGet.get(hash)
        return row ? toLinkToken(row) : undefined
      },
      async consumeLinkToken(hash, at) {
        return sql.tokenConsume.run(at, hash).changes === 1
      },
      async listRepoAccess(userId) {
        return sql.accessList.all(userId).map(toRepoAccess)
      },
      async replaceRepoAccess(userId, rows) {
        db.transaction(() => {
          sql.accessClearUser.run(userId)
          for (const r of rows) {
            sql.accessInsert.run(userId, r.forge, r.path, r.level, r.source, r.syncedAt)
          }
        })()
      },
      async listRepoAccessByRepo(forge, repoPath) {
        return sql.accessByRepo.all(forge, repoPath).map(toRepoAccess)
      },
      async removeRepoAccessForRepo(forge, repoPath) {
        sql.accessClearRepo.run(forge, repoPath)
      },
    },
    jobs: sqliteJobs(db),
    reviewRules: sqliteReviewRules(db),
    reviewSignals: sqliteReviewSignals(db),
    reviewGates: sqliteReviewGates(db),
    approvals: sqliteApprovals(db),
    aiUsage: sqliteAiUsage(db),
    config: sqliteConfig(db),
    kv: sqliteKv(db),
    audit: sqliteAudit(db),
    libraries: sqliteLibraries(db),
    slackMessages: sqliteSlackMessages(db),
    activity: sqliteActivity(db),
    jiraQa: sqliteJiraQa(db),
    slackOps: sqliteSlackOps(db),
    atlassianIndex: sqliteAtlassianIndex(db),
    repoSnapshots: sqliteRepoSnapshots(db),
    database: sqliteDatabase(db),
    async close() {
      db.close()
    },
  }
}

interface JobRow {
  id: string
  analyzer: string
  repo_forge: string
  repo_path: string
  ref: string | null
  options: string
  trigger: Job['trigger']
  status: Job['status']
  attempts: number
  max_attempts: number
  run_after: string
  created_at: string
  started_at: string | null
  finished_at: string | null
  worker_id: string | null
  heartbeat_at: string | null
  error: string | null
  analysis_id: string | null
  error_signature: string | null
  attempts_history: string
  actor: string | null
  schedule: string | null
  reason: string | null
  progress: string | null
}

const toJob = (r: JobRow): Job => ({
  id: r.id,
  analyzer: r.analyzer,
  repo: { forge: r.repo_forge, path: r.repo_path },
  ...(r.ref !== null && { ref: r.ref }),
  options: JSON.parse(r.options),
  trigger: r.trigger,
  status: r.status,
  attempts: r.attempts,
  maxAttempts: r.max_attempts,
  runAfter: r.run_after,
  createdAt: r.created_at,
  ...(r.started_at !== null && { startedAt: r.started_at }),
  ...(r.finished_at !== null && { finishedAt: r.finished_at }),
  ...(r.worker_id !== null && { workerId: r.worker_id }),
  ...(r.heartbeat_at !== null && { heartbeatAt: r.heartbeat_at }),
  ...(r.error !== null && { error: r.error }),
  ...(r.error_signature !== null && { errorSignature: r.error_signature }),
  attemptsHistory: JSON.parse(r.attempts_history),
  ...(r.analysis_id !== null && { analysisId: r.analysis_id }),
  ...(r.actor !== null && { actor: r.actor }),
  ...(r.schedule !== null && { schedule: r.schedule }),
  ...(r.reason !== null && { reason: r.reason }),
  ...(r.progress !== null && { progress: JSON.parse(r.progress) }),
})

/** `attempts_history` with the patch in parameter `param` (a JSON object) merged into its running last attempt. */
const endAttempt = (param: string) =>
  `CASE WHEN json_extract(attempts_history, '$[#-1].status') = 'running'
     THEN json_set(attempts_history, '$[#-1]', json_patch(json_extract(attempts_history, '$[#-1]'), ${param}))
     ELSE attempts_history END`

/** JSON of an attempt patch; absent fields are left out so they do not overwrite anything. */
const attemptPatch = (patch: Record<string, string | undefined>) =>
  JSON.stringify(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)))

/** SQL condition and parameter limiting jobs to `repos` (none when omitted). */
const reposParam = (repos: { forge: string; path: string }[] | undefined) =>
  repos === undefined ? null : JSON.stringify(repos.map((repo) => [repo.forge, repo.path]))

const MATCHES_SEARCH = (text: string, analyzers: string) =>
  `(${text} IS NULL OR lower(id) LIKE ${text} || '%' ESCAPE '\\'
     OR lower(repo_path) LIKE '%' || ${text} || '%' ESCAPE '\\'
     OR lower(analyzer) LIKE '%' || ${text} || '%' ESCAPE '\\'
     OR analyzer IN (SELECT value FROM json_each(${analyzers})))`

const IN_REPOS = (param: string) =>
  `(${param} IS NULL OR EXISTS (SELECT 1 FROM json_each(${param}) r
     WHERE json_extract(r.value, '$[0]') = repo_forge AND json_extract(r.value, '$[1]') = repo_path))`

const searchParams = (search: JobSearch | undefined): [string | null, string] => [
  search ? likeText(search.text) : null,
  json(search?.analyzers ?? []),
]

interface FailureRow {
  analyzer: string
  error_signature: string
  count: number
  repos: number
  first_at: string
  last_at: string
  id: string
  error: string | null
}

type ClaimParams = [string, string, string, string, string, string | null, string]

const claimStatement = (urgent: boolean) =>
  `UPDATE jobs SET status = 'running', attempts = attempts + 1, worker_id = ?1, started_at = ?2,
     heartbeat_at = ?2, finished_at = NULL,
     attempts_history = json_insert(attempts_history, '$[#]',
       json_object('n', attempts + 1, 'status', 'running', 'startedAt', ?2, 'workerId', ?1))
   WHERE id = (
     SELECT j.id FROM jobs j
     WHERE j.status = 'queued'
       AND ${urgent ? `j.run_after <= ?2 AND j.analyzer IN (SELECT value FROM json_each(?3))` : `j.run_after <= ?3`}
       AND (?6 IS NULL OR j.analyzer IN (SELECT value FROM json_each(?6)))
       AND j.analyzer NOT IN (SELECT value FROM json_each(?7))
       AND NOT EXISTS (
         SELECT 1 FROM jobs r
         WHERE r.status = 'running' AND r.repo_forge = j.repo_forge AND r.repo_path = j.repo_path
           AND (r.analyzer = j.analyzer OR j.analyzer IN (SELECT value FROM json_each(?4)))
       )
       AND NOT EXISTS (
         SELECT 1 FROM jobs d
         WHERE d.repo_forge = j.repo_forge AND d.repo_path = j.repo_path
           AND (d.analyzer IN (SELECT value FROM json_each(?4))
             OR d.analyzer IN (SELECT value FROM json_each(?5, '$.' || json_quote(j.analyzer))))
           AND (d.status = 'running'${
             urgent
               ? ''
               : `
             OR (d.status = 'queued' AND (d.run_after < j.run_after
               OR (d.run_after = j.run_after AND d.seq < j.seq)))`
           })
       )
     ORDER BY j.run_after, j.seq LIMIT 1
   )
   RETURNING *`

function sqliteJobs(db: Database): JobStore {
  const sql = {
    insert: db.query<
      JobRow,
      [
        string,
        string,
        string,
        string,
        string | null,
        string,
        string,
        number,
        string,
        string,
        string | null,
        string | null,
        string | null,
      ]
    >(
      `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, ref, options, trigger, status, attempts,
         max_attempts, run_after, created_at, actor, schedule, reason)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'queued', 0, ?8, ?9, ?10, ?11, ?12, ?13)
       RETURNING *`,
    ),
    // One statement, so picking and taking the job is atomic even across processes.
    claim: db.query<JobRow, ClaimParams>(claimStatement(false)),
    claimUrgent: db.query<JobRow, ClaimParams>(claimStatement(true)),
    heartbeat: db.query<{ id: string }, [string, string, string]>(
      `UPDATE jobs SET heartbeat_at = ?3 WHERE id = ?1 AND worker_id = ?2 AND status = 'running'
       RETURNING id`,
    ),
    progress: db.query<{ id: string }, [string, string, string]>(
      `UPDATE jobs SET progress = ?3 WHERE id = ?1 AND worker_id = ?2 AND status = 'running'
       RETURNING id`,
    ),
    complete: db.query<JobRow, [string, string, string | null, string]>(
      `UPDATE jobs SET status = 'succeeded', finished_at = ?2, error = NULL, error_signature = NULL, progress = NULL,
         analysis_id = COALESCE(?3, analysis_id), attempts_history = ${endAttempt('?4')}
       WHERE id = ?1 AND status = 'running'
       RETURNING *`,
    ),
    fail: db.query<JobRow, [string, string, string, string | null, string, string, number]>(
      `UPDATE jobs SET error = ?3, error_signature = ?5, attempts_history = ${endAttempt('?6')}, progress = NULL,
         max_attempts = max_attempts + ?7,
         status = CASE WHEN (?7 = 1 OR (?4 IS NOT NULL AND attempts < max_attempts)) THEN 'queued' ELSE 'failed' END,
         run_after = CASE WHEN (?7 = 1 OR (?4 IS NOT NULL AND attempts < max_attempts)) THEN COALESCE(?4, ?2) ELSE run_after END,
         worker_id = CASE WHEN (?7 = 1 OR (?4 IS NOT NULL AND attempts < max_attempts)) THEN NULL ELSE worker_id END,
         finished_at = CASE WHEN (?7 = 1 OR (?4 IS NOT NULL AND attempts < max_attempts)) THEN finished_at ELSE ?2 END
       WHERE id = ?1 AND status = 'running'
       RETURNING *`,
    ),
    block: db.query<JobRow, [string, string, string, string]>(
      `UPDATE jobs SET status = 'blocked', finished_at = ?2, error = ?3, error_signature = NULL, progress = NULL,
         attempts_history = ${endAttempt('?4')}
       WHERE id = ?1 AND status = 'running'
       RETURNING *`,
    ),
    cancel: db.query<JobRow, [string, string, string]>(
      `UPDATE jobs SET status = 'canceled', finished_at = ?2, attempts_history = ${endAttempt('?3')}, progress = NULL
       WHERE id = ?1 AND status IN ('queued', 'running')
       RETURNING *`,
    ),
    recover: db.query<JobRow, [string, string, string, string, string]>(
      `UPDATE jobs SET error = ?3, error_signature = ?4, attempts_history = ${endAttempt('?5')}, progress = NULL,
         status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
         run_after = CASE WHEN attempts < max_attempts THEN ?2 ELSE run_after END,
         worker_id = CASE WHEN attempts < max_attempts THEN NULL ELSE worker_id END,
         finished_at = CASE WHEN attempts < max_attempts THEN finished_at ELSE ?2 END
       WHERE status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < ?1)
       RETURNING *`,
    ),
    get: db.query<JobRow, [string]>('SELECT * FROM jobs WHERE id = ?'),
    list: db.query<
      JobRow,
      [
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        number,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
      ]
    >(
      `SELECT * FROM jobs
       WHERE (?1 IS NULL OR status IN (SELECT value FROM json_each(?1)))
         AND (?2 IS NULL OR (repo_forge = ?2 AND repo_path = ?3))
         AND (?4 IS NULL OR analyzer = ?4)
         AND (?5 IS NULL OR created_at < ?5)
         AND (?7 IS NULL OR schedule = ?7)
         AND (?8 IS NULL OR error_signature = ?8)
         AND ${IN_REPOS('?9')}
         AND (?10 IS NULL OR trigger = ?10)
         AND (?11 IS NULL OR analysis_id = ?11)
         AND ${MATCHES_SEARCH('?12', '?13')}
       ORDER BY created_at DESC, seq DESC LIMIT ?6`,
    ),
    count: db.query<
      { status: JobStatus; count: number },
      [
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
      ]
    >(
      `SELECT status, count(*) AS count FROM jobs
       WHERE (?1 IS NULL OR status IN (SELECT value FROM json_each(?1)))
         AND (?2 IS NULL OR (repo_forge = ?2 AND repo_path = ?3))
         AND (?4 IS NULL OR analyzer = ?4)
         AND (?5 IS NULL OR created_at >= ?5)
         AND (?6 IS NULL OR schedule = ?6)
         AND (?7 IS NULL OR error_signature = ?7)
         AND ${IN_REPOS('?8')}
         AND (?9 IS NULL OR trigger = ?9)
         AND (?10 IS NULL OR analysis_id = ?10)
         AND ${MATCHES_SEARCH('?11', '?12')}
       GROUP BY status`,
    ),
    // SQLite takes the bare id and error from the row that holds max(finished_at).
    failures: db.query<FailureRow, [string, string | null, string | null, number]>(
      `SELECT analyzer, error_signature, count(*) AS count,
         count(DISTINCT repo_forge || ':' || repo_path) AS repos,
         min(finished_at) AS first_at, max(finished_at) AS last_at, id, error
       FROM jobs
       WHERE status = 'failed' AND error_signature IS NOT NULL AND finished_at >= ?1
         AND (?2 IS NULL OR analyzer = ?2) AND ${IN_REPOS('?3')}
       GROUP BY analyzer, error_signature
       ORDER BY last_at DESC LIMIT ?4`,
    ),
    targets: db.query<{ repo_forge: string; repo_path: string }, []>(
      'SELECT DISTINCT repo_forge, repo_path FROM jobs',
    ),
  }

  const one = (row: JobRow | null) => (row ? toJob(row) : undefined)

  return {
    async enqueue(job) {
      const row = sql.insert.get(
        crypto.randomUUID(),
        job.analyzer,
        job.repo.forge,
        job.repo.path,
        orNull(job.ref),
        json(job.options ?? {}),
        job.trigger,
        job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        job.runAfter ?? job.createdAt,
        job.createdAt,
        orNull(job.actor),
        orNull(job.schedule),
        orNull(job.reason),
      )
      if (!row) throw new Error('job insert returned nothing')
      return toJob(row)
    },
    async claim(
      workerId,
      now,
      { exclusive = [], after = {}, delayMs, only, except = [], priority = [] } = {},
    ) {
      const shared = [
        JSON.stringify(exclusive),
        JSON.stringify(after),
        only ? JSON.stringify(only) : null,
        JSON.stringify(except),
      ] as const
      const urgent =
        priority.length > 0
          ? sql.claimUrgent.get(workerId, now, JSON.stringify(priority), ...shared)
          : null
      return one(urgent ?? sql.claim.get(workerId, now, claimDueBy(now, delayMs), ...shared))
    },
    async heartbeat(id, workerId, now) {
      return sql.heartbeat.get(id, workerId, now) !== null
    },
    async progress(id, workerId, progress) {
      return sql.progress.get(id, workerId, JSON.stringify(progress)) !== null
    },
    async complete(id, { at, analysisId }) {
      return one(
        sql.complete.get(
          id,
          at,
          orNull(analysisId),
          attemptPatch({ status: 'succeeded', finishedAt: at }),
        ),
      )
    },
    async fail(id, { at, error, retryAt, step, requeue }) {
      return one(
        sql.fail.get(
          id,
          at,
          error,
          orNull(retryAt),
          errorSignature(error),
          attemptPatch({ status: 'failed', finishedAt: at, error, step }),
          requeue ? 1 : 0,
        ),
      )
    },
    async block(id, { at, error }) {
      return one(
        sql.block.get(id, at, error, attemptPatch({ status: 'blocked', finishedAt: at, error })),
      )
    },
    async cancel(id, at) {
      return one(
        sql.cancel.get(id, at, attemptPatch({ status: 'canceled', finishedAt: at })) ??
          sql.get.get(id),
      )
    },
    async recoverStale(heartbeatBefore, at) {
      return sql.recover
        .all(
          heartbeatBefore,
          at,
          STALE_JOB_ERROR,
          errorSignature(STALE_JOB_ERROR),
          attemptPatch({
            status: 'failed',
            finishedAt: at,
            error: STALE_JOB_ERROR,
          }),
        )
        .map(toJob)
    },
    async get(id) {
      return one(sql.get.get(id))
    },
    async list(query = {}) {
      const { status, repo, analyzer, schedule, trigger, before, repos, limit = 50 } = query
      return sql.list
        .all(
          status === undefined ? null : json([status].flat()),
          orNull(repo?.forge),
          orNull(repo?.path),
          orNull(analyzer),
          orNull(before),
          limit,
          orNull(schedule),
          orNull(query.errorSignature),
          reposParam(repos),
          orNull(trigger),
          orNull(query.analysisId),
          ...searchParams(query.search),
        )
        .map(toJob)
    },
    async count(query = {}) {
      const { status, repo, analyzer, schedule, trigger, since, repos } = query
      return jobCounts(
        sql.count
          .all(
            status === undefined ? null : json([status].flat()),
            orNull(repo?.forge),
            orNull(repo?.path),
            orNull(analyzer),
            orNull(since),
            orNull(schedule),
            orNull(query.errorSignature),
            reposParam(repos),
            orNull(trigger),
            orNull(query.analysisId),
            ...searchParams(query.search),
          )
          .map((row) => [row.status, row.count] as const),
      )
    },
    async failures({ since, analyzer, repos, limit = 50 }) {
      return sql.failures.all(since, orNull(analyzer), reposParam(repos), limit).map((row) => ({
        analyzer: row.analyzer,
        errorSignature: row.error_signature,
        count: row.count,
        repos: row.repos,
        firstAt: row.first_at,
        lastAt: row.last_at,
        latestJobId: row.id,
        error: row.error ?? '',
      }))
    },
    async targets() {
      return sql.targets.all().map((row) => ({
        repo: { forge: row.repo_forge, path: row.repo_path },
      }))
    },
  }
}
