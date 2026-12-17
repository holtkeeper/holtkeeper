import type { ManageRole } from '@holtkeeper/access'
import { waibee } from '@holtkeeper/ai-waibee'
import { gitlabSignIn } from '@holtkeeper/auth-gitlab'
import { usersAuth } from '@holtkeeper/auth-users'
import { defineConfig } from '@holtkeeper/core'
import { env } from '@holtkeeper/forge'
import { postgresStore } from '@holtkeeper/store-postgres'
import { sqliteStore } from '@holtkeeper/store-sqlite'

/**
 * Container config shared by `deploy/docker-compose.yml` and the Helm chart. Mounted read-only at
 * /app/config/holtkeeper.config.ts; every secret comes from the environment. It holds only
 * infrastructure: forges, groups, triggers, analyzer options and budgets are set in the panel.
 *
 * - `HOLTKEEPER_DATABASE_URL` set: Postgres (required for more than one process), else SQLite in /data.
 * - `HOLTKEEPER_S3_BUCKET` set: artifacts in any S3-compatible storage (required for more than one process), else /data.
 *   Optional `HOLTKEEPER_S3_QUOTA` (bytes) is the space the bucket offers, shown against usage in Settings › System.
 * - People sign in with GitLab (`HOLTKEEPER_GITLAB_OAUTH_URL`, default https://gitlab.com, plus
 *   `HOLTKEEPER_GITLAB_OAUTH_CLIENT_ID` and `HOLTKEEPER_GITLAB_OAUTH_CLIENT_SECRET`); the OAuth
 *   application's redirect URI is `${HOLTKEEPER_PUBLIC_URL}/api/auth/gitlab/callback`.
 *   `HOLTKEEPER_SUPER_ADMINS` lists GitLab usernames that administer everything;
 *   `HOLTKEEPER_MANAGE_ROLE` (reporter, developer, maintainer, owner; default developer) is the
 *   GitLab role that manages a repository in Holtkeeper.
 * - Waibee Router is available as an AI provider; `WAIBEE_API_KEY` set lists its catalog with that
 *   account's prices, else the bundled snapshot.
 * - `HOLTKEEPER_EGRESS_PROXY` set: job commands reach the network through that proxy, trusting the
 *   CA in `HOLTKEEPER_EGRESS_CA`, except for the hosts in `HOLTKEEPER_EGRESS_NO_PROXY` (the
 *   chart's `egressProxy` sets them). `HOLTKEEPER_EGRESS_SECRET` set: web serves the proxy the
 *   rules for panel GitLab forges ("Packages for jobs", on unless switched off), and with
 *   `HOLTKEEPER_EGRESS_CACHE` (the proxy's URL) shows its download cache under Caches.
 */
const multiProcess = Boolean(process.env.HOLTKEEPER_DATABASE_URL)
const port = Number(process.env.HOLTKEEPER_PORT ?? 7420)
const publicUrl = process.env.HOLTKEEPER_PUBLIC_URL
const secureCookies = process.env.HOLTKEEPER_INSECURE_COOKIES !== '1'
const egressProxy = process.env.HOLTKEEPER_EGRESS_PROXY
const egressCa = process.env.HOLTKEEPER_EGRESS_CA
const egressNoProxy = process.env.HOLTKEEPER_EGRESS_NO_PROXY?.split(',').filter(Boolean)

const store = multiProcess
  ? postgresStore({ url: env('HOLTKEEPER_DATABASE_URL') })
  : sqliteStore({ path: '/data/holtkeeper.db' })

function auth() {
  if (!publicUrl) throw new Error('GitLab sign-in needs HOLTKEEPER_PUBLIC_URL')
  return usersAuth({
    store: store.users,
    audit: store.audit,
    kv: store.kv,
    sessionSecret: env('HOLTKEEPER_SESSION_SECRET'),
    origin: publicUrl,
    secureCookies,
    signIn: gitlabSignIn({
      url: process.env.HOLTKEEPER_GITLAB_OAUTH_URL ?? 'https://gitlab.com',
      clientId: env('HOLTKEEPER_GITLAB_OAUTH_CLIENT_ID'),
      clientSecret: env('HOLTKEEPER_GITLAB_OAUTH_CLIENT_SECRET'),
      writeAccess: process.env.HOLTKEEPER_GITLAB_OAUTH_WRITE === 'true',
    }),
    superAdmins: (process.env.HOLTKEEPER_SUPER_ADMINS ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    manageRole: (process.env.HOLTKEEPER_MANAGE_ROLE ?? 'developer') as ManageRole,
  })
}

export default defineConfig({
  ai: { providers: [waibee()] },
  server: {
    auth: auth(),
    store,
    ...(multiProcess ? {} : { databasePath: '/data/holtkeeper.db' }),
    vaultKey: env('HOLTKEEPER_VAULT_KEY'),
    hostname: '0.0.0.0',
    port,
    ...(publicUrl ? { publicUrl } : {}),
    ...(process.env.HOLTKEEPER_EGRESS_SECRET
      ? {
          egress: {
            secret: env('HOLTKEEPER_EGRESS_SECRET'),
            ...(process.env.HOLTKEEPER_EGRESS_CACHE
              ? { proxy: process.env.HOLTKEEPER_EGRESS_CACHE }
              : {}),
          },
        }
      : {}),
    artifacts: process.env.HOLTKEEPER_S3_BUCKET
      ? {
          kind: 's3',
          bucket: process.env.HOLTKEEPER_S3_BUCKET,
          accessKeyId: env('HOLTKEEPER_S3_ACCESS_KEY_ID'),
          secretAccessKey: env('HOLTKEEPER_S3_SECRET_ACCESS_KEY'),
          ...(process.env.HOLTKEEPER_S3_ENDPOINT
            ? { endpoint: process.env.HOLTKEEPER_S3_ENDPOINT }
            : {}),
          ...(process.env.HOLTKEEPER_S3_REGION ? { region: process.env.HOLTKEEPER_S3_REGION } : {}),
          ...(process.env.HOLTKEEPER_S3_QUOTA
            ? { quotaBytes: Number(process.env.HOLTKEEPER_S3_QUOTA) }
            : {}),
        }
      : { kind: 'fs', dir: '/data/artifacts' },
    retention: { days: 90 },
  },
  jobs: {
    // Each worker pod is the sandbox: jobs run in it with the repository's tool versions.
    execution: {
      mode: 'mise',
      ...(egressProxy
        ? {
            egress: {
              url: egressProxy,
              ...(egressCa ? { caFile: egressCa } : {}),
              ...(egressNoProxy?.length ? { noProxy: egressNoProxy } : {}),
            },
          }
        : {}),
    },
    cacheDir: '/workspace/cache',
    concurrency: 2,
    webhookSecret: env('HOLTKEEPER_WEBHOOK_SECRET'),
  },
  limits: { distributed: multiProcess },
})
