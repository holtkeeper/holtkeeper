import { afterAll, describe, expect, test } from 'bun:test'

import { describeStoreContract } from '@holtkeeper/store/testing'
import { SQL } from 'bun'

import { type Migration, migrate, migrations } from './migrations.ts'
import { postgresStore, resolveUrl } from './postgres.ts'

const json = (value: unknown) => `'${JSON.stringify(value)}'::jsonb`

const grantsJson = (actions: string[][]) =>
  JSON.stringify(actions.map((each) => ({ scope: { all: true }, actions: each })))

const url = process.env.HOLTKEEPER_PG_URL
const run = `${process.pid}_${Date.now().toString(36)}`
let seq = 0
const schemas: string[] = []
const nextSchema = () => {
  const schema = `holtkeeper_test_${run}_${seq++}`
  schemas.push(schema)
  return schema
}

const admin = url ? new SQL(url, { max: 2 }) : undefined
afterAll(async () => {
  if (!admin) return
  await Promise.all(schemas.map((schema) => admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`))
  await admin.close()
})

describe.skipIf(!url || !admin)('postgres (HOLTKEEPER_PG_URL)', () => {
  describeStoreContract('postgres', async () => {
    const schema = nextSchema()
    const store = postgresStore({ url: url!, schema, max: 4 })
    return {
      ...store,
      async close() {
        await store.close()
        await admin!`DROP SCHEMA IF EXISTS ${admin!(schema)} CASCADE`
      },
    }
  })
})

const versions = async (schema: string) =>
  (
    (await admin!`SELECT version FROM ${admin!(`${schema}.schema_migrations`)} ORDER BY version`) as {
      version: number
    }[]
  ).map((row) => row.version)

describe.skipIf(!url || !admin)('postgres store', () => {
  test('stores started together migrate once and data survives a restart', async () => {
    const schema = nextSchema()
    const stores = Array.from({ length: 4 }, () => postgresStore({ url: url!, schema, max: 2 }))
    await Promise.all(stores.map((store) => store.ready()))
    expect(await versions(schema)).toEqual(migrations.map((m) => m.version))
    await stores[0]!.settings.put({
      id: 's1',
      key: 'llm.model',
      scope: { all: true },
      value: 'claude-opus-5-5',
      secret: false,
      updatedAt: '2026-10-01T00:00:00.000Z',
    })
    await Promise.all(stores.map((store) => store.close()))

    const reopened = postgresStore({ url: url!, schema })
    expect((await reopened.settings.get('s1'))?.value).toBe('claude-opus-5-5')
    await reopened.close()
  })

  test('migrate applies a lower version added after a higher one', async () => {
    const schema = nextSchema()
    const one: Migration = { version: 1, sql: 'CREATE TABLE a (x text)' }
    const two: Migration = { version: 2, sql: 'CREATE TABLE b (x text)' }
    const three: Migration = { version: 3, sql: 'CREATE TABLE c (x text)' }
    expect(await migrate(admin!, schema, [one, three])).toEqual([1, 3])
    expect(await migrate(admin!, schema, [one, two, three])).toEqual([2])
    expect(await migrate(admin!, schema, [one, two, three])).toEqual([])
    expect(await versions(schema)).toEqual([1, 2, 3])
  })

  test('a failing step rolls the whole migration back', async () => {
    const schema = nextSchema()
    const good: Migration = { version: 1, sql: 'CREATE TABLE a (x text)' }
    const bad: Migration = { version: 2, sql: 'CREATE TABLE b (x nonsense_type)' }
    expect(migrate(admin!, schema, [good, bad])).rejects.toThrow()
    const [row] = await admin!`SELECT to_regclass(${`${schema}.a`}) AS a`
    expect(row.a).toBeNull()
  })

  test('v35 fills merge request and phase of earlier review spend', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((m) => m.version <= 34),
    )
    await admin!.begin(async (tx) => {
      await tx`SET LOCAL search_path TO ${tx(schema)}`
      const job = (id: string, options: object, analysis: string | null, analyzer = 'review') =>
        tx`INSERT INTO jobs (id, analyzer, repo_forge, repo_path, options, trigger, status, attempts,
             max_attempts, run_after, created_at, analysis_id)
           VALUES (${id}, ${analyzer}, 'work', 'shapes/a', ${options}, 'webhook', 'done', 1, 3,
             now(), now(), ${analysis})`
      const analysis = (id: string, ref: string, at: string, mode: string) =>
        tx`INSERT INTO analyses (id, repo_forge, repo_path, kind, ref, created_at, data, metrics)
           VALUES (${id}, 'work', 'shapes/a', 'review', ${ref}, ${at}, '{}', ${{ mode }})`
      const usage = (id: string, at: string, jobId: string, kind: string, subject: string | null) =>
        tx`INSERT INTO ai_usage (id, at, repo_forge, repo_path, teams, task_kind, job_id, actor,
             subject, provider, model, input_tokens, output_tokens, cache_read_tokens,
             cache_write_tokens, cost_usd, cost_source, duration_ms, turns, outcome)
           VALUES (${id}, ${at}, 'work', 'shapes/a', '[]', ${kind}, ${jobId}, 'system', ${subject},
             'anthropic', 'm', 0, 0, 0, 0, 0.1, 'price', 0, 1, 'ok')`
      await analysis('a1', '!7', '2026-11-12T10:05:00.000Z', 'full')
      await analysis('a2', '!7', '2026-11-13T10:05:00.000Z', 'incremental')
      await analysis('a3', '!7', '2026-11-13T12:05:00.000Z', 'reply')
      await job('j1', { mergeRequest: 7 }, 'a1')
      await job('j2', { mergeRequest: 7 }, 'a2')
      await job('j3', { replies: true, mergeRequest: 7 }, 'a3')
      await job('j4', {}, null)
      await job('j5', {}, null, 'licenses')
      await usage('u1', '2026-11-12T10:00:00.000Z', 'j1', 'review', 'MR !7')
      await usage('u2', '2026-11-12T10:01:00.000Z', 'j1', 'review-verify', 'MR !7')
      await usage('u3', '2026-11-13T10:00:00.000Z', 'j2', 'review', 'MR !7')
      await usage('u4', '2026-11-13T12:00:00.000Z', 'j3', 'review', 'MR !7')
      await usage('u5', '2026-11-14T09:00:00.000Z', 'j4', 'review', 'MR !9')
      await usage('u6', '2026-11-14T09:00:00.000Z', 'j5', 'triage', null)
      await usage('u7', '2026-11-13T10:02:00.000Z', 'j2', 'triage', 'MR !7')
      await tx`UPDATE ai_usage SET phase = 'recheck', merge_request = 3 WHERE id = 'u7'`
    })
    expect(
      await migrate(
        admin!,
        schema,
        migrations.filter((step) => step.version <= 35),
      ),
    ).toEqual([35])
    const rows = await admin!`SELECT id, merge_request, phase
      FROM ${admin!(`${schema}.ai_usage`)} ORDER BY id`
    expect([...rows]).toEqual([
      { id: 'u1', merge_request: 7, phase: 'initial' },
      { id: 'u2', merge_request: 7, phase: 'initial' },
      { id: 'u3', merge_request: 7, phase: 'update' },
      { id: 'u4', merge_request: 7, phase: 'reply' },
      { id: 'u5', merge_request: 9, phase: 'initial' },
      { id: 'u6', merge_request: null, phase: null },
      { id: 'u7', merge_request: 3, phase: 'recheck' },
    ])
  })

  test('concurrent claims keep exclusive jobs alone and one job per analyzer', async () => {
    const store = postgresStore({ url: url!, schema: nextSchema(), max: 8 })
    const analyzers = ['widgets', 'widgets', 'changelog', 'licenses']
    for (let i = 0; i < 8; i++)
      // oxlint-disable-next-line no-await-in-loop -- creation order decides which job is oldest
      await store.jobs.enqueue({
        analyzer: i < 4 ? (analyzers[i] ?? 'widgets') : 'port',
        repo: { forge: 'work', path: i < 4 ? 'games/shared' : `games/fix-${i % 2}` },
        trigger: 'manual',
        createdAt: `2026-10-30T10:0${i}:00.000Z`,
      })
    const claimed = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.jobs.claim(`w${i}`, '2026-10-30T11:00:00.000Z', { exclusive: ['port'] }),
      ),
    )
    const started = claimed.flatMap((job) => (job ? [`${job.repo.path} ${job.analyzer}`] : []))
    expect(started.toSorted()).toEqual([
      'games/fix-0 port',
      'games/fix-1 port',
      'games/shared changelog',
      'games/shared licenses',
      'games/shared widgets',
    ])
    await store.close()
  })

  test('concurrent claims never start a reader next to an exclusive job', async () => {
    const store = postgresStore({ url: url!, schema: nextSchema(), max: 8 })
    for (let round = 0; round < 10; round++) {
      const path = `games/${round}`
      for (const [i, analyzer] of ['changelog', 'port', 'widgets', 'licenses'].entries())
        // oxlint-disable-next-line no-await-in-loop -- creation order decides which job is oldest
        await store.jobs.enqueue({
          analyzer,
          repo: { forge: 'work', path },
          trigger: 'manual',
          createdAt: `2026-10-30T10:0${i}:00.000Z`,
          runAfter: `2026-10-30T10:0${round % 2 ? 3 - i : i}:00.000Z`,
        })
    }
    const claimed = await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        store.jobs.claim(`w${i}`, '2026-10-30T11:00:00.000Z', { exclusive: ['port'] }),
      ),
    )
    const byRepo = Map.groupBy(
      claimed.flatMap((job) => (job ? [job] : [])),
      (job) => job.repo.path,
    )
    for (const jobs of byRepo.values()) {
      if (jobs.some((job) => job.analyzer === 'port')) expect(jobs).toHaveLength(1)
    }
    await store.close()
  })

  test('migration 9 relaxes the running-job index of an existing database', async () => {
    const schema = nextSchema()
    await migrate(admin!, schema, migrations.slice(0, 8))
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
        attempts, max_attempts, run_after, created_at)
      VALUES ('old', 'bundle', 'work', 'games/a', '{}', 'manual', 'running', 1, 3, $1, $1),
        ('next', 'depgraph', 'work', 'games/a', '{}', 'manual', 'queued', 0, 3, $1, $1)`,
      ['2026-10-30T10:00:00.000Z'],
    )
    expect(await migrate(admin!, schema)).toEqual(migrations.slice(8).map((step) => step.version))
    const store = postgresStore({ url: url!, schema })
    expect((await store.jobs.claim('w1', '2026-10-30T11:00:00.000Z'))?.id).toBe('next')
    await store.close()
  })

  test('migration 48 drops the chat tables and keeps the Slack ones', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 47),
    )
    await admin!.unsafe(
      `INSERT INTO ${schema}.chat_threads (id, updated_at, archived, data)
       VALUES ('t1', '2026-11-01T00:00:00.000Z', false, '{}'::jsonb)`,
    )
    expect(await migrate(admin!, schema)).toContain(48)
    const tables: { name: string }[] = await admin!.unsafe(
      'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1',
      [schema],
    )
    const names = tables.map((row) => row.name)
    expect(names.filter((name) => name.startsWith('chat_'))).toEqual([])
    expect(names).toEqual(expect.arrayContaining(['slack_messages', 'slack_replies']))
  })

  test('migration 21 removes what retired analyzers and settings left behind', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 20),
    )
    const at = '2026-11-01T00:00:00.000Z'
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.analyses (id, repo_forge, repo_path, kind, created_at, data)
      VALUES ('a1', 'work', 'shapes/a', 'quality', $1, '{}'),
        ('a2', 'work', 'shapes/a', 'depgraph', $1, '{}');
      `,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
        attempts, max_attempts, run_after, created_at)
      VALUES ('j1', 'warmup', 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, $1, $1),
        ('j2', 'widgets', 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, $1, $1)`,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.settings (id, key, scope, value, secret, updated_at)
      VALUES ('s1', 'analyzers.port', '{"all":true}', '{}', false, $1),
        ('s2', 'analyzers.widgets', '{"all":true}', '{}', false, $1)`,
      [at],
    )
    await admin!.unsafe(
      `INSERT INTO ${schema}.kv (key, value)
       VALUES ('digests', '[]'), ('chat:slack:policy', '{}'), ('chat:slack:connection', '{}')`,
    )
    const docs = [
      [
        'schedule',
        'mixed',
        {
          name: 'Mixed',
          enabled: true,
          analyzers: ['changelog', 'widgets', 'release-risk', 'gadgets'],
          options: { 'release-risk': { x: 1 }, widgets: { y: 2 } },
        },
      ],
      ['schedule', 'gone', { name: 'Gone', enabled: true, analyzers: ['fleet', 'delivery'] }],
      ['trigger', 'cmd', { on: 'command', command: 'port', analyzer: 'port' }],
      ['trigger', 'new-repo', { on: 'newRepo' }],
    ] as const
    for (const [type, id, data] of docs)
      // oxlint-disable-next-line no-await-in-loop -- a few rows
      await admin!.unsafe(
        `INSERT INTO ${schema}.config_documents (type, id, data, version, updated_at, updated_by)
         VALUES ($1, $2, '${JSON.stringify(data)}'::jsonb, 1, $3, 'person')`,
        [type, id, at],
      )

    expect(
      await migrate(
        admin!,
        schema,
        migrations.filter((step) => step.version <= 21),
      ),
    ).toContain(21)
    const store = postgresStore({ url: url!, schema })
    const { kv, config } = store
    if (!kv || !config) throw new Error('the postgres store has kv and config')
    expect((await store.analyses.list({})).map((record) => record.id)).toEqual(['a2'])
    expect((await store.jobs.list()).map((job) => job.id)).toEqual(['j2'])
    expect((await store.settings.list()).map((entry) => entry.id)).toEqual(['s2'])
    expect(await kv.get('digests')).toBeUndefined()
    expect(await kv.get('chat:slack:policy')).toBeUndefined()
    expect(await kv.get('chat:slack:connection')).toEqual({})
    expect(await config.get('schedule', 'gone')).toBeUndefined()
    expect(await config.get('trigger', 'cmd')).toBeUndefined()
    expect(await config.get('schedule', 'mixed')).toMatchObject({
      version: 2,
      updatedBy: 'system',
      data: { analyzers: ['widgets', 'gadgets'], options: { widgets: { y: 2 } } },
    })
    expect((await config.history('schedule', 'mixed')).map((each) => each.version)).toEqual([1])
    expect(await config.get('trigger', 'new-repo')).toMatchObject({ version: 1 })
    await store.close()
  })

  test('migration 38 removes renovate and audit fixes, retired analyzers from schedules and the tasks grant', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 37),
    )
    const at = '2026-11-01T00:00:00.000Z'
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.analyses (id, repo_forge, repo_path, kind, created_at, data)
      VALUES ('a1', 'work', 'shapes/a', 'renovate', $1, '{}'),
        ('a2', 'work', 'shapes/a', 'audit', $1, '{}');
      `,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
        attempts, max_attempts, run_after, created_at)
      VALUES ('j1', 'renovate', 'work', 'shapes/a', '{}', 'schedule', 'queued', 0, 3, $1, $1),
        ('j2', 'audit', 'work', 'shapes/a', '{}', 'vuln-index', 'queued', 0, 3, $1, $1),
        ('j3', 'audit', 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, $1, $1)`,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.settings (id, key, scope, value, secret, updated_at)
      VALUES ('s1', 'analyzers.renovate', '{"all":true}', '{}', false, $1),
        ('s2', 'audit.fix', '{"all":true}', 'true', false, $1),
        ('s3', 'audit.upgrade', '{"all":true}', '"minor"', false, $1),
        ('s4', 'analyzers.audit', '{"all":true}', '{"fix":true,"upgrade":"patch","traits":{"ssr":true}}', false, $1),
        ('s5', 'audit.allowlist', '{"all":true}', '[]', false, $1)`,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.users (id, name, grants, disabled, session_version, created_at)
      VALUES ('u1', 'Ada', '${grantsJson([['tasks:run'], ['repos:read', 'tasks:run', 'audits:read']])}'::jsonb, false, 1, $1),
        ('u2', 'Bo', '${grantsJson([['*']])}'::jsonb, false, 1, $1)`,
      [at],
    )
    const token = {
      scopes: ['release', 'tasks'],
      principal: {
        id: 'u1',
        grants: [{ scope: { repos: ['shapes/**'] }, actions: ['tasks:run'] }],
      },
    }
    const owned = [{ id: 't1', scopes: ['tasks'] }, { id: 't2', scopes: ['release'] }, { id: 't3' }]
    await admin!.unsafe(
      `INSERT INTO ${schema}.kv (key, value)
       VALUES ('mcp:token:h1', '${JSON.stringify(token)}'::jsonb),
         ('mcp:tokens:u1', '${JSON.stringify(owned)}'::jsonb)`,
    )
    const docs = [
      [
        'schedule',
        'mixed',
        {
          name: 'Mixed',
          enabled: true,
          analyzers: ['renovate', 'depgraph', 'coverage'],
          options: { renovate: { x: 1 }, 'write-task': { y: 2 }, depgraph: { z: 3 } },
        },
      ],
      ['schedule', 'renovate-nightly', { name: 'Updates', enabled: true, analyzers: ['renovate'] }],
      ['trigger', 'cmd', { on: 'command', command: 'propagate', analyzer: 'propagate' }],
      ['trigger', 'tag', { on: 'tag', analyzers: ['api-surface'] }],
    ] as const
    for (const [type, id, data] of docs)
      // oxlint-disable-next-line no-await-in-loop -- a few rows
      await admin!.unsafe(
        `INSERT INTO ${schema}.config_documents (type, id, data, version, updated_at, updated_by)
         VALUES ($1, $2, '${JSON.stringify(data)}'::jsonb, 1, $3, 'person')`,
        [type, id, at],
      )

    expect(
      await migrate(
        admin!,
        schema,
        migrations.filter((step) => step.version <= 38),
      ),
    ).toContain(38)
    const kvValue = async (key: string) =>
      (
        (await admin!.unsafe(`SELECT value FROM ${schema}.kv WHERE key = $1`, [key])) as {
          value: unknown
        }[]
      )[0]?.value
    expect(await kvValue('mcp:token:h1')).toEqual({
      scopes: ['release'],
      principal: { id: 'u1', grants: [] },
    })
    expect(await kvValue('mcp:tokens:u1')).toEqual([
      { id: 't1', scopes: [] },
      { id: 't2', scopes: ['release'] },
      { id: 't3' },
    ])
    const store = postgresStore({ url: url!, schema })
    const { kv, config } = store
    if (!kv || !config) throw new Error('the postgres store has kv and config')
    expect((await store.analyses.list({})).map((record) => record.id)).toEqual(['a2'])
    expect((await store.jobs.list()).map((job) => job.id)).toEqual(['j3'])
    expect((await store.settings.list()).map((entry) => entry.id).toSorted()).toEqual(['s4', 's5'])
    expect((await store.settings.get('s4'))?.value).toEqual({ traits: { ssr: true } })
    expect((await store.users.getUser('u1'))?.grants).toEqual([
      { scope: { all: true }, actions: ['repos:read', 'audits:read'] },
    ])
    expect((await store.users.getUser('u2'))?.grants).toEqual([
      { scope: { all: true }, actions: ['*'] },
    ])
    expect(await config.get('schedule', 'renovate-nightly')).toBeUndefined()
    expect(await config.get('trigger', 'cmd')).toBeUndefined()
    expect(await config.get('schedule', 'mixed')).toMatchObject({
      version: 2,
      updatedBy: 'system',
      data: { analyzers: ['depgraph'], options: { depgraph: { z: 3 } } },
    })
    expect(await config.get('trigger', 'tag')).toMatchObject({ version: 1, updatedBy: 'person' })
    await store.close()
  })

  test('migration 39 removes test ids, assets, ci jobs and release actions, merge policy actions and token scopes', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 38),
    )
    const at = '2026-12-01T00:00:00.000Z'
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.analyses (id, repo_forge, repo_path, kind, created_at, data)
      VALUES ('a1', 'work', 'shapes/a', 'testids', $1, '{}'),
        ('a2', 'work', 'shapes/a', 'assets', $1, '{}'),
        ('a3', 'work', 'shapes/a', 'ci-jobs', $1, '{}'),
        ('a4', 'work', 'shapes/a', 'review', $1, '{}');
      `,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.jobs (id, analyzer, repo_forge, repo_path, options, trigger, status,
        attempts, max_attempts, run_after, created_at)
      VALUES ('j1', 'testids', 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, $1, $1),
        ('j2', 'ci-jobs', 'work', 'shapes/a', '{}', 'manual', 'queued', 0, 3, $1, $1),
        ('j3', 'review', 'work', 'shapes/a', '{"mergeRequest":1,"includeChecks":"secrets, testids"}', 'manual', 'queued', 0, 3, $1, $1),
        ('j4', 'review', 'work', 'shapes/a', '{"mergeRequest":2,"includeChecks":true}', 'manual', 'queued', 0, 3, $1, $1)`,
      [at],
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.settings (id, key, scope, value, secret, updated_at)
      VALUES ('s1', 'analyzers.testids', '{"all":true}', '{}', false, $1),
        ('s2', 'assets.policy', '{"all":true}', '{}', false, $1),
        ('s3', 'analyzers.assets', '{"all":true}', '{}', false, $1),
        ('s4', 'analyzers.ci-jobs', '{"all":true}', '{}', false, $1),
        ('s5', 'releases.notify', '{"all":true}', '{"targets":[]}', false, $1),
        ('s6', 'analyzers.review', '{"all":true}', '{"includeChecks":["testids","secrets"],"maxComments":3}', false, $1),
        ('s7', 'releases', '{"all":true}', '{"enabled":true,"acceptance":"label","changelogFile":true,"gates":{},"mergeRequest":{},"deploy":{"environments":[{"name":"prod","after":"stage","confirm":false}]}}', false, $1),
        ('s8', 'mergeRequests.policies', '{"all":true}', '[{"id":"p","name":"P","actions":[{"type":"approve"},{"type":"merge","squash":true}]},{"id":"q","name":"Q"}]', false, $1)`,
      [at],
    )
    await admin!.unsafe(
      `INSERT INTO ${schema}.ci_jobs (repo_forge, repo_path, job_id, pipeline_id, name, stage, status,
         created_at, allow_failure, web_url)
       VALUES ('work', 'shapes/a', 1, 1, 'test', 'test', 'success', $1, false, '')`,
      [at],
    )
    const token = {
      scopes: ['release'],
      toolsets: { assets: true, packages: false },
      principal: {
        id: 'u1',
        grants: [
          { scope: { all: true }, actions: ['releases:read', 'releases:run'] },
          { scope: { repos: ['shapes/**'] }, actions: ['releases:run'] },
        ],
      },
    }
    const owned = [{ id: 't1', scopes: ['release'], toolsets: { assets: false } }, { id: 't2' }]
    await admin!.unsafe(
      `INSERT INTO ${schema}.kv (key, value)
       VALUES ('mcp:token:h1', '${JSON.stringify(token)}'::jsonb),
         ('mcp:tokens:u1', '${JSON.stringify(owned)}'::jsonb),
         ('release:acceptance:work:shapes/a', '{}'::jsonb),
         ('chat:live-deploys:c1', '[]'::jsonb),
         ('release:tags:work:shapes/a', '[]'::jsonb)`,
    )
    const docs = [
      [
        'schedule',
        'mixed',
        {
          name: 'Mixed',
          enabled: true,
          analyzers: ['ci-jobs', 'depgraph', 'assets'],
          options: { 'ci-jobs': { x: 1 }, testids: { y: 2 }, depgraph: { z: 3 } },
        },
      ],
      ['schedule', 'ci-nightly', { name: 'CI', enabled: true, analyzers: ['ci-jobs'] }],
      [
        'trigger',
        'mr',
        {
          on: 'mergeRequest',
          analyzers: ['review'],
          options: { review: { includeChecks: ['secrets', 'testids'] } },
        },
      ],
      ['trigger', 'tag', { on: 'tag', analyzers: ['api-surface'] }],
    ] as const
    for (const [type, id, data] of docs)
      // oxlint-disable-next-line no-await-in-loop -- a few rows
      await admin!.unsafe(
        `INSERT INTO ${schema}.config_documents (type, id, data, version, updated_at, updated_by)
         VALUES ($1, $2, '${JSON.stringify(data)}'::jsonb, 1, $3, 'person')`,
        [type, id, at],
      )

    expect(await migrate(admin!, schema)).toContain(39)
    const tables = (await admin!`SELECT tablename FROM pg_tables WHERE schemaname = ${schema}`) as {
      tablename: string
    }[]
    expect(tables.map((row) => row.tablename)).not.toContain('ci_jobs')
    const store = postgresStore({ url: url!, schema })
    const { kv, config } = store
    if (!kv || !config) throw new Error('the postgres store has kv and config')
    expect((await store.analyses.list({})).map((record) => record.id)).toEqual(['a4'])
    expect((await store.jobs.list()).map((job) => job.id).toSorted()).toEqual(['j3', 'j4'])
    expect((await store.jobs.get('j3'))?.options).toEqual({
      mergeRequest: 1,
      includeChecks: 'secrets',
    })
    expect((await store.jobs.get('j4'))?.options).toEqual({ mergeRequest: 2, includeChecks: true })
    expect((await store.settings.list()).map((entry) => entry.id).toSorted()).toEqual([
      's6',
      's7',
      's8',
    ])
    expect((await store.settings.get('s6'))?.value).toEqual({
      includeChecks: ['secrets'],
      maxComments: 3,
    })
    expect((await store.settings.get('s7'))?.value).toEqual({
      enabled: true,
      deploy: { environments: [{ name: 'prod' }] },
    })
    expect((await store.settings.get('s8'))?.value).toEqual([
      { id: 'p', name: 'P', actions: [{ type: 'approve' }] },
      { id: 'q', name: 'Q' },
    ])
    expect(await kv.get('release:acceptance:work:shapes/a')).toBeUndefined()
    expect(await kv.get('chat:live-deploys:c1')).toBeUndefined()
    expect(await kv.get('release:tags:work:shapes/a')).toEqual([])
    expect(await kv.get('mcp:token:h1')).toEqual({
      principal: { id: 'u1', grants: [{ scope: { all: true }, actions: ['releases:read'] }] },
    })
    expect(await kv.get('mcp:tokens:u1')).toEqual([{ id: 't1' }, { id: 't2' }])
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
    await store.close()
  })

  test('migration 23 adds ai usage origin and subject and indexes jobs by analysis', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 22),
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.ai_usage (id, at, repo_forge, repo_path, groups, task_kind, actor, provider,
        model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd,
        cost_source, duration_ms, turns, outcome)
      VALUES ('u1', $1, 'work', 'shapes/a', '[]', 'review', 'system', 'anthropic', 'm', 1, 1, 0, 0,
        0.5, 'reported', 10, 1, 'ok')`,
      ['2026-10-01T00:00:00.000Z'],
    )
    expect(await migrate(admin!, schema)).toContain(23)
    const indexes =
      (await admin!`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema}`) as {
        indexname: string
      }[]
    expect(indexes.map((row) => row.indexname)).toEqual(
      expect.arrayContaining(['jobs_analysis', 'ai_usage_actor_at', 'ai_usage_job']),
    )
    const store = postgresStore({ url: url!, schema })
    const [old] = await store.aiUsage.list()
    expect(old).toMatchObject({ id: 'u1', interactive: false })
    expect(old).not.toHaveProperty('subject')
    await store.close()
  })

  test('migration 29 renames ai usage groups to teams', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 28),
    )
    await admin!.unsafe(
      `
      INSERT INTO ${schema}.ai_usage (id, at, repo_forge, repo_path, groups, task_kind, actor, provider,
        model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd,
        cost_source, duration_ms, turns, outcome)
      VALUES ('u1', $1, 'work', 'shapes/a', '["widgets"]', 'review', 'system', 'anthropic', 'm', 1,
        1, 0, 0, 0.5, 'reported', 10, 1, 'ok')`,
      ['2026-10-01T00:00:00.000Z'],
    )
    expect(
      await migrate(
        admin!,
        schema,
        migrations.filter((step) => step.version <= 29),
      ),
    ).toContain(29)
    const indexes =
      (await admin!`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema}`) as {
        indexname: string
      }[]
    expect(indexes.map((row) => row.indexname)).toContain('ai_usage_teams')
    expect(await admin!.unsafe(`SELECT id, teams FROM ${schema}.ai_usage`)).toEqual([
      { id: 'u1', teams: ['widgets'] },
    ])
  })

  test('migration 33 replaces notes, guides, families and embeddings with rules and learnings', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 32),
    )
    const at = '2026-11-01T00:00:00.000Z'
    await admin!.unsafe(
      `INSERT INTO ${schema}.knowledge (id, title, body, kind, status, source, author, scope, topics,
         applies_to, evidence, tags, created_at, updated_at, version)
       VALUES ('k1', 'Round corners', 'Use the radius token.', 'convention', 'accepted', 'human',
         'jane', '{"teams":["widgets"]}', '[]', '["*"]', '[]', '', $1, $1, 1)`,
      [at],
    )
    await admin!.unsafe(
      `INSERT INTO ${schema}.learning_claims (key, at) VALUES ('work:a!1#2', $1)`,
      [at],
    )
    expect(
      await migrate(
        admin!,
        schema,
        migrations.filter((step) => step.version <= 33),
      ),
    ).toContain(33)
    const tables = (await admin!`
      SELECT table_name FROM information_schema.tables WHERE table_schema = ${schema}`) as {
      table_name: string
    }[]
    const names = tables.map((row) => row.table_name)
    for (const gone of [
      'knowledge',
      'knowledge_history',
      'guides',
      'guide_history',
      'guide_generated',
      'families',
      'embeddings',
    ])
      expect(names).not.toContain(gone)
    expect(names).toEqual(
      expect.arrayContaining(['rules', 'rule_history', 'learnings', 'learning_claims']),
    )
  })

  test('migration 31 deletes slack.reviews entries and keeps other settings', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 30),
    )
    for (const [id, key] of [
      ['s1', 'slack.reviews'],
      ['s2', 'releases.announce'],
    ])
      // oxlint-disable-next-line no-await-in-loop -- two rows
      await admin!.unsafe(
        `INSERT INTO ${schema}.settings (id, key, scope, value, secret, updated_at)
         VALUES ($1, $2, '{"all":true}', '{}', false, now())`,
        [id, key],
      )
    expect(await migrate(admin!, schema)).toContain(31)
    const store = postgresStore({ url: url!, schema })
    expect((await store.settings.list()).map((entry) => entry.key)).toEqual(['releases.announce'])
    await store.close()
  })

  test('foreign keys reject identities of unknown users', async () => {
    const store = postgresStore({ url: url!, schema: nextSchema() })
    const outcome = await store.users
      .putIdentity({ provider: 'gitlab', subject: '1', userId: 'nobody' })
      .then(
        () => 'saved',
        () => 'rejected',
      )
    expect(outcome).toBe('rejected')
    await store.close()
  })

  test('migration 40 drops passkeys and external accounts, keeps gitlab identities', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 39),
    )
    const exec = (query: string) => admin!.unsafe(query.replaceAll('$s', schema))
    await exec(`INSERT INTO $s.users (id, name, grants, disabled, session_version, created_at)
      VALUES ('u1', 'Jane', '[]', false, 0, now())`)
    await exec(`INSERT INTO $s.passkeys (id, user_id, public_key, counter, created_at)
      VALUES ('p1', 'u1', 'k', 0, 'now')`)
    await exec(`INSERT INTO $s.external_accounts (id, user_id, provider, external_id, verification, linked_by, linked_at)
      VALUES ('a1', 'u1', 'gitlab:work', '42', 'admin', 'root', now())`)
    await exec(`INSERT INTO $s.link_tokens (token_hash, user_id, purpose, expires_at)
      VALUES ('h1', 'u1', 'enroll', 'later'), ('h2', 'u1', 'recover', 'later'), ('h3', 'u1', 'login', 'later')`)
    await exec(`INSERT INTO $s.identities (provider, subject, user_id)
      VALUES ('oidc:corp', 'abc', 'u1'), ('gitlab', '42', 'u1')`)
    expect(await migrate(admin!, schema)).toContain(40)
    const tables = (await exec(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = '$s'`,
    )) as { table_name: string }[]
    const names = tables.map((row) => row.table_name)
    expect(names).not.toContain('passkeys')
    expect(names).not.toContain('external_accounts')
    expect(names).toContain('repo_access')
    expect(await exec(`SELECT token_hash FROM $s.link_tokens`)).toEqual([{ token_hash: 'h3' }])
    const store = postgresStore({ url: url!, schema })
    expect(await store.users.listIdentities('u1')).toEqual([
      { provider: 'gitlab', subject: '42', userId: 'u1' },
    ])
    await store.users.replaceRepoAccess('u1', [
      {
        userId: 'u1',
        forge: 'work',
        path: 'a/b',
        level: 30,
        source: 'sweep',
        syncedAt: '2026-10-30T09:00:00.000Z',
      },
    ])
    await store.users.removeUser('u1')
    expect(await store.users.listRepoAccessByRepo('work', 'a/b')).toEqual([])
    await store.close()
  })

  test('timestamps come back in the contract form, whatever offset they were written with', async () => {
    const store = postgresStore({ url: url!, schema: nextSchema() })
    const stored = await store.analyses.add({
      repo: { forge: 'work', path: 'games/a' },
      kind: 'audit',
      createdAt: '2026-10-01T02:30:00+02:00',
      data: {},
    })
    expect(stored.createdAt).toBe('2026-10-01T00:30:00.000Z')
    expect((await store.analyses.list())[0]?.createdAt).toBe('2026-10-01T00:30:00.000Z')
    await store.close()
  })

  test('migration 42 folds teams into fleets, scopes and grants and removes every team trace', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 41),
    )
    const at = '2026-12-01T00:00:00.000Z'
    const later = '2026-12-02T00:00:00.000Z'
    const exec = (query: string, params: unknown[] = []) =>
      admin!.unsafe(query.replaceAll('$schema', schema), params)
    const doc = (type: string, id: string, data: unknown) =>
      exec(
        `INSERT INTO $schema.config_documents (type, id, data, version, updated_at, updated_by)
         VALUES ($1, $2, ${json(data)}, 1, $3, 'person')`,
        [type, id, at],
      )
    await doc('forge', 'work', { kind: 'gitlab', url: 'https://gitlab.test', credentialId: 'c' })
    await doc('forge', 'lab', {
      kind: 'gitlab',
      url: 'https://lab.test',
      credentialId: 'c',
      include: ['lab/x'],
    })
    await doc('team', 'gizmo', {
      owns: ['acme/round/*'],
      consumes: ['work:acme/shared/*'],
      members: [],
    })
    await doc('team', 'widgets', { owns: ['work:acme/tools/**'], exclude: [], members: [] })
    await doc('trigger', 'tag', { on: 'tag', analyzers: ['changelog'], teams: ['widgets'] })
    await doc('trigger', 'ghost', { on: 'push', analyzers: ['changelog'], teams: ['ghost'] })
    await doc('schedule', 'nightly', {
      name: 'Nightly',
      enabled: true,
      analyzers: ['stack'],
      teams: [],
    })
    const setting = (id: string, key: string, scope: unknown, value: unknown, updatedAt = at) =>
      exec(
        `INSERT INTO $schema.settings (id, key, scope, value, secret, updated_at)
         VALUES ($1, $2, ${json(scope)}, ${json(value)}, false, $3)`,
        [id, key, updatedAt],
      )
    await setting('s-team', 'releases', { teams: ['gizmo'] }, { enabled: true }, later)
    await setting('s-dup', 'releases', { repos: ['acme/round/*'] }, { enabled: false })
    await setting('s-ghost', 'releases', { teams: ['ghost'] }, { enabled: true })
    await setting('s-reach', 'access.crossTeam', { all: true }, 'metadata')
    await setting('s-trackers', 'trackers', { all: true }, [
      {
        id: 'flags',
        sources: [
          { kind: 'files', teams: ['gizmo'] },
          { kind: 'files', teams: ['ghost'] },
          { kind: 'wiki' },
        ],
      },
    ])
    await setting('s-policies', 'mergeRequests.policies', { all: true }, [
      { id: 'team', name: 'Team', scope: { teams: ['widgets'] } },
      { id: 'ghost', name: 'Ghost', scope: { teams: ['ghost'] } },
      { id: 'plain', name: 'Plain' },
    ])
    const teamGrants = [
      { scope: { teams: ['widgets'] }, actions: ['repos:read'] },
      { scope: { teams: ['ghost'] }, actions: ['ai:read'] },
      { scope: { all: true }, actions: ['knowledge:read'] },
    ]
    await exec(
      `INSERT INTO $schema.users (id, name, grants, disabled, session_version, created_at)
       VALUES ('u1', 'Kim', ${json(teamGrants)}, false, 1, $1)`,
      [at],
    )
    await exec(
      `INSERT INTO $schema.credentials (id, name, kind, url, scope, secret, created_at, updated_at)
       VALUES ('c', 'work', 'gitlab', 'https://gitlab.test', ${json({ teams: ['gizmo'] })}, 'sealed', $1, $1)`,
      [at],
    )
    const kv = (key: string, value: unknown) =>
      exec(`INSERT INTO $schema.kv (key, value) VALUES ($1, ${json(value)})`, [key])
    await kv('mcp:token:h1', { principal: { id: 'u1', grants: teamGrants } })
    await kv('prefs:u1', { homeTeams: ['gizmo'] })
    await kv('prefs:u2', { homeTeams: ['widgets'], repoFilter: 'all' })
    const thread = (id: string, data: unknown) =>
      exec(
        `INSERT INTO $schema.chat_threads (id, updated_at, archived, data)
         VALUES ($1, $2, false, ${json(data)})`,
        [id, at],
      )
    await thread('t1', { id: 't1', title: 'Gizmo talk', group: 'gizmo', archived: false })
    await thread('t2', { id: 't2', title: 'Round', repo: 'work:acme/round/web', archived: false })
    for (const [id, analyzer, path, group] of [
      ['j-team', 'stack', 'acme/round', 'gizmo'],
      ['j-fleet', 'stack', '*', null],
      ['j-repo', 'changelog', 'acme/round/web', null],
    ] as const)
      // oxlint-disable-next-line no-await-in-loop -- a few rows
      await exec(
        `INSERT INTO $schema.jobs (id, analyzer, repo_forge, repo_path, group_name, options, trigger,
           status, attempts, max_attempts, run_after, created_at)
         VALUES ($1, $2, 'work', $3, $4, '{}', 'manual', 'queued', 0, 3, $5, $5)`,
        [id, analyzer, path, group, at],
      )
    await exec(
      `INSERT INTO $schema.analyses (id, repo_forge, repo_path, kind, created_at, data)
       VALUES ('a-team', 'work', 'acme/round', 'stack', $1, '{}'),
         ('a-fleet', 'work', '*', 'stack', $1, '{}')`,
      [at],
    )
    await exec(
      `INSERT INTO $schema.ai_usage (id, at, repo_forge, repo_path, teams, task_kind, actor, provider,
         model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd,
         cost_source, duration_ms, turns, outcome, interactive)
       VALUES ('u-1', $1, 'work', 'acme/round/web', '["gizmo"]', 'review', 'system', 'anthropic',
         'm', 1, 1, 0, 0, 0.5, 'reported', 10, 1, 'ok', false)`,
      [at],
    )

    expect(
      await migrate(
        admin!,
        schema,
        migrations.filter((step) => step.version <= 42),
      ),
    ).toEqual([42])
    const one = async <T>(query: string) => ((await exec(query)) as T[])[0]
    const ids = async (query: string) =>
      ((await exec(query)) as { id: string }[]).map((row) => row.id)

    const forge = (id: string) =>
      one<{ data: { include?: string[] }; version: number; updated_by: string }>(
        `SELECT data, version, updated_by FROM $schema.config_documents
         WHERE type = 'forge' AND id = '${id}'`,
      )
    expect(await forge('work')).toMatchObject({
      data: { include: ['acme/round/*', 'acme/shared/*', 'acme/tools/**'] },
      version: 2,
      updated_by: 'system',
    })
    expect((await forge('lab'))?.data.include).toEqual(['lab/x', 'acme/round/*'])
    expect(
      await ids("SELECT id FROM $schema.config_history WHERE type = 'forge' ORDER BY id"),
    ).toEqual(['lab', 'work'])
    expect(await ids("SELECT id FROM $schema.config_documents WHERE type = 'team'")).toEqual([])
    const data = async (type: string) =>
      (
        await one<{ data: unknown }>(
          `SELECT data FROM $schema.config_documents WHERE type = '${type}'`,
        )
      )?.data
    expect(await data('trigger')).toEqual({
      on: 'tag',
      analyzers: ['changelog'],
      repos: ['work:acme/tools/**'],
    })
    expect(await data('schedule')).toEqual({ name: 'Nightly', enabled: true, analyzers: ['stack'] })
    expect(await ids("SELECT id FROM $schema.config_documents WHERE type = 'trigger'")).toEqual([
      'tag',
    ])
    expect(
      await ids("SELECT id FROM $schema.config_history WHERE type = 'trigger' ORDER BY id"),
    ).toEqual(['tag'])
    await doc('trigger', 'ghost', { on: 'push', analyzers: ['changelog'] })
    await exec(
      `INSERT INTO $schema.config_history (type, id, version, data, updated_at, updated_by)
       SELECT type, id, version, data, updated_at, updated_by FROM $schema.config_documents
       WHERE type = 'trigger' AND id = 'ghost'`,
    )

    expect(await ids('SELECT id FROM $schema.settings ORDER BY id')).toEqual([
      's-policies',
      's-reach',
      's-team',
      's-trackers',
    ])
    const settingRow = (id: string) =>
      one<{ key: string; scope: unknown; value: unknown }>(
        `SELECT key, scope, value FROM $schema.settings WHERE id = '${id}'`,
      )
    expect((await settingRow('s-team'))?.scope).toEqual({ repos: ['acme/round/*'] })
    expect((await settingRow('s-reach'))?.key).toBe('access.catalogReach')
    expect((await settingRow('s-policies'))?.value).toEqual([
      { id: 'team', name: 'Team', scope: { repos: ['work:acme/tools/**'] } },
      { id: 'plain', name: 'Plain' },
    ])
    expect((await settingRow('s-trackers'))?.value).toEqual([
      { id: 'flags', sources: [{ kind: 'files', repos: ['acme/round/*'] }, { kind: 'wiki' }] },
    ])

    const converted = [
      { scope: { repos: ['work:acme/tools/**'] }, actions: ['repos:read'] },
      { scope: { all: true }, actions: ['knowledge:read'] },
    ]
    expect(
      (await one<{ grants: unknown }>("SELECT grants FROM $schema.users WHERE id = 'u1'"))?.grants,
    ).toEqual(converted)
    const kvValue = async (key: string) =>
      (await one<{ value: unknown }>(`SELECT value FROM $schema.kv WHERE key = '${key}'`))?.value
    expect(await kvValue('mcp:token:h1')).toEqual({ principal: { id: 'u1', grants: converted } })
    expect(
      await one<{ scope: unknown; secret: string }>(
        "SELECT scope, secret FROM $schema.credentials WHERE id = 'c'",
      ),
    ).toEqual({ scope: { repos: ['acme/round/*'] }, secret: 'sealed' })
    expect(await kvValue('prefs:u1')).toBeUndefined()
    expect(await kvValue('prefs:u2')).toEqual({ repoFilter: 'all' })
    const snapshot = (await kvValue('conversion:teams-removed')) as {
      teams: Record<string, { owns: string[] }>
    }
    expect(Object.keys(snapshot.teams).toSorted()).toEqual(['gizmo', 'widgets'])
    expect(snapshot.teams.gizmo?.owns).toEqual(['acme/round/*'])

    const threads = (await exec(
      'SELECT id, archived, data FROM $schema.chat_threads ORDER BY id',
    )) as { id: string; archived: boolean; data: { group?: string; archived: boolean } }[]
    expect(threads.map((row) => [row.id, row.archived, row.data.group, row.data.archived])).toEqual(
      [
        ['t1', true, undefined, true],
        ['t2', false, undefined, false],
      ],
    )
    expect(await ids('SELECT id FROM $schema.jobs ORDER BY id')).toEqual(['j-fleet', 'j-repo'])
    expect(await ids('SELECT id FROM $schema.analyses')).toEqual(['a-fleet'])
    expect(await ids('SELECT id FROM $schema.ai_usage')).toEqual(['u-1'])
    const columns = async (table: string) =>
      (
        (await admin!`SELECT column_name FROM information_schema.columns
          WHERE table_schema = ${schema} AND table_name = ${table}`) as { column_name: string }[]
      ).map((row) => row.column_name)
    expect(await columns('jobs')).not.toContain('group_name')
    expect(await columns('ai_usage')).not.toContain('teams')
  })
  test('migration 43 replaces panel rules and learnings with REVIEW.md tables', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 42),
    )
    const at = '2026-12-01T00:00:00.000Z'
    const exec = (query: string, params: unknown[] = []) =>
      admin!.unsafe(query.replaceAll('$schema', schema), params)
    await exec(
      `INSERT INTO $schema.rules (id, title, body, scope, author, created_at, updated_at, version)
       VALUES ('r1', 'Round corners', 'Use the radius token.', '{"all":true}', 'jane', $1, $1, 1)`,
      [at],
    )
    await exec(
      `INSERT INTO $schema.learnings (id, key, text, status, origin, created_at, updated_at, data)
       VALUES ('l1', 'k', 'Be brief.', 'active', 'reply', $1, $1, '{}')`,
      [at],
    )
    await exec(`INSERT INTO $schema.learning_claims (key, at) VALUES ('work:a!1#2', $1)`, [at])
    for (const [id, key] of [
      ['s1', 'learnings.approvalDelayDays'],
      ['s2', 'learnings.expiryDays'],
      ['s3', 'repo.tests'],
      ['s4', 'commits.conventions'],
      ['s5', 'analyzers.review'],
    ])
      await exec(
        `INSERT INTO $schema.settings (id, key, scope, value, secret, updated_at)
         VALUES ($1, $2, '{"all":true}', '1', false, $3)`,
        [id, key, at],
      )
    const grants = [
      { scope: { all: true }, actions: ['repos:read', 'knowledge:read'] },
      { scope: { repos: ['acme/**'] }, actions: ['knowledge:write'] },
    ]
    await exec(
      `INSERT INTO $schema.users (id, name, grants, disabled, session_version, created_at)
       VALUES ('u1', 'Kim', ${json(grants)}, false, 1, $1)`,
      [at],
    )
    const kv = (key: string, value: unknown) =>
      exec(`INSERT INTO $schema.kv (key, value) VALUES ($1, ${json(value)})`, [key])
    await kv('mcp:token:h1', {
      id: 't1',
      toolsets: { rules: false, knowledge: true, packages: true },
      principal: { id: 'u1', grants },
    })
    await kv('mcp:token:h2', { id: 't2', principal: { id: 'u1', grants: [] } })
    await kv('mcp:tokens:u1', [
      { id: 't1', toolsets: { rules: false, knowledge: true, packages: true } },
      { id: 't2' },
    ])
    await kv('rules:repo-files:work:acme/a:abc', { files: [] })

    expect(await migrate(admin!, schema)).toContain(43)
    const tables = (await admin!`
      SELECT table_name FROM information_schema.tables WHERE table_schema = ${schema}`) as {
      table_name: string
    }[]
    const names = tables.map((row) => row.table_name)
    for (const gone of ['rules', 'rule_history', 'learnings', 'learning_claims'])
      expect(names).not.toContain(gone)
    expect(names).toEqual(
      expect.arrayContaining([
        'review_files',
        'review_file_history',
        'review_links',
        'review_proposals',
        'review_claims',
        'review_reactions',
      ]),
    )
    const rows = async <T>(query: string) => (await exec(query)) as T[]
    expect(
      (await rows<{ key: string }>('SELECT key FROM $schema.settings ORDER BY key')).map(
        (row) => row.key,
      ),
    ).toEqual(['analyzers.review'])
    const cleaned = [{ scope: { all: true }, actions: ['repos:read'] }]
    expect(
      (await rows<{ grants: unknown }>("SELECT grants FROM $schema.users WHERE id = 'u1'"))[0]
        ?.grants,
    ).toEqual(cleaned)
    const kvValue = async (key: string) =>
      (await rows<{ value: unknown }>(`SELECT value FROM $schema.kv WHERE key = '${key}'`))[0]
        ?.value
    expect(await kvValue('mcp:token:h1')).toEqual({
      id: 't1',
      principal: { id: 'u1', grants: cleaned },
    })
    expect(await kvValue('mcp:token:h2')).toEqual({ id: 't2', principal: { id: 'u1', grants: [] } })
    expect(await kvValue('mcp:tokens:u1')).toEqual([{ id: 't1' }, { id: 't2' }])
    expect(await kvValue('rules:repo-files:work:acme/a:abc')).toBeUndefined()

    const store = postgresStore({ url: url!, schema })
    expect(await store.reviewSignals.claim('work:a!1#2', at)).toBe(false)
    expect(await store.reviewRules.getFile('work:acme/a')).toBeUndefined()
    await store.close()
  })

  test('migration 46 drops stored MCP token tool choices and keeps the rest', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 45),
    )
    const exec = (query: string, params: unknown[] = []) =>
      admin!.unsafe(query.replaceAll('$schema', schema), params)
    const kv = (key: string, value: unknown) =>
      exec(`INSERT INTO $schema.kv (key, value) VALUES ($1, ${json(value)})`, [key])
    const token = { id: 't1', name: 'laptop', secretReports: 'off', toolsets: { qa: true } }
    await kv('mcp:token:abc', { ...token, hash: 'abc' })
    await kv('mcp:tokens:u1', [token, { id: 't2', name: 'desk' }])
    await kv('mcp:tokens:u2', [{ id: 't3' }])
    await kv('other', { toolsets: 1 })

    expect(await migrate(admin!, schema)).toContain(46)
    const value = async (key: string) =>
      (
        (await exec('SELECT value FROM $schema.kv WHERE key = $1', [key])) as { value: unknown }[]
      )[0]?.value
    expect(await value('mcp:token:abc')).toEqual({
      id: 't1',
      name: 'laptop',
      secretReports: 'off',
      hash: 'abc',
    })
    expect(await value('mcp:tokens:u1')).toEqual([
      { id: 't1', name: 'laptop', secretReports: 'off' },
      { id: 't2', name: 'desk' },
    ])
    expect(await value('mcp:tokens:u2')).toEqual([{ id: 't3' }])
    expect(await value('other')).toEqual({ toolsets: 1 })
  })

  test('migration 49 marks users without an identity who signed in with a passkey as legacy', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 48),
    )
    const exec = (query: string, params: unknown[] = []) =>
      admin!.unsafe(query.replaceAll('$schema', schema), params)
    for (const id of ['person', 'enrolled', 'agent', 'gitlab', 'quiet'])
      await exec(
        `INSERT INTO $schema.users (id, name, grants, disabled, session_version, created_at)
         VALUES ($1, $1, '[]', false, 1, now())`,
        [id],
      )
    await exec(
      `INSERT INTO $schema.identities (provider, subject, user_id) VALUES ('gitlab', '7', 'gitlab')`,
    )
    const events: [string, string, Record<string, unknown> | undefined][] = [
      ['person', 'user.login', { method: 'passkey' }],
      ['enrolled', 'passkey.registered', undefined],
      ['agent', 'user.login', { method: 'login' }],
      ['agent', 'user.login', { method: 'link' }],
      ['gitlab', 'passkey.registered', undefined],
      ['quiet', 'user.update', undefined],
    ]
    for (const [index, [target, action, details]] of events.entries())
      // oxlint-disable-next-line no-await-in-loop -- seq must follow insertion order
      await exec(
        `INSERT INTO $schema.audit_events (seq, id, at, actor_id, action, target_type, target_id, outcome, via, event)
         VALUES ($1, $2, now(), $3, $4, 'user', $3, 'ok', 'ui', ${json({ action, details })})`,
        [index + 1, `e${index}`, target, action],
      )
    expect(await migrate(admin!, schema)).toContain(49)
    const store = postgresStore({ url: url!, schema })
    const legacy = (await store.users.listUsers()).filter((u) => u.legacy).map((u) => u.id)
    expect(legacy).toEqual(['person', 'enrolled'])
    await store.close()
  })

  test('migration 50 adds the rules page kind and turns silent gates into no-offer ones', async () => {
    const schema = nextSchema()
    await migrate(
      admin!,
      schema,
      migrations.filter((step) => step.version <= 49),
    )
    const exec = (query: string) => admin!.unsafe(query.replaceAll('$schema', schema))
    await exec(
      `INSERT INTO $schema.review_files (repo, text, use_virtual, version, updated_at, updated_by)
       VALUES ('work:acme/widget', '- Old.', true, 1, now(), 'u1')`,
    )
    await exec(
      `INSERT INTO $schema.review_gates (forge, repo, merge_request, level, requests, created_at, updated_at)
       VALUES ('work', 'acme/widget', 3, 'silent', 0, now(), now())`,
    )
    expect(await migrate(admin!, schema)).toContain(50)
    const store = postgresStore({ url: url!, schema })
    expect(await store.reviewRules.getFile('work:acme/widget')).toMatchObject({ kind: 'virtual' })
    expect(await store.reviewGates.get({ forge: 'work', path: 'acme/widget' }, 3)).toMatchObject({
      level: 'no-offer',
    })
    await store.close()
  })
})

describe('postgres store without a database', () => {
  test('creating a store does not connect or read the URL', async () => {
    const store = postgresStore({ url: { env: 'HOLTKEEPER_PG_TEST_UNSET_VARIABLE' } })
    expect(store.ready()).rejects.toThrow('HOLTKEEPER_PG_TEST_UNSET_VARIABLE is not set')
    await store.close()
  })

  test('rejects schema names that need quoting', () => {
    expect(() => postgresStore({ url: 'postgres://x', schema: 'Bad-Name' })).toThrow('schema')
  })

  test('resolveUrl reads literals and environment references', () => {
    process.env.HOLTKEEPER_PG_TEST_URL = 'postgres://from-env'
    expect(resolveUrl('postgres://literal')).toBe('postgres://literal')
    expect(resolveUrl({ env: 'HOLTKEEPER_PG_TEST_URL' })).toBe('postgres://from-env')
    delete process.env.HOLTKEEPER_PG_TEST_URL
  })
})
