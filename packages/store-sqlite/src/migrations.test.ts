import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { sqliteConfig } from './config.ts'
import { type Migration, migrate, migrations } from './migrations.ts'
import { sqliteStore } from './sqlite.ts'

const versions = (db: Database) =>
  db
    .query<{ version: number }, []>('SELECT version FROM schema_migrations ORDER BY version')
    .all()
    .map((row) => row.version)

const grantsJson = (actions: string[][]) =>
  JSON.stringify(actions.map((each) => ({ scope: { all: true }, actions: each })))

describe('migrate', () => {
  test('applies a lower version added after a higher one was recorded', () => {
    const db = new Database(':memory:')
    const one: Migration = { version: 1, sql: 'CREATE TABLE a (x TEXT)' }
    const three: Migration = { version: 3, sql: 'CREATE TABLE c (x TEXT)' }
    const two: Migration = { version: 2, sql: 'CREATE TABLE b (x TEXT)' }
    migrate(db, [one, three])
    migrate(db, [one, two, three])
    migrate(db, [one, two, three])
    expect(versions(db)).toEqual([1, 2, 3])
    expect(db.query('SELECT * FROM b').all()).toEqual([])
    db.close()
  })

  test('v5 adds credential options to a v4 database', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 4),
    )
    db.run(
      `INSERT INTO credentials (id, name, kind, url, scope, secret, created_at, updated_at)
       VALUES ('c1', 'n', 'gitlab', 'u', '{}', 's', 'now', 'now')`,
    )
    migrate(db)
    expect(versions(db)).toContain(5)
    const row = db
      .query<{ options: string | null }, []>("SELECT options FROM credentials WHERE id = 'c1'")
      .get()
    expect(row?.options).toBeNull()
    db.close()
  })

  test('v23 adds analysis metrics without touching existing records', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 22),
    )
    db.run(
      `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
       VALUES ('a1', 'work', 'shapes/a', 'widgets', '2026-10-01T00:00:00.000Z', '{"n":1}')`,
    )
    db.close()
    const { analyses } = sqliteStore({ path })
    expect(await analyses.get('a1')).not.toHaveProperty('metrics')
    expect((await analyses.latestHeads())[0]).toMatchObject({ id: 'a1', kind: 'widgets' })
    const added = await analyses.add({
      repo: { forge: 'work', path: 'shapes/a' },
      kind: 'widgets',
      createdAt: '2026-10-02T00:00:00.000Z',
      data: { n: 2 },
      metrics: { count: 50 },
    })
    expect((await analyses.latestHeads())[0]).toMatchObject({
      id: added.id,
      metrics: { count: 50 },
    })
  })

  test('v24 adds ai usage origin and subject and indexes jobs by analysis', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 23),
    )
    db.run(
      `INSERT INTO ai_usage (id, at, repo_forge, repo_path, groups, task_kind, actor, provider, model,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, cost_source,
         duration_ms, turns, outcome)
       VALUES ('u1', '2026-10-01T00:00:00.000Z', 'work', 'shapes/a', '[]', 'review', 'system',
         'anthropic', 'm', 1, 1, 0, 0, 0.5, 'reported', 10, 1, 'ok')`,
    )
    migrate(db)
    const indexes = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((row) => row.name)
    expect(indexes).toEqual(
      expect.arrayContaining(['jobs_analysis', 'ai_usage_actor_at', 'ai_usage_job']),
    )
    db.close()
    const { aiUsage } = sqliteStore({ path })
    const [old] = await aiUsage.list()
    expect(old).toMatchObject({ id: 'u1', interactive: false })
    expect(old).not.toHaveProperty('subject')
  })

  test('v49 drops the chat tables and keeps the Slack ones', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 48),
    )
    db.run(
      `INSERT INTO chat_threads (id, updated_at, archived, data) VALUES ('t1', '2026-11-01', 0, '{}')`,
    )
    migrate(db)
    expect(versions(db)).toContain(49)
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name)
    expect(tables.filter((name) => name.startsWith('chat_'))).toEqual([])
    expect(tables).toEqual(expect.arrayContaining(['slack_messages', 'slack_replies']))
    db.close()
  })

  test('v51 adds the rules page kind and turns silent gates into no-offer ones', async () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 50),
    )
    db.run(
      `INSERT INTO review_files (repo, text, use_virtual, version, updated_at, updated_by)
       VALUES ('work:acme/widget', '- Old.', 1, 1, '2026-11-01', 'u1')`,
    )
    db.run(
      `INSERT INTO review_gates (forge, repo, merge_request, level, requests, created_at, updated_at)
       VALUES ('work', 'acme/widget', 3, 'silent', 0, '2026-11-01', '2026-11-01')`,
    )
    migrate(db)
    expect(versions(db)).toContain(51)
    expect(db.query<{ kind: string }, []>('SELECT kind FROM review_files').get()?.kind).toBe(
      'virtual',
    )
    expect(db.query<{ level: string }, []>('SELECT level FROM review_gates').get()?.level).toBe(
      'no-offer',
    )
    db.close()
  })

  test('v7 adds config documents, their history and kv to a v6 database', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 6),
    )
    migrate(db)
    expect(versions(db)).toContain(7)
    for (const table of ['config_documents', 'config_history', 'kv'])
      expect(db.query(`SELECT * FROM ${table}`).all()).toEqual([])
    db.close()
  })

  test('v37 drops the agent task tables and the jobs and records of write tasks', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 36),
    )
    const at = '2026-11-01T00:00:00.000Z'
    db.run(
      `INSERT INTO agent_tasks (id, group_id, repo, status, updated_at, data)
       VALUES ('t1', 'g1', 'work:shapes/a', 'done', ?, '{}')`,
      [at],
    )
    for (const [id, kind] of [
      ['a1', 'write-task'],
      ['a2', 'propagate'],
      ['a3', 'review'],
    ] as const) {
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
         VALUES (?, 'work', 'shapes/a', ?, ?, '{}')`,
        [id, kind, at],
      )
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
           attempts, max_attempts, run_after, created_at)
         VALUES (?, ?, 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, ?, ?)`,
        [`j-${id}`, kind, at, at],
      )
    }
    migrate(db)
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'agent_task%'",
      )
      .all()
    expect(tables).toEqual([])
    const ids = (sql: string) =>
      db
        .query<{ id: string }, []>(sql)
        .all()
        .map((row) => row.id)
    expect(ids('SELECT id FROM analyses')).toEqual(['a3'])
    expect(ids('SELECT id FROM jobs')).toEqual(['j-a3'])
    db.close()
  })

  test('v38 removes the jobs, records and settings of the bundle, coverage and browserslist analyzers', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 37),
    )
    const at = '2026-11-01T00:00:00.000Z'
    for (const [id, kind] of [
      ['a1', 'bundle'],
      ['a2', 'coverage'],
      ['a3', 'browserslist'],
      ['a4', 'depgraph'],
    ] as const) {
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
         VALUES (?, 'work', 'shapes/a', ?, ?, '{}')`,
        [id, kind, at],
      )
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
           attempts, max_attempts, run_after, created_at)
         VALUES (?, ?, 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, ?, ?)`,
        [`j-${id}`, kind, at, at],
      )
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at)
         VALUES (?, ?, '{"all":true}', '{}', 0, ?)`,
        [`s-${id}`, `analyzers.${kind}`, at],
      )
    }
    migrate(db)
    const ids = (sql: string) =>
      db
        .query<{ id: string }, []>(sql)
        .all()
        .map((row) => row.id)
    expect(ids('SELECT id FROM analyses')).toEqual(['a4'])
    expect(ids('SELECT id FROM jobs')).toEqual(['j-a4'])
    expect(ids('SELECT id FROM settings')).toEqual(['s-a4'])
    db.close()
  })

  test('v39 removes renovate and audit fixes, retired analyzers from schedules and the tasks grant', async () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 38),
    )
    const at = '2026-11-01T00:00:00.000Z'
    for (const [id, kind] of [
      ['a1', 'renovate'],
      ['a2', 'audit'],
    ] as const)
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
         VALUES (?, 'work', 'shapes/a', ?, ?, '{}')`,
        [id, kind, at],
      )
    for (const [id, analyzer, trigger] of [
      ['j1', 'renovate', 'schedule'],
      ['j2', 'audit', 'vuln-index'],
      ['j3', 'audit', 'manual'],
    ] as const)
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
           attempts, max_attempts, run_after, created_at)
         VALUES (?, ?, 'work', 'shapes/a', '{}', ?, 'queued', 0, 3, ?, ?)`,
        [id, analyzer, trigger, at, at],
      )
    for (const [id, key, value] of [
      ['s1', 'analyzers.renovate', '{}'],
      ['s2', 'audit.fix', 'true'],
      ['s3', 'audit.upgrade', '"minor"'],
      ['s4', 'analyzers.audit', '{"fix":true,"upgrade":"patch","traits":{"ssr":true}}'],
      ['s5', 'audit.allowlist', '[]'],
    ] as const)
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at)
         VALUES (?, ?, '{"all":true}', ?, 0, ?)`,
        [id, key, value, at],
      )
    db.run(
      `INSERT INTO users (id, name, grants, disabled, session_version, created_at)
       VALUES ('u1', 'Ada', ?, 0, 1, ?), ('u2', 'Bo', ?, 0, 1, ?)`,
      [
        grantsJson([['tasks:run'], ['repos:read', 'tasks:run', 'audits:read']]),
        at,
        grantsJson([['*']]),
        at,
      ],
    )
    const kv = (key: string, value: unknown) =>
      db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [key, JSON.stringify(value)])
    kv('mcp:token:h1', {
      scopes: ['release', 'tasks'],
      principal: { id: 'u1', grants: [{ scope: { teams: ['shapes'] }, actions: ['tasks:run'] }] },
    })
    kv('mcp:tokens:u1', [
      { id: 't1', scopes: ['tasks'] },
      { id: 't2', scopes: ['release'] },
      { id: 't3' },
    ])
    const config = sqliteConfig(db)
    const doc = (type: 'schedule' | 'trigger', id: string, data: unknown) =>
      config.put({ type, id, data, updatedAt: at, updatedBy: 'person' } as never)
    await doc('schedule', 'mixed', {
      name: 'Mixed',
      enabled: true,
      analyzers: ['renovate', 'depgraph', 'coverage'],
      options: { renovate: { x: 1 }, 'write-task': { y: 2 }, depgraph: { z: 3 } },
    })
    await doc('schedule', 'renovate-nightly', {
      name: 'Updates',
      enabled: true,
      analyzers: ['renovate'],
    })
    await doc('trigger', 'cmd', { on: 'command', command: 'propagate', analyzer: 'propagate' })
    await doc('trigger', 'tag', { on: 'tag', analyzers: ['api-surface'] })

    migrate(
      db,
      migrations.filter((m) => m.version <= 39),
    )
    expect(versions(db)).toContain(39)
    const ids = (sql: string) =>
      db
        .query<{ id: string }, []>(sql)
        .all()
        .map((row) => row.id)
    expect(ids('SELECT id FROM analyses')).toEqual(['a2'])
    expect(ids('SELECT id FROM jobs')).toEqual(['j3'])
    expect(ids('SELECT id FROM settings ORDER BY id')).toEqual(['s4', 's5'])
    const value = (sql: string) => JSON.parse(db.query<{ v: string }, []>(sql).get()?.v ?? 'null')
    expect(value("SELECT value AS v FROM settings WHERE id = 's4'")).toEqual({
      traits: { ssr: true },
    })
    expect(value("SELECT grants AS v FROM users WHERE id = 'u1'")).toEqual([
      { scope: { all: true }, actions: ['repos:read', 'audits:read'] },
    ])
    expect(value("SELECT grants AS v FROM users WHERE id = 'u2'")).toEqual([
      { scope: { all: true }, actions: ['*'] },
    ])
    expect(value("SELECT value AS v FROM kv WHERE key = 'mcp:token:h1'")).toEqual({
      scopes: ['release'],
      principal: { id: 'u1', grants: [] },
    })
    expect(value("SELECT value AS v FROM kv WHERE key = 'mcp:tokens:u1'")).toEqual([
      { id: 't1', scopes: [] },
      { id: 't2', scopes: ['release'] },
      { id: 't3' },
    ])

    expect(await config.get('schedule', 'renovate-nightly')).toBeUndefined()
    expect(await config.get('trigger', 'cmd')).toBeUndefined()
    expect(await config.get('schedule', 'mixed')).toMatchObject({
      version: 2,
      updatedBy: 'system',
      data: { analyzers: ['depgraph'], options: { depgraph: { z: 3 } } },
    })
    expect(await config.get('trigger', 'tag')).toMatchObject({ version: 1, updatedBy: 'person' })
    db.close()
  })

  test('v40 removes test ids, assets, ci jobs and release actions, merge policy actions and token scopes', async () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 39),
    )
    const at = '2026-12-01T00:00:00.000Z'
    for (const [id, kind] of [
      ['a1', 'testids'],
      ['a2', 'assets'],
      ['a3', 'ci-jobs'],
      ['a4', 'review'],
    ] as const)
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
         VALUES (?, 'work', 'shapes/a', ?, ?, '{}')`,
        [id, kind, at],
      )
    for (const [id, analyzer, options] of [
      ['j1', 'testids', '{}'],
      ['j2', 'ci-jobs', '{}'],
      ['j3', 'review', '{"mergeRequest":1,"includeChecks":"secrets, testids"}'],
      ['j4', 'review', '{"mergeRequest":2,"includeChecks":true}'],
    ] as const)
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
           attempts, max_attempts, run_after, created_at)
         VALUES (?, ?, 'work', 'shapes/a', ?, 'manual', 'queued', 0, 3, ?, ?)`,
        [id, analyzer, options, at, at],
      )
    for (const [id, key, value] of [
      ['s1', 'analyzers.testids', '{}'],
      ['s2', 'assets.policy', '{}'],
      ['s3', 'analyzers.assets', '{}'],
      ['s4', 'analyzers.ci-jobs', '{}'],
      ['s5', 'releases.notify', '{"targets":[]}'],
      ['s6', 'analyzers.review', '{"includeChecks":["testids","secrets"],"maxComments":3}'],
      [
        's7',
        'releases',
        '{"enabled":true,"acceptance":"label","changelogFile":true,"gates":{},"mergeRequest":{},"deploy":{"environments":[{"name":"prod","after":"stage","confirm":false}]}}',
      ],
      [
        's8',
        'mergeRequests.policies',
        '[{"id":"p","name":"P","actions":[{"type":"approve"},{"type":"merge","squash":true}]},{"id":"q","name":"Q"}]',
      ],
    ] as const)
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at)
         VALUES (?, ?, '{"all":true}', ?, 0, ?)`,
        [id, key, value, at],
      )
    const kv = (key: string, value: unknown) =>
      db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [key, JSON.stringify(value)])
    kv('release:acceptance:work:shapes/a', {})
    kv('chat:live-deploys:c1', [])
    kv('release:tags:work:shapes/a', [])
    kv('mcp:token:h1', {
      scopes: ['release'],
      toolsets: { assets: true, packages: false },
      principal: {
        id: 'u1',
        grants: [
          { scope: { all: true }, actions: ['releases:read', 'releases:run'] },
          { scope: { teams: ['shapes'] }, actions: ['releases:run'] },
        ],
      },
    })
    kv('mcp:tokens:u1', [
      { id: 't1', scopes: ['release'], toolsets: { assets: false } },
      { id: 't2' },
    ])
    db.run(
      `INSERT INTO ci_jobs (repo_forge, repo_path, job_id, pipeline_id, name, stage, status,
         created_at, allow_failure, web_url)
       VALUES ('work', 'shapes/a', 1, 1, 'test', 'test', 'success', ?, 0, '')`,
      [at],
    )
    const config = sqliteConfig(db)
    const doc = (type: 'schedule' | 'trigger', id: string, data: unknown) =>
      config.put({ type, id, data, updatedAt: at, updatedBy: 'person' } as never)
    await doc('schedule', 'mixed', {
      name: 'Mixed',
      enabled: true,
      analyzers: ['ci-jobs', 'depgraph', 'assets'],
      options: { 'ci-jobs': { x: 1 }, testids: { y: 2 }, depgraph: { z: 3 } },
    })
    await doc('schedule', 'ci-nightly', { name: 'CI', enabled: true, analyzers: ['ci-jobs'] })
    await doc('trigger', 'mr', {
      on: 'mergeRequest',
      analyzers: ['review'],
      options: { review: { includeChecks: ['secrets', 'testids'] } },
    })
    await doc('trigger', 'tag', { on: 'tag', analyzers: ['api-surface'] })

    migrate(db)
    expect(versions(db)).toContain(40)
    const ids = (sql: string) =>
      db
        .query<{ id: string }, []>(sql)
        .all()
        .map((row) => row.id)
    expect(ids('SELECT id FROM analyses')).toEqual(['a4'])
    expect(ids('SELECT id FROM jobs ORDER BY id')).toEqual(['j3', 'j4'])
    expect(ids('SELECT id FROM settings ORDER BY id')).toEqual(['s6', 's7', 's8'])
    expect(
      db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ci_jobs'").get(),
    ).toBeNull()
    const value = (sql: string) => JSON.parse(db.query<{ v: string }, []>(sql).get()?.v ?? 'null')
    expect(value("SELECT options AS v FROM jobs WHERE id = 'j3'")).toEqual({
      mergeRequest: 1,
      includeChecks: 'secrets',
    })
    expect(value("SELECT options AS v FROM jobs WHERE id = 'j4'")).toEqual({
      mergeRequest: 2,
      includeChecks: true,
    })
    expect(value("SELECT value AS v FROM settings WHERE id = 's6'")).toEqual({
      includeChecks: ['secrets'],
      maxComments: 3,
    })
    expect(value("SELECT value AS v FROM settings WHERE id = 's7'")).toEqual({
      enabled: true,
      deploy: { environments: [{ name: 'prod' }] },
    })
    expect(value("SELECT value AS v FROM settings WHERE id = 's8'")).toEqual([
      { id: 'p', name: 'P', actions: [{ type: 'approve' }] },
      { id: 'q', name: 'Q' },
    ])
    expect(ids("SELECT key AS id FROM kv WHERE key NOT LIKE 'mcp:%' ORDER BY key")).toEqual([
      'release:tags:work:shapes/a',
    ])
    expect(value("SELECT value AS v FROM kv WHERE key = 'mcp:token:h1'")).toEqual({
      principal: { id: 'u1', grants: [{ scope: { all: true }, actions: ['releases:read'] }] },
    })
    expect(value("SELECT value AS v FROM kv WHERE key = 'mcp:tokens:u1'")).toEqual([
      { id: 't1' },
      { id: 't2' },
    ])

    expect(await config.get('schedule', 'ci-nightly')).toBeUndefined()
    expect(await config.get('schedule', 'mixed')).toMatchObject({
      version: 2,
      updatedBy: 'system',
      data: { analyzers: ['depgraph'], options: { depgraph: { z: 3 } } },
    })
    expect(await config.get('trigger', 'mr')).toMatchObject({
      version: 2,
      data: { analyzers: ['review'], options: { review: { includeChecks: ['secrets'] } } },
    })
    expect(await config.get('trigger', 'tag')).toMatchObject({ version: 1, updatedBy: 'person' })
    db.close()
  })

  test('v22 removes what retired analyzers and settings left behind', async () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 21),
    )
    const at = '2026-11-01T00:00:00.000Z'
    for (const [id, kind] of [
      ['a1', 'quality'],
      ['a2', 'release-risk'],
      ['a3', 'depgraph'],
    ] as const)
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
         VALUES (?, 'work', 'shapes/a', ?, ?, '{}')`,
        [id, kind, at],
      )
    for (const [id, analyzer] of [
      ['j1', 'warmup'],
      ['j2', 'widgets'],
    ] as const)
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
           attempts, max_attempts, run_after, created_at)
         VALUES (?, ?, 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, ?, ?)`,
        [id, analyzer, at, at],
      )
    for (const [id, key] of [
      ['s1', 'analyzers.port'],
      ['s2', 'llm.models'],
      ['s3', 'analyzers.widgets'],
    ] as const)
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at)
         VALUES (?, ?, '{"all":true}', '{}', 0, ?)`,
        [id, key, at],
      )
    for (const key of ['digests', 'digest:run:d1', 'chat:slack:policy', 'chat:slack:connection'])
      db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [key, '{}'])
    const config = sqliteConfig(db)
    const doc = (type: 'schedule' | 'trigger', id: string, data: unknown) =>
      config.put({ type, id, data, updatedAt: at, updatedBy: 'person' } as never)
    await doc('schedule', 'mixed', {
      name: 'Mixed',
      enabled: true,
      analyzers: ['changelog', 'bundle', 'release-risk', 'coverage'],
      options: { 'release-risk': { x: 1 }, bundle: { y: 2 } },
    })
    await doc('schedule', 'gone', { name: 'Gone', enabled: true, analyzers: ['fleet', 'delivery'] })
    await doc('schedule', 'kept', { name: 'Kept', enabled: true, analyzers: ['bundle'] })
    await doc('trigger', 'tag', { on: 'tag', analyzers: ['changelog', 'api-surface'] })
    await doc('trigger', 'cmd', { on: 'command', command: 'port', analyzer: 'port' })
    await doc('trigger', 'new-repo', { on: 'newRepo' })

    migrate(
      db,
      migrations.filter((m) => m.version <= 22),
    )
    expect(versions(db)).toContain(22)
    const ids = (sql: string) =>
      db
        .query<{ id: string }, []>(sql)
        .all()
        .map((row) => row.id)
    expect(ids('SELECT id FROM analyses')).toEqual(['a3'])
    expect(ids('SELECT id FROM jobs')).toEqual(['j2'])
    expect(ids('SELECT id FROM settings')).toEqual(['s3'])
    expect(ids('SELECT key AS id FROM kv ORDER BY key')).toEqual(['chat:slack:connection'])

    expect(await config.get('schedule', 'gone')).toBeUndefined()
    expect(await config.history('schedule', 'gone')).toEqual([])
    expect(await config.get('trigger', 'cmd')).toBeUndefined()
    const mixed = await config.get('schedule', 'mixed')
    expect(mixed).toMatchObject({
      version: 2,
      updatedBy: 'system',
      data: { analyzers: ['bundle', 'coverage'], options: { bundle: { y: 2 } } },
    })
    expect((await config.history('schedule', 'mixed')).map((revision) => revision.version)).toEqual(
      [1],
    )
    expect((await config.get('trigger', 'tag'))?.data).toEqual({
      on: 'tag',
      analyzers: ['api-surface'],
    })
    expect(await config.get('schedule', 'kept')).toMatchObject({ version: 1, updatedBy: 'person' })
    expect(await config.get('trigger', 'new-repo')).toMatchObject({
      version: 1,
      data: { on: 'newRepo' },
    })
    db.close()
  })

  test('v30 renames ai usage groups to teams', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 29),
    )
    db.run(
      `INSERT INTO ai_usage (id, at, repo_forge, repo_path, groups, task_kind, actor, provider, model,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, cost_source,
         duration_ms, turns, outcome)
       VALUES ('u1', '2026-10-01T00:00:00.000Z', 'work', 'shapes/a', '["widgets"]', 'review',
         'system', 'anthropic', 'm', 1, 1, 0, 0, 0.5, 'reported', 10, 1, 'ok')`,
    )
    migrate(
      db,
      migrations.filter((m) => m.version <= 30),
    )
    expect(versions(db)).toContain(30)
    expect(db.query('SELECT id, teams FROM ai_usage').all()).toEqual([
      { id: 'u1', teams: '["widgets"]' },
    ])
    db.close()
  })

  test('v32 deletes slack.reviews entries and keeps other settings', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 31),
    )
    const insert = (id: string, key: string) =>
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at)
         VALUES (?, ?, '{"all":true}', '{}', 0, '2026-10-01T00:00:00.000Z')`,
        [id, key],
      )
    insert('s1', 'slack.reviews')
    insert('s2', 'releases.announce')
    migrate(db)
    expect(versions(db)).toContain(32)
    db.close()
    const { settings } = sqliteStore({ path })
    expect((await settings.list()).map((entry) => entry.key)).toEqual(['releases.announce'])
  })
  test('v34 replaces notes, guides, families and embeddings with rules and learnings', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 33),
    )
    const at = '2026-11-01T00:00:00.000Z'
    db.run(
      `INSERT INTO knowledge (id, title, body, kind, status, source, author, scope, topics,
         applies_to, evidence, tags, created_at, updated_at, version)
       VALUES ('k1', 'Round corners', 'Use the radius token.', 'convention', 'accepted', 'human',
         'jane', '{"teams":["widgets"]}', '[]', '["*"]', '[]', '', ?1, ?1, 1)`,
      [at],
    )
    db.run(
      `INSERT INTO learnings (id, repo, key, created_at, data) VALUES ('l1', 'work:a', 'k', ?, '{}')`,
      [at],
    )
    db.run(`INSERT INTO learning_claims (key, at) VALUES ('work:a!1#2', ?)`, [at])
    migrate(
      db,
      migrations.filter((m) => m.version <= 34),
    )
    expect(versions(db)).toContain(34)
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger')",
      )
      .all()
      .map((row) => row.name)
    for (const gone of [
      'knowledge',
      'knowledge_history',
      'knowledge_fts',
      'knowledge_fts_insert',
      'guides',
      'guide_history',
      'guide_generated',
      'families',
      'embeddings',
    ])
      expect(tables).not.toContain(gone)
    expect(tables).toEqual(
      expect.arrayContaining([
        'rules',
        'rule_history',
        'rules_fts',
        'learnings',
        'learnings_fts',
        'learning_claims',
        'review_reactions',
      ]),
    )
    db.close()
  })

  test('v36 fills merge request and phase of earlier review spend', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 35),
    )
    const job = (id: string, options: string, analysis: string | null, analyzer = 'review') =>
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status, attempts,
           max_attempts, run_after, created_at, analysis_id)
         VALUES (?, ?, 'work', 'shapes/a', ?, 'webhook', 'done', 1, 3, 'now', 'now', ?)`,
        [id, analyzer, options, analysis],
      )
    const analysis = (id: string, ref: string, at: string, mode: string) =>
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, ref, created_at, data, metrics)
         VALUES (?, 'work', 'shapes/a', 'review', ?, ?, '{}', ?)`,
        [id, ref, at, JSON.stringify({ mode })],
      )
    const usage = (id: string, at: string, jobId: string, kind: string, subject: string | null) =>
      db.run(
        `INSERT INTO ai_usage (id, at, repo_forge, repo_path, teams, task_kind, job_id, actor,
           interactive, subject, provider, model, input_tokens, output_tokens, cache_read_tokens,
           cache_write_tokens, cost_usd, cost_source, duration_ms, turns, outcome)
         VALUES (?, ?, 'work', 'shapes/a', '[]', ?, ?, 'system', 0, ?, 'anthropic', 'm', 0, 0, 0, 0,
           0.1, 'price', 0, 1, 'ok')`,
        [id, at, kind, jobId, subject],
      )
    analysis('a1', '!7', '2026-11-12T10:05:00.000Z', 'full')
    analysis('a2', '!7', '2026-11-13T10:05:00.000Z', 'incremental')
    analysis('a3', '!7', '2026-11-13T12:05:00.000Z', 'reply')
    job('j1', '{"mergeRequest":7}', 'a1')
    job('j2', '{"mergeRequest":7}', 'a2')
    job('j3', '{"replies":true,"mergeRequest":7}', 'a3')
    job('j4', '{}', null)
    job('j5', '{}', null, 'coverage')
    usage('u1', '2026-11-12T10:00:00.000Z', 'j1', 'review', 'MR !7')
    usage('u2', '2026-11-12T10:01:00.000Z', 'j1', 'review-verify', 'MR !7')
    usage('u3', '2026-11-13T10:00:00.000Z', 'j2', 'review', 'MR !7')
    usage('u4', '2026-11-13T12:00:00.000Z', 'j3', 'review', 'MR !7')
    usage('u5', '2026-11-14T09:00:00.000Z', 'j4', 'review', 'MR !9')
    usage('u6', '2026-11-14T09:00:00.000Z', 'j5', 'triage', null)
    usage('u7', '2026-11-13T10:02:00.000Z', 'j2', 'triage', 'MR !7')
    db.run(`UPDATE ai_usage SET phase = 'recheck', merge_request = 3 WHERE id = 'u7'`)
    migrate(db)
    expect(
      db
        .query<{ id: string; merge_request: number | null; phase: string | null }, []>(
          'SELECT id, merge_request, phase FROM ai_usage ORDER BY id',
        )
        .all(),
    ).toEqual([
      { id: 'u1', merge_request: 7, phase: 'initial' },
      { id: 'u2', merge_request: 7, phase: 'initial' },
      { id: 'u3', merge_request: 7, phase: 'update' },
      { id: 'u4', merge_request: 7, phase: 'reply' },
      { id: 'u5', merge_request: 9, phase: 'initial' },
      { id: 'u6', merge_request: null, phase: null },
      { id: 'u7', merge_request: 3, phase: 'recheck' },
    ])
    db.close()
  })

  test('v41 drops passkeys and external accounts, keeps gitlab identities, adds repo access', () => {
    const db = new Database(':memory:')
    db.run('PRAGMA foreign_keys = ON')
    migrate(
      db,
      migrations.filter((m) => m.version <= 40),
    )
    db.run(
      `INSERT INTO users (id, name, grants, disabled, session_version, created_at)
       VALUES ('u1', 'Jane', '[]', 0, 0, 'now')`,
    )
    db.run(
      `INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES ('p1', 'u1', 'k', 0, 'now')`,
    )
    db.run(
      `INSERT INTO external_accounts (id, user_id, provider, external_id, verification, linked_by, linked_at)
       VALUES ('a1', 'u1', 'gitlab:work', '42', 'admin', 'root', 'now')`,
    )
    for (const [hash, purpose] of [
      ['h1', 'enroll'],
      ['h2', 'recover'],
      ['h3', 'login'],
    ] as const) {
      db.run(
        `INSERT INTO link_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, 'u1', ?, 'later')`,
        [hash, purpose],
      )
    }
    db.run(`INSERT INTO identities (provider, subject, user_id) VALUES ('oidc:corp', 'abc', 'u1')`)
    db.run(`INSERT INTO identities (provider, subject, user_id) VALUES ('gitlab', '42', 'u1')`)
    migrate(db)
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name)
    expect(tables).not.toContain('passkeys')
    expect(tables).not.toContain('external_accounts')
    expect(tables).toContain('repo_access')
    expect(db.query('SELECT token_hash FROM link_tokens').all()).toEqual([{ token_hash: 'h3' }])
    expect(db.query('SELECT provider, subject, username FROM identities').all()).toEqual([
      { provider: 'gitlab', subject: '42', username: null },
    ])
    db.run(
      `INSERT INTO repo_access (user_id, forge, path, level, source, synced_at) VALUES ('u1', 'work', 'a/b', 30, 'sweep', 'now')`,
    )
    db.run(`DELETE FROM users WHERE id = 'u1'`)
    expect(db.query('SELECT * FROM repo_access').all()).toEqual([])
    db.close()
  })

  test('v42 adds forge activity rows keyed by repository, day and person', () => {
    const db = new Database(':memory:')
    migrate(db)
    const row = [
      'work',
      'acme/round',
      '7',
      'kim',
      '2026-11-01',
      1,
      0,
      0,
      0,
      '2026-11-01T10:00:00.000Z',
    ]
    const insert = `INSERT INTO forge_activity (forge, repo_path, user_id, username, day, commits,
      merge_requests, reviews, comments, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    db.run(insert, row)
    expect(() => db.run(insert, row)).toThrow()
    db.close()
  })

  test('v43 folds teams into fleets, scopes and grants and removes every team trace', async () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 42),
    )
    const at = '2026-12-01T00:00:00.000Z'
    const later = '2026-12-02T00:00:00.000Z'
    const doc = (type: string, id: string, data: unknown) =>
      db.run(
        `INSERT INTO config_documents (type, id, data, version, updated_at, updated_by)
         VALUES (?, ?, ?, 1, ?, 'person')`,
        [type, id, JSON.stringify(data), at],
      )
    doc('forge', 'work', { kind: 'gitlab', url: 'https://gitlab.test', credentialId: 'c' })
    doc('forge', 'lab', {
      kind: 'gitlab',
      url: 'https://lab.test',
      credentialId: 'c',
      include: ['lab/x'],
    })
    doc('team', 'gizmo', { owns: ['acme/round/*'], consumes: ['work:acme/shared/*'], members: [] })
    doc('team', 'widgets', { owns: ['work:acme/tools/**'], exclude: [], members: [] })
    doc('trigger', 'tag', { on: 'tag', analyzers: ['changelog'], teams: ['widgets'] })
    doc('trigger', 'ghost', { on: 'push', analyzers: ['changelog'], teams: ['ghost'] })
    doc('schedule', 'nightly', { name: 'Nightly', enabled: true, analyzers: ['stack'], teams: [] })
    const setting = (id: string, key: string, scope: unknown, value: unknown, updatedAt = at) =>
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at) VALUES (?, ?, ?, ?, 0, ?)`,
        [id, key, JSON.stringify(scope), JSON.stringify(value), updatedAt],
      )
    setting('s-team', 'releases', { teams: ['gizmo'] }, { enabled: true }, later)
    setting('s-dup', 'releases', { repos: ['acme/round/*'] }, { enabled: false })
    setting('s-ghost', 'releases', { teams: ['ghost'] }, { enabled: true })
    setting('s-reach', 'access.crossTeam', { all: true }, 'metadata')
    setting('s-trackers', 'trackers', { all: true }, [
      {
        id: 'flags',
        sources: [
          { kind: 'files', teams: ['gizmo'] },
          { kind: 'files', teams: ['ghost'] },
          { kind: 'wiki' },
        ],
      },
    ])
    setting('s-policies', 'mergeRequests.policies', { all: true }, [
      { id: 'team', name: 'Team', scope: { teams: ['widgets'] } },
      { id: 'ghost', name: 'Ghost', scope: { teams: ['ghost'] } },
      { id: 'plain', name: 'Plain' },
    ])
    const teamGrants = [
      { scope: { teams: ['widgets'] }, actions: ['repos:read'] },
      { scope: { teams: ['ghost'] }, actions: ['ai:read'] },
      { scope: { all: true }, actions: ['knowledge:read'] },
    ]
    db.run(
      `INSERT INTO users (id, name, grants, disabled, session_version, created_at)
       VALUES ('u1', 'Kim', ?, 0, 1, ?)`,
      [JSON.stringify(teamGrants), at],
    )
    db.run(
      `INSERT INTO credentials (id, name, kind, url, scope, secret, created_at, updated_at)
       VALUES ('c', 'work', 'gitlab', 'https://gitlab.test', ?, 'sealed', ?, ?)`,
      [JSON.stringify({ teams: ['gizmo'] }), at, at],
    )
    const kv = (key: string, value: unknown) =>
      db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [key, JSON.stringify(value)])
    kv('mcp:token:h1', { principal: { id: 'u1', grants: teamGrants } })
    kv('prefs:u1', { homeTeams: ['gizmo'] })
    kv('prefs:u2', { homeTeams: ['widgets'], repoFilter: 'all' })
    db.run(`INSERT INTO chat_threads (id, updated_at, archived, data) VALUES ('t1', ?, 0, ?)`, [
      at,
      JSON.stringify({ id: 't1', title: 'Gizmo talk', group: 'gizmo', archived: false }),
    ])
    db.run(`INSERT INTO chat_threads (id, updated_at, archived, data) VALUES ('t2', ?, 0, ?)`, [
      at,
      JSON.stringify({ id: 't2', title: 'Round', repo: 'work:acme/round/web', archived: false }),
    ])
    for (const [id, analyzer, path, group] of [
      ['j-team', 'stack', 'acme/round', 'gizmo'],
      ['j-fleet', 'stack', '*', null],
      ['j-repo', 'changelog', 'acme/round/web', null],
    ] as const)
      db.run(
        `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, group_name, options, trigger, status,
           attempts, max_attempts, run_after, created_at)
         VALUES (?, ?, 'work', ?, ?, '{}', 'manual', 'queued', 0, 3, ?, ?)`,
        [id, analyzer, path, group, at, at],
      )
    for (const [id, path] of [
      ['a-team', 'acme/round'],
      ['a-fleet', '*'],
    ] as const)
      db.run(
        `INSERT INTO analyses (id, repo_forge, repo_path, kind, created_at, data)
         VALUES (?, 'work', ?, 'stack', ?, '{}')`,
        [id, path, at],
      )
    db.run(
      `INSERT INTO ai_usage (id, at, repo_forge, repo_path, teams, task_kind, actor, provider, model,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, cost_source,
         duration_ms, turns, outcome)
       VALUES ('u-1', ?, 'work', 'acme/round/web', '["gizmo"]', 'review', 'system', 'anthropic',
         'm', 1, 1, 0, 0, 0.5, 'reported', 10, 1, 'ok')`,
      [at],
    )

    migrate(
      db,
      migrations.filter((m) => m.version <= 43),
    )
    expect(versions(db)).toContain(43)
    const json = (sql: string) => JSON.parse(db.query<{ v: string }, []>(sql).get()?.v ?? 'null')
    const ids = (sql: string) =>
      db
        .query<{ id: string }, []>(sql)
        .all()
        .map((row) => row.id)

    const forge = (id: string) =>
      db
        .query<{ data: string; version: number; updated_by: string }, [string]>(
          "SELECT data, version, updated_by FROM config_documents WHERE type = 'forge' AND id = ?",
        )
        .get(id)
    expect(JSON.parse(forge('work')?.data ?? '{}').include).toEqual([
      'acme/round/*',
      'acme/shared/*',
      'acme/tools/**',
    ])
    expect(forge('work')).toMatchObject({ version: 2, updated_by: 'system' })
    expect(JSON.parse(forge('lab')?.data ?? '{}').include).toEqual(['lab/x', 'acme/round/*'])
    expect(ids("SELECT id FROM config_history WHERE type = 'forge' ORDER BY id")).toEqual([
      'lab',
      'work',
    ])
    expect(ids("SELECT id FROM config_documents WHERE type = 'team'")).toEqual([])
    expect(json("SELECT data AS v FROM config_documents WHERE type = 'trigger'")).toEqual({
      on: 'tag',
      analyzers: ['changelog'],
      repos: ['work:acme/tools/**'],
    })
    expect(ids("SELECT id FROM config_documents WHERE type = 'trigger'")).toEqual(['tag'])
    expect(ids("SELECT id FROM config_history WHERE type = 'trigger' ORDER BY id")).toEqual(['tag'])
    const config = sqliteConfig(db)
    const ghost = { on: 'push', analyzers: ['changelog'] }
    for (const updatedAt of [at, later])
      // oxlint-disable-next-line no-await-in-loop -- the second put archives the first
      await config.put({ type: 'trigger', id: 'ghost', data: ghost, updatedAt } as never)
    expect((await config.history('trigger', 'ghost')).map((r) => r.version)).toEqual([1])
    expect(json("SELECT data AS v FROM config_documents WHERE type = 'schedule'")).toEqual({
      name: 'Nightly',
      enabled: true,
      analyzers: ['stack'],
    })

    expect(ids('SELECT id FROM settings ORDER BY id')).toEqual([
      's-policies',
      's-reach',
      's-team',
      's-trackers',
    ])
    expect(json("SELECT value AS v FROM settings WHERE id = 's-policies'")).toEqual([
      { id: 'team', name: 'Team', scope: { repos: ['work:acme/tools/**'] } },
      { id: 'plain', name: 'Plain' },
    ])
    expect(json("SELECT scope AS v FROM settings WHERE id = 's-team'")).toEqual({
      repos: ['acme/round/*'],
    })
    expect(
      db.query<{ key: string }, []>("SELECT key FROM settings WHERE id = 's-reach'").get()?.key,
    ).toBe('access.catalogReach')
    expect(json("SELECT value AS v FROM settings WHERE id = 's-trackers'")).toEqual([
      { id: 'flags', sources: [{ kind: 'files', repos: ['acme/round/*'] }, { kind: 'wiki' }] },
    ])

    const converted = [
      { scope: { repos: ['work:acme/tools/**'] }, actions: ['repos:read'] },
      { scope: { all: true }, actions: ['knowledge:read'] },
    ]
    expect(json("SELECT grants AS v FROM users WHERE id = 'u1'")).toEqual(converted)
    expect(json("SELECT value AS v FROM kv WHERE key = 'mcp:token:h1'")).toEqual({
      principal: { id: 'u1', grants: converted },
    })
    expect(json("SELECT scope AS v FROM credentials WHERE id = 'c'")).toEqual({
      repos: ['acme/round/*'],
    })
    expect(
      db.query<{ secret: string }, []>("SELECT secret FROM credentials WHERE id = 'c'").get()
        ?.secret,
    ).toBe('sealed')

    expect(json("SELECT value AS v FROM kv WHERE key = 'prefs:u1'")).toBeNull()
    expect(json("SELECT value AS v FROM kv WHERE key = 'prefs:u2'")).toEqual({ repoFilter: 'all' })
    const snapshot = json("SELECT value AS v FROM kv WHERE key = 'conversion:teams-removed'")
    expect(Object.keys(snapshot.teams).toSorted()).toEqual(['gizmo', 'widgets'])
    expect(snapshot.teams.gizmo.owns).toEqual(['acme/round/*'])

    expect(
      db
        .query<{ id: string; archived: number; data: string }, []>(
          'SELECT id, archived, data FROM chat_threads ORDER BY id',
        )
        .all()
        .map((row) => [
          row.id,
          row.archived,
          JSON.parse(row.data).group,
          JSON.parse(row.data).archived,
        ]),
    ).toEqual([
      ['t1', 1, undefined, true],
      ['t2', 0, undefined, false],
    ])
    expect(ids('SELECT id FROM jobs ORDER BY id')).toEqual(['j-fleet', 'j-repo'])
    expect(ids('SELECT id FROM analyses')).toEqual(['a-fleet'])
    expect(ids('SELECT id FROM ai_usage')).toEqual(['u-1'])
    const columns = (table: string) =>
      db
        .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name)
    expect(columns('jobs')).not.toContain('group_name')
    expect(columns('ai_usage')).not.toContain('teams')
    db.close()
  })

  test('v44 replaces panel rules and learnings with REVIEW.md tables', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 43),
    )
    const at = '2026-11-01T00:00:00.000Z'
    db.run(
      `INSERT INTO rules (id, title, body, scope, author, created_at, updated_at, version)
       VALUES ('r1', 'Round corners', 'Use the radius token.', '{"all":true}', 'jane', ?1, ?1, 1)`,
      [at],
    )
    db.run(
      `INSERT INTO learnings (id, key, text, status, origin, created_at, updated_at, data)
       VALUES ('l1', 'k', 'Be brief.', 'active', 'reply', ?1, ?1, '{}')`,
      [at],
    )
    db.run(`INSERT INTO learning_claims (key, at) VALUES ('work:a!1#2', ?)`, [at])
    const setting = (id: string, key: string) =>
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at) VALUES (?, ?, '{"all":true}', '1', 0, ?)`,
        [id, key, at],
      )
    setting('s1', 'learnings.approvalDelayDays')
    setting('s2', 'learnings.expiryDays')
    setting('s3', 'repo.tests')
    setting('s4', 'commits.conventions')
    setting('s5', 'analyzers.review')
    const grants = [
      { scope: { all: true }, actions: ['repos:read', 'knowledge:read'] },
      { scope: { repos: ['acme/**'] }, actions: ['knowledge:write'] },
    ]
    db.run(
      `INSERT INTO users (id, name, grants, disabled, session_version, created_at)
       VALUES ('u1', 'Kim', ?, 0, 1, ?)`,
      [JSON.stringify(grants), at],
    )
    const kv = (key: string, value: unknown) =>
      db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [key, JSON.stringify(value)])
    kv('mcp:token:h1', {
      id: 't1',
      toolsets: { rules: false, knowledge: true, packages: true },
      principal: { id: 'u1', grants },
    })
    kv('mcp:token:h2', { id: 't2', principal: { id: 'u1', grants: [] } })
    kv('mcp:tokens:u1', [
      { id: 't1', toolsets: { rules: false, knowledge: true, packages: true } },
      { id: 't2' },
    ])
    kv('rules:repo-files:work:acme/a:abc', { files: [] })

    migrate(db)
    expect(versions(db)).toContain(44)
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger', 'index')",
      )
      .all()
      .map((row) => row.name)
    for (const gone of [
      'rules',
      'rule_history',
      'rules_fts',
      'rules_fts_insert',
      'learnings',
      'learnings_fts',
      'learnings_fts_update',
      'learning_claims',
    ])
      expect(tables).not.toContain(gone)
    expect(tables).toEqual(
      expect.arrayContaining([
        'review_files',
        'review_file_history',
        'review_links',
        'review_links_source',
        'review_proposals',
        'review_claims',
        'review_reactions',
      ]),
    )
    const json = (sql: string) => JSON.parse(db.query<{ v: string }, []>(sql).get()?.v ?? 'null')
    expect(
      db
        .query<{ key: string }, []>('SELECT key FROM settings ORDER BY key')
        .all()
        .map((row) => row.key),
    ).toEqual(['analyzers.review'])
    const cleaned = [{ scope: { all: true }, actions: ['repos:read'] }]
    expect(json("SELECT grants AS v FROM users WHERE id = 'u1'")).toEqual(cleaned)
    expect(json("SELECT value AS v FROM kv WHERE key = 'mcp:token:h1'")).toEqual({
      id: 't1',
      principal: { id: 'u1', grants: cleaned },
    })
    expect(json("SELECT value AS v FROM kv WHERE key = 'mcp:token:h2'")).toEqual({
      id: 't2',
      principal: { id: 'u1', grants: [] },
    })
    expect(json("SELECT value AS v FROM kv WHERE key = 'mcp:tokens:u1'")).toEqual([
      { id: 't1' },
      { id: 't2' },
    ])
    expect(json("SELECT value AS v FROM kv WHERE key LIKE 'rules:repo-files:%'")).toBeNull()
    db.close()

    const { reviewSignals, reviewRules } = sqliteStore({ path })
    expect(await reviewSignals.claim('work:a!1#2', at)).toBe(false)
    expect(await reviewRules.getFile('work:acme/a')).toBeUndefined()
  })

  test('v45 adds review gates and turns merge request comment switches into review modes', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 44),
    )
    const insert = (id: string, value: unknown, secret = 0) =>
      db.run(
        `INSERT INTO settings (id, key, scope, value, secret, updated_at)
         VALUES (?, 'mergeRequests.comments', '{"all":true}', ?, ?, '2026-10-01T00:00:00.000Z')`,
        [id, JSON.stringify(value), secret],
      )
    insert('quiet', { enabled: false, reason: 'By hand' })
    insert('bare', { enabled: false })
    insert('on', { enabled: true })
    insert('sealed', 'v1:abc', 1)
    migrate(db)
    expect(versions(db)).toContain(45)
    db.close()
    const { settings, reviewGates } = sqliteStore({ path })
    const byId = Object.fromEntries(
      (await settings.list()).map((entry) => [entry.id, { key: entry.key, value: entry.value }]),
    )
    expect(byId).toMatchObject({
      quiet: { key: 'mergeRequests.review', value: { mode: 'silent', reason: 'By hand' } },
      bare: { key: 'mergeRequests.review', value: { mode: 'silent' } },
      on: { key: 'mergeRequests.review', value: { mode: 'automatic' } },
      sealed: { key: 'mergeRequests.comments' },
    })
    expect(await reviewGates.get({ forge: 'work', path: 'shapes/a' }, 1)).toBeUndefined()
  })

  test('v46 adds job progress, empty for existing jobs', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 45),
    )
    db.run(
      `INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status, attempts,
         max_attempts, run_after, created_at)
       VALUES ('j1', 'review', 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3,
         '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
    )
    migrate(db)
    expect(versions(db)).toContain(46)
    db.close()
    const { jobs } = sqliteStore({ path })
    const job = await jobs.get('j1')
    expect(job?.status).toBe('queued')
    expect(job?.progress).toBeUndefined()
  })

  test('v47 drops stored MCP token tool choices and keeps the rest', () => {
    const db = new Database(':memory:')
    migrate(
      db,
      migrations.filter((m) => m.version <= 46),
    )
    const token = { id: 't1', name: 'laptop', secretReports: 'off', toolsets: { qa: true } }
    db.run('INSERT INTO kv (key, value) VALUES (?, ?), (?, ?), (?, ?)', [
      'mcp:token:abc',
      JSON.stringify({ ...token, hash: 'abc' }),
      'mcp:tokens:u1',
      JSON.stringify([token, { id: 't2', name: 'desk' }]),
      'other',
      JSON.stringify({ toolsets: 1 }),
    ])
    migrate(db)
    const value = (key: string) =>
      JSON.parse(
        db.query<{ value: string }, [string]>('SELECT value FROM kv WHERE key = ?').get(key)!.value,
      )
    expect(value('mcp:token:abc')).toEqual({
      id: 't1',
      name: 'laptop',
      secretReports: 'off',
      hash: 'abc',
    })
    expect(value('mcp:tokens:u1')).toEqual([
      { id: 't1', name: 'laptop', secretReports: 'off' },
      { id: 't2', name: 'desk' },
    ])
    expect(value('other')).toEqual({ toolsets: 1 })
  })

  test('v48 adds the approvals tables to an existing database', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 47),
    )
    migrate(db)
    expect(versions(db)).toContain(48)
    db.close()
    const { approvals } = sqliteStore({ path })
    expect(await approvals.getFile('work:shapes/a')).toBeUndefined()
    expect(await approvals.decisions({ repo: 'work:shapes/a' })).toEqual([])
  })

  test('v50 marks users without an identity who signed in with a passkey as legacy', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hk-sqlite-')), 'store.db')
    const db = new Database(path, { create: true })
    migrate(
      db,
      migrations.filter((m) => m.version <= 49),
    )
    for (const id of ['person', 'enrolled', 'agent', 'gitlab', 'quiet'])
      db.run(
        `INSERT INTO users (id, name, grants, disabled, session_version, created_at)
         VALUES (?, ?, '[]', 0, 1, 'now')`,
        [id, id],
      )
    db.run(`INSERT INTO identities (provider, subject, user_id) VALUES ('gitlab', '7', 'gitlab')`)
    const events: [string, string, Record<string, unknown> | undefined][] = [
      ['person', 'user.login', { method: 'passkey' }],
      ['enrolled', 'passkey.registered', undefined],
      ['agent', 'user.login', { method: 'login' }],
      ['agent', 'user.login', { method: 'link' }],
      ['gitlab', 'passkey.registered', undefined],
      ['quiet', 'user.update', undefined],
    ]
    for (const [index, [target, action, details]] of events.entries())
      db.run(
        `INSERT INTO audit_events (seq, id, at, actor_id, via, action, target_type, target_id, outcome, event, prev_hash, hash)
         VALUES (?, ?, 'now', ?, 'ui', ?, 'user', ?, 'ok', ?, '', '')`,
        [
          index + 1,
          `e${index}`,
          target,
          action,
          target,
          JSON.stringify({ action, target: { type: 'user', id: target }, details }),
        ],
      )
    migrate(db)
    db.close()
    const { users } = sqliteStore({ path })
    const legacy = (await users.listUsers()).filter((u) => u.legacy).map((u) => u.id)
    expect(legacy).toEqual(['person', 'enrolled'])
  })
})
