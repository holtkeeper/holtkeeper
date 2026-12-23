import type { SQL } from 'bun'

/**
 * One schema step: plain DDL that runs with `search_path` set to the store's schema (then
 * `public`), so table names stay unqualified. Steps are append-only: never edit a released step,
 * add a new one.
 */
export interface Migration {
  version: number
  sql: string
}

/** Every schema step of the Postgres store, in version order. */
export const migrations: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE audit_runs (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        repo_forge text NOT NULL,
        repo_path text NOT NULL,
        trigger text NOT NULL,
        actor text,
        started_at timestamptz NOT NULL,
        finished_at timestamptz NOT NULL,
        report jsonb NOT NULL
      );
      CREATE INDEX audit_runs_finished_at ON audit_runs (finished_at DESC, seq DESC);
      CREATE INDEX audit_runs_repo ON audit_runs (repo_forge, repo_path, finished_at DESC);

      CREATE TABLE analyses (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        repo_forge text NOT NULL,
        repo_path text NOT NULL,
        kind text NOT NULL,
        ref text,
        created_at timestamptz NOT NULL,
        actor text,
        data jsonb NOT NULL
      );
      CREATE INDEX analyses_repo_kind ON analyses (repo_forge, repo_path, kind, created_at DESC);
      CREATE INDEX analyses_created_at ON analyses (created_at DESC, seq DESC);

      CREATE TABLE credentials (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        name text NOT NULL,
        kind text NOT NULL,
        url text NOT NULL,
        scope jsonb NOT NULL,
        secret text NOT NULL,
        expires_at timestamptz,
        rotation jsonb,
        last_rotated_at timestamptz,
        last_error text,
        options jsonb,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      );

      CREATE TABLE settings (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        key text NOT NULL,
        scope jsonb NOT NULL,
        value jsonb NOT NULL,
        secret boolean NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text
      );
      CREATE INDEX settings_key ON settings (key);

      CREATE TABLE users (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        name text NOT NULL,
        email text,
        email_lower text,
        grants jsonb NOT NULL,
        disabled boolean NOT NULL,
        session_version integer NOT NULL,
        created_at timestamptz NOT NULL,
        created_by text
      );
      CREATE INDEX users_email_lower ON users (email_lower);

      CREATE TABLE passkeys (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        public_key text NOT NULL,
        counter bigint NOT NULL,
        transports jsonb,
        label text,
        created_at text NOT NULL,
        last_used_at text
      );
      CREATE INDEX passkeys_user ON passkeys (user_id);

      CREATE TABLE identities (
        provider text NOT NULL,
        subject text NOT NULL,
        user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        email text,
        PRIMARY KEY (provider, subject)
      );
      CREATE INDEX identities_user ON identities (user_id);

      CREATE TABLE link_tokens (
        token_hash text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        purpose text NOT NULL,
        expires_at text NOT NULL,
        used_at text,
        created_by text
      );
      CREATE INDEX link_tokens_user ON link_tokens (user_id);

      CREATE TABLE activity (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        at timestamptz NOT NULL,
        actor text NOT NULL,
        action text NOT NULL,
        subject text,
        details jsonb
      );
      CREATE INDEX activity_at ON activity (at DESC, seq DESC);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE jobs (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        analyzer text NOT NULL,
        repo_forge text NOT NULL,
        repo_path text NOT NULL,
        group_name text,
        ref text,
        options jsonb NOT NULL,
        trigger text NOT NULL,
        status text NOT NULL,
        attempts integer NOT NULL,
        max_attempts integer NOT NULL,
        run_after timestamptz NOT NULL,
        created_at timestamptz NOT NULL,
        started_at timestamptz,
        finished_at timestamptz,
        worker_id text,
        heartbeat_at timestamptz,
        error text,
        analysis_id text,
        log jsonb NOT NULL DEFAULT '[]',
        actor text
      );
      CREATE INDEX jobs_due ON jobs (run_after, seq) WHERE status = 'queued';
      CREATE INDEX jobs_running ON jobs (heartbeat_at) WHERE status = 'running';
      CREATE UNIQUE INDEX jobs_one_running_per_repo ON jobs (repo_forge, repo_path) WHERE status = 'running';
      CREATE INDEX jobs_created_at ON jobs (created_at DESC, seq DESC);
    `,
  },
  {
    version: 3,
    sql: `
      DO $migration$
      DECLARE
        extension_schema text;
      BEGIN
        BEGIN
          CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;
        EXCEPTION WHEN OTHERS THEN
          BEGIN
            CREATE EXTENSION IF NOT EXISTS unaccent;
          EXCEPTION WHEN OTHERS THEN
            NULL;
          END;
        END;
        SELECT n.nspname INTO extension_schema
          FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
          WHERE e.extname = 'unaccent';
        IF extension_schema IS NULL THEN
          CREATE FUNCTION knowledge_fold(value text) RETURNS text
            LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $fold$ SELECT value $fold$;
        ELSE
          EXECUTE format(
            'CREATE FUNCTION knowledge_fold(value text) RETURNS text
               LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $fold$ SELECT %I.unaccent(%L::regdictionary, value) $fold$',
            extension_schema, quote_ident(extension_schema) || '.unaccent');
        END IF;
      END
      $migration$;

      CREATE TABLE knowledge (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        title text NOT NULL,
        body text NOT NULL,
        kind text NOT NULL,
        status text NOT NULL,
        source text NOT NULL,
        author text NOT NULL,
        scope jsonb NOT NULL,
        topics jsonb NOT NULL,
        applies_to jsonb NOT NULL,
        packages jsonb,
        evidence jsonb NOT NULL,
        supersedes text,
        tags text NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text,
        version integer NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', knowledge_fold(title)), 'A') ||
          setweight(to_tsvector('simple', knowledge_fold(tags)), 'B') ||
          setweight(to_tsvector('simple', knowledge_fold(body)), 'C')
        ) STORED
      );
      CREATE INDEX knowledge_updated_at ON knowledge (updated_at DESC, seq DESC);
      CREATE INDEX knowledge_status ON knowledge (status, updated_at DESC);
      CREATE INDEX knowledge_search ON knowledge USING gin (search);

      CREATE TABLE knowledge_history (
        entry_id text NOT NULL REFERENCES knowledge (id) ON DELETE CASCADE,
        version integer NOT NULL,
        content jsonb NOT NULL,
        edited_by text NOT NULL,
        edited_at timestamptz NOT NULL,
        PRIMARY KEY (entry_id, version)
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE ai_usage (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        at timestamptz NOT NULL,
        repo_forge text NOT NULL,
        repo_path text NOT NULL,
        groups jsonb NOT NULL,
        task_kind text NOT NULL,
        analyzer text,
        job_id text,
        analysis_id text,
        actor text NOT NULL,
        provider text NOT NULL,
        model text NOT NULL,
        input_tokens bigint NOT NULL,
        output_tokens bigint NOT NULL,
        cache_read_tokens bigint NOT NULL,
        cache_write_tokens bigint NOT NULL,
        cost_usd double precision NOT NULL,
        cost_source text NOT NULL,
        duration_ms bigint NOT NULL,
        turns integer NOT NULL,
        outcome text NOT NULL,
        error text
      );
      CREATE INDEX ai_usage_at ON ai_usage (at DESC, seq DESC);
      CREATE INDEX ai_usage_repo_at ON ai_usage (repo_forge, repo_path, at);
      CREATE INDEX ai_usage_groups ON ai_usage USING gin (groups jsonb_path_ops);
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE config_documents (
        type text NOT NULL,
        id text NOT NULL,
        data jsonb NOT NULL,
        version integer NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text,
        PRIMARY KEY (type, id)
      );
      CREATE TABLE config_history (
        type text NOT NULL,
        id text NOT NULL,
        version integer NOT NULL,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text,
        PRIMARY KEY (type, id, version)
      );
      CREATE TABLE kv (
        key text PRIMARY KEY,
        value jsonb NOT NULL,
        expires_at timestamptz
      );
      CREATE INDEX kv_expires_at ON kv (expires_at) WHERE expires_at IS NOT NULL;
    `,
  },
  {
    version: 6,
    sql: `
      ALTER TABLE users ADD COLUMN avatar_seed text;

      CREATE TABLE external_accounts (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        user_id text NOT NULL,
        provider text NOT NULL,
        external_id text NOT NULL,
        username text,
        verification text NOT NULL,
        linked_by text NOT NULL,
        linked_at timestamptz NOT NULL,
        verified_at timestamptz,
        challenge jsonb,
        principal jsonb,
        CONSTRAINT external_accounts_provider_external_id UNIQUE (provider, external_id)
      );
      CREATE INDEX external_accounts_user ON external_accounts (user_id, seq);

      CREATE TABLE audit_events (
        seq bigint PRIMARY KEY,
        id text NOT NULL UNIQUE,
        at timestamptz NOT NULL,
        actor_id text NOT NULL,
        action text NOT NULL,
        target_type text NOT NULL,
        target_id text,
        target_repo text,
        outcome text NOT NULL,
        via text NOT NULL,
        event jsonb NOT NULL
      );
      CREATE INDEX audit_events_at ON audit_events (at);
      CREATE INDEX audit_events_actor ON audit_events (actor_id, seq DESC);
      CREATE INDEX audit_events_action ON audit_events (action text_pattern_ops, seq DESC);
      CREATE INDEX audit_events_target ON audit_events (target_type, target_id, seq DESC);
      CREATE INDEX audit_events_repo ON audit_events (target_repo, seq DESC) WHERE target_repo IS NOT NULL;

      CREATE TABLE audit_state (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        head_seq bigint NOT NULL,
        head_hash text,
        swept_through bigint NOT NULL
      );
      INSERT INTO audit_state (head_seq, head_hash, swept_through) VALUES (0, NULL, 0);
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE ci_jobs (
        repo_forge text NOT NULL,
        repo_path text NOT NULL,
        job_id bigint NOT NULL,
        pipeline_id bigint NOT NULL,
        name text NOT NULL,
        stage text NOT NULL,
        status text NOT NULL,
        ref text,
        sha text,
        created_at timestamptz NOT NULL,
        started_at timestamptz,
        finished_at timestamptz,
        duration_seconds double precision,
        queued_seconds double precision,
        allow_failure boolean NOT NULL,
        web_url text NOT NULL,
        PRIMARY KEY (repo_forge, repo_path, job_id)
      );
      CREATE INDEX ci_jobs_repo_created ON ci_jobs (repo_forge, repo_path, created_at);
      CREATE INDEX ci_jobs_created ON ci_jobs (created_at);
    `,
  },
  {
    version: 8,
    sql: `
      ALTER TABLE jobs ADD COLUMN schedule text;
      CREATE INDEX jobs_schedule ON jobs (schedule, created_at DESC) WHERE schedule IS NOT NULL;
      ALTER TABLE ci_jobs ADD COLUMN tag boolean NOT NULL DEFAULT false;
    `,
  },
  {
    version: 9,
    sql: `
      DROP INDEX jobs_one_running_per_repo;
      CREATE UNIQUE INDEX jobs_one_running_per_analyzer ON jobs (repo_forge, repo_path, analyzer)
        WHERE status = 'running';
      CREATE INDEX jobs_active_repo ON jobs (repo_forge, repo_path, analyzer)
        WHERE status IN ('queued', 'running');
    `,
  },
  {
    version: 10,
    sql: `
      DO $migration$
      BEGIN
        EXECUTE format(
          'CREATE FUNCTION library_search_text(value text) RETURNS text
             LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
             AS $fn$ SELECT %I.knowledge_fold(regexp_replace(value, %L, %L, %L)) $fn$',
          current_schema(), '[[:punct:]]+', ' ', 'g');
      END
      $migration$;

      CREATE TABLE libraries (
        ecosystem text NOT NULL,
        name text NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (ecosystem, name)
      );

      CREATE TABLE library_versions (
        ecosystem text NOT NULL,
        name text NOT NULL,
        version text NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (ecosystem, name, version)
      );

      CREATE TABLE library_chunks (
        id text PRIMARY KEY,
        ecosystem text NOT NULL,
        name text NOT NULL,
        source text NOT NULL,
        path text NOT NULL,
        position integer NOT NULL,
        headings jsonb NOT NULL,
        heading_text text NOT NULL,
        anchor text,
        text text NOT NULL,
        url text,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', library_search_text(heading_text)), 'A') ||
          setweight(to_tsvector('simple', library_search_text(text)), 'C')
        ) STORED
      );
      CREATE INDEX library_chunks_library ON library_chunks (ecosystem, name, source);
      CREATE INDEX library_chunks_path ON library_chunks (path COLLATE "C", position);
      CREATE INDEX library_chunks_search ON library_chunks USING gin (search);

      CREATE TABLE library_chunk_versions (
        chunk_id text NOT NULL REFERENCES library_chunks (id) ON DELETE CASCADE,
        version text NOT NULL,
        PRIMARY KEY (chunk_id, version)
      );
      CREATE INDEX library_chunk_versions_version ON library_chunk_versions (version, chunk_id);

      CREATE TABLE library_issues (
        id text PRIMARY KEY,
        ecosystem text NOT NULL,
        name text NOT NULL,
        state text NOT NULL,
        updated_at text NOT NULL,
        title text NOT NULL,
        digest_text text NOT NULL,
        body_text text NOT NULL,
        data jsonb NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', library_search_text(title)), 'A') ||
          setweight(to_tsvector('simple', library_search_text(digest_text)), 'B') ||
          setweight(to_tsvector('simple', library_search_text(body_text)), 'C')
        ) STORED
      );
      CREATE INDEX library_issues_library ON library_issues (ecosystem, name);
      CREATE INDEX library_issues_search ON library_issues USING gin (search);
    `,
  },
  {
    version: 11,
    sql: `
      ALTER TABLE analyses ADD COLUMN sha text;
    `,
  },
  {
    version: 12,
    sql: `
      DROP TABLE activity;
    `,
  },
  {
    version: 13,
    sql: `
      ALTER TABLE jobs DROP COLUMN log;
      ALTER TABLE jobs ADD COLUMN attempts_history jsonb NOT NULL DEFAULT '[]';
      ALTER TABLE jobs ADD COLUMN error_signature text;
      CREATE INDEX jobs_error_signature ON jobs (error_signature, created_at DESC)
        WHERE error_signature IS NOT NULL;
      CREATE INDEX jobs_failed ON jobs (finished_at DESC) WHERE status = 'failed';
    `,
  },
  {
    version: 14,
    sql: `
      CREATE TABLE guides (
        scope text NOT NULL,
        section text NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (scope, section)
      );
      CREATE TABLE guide_history (
        scope text NOT NULL,
        section text NOT NULL,
        version integer NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (scope, section, version)
      );
      CREATE TABLE families (
        id text PRIMARY KEY,
        name text NOT NULL,
        data jsonb NOT NULL
      );
    `,
  },
  {
    version: 15,
    sql: `
      CREATE TABLE learnings (
        id text PRIMARY KEY,
        repo text NOT NULL,
        key text NOT NULL,
        created_at text NOT NULL,
        updated_at text NOT NULL,
        data jsonb NOT NULL
      );
      CREATE INDEX learnings_repo_key ON learnings (repo, key);
      CREATE TABLE learning_claims (
        key text PRIMARY KEY,
        at text NOT NULL
      );
      CREATE TABLE review_reactions (
        repo text NOT NULL,
        merge_request integer NOT NULL,
        note_id text NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (repo, merge_request, note_id)
      );
    `,
  },
  {
    version: 16,
    sql: `
      ALTER TABLE credentials ADD COLUMN capabilities jsonb;
      ALTER TABLE ai_usage ADD COLUMN transcript_ref text;
      CREATE INDEX ai_usage_job ON ai_usage (job_id);
    `,
  },
  {
    version: 17,
    sql: `
      CREATE TABLE chat_threads (
        id text PRIMARY KEY,
        updated_at text NOT NULL,
        archived boolean NOT NULL DEFAULT false,
        data jsonb NOT NULL
      );
      CREATE INDEX chat_threads_updated ON chat_threads (archived, updated_at COLLATE "C");
      CREATE TABLE chat_messages (
        seq integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        thread_id text NOT NULL,
        author_id text,
        created_at text NOT NULL,
        updated_at text,
        data jsonb NOT NULL
      );
      CREATE INDEX chat_messages_thread ON chat_messages (thread_id, seq);
      CREATE INDEX chat_messages_changed ON chat_messages (thread_id, updated_at COLLATE "C")
        WHERE updated_at IS NOT NULL;
      CREATE TABLE chat_thread_reads (
        thread_id text NOT NULL,
        user_id text NOT NULL,
        last_read_message_id text NOT NULL,
        last_read_seq integer NOT NULL,
        PRIMARY KEY (thread_id, user_id)
      );
    `,
  },
  {
    version: 18,
    sql: `ALTER TABLE jobs ADD COLUMN reason text;`,
  },
  {
    version: 19,
    sql: `
      ALTER TABLE knowledge ADD COLUMN visibility text;
      ALTER TABLE knowledge ADD COLUMN subject text;
      CREATE INDEX knowledge_subject ON knowledge (subject) WHERE subject IS NOT NULL;
    `,
  },
  {
    version: 20,
    sql: `
      CREATE TABLE agent_task_groups (
        id text PRIMARY KEY,
        updated_at text NOT NULL,
        data jsonb NOT NULL
      );
      CREATE INDEX agent_task_groups_updated ON agent_task_groups (updated_at COLLATE "C");
      CREATE TABLE agent_tasks (
        id text PRIMARY KEY,
        group_id text NOT NULL,
        repo text NOT NULL,
        status text NOT NULL,
        updated_at text NOT NULL,
        data jsonb NOT NULL
      );
      CREATE INDEX agent_tasks_group ON agent_tasks (group_id);
      CREATE INDEX agent_tasks_repo ON agent_tasks (repo, updated_at COLLATE "C");
    `,
  },
  {
    version: 21,
    sql: `
      DELETE FROM analyses WHERE kind IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup');
      DELETE FROM jobs WHERE analyzer IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup');
      DELETE FROM settings WHERE key IN (
        'llm.model', 'llm.models', 'review.instructions', 'agent.instructions',
        'analyzers.changelog', 'analyzers.delivery', 'analyzers.fleet', 'analyzers.port',
        'analyzers.quality', 'analyzers.release-risk', 'analyzers.warmup'
      );
      DELETE FROM kv WHERE key = 'digests' OR key LIKE 'digest:%' OR key = 'chat:slack:policy';
      CREATE TEMP TABLE retired_config ON COMMIT DROP AS
        SELECT type, id, COALESCE(
          data->>'analyzer' IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')
          OR (jsonb_typeof(data->'analyzers') = 'array'
            AND jsonb_array_length(data->'analyzers') > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(data->'analyzers') AS kind
              WHERE kind NOT IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup'))), false) AS dead
        FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          data->>'analyzer' IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')
          OR (jsonb_typeof(data->'analyzers') = 'array'
            AND data->'analyzers' ?| array['changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup'])
          OR (jsonb_typeof(data->'options') = 'object'
            AND data->'options' ?| array['changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup']));
      DELETE FROM config_history WHERE (type, id) IN (SELECT type, id FROM retired_config WHERE dead);
      DELETE FROM config_documents WHERE (type, id) IN (SELECT type, id FROM retired_config WHERE dead);
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM retired_config WHERE NOT dead);
      UPDATE config_documents SET
        data = (CASE WHEN jsonb_typeof(data->'analyzers') = 'array'
          THEN jsonb_set(data, '{analyzers}', COALESCE((
            SELECT jsonb_agg(kind ORDER BY ord)
            FROM jsonb_array_elements(data->'analyzers') WITH ORDINALITY AS item(kind, ord)
            WHERE kind #>> '{}' NOT IN ('changelog', 'quality', 'release-risk', 'fleet', 'delivery', 'port', 'warmup')), '[]'::jsonb))
          ELSE data END)
          #- '{options,changelog}' #- '{options,quality}' #- '{options,release-risk}' #- '{options,fleet}'
          #- '{options,delivery}' #- '{options,port}' #- '{options,warmup}',
        version = version + 1,
        updated_at = now(),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM retired_config WHERE NOT dead);
    `,
  },
  {
    version: 22,
    sql: `ALTER TABLE analyses ADD COLUMN metrics jsonb;`,
  },
  {
    version: 23,
    sql: `
      ALTER TABLE ai_usage ADD COLUMN interactive boolean NOT NULL DEFAULT false;
      ALTER TABLE ai_usage ADD COLUMN subject text;
      CREATE INDEX ai_usage_actor_at ON ai_usage (actor, at);
      CREATE INDEX jobs_analysis ON jobs (analysis_id) WHERE analysis_id IS NOT NULL;
    `,
  },
  {
    version: 24,
    sql: `
      CREATE TABLE guide_generated (
        scope text NOT NULL,
        section text NOT NULL,
        version integer NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (scope, section, version)
      );
      UPDATE guides SET data = jsonb_set(data, '{generated,version}', '0')
        WHERE jsonb_typeof(data->'generated') = 'object' AND NOT (data->'generated' ? 'version');
      UPDATE guides SET data = jsonb_set(data, '{proposal,version}', '0')
        WHERE jsonb_typeof(data->'proposal') = 'object' AND NOT (data->'proposal' ? 'version');
    `,
  },
  {
    version: 25,
    sql: `
      ALTER TABLE chat_threads ADD COLUMN context_repos jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE chat_messages ADD COLUMN refs jsonb NOT NULL DEFAULT '[]'::jsonb;
      CREATE TABLE chat_thread_mutes (
        thread_id text NOT NULL,
        user_id text NOT NULL,
        PRIMARY KEY (user_id, thread_id)
      );
    `,
  },
  {
    version: 26,
    sql: `
      ALTER TABLE users ADD COLUMN last_seen_at timestamptz;
      ALTER TABLE credentials ADD COLUMN last_used_at timestamptz;
    `,
  },
  {
    version: 27,
    sql: `
      CREATE TABLE slack_messages (
        channel text NOT NULL,
        ts text NOT NULL,
        repo text NOT NULL,
        merge_request integer NOT NULL,
        created_at text NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (channel, ts, repo, merge_request)
      );
      CREATE INDEX slack_messages_merge_request ON slack_messages (repo, merge_request);
      CREATE INDEX slack_messages_created ON slack_messages (created_at);
    `,
  },
  {
    version: 28,
    sql: `
      CREATE TABLE slack_replies (
        channel text NOT NULL,
        ts text NOT NULL,
        created_at text NOT NULL,
        data jsonb NOT NULL,
        PRIMARY KEY (channel, ts)
      );
      CREATE INDEX slack_replies_created ON slack_replies (created_at);
    `,
  },
  {
    version: 29,
    sql: `
      ALTER TABLE ai_usage RENAME COLUMN groups TO teams;
      ALTER INDEX ai_usage_groups RENAME TO ai_usage_teams;
      ALTER TABLE knowledge ADD COLUMN matches jsonb;
    `,
  },
  {
    version: 30,
    sql: `
      CREATE TABLE embeddings (
        subject text NOT NULL,
        model text NOT NULL,
        hash text NOT NULL,
        vector bytea NOT NULL,
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (subject, model)
      );
      CREATE INDEX embeddings_model ON embeddings (model, subject COLLATE "C");
    `,
  },
  {
    version: 31,
    sql: `
      DELETE FROM settings WHERE key = 'slack.reviews';
    `,
  },
  {
    version: 32,
    sql: `
      DROP TABLE audit_runs;
    `,
  },
  {
    version: 33,
    sql: `
      DROP TABLE knowledge_history;
      DROP TABLE knowledge;
      DROP TABLE guide_generated;
      DROP TABLE guide_history;
      DROP TABLE guides;
      DROP TABLE families;
      DROP TABLE embeddings;
      DROP TABLE learnings;

      CREATE TABLE rules (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        id text NOT NULL UNIQUE,
        title text NOT NULL,
        body text NOT NULL,
        description text,
        scope jsonb NOT NULL,
        files jsonb,
        agents jsonb,
        always_apply boolean,
        author text NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text,
        version integer NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', knowledge_fold(title)), 'A') ||
          setweight(to_tsvector('simple', knowledge_fold(coalesce(description, ''))), 'B') ||
          setweight(to_tsvector('simple', knowledge_fold(body)), 'C')
        ) STORED
      );
      CREATE INDEX rules_title ON rules (lower(title) COLLATE "C", id COLLATE "C");
      CREATE INDEX rules_search ON rules USING gin (search);

      CREATE TABLE rule_history (
        rule_id text NOT NULL REFERENCES rules (id) ON DELETE CASCADE,
        version integer NOT NULL,
        content jsonb NOT NULL,
        edited_by text NOT NULL,
        edited_at timestamptz NOT NULL,
        PRIMARY KEY (rule_id, version)
      );

      CREATE TABLE learnings (
        id text PRIMARY KEY,
        key text NOT NULL,
        text text NOT NULL,
        status text NOT NULL,
        origin text NOT NULL,
        created_at text NOT NULL,
        updated_at text NOT NULL,
        data jsonb NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', knowledge_fold(text)), 'A')
        ) STORED
      );
      CREATE INDEX learnings_key ON learnings (key);
      CREATE INDEX learnings_updated_at ON learnings (updated_at COLLATE "C" DESC, id COLLATE "C");
      CREATE INDEX learnings_status ON learnings (status, updated_at COLLATE "C" DESC);
      CREATE INDEX learnings_search ON learnings USING gin (search);
    `,
  },
  {
    version: 34,
    sql: `
      ALTER TABLE ai_usage ADD COLUMN merge_request integer;
      ALTER TABLE ai_usage ADD COLUMN phase text;
    `,
  },
  {
    version: 35,
    sql: `
      UPDATE ai_usage u SET merge_request = COALESCE(
        CASE WHEN j.options->>'mergeRequest' ~ '^[0-9]+$' THEN (j.options->>'mergeRequest')::integer END,
        CASE WHEN u.subject ~ '^MR ![0-9]+$' THEN substring(u.subject from '[0-9]+')::integer END
      )
      FROM jobs j
      WHERE j.id = u.job_id AND j.analyzer = 'review' AND u.merge_request IS NULL;

      UPDATE ai_usage u SET phase = CASE
        WHEN j.options->>'replyTo' IS NOT NULL OR j.options->>'replies' IS NOT NULL
          OR a.metrics->>'mode' = 'reply' THEN 'reply'
        WHEN u.merge_request IS NOT NULL AND EXISTS (
          SELECT 1 FROM analyses p
          WHERE p.kind = 'review' AND p.repo_forge = u.repo_forge AND p.repo_path = u.repo_path
            AND p.ref = '!' || u.merge_request AND p.created_at < u.at
            AND COALESCE(p.metrics->>'mode', '') <> 'reply'
        ) THEN 'update'
        ELSE 'initial'
      END
      FROM jobs j LEFT JOIN analyses a ON a.id = j.analysis_id
      WHERE j.id = u.job_id AND j.analyzer = 'review' AND u.phase IS NULL;
    `,
  },
  {
    version: 36,
    sql: `
      DROP TABLE agent_tasks;
      DROP TABLE agent_task_groups;
      DELETE FROM jobs WHERE analyzer IN ('write-task', 'propagate');
      DELETE FROM analyses WHERE kind IN ('write-task', 'propagate');
    `,
  },
  {
    version: 37,
    sql: `
      DELETE FROM jobs WHERE analyzer IN ('bundle', 'coverage', 'browserslist');
      DELETE FROM analyses WHERE kind IN ('bundle', 'coverage', 'browserslist');
      DELETE FROM settings
        WHERE key IN ('analyzers.bundle', 'analyzers.coverage', 'analyzers.browserslist');
    `,
  },
  {
    version: 38,
    sql: `
      DELETE FROM jobs WHERE analyzer = 'renovate' OR trigger = 'vuln-index';
      DELETE FROM analyses WHERE kind = 'renovate';
      DELETE FROM settings WHERE key IN ('analyzers.renovate', 'audit.fix', 'audit.upgrade');
      UPDATE settings SET value = value - 'fix' - 'upgrade'
        WHERE key = 'analyzers.audit' AND NOT secret AND jsonb_typeof(value) = 'object'
          AND (value ? 'fix' OR value ? 'upgrade');
      CREATE TEMP TABLE retired_analyzer_config ON COMMIT DROP AS
        SELECT type, id, COALESCE(
          data->>'analyzer' IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')
          OR (jsonb_typeof(data->'analyzers') = 'array'
            AND jsonb_array_length(data->'analyzers') > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(data->'analyzers') AS kind
              WHERE kind NOT IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate'))), false) AS dead
        FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          data->>'analyzer' IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')
          OR (jsonb_typeof(data->'analyzers') = 'array'
            AND data->'analyzers' ?| array['bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate'])
          OR (jsonb_typeof(data->'options') = 'object'
            AND data->'options' ?| array['bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate']));
      DELETE FROM config_history WHERE (type, id) IN (SELECT type, id FROM retired_analyzer_config WHERE dead);
      DELETE FROM config_documents WHERE (type, id) IN (SELECT type, id FROM retired_analyzer_config WHERE dead);
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM retired_analyzer_config WHERE NOT dead);
      UPDATE config_documents SET
        data = (CASE WHEN jsonb_typeof(data->'analyzers') = 'array'
          THEN jsonb_set(data, '{analyzers}', COALESCE((
            SELECT jsonb_agg(kind ORDER BY ord)
            FROM jsonb_array_elements(data->'analyzers') WITH ORDINALITY AS item(kind, ord)
            WHERE kind #>> '{}' NOT IN ('bundle', 'coverage', 'browserslist', 'write-task', 'propagate', 'renovate')), '[]'::jsonb))
          ELSE data END)
          #- '{options,bundle}' #- '{options,coverage}' #- '{options,browserslist}'
          #- '{options,write-task}' #- '{options,propagate}' #- '{options,renovate}',
        version = version + 1,
        updated_at = now(),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM retired_analyzer_config WHERE NOT dead);
      UPDATE users SET grants = COALESCE((
          SELECT jsonb_agg(jsonb_set(g, '{actions}', kept.a) ORDER BY ord)
          FROM jsonb_array_elements(users.grants) WITH ORDINALITY AS item(g, ord),
            LATERAL (SELECT COALESCE(jsonb_agg(x ORDER BY xo), '[]'::jsonb) AS a
              FROM jsonb_array_elements(g->'actions') WITH ORDINALITY AS act(x, xo)
              WHERE x <> '"tasks:run"'::jsonb) AS kept
          WHERE jsonb_array_length(kept.a) > 0), '[]'::jsonb)
        WHERE grants @> '[{"actions": ["tasks:run"]}]';
      UPDATE kv SET value = jsonb_set(value, '{principal,grants}', COALESCE((
          SELECT jsonb_agg(jsonb_set(g, '{actions}', kept.a) ORDER BY ord)
          FROM jsonb_array_elements(kv.value->'principal'->'grants') WITH ORDINALITY AS item(g, ord),
            LATERAL (SELECT COALESCE(jsonb_agg(x ORDER BY xo), '[]'::jsonb) AS a
              FROM jsonb_array_elements(g->'actions') WITH ORDINALITY AS act(x, xo)
              WHERE x <> '"tasks:run"'::jsonb) AS kept
          WHERE jsonb_array_length(kept.a) > 0), '[]'::jsonb))
        WHERE key LIKE 'mcp:token:%'
          AND value->'principal'->'grants' @> '[{"actions": ["tasks:run"]}]';
      UPDATE kv SET value = jsonb_set(value, '{scopes}', COALESCE((
          SELECT jsonb_agg(sc ORDER BY so) FROM jsonb_array_elements(kv.value->'scopes') WITH ORDINALITY AS scope(sc, so)
          WHERE sc <> '"tasks"'::jsonb), '[]'::jsonb))
        WHERE key LIKE 'mcp:token:%' AND value->'scopes' @> '["tasks"]';
      UPDATE kv SET value = (
          SELECT jsonb_agg(CASE WHEN t->'scopes' @> '["tasks"]'
            THEN jsonb_set(t, '{scopes}', COALESCE((
          SELECT jsonb_agg(sc ORDER BY so) FROM jsonb_array_elements(t->'scopes') WITH ORDINALITY AS scope(sc, so)
          WHERE sc <> '"tasks"'::jsonb), '[]'::jsonb))
            ELSE t END ORDER BY tord)
          FROM jsonb_array_elements(kv.value) WITH ORDINALITY AS token(t, tord))
        WHERE key LIKE 'mcp:tokens:%' AND jsonb_typeof(value) = 'array'
          AND value @> '[{"scopes": ["tasks"]}]';
    `,
  },
  {
    version: 39,
    sql: `
      DROP TABLE ci_jobs;
      DELETE FROM jobs WHERE analyzer IN ('testids', 'assets', 'ci-jobs');
      DELETE FROM analyses WHERE kind IN ('testids', 'assets', 'ci-jobs');
      DELETE FROM settings WHERE key IN (
        'analyzers.testids', 'analyzers.assets', 'analyzers.ci-jobs', 'assets.policy', 'releases.notify');
      UPDATE settings SET value = CASE jsonb_typeof(value #> '{includeChecks}')
          WHEN 'array' THEN jsonb_set(value, '{includeChecks}', COALESCE((
            SELECT jsonb_agg(c ORDER BY co) FROM jsonb_array_elements(value #> '{includeChecks}') WITH ORDINALITY AS chk(c, co)
            WHERE c <> '"testids"'::jsonb), '[]'::jsonb))
          WHEN 'string' THEN jsonb_set(value, '{includeChecks}', to_jsonb(btrim(replace(',' || replace(value #>> '{includeChecks}', ' ', '') || ',', ',testids,', ','), ',')))
          ELSE value END
        WHERE key = 'analyzers.review' AND NOT secret
          AND jsonb_typeof(value->'includeChecks') IN ('array', 'string');
      UPDATE jobs SET options = CASE jsonb_typeof(options #> '{includeChecks}')
          WHEN 'array' THEN jsonb_set(options, '{includeChecks}', COALESCE((
            SELECT jsonb_agg(c ORDER BY co) FROM jsonb_array_elements(options #> '{includeChecks}') WITH ORDINALITY AS chk(c, co)
            WHERE c <> '"testids"'::jsonb), '[]'::jsonb))
          WHEN 'string' THEN jsonb_set(options, '{includeChecks}', to_jsonb(btrim(replace(',' || replace(options #>> '{includeChecks}', ' ', '') || ',', ',testids,', ','), ',')))
          ELSE options END
        WHERE analyzer = 'review' AND jsonb_typeof(options->'includeChecks') IN ('array', 'string');
      UPDATE settings SET value = value - 'acceptance' - 'changelogFile' - 'mergeRequest' - 'gates'
        WHERE key = 'releases' AND NOT secret AND jsonb_typeof(value) = 'object';
      UPDATE settings SET value = jsonb_set(value, '{deploy,environments}', COALESCE((
          SELECT jsonb_agg(CASE WHEN jsonb_typeof(e) = 'object' THEN e - 'after' - 'confirm' ELSE e END ORDER BY eo)
          FROM jsonb_array_elements(settings.value #> '{deploy,environments}') WITH ORDINALITY AS env(e, eo)), '[]'::jsonb))
        WHERE key = 'releases' AND NOT secret
          AND jsonb_typeof(value #> '{deploy,environments}') = 'array';
      UPDATE settings SET value = (
          SELECT jsonb_agg(CASE WHEN jsonb_typeof(p->'actions') = 'array'
            THEN jsonb_set(p, '{actions}', COALESCE((
              SELECT jsonb_agg(a ORDER BY ao) FROM jsonb_array_elements(p->'actions') WITH ORDINALITY AS act(a, ao)
              WHERE a->>'type' IS DISTINCT FROM 'merge'), '[]'::jsonb))
            ELSE p END ORDER BY po)
          FROM jsonb_array_elements(settings.value) WITH ORDINALITY AS pol(p, po))
        WHERE key = 'mergeRequests.policies' AND NOT secret AND jsonb_typeof(value) = 'array'
          AND value @> '[{"actions": [{"type": "merge"}]}]';
      DELETE FROM kv WHERE key LIKE 'release:acceptance:%' OR key LIKE 'release:edits:%'
        OR key LIKE 'release:history:%' OR key LIKE 'release:dismissal:%'
        OR key LIKE 'release:confirm:%' OR key LIKE 'chat:live-deploys:%';
      UPDATE kv SET value = jsonb_set(value, '{principal,grants}', COALESCE((
          SELECT jsonb_agg(jsonb_set(g, '{actions}', kept.a) ORDER BY ord)
          FROM jsonb_array_elements(kv.value->'principal'->'grants') WITH ORDINALITY AS item(g, ord),
            LATERAL (SELECT COALESCE(jsonb_agg(x ORDER BY xo), '[]'::jsonb) AS a
              FROM jsonb_array_elements(g->'actions') WITH ORDINALITY AS act(x, xo)
              WHERE x <> '"releases:run"'::jsonb) AS kept
          WHERE jsonb_array_length(kept.a) > 0), '[]'::jsonb))
        WHERE key LIKE 'mcp:token:%' AND jsonb_typeof(value->'principal'->'grants') = 'array'
          AND value->'principal'->'grants' @> '[{"actions": ["releases:run"]}]';
      UPDATE kv SET value = (value - 'scopes') #- '{toolsets,assets}'
        WHERE key LIKE 'mcp:token:%' AND jsonb_typeof(value) = 'object'
          AND (value ? 'scopes' OR value #> '{toolsets,assets}' IS NOT NULL);
      UPDATE kv SET value = (
          SELECT jsonb_agg(CASE WHEN jsonb_typeof(t) = 'object' THEN (t - 'scopes') #- '{toolsets,assets}' ELSE t END ORDER BY tord)
          FROM jsonb_array_elements(kv.value) WITH ORDINALITY AS token(t, tord))
        WHERE key LIKE 'mcp:tokens:%' AND jsonb_typeof(value) = 'array' AND jsonb_array_length(value) > 0;
      CREATE TEMP TABLE retired_stage5_config ON COMMIT DROP AS
        SELECT type, id, COALESCE(
          data->>'analyzer' IN ('testids', 'assets', 'ci-jobs')
          OR (jsonb_typeof(data->'analyzers') = 'array'
            AND jsonb_array_length(data->'analyzers') > 0
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(data->'analyzers') AS kind
              WHERE kind NOT IN ('testids', 'assets', 'ci-jobs'))), false) AS dead
        FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND (
          data->>'analyzer' IN ('testids', 'assets', 'ci-jobs')
          OR (jsonb_typeof(data->'analyzers') = 'array' AND data->'analyzers' ?| array['testids', 'assets', 'ci-jobs'])
          OR (jsonb_typeof(data->'options') = 'object' AND data->'options' ?| array['testids', 'assets', 'ci-jobs'])
          OR position('testids' in COALESCE(data #>> '{options,review,includeChecks}', '')) > 0);
      DELETE FROM config_history WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config WHERE dead);
      DELETE FROM config_documents WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config WHERE dead);
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config WHERE NOT dead);
      UPDATE config_documents SET
        data = (CASE WHEN jsonb_typeof(data->'analyzers') = 'array'
          THEN jsonb_set(data, '{analyzers}', COALESCE((
            SELECT jsonb_agg(kind ORDER BY ord)
            FROM jsonb_array_elements(data->'analyzers') WITH ORDINALITY AS item(kind, ord)
            WHERE kind #>> '{}' NOT IN ('testids', 'assets', 'ci-jobs')), '[]'::jsonb))
          ELSE data END)
          #- '{options,testids}' #- '{options,assets}' #- '{options,ci-jobs}',
        version = version + 1,
        updated_at = now(),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config WHERE NOT dead);
      UPDATE config_documents SET data = CASE jsonb_typeof(data #> '{options,review,includeChecks}')
          WHEN 'array' THEN jsonb_set(data, '{options,review,includeChecks}', COALESCE((
            SELECT jsonb_agg(c ORDER BY co) FROM jsonb_array_elements(data #> '{options,review,includeChecks}') WITH ORDINALITY AS chk(c, co)
            WHERE c <> '"testids"'::jsonb), '[]'::jsonb))
          WHEN 'string' THEN jsonb_set(data, '{options,review,includeChecks}', to_jsonb(btrim(replace(',' || replace(data #>> '{options,review,includeChecks}', ' ', '') || ',', ',testids,', ','), ',')))
          ELSE data END
        WHERE (type, id) IN (SELECT type, id FROM retired_stage5_config WHERE NOT dead);
    `,
  },
  {
    version: 40,
    sql: `
      DROP TABLE IF EXISTS passkeys;
      DROP TABLE IF EXISTS external_accounts;
      DELETE FROM link_tokens WHERE purpose <> 'login';
      DELETE FROM identities WHERE provider <> 'gitlab';
      ALTER TABLE identities ADD COLUMN username text, ADD COLUMN avatar_url text,
        ADD COLUMN updated_at timestamptz;
      CREATE INDEX identities_username ON identities (provider, lower(username));
      CREATE TABLE repo_access (
        user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        forge text NOT NULL,
        path text NOT NULL,
        level integer NOT NULL,
        source text NOT NULL,
        synced_at timestamptz NOT NULL,
        PRIMARY KEY (user_id, forge, path)
      );
      CREATE INDEX repo_access_repo ON repo_access (forge, path);
    `,
  },
  {
    version: 41,
    sql: `
      CREATE TABLE forge_activity (
        forge text NOT NULL,
        repo_path text NOT NULL,
        user_id text NOT NULL,
        username text NOT NULL,
        day text NOT NULL,
        commits integer NOT NULL,
        merge_requests integer NOT NULL,
        reviews integer NOT NULL,
        comments integer NOT NULL,
        last_at timestamptz NOT NULL,
        PRIMARY KEY (forge, repo_path, day, user_id)
      );
      CREATE INDEX forge_activity_user ON forge_activity (forge, user_id, day);
      CREATE INDEX forge_activity_day ON forge_activity (day);
    `,
  },
  {
    version: 42,
    sql: `
      CREATE TEMP TABLE team_owns ON COMMIT DROP AS
        SELECT d.id AS team, o.pattern, o.ord
        FROM config_documents d,
          jsonb_array_elements_text(CASE WHEN jsonb_typeof(d.data->'owns') = 'array'
            THEN d.data->'owns' ELSE '[]'::jsonb END) WITH ORDINALITY AS o(pattern, ord)
        WHERE d.type = 'team';
      CREATE TEMP TABLE team_fleet ON COMMIT DROP AS
        SELECT DISTINCT team, pattern FROM (
          SELECT team, pattern FROM team_owns
          UNION ALL SELECT d.id, c.pattern FROM config_documents d,
            jsonb_array_elements_text(CASE WHEN jsonb_typeof(d.data->'consumes') = 'array'
              THEN d.data->'consumes' ELSE '[]'::jsonb END) AS c(pattern)
          WHERE d.type = 'team') f;
      CREATE FUNCTION pg_temp.without_teams(scope jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
        SELECT CASE WHEN jsonb_typeof(scope) = 'object' AND scope ? 'teams'
          THEN jsonb_set(scope - 'teams', '{repos}', COALESCE((
            SELECT jsonb_agg(to_jsonb(p) ORDER BY o) FROM (
              SELECT p, min(o) AS o FROM (
                SELECT r.p, r.o FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(scope->'repos') = 'array'
                  THEN scope->'repos' ELSE '[]'::jsonb END) WITH ORDINALITY AS r(p, o)
                UNION ALL SELECT tw.pattern, 1000000 * t.o + tw.ord
                  FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(scope->'teams') = 'array'
                    THEN scope->'teams' ELSE '[]'::jsonb END) WITH ORDINALITY AS t(team, o)
                  JOIN team_owns tw ON tw.team = t.team) x
              GROUP BY p) y), '[]'::jsonb))
          ELSE scope END
      $fn$;
      CREATE FUNCTION pg_temp.empty_scope(scope jsonb) RETURNS boolean LANGUAGE sql AS $fn$
        SELECT NOT COALESCE((scope->>'all')::boolean, false)
          AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(scope->'repos') = 'array'
            THEN scope->'repos' END), 0) = 0
      $fn$;
      CREATE FUNCTION pg_temp.grants_without_teams(grants jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
        SELECT COALESCE(jsonb_agg(converted ORDER BY ord), '[]'::jsonb) FROM (
          SELECT jsonb_set(g, '{scope}', pg_temp.without_teams(g->'scope')) AS converted, ord
          FROM jsonb_array_elements(grants) WITH ORDINALITY AS item(g, ord)) c
        WHERE NOT pg_temp.empty_scope(converted->'scope')
      $fn$;
      CREATE FUNCTION pg_temp.teams_cover_nothing(target jsonb) RETURNS boolean LANGUAGE sql AS $fn$
        SELECT COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(target->'teams') = 'array'
            THEN target->'teams' END), 0) > 0
          AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(target->'repos') = 'array'
            THEN target->'repos' END), 0) = 0
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(target->'teams') = 'array'
            THEN target->'teams' ELSE '[]'::jsonb END) t(team)
            JOIN team_owns o ON o.team = t.team)
      $fn$;
      CREATE FUNCTION pg_temp.has_team_scope(item jsonb) RETURNS boolean LANGUAGE sql AS $fn$
        SELECT COALESCE(jsonb_typeof(item) = 'object' AND jsonb_typeof(item->'scope') = 'object'
          AND item->'scope' ? 'teams', false)
      $fn$;
      CREATE FUNCTION pg_temp.has_team_grant(grants jsonb) RETURNS boolean LANGUAGE sql AS $fn$
        SELECT jsonb_typeof(grants) = 'array' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(grants) g
          WHERE jsonb_typeof(g->'scope') = 'object' AND g->'scope' ? 'teams')
      $fn$;

      INSERT INTO kv (key, value, expires_at)
        SELECT 'conversion:teams-removed',
          jsonb_build_object('removedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'teams', jsonb_object_agg(id, data)), NULL
        FROM config_documents WHERE type = 'team' HAVING count(*) > 0
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = NULL;

      CREATE TEMP TABLE fleet_add ON COMMIT DROP AS
        SELECT DISTINCT d.id AS forge,
          CASE WHEN position(':' in f.pattern) > 1 THEN substr(f.pattern, position(':' in f.pattern) + 1)
            ELSE f.pattern END AS glob
        FROM config_documents d, team_fleet f
        WHERE d.type = 'forge' AND (position(':' in f.pattern) <= 1
          OR substr(f.pattern, 1, position(':' in f.pattern) - 1) = d.id);
      DELETE FROM fleet_add a USING config_documents d
        WHERE d.type = 'forge' AND d.id = a.forge AND jsonb_typeof(d.data->'include') = 'array'
          AND d.data->'include' ? a.glob;
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE type = 'forge' AND id IN (SELECT forge FROM fleet_add);
      UPDATE config_documents d SET
        data = jsonb_set(d.data, '{include}',
          (CASE WHEN jsonb_typeof(d.data->'include') = 'array' THEN d.data->'include' ELSE '[]'::jsonb END)
          || (SELECT jsonb_agg(to_jsonb(a.glob) ORDER BY a.glob) FROM fleet_add a WHERE a.forge = d.id)),
        version = d.version + 1,
        updated_at = now(),
        updated_by = 'system'
        WHERE d.type = 'forge' AND d.id IN (SELECT forge FROM fleet_add);

      CREATE TEMP TABLE team_targets ON COMMIT DROP AS
        SELECT type, id FROM config_documents
        WHERE type IN ('schedule', 'trigger') AND jsonb_typeof(data) = 'object' AND data ? 'teams';
      INSERT INTO config_history (type, id, version, data, updated_at, updated_by)
        SELECT type, id, version, data, updated_at, updated_by FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM team_targets);
      DELETE FROM config_documents
        WHERE (type, id) IN (SELECT type, id FROM team_targets) AND pg_temp.teams_cover_nothing(data);
      DELETE FROM config_history
        WHERE (type, id) IN (SELECT type, id FROM team_targets)
          AND (type, id) NOT IN (SELECT type, id FROM config_documents);
      UPDATE config_documents SET
        data = CASE WHEN COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(data->'teams') = 'array'
            THEN data->'teams' END), 0) = 0
          THEN data - 'teams' ELSE pg_temp.without_teams(data) END,
        version = version + 1,
        updated_at = now(),
        updated_by = 'system'
        WHERE (type, id) IN (SELECT type, id FROM team_targets);

      CREATE TEMP TABLE team_settings ON COMMIT DROP AS
        SELECT id FROM settings WHERE jsonb_typeof(scope) = 'object' AND scope ? 'teams';
      UPDATE settings SET scope = pg_temp.without_teams(scope)
        WHERE id IN (SELECT id FROM team_settings);
      DELETE FROM settings WHERE id IN (SELECT id FROM team_settings) AND pg_temp.empty_scope(scope);
      DELETE FROM settings s USING settings o
        WHERE o.key = s.key AND o.id <> s.id
          AND (o.scope->'all') IS NOT DISTINCT FROM (s.scope->'all')
          AND COALESCE(o.scope->'repos', '[]'::jsonb) = COALESCE(s.scope->'repos', '[]'::jsonb)
          AND (o.updated_at > s.updated_at OR (o.updated_at = s.updated_at AND o.seq > s.seq));
      UPDATE users SET grants = pg_temp.grants_without_teams(grants)
        WHERE pg_temp.has_team_grant(grants);
      UPDATE credentials SET scope = pg_temp.without_teams(scope)
        WHERE jsonb_typeof(scope) = 'object' AND scope ? 'teams';
      UPDATE kv SET value = jsonb_set(value, '{principal,grants}',
          pg_temp.grants_without_teams(value->'principal'->'grants'))
        WHERE key LIKE 'mcp:token:%' AND pg_temp.has_team_grant(value->'principal'->'grants');

      UPDATE settings SET value = (
          SELECT jsonb_agg(CASE WHEN jsonb_typeof(tr->'sources') = 'array'
            THEN jsonb_set(tr, '{sources}', (
              SELECT COALESCE(jsonb_agg(pg_temp.without_teams(src) ORDER BY so), '[]'::jsonb)
              FROM jsonb_array_elements(tr->'sources') WITH ORDINALITY AS source(src, so)
              WHERE NOT pg_temp.teams_cover_nothing(src)))
            ELSE tr END ORDER BY tro)
          FROM jsonb_array_elements(settings.value) WITH ORDINALITY AS tracker(tr, tro))
        WHERE key = 'trackers' AND NOT secret AND jsonb_typeof(value) = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(settings.value) tr,
            jsonb_array_elements(CASE WHEN jsonb_typeof(tr->'sources') = 'array'
              THEN tr->'sources' ELSE '[]'::jsonb END) src
            WHERE jsonb_typeof(src) = 'object' AND src ? 'teams');

      UPDATE settings SET value = (
          SELECT COALESCE(jsonb_agg(CASE WHEN pg_temp.has_team_scope(p)
            THEN jsonb_set(p, '{scope}', pg_temp.without_teams(p->'scope')) ELSE p END ORDER BY po),
            '[]'::jsonb)
          FROM jsonb_array_elements(settings.value) WITH ORDINALITY AS policy(p, po)
          WHERE NOT (pg_temp.has_team_scope(p)
            AND pg_temp.empty_scope(pg_temp.without_teams(p->'scope'))))
        WHERE key = 'mergeRequests.policies' AND NOT secret AND jsonb_typeof(value) = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(settings.value) p
            WHERE pg_temp.has_team_scope(p));

      UPDATE settings SET key = 'access.catalogReach' WHERE key = 'access.crossTeam';

      UPDATE kv SET value = value - 'homeTeams'
        WHERE key LIKE 'prefs:%' AND jsonb_typeof(value) = 'object' AND value ? 'homeTeams';
      DELETE FROM kv WHERE key LIKE 'prefs:%' AND value = '{}'::jsonb;

      UPDATE chat_threads SET archived = true,
          data = jsonb_set(data - 'group', '{archived}', 'true'::jsonb)
        WHERE data ? 'group';

      DELETE FROM jobs WHERE group_name IS NOT NULL
        OR (analyzer IN ('stack', 'tracker') AND repo_path <> '*');
      DELETE FROM analyses WHERE kind IN ('stack', 'tracker') AND repo_path <> '*';
      ALTER TABLE jobs DROP COLUMN group_name;
      DROP INDEX IF EXISTS ai_usage_teams;
      ALTER TABLE ai_usage DROP COLUMN teams;

      DELETE FROM config_history WHERE type = 'team';
      DELETE FROM config_documents WHERE type = 'team';
      DROP FUNCTION pg_temp.has_team_grant(jsonb);
      DROP FUNCTION pg_temp.has_team_scope(jsonb);
      DROP FUNCTION pg_temp.teams_cover_nothing(jsonb);
      DROP FUNCTION pg_temp.grants_without_teams(jsonb);
      DROP FUNCTION pg_temp.empty_scope(jsonb);
      DROP FUNCTION pg_temp.without_teams(jsonb);
    `,
  },
  {
    version: 43,
    sql: `
      DROP TABLE IF EXISTS rule_history CASCADE;
      DROP TABLE IF EXISTS rules CASCADE;
      DROP TABLE IF EXISTS learnings CASCADE;
      ALTER TABLE learning_claims RENAME TO review_claims;
      CREATE TABLE review_files (
        repo text PRIMARY KEY,
        text text NOT NULL DEFAULT '',
        use_virtual boolean NOT NULL DEFAULT false,
        version integer NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text NOT NULL
      );
      CREATE TABLE review_file_history (
        repo text NOT NULL,
        version integer NOT NULL,
        text text NOT NULL,
        use_virtual boolean NOT NULL,
        author text NOT NULL,
        at timestamptz NOT NULL,
        note text,
        PRIMARY KEY (repo, version)
      );
      CREATE TABLE review_links (
        id text PRIMARY KEY,
        repo text NOT NULL,
        source_repo text NOT NULL,
        source_kind text NOT NULL CHECK (source_kind IN ('file', 'virtual')),
        source_path text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL,
        created_by text NOT NULL,
        UNIQUE (repo, source_repo, source_kind, source_path)
      );
      CREATE INDEX review_links_source ON review_links (source_repo, source_kind, source_path);
      CREATE TABLE review_proposals (
        id text PRIMARY KEY,
        repo text NOT NULL,
        key text NOT NULL,
        status text NOT NULL,
        origin text NOT NULL,
        text text NOT NULL,
        count integer NOT NULL DEFAULT 1,
        created_at text NOT NULL,
        updated_at text NOT NULL,
        data jsonb NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE INDEX review_proposals_repo ON review_proposals (repo, status, updated_at COLLATE "C");
      DELETE FROM settings WHERE key IN (
        'learnings.approvalDelayDays', 'learnings.expiryDays', 'repo.tests', 'commits.conventions');
      DELETE FROM kv WHERE key LIKE 'rules:repo-files:%';

      CREATE FUNCTION pg_temp.grants_without_knowledge(grants jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
        SELECT COALESCE(jsonb_agg(jsonb_set(g, '{actions}', kept.a) ORDER BY ord), '[]'::jsonb)
        FROM jsonb_array_elements(grants) WITH ORDINALITY AS item(g, ord),
          LATERAL (SELECT COALESCE(jsonb_agg(x ORDER BY xo), '[]'::jsonb) AS a
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(g->'actions') = 'array'
              THEN g->'actions' ELSE '[]'::jsonb END) WITH ORDINALITY AS act(x, xo)
            WHERE x #>> '{}' NOT IN ('knowledge:read', 'knowledge:write')) AS kept
        WHERE jsonb_array_length(kept.a) > 0
      $fn$;
      CREATE FUNCTION pg_temp.has_knowledge_grant(grants jsonb) RETURNS boolean LANGUAGE sql AS $fn$
        SELECT jsonb_typeof(grants) = 'array'
          AND (grants @> '[{"actions": ["knowledge:read"]}]' OR grants @> '[{"actions": ["knowledge:write"]}]')
      $fn$;
      CREATE FUNCTION pg_temp.renamed_toolsets(token jsonb) RETURNS jsonb LANGUAGE sql AS $fn$
        SELECT CASE WHEN jsonb_typeof(token->'toolsets') = 'object'
          THEN (CASE WHEN token->'toolsets' ? 'rules'
              THEN jsonb_set(token, '{toolsets,commits}', token #> '{toolsets,rules}') ELSE token END)
            #- '{toolsets,rules}' #- '{toolsets,knowledge}'
          ELSE token END
      $fn$;
      UPDATE users SET grants = pg_temp.grants_without_knowledge(grants)
        WHERE pg_temp.has_knowledge_grant(grants);
      UPDATE kv SET value = jsonb_set(value, '{principal,grants}',
          pg_temp.grants_without_knowledge(value->'principal'->'grants'))
        WHERE key LIKE 'mcp:token:%' AND pg_temp.has_knowledge_grant(value->'principal'->'grants');
      UPDATE kv SET value = pg_temp.renamed_toolsets(value)
        WHERE key LIKE 'mcp:token:%' AND jsonb_typeof(value->'toolsets') = 'object'
          AND (value->'toolsets' ? 'rules' OR value->'toolsets' ? 'knowledge');
      UPDATE kv SET value = (
          SELECT jsonb_agg(pg_temp.renamed_toolsets(t) ORDER BY tord)
          FROM jsonb_array_elements(kv.value) WITH ORDINALITY AS token(t, tord))
        WHERE key LIKE 'mcp:tokens:%' AND jsonb_typeof(value) = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(kv.value) t
            WHERE jsonb_typeof(t->'toolsets') = 'object'
              AND (t->'toolsets' ? 'rules' OR t->'toolsets' ? 'knowledge'));
      DROP FUNCTION pg_temp.renamed_toolsets(jsonb);
      DROP FUNCTION pg_temp.has_knowledge_grant(jsonb);
      DROP FUNCTION pg_temp.grants_without_knowledge(jsonb);
    `,
  },
  {
    version: 44,
    sql: `
      CREATE TABLE review_gates (
        forge text NOT NULL,
        repo text NOT NULL,
        merge_request integer NOT NULL,
        level text NOT NULL,
        note_id text,
        opted_out_at timestamptz,
        requested_at timestamptz,
        requested_by text,
        requested_via text,
        requested_head text,
        requests integer NOT NULL DEFAULT 0,
        requests_since timestamptz,
        closed_at timestamptz,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (forge, repo, merge_request)
      );
      CREATE INDEX review_gates_closed ON review_gates (closed_at) WHERE closed_at IS NOT NULL;
      UPDATE settings SET key = 'mergeRequests.review',
          value = CASE
            WHEN jsonb_typeof(value) = 'object' AND value -> 'enabled' = 'false'::jsonb
              AND jsonb_typeof(value -> 'reason') = 'string'
              THEN jsonb_build_object('mode', 'silent', 'reason', value -> 'reason')
            WHEN jsonb_typeof(value) = 'object' AND value -> 'enabled' = 'false'::jsonb
              THEN jsonb_build_object('mode', 'silent')
            ELSE jsonb_build_object('mode', 'automatic')
          END
        WHERE key = 'mergeRequests.comments' AND NOT secret;
    `,
  },
  { version: 45, sql: 'ALTER TABLE jobs ADD COLUMN progress jsonb' },
  {
    version: 46,
    sql: `
      UPDATE kv SET value = value - 'toolsets'
        WHERE key LIKE 'mcp:token:%' AND value -> 'toolsets' IS NOT NULL;
      UPDATE kv SET value = (
          SELECT jsonb_agg(t - 'toolsets' ORDER BY ord)
          FROM jsonb_array_elements(kv.value) WITH ORDINALITY AS e(t, ord))
        WHERE key LIKE 'mcp:tokens:%' AND jsonb_typeof(value) = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(kv.value) t WHERE t -> 'toolsets' IS NOT NULL);
    `,
  },
  {
    version: 47,
    sql: `
      CREATE TABLE approval_files (
        repo text PRIMARY KEY,
        text text NOT NULL,
        version integer NOT NULL,
        updated_at timestamptz NOT NULL,
        updated_by text NOT NULL
      );
      CREATE TABLE approval_file_history (
        repo text NOT NULL,
        version integer NOT NULL,
        text text NOT NULL,
        author text NOT NULL,
        at timestamptz NOT NULL,
        note text,
        PRIMARY KEY (repo, version)
      );
      CREATE TABLE approval_decisions (
        id text PRIMARY KEY,
        repo text NOT NULL,
        merge_request integer NOT NULL,
        at timestamptz NOT NULL,
        data jsonb NOT NULL
      );
      CREATE INDEX approval_decisions_repo_at ON approval_decisions (repo, at);
    `,
  },
  {
    version: 48,
    sql: `
      DROP TABLE chat_thread_mutes;
      DROP TABLE chat_thread_reads;
      DROP TABLE chat_messages;
      DROP TABLE chat_threads;
    `,
  },
  {
    version: 49,
    sql: `
      ALTER TABLE users ADD COLUMN legacy boolean NOT NULL DEFAULT false;
      UPDATE users SET legacy = true
        WHERE id NOT IN (SELECT user_id FROM identities)
          AND id IN (
            SELECT target_id FROM audit_events
            WHERE target_type = 'user' AND target_id IS NOT NULL
              AND (action IN ('passkey.registered', 'user.recovered', 'user.signed_up', 'identity.linked', 'account.linked')
                OR (action = 'user.login'
                  AND coalesce(event -> 'details' ->> 'method', '') NOT IN ('link', 'login'))));
    `,
  },
  {
    version: 50,
    sql: `
      ALTER TABLE review_files ADD COLUMN kind text NOT NULL DEFAULT 'virtual';
      ALTER TABLE review_file_history ADD COLUMN kind text NOT NULL DEFAULT 'virtual';
      UPDATE review_gates SET level = 'no-offer' WHERE level = 'silent';
      CREATE INDEX review_links_source_repo ON review_links (source_repo);
    `,
  },
  {
    version: 51,
    sql: `
      CREATE TABLE jira_qa_boards (
        credential_id text NOT NULL,
        board_id integer NOT NULL,
        name text NOT NULL,
        type text NOT NULL,
        project_key text,
        project_name text,
        url text,
        enabled boolean NOT NULL DEFAULT false,
        activated_at timestamptz,
        testing_statuses jsonb NOT NULL DEFAULT '[]'::jsonb,
        language text,
        keep_english_terms boolean,
        on_no_changes text NOT NULL DEFAULT 'skip',
        read_qa_comments boolean NOT NULL DEFAULT true,
        instructions text,
        columns_json jsonb,
        cursor_at timestamptz,
        last_error text,
        updated_at timestamptz NOT NULL,
        updated_by text,
        PRIMARY KEY (credential_id, board_id)
      );

      CREATE TABLE jira_qa_rounds (
        credential_id text NOT NULL,
        issue_key text NOT NULL,
        round integer NOT NULL,
        board_id integer,
        transition_id text NOT NULL,
        status text NOT NULL,
        comment_id text NOT NULL,
        comment_url text,
        snapshots jsonb NOT NULL,
        summary jsonb NOT NULL,
        model text,
        cost_usd double precision,
        created_at timestamptz NOT NULL,
        PRIMARY KEY (credential_id, issue_key, round),
        UNIQUE (credential_id, issue_key, transition_id)
      );

      CREATE TABLE jira_qa_deliveries (
        id text PRIMARY KEY,
        credential_id text NOT NULL,
        board_id integer NOT NULL,
        issue_key text NOT NULL,
        issue_title text,
        issue_url text,
        transition_id text NOT NULL,
        transition_status text NOT NULL,
        transition_at timestamptz NOT NULL,
        via text NOT NULL,
        status text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        run_after timestamptz NOT NULL,
        claimed_by text,
        lease_until timestamptz,
        round integer,
        repos jsonb NOT NULL DEFAULT '[]'::jsonb,
        comment_id text,
        comment_url text,
        skip_reason text,
        error text,
        model text,
        cost_usd double precision,
        created_at timestamptz NOT NULL,
        finished_at timestamptz,
        UNIQUE (credential_id, issue_key, transition_id)
      );
      CREATE INDEX jira_qa_deliveries_due ON jira_qa_deliveries (status, run_after);
      CREATE INDEX jira_qa_deliveries_board ON jira_qa_deliveries (credential_id, board_id, created_at DESC);
      CREATE INDEX jira_qa_deliveries_created ON jira_qa_deliveries (created_at DESC);
    `,
  },
  {
    version: 52,
    sql: `
      CREATE TABLE slack_ops_channels (
        channel_id text PRIMARY KEY,
        name text NOT NULL,
        is_private boolean NOT NULL DEFAULT false,
        is_member boolean NOT NULL DEFAULT false,
        enabled boolean NOT NULL DEFAULT false,
        scope jsonb NOT NULL,
        trigger_mode text NOT NULL DEFAULT 'smart',
        allow_channel_members boolean NOT NULL DEFAULT false,
        playbook text NOT NULL DEFAULT '',
        notable_job_patterns jsonb NOT NULL DEFAULT '[]'::jsonb,
        language text,
        updated_at timestamptz NOT NULL,
        updated_by text
      );
      CREATE TABLE slack_ops_threads (
        id text PRIMARY KEY,
        channel_id text NOT NULL,
        thread_ts text NOT NULL,
        started_by_slack_id text,
        started_by_name text,
        repos jsonb NOT NULL DEFAULT '[]'::jsonb,
        state jsonb NOT NULL DEFAULT '{}'::jsonb,
        last_message_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL,
        UNIQUE (channel_id, thread_ts)
      );
      CREATE TABLE slack_ops_watchers (
        id text PRIMARY KEY,
        channel_id text NOT NULL,
        thread_ts text NOT NULL,
        status text NOT NULL,
        kind text NOT NULL,
        repo text NOT NULL,
        target jsonb NOT NULL,
        status_message_ts text,
        created_by text,
        error text,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        finished_at timestamptz
      );
      CREATE INDEX slack_ops_watchers_status ON slack_ops_watchers (status, updated_at DESC);
      CREATE INDEX slack_ops_watchers_repo ON slack_ops_watchers (repo, status);
      CREATE TABLE slack_ops_memories (
        id text PRIMARY KEY,
        channel_id text,
        repo text,
        kind text NOT NULL,
        key text NOT NULL,
        value text NOT NULL,
        source text NOT NULL DEFAULT 'manual',
        thread_ts text,
        created_by text,
        updated_at timestamptz NOT NULL
      );
      CREATE INDEX slack_ops_memories_channel ON slack_ops_memories (channel_id, kind);
      CREATE TABLE slack_ops_runs (
        id text PRIMARY KEY,
        channel_id text NOT NULL,
        thread_ts text NOT NULL,
        actor_name text NOT NULL,
        trigger_text text NOT NULL,
        outcome text NOT NULL,
        actions jsonb NOT NULL DEFAULT '[]'::jsonb,
        transcript jsonb NOT NULL DEFAULT '[]'::jsonb,
        model text,
        cost_usd double precision,
        created_at timestamptz NOT NULL
      );
      CREATE INDEX slack_ops_runs_created ON slack_ops_runs (created_at DESC);
    `,
  },
  {
    version: 53,
    sql: `
      CREATE TABLE atlassian_jira_issues (
        issue_key text PRIMARY KEY,
        project_key text NOT NULL,
        project_name text,
        issue_type text,
        status text,
        status_category text,
        priority text,
        summary text NOT NULL,
        meta_text text NOT NULL DEFAULT '',
        body_text text NOT NULL DEFAULT '',
        assignee_id text,
        assignee_email text,
        assignee_name text,
        reporter_id text,
        reporter_email text,
        reporter_name text,
        labels jsonb NOT NULL DEFAULT '[]'::jsonb,
        components jsonb NOT NULL DEFAULT '[]'::jsonb,
        fix_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
        parent_key text,
        parent_title text,
        linked_keys jsonb NOT NULL DEFAULT '[]'::jsonb,
        custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
        url text NOT NULL,
        embedding bytea,
        issue_updated_at timestamptz,
        indexed_at timestamptz NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', knowledge_fold(issue_key || ' ' || summary)), 'A') ||
          setweight(to_tsvector('simple', knowledge_fold(meta_text)), 'B') ||
          setweight(to_tsvector('simple', knowledge_fold(body_text)), 'C')
        ) STORED
      );
      CREATE INDEX atlassian_jira_issues_search ON atlassian_jira_issues USING gin (search);
      CREATE INDEX atlassian_jira_issues_project ON atlassian_jira_issues (project_key, status_category, issue_updated_at DESC);
      CREATE INDEX atlassian_jira_issues_assignee_email ON atlassian_jira_issues (lower(assignee_email));
      CREATE INDEX atlassian_jira_issues_reporter_email ON atlassian_jira_issues (lower(reporter_email));
      CREATE INDEX atlassian_jira_issues_assignee_id ON atlassian_jira_issues (assignee_id);
      CREATE INDEX atlassian_jira_issues_reporter_id ON atlassian_jira_issues (reporter_id);

      CREATE TABLE atlassian_confluence_pages (
        page_id text PRIMARY KEY,
        space_key text NOT NULL,
        space_name text,
        title text NOT NULL,
        meta_text text NOT NULL DEFAULT '',
        body_text text NOT NULL DEFAULT '',
        version_number integer NOT NULL,
        is_restricted boolean NOT NULL DEFAULT false,
        indexed_by text NOT NULL DEFAULT 'global',
        labels jsonb NOT NULL DEFAULT '[]'::jsonb,
        headings jsonb NOT NULL DEFAULT '[]'::jsonb,
        ancestors jsonb NOT NULL DEFAULT '[]'::jsonb,
        author_name text,
        author_email text,
        url text NOT NULL,
        embedding bytea,
        page_updated_at timestamptz,
        indexed_at timestamptz NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', knowledge_fold(title)), 'A') ||
          setweight(to_tsvector('simple', knowledge_fold(meta_text)), 'B') ||
          setweight(to_tsvector('simple', knowledge_fold(body_text)), 'C')
        ) STORED
      );
      CREATE INDEX atlassian_confluence_pages_search ON atlassian_confluence_pages USING gin (search);
      CREATE INDEX atlassian_confluence_pages_space ON atlassian_confluence_pages (space_key, page_updated_at DESC);
    `,
  },
  {
    version: 54,
    sql: `
      CREATE TABLE atlassian_chunks (
        kind text NOT NULL,
        doc_id text NOT NULL,
        chunk_index integer NOT NULL,
        heading text NOT NULL DEFAULT '',
        text text NOT NULL,
        embedding bytea,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', knowledge_fold(heading)), 'A') ||
          setweight(to_tsvector('simple', knowledge_fold(text)), 'C')
        ) STORED,
        search_stem tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('russian', knowledge_fold(heading)), 'A') ||
          setweight(to_tsvector('russian', knowledge_fold(text)), 'C')
        ) STORED,
        PRIMARY KEY (kind, doc_id, chunk_index)
      );
      CREATE INDEX atlassian_chunks_search ON atlassian_chunks USING gin (search);
      CREATE INDEX atlassian_chunks_search_stem ON atlassian_chunks USING gin (search_stem);

      DO $migration$
      DECLARE
        extension_schema text;
      BEGIN
        BEGIN
          CREATE EXTENSION IF NOT EXISTS vector SCHEMA public;
        EXCEPTION WHEN OTHERS THEN
          BEGIN
            CREATE EXTENSION IF NOT EXISTS vector;
          EXCEPTION WHEN OTHERS THEN
            NULL;
          END;
        END;
        SELECT n.nspname INTO extension_schema
          FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
          WHERE e.extname = 'vector';
        IF extension_schema IS NOT NULL THEN
          EXECUTE format('ALTER TABLE atlassian_chunks ADD COLUMN embedding_vec %I.vector(1536)', extension_schema);
          EXECUTE format(
            'CREATE INDEX atlassian_chunks_embedding_hnsw ON atlassian_chunks USING hnsw (embedding_vec %I.vector_cosine_ops)',
            extension_schema);
        END IF;
      END
      $migration$;
    `,
  },
  {
    version: 55,
    sql: `
      DROP INDEX IF EXISTS library_chunks_path;
    `,
  },
  {
    version: 56,
    sql: `
      CREATE TABLE repo_ref_pointers (
        repo text NOT NULL,
        ref_key text NOT NULL,
        ref_kind text NOT NULL,
        ref_name text NOT NULL,
        sha text NOT NULL,
        version_tag text,
        deployed_at timestamptz,
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (repo, ref_key)
      );

      CREATE TABLE repo_snapshots (
        repo text NOT NULL,
        sha text NOT NULL,
        packages_indexed boolean NOT NULL DEFAULT false,
        files_indexed boolean NOT NULL DEFAULT false,
        package_count integer NOT NULL DEFAULT 0,
        file_count integer NOT NULL DEFAULT 0,
        indexed_at timestamptz NOT NULL,
        PRIMARY KEY (repo, sha)
      );

      CREATE TABLE repo_snapshot_packages (
        repo text NOT NULL,
        sha text NOT NULL,
        ecosystem text NOT NULL,
        name text NOT NULL,
        name_lower text NOT NULL,
        version text NOT NULL,
        direct boolean NOT NULL DEFAULT false,
        via text,
        importer text,
        search tsvector GENERATED ALWAYS AS (
          to_tsvector('simple', translate(name_lower, '@/._-', '     '))
        ) STORED,
        PRIMARY KEY (repo, sha, ecosystem, name, version)
      );
      CREATE INDEX repo_snapshot_packages_search_idx ON repo_snapshot_packages USING gin (search);

      CREATE TABLE repo_code_blobs (
        blob_sha text PRIMARY KEY,
        content text NOT NULL,
        byte_size integer NOT NULL,
        updated_at timestamptz NOT NULL,
        search tsvector GENERATED ALWAYS AS (
          to_tsvector('simple', knowledge_fold(left(content, 200000)))
        ) STORED
      );
      CREATE INDEX repo_code_blobs_search_idx ON repo_code_blobs USING gin (search);

      CREATE TABLE repo_snapshot_files (
        repo text NOT NULL,
        sha text NOT NULL,
        path text NOT NULL,
        blob_sha text NOT NULL,
        PRIMARY KEY (repo, sha, path)
      );
      CREATE INDEX repo_snapshot_files_blob_idx ON repo_snapshot_files (blob_sha);
    `,
  },
  {
    version: 57,
    sql: `
      ALTER TABLE slack_ops_channels ADD COLUMN mode text;
      ALTER TABLE slack_ops_channels ADD COLUMN board_ids jsonb;
    `,
  },
]

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/

/** Returns `schema` when it is a plain lowercase Postgres identifier; throws otherwise. */
export function checkSchemaName(schema: string): string {
  if (!SCHEMA_NAME.test(schema))
    throw new Error(`invalid Postgres schema name ${JSON.stringify(schema)}: use [a-z_][a-z0-9_]*`)
  return schema
}

/** The key `pg_advisory_xact_lock` takes while migrating one schema. */
export const migrationLockKey = (schema: string) => `holtkeeper.migrate:${schema}`

/** The steps of `steps` whose version is not in `applied`, in version order. */
export function pendingMigrations(
  steps: readonly Migration[],
  applied: Iterable<number>,
): Migration[] {
  const done = new Set(applied)
  return steps.filter((step) => !done.has(step.version)).toSorted((a, b) => a.version - b.version)
}

/**
 * Creates `schema` if it does not exist (a schema created beforehand needs no `CREATE` right on
 * the database) and applies every step whose version is not recorded in its
 * `schema_migrations` table, all in one transaction that holds a transaction-level advisory lock
 * for the schema. Processes that start together serialize on the lock; the later ones find
 * nothing to do. A failing step rolls everything back. Safe to call on every start.
 */
export async function migrate(
  sql: SQL,
  schema: string,
  steps: readonly Migration[] = migrations,
): Promise<number[]> {
  checkSchemaName(schema)
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${migrationLockKey(schema)}, 0))`
    const [existing] = await tx`SELECT 1 FROM pg_namespace WHERE nspname = ${schema}`
    if (!existing) await tx`CREATE SCHEMA ${tx(schema)}`
    await tx`SET LOCAL search_path TO ${tx(schema)}, public`
    await tx`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`
    const rows: { version: number }[] = await tx`SELECT version FROM schema_migrations`
    const pending = pendingMigrations(
      steps,
      rows.map((row) => row.version),
    )
    for (const step of pending) {
      // oxlint-disable-next-line no-await-in-loop -- steps build on each other and run in order
      await tx.unsafe(step.sql)
      // oxlint-disable-next-line no-await-in-loop -- see above
      await tx`INSERT INTO schema_migrations (version) VALUES (${step.version})`
    }
    return pending.map((step) => step.version)
  })
}
