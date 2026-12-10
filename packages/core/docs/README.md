# @holtkeeper/core

Configuration and repository resolution. Everything else in Holtkeeper builds on this package.

## Configuration

A configuration is a TypeScript module whose default export is passed through `defineConfig`. It holds infrastructure only; forges, repository traits, schedules, triggers and every other setting are panel documents and settings in the store ([@holtkeeper/managed-config](../../managed-config/docs/README.md)).

```ts
import { gitlabSignIn } from '@holtkeeper/auth-gitlab'
import { usersAuth } from '@holtkeeper/auth-users'
import { defineConfig, env } from '@holtkeeper/core'
import { postgresStore } from '@holtkeeper/store-postgres'

const store = postgresStore({ url: env('DATABASE_URL') })

export default defineConfig({
  server: {
    auth: usersAuth({
      store: store.users,
      audit: store.audit,
      kv: store.kv,
      sessionSecret: env('SESSION_SECRET'),
      origin: 'https://keeper.example.com',
      signIn: gitlabSignIn({
        url: 'https://gitlab.example.com',
        clientId: env('GITLAB_OAUTH_CLIENT_ID'),
        clientSecret: env('GITLAB_OAUTH_CLIENT_SECRET'),
      }),
      superAdmins: ['ann.admin'],
    }),
    store,
    vaultKey: env('VAULT_KEY'),
  },
  jobs: { execution: { mode: 'mise' }, concurrency: 2, webhookSecret: env('WEBHOOK_SECRET') },
  limits: { distributed: true },
})
```

| Field    | Description                                                                                                                                                                                                                                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server` | Sign-in, store, vault key, listener, `publicUrl`, artifacts and their retention, the egress rules secret, credential rotation, `secretReports` (default `true`; `false` turns off secret reports, see [@holtkeeper/secret-reports](../../secret-reports/docs/README.md)); see [@holtkeeper/server](../../../apps/server/docs/README.md). |
| `jobs`   | The worker: `execution` (mode, image, limits, egress proxy, environment allowlist), `concurrency`, `prioritySlots`, `cacheDir`, `timeoutMinutes`, and the shared `webhookSecret`. Always present after parsing.                                                                                                                          |
| `limits` | `distributed`: keep credential limiter counters in the store so several processes share them.                                                                                                                                                                                                                                            |
| `ai`     | `providers`: AI provider plugins (`AiProviderPlugin` of [@holtkeeper/agent](../../agent/docs/README.md#provider-plugins)) that `ai-sdk` credentials may name by `package`, each package once.                                                                                                                                            |
| `dryRun` | When `true`, jobs report what they would do without changing anything. Default `false`.                                                                                                                                                                                                                                                  |

### Removed keys

`removedConfigKeys` lists what a config file no longer takes, with where it is edited now (the panel place and its path from [@holtkeeper/web-paths](../../web-paths/docs/README.md), e.g. `Settings › Integrations, /settings/integrations`): `forges`, `groups`, `teams`, `repos`, `plugins`, `jobs.schedules`, `jobs.onTag`, `jobs.onPush`, `jobs.onMergeRequest`, `jobs.onNewRepo`, `jobs.onLabel`, `jobs.commands`, `jobs.botUsername` and `jobs.webhooks`. `parseConfigFile` and `loadConfig` warn once per such key (through `warn`, default `console.warn`) and ignore it; nothing is imported.

### Effective config

`HoltkeeperConfig` is what the server runs on: the file config plus `forges`, `repos` (traits by path glob) and the `jobs` entries panel documents produce (`schedules`, `onTag`, `onPush`, `onMergeRequest`, `onNewRepo`, `onLabel`, `commands`, `botUsernames` by forge id, `webhooks` by forge id). `@holtkeeper/managed-config` builds it; `parseConfig` validates one. Globs follow `Bun.Glob`: `*` stays within one path segment, `**` crosses segments. `games/*` matches `games/app-x` but not `games/web/app-x`.

### Path patterns and the fleet

Repositories are organised by the forge's own folders; there are no teams or groups (see [path patterns](../../access/docs/README.md#path-patterns) and [My activity](../../../docs/activity.md), which replaced teams in repository lists). Schedules and the `onTag`, `onPush`, `onMergeRequest` and `onNewRepo` triggers take `repos` (path patterns, optionally forge-qualified, e.g. `acme/*/game-frontend`); every repository is covered when it is absent. Fleet-scope analyzers of a schedule or `onTag` run once per forge.

**Fleet.** The repositories Holtkeeper works on are those matching `fleetPatterns(config, forge)`: the forge document's `include` globs (`fleet.<forge>`) minus its `exclude`. Includes must start with a literal namespace (`acme/**`, not `**/web`), because listing walks forge namespaces; excludes may be anything.

### Secrets

`env('NAME')` stores a reference to an environment variable. It is read when the value is used, not when the config loads, so a config validates without secrets.

### Validation

`loadConfig(file, { warn? })` imports the module and validates it with `parseConfigFile(value, { warn? })`; both throw `ConfigError` with every problem listed by path (for example the same AI provider package added twice). `parseConfig(value)` validates an effective config and also reports:

- unknown forges in forge-qualified patterns (schedules, triggers);
- fleet includes that do not start with a namespace;
- schedules defined twice and invalid cron, intervals, time zones or windows.

## Resolution

`resolveRepo(config, { forge, path })` answers "what applies to this repository":

- `traits` — merged traits from matching `repos` entries.
