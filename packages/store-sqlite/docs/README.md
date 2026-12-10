# @holtkeeper/store-sqlite

SQLite implementation of the `Store` contract from `@holtkeeper/store`, built on `bun:sqlite` (no ORM, no extra dependencies). It passes `describeStoreContract` unchanged, so it behaves like `memoryStore`: lists are newest first, `limit` defaults to 50, `before` is exclusive, `put` is an upsert, email lookup ignores case, and unset optional fields are absent.

## Usage

```ts
import { sqliteStore } from '@holtkeeper/store-sqlite'

const store = sqliteStore({ path: './data/holtkeeper.db' }) // or ':memory:'
await store.settings.list()
await store.close()
```

`sqliteStore({ path })` opens (and creates) the file, sets `journal_mode=WAL`, `foreign_keys=ON` and `busy_timeout=5000`, and applies pending migrations before returning. The parent directory must exist.

Identities, link tokens and repository access reference their user with a foreign key: saving one for an unknown user fails, and `removeUser` cascades to all three. v8 also adds `users.avatar_seed`. v49 adds `users.legacy` and sets it for users without an identity whose audit events show a passkey registration, a recovery, an OIDC sign-up or link, or a sign-in other than by login link (`User.legacy`).

`audit.summary` groups days by the first ten characters of `at` (timestamps are stored as UTC ISO strings) and reads actor names from the stored event JSON.

Audit appends and sweeps run in `BEGIN IMMEDIATE` transactions that read and move the chain head in `audit_chain`, so several connections never fork the chain and `seq` is not reused after a sweep.

## Schema

Columns that are queried or filtered are real columns; nested data is JSON text.

| Table                          | Real columns                                                                                                                                                            | JSON columns                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `credentials`                  | `id`, `name`, `kind`, `url`, `secret`, `expires_at`, `last_rotated_at`, `last_error`, `last_used_at` (v27), timestamps                                                  | `scope`, `rotation`, `options` (v5), `capabilities` (v17)  |
| `settings`                     | `id`, `key`, `secret`, `updated_at`, `updated_by`                                                                                                                       | `scope`, `value`                                           |
| `users`                        | `id`, `name`, `email`, `email_lower`, `disabled`, `session_version`, `created_*`, `last_seen_at` (v27), `legacy` (v49)                                                  | `grants`                                                   |
| `identities`                   | `(provider, subject)`, `user_id`, `email`, `username` (index `(provider, username COLLATE NOCASE)`), `avatar_url`, `updated_at`                                         |                                                            |
| `forge_activity` (v42)         | `(forge, repo_path, day, user_id)`, `username`, `commits`, `merge_requests`, `reviews`, `comments`, `last_at`; indexes `(forge, user_id, day)`, `(day)`                 |                                                            |
| `repo_access` (v41)            | `(user_id, forge, path)`, `level`, `source`, `synced_at`; index `(forge, path)`                                                                                         |                                                            |
| `link_tokens`                  | `token_hash`, `user_id`, `purpose`, `expires_at`, `used_at`, `created_by`                                                                                               |                                                            |
| `review_files` (v44)           | `repo`, `text`, `use_virtual` (0/1), `version`, `updated_at`, `updated_by`                                                                                              |                                                            |
| `review_file_history` (v44)    | `(repo, version)`, `text`, `use_virtual`, `author`, `at`, `note`                                                                                                        |                                                            |
| `review_links` (v44)           | `id`, `repo`, `source_repo`, `source_kind`, `source_path`, `created_at`, `created_by` (unique per repository and source)                                                |                                                            |
| `review_gates` (v45)           | `(forge, repo, merge_request)`, `level`, `note_id`, `opted_out_at`, `requested_*`, `requests`, `requests_since`, `closed_at`, timestamps (partial index on `closed_at`) |                                                            |
| `review_proposals` (v44)       | `id`, `repo`, `key`, `status`, `origin`, `text`, `count`, timestamps (index on `repo, status, updated_at`)                                                              | `data` (evidence and decision)                             |
| `ai_usage`                     | every field of the record, `transcript_ref` (v17), index on `job_id` (v17), `interactive` (0/1) and `subject` with an index on `(actor, at)` (v24)                      |                                                            |
| `audit_events` (v8)            | `seq`, `id`, `at`, `actor_id`, `via`, `action`, `target_type`, `target_id`, `target_repo`, `outcome`, `prev_hash`, `hash`                                               | `event` (the whole event, the source of truth for hashing) |
| `audit_chain` (v8)             | one row: `head_seq`, `head_hash`, `swept_through`                                                                                                                       |                                                            |
| `libraries` (v11)              | `(ecosystem, name)`                                                                                                                                                     | `data` (the whole record)                                  |
| `library_versions` (v11)       | `(ecosystem, name, version)`                                                                                                                                            | `data` (the whole record)                                  |
| `library_chunks` (v11)         | `seq`, `id`, `ecosystem`, `name`, `source`, `path`, `position`, `heading_text`, `anchor`, `text`, `url`                                                                 | `headings`                                                 |
| `library_chunk_versions` (v11) | `(chunk_id, version)`, cascades when the chunk goes                                                                                                                     |                                                            |
| `library_issues` (v11)         | `seq`, `id`, `ecosystem`, `name`, `state`, `updated_at`, `title`, `digest_text`, `body_text`                                                                            | `data` (the whole issue)                                   |
| `review_claims` (v16, v44)     | `key`, `at` (`learning_claims` before v44)                                                                                                                              |                                                            |
| `review_reactions` (v16)       | `(repo, merge_request, note_id)`                                                                                                                                        | `data` (the counts)                                        |
| `chat_threads` (v18)           | `id`, `updated_at`, `archived` (index on `archived, updated_at`)                                                                                                        | `data` (the thread), `context_repos` (v26, `[]` for older) |
| `chat_messages` (v18)          | `seq` (the cursor), `id` unique, `thread_id`, `author_id`, `created_at`, `updated_at` (indexes on `thread_id, seq` and changed messages)                                | `data` (the message), `refs` (v26, `[]` for older)         |
| `chat_thread_reads` (v18)      | `(thread_id, user_id)`, `last_read_message_id`, `last_read_seq`                                                                                                         |                                                            |
| `chat_thread_mutes` (v26)      | `(user_id, thread_id)`                                                                                                                                                  |                                                            |
| `slack_messages` (v28)         | `(channel, ts, repo, merge_request)`, `created_at` (indexes on `repo, merge_request` and `created_at`)                                                                  | `data` (the whole link)                                    |
| `slack_replies` (v29)          | `(channel, ts)`, `created_at` (index)                                                                                                                                   | `data` (the whole status reply)                            |

Indexes: settings by `key`, users by `email_lower`, and `user_id` on the child tables. Timestamps are ISO 8601 strings, which sort correctly as text. Every table also has an internal `seq` (or natural key) that keeps insertion order stable for ties.

Migration 23 adds the JSON column `analyses.metrics`. Existing records keep it `NULL` (no backfill): servers compute metrics of the newest records from their data when they read them, until the next run stores them.

Migration 22 cleans up after retired features (no schema change): it deletes analysis records and jobs of the retired analyzers (`changelog`, `quality`, `release-risk`, `fleet`, `delivery`, `port`, `warmup`), settings rows under the retired keys (`llm.model`, `llm.models`, `review.instructions`, `agent.instructions`, `analyzers.<retired kind>`), the digest and Slack policy entries in `kv` (`digests`, `digest:*`, `chat:slack:policy`; the stored Slack tokens in `chat:slack:connection` stay), and removes those analyzers from schedule and trigger documents. A document left with no analyzer (or a command trigger for one) is deleted with its history; any other changed document gets a new version by `system`, its previous version archived in `config_history`. The server still ignores such leftovers (retired setting keys, unknown analyzers in schedules, triggers and commands, records of unknown kinds) on stores that never ran it.

Migration 24 adds `ai_usage.interactive` (0 for older rows) and `ai_usage.subject`, indexes `ai_usage` by `(actor, at)` and `jobs` by `analysis_id` (partial, where set) for `JobQuery.analysisId`.

Migration 30 renamed `ai_usage.groups` to `ai_usage.teams`; migration 43 drops the column.

Migration 32 deletes the settings rows of the retired `slack.reviews` key (no schema change); other settings stay.

Migration 34 drops the notes (`knowledge`, `knowledge_history`, `knowledge_fts` and its triggers), the Guide (`guides`, `guide_history`, `guide_generated`), `families`, `embeddings` and the old `learnings` candidates, and creates `rules`, `rule_history`, `learnings` and their search tables. Nothing is carried over; `learning_claims` and `review_reactions` stay as they are. Migration 44 drops them again.

Migration 37 drops `agent_task_groups` and `agent_tasks` (write tasks are gone) and deletes the jobs and analysis records of the retired `write-task` and `propagate` analyzers.

Migration 38 deletes the jobs, records and settings of the retired `bundle`, `coverage` and `browserslist` analyzers.

Migration 39 deletes the jobs, records and settings of the retired `renovate` analyzer, audit fix runs (trigger `vuln-index`) and the `audit.fix` and `audit.upgrade` settings, strips `fix` and `upgrade` from `analyzers.audit` values, removes the retired analyzers `bundle`, `coverage`, `browserslist`, `write-task`, `propagate` and `renovate` from schedules and triggers (a document naming only those is deleted with its history, others get a new version by `system` with the old one in history), and drops the retired `tasks:run` action from user grants and the `tasks` scope and `tasks:run` grants from stored MCP tokens (`mcp:token:*`, `mcp:tokens:*` in `kv`).

Migration 41 replaces passkeys and external accounts with GitLab sign-in: it drops `passkeys` and `external_accounts`, deletes link tokens other than `login` and identities other than `gitlab`, adds `username`, `avatar_url` and `updated_at` to `identities`, and creates `repo_access`.

Migration 42 creates `forge_activity` (one row per forge user, repository and UTC day; primary key `(forge, repo_path, day, user_id)`, indexes `(forge, user_id, day)` and `(day)`) for `ActivityStore`.

Migration 43 removes teams, keeping what they covered: it snapshots every team document into kv `conversion:teams-removed`; folds each team's `owns` and `consumes` into the `include` of the matching forge documents (bare patterns to every forge, `forge:`-prefixed ones only to that forge), so the fleet stays the same; replaces `teams` in schedules and triggers (one whose teams own nothing and that names no repositories is deleted with its history, since an empty list would now mean every repository), settings, user grants, credential scopes (the secret is never read) and MCP token principals with the teams' `owns` patterns (team `exclude` is lost, so converted scopes can only be broader; a setting whose scope ends up empty is deleted and duplicates keep the newest); converts tracker sources and merge request policy scopes with `teams` the same way (dropping a source whose teams own nothing and a policy whose scope ends up empty); renames `access.crossTeam` to `access.catalogReach`; drops `homeTeams` from preferences; archives team chat threads and drops their `group`; deletes team-keyed `stack` and `tracker` jobs and records and drops `jobs.group_name` and `ai_usage.teams`; and deletes the team documents and their history.

Migration 44 replaces panel rules and learnings with REVIEW.md storage: it drops `rules`, `rule_history`, `learnings` and their FTS tables and triggers, renames `learning_claims` to `review_claims`, creates `review_files`, `review_file_history`, `review_links` and `review_proposals`, deletes the settings rows of `learnings.approvalDelayDays`, `learnings.expiryDays`, `repo.tests` and `commits.conventions` and the cached rules files in kv, and removes `knowledge:read` and `knowledge:write` from user grants and MCP token principals.

Migration 48 adds `approval_files` (one virtual APPROVALS.md per repository), `approval_file_history` and `approval_decisions` (index on `(repo, at)`) for `ApprovalStore`.

Migration 46 adds `jobs.progress` (JSON text, `Job.progress`). Migration 47 strips the per-token toolset choices (`toolsets`) from stored MCP tokens (`mcp:token:*`, `mcp:tokens:*` in `kv`): every token now gets every tool, and only its secret reporting choice stays.

## Backup

- Use a consistent snapshot, not a plain copy of a live file: `sqlite3 holtkeeper.db ".backup backup.db"` or `VACUUM INTO 'backup.db'`.
- If you copy files by hand, copy `holtkeeper.db`, `holtkeeper.db-wal` and `holtkeeper.db-shm` together, or stop the process first.
- Credential secrets are stored sealed by the `Vault`; back up the vault key separately from the database.
- Restore by placing the backup at the configured path while the process is stopped.

## AI usage

Migration 6 adds `ai_usage` with indexes on `(at)` and `(repo_forge, repo_path, at)`. `aggregate` is one `GROUP BY` query; `week` is computed with `date(..., '-N days')`. Scope filters use path globs, which SQL cannot match the way `scopeCoversRepo` does, so they first resolve to the distinct repositories passing the other filters and then restrict the query to the covered ones.

`kv.acquireLease`, `releaseLease` and `compareAndSet` run in `BEGIN IMMEDIATE` transactions, so processes sharing the file (and its WAL) see them atomically; for processes on different hosts use Postgres.
