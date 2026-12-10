import {
  adminGrants,
  createUser,
  findUser,
  issueUserLink,
  type ManageOptions,
  viewerGrants,
} from '@holtkeeper/auth-users'
import type { HoltkeeperFileConfig } from '@holtkeeper/core'
import type { User } from '@holtkeeper/store'

import { UsageError, parseDuration } from './serve.ts'

/** Raw `users` flags as `parseArgs` returns them. */
export interface UsersFlags {
  admin?: boolean | undefined
  ttl?: string | undefined
  json?: boolean | undefined
}

const describe = (user: User) =>
  [
    user.id,
    user.name,
    user.email ?? '-',
    user.grants.some((grant) => 'all' in grant.scope && grant.actions.includes('*'))
      ? 'admin'
      : `${user.grants.length} grant(s)`,
    user.disabled ? 'disabled' : 'enabled',
  ].join('\t')

/**
 * `holtkeeper users <list | add <name> | login-link <user>>` against the config's store, as
 * `cli` in the audit log. `add` creates an agent account (viewer, or admin with `--admin`);
 * `login-link` signs an agent in once at `server.publicUrl` and refuses GitLab-backed people.
 */
export async function usersCommand(
  config: HoltkeeperFileConfig,
  args: string[],
  flags: UsersFlags,
  out: (line: string) => void,
): Promise<number> {
  const server = config.server
  if (!server) throw new UsageError('users needs a config with a server section')
  const store = server.store
  const manage: ManageOptions = { store: store.users, audit: store.audit, actor: 'cli' }
  const [action, target] = args
  try {
    switch (action) {
      case 'list': {
        const users = await store.users.listUsers()
        if (flags.json) out(JSON.stringify(users, null, 2))
        else for (const user of users) out(describe(user))
        return 0
      }
      case 'add': {
        if (!target) throw new UsageError('users add expects a name, e.g. users add Claude --admin')
        const user = await createUser(manage, {
          name: target,
          grants: flags.admin ? adminGrants : viewerGrants,
        })
        out(flags.json ? JSON.stringify(user, null, 2) : describe(user))
        return 0
      }
      case 'login-link': {
        if (!target) throw new UsageError('users login-link expects a user id, email or name')
        if (!server.publicUrl) throw new UsageError('users login-link needs server.publicUrl')
        const user = await findUser(store.users, target)
        if (!user) throw new UsageError(`no single user matches "${target}"`)
        if (user.disabled) throw new UsageError(`${user.name} is disabled`)
        const issued = await issueUserLink(manage, {
          user,
          origin: server.publicUrl,
          ttlMs: parseDuration('ttl', flags.ttl ?? '15m'),
        }).catch((error: unknown) => {
          throw new UsageError(error instanceof Error ? error.message : String(error))
        })
        out(flags.json ? JSON.stringify(issued) : issued.link)
        return 0
      }
      default:
        throw new UsageError('users expects list, add or login-link')
    }
  } finally {
    await store.close()
  }
}
