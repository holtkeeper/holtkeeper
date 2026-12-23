import type { Database } from 'bun:sqlite'

/** One schema step. Steps are append-only: never edit a released step, add a new one. */
export interface Migration {
  version: number
  sql: string
}

const now = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

/** `scope` (a JSON text expression) with its `teams` folded into `repos` as their owned patterns. */
const withoutTeams = (
  scope: string,
) => `CASE WHEN json_type(${scope}, '$.teams') IS NULL THEN json(${scope})
  ELSE json_set(json_remove(${scope}, '$.teams'), '$.repos', json((
    SELECT json_group_array(DISTINCT p) FROM (
      SELECT value AS p FROM json_each(${scope}, '$.repos')
      UNION ALL SELECT o.pattern FROM json_each(${scope}, '$.teams') t JOIN team_owns o ON o.team = t.value))))
  END`

/** Whether `scope` (a JSON text expression) covers nothing. */
const emptyScope = (scope: string) =>
  `(json_extract(${scope}, '$.all') IS NOT 1 AND COALESCE(json_array_length(${scope}, '$.repos'), 0) = 0)`

/** `grants` (a JSON array expression) with team scopes converted and grants left empty dropped. */
const grantsWithoutTeams = (grants: string) => `(
  SELECT json_group_array(json(converted)) FROM (
    SELECT json_set(g.value, '$.scope', json(${withoutTeams("json_extract(g.value, '$.scope')")})) AS converted
    FROM json_each(${grants}) g ORDER BY g.key)
  WHERE NOT ${emptyScope("json_extract(converted, '$.scope')")})`

/** Whether `target` (a JSON text expression) names teams that own nothing and no repositories. */
const teamsCoverNothing = (target: string) =>
  `(COALESCE(json_array_length(${target}, '$.teams'), 0) > 0
    AND COALESCE(json_array_length(${target}, '$.repos'), 0) = 0
    AND NOT EXISTS (SELECT 1 FROM json_each(${target}, '$.teams') t JOIN team_owns o ON o.team = t.value))`

const hasTeamGrant = (grants: string) =>
  `EXISTS (SELECT 1 FROM json_each(${grants}) g WHERE json_type(g.value, '$.scope.teams') IS NOT NULL)`

const KNOWLEDGE_ACTIONS = "('knowledge:read', 'knowledge:write')"

/** `grants` (a JSON array expression) without `knowledge:*` actions, grants left empty dropped. */
const grantsWithoutKnowledge = (grants: string) => `(
  SELECT json_group_array(json(cleaned)) FROM (
    SELECT json_set(g.value, '$.actions', json((
      SELECT json_group_array(a.value) FROM json_each(g.value, '$.actions') a
      WHERE a.value NOT IN ${KNOWLEDGE_ACTIONS}))) AS cleaned
    FROM json_each(${grants}) g ORDER BY g.key)
  WHERE json_array_length(cleaned, '$.actions') > 0)`

const hasKnowledgeGrant = (grants: string) =>
  `EXISTS (SELECT 1 FROM json_each(${grants}) g, json_each(g.value, '$.actions') a WHERE a.value IN ${KNOWLEDGE_ACTIONS})`

/** A stored MCP token (a JSON text expression) with toolset `rules` renamed `commits` and `knowledge` dropped. */
const tokenToolsetsRenamed = (token: string) => `json_remove(
  CASE WHEN json_type(${token}, '$.toolsets.rules') IS NOT NULL
    THEN json_set(${token}, '$.toolsets.commits', json(${token} -> '$.toolsets.rules')) ELSE json(${token}) END,
  '$.toolsets.rules', '$.toolsets.knowledge')`

export const migrations: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE audit_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        repo_forge TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        trigger TEXT NOT NULL,
        actor TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        report TEXT NOT NULL
      );
      CREATE INDEX audit_runs_finished_at ON audit_runs (finished_at DESC);
      CREATE INDEX audit_runs_repo ON audit_runs (repo_forge, repo_path, finished_at DESC);

      CREATE TABLE credentials (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        url TEXT NOT NULL,
        scope TEXT NOT NULL,
        secret TEXT NOT NULL,
        expires_at TEXT,
        rotation TEXT,
        last_rotated_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE settings (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        key TEXT NOT NULL,
        scope TEXT NOT NULL,
        value TEXT NOT NULL,
        secret INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT
      );
      CREATE INDEX settings_key ON settings (key);

      CREATE TABLE users (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        email TEXT,
        email_lower TEXT,
        grants TEXT NOT NULL,
        disabled INTEGER NOT NULL,
        session_version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT
      );
      CREATE INDEX users_email_lower ON users (email_lower);

      CREATE TABLE passkeys (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        public_key TEXT NOT NULL,
        counter INTEGER NOT NULL,
        transports TEXT,
        label TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE INDEX passkeys_user ON passkeys (user_id);

      CREATE TABLE identities (
        provider TEXT NOT NULL,
        subject TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        email TEXT,
        PRIMARY KEY (provider, subject)
      );
      CREATE INDEX identities_user ON identities (user_id);

      CREATE TABLE link_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_by TEXT
      );
      CREATE INDEX link_tokens_user ON link_tokens (user_id);

      CREATE TABLE activity (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        subject TEXT,
        details TEXT
      );
      CREATE INDEX activity_at ON activity (at DESC);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE analyses (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        repo_forge TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT,
        created_at TEXT NOT NULL,
        actor TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX analyses_repo_kind ON analyses (repo_forge, repo_path, kind, created_at DESC);
      CREATE INDEX analyses_created_at ON analyses (created_at DESC);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE jobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        analyzer TEXT NOT NULL,
        repo_forge TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        group_name TEXT,
        ref TEXT,
        options TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        max_attempts INTEGER NOT NULL,
        run_after TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        worker_id TEXT,
        heartbeat_at TEXT,
        error TEXT,
        analysis_id TEXT,
        log TEXT NOT NULL,
        actor TEXT
      );
      CREATE INDEX jobs_due ON jobs (status, run_after, seq);
      CREATE INDEX jobs_repo ON jobs (repo_forge, repo_path, status);
      CREATE INDEX jobs_created_at ON jobs (created_at DESC);
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE knowledge (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        source TEXT NOT NULL,
        author TEXT NOT NULL,
        scope TEXT NOT NULL,
        topics TEXT NOT NULL,
        applies_to TEXT NOT NULL,
        packages TEXT,
        evidence TEXT NOT NULL,
        supersedes TEXT,
        tags TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        version INTEGER NOT NULL
      );
      CREATE INDEX knowledge_status ON knowledge (status, updated_at DESC);
      CREATE INDEX knowledge_updated_at ON knowledge (updated_at DESC);

      CREATE TABLE knowledge_history (
        entry_id TEXT NOT NULL REFERENCES knowledge (id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        content TEXT NOT NULL,
        edited_by TEXT NOT NULL,
        edited_at TEXT NOT NULL,
        PRIMARY KEY (entry_id, version)
      );

      CREATE VIRTUAL TABLE knowledge_fts USING fts5(
        title, tags, body,
        content = 'knowledge', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER knowledge_fts_insert AFTER INSERT ON knowledge BEGIN
        INSERT INTO knowledge_fts (rowid, title, tags, body) VALUES (new.seq, new.title, new.tags, new.body);
      END;
      CREATE TRIGGER knowledge_fts_delete AFTER DELETE ON knowledge BEGIN
        INSERT INTO knowledge_fts (knowledge_fts, rowid, title, tags, body)
          VALUES ('delete', old.seq, old.title, old.tags, old.body);
      END;
      CREATE TRIGGER knowledge_fts_update AFTER UPDATE ON knowledge BEGIN
        INSERT INTO knowledge_fts (knowledge_fts, rowid, title, tags, body)
          VALUES ('delete', old.seq, old.title, old.tags, old.body);
        INSERT INTO knowledge_fts (rowid, title, tags, body) VALUES (new.seq, new.title, new.tags, new.body);
      END;
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE credentials ADD COLUMN options TEXT;
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE ai_usage (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        at TEXT NOT NULL,
        repo_forge TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        groups TEXT NOT NULL,
        task_kind TEXT NOT NULL,
        analyzer TEXT,
        job_id TEXT,
        analysis_id TEXT,
        actor TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        cost_usd REAL NOT NULL,
        cost_source TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        turns INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        error TEXT
      );
      CREATE INDEX ai_usage_at ON ai_usage (at);
      CREATE INDEX ai_usage_repo_at ON ai_usage (repo_forge, repo_path, at);
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE config_documents (
        type TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        PRIMARY KEY (type, id)
      );
      CREATE TABLE config_history (
        type TEXT NOT NULL,
        id TEXT NOT NULL,
        version INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        PRIMARY KEY (type, id, version)
      );
      CREATE TABLE kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER
      );
      CREATE INDEX kv_expires_at ON kv (expires_at) WHERE expires_at IS NOT NULL;
    `,
  },
  {
    version: 8,
    sql: `
      ALTER TABLE users ADD COLUMN avatar_seed TEXT;

      CREATE TABLE audit_events (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        at TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        via TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        target_repo TEXT,
        outcome TEXT NOT NULL,
        event TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );
      CREATE INDEX audit_events_at ON audit_events (at);
      CREATE INDEX audit_events_actor ON audit_events (actor_id, seq);
      CREATE INDEX audit_events_action ON audit_events (action, seq);
      CREATE INDEX audit_events_repo ON audit_events (target_repo, seq) WHERE target_repo IS NOT NULL;
      CREATE TABLE audit_chain (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        head_seq INTEGER NOT NULL,
        head_hash TEXT NOT NULL,
        swept_through INTEGER NOT NULL
      );

      CREATE TABLE external_accounts (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        external_id TEXT NOT NULL,
        username TEXT,
        verification TEXT NOT NULL,
        linked_by TEXT NOT NULL,
        linked_at TEXT NOT NULL,
        verified_at TEXT,
        challenge TEXT,
        principal TEXT,
        UNIQUE (provider, external_id)
      );
      CREATE INDEX external_accounts_user ON external_accounts (user_id, seq);
    `,
  },
  {
    version: 9,
    sql: `
      CREATE TABLE ci_jobs (
        repo_forge TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        job_id INTEGER NOT NULL,
        pipeline_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        stage TEXT NOT NULL,
        status TEXT NOT NULL,
        ref TEXT,
        sha TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        duration_seconds REAL,
        queued_seconds REAL,
        allow_failure INTEGER NOT NULL,
        web_url TEXT NOT NULL,
        PRIMARY KEY (repo_forge, repo_path, job_id)
      );
      CREATE INDEX ci_jobs_repo_created ON ci_jobs (repo_forge, repo_path, created_at);
      CREATE INDEX ci_jobs_created ON ci_jobs (created_at);
    `,
  },
  {
    version: 10,
    sql: `
      ALTER TABLE jobs ADD COLUMN schedule TEXT;
      CREATE INDEX jobs_schedule ON jobs (schedule, created_at) WHERE schedule IS NOT NULL;
      ALTER TABLE ci_jobs ADD COLUMN tag INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 11,
    sql: `
      CREATE TABLE libraries (
        ecosystem TEXT NOT NULL,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (ecosystem, name)
      );

      CREATE TABLE library_versions (
        ecosystem TEXT NOT NULL,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (ecosystem, name, version)
      );

      CREATE TABLE library_chunks (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        ecosystem TEXT NOT NULL,
        name TEXT NOT NULL,
        source TEXT NOT NULL,
        path TEXT NOT NULL,
        position INTEGER NOT NULL,
        headings TEXT NOT NULL,
        heading_text TEXT NOT NULL,
        anchor TEXT,
        text TEXT NOT NULL,
        url TEXT
      );
      CREATE INDEX library_chunks_library ON library_chunks (ecosystem, name, source, path, position);
      CREATE INDEX library_chunks_path ON library_chunks (path, position);

      CREATE TABLE library_chunk_versions (
        chunk_id TEXT NOT NULL REFERENCES library_chunks (id) ON DELETE CASCADE,
        version TEXT NOT NULL,
        PRIMARY KEY (chunk_id, version)
      );
      CREATE INDEX library_chunk_versions_version ON library_chunk_versions (version, chunk_id);

      CREATE VIRTUAL TABLE library_chunks_fts USING fts5(
        heading_text, text,
        content = 'library_chunks', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER library_chunks_fts_insert AFTER INSERT ON library_chunks BEGIN
        INSERT INTO library_chunks_fts (rowid, heading_text, text) VALUES (new.seq, new.heading_text, new.text);
      END;
      CREATE TRIGGER library_chunks_fts_delete AFTER DELETE ON library_chunks BEGIN
        INSERT INTO library_chunks_fts (library_chunks_fts, rowid, heading_text, text)
          VALUES ('delete', old.seq, old.heading_text, old.text);
      END;
      CREATE TRIGGER library_chunks_fts_update AFTER UPDATE OF heading_text, text ON library_chunks BEGIN
        INSERT INTO library_chunks_fts (library_chunks_fts, rowid, heading_text, text)
          VALUES ('delete', old.seq, old.heading_text, old.text);
        INSERT INTO library_chunks_fts (rowid, heading_text, text) VALUES (new.seq, new.heading_text, new.text);
      END;

      CREATE TABLE library_issues (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        ecosystem TEXT NOT NULL,
        name TEXT NOT NULL,
        state TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        title TEXT NOT NULL,
        digest_text TEXT NOT NULL,
        body_text TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX library_issues_library ON library_issues (ecosystem, name);

      CREATE VIRTUAL TABLE library_issues_fts USING fts5(
        title, digest_text, body_text,
        content = 'library_issues', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER library_issues_fts_insert AFTER INSERT ON library_issues BEGIN
        INSERT INTO library_issues_fts (rowid, title, digest_text, body_text)
          VALUES (new.seq, new.title, new.digest_text, new.body_text);
      END;
      CREATE TRIGGER library_issues_fts_delete AFTER DELETE ON library_issues BEGIN
        INSERT INTO library_issues_fts (library_issues_fts, rowid, title, digest_text, body_text)
          VALUES ('delete', old.seq, old.title, old.digest_text, old.body_text);
      END;
      CREATE TRIGGER library_issues_fts_update AFTER UPDATE OF title, digest_text, body_text ON library_issues BEGIN
        INSERT INTO library_issues_fts (library_issues_fts, rowid, title, digest_text, body_text)
          VALUES ('delete', old.seq, old.title, old.digest_text, old.body_text);
        INSERT INTO library_issues_fts (rowid, title, digest_text, body_text)
          VALUES (new.seq, new.title, new.digest_text, new.body_text);
      END;
    `,
  },
  {
    version: 12,
    sql: `
      ALTER TABLE analyses ADD COLUMN sha TEXT;
    `,
  },
  {
    version: 13,
    sql: `
      DROP TABLE activity;
    `,
  },
  {
    version: 14,
    sql: `
      ALTER TABLE jobs DROP COLUMN log;
      ALTER TABLE jobs ADD COLUMN attempts_history TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE jobs ADD COLUMN error_signature TEXT;
      CREATE INDEX jobs_error_signature ON jobs (error_signature, created_at)
        WHERE error_signature IS NOT NULL;
      CREATE INDEX jobs_failed ON jobs (finished_at) WHERE status = 'failed';
    `,
  },
  {
    version: 15,
    sql: `
      CREATE TABLE guides (
        scope TEXT NOT NULL,
        section TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (scope, section)
      );
      CREATE TABLE guide_history (
        scope TEXT NOT NULL,
        section TEXT NOT NULL,
        version INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (scope, section, version)
      );
      CREATE TABLE families (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL
      );
    `,
  },
  {
    version: 16,
    sql: `
      CREATE TABLE learnings (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX learnings_repo_key ON learnings (repo, key);
      CREATE TABLE learning_claims (
        key TEXT PRIMARY KEY,
        at TEXT NOT NULL
      );
      CREATE TABLE review_reactions (
        repo TEXT NOT NULL,
        merge_request INTEGER NOT NULL,
        note_id TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (repo, merge_request, note_id)
      );
    `,
  },
  {
    version: 17,
    sql: `
      ALTER TABLE credentials ADD COLUMN capabilities TEXT;
      ALTER TABLE ai_usage ADD COLUMN transcript_ref TEXT;
      CREATE INDEX ai_usage_job ON ai_usage (job_id);
    `,
  },
  {
    version: 18,
    sql: `
      CREATE TABLE chat_threads (
        id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        data TEXT NOT NULL
      );
      CREATE INDEX chat_threads_updated ON chat_threads (archived, updated_at);
      CREATE TABLE chat_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        thread_id TEXT NOT NULL,
        author_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX chat_messages_thread ON chat_messages (thread_id, seq);
      CREATE INDEX chat_messages_changed ON chat_messages (thread_id, updated_at)
        WHERE updated_at IS NOT NULL;
      CREATE TABLE chat_thread_reads (
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        last_read_message_id TEXT NOT NULL,
        last_read_seq INTEGER NOT NULL,
        PRIMARY KEY (thread_id, user_id)
      );
    `,
  },
  {
    version: 19,
    sql: `ALTER TABLE jobs ADD COLUMN reason TEXT;`,
  },
  {
    version: 20,
    sql: `
      ALTER TABLE knowledge ADD COLUMN visibility TEXT;
      ALTER TABLE knowledge ADD COLUMN subject TEXT;
      CREATE INDEX knowledge_subject ON knowledge (subject) WHERE subject IS NOT NULL;
    `,
  },
  {
    version: 21,
    sql: `
      CREATE TABLE agent_task_groups (
        id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX agent_task_groups_updated ON agent_task_groups (updated_at);
      CREATE TABLE agent_tasks (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        repo TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX agent_tasks_group ON agent_tasks (group_id);
      CREATE INDEX agent_tasks_repo ON agent_tasks (repo, updated_at);
    `,
  },
  {
    version: 22,
    sql: `
      DELETE FROM analyses WHERE kind IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup');
      DELETE FROM jobs WHERE analyzer IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup');
      DELETE FROM settings WHERE key IN (
        'llm.model', 'llm.models', 'review.instructions', 'agent.instructions',
        'analyzers.changelog', 'analyzers.delivery', 'analyzers.fleet', 'analyzers.port',
        'analyzers.quality', 'analyzers.release-risk', 'analyzers.warmup'
      );
      DELETE FROM kv WHERE key = 'digests' OR key LIKE 'digest:%' OR key = 'chat:slack:policy';
      DELETE FROM config_history WHERE (type, id) IN (
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          json_extract(data, '$.analyzer') IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')
          OR (json_array_length(data, '$.analyzers') > 0 AND NOT EXISTS (
            SELECT 1 FROM json_each(data, '$.analyzers')
            WHERE value NOT IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')))));
      DELETE FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          json_extract(data, '$.analyzer') IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')
          OR (json_array_length(data, '$.analyzers') > 0 AND NOT EXISTS (
            SELECT 1 FROM json_each(data, '$.analyzers')
            WHERE value NOT IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup'))));
      CREATE TEMP TABLE retired_config AS
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          EXISTS (SELECT 1 FROM json_each(data, '$.analyzers') WHERE value IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup'))
          OR EXISTS (SELECT 1 FROM json_each(data, '$.options') WHERE key IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')));
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM retired_config);
      UPDATE config_documents SET
        data = json_remove(
          CASE WHEN json_type(data, '$.analyzers') = 'array' THEN json_set(data, '$.analyzers', json((
            SELECT json_group_array(value) FROM json_each(config_documents.data, '$.analyzers')
            WHERE value NOT IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')))) ELSE data END,
          '$.options.changelog', '$.options.quality', '$.options."release-risk"', '$.options.fleet',
            '$.options.delivery', '$.options.port', '$.options.warmup'),
        version = version + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM retired_config);
      DROP TABLE retired_config;
    `,
  },
  {
    version: 23,
    sql: `ALTER TABLE analyses ADD COLUMN metrics TEXT;`,
  },
  {
    version: 24,
    sql: `
      ALTER TABLE ai_usage ADD COLUMN interactive INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ai_usage ADD COLUMN subject TEXT;
      CREATE INDEX ai_usage_actor_at ON ai_usage (actor, at);
      CREATE INDEX jobs_analysis ON jobs (analysis_id) WHERE analysis_id IS NOT NULL;
    `,
  },
  {
    version: 25,
    sql: `
      CREATE TABLE guide_generated (
        scope TEXT NOT NULL,
        section TEXT NOT NULL,
        version INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (scope, section, version)
      );
      UPDATE guides SET data = json_set(data, '$.generated.version', 0)
        WHERE json_type(data, '$.generated') = 'object'
          AND json_type(data, '$.generated.version') IS NULL;
      UPDATE guides SET data = json_set(data, '$.proposal.version', 0)
        WHERE json_type(data, '$.proposal') = 'object'
          AND json_type(data, '$.proposal.version') IS NULL;
    `,
  },
  {
    version: 26,
    sql: `
      ALTER TABLE chat_threads ADD COLUMN context_repos TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE chat_messages ADD COLUMN refs TEXT NOT NULL DEFAULT '[]';
      CREATE TABLE chat_thread_mutes (
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (user_id, thread_id)
      );
    `,
  },
  {
    version: 27,
    sql: `
      ALTER TABLE users ADD COLUMN last_seen_at TEXT;
      ALTER TABLE credentials ADD COLUMN last_used_at TEXT;
    `,
  },
  {
    version: 28,
    sql: `
      CREATE TABLE slack_messages (
        channel TEXT NOT NULL,
        ts TEXT NOT NULL,
        repo TEXT NOT NULL,
        merge_request INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (channel, ts, repo, merge_request)
      );
      CREATE INDEX slack_messages_merge_request ON slack_messages (repo, merge_request);
      CREATE INDEX slack_messages_created ON slack_messages (created_at);
    `,
  },
  {
    version: 29,
    sql: `
      CREATE TABLE slack_replies (
        channel TEXT NOT NULL,
        ts TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (channel, ts)
      );
      CREATE INDEX slack_replies_created ON slack_replies (created_at);
    `,
  },
  {
    version: 30,
    sql: `
      ALTER TABLE ai_usage RENAME COLUMN groups TO teams;
      ALTER TABLE knowledge ADD COLUMN matches TEXT;
    `,
  },
  {
    version: 31,
    sql: `
      CREATE TABLE embeddings (
        subject TEXT NOT NULL,
        model TEXT NOT NULL,
        hash TEXT NOT NULL,
        vector BLOB NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (subject, model)
      );
      CREATE INDEX embeddings_model ON embeddings (model, subject);
    `,
  },
  {
    version: 32,
    sql: `
      DELETE FROM settings WHERE key = 'slack.reviews';
    `,
  },
  {
    version: 33,
    sql: `
      DROP TABLE audit_runs;
    `,
  },
  {
    version: 34,
    sql: `
      DROP TRIGGER knowledge_fts_insert;
      DROP TRIGGER knowledge_fts_delete;
      DROP TRIGGER knowledge_fts_update;
      DROP TABLE knowledge_fts;
      DROP TABLE knowledge_history;
      DROP TABLE knowledge;
      DROP TABLE guide_generated;
      DROP TABLE guide_history;
      DROP TABLE guides;
      DROP TABLE families;
      DROP TABLE embeddings;
      DROP TABLE learnings;

      CREATE TABLE rules (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        description TEXT,
        scope TEXT NOT NULL,
        files TEXT,
        agents TEXT,
        always_apply INTEGER,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        version INTEGER NOT NULL
      );
      CREATE INDEX rules_title ON rules (lower(title), id);

      CREATE TABLE rule_history (
        rule_id TEXT NOT NULL REFERENCES rules (id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        content TEXT NOT NULL,
        edited_by TEXT NOT NULL,
        edited_at TEXT NOT NULL,
        PRIMARY KEY (rule_id, version)
      );

      CREATE VIRTUAL TABLE rules_fts USING fts5(
        title, description, body,
        content = 'rules', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER rules_fts_insert AFTER INSERT ON rules BEGIN
        INSERT INTO rules_fts (rowid, title, description, body)
          VALUES (new.seq, new.title, new.description, new.body);
      END;
      CREATE TRIGGER rules_fts_delete AFTER DELETE ON rules BEGIN
        INSERT INTO rules_fts (rules_fts, rowid, title, description, body)
          VALUES ('delete', old.seq, old.title, old.description, old.body);
      END;
      CREATE TRIGGER rules_fts_update AFTER UPDATE ON rules BEGIN
        INSERT INTO rules_fts (rules_fts, rowid, title, description, body)
          VALUES ('delete', old.seq, old.title, old.description, old.body);
        INSERT INTO rules_fts (rowid, title, description, body)
          VALUES (new.seq, new.title, new.description, new.body);
      END;

      CREATE TABLE learnings (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        key TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL,
        origin TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX learnings_key ON learnings (key);
      CREATE INDEX learnings_updated_at ON learnings (updated_at DESC, id);
      CREATE INDEX learnings_status ON learnings (status, updated_at DESC);

      CREATE VIRTUAL TABLE learnings_fts USING fts5(
        text,
        content = 'learnings', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER learnings_fts_insert AFTER INSERT ON learnings BEGIN
        INSERT INTO learnings_fts (rowid, text) VALUES (new.seq, new.text);
      END;
      CREATE TRIGGER learnings_fts_delete AFTER DELETE ON learnings BEGIN
        INSERT INTO learnings_fts (learnings_fts, rowid, text) VALUES ('delete', old.seq, old.text);
      END;
      CREATE TRIGGER learnings_fts_update AFTER UPDATE ON learnings BEGIN
        INSERT INTO learnings_fts (learnings_fts, rowid, text) VALUES ('delete', old.seq, old.text);
        INSERT INTO learnings_fts (rowid, text) VALUES (new.seq, new.text);
      END;
    `,
  },
  {
    version: 35,
    sql: `
      ALTER TABLE ai_usage ADD COLUMN merge_request INTEGER;
      ALTER TABLE ai_usage ADD COLUMN phase TEXT;
    `,
  },
  {
    version: 36,
    sql: `
      UPDATE ai_usage SET merge_request = COALESCE(
        CASE WHEN json_extract(j.options, '$.mergeRequest') GLOB '[0-9]*'
          AND json_extract(j.options, '$.mergeRequest') NOT GLOB '*[^0-9]*'
          THEN CAST(json_extract(j.options, '$.mergeRequest') AS INTEGER) END,
        CASE WHEN ai_usage.subject GLOB 'MR ![0-9]*' AND substr(ai_usage.subject, 5) NOT GLOB '*[^0-9]*'
          THEN CAST(substr(ai_usage.subject, 5) AS INTEGER) END
      )
      FROM jobs j
      WHERE j.id = ai_usage.job_id AND j.analyzer = 'review' AND ai_usage.merge_request IS NULL;

      UPDATE ai_usage SET phase = CASE
        WHEN json_extract(j.options, '$.replyTo') IS NOT NULL
          OR json_extract(j.options, '$.replies') IS NOT NULL
          OR json_extract(a.metrics, '$.mode') = 'reply' THEN 'reply'
        WHEN ai_usage.merge_request IS NOT NULL AND EXISTS (
          SELECT 1 FROM analyses p
          WHERE p.kind = 'review' AND p.repo_forge = ai_usage.repo_forge
            AND p.repo_path = ai_usage.repo_path AND p.ref = '!' || ai_usage.merge_request
            AND p.created_at < ai_usage.at
            AND COALESCE(json_extract(p.metrics, '$.mode'), '') <> 'reply'
        ) THEN 'update'
        ELSE 'initial'
      END
      FROM jobs j LEFT JOIN analyses a ON a.id = j.analysis_id
      WHERE j.id = ai_usage.job_id AND j.analyzer = 'review' AND ai_usage.phase IS NULL;
    `,
  },
  {
    version: 37,
    sql: `
      DROP TABLE agent_tasks;
      DROP TABLE agent_task_groups;
      DELETE FROM jobs WHERE analyzer IN ('write-task', 'propagate');
      DELETE FROM analyses WHERE kind IN ('write-task', 'propagate');
    `,
  },
  {
    version: 38,
    sql: `
      DELETE FROM jobs WHERE analyzer IN ('bundle', 'coverage', 'browserslist');
      DELETE FROM analyses WHERE kind IN ('bundle', 'coverage', 'browserslist');
      DELETE FROM settings
        WHERE key IN ('analyzers.bundle', 'analyzers.coverage', 'analyzers.browserslist');
    `,
  },
  {
    version: 39,
    sql: `
      DELETE FROM jobs WHERE analyzer = 'renovate' OR trigger = 'vuln-index';
      DELETE FROM analyses WHERE kind = 'renovate';
      DELETE FROM settings WHERE key IN ('analyzers.renovate', 'audit.fix', 'audit.upgrade');
      UPDATE settings SET value = json_remove(value, '$.fix', '$.upgrade')
        WHERE key = 'analyzers.audit' AND secret = 0 AND json_valid(value)
          AND (json_type(value, '$.fix') IS NOT NULL OR json_type(value, '$.upgrade') IS NOT NULL);
      DELETE FROM config_history WHERE (type, id) IN (
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          json_extract(data, '$.analyzer') IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')
          OR (json_array_length(data, '$.analyzers') > 0 AND NOT EXISTS (
            SELECT 1 FROM json_each(data, '$.analyzers')
            WHERE value NOT IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')))));
      DELETE FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          json_extract(data, '$.analyzer') IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')
          OR (json_array_length(data, '$.analyzers') > 0 AND NOT EXISTS (
            SELECT 1 FROM json_each(data, '$.analyzers')
            WHERE value NOT IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate'))));
      CREATE TEMP TABLE retired_config AS
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          EXISTS (SELECT 1 FROM json_each(data, '$.analyzers') WHERE value IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate'))
          OR EXISTS (SELECT 1 FROM json_each(data, '$.options') WHERE key IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')));
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM retired_config);
      UPDATE config_documents SET
        data = json_remove(
          CASE WHEN json_type(data, '$.analyzers') = 'array' THEN json_set(data, '$.analyzers', json((
            SELECT json_group_array(value) FROM json_each(config_documents.data, '$.analyzers')
            WHERE value NOT IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')))) ELSE data END,
          '$.options.bundle', '$.options.coverage', '$.options.browserslist',
            '$.options."write-task"', '$.options.propagate', '$.options.renovate'),
        version = version + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM retired_config);
      DROP TABLE retired_config;
      UPDATE users SET grants = (
          SELECT json_group_array(json(cleaned)) FROM (
            SELECT json_set(g.value, '$.actions', json((
              SELECT json_group_array(a.value) FROM json_each(g.value, '$.actions') a
              WHERE a.value <> 'tasks:run'))) AS cleaned
            FROM json_each(users.grants) g ORDER BY g.key)
          WHERE json_array_length(cleaned, '$.actions') > 0)
        WHERE EXISTS (SELECT 1 FROM json_each(users.grants) g, json_each(g.value, '$.actions') a WHERE a.value = 'tasks:run');
      UPDATE kv SET value = json_set(value, '$.principal.grants', json((
          SELECT json_group_array(json(cleaned)) FROM (
            SELECT json_set(g.value, '$.actions', json((
              SELECT json_group_array(a.value) FROM json_each(g.value, '$.actions') a
              WHERE a.value <> 'tasks:run'))) AS cleaned
            FROM json_each(kv.value, '$.principal.grants') g ORDER BY g.key)
          WHERE json_array_length(cleaned, '$.actions') > 0)))
        WHERE key LIKE 'mcp:token:%' AND EXISTS (SELECT 1 FROM json_each(kv.value, '$.principal.grants') g, json_each(g.value, '$.actions') a WHERE a.value = 'tasks:run');
      UPDATE kv SET value = json_set(value, '$.scopes', json((
          SELECT json_group_array(s.value) FROM json_each(kv.value, '$.scopes') s WHERE s.value <> 'tasks')))
        WHERE key LIKE 'mcp:token:%'
          AND EXISTS (SELECT 1 FROM json_each(kv.value, '$.scopes') s WHERE s.value = 'tasks');
      UPDATE kv SET value = (
          SELECT json_group_array(json(CASE
            WHEN EXISTS (SELECT 1 FROM json_each(t.value, '$.scopes') s WHERE s.value = 'tasks')
            THEN json_set(t.value, '$.scopes', json((
              SELECT json_group_array(s.value) FROM json_each(t.value, '$.scopes') s
              WHERE s.value <> 'tasks')))
            ELSE t.value END))
          FROM json_each(kv.value) t)
        WHERE key LIKE 'mcp:tokens:%' AND json_type(value) = 'array'
          AND EXISTS (SELECT 1 FROM json_each(kv.value) t, json_each(t.value, '$.scopes') s
            WHERE s.value = 'tasks');
    `,
  },
  {
    version: 40,
    sql: `
      DROP TABLE ci_jobs;
      DELETE FROM jobs WHERE analyzer IN ('testids', 'assets', 'ci-jobs');
      DELETE FROM analyses WHERE kind IN ('testids', 'assets', 'ci-jobs');
      DELETE FROM settings WHERE key IN (
        'analyzers.testids', 'analyzers.assets', 'analyzers.ci-jobs', 'assets.policy', 'releases.notify');
      UPDATE settings SET value = CASE json_type(value, '$.includeChecks')
          WHEN 'array' THEN json_set(value, '$.includeChecks', json((
            SELECT json_group_array(c.value) FROM json_each(settings.value, '$.includeChecks') c WHERE c.value <> 'testids')))
          WHEN 'text' THEN json_set(value, '$.includeChecks', trim(replace(',' || replace(json_extract(value, '$.includeChecks'), ' ', '') || ',', ',testids,', ','), ','))
          ELSE value END
        WHERE key = 'analyzers.review' AND secret = 0 AND json_valid(value)
          AND json_type(value, '$.includeChecks') IN ('array', 'text');
      UPDATE jobs SET options = CASE json_type(options, '$.includeChecks')
          WHEN 'array' THEN json_set(options, '$.includeChecks', json((
            SELECT json_group_array(c.value) FROM json_each(jobs.options, '$.includeChecks') c WHERE c.value <> 'testids')))
          WHEN 'text' THEN json_set(options, '$.includeChecks', trim(replace(',' || replace(json_extract(options, '$.includeChecks'), ' ', '') || ',', ',testids,', ','), ','))
          ELSE options END
        WHERE analyzer = 'review' AND json_valid(options)
          AND json_type(options, '$.includeChecks') IN ('array', 'text');
      UPDATE settings SET value = json_remove(value, '$.acceptance', '$.changelogFile', '$.mergeRequest', '$.gates')
        WHERE key = 'releases' AND secret = 0 AND json_valid(value) AND json_type(value) = 'object';
      UPDATE settings SET value = json_set(value, '$.deploy.environments', json((
          SELECT json_group_array(json_remove(e.value, '$.after', '$.confirm'))
          FROM json_each(settings.value, '$.deploy.environments') e)))
        WHERE key = 'releases' AND secret = 0 AND json_valid(value)
          AND json_type(value, '$.deploy.environments') = 'array';
      UPDATE settings SET value = (
          SELECT json_group_array(json(CASE WHEN json_type(p.value, '$.actions') = 'array'
            THEN json_set(p.value, '$.actions', json((
              SELECT json_group_array(json(a.value)) FROM json_each(p.value, '$.actions') a
              WHERE json_extract(a.value, '$.type') IS NOT 'merge')))
            ELSE p.value END))
          FROM json_each(settings.value) p)
        WHERE key = 'mergeRequests.policies' AND secret = 0 AND json_valid(value)
          AND json_type(value) = 'array'
          AND EXISTS (SELECT 1 FROM json_each(settings.value) p, json_each(p.value, '$.actions') a
            WHERE json_extract(a.value, '$.type') = 'merge');
      DELETE FROM kv WHERE key LIKE 'release:acceptance:%' OR key LIKE 'release:edits:%'
        OR key LIKE 'release:history:%' OR key LIKE 'release:dismissal:%'
        OR key LIKE 'release:confirm:%' OR key LIKE 'chat:live-deploys:%';
      UPDATE kv SET value = json_remove(json_set(value, '$.principal.grants', json((
          SELECT json_group_array(json(cleaned)) FROM (
            SELECT json_set(g.value, '$.actions', json((
              SELECT json_group_array(a.value) FROM json_each(g.value, '$.actions') a
              WHERE a.value <> 'releases:run'))) AS cleaned
            FROM json_each(kv.value, '$.principal.grants') g ORDER BY g.key)
          WHERE json_array_length(cleaned, '$.actions') > 0))), '$.scopes', '$.toolsets.assets')
        WHERE key LIKE 'mcp:token:%' AND json_valid(value)
          AND json_type(value, '$.principal.grants') = 'array';
      UPDATE kv SET value = json_remove(value, '$.scopes', '$.toolsets.assets')
        WHERE key LIKE 'mcp:token:%' AND json_valid(value)
          AND json_type(value, '$.principal.grants') IS NOT 'array'
          AND (json_type(value, '$.scopes') IS NOT NULL OR json_type(value, '$.toolsets.assets') IS NOT NULL);
      UPDATE kv SET value = (
          SELECT json_group_array(json(json_remove(t.value, '$.scopes', '$.toolsets.assets')))
          FROM json_each(kv.value) t)
        WHERE key LIKE 'mcp:tokens:%' AND json_valid(value) AND json_type(value) = 'array';
      DELETE FROM config_history WHERE (type, id) IN (
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          json_extract(data, '$.analyzer') IN ('testids', 'assets', 'ci-jobs')
          OR (json_array_length(data, '$.analyzers') > 0 AND NOT EXISTS (
            SELECT 1 FROM json_each(data, '$.analyzers') WHERE value NOT IN ('testids', 'assets', 'ci-jobs')))));
      DELETE FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          json_extract(data, '$.analyzer') IN ('testids', 'assets', 'ci-jobs')
          OR (json_array_length(data, '$.analyzers') > 0 AND NOT EXISTS (
            SELECT 1 FROM json_each(data, '$.analyzers') WHERE value NOT IN ('testids', 'assets', 'ci-jobs'))));
      CREATE TEMP TABLE retired_stage5_config AS
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          EXISTS (SELECT 1 FROM json_each(data, '$.analyzers') WHERE value IN ('testids', 'assets', 'ci-jobs'))
          OR EXISTS (SELECT 1 FROM json_each(data, '$.options') WHERE key IN ('testids', 'assets', 'ci-jobs'))
          OR instr(COALESCE(json_extract(data, '$.options.review.includeChecks'), ''), 'testids') > 0);
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config);
      UPDATE config_documents SET
        data = json_remove(
          CASE WHEN json_type(data, '$.analyzers') = 'array' THEN json_set(data, '$.analyzers', json((
            SELECT json_group_array(value) FROM json_each(config_documents.data, '$.analyzers')
            WHERE value NOT IN ('testids', 'assets', 'ci-jobs')))) ELSE data END,
          '$.options.testids', '$.options.assets', '$.options."ci-jobs"'),
        version = version + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config);
      UPDATE config_documents SET data = CASE json_type(data, '$.options.review.includeChecks')
          WHEN 'array' THEN json_set(data, '$.options.review.includeChecks', json((
            SELECT json_group_array(c.value) FROM json_each(config_documents.data, '$.options.review.includeChecks') c WHERE c.value <> 'testids')))
          WHEN 'text' THEN json_set(data, '$.options.review.includeChecks', trim(replace(',' || replace(json_extract(data, '$.options.review.includeChecks'), ' ', '') || ',', ',testids,', ','), ','))
          ELSE data END
        WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config);
      DROP TABLE retired_stage5_config;
    `,
  },
  {
    version: 41,
    sql: `
      DROP TABLE IF EXISTS passkeys;
      DROP TABLE IF EXISTS external_accounts;
      DELETE FROM link_tokens WHERE purpose <> 'login';
      DELETE FROM identities WHERE provider <> 'gitlab';
      ALTER TABLE identities ADD COLUMN username TEXT;
      ALTER TABLE identities ADD COLUMN avatar_url TEXT;
      ALTER TABLE identities ADD COLUMN updated_at TEXT;
      CREATE INDEX identities_username ON identities (provider, username COLLATE NOCASE);
      CREATE TABLE repo_access (
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        forge TEXT NOT NULL,
        path TEXT NOT NULL,
        level INTEGER NOT NULL,
        source TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        PRIMARY KEY (user_id, forge, path)
      );
      CREATE INDEX repo_access_repo ON repo_access (forge, path);
    `,
  },
  {
    version: 42,
    sql: `
      CREATE TABLE forge_activity (
        forge TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        day TEXT NOT NULL,
        commits INTEGER NOT NULL,
        merge_requests INTEGER NOT NULL,
        reviews INTEGER NOT NULL,
        comments INTEGER NOT NULL,
        last_at TEXT NOT NULL,
        PRIMARY KEY (forge, repo_path, day, user_id)
      ) WITHOUT ROWID;
      CREATE INDEX forge_activity_user ON forge_activity (forge, user_id, day);
      CREATE INDEX forge_activity_day ON forge_activity (day);
    `,
  },
  {
    version: 43,
    sql: `
      CREATE TEMP TABLE team_owns AS
        SELECT d.id AS team, o.value AS pattern
        FROM config_documents d, json_each(d.data, '$.owns') o WHERE d.type = 'team';
      CREATE TEMP TABLE team_fleet AS
        SELECT team, pattern FROM team_owns
        UNION SELECT d.id, c.value FROM config_documents d, json_each(d.data, '$.consumes') c
        WHERE d.type = 'team';

      INSERT OR REPLACE INTO kv (key, value, expires_at)
        SELECT 'conversion:teams-removed',
          json_object('removedAt', ${now}, 'teams', json_group_object(id, json(data))), NULL
        FROM config_documents WHERE type = 'team' HAVING count(*) > 0;

      CREATE TEMP TABLE fleet_add AS
        SELECT DISTINCT d.id AS forge,
          CASE WHEN instr(f.pattern, ':') > 1 THEN substr(f.pattern, instr(f.pattern, ':') + 1)
            ELSE f.pattern END AS glob
        FROM config_documents d, team_fleet f
        WHERE d.type = 'forge'
          AND (instr(f.pattern, ':') <= 1 OR substr(f.pattern, 1, instr(f.pattern, ':') - 1) = d.id);
      DELETE FROM fleet_add WHERE EXISTS (
        SELECT 1 FROM config_documents d, json_each(d.data, '$.include') e
        WHERE d.type = 'forge' AND d.id = fleet_add.forge AND e.value = fleet_add.glob);
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE type = 'forge' AND id IN (SELECT forge FROM fleet_add);
      UPDATE config_documents SET
        data = json_set(data, '$.include', json((
          SELECT json_group_array(value) FROM (
            SELECT e.value AS value, e.key AS ord, '' AS name
              FROM json_each(config_documents.data, '$.include') e
            UNION ALL SELECT a.glob, 1000000, a.glob FROM fleet_add a WHERE a.forge = config_documents.id
            ORDER BY ord, name)))),
        version = version + 1,
        updated_at = ${now},
        updated_by = 'system'
        WHERE type = 'forge' AND id IN (SELECT forge FROM fleet_add);

      CREATE TEMP TABLE team_targets AS
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND json_type(data, '$.teams') IS NOT NULL;
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM team_targets);
      DELETE FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM team_targets) AND ${teamsCoverNothing('data')};
      DELETE FROM config_history
        WHERE (type, id) IN (SELECT type, id FROM team_targets)
          AND (type, id) NOT IN (SELECT type, id FROM config_documents);
      UPDATE config_documents SET
        data = CASE WHEN COALESCE(json_array_length(data, '$.teams'), 0) = 0
          THEN json_remove(data, '$.teams') ELSE ${withoutTeams('data')} END,
        version = version + 1,
        updated_at = ${now},
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM team_targets);

      CREATE TEMP TABLE team_settings AS
        SELECT id FROM settings WHERE json_type(scope, '$.teams') IS NOT NULL;
      UPDATE settings SET scope = ${withoutTeams('scope')}
        WHERE id IN (SELECT id FROM team_settings);
      DELETE FROM settings WHERE id IN (SELECT id FROM team_settings) AND ${emptyScope('scope')};
      DELETE FROM settings WHERE EXISTS (
        SELECT 1 FROM settings o
        WHERE o.key = settings.key AND o.id <> settings.id
          AND json_extract(o.scope, '$.all') IS json_extract(settings.scope, '$.all')
          AND json(COALESCE(json_extract(o.scope, '$.repos'), '[]'))
            = json(COALESCE(json_extract(settings.scope, '$.repos'), '[]'))
          AND (o.updated_at > settings.updated_at
            OR (o.updated_at = settings.updated_at AND o.seq > settings.seq)));
      UPDATE users SET grants = ${grantsWithoutTeams('users.grants')}
        WHERE ${hasTeamGrant('users.grants')};
      UPDATE credentials SET scope = ${withoutTeams('scope')}
        WHERE json_type(scope, '$.teams') IS NOT NULL;
      UPDATE kv SET value = json_set(value, '$.principal.grants',
          json(${grantsWithoutTeams("json_extract(kv.value, '$.principal.grants')")}))
        WHERE key LIKE 'mcp:token:%' AND json_valid(value)
          AND json_type(value, '$.principal.grants') = 'array'
          AND ${hasTeamGrant("json_extract(kv.value, '$.principal.grants')")};

      UPDATE settings SET value = (
          SELECT json_group_array(json(CASE WHEN json_type(tr.value, '$.sources') = 'array'
            THEN json_set(tr.value, '$.sources', json((
              SELECT json_group_array(json(${withoutTeams('src.value')}))
              FROM json_each(tr.value, '$.sources') src
              WHERE NOT ${teamsCoverNothing('src.value')})))
            ELSE tr.value END))
          FROM json_each(settings.value) tr)
        WHERE key = 'trackers' AND secret = 0 AND json_valid(value) AND json_type(value) = 'array'
          AND EXISTS (SELECT 1 FROM json_each(settings.value) tr, json_each(tr.value, '$.sources') src
            WHERE json_type(src.value, '$.teams') IS NOT NULL);

      UPDATE settings SET value = (
          SELECT json_group_array(json(CASE WHEN json_type(p.value, '$.scope.teams') IS NOT NULL
            THEN json_set(p.value, '$.scope', json(${withoutTeams("json_extract(p.value, '$.scope')")}))
            ELSE p.value END))
          FROM json_each(settings.value) p
          WHERE NOT (json_type(p.value, '$.scope.teams') IS NOT NULL
            AND ${emptyScope(withoutTeams("json_extract(p.value, '$.scope')"))}))
        WHERE key = 'mergeRequests.policies' AND secret = 0 AND json_valid(value)
          AND json_type(value) = 'array'
          AND NOT EXISTS (SELECT 1 FROM json_each(settings.value) p WHERE p.type <> 'object')
          AND EXISTS (SELECT 1 FROM json_each(settings.value) p
            WHERE CASE WHEN p.type = 'object' THEN json_type(p.value, '$.scope.teams') IS NOT NULL END);

      UPDATE settings SET key = 'access.catalogReach' WHERE key = 'access.crossTeam';

      UPDATE kv SET value = json_remove(value, '$.homeTeams')
        WHERE key LIKE 'prefs:%' AND json_valid(value) AND json_type(value, '$.homeTeams') IS NOT NULL;
      DELETE FROM kv WHERE key LIKE 'prefs:%' AND json_valid(value) AND value = '{}';

      UPDATE chat_threads SET archived = 1,
          data = json_set(json_remove(data, '$.group'), '$.archived', json('true'))
        WHERE json_type(data, '$.group') IS NOT NULL;

      DELETE FROM jobs WHERE group_name IS NOT NULL
        OR (analyzer IN ('stack', 'tracker') AND repo_path <> '*');
      DELETE FROM analyses WHERE kind IN ('stack', 'tracker') AND repo_path <> '*';
      ALTER TABLE jobs DROP COLUMN group_name;
      ALTER TABLE ai_usage DROP COLUMN teams;

      DELETE FROM config_history WHERE type = 'team';
      DELETE FROM config_documents WHERE type = 'team';
      DROP TABLE team_owns;
      DROP TABLE team_fleet;
      DROP TABLE fleet_add;
      DROP TABLE team_targets;
      DROP TABLE team_settings;
    `,
  },
  {
    version: 44,
    sql: `
      DROP TRIGGER IF EXISTS rules_fts_insert;
      DROP TRIGGER IF EXISTS rules_fts_delete;
      DROP TRIGGER IF EXISTS rules_fts_update;
      DROP TRIGGER IF EXISTS learnings_fts_insert;
      DROP TRIGGER IF EXISTS learnings_fts_delete;
      DROP TRIGGER IF EXISTS learnings_fts_update;
      DROP TABLE IF EXISTS rules_fts;
      DROP TABLE IF EXISTS rule_history;
      DROP TABLE IF EXISTS rules;
      DROP TABLE IF EXISTS learnings_fts;
      DROP TABLE IF EXISTS learnings;
      ALTER TABLE learning_claims RENAME TO review_claims;
      CREATE TABLE review_files (
        repo TEXT PRIMARY KEY,
        text TEXT NOT NULL DEFAULT '',
        use_virtual INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );
      CREATE TABLE review_file_history (
        repo TEXT NOT NULL,
        version INTEGER NOT NULL,
        text TEXT NOT NULL,
        use_virtual INTEGER NOT NULL,
        author TEXT NOT NULL,
        at TEXT NOT NULL,
        note TEXT,
        PRIMARY KEY (repo, version)
      );
      CREATE TABLE review_links (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        source_repo TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('file', 'virtual')),
        source_path TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        UNIQUE (repo, source_repo, source_kind, source_path)
      );
      CREATE INDEX review_links_source ON review_links (source_repo, source_kind, source_path);
      CREATE TABLE review_proposals (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        key TEXT NOT NULL,
        status TEXT NOT NULL,
        origin TEXT NOT NULL,
        text TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX review_proposals_repo ON review_proposals (repo, status, updated_at);
      DELETE FROM settings WHERE key IN (
        'learnings.approvalDelayDays', 'learnings.expiryDays', 'repo.tests', 'commits.conventions');
      DELETE FROM kv WHERE key LIKE 'rules:repo-files:%';
      UPDATE users SET grants = ${grantsWithoutKnowledge('users.grants')}
        WHERE ${hasKnowledgeGrant('users.grants')};
      UPDATE kv SET value = json_set(value, '$.principal.grants',
          json(${grantsWithoutKnowledge("json_extract(kv.value, '$.principal.grants')")}))
        WHERE key LIKE 'mcp:token:%' AND json_valid(value)
          AND json_type(value, '$.principal.grants') = 'array'
          AND ${hasKnowledgeGrant("json_extract(kv.value, '$.principal.grants')")};
      UPDATE kv SET value = ${tokenToolsetsRenamed('kv.value')}
        WHERE key LIKE 'mcp:token:%' AND json_valid(value)
          AND (json_type(value, '$.toolsets.rules') IS NOT NULL
            OR json_type(value, '$.toolsets.knowledge') IS NOT NULL);
      UPDATE kv SET value = (
          SELECT json_group_array(json(${tokenToolsetsRenamed('t.value')})) FROM json_each(kv.value) t)
        WHERE key LIKE 'mcp:tokens:%' AND json_valid(value) AND json_type(value) = 'array'
          AND EXISTS (SELECT 1 FROM json_each(kv.value) t
            WHERE json_type(t.value, '$.toolsets.rules') IS NOT NULL
              OR json_type(t.value, '$.toolsets.knowledge') IS NOT NULL);
    `,
  },
  {
    version: 45,
    sql: `
      CREATE TABLE review_gates (
        forge TEXT NOT NULL,
        repo TEXT NOT NULL,
        merge_request INTEGER NOT NULL,
        level TEXT NOT NULL,
        note_id TEXT,
        opted_out_at TEXT,
        requested_at TEXT,
        requested_by TEXT,
        requested_via TEXT,
        requested_head TEXT,
        requests INTEGER NOT NULL DEFAULT 0,
        requests_since TEXT,
        closed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (forge, repo, merge_request)
      );
      CREATE INDEX review_gates_closed ON review_gates (closed_at) WHERE closed_at IS NOT NULL;
      UPDATE settings SET key = 'mergeRequests.review',
          value = CASE
            WHEN json_valid(value) AND json_extract(value, '$.enabled') = 0
              AND json_type(value, '$.reason') = 'text'
              THEN json_object('mode', 'silent', 'reason', json_extract(value, '$.reason'))
            WHEN json_valid(value) AND json_extract(value, '$.enabled') = 0
              THEN json_object('mode', 'silent')
            ELSE json_object('mode', 'automatic')
          END
        WHERE key = 'mergeRequests.comments' AND secret = 0;
    `,
  },
  { version: 46, sql: 'ALTER TABLE jobs ADD COLUMN progress TEXT' },
  {
    version: 47,
    sql: `
      UPDATE kv SET value = json_remove(value, '$.toolsets')
        WHERE key LIKE 'mcp:token:%' AND json_type(value, '$.toolsets') IS NOT NULL;
      UPDATE kv SET value = (
          SELECT json_group_array(json(json_remove(t.value, '$.toolsets')))
          FROM (SELECT value FROM json_each(kv.value) ORDER BY key) t)
        WHERE key LIKE 'mcp:tokens:%' AND json_type(value) = 'array'
          AND EXISTS (SELECT 1 FROM json_each(kv.value) t WHERE json_type(t.value, '$.toolsets') IS NOT NULL);
    `,
  },
  {
    version: 48,
    sql: `
      CREATE TABLE approval_files (
        repo TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );
      CREATE TABLE approval_file_history (
        repo TEXT NOT NULL,
        version INTEGER NOT NULL,
        text TEXT NOT NULL,
        author TEXT NOT NULL,
        at TEXT NOT NULL,
        note TEXT,
        PRIMARY KEY (repo, version)
      );
      CREATE TABLE approval_decisions (
        id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        merge_request INTEGER NOT NULL,
        at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX approval_decisions_repo_at ON approval_decisions (repo, at);
    `,
  },
  {
    version: 49,
    sql: `
      DROP TABLE chat_thread_mutes;
      DROP TABLE chat_thread_reads;
      DROP TABLE chat_messages;
      DROP TABLE chat_threads;
    `,
  },
  {
    version: 50,
    sql: `
      ALTER TABLE users ADD COLUMN legacy INTEGER NOT NULL DEFAULT 0;
      UPDATE users SET legacy = 1
        WHERE id NOT IN (SELECT user_id FROM identities)
          AND id IN (
            SELECT target_id FROM audit_events
            WHERE target_type = 'user' AND target_id IS NOT NULL
              AND (action IN ('passkey.registered', 'user.recovered', 'user.signed_up', 'identity.linked', 'account.linked')
                OR (action = 'user.login'
                  AND coalesce(json_extract(event, '$.details.method'), '') NOT IN ('link', 'login'))));
    `,
  },
  {
    version: 51,
    sql: `
      ALTER TABLE review_files ADD COLUMN kind TEXT NOT NULL DEFAULT 'virtual';
      ALTER TABLE review_file_history ADD COLUMN kind TEXT NOT NULL DEFAULT 'virtual';
      UPDATE review_gates SET level = 'no-offer' WHERE level = 'silent';
      CREATE INDEX IF NOT EXISTS review_links_source_repo ON review_links (source_repo);
    `,
  },
  {
    version: 52,
    sql: `
      CREATE TABLE jira_qa_boards (
        credential_id TEXT NOT NULL,
        board_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        project_key TEXT,
        project_name TEXT,
        url TEXT,
        enabled INTEGER NOT NULL DEFAULT 0,
        activated_at TEXT,
        testing_statuses TEXT NOT NULL DEFAULT '[]',
        language TEXT,
        keep_english_terms INTEGER,
        on_no_changes TEXT NOT NULL DEFAULT 'skip',
        read_qa_comments INTEGER NOT NULL DEFAULT 1,
        instructions TEXT,
        columns_json TEXT,
        cursor_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        PRIMARY KEY (credential_id, board_id)
      );

      CREATE TABLE jira_qa_rounds (
        credential_id TEXT NOT NULL,
        issue_key TEXT NOT NULL,
        round INTEGER NOT NULL,
        board_id INTEGER,
        transition_id TEXT NOT NULL,
        status TEXT NOT NULL,
        comment_id TEXT NOT NULL,
        comment_url TEXT,
        snapshots TEXT NOT NULL,
        summary TEXT NOT NULL,
        model TEXT,
        cost_usd REAL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (credential_id, issue_key, round),
        UNIQUE (credential_id, issue_key, transition_id)
      );

      CREATE TABLE jira_qa_deliveries (
        id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL,
        board_id INTEGER NOT NULL,
        issue_key TEXT NOT NULL,
        issue_title TEXT,
        issue_url TEXT,
        transition_id TEXT NOT NULL,
        transition_status TEXT NOT NULL,
        transition_at TEXT NOT NULL,
        via TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        run_after TEXT NOT NULL,
        claimed_by TEXT,
        lease_until TEXT,
        round INTEGER,
        repos TEXT NOT NULL DEFAULT '[]',
        comment_id TEXT,
        comment_url TEXT,
        skip_reason TEXT,
        error TEXT,
        model TEXT,
        cost_usd REAL,
        created_at TEXT NOT NULL,
        finished_at TEXT,
        UNIQUE (credential_id, issue_key, transition_id)
      );
      CREATE INDEX jira_qa_deliveries_due ON jira_qa_deliveries (status, run_after);
      CREATE INDEX jira_qa_deliveries_board ON jira_qa_deliveries (credential_id, board_id, created_at DESC);
      CREATE INDEX jira_qa_deliveries_created ON jira_qa_deliveries (created_at DESC);
    `,
  },
  {
    version: 53,
    sql: `
      CREATE TABLE slack_ops_channels (
        channel_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_private INTEGER NOT NULL DEFAULT 0,
        is_member INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 0,
        scope TEXT NOT NULL,
        trigger_mode TEXT NOT NULL DEFAULT 'smart',
        allow_channel_members INTEGER NOT NULL DEFAULT 0,
        playbook TEXT NOT NULL DEFAULT '',
        notable_job_patterns TEXT NOT NULL DEFAULT '[]',
        language TEXT,
        updated_at TEXT NOT NULL,
        updated_by TEXT
      );
      CREATE TABLE slack_ops_threads (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        started_by_slack_id TEXT,
        started_by_name TEXT,
        repos TEXT NOT NULL DEFAULT '[]',
        state TEXT NOT NULL DEFAULT '{}',
        last_message_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (channel_id, thread_ts)
      );
      CREATE TABLE slack_ops_watchers (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        status TEXT NOT NULL,
        kind TEXT NOT NULL,
        repo TEXT NOT NULL,
        target TEXT NOT NULL,
        status_message_ts TEXT,
        created_by TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX slack_ops_watchers_status ON slack_ops_watchers (status, updated_at DESC);
      CREATE INDEX slack_ops_watchers_repo ON slack_ops_watchers (repo, status);
      CREATE TABLE slack_ops_memories (
        id TEXT PRIMARY KEY,
        channel_id TEXT,
        repo TEXT,
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        thread_ts TEXT,
        created_by TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX slack_ops_memories_channel ON slack_ops_memories (channel_id, kind);
      CREATE TABLE slack_ops_runs (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        trigger_text TEXT NOT NULL,
        outcome TEXT NOT NULL,
        actions TEXT NOT NULL DEFAULT '[]',
        transcript TEXT NOT NULL DEFAULT '[]',
        model TEXT,
        cost_usd REAL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX slack_ops_runs_created ON slack_ops_runs (created_at DESC);
    `,
  },
  {
    version: 54,
    sql: `
      CREATE TABLE atlassian_jira_issues (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        issue_key TEXT NOT NULL UNIQUE,
        project_key TEXT NOT NULL,
        project_name TEXT,
        issue_type TEXT,
        status TEXT,
        status_category TEXT,
        priority TEXT,
        head_text TEXT NOT NULL,
        summary TEXT NOT NULL,
        meta_text TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        assignee_id TEXT,
        assignee_email TEXT,
        assignee_name TEXT,
        reporter_id TEXT,
        reporter_email TEXT,
        reporter_name TEXT,
        labels TEXT NOT NULL DEFAULT '[]',
        components TEXT NOT NULL DEFAULT '[]',
        fix_versions TEXT NOT NULL DEFAULT '[]',
        parent_key TEXT,
        parent_title TEXT,
        linked_keys TEXT NOT NULL DEFAULT '[]',
        custom_fields TEXT NOT NULL DEFAULT '{}',
        url TEXT NOT NULL,
        embedding BLOB,
        issue_updated_at TEXT,
        indexed_at TEXT NOT NULL
      );
      CREATE INDEX atlassian_jira_issues_project ON atlassian_jira_issues (project_key, status_category, issue_updated_at DESC);
      CREATE INDEX atlassian_jira_issues_assignee_email ON atlassian_jira_issues (lower(assignee_email));
      CREATE INDEX atlassian_jira_issues_reporter_email ON atlassian_jira_issues (lower(reporter_email));
      CREATE INDEX atlassian_jira_issues_assignee_id ON atlassian_jira_issues (assignee_id);
      CREATE INDEX atlassian_jira_issues_reporter_id ON atlassian_jira_issues (reporter_id);

      CREATE VIRTUAL TABLE atlassian_jira_issues_fts USING fts5(
        head_text, meta_text, body_text,
        content = 'atlassian_jira_issues', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER atlassian_jira_issues_fts_insert AFTER INSERT ON atlassian_jira_issues BEGIN
        INSERT INTO atlassian_jira_issues_fts (rowid, head_text, meta_text, body_text)
          VALUES (new.seq, new.head_text, new.meta_text, new.body_text);
      END;
      CREATE TRIGGER atlassian_jira_issues_fts_delete AFTER DELETE ON atlassian_jira_issues BEGIN
        INSERT INTO atlassian_jira_issues_fts (atlassian_jira_issues_fts, rowid, head_text, meta_text, body_text)
          VALUES ('delete', old.seq, old.head_text, old.meta_text, old.body_text);
      END;
      CREATE TRIGGER atlassian_jira_issues_fts_update AFTER UPDATE ON atlassian_jira_issues BEGIN
        INSERT INTO atlassian_jira_issues_fts (atlassian_jira_issues_fts, rowid, head_text, meta_text, body_text)
          VALUES ('delete', old.seq, old.head_text, old.meta_text, old.body_text);
        INSERT INTO atlassian_jira_issues_fts (rowid, head_text, meta_text, body_text)
          VALUES (new.seq, new.head_text, new.meta_text, new.body_text);
      END;

      CREATE TABLE atlassian_confluence_pages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        page_id TEXT NOT NULL UNIQUE,
        space_key TEXT NOT NULL,
        space_name TEXT,
        title TEXT NOT NULL,
        meta_text TEXT NOT NULL DEFAULT '',
        body_text TEXT NOT NULL DEFAULT '',
        version_number INTEGER NOT NULL,
        is_restricted INTEGER NOT NULL DEFAULT 0,
        indexed_by TEXT NOT NULL DEFAULT 'global',
        labels TEXT NOT NULL DEFAULT '[]',
        headings TEXT NOT NULL DEFAULT '[]',
        ancestors TEXT NOT NULL DEFAULT '[]',
        author_name TEXT,
        author_email TEXT,
        url TEXT NOT NULL,
        embedding BLOB,
        page_updated_at TEXT,
        indexed_at TEXT NOT NULL
      );
      CREATE INDEX atlassian_confluence_pages_space ON atlassian_confluence_pages (space_key, page_updated_at DESC);

      CREATE VIRTUAL TABLE atlassian_confluence_pages_fts USING fts5(
        title, meta_text, body_text,
        content = 'atlassian_confluence_pages', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER atlassian_confluence_pages_fts_insert AFTER INSERT ON atlassian_confluence_pages BEGIN
        INSERT INTO atlassian_confluence_pages_fts (rowid, title, meta_text, body_text)
          VALUES (new.seq, new.title, new.meta_text, new.body_text);
      END;
      CREATE TRIGGER atlassian_confluence_pages_fts_delete AFTER DELETE ON atlassian_confluence_pages BEGIN
        INSERT INTO atlassian_confluence_pages_fts (atlassian_confluence_pages_fts, rowid, title, meta_text, body_text)
          VALUES ('delete', old.seq, old.title, old.meta_text, old.body_text);
      END;
      CREATE TRIGGER atlassian_confluence_pages_fts_update AFTER UPDATE ON atlassian_confluence_pages BEGIN
        INSERT INTO atlassian_confluence_pages_fts (atlassian_confluence_pages_fts, rowid, title, meta_text, body_text)
          VALUES ('delete', old.seq, old.title, old.meta_text, old.body_text);
        INSERT INTO atlassian_confluence_pages_fts (rowid, title, meta_text, body_text)
          VALUES (new.seq, new.title, new.meta_text, new.body_text);
      END;
    `,
  },
  {
    version: 55,
    sql: `
      CREATE TABLE atlassian_chunks (
        kind TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        heading TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        embedding BLOB,
        PRIMARY KEY (kind, doc_id, chunk_index)
      );
    `,
  },
  {
    version: 56,
    sql: `
      DROP INDEX IF EXISTS library_chunks_path;
    `,
  },
  {
    version: 57,
    sql: `
      CREATE TABLE repo_ref_pointers (
        repo TEXT NOT NULL,
        ref_key TEXT NOT NULL,
        ref_kind TEXT NOT NULL,
        ref_name TEXT NOT NULL,
        sha TEXT NOT NULL,
        version_tag TEXT,
        deployed_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (repo, ref_key)
      );

      CREATE TABLE repo_snapshots (
        repo TEXT NOT NULL,
        sha TEXT NOT NULL,
        packages_indexed INTEGER NOT NULL DEFAULT 0,
        files_indexed INTEGER NOT NULL DEFAULT 0,
        package_count INTEGER NOT NULL DEFAULT 0,
        file_count INTEGER NOT NULL DEFAULT 0,
        indexed_at TEXT NOT NULL,
        PRIMARY KEY (repo, sha)
      );

      CREATE TABLE repo_snapshot_packages (
        repo TEXT NOT NULL,
        sha TEXT NOT NULL,
        ecosystem TEXT NOT NULL,
        name TEXT NOT NULL,
        name_lower TEXT NOT NULL,
        version TEXT NOT NULL,
        direct INTEGER NOT NULL DEFAULT 0,
        via TEXT,
        importer TEXT,
        PRIMARY KEY (repo, sha, ecosystem, name, version)
      );
      CREATE INDEX repo_snapshot_packages_name_idx ON repo_snapshot_packages (name_lower);

      CREATE TABLE repo_code_blobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        blob_sha TEXT NOT NULL UNIQUE,
        content TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE repo_code_blobs_fts USING fts5(
        content,
        content = 'repo_code_blobs', content_rowid = 'seq',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER repo_code_blobs_fts_insert AFTER INSERT ON repo_code_blobs BEGIN
        INSERT INTO repo_code_blobs_fts (rowid, content) VALUES (new.seq, new.content);
      END;
      CREATE TRIGGER repo_code_blobs_fts_delete AFTER DELETE ON repo_code_blobs BEGIN
        INSERT INTO repo_code_blobs_fts (repo_code_blobs_fts, rowid, content)
          VALUES ('delete', old.seq, old.content);
      END;
      CREATE TRIGGER repo_code_blobs_fts_update AFTER UPDATE ON repo_code_blobs BEGIN
        INSERT INTO repo_code_blobs_fts (repo_code_blobs_fts, rowid, content)
          VALUES ('delete', old.seq, old.content);
        INSERT INTO repo_code_blobs_fts (rowid, content) VALUES (new.seq, new.content);
      END;

      CREATE TABLE repo_snapshot_files (
        repo TEXT NOT NULL,
        sha TEXT NOT NULL,
        path TEXT NOT NULL,
        blob_sha TEXT NOT NULL,
        PRIMARY KEY (repo, sha, path)
      );
      CREATE INDEX repo_snapshot_files_blob_idx ON repo_snapshot_files (blob_sha);
    `,
  },
  {
    version: 58,
    sql: `
      ALTER TABLE slack_ops_channels ADD COLUMN mode TEXT;
      ALTER TABLE slack_ops_channels ADD COLUMN board_ids TEXT;
    `,
  },
]

/**
 * Applies every step whose version is not recorded in `schema_migrations` yet, in version order,
 * all in one transaction. Steps added out of order (a lower version merged after a higher one)
 * still run. Safe to call on every open.
 */
export function migrate(db: Database, steps: readonly Migration[] = migrations): void {
  db.run(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
  )
  db.transaction(() => {
    const applied = new Set(
      db
        .query<{ version: number }, []>('SELECT version FROM schema_migrations')
        .all()
        .map((row) => row.version),
    )
    for (const step of steps.toSorted((a, b) => a.version - b.version)) {
      if (applied.has(step.version)) continue
      db.run(step.sql)
      db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
        step.version,
        new Date().toISOString(),
      ])
    }
  }).immediate()
}
