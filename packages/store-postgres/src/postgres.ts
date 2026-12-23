import type { Store } from '@holtkeeper/store'
import { SQL } from 'bun'

import { postgresActivity } from './activity.ts'
import { postgresAiUsage } from './ai-usage.ts'
import { postgresApprovals } from './approvals.ts'
import { postgresAtlassianIndex } from './atlassian-index.ts'
import { postgresAudit } from './audit.ts'
import { postgresConfig, postgresKv } from './config.ts'
import { postgresDatabase } from './database.ts'
import { postgresJiraQa } from './jira-qa.ts'
import { postgresJobs } from './jobs.ts'
import { postgresLibraries } from './libraries.ts'
import { checkSchemaName, migrate } from './migrations.ts'
import { postgresRepoSnapshots } from './repo-snapshots.ts'
import { postgresReviewGates } from './review-gates.ts'
import { postgresReviewRules } from './review-rules.ts'
import { postgresReviewSignals } from './review-signals.ts'
import {
  type AnalysisRow,
  type CredentialRow,
  type IdentityRow,
  type LinkTokenRow,
  type RepoAccessRow,
  type SettingRow,
  type UserRow,
  toAnalysis,
  toCredential,
  toIdentity,
  toLinkToken,
  toRepoAccess,
  toSetting,
  toUser,
} from './rows.ts'
import { postgresSlackOps } from './slack-ops.ts'
import { postgresSlackMessages } from './slack.ts'
import { type Db, tables } from './tables.ts'

/** TLS for the connection: an SSL mode, `true` for `require`, or Bun's TLS options (CA, certs). */
export type PostgresSsl =
  | boolean
  | 'disable'
  | 'prefer'
  | 'require'
  | 'verify-ca'
  | 'verify-full'
  | SQL.TLSOptions

/** Options for `postgresStore`. */
export interface PostgresStoreOptions {
  /**
   * Connection URL, `postgres://user:password@host:5432/db`, or a reference to an environment
   * variable holding it (`env('DATABASE_URL')` from `@holtkeeper/forge`). Read on first use.
   */
  url: string | { env: string }
  /** Schema that holds every table, created on first use. Lowercase letters, digits, `_`. Default `holtkeeper`. */
  schema?: string
  /** Pool size: the most connections this process opens. Default 10. */
  max?: number
  /** TLS settings; by default the URL's `sslmode` decides. */
  ssl?: PostgresSsl
}

/** A Postgres-backed `Store`. */
export interface PostgresStore extends Store {
  /**
   * Connects and applies pending migrations. Every other method does this on first use; call it
   * at startup to fail fast on a wrong URL or missing permissions.
   */
  ready(): Promise<void>
}

/** The connection URL of the options; throws when the referenced variable is unset or empty. */
export function resolveUrl(url: PostgresStoreOptions['url']): string {
  if (typeof url === 'string') return url
  const value = process.env[url.env]
  if (!value) throw new Error(`environment variable ${url.env} is not set`)
  return value
}

/**
 * A `Store` backed by PostgreSQL through Bun's built-in client (`Bun.SQL`), with every table in
 * one schema. Creating it does not connect: the pool opens and pending migrations run on the
 * first call (or `ready()`), and a failed start is retried by the next call. It behaves like
 * `memoryStore` for every contract in `describeStoreContract`. Like SQLite, identities, link
 * tokens and repository access can only be saved for a user that exists; `removeUser` cascades to
 * them.
 */
export function postgresStore(options: PostgresStoreOptions): PostgresStore {
  const schema = checkSchemaName(options.schema ?? 'holtkeeper')
  let client: SQL | undefined
  let starting: Promise<Db> | undefined

  const db = (): Promise<Db> =>
    (starting ??= (async () => {
      client ??= new SQL(resolveUrl(options.url), {
        max: options.max ?? 10,
        ...(options.ssl !== undefined && { tls: options.ssl }),
        // Prepared statements with `($1 IS NULL OR col = $2)` filters get a generic plan after five
        // runs, which cannot use an index for the filter; plan each run for its values instead.
        connection: {
          application_name: 'holtkeeper',
          TimeZone: 'UTC',
          plan_cache_mode: 'force_custom_plan',
        },
      })
      await migrate(client, schema)
      return { sql: client, t: tables(client, schema) }
    })().catch((error: unknown) => {
      starting = undefined
      throw error
    }))

  return {
    ...coreStores(db),
    jobs: postgresJobs(db),
    reviewRules: postgresReviewRules(db, schema),
    reviewSignals: postgresReviewSignals(db),
    reviewGates: postgresReviewGates(db),
    approvals: postgresApprovals(db, schema),
    aiUsage: postgresAiUsage(db),
    config: postgresConfig(db, schema),
    kv: postgresKv(db),
    audit: postgresAudit(db),
    libraries: postgresLibraries(db),
    slackMessages: postgresSlackMessages(db),
    activity: postgresActivity(db),
    jiraQa: postgresJiraQa(db),
    slackOps: postgresSlackOps(db),
    atlassianIndex: postgresAtlassianIndex(db, schema),
    repoSnapshots: postgresRepoSnapshots(db),
    database: postgresDatabase(db, schema),
    async ready() {
      await db()
    },
    async close() {
      const open = client
      client = undefined
      starting = undefined
      await open?.close()
    },
  }
}

type CoreStores = Pick<Store, 'analyses' | 'credentials' | 'settings' | 'users'>

/** The row an `INSERT ... RETURNING` produced; throws when the server returned none. */
function inserted<T>(row: T | undefined): T {
  if (row === undefined) throw new Error('insert returned no row')
  return row
}

const orNull = <T>(value: T | undefined) => value ?? null

function coreStores(db: () => Promise<Db>): CoreStores {
  return {
    analyses: {
      async add(record) {
        const { sql, t } = await db()
        const [row]: AnalysisRow[] = await sql`
          INSERT INTO ${t.analyses} (id, repo_forge, repo_path, kind, ref, sha, created_at, actor, data, metrics)
          VALUES (${crypto.randomUUID()}, ${record.repo.forge}, ${record.repo.path}, ${record.kind},
            ${orNull(record.ref)}, ${orNull(record.sha)}, ${record.createdAt}, ${orNull(record.actor)}, ${sql.json(record.data)},
            ${record.metrics === undefined ? null : sql.json(record.metrics)})
          RETURNING *`
        return toAnalysis(inserted(row))
      },
      async get(id) {
        const { sql, t } = await db()
        const [row]: AnalysisRow[] = await sql`SELECT * FROM ${t.analyses} WHERE id = ${id}`
        return row ? toAnalysis(row) : undefined
      },
      async list({ repo, kind, before, since, limit = 50 } = {}) {
        const { sql, t } = await db()
        const rows: AnalysisRow[] = await sql`
          SELECT * FROM ${t.analyses}
          WHERE (${orNull(repo?.forge)}::text IS NULL
              OR (repo_forge = ${orNull(repo?.forge)}::text AND repo_path = ${orNull(repo?.path)}::text))
            AND (${orNull(kind)}::text IS NULL OR kind = ${orNull(kind)}::text)
            AND (${orNull(before)}::timestamptz IS NULL OR created_at < ${orNull(before)}::timestamptz)
            AND (${orNull(since)}::timestamptz IS NULL OR created_at >= ${orNull(since)}::timestamptz)
          ORDER BY created_at DESC, seq DESC LIMIT ${limit}`
        return rows.map(toAnalysis)
      },
      async heads({ repo, kind, before, since, limit = 50 } = {}) {
        const { sql, t } = await db()
        const rows: AnalysisRow[] = await sql`
          SELECT seq, id, repo_forge, repo_path, kind, ref, sha, created_at, actor, NULL::jsonb AS data, metrics
          FROM ${t.analyses}
          WHERE (${orNull(repo?.forge)}::text IS NULL
              OR (repo_forge = ${orNull(repo?.forge)}::text AND repo_path = ${orNull(repo?.path)}::text))
            AND (${orNull(kind)}::text IS NULL OR kind = ${orNull(kind)}::text)
            AND (${orNull(before)}::timestamptz IS NULL OR created_at < ${orNull(before)}::timestamptz)
            AND (${orNull(since)}::timestamptz IS NULL OR created_at >= ${orNull(since)}::timestamptz)
          ORDER BY created_at DESC, seq DESC LIMIT ${limit}`
        return rows.map((row) => {
          const { data: _, ...head } = toAnalysis(row)
          return head
        })
      },
      async latest({ repo, kind } = {}) {
        const { sql, t } = await db()
        const rows: AnalysisRow[] = await sql`
          SELECT * FROM ${t.analyses} WHERE seq IN (
            SELECT DISTINCT ON (repo_forge, repo_path, kind) seq FROM ${t.analyses}
            WHERE (${orNull(repo?.forge)}::text IS NULL
                OR (repo_forge = ${orNull(repo?.forge)}::text AND repo_path = ${orNull(repo?.path)}::text))
              AND (${orNull(kind)}::text IS NULL OR kind = ${orNull(kind)}::text)
            ORDER BY repo_forge, repo_path, kind, created_at DESC, seq DESC)
          ORDER BY created_at DESC, seq DESC`
        return rows.map(toAnalysis)
      },
      async latestHeads({ repo, kind } = {}) {
        const { sql, t } = await db()
        const rows: AnalysisRow[] = await sql`
          SELECT seq, id, repo_forge, repo_path, kind, ref, sha, created_at, actor, NULL::jsonb AS data, metrics
          FROM ${t.analyses} WHERE seq IN (
            SELECT DISTINCT ON (repo_forge, repo_path, kind) seq FROM ${t.analyses}
            WHERE (${orNull(repo?.forge)}::text IS NULL
                OR (repo_forge = ${orNull(repo?.forge)}::text AND repo_path = ${orNull(repo?.path)}::text))
              AND (${orNull(kind)}::text IS NULL OR kind = ${orNull(kind)}::text)
            ORDER BY repo_forge, repo_path, kind, created_at DESC, seq DESC)
          ORDER BY created_at DESC, seq DESC`
        return rows.map((row) => {
          const { data: _, ...head } = toAnalysis(row)
          return head
        })
      },
      async prune({ repo, kind, keep }) {
        const { sql, t } = await db()
        const result = await sql`
          DELETE FROM ${t.analyses}
          WHERE repo_forge = ${repo.forge} AND repo_path = ${repo.path} AND kind = ${kind}
            AND seq NOT IN (
              SELECT seq FROM ${t.analyses}
              WHERE repo_forge = ${repo.forge} AND repo_path = ${repo.path} AND kind = ${kind}
              ORDER BY created_at DESC, seq DESC LIMIT ${Math.max(keep, 0)})`
        return result.count
      },
      async removeRepo(repo) {
        const { sql, t } = await db()
        const result = await sql`
          DELETE FROM ${t.analyses}
          WHERE repo_forge = ${repo.forge} AND repo_path = ${repo.path}`
        return result.count
      },
    },
    credentials: {
      async list() {
        const { sql, t } = await db()
        const rows: CredentialRow[] = await sql`SELECT * FROM ${t.credentials} ORDER BY seq`
        return rows.map(toCredential)
      },
      async get(id) {
        const { sql, t } = await db()
        const [row]: CredentialRow[] = await sql`SELECT * FROM ${t.credentials} WHERE id = ${id}`
        return row ? toCredential(row) : undefined
      },
      async put(c) {
        const { sql, t } = await db()
        await sql`
          INSERT INTO ${t.credentials} AS cur (id, name, kind, url, scope, secret, expires_at, rotation,
            last_rotated_at, last_error, options, capabilities, created_at, updated_at, last_used_at)
          VALUES (${c.id}, ${c.name}, ${c.kind}, ${c.url}, ${sql.json(c.scope)}, ${c.secret},
            ${orNull(c.expiresAt)}, ${c.rotation ? sql.json(c.rotation) : null}, ${orNull(c.lastRotatedAt)},
            ${orNull(c.lastError)}, ${c.options ? sql.json(c.options) : null},
            ${c.capabilities ? sql.json(c.capabilities) : null}, ${c.createdAt}, ${c.updatedAt},
            ${orNull(c.lastUsedAt)}::timestamptz)
          ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, url = excluded.url,
            scope = excluded.scope, secret = excluded.secret, expires_at = excluded.expires_at,
            rotation = excluded.rotation, last_rotated_at = excluded.last_rotated_at,
            last_error = excluded.last_error, options = excluded.options,
            capabilities = excluded.capabilities, created_at = excluded.created_at, updated_at = excluded.updated_at,
            last_used_at = GREATEST(cur.last_used_at, excluded.last_used_at)`
      },
      async remove(id) {
        const { sql, t } = await db()
        await sql`DELETE FROM ${t.credentials} WHERE id = ${id}`
      },
      async touch(id, at) {
        const { sql, t } = await db()
        await sql`
          UPDATE ${t.credentials} SET last_used_at = ${at}::timestamptz
          WHERE id = ${id} AND (last_used_at IS NULL OR last_used_at < ${at}::timestamptz)`
      },
    },
    settings: {
      async list(key) {
        const { sql, t } = await db()
        const rows: SettingRow[] = await sql`
          SELECT * FROM ${t.settings}
          WHERE (${orNull(key)}::text IS NULL OR key = ${orNull(key)}::text) ORDER BY seq`
        return rows.map(toSetting)
      },
      async get(id) {
        const { sql, t } = await db()
        const [row]: SettingRow[] = await sql`SELECT * FROM ${t.settings} WHERE id = ${id}`
        return row ? toSetting(row) : undefined
      },
      async put(e) {
        const { sql, t } = await db()
        await sql`
          INSERT INTO ${t.settings} (id, key, scope, value, secret, updated_at, updated_by)
          VALUES (${e.id}, ${e.key}, ${sql.json(e.scope)}, ${sql.json(e.value ?? null)}, ${e.secret},
            ${e.updatedAt}, ${orNull(e.updatedBy)})
          ON CONFLICT (id) DO UPDATE SET key = excluded.key, scope = excluded.scope,
            value = excluded.value, secret = excluded.secret, updated_at = excluded.updated_at,
            updated_by = excluded.updated_by`
      },
      async remove(id) {
        const { sql, t } = await db()
        await sql`DELETE FROM ${t.settings} WHERE id = ${id}`
      },
    },
    users: {
      async listUsers() {
        const { sql, t } = await db()
        const rows: UserRow[] = await sql`SELECT * FROM ${t.users} ORDER BY seq`
        return rows.map(toUser)
      },
      async getUser(id) {
        const { sql, t } = await db()
        const [row]: UserRow[] = await sql`SELECT * FROM ${t.users} WHERE id = ${id}`
        return row ? toUser(row) : undefined
      },
      async findUserByEmail(email) {
        const { sql, t } = await db()
        const [row]: UserRow[] = await sql`
          SELECT * FROM ${t.users} WHERE email_lower = ${email.toLowerCase()} ORDER BY seq LIMIT 1`
        return row ? toUser(row) : undefined
      },
      async putUser(u) {
        const { sql, t } = await db()
        await sql`
          INSERT INTO ${t.users} AS cur (id, name, email, email_lower, grants, disabled, session_version,
            created_at, created_by, avatar_seed, last_seen_at, legacy)
          VALUES (${u.id}, ${u.name}, ${orNull(u.email)}, ${u.email?.toLowerCase() ?? null},
            ${sql.json(u.grants)}, ${u.disabled}, ${u.sessionVersion}, ${u.createdAt}, ${orNull(u.createdBy)},
            ${orNull(u.avatarSeed)}, ${orNull(u.lastSeenAt)}::timestamptz, ${u.legacy === true})
          ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email,
            email_lower = excluded.email_lower, grants = excluded.grants, disabled = excluded.disabled,
            session_version = excluded.session_version, created_at = excluded.created_at,
            created_by = excluded.created_by, avatar_seed = excluded.avatar_seed,
            legacy = excluded.legacy, last_seen_at = GREATEST(cur.last_seen_at, excluded.last_seen_at)`
      },
      async touchUser(id, at) {
        const { sql, t } = await db()
        await sql`
          UPDATE ${t.users} SET last_seen_at = ${at}::timestamptz
          WHERE id = ${id} AND (last_seen_at IS NULL OR last_seen_at < ${at}::timestamptz)`
      },
      async removeUser(id) {
        const { sql, t } = await db()
        await sql`DELETE FROM ${t.users} WHERE id = ${id}`
      },
      async findIdentity(provider, subject) {
        const { sql, t } = await db()
        const [row]: IdentityRow[] = await sql`
          SELECT * FROM ${t.identities} WHERE provider = ${provider} AND subject = ${subject}`
        return row ? toIdentity(row) : undefined
      },
      async listIdentities(userId) {
        const { sql, t } = await db()
        const rows: IdentityRow[] = await sql`
          SELECT * FROM ${t.identities} WHERE user_id = ${userId} ORDER BY provider, subject`
        return rows.map(toIdentity)
      },
      async findIdentityByUsername(provider, username) {
        const { sql, t } = await db()
        const [row]: IdentityRow[] = await sql`
          SELECT * FROM ${t.identities}
          WHERE provider = ${provider} AND lower(username) = ${username.toLowerCase()} LIMIT 1`
        return row ? toIdentity(row) : undefined
      },
      async listIdentitiesByProvider(provider) {
        const { sql, t } = await db()
        const rows: IdentityRow[] = await sql`
          SELECT * FROM ${t.identities} WHERE provider = ${provider} ORDER BY subject`
        return rows.map(toIdentity)
      },
      async putIdentity(i) {
        const { sql, t } = await db()
        await sql`
          INSERT INTO ${t.identities} (provider, subject, user_id, email, username, avatar_url, updated_at)
          VALUES (${i.provider}, ${i.subject}, ${i.userId}, ${orNull(i.email)}, ${orNull(i.username)},
            ${orNull(i.avatarUrl)}, ${orNull(i.updatedAt)})
          ON CONFLICT (provider, subject) DO UPDATE SET user_id = excluded.user_id, email = excluded.email,
            username = excluded.username, avatar_url = excluded.avatar_url, updated_at = excluded.updated_at`
      },
      async removeIdentity(provider, subject) {
        const { sql, t } = await db()
        await sql`DELETE FROM ${t.identities} WHERE provider = ${provider} AND subject = ${subject}`
      },
      async putLinkToken(token) {
        const { sql, t } = await db()
        await sql`
          INSERT INTO ${t.linkTokens} (token_hash, user_id, purpose, expires_at, used_at, created_by)
          VALUES (${token.tokenHash}, ${token.userId}, ${token.purpose}, ${token.expiresAt},
            ${orNull(token.usedAt)}, ${orNull(token.createdBy)})
          ON CONFLICT (token_hash) DO UPDATE SET user_id = excluded.user_id, purpose = excluded.purpose,
            expires_at = excluded.expires_at, used_at = excluded.used_at, created_by = excluded.created_by`
      },
      async getLinkToken(hash) {
        const { sql, t } = await db()
        const [row]: LinkTokenRow[] = await sql`
          SELECT * FROM ${t.linkTokens} WHERE token_hash = ${hash}`
        return row ? toLinkToken(row) : undefined
      },
      async consumeLinkToken(hash, at) {
        const { sql, t } = await db()
        const result = await sql`
          UPDATE ${t.linkTokens} SET used_at = ${at} WHERE token_hash = ${hash} AND used_at IS NULL`
        return result.count === 1
      },
      async listRepoAccess(userId) {
        const { sql, t } = await db()
        const rows: RepoAccessRow[] = await sql`
          SELECT * FROM ${t.repoAccess} WHERE user_id = ${userId}
          ORDER BY forge COLLATE "C", path COLLATE "C"`
        return rows.map(toRepoAccess)
      },
      async replaceRepoAccess(userId, rows) {
        const { sql, t } = await db()
        await sql.begin(async (tx) => {
          await tx`DELETE FROM ${t.repoAccess} WHERE user_id = ${userId}`
          for (const r of rows) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction, rows in order
            await tx`
              INSERT INTO ${t.repoAccess} (user_id, forge, path, level, source, synced_at)
              VALUES (${userId}, ${r.forge}, ${r.path}, ${r.level}, ${r.source}, ${r.syncedAt})
              ON CONFLICT (user_id, forge, path) DO UPDATE SET level = excluded.level,
                source = excluded.source, synced_at = excluded.synced_at`
          }
        })
      },
      async listRepoAccessByRepo(forge, path) {
        const { sql, t } = await db()
        const rows: RepoAccessRow[] = await sql`
          SELECT * FROM ${t.repoAccess} WHERE forge = ${forge} AND path = ${path}
          ORDER BY user_id COLLATE "C"`
        return rows.map(toRepoAccess)
      },
      async removeRepoAccessForRepo(forge, path) {
        const { sql, t } = await db()
        await sql`DELETE FROM ${t.repoAccess} WHERE forge = ${forge} AND path = ${path}`
      },
    },
  }
}
