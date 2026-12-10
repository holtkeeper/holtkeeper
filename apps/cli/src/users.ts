import {
  type AccountKind,
  accountKind,
  adminGrants,
  createUser,
  deleteUser,
  findUser,
  issueUserLink,
  type ManageOptions,
  viewerGrants,
} from '@holtkeeper/auth-users'
import type { HoltkeeperFileConfig } from '@holtkeeper/core'
import type { User, UserStore } from '@holtkeeper/store'

import { UsageError, parseDuration } from './serve.ts'

/** Raw `users` flags as `parseArgs` returns them. */
export interface UsersFlags {
  admin?: boolean | undefined
  ttl?: string | undefined
  json?: boolean | undefined
}

const describe = (user: User, kind: AccountKind) =>
  [
    user.id,
    user.name,
    user.email ?? '-',
    user.grants.some((grant) => 'all' in grant.scope && grant.actions.includes('*'))
      ? 'admin'
      : `${user.grants.length} grant(s)`,
    user.disabled ? 'disabled' : 'enabled',
    kind,
  ].join('\t')

async function findOne(store: UserStore, ref: string): Promise<User> {
  const user = await findUser(store, ref)
  if (!user) throw new UsageError(`no single user matches "${ref}"`)
  return user
}

/**
 * `holtkeeper users <list | add <name> | login-link <user> | delete <user>>` against the config's
 * store, as `cli` in the audit log. `list` ends each line with the account kind (`gitlab`,
 * `agent` or `legacy`); `add` creates an agent account (viewer, or admin with `--admin`);
 * `login-link` signs an agent in once at `server.publicUrl` and refuses everyone else; `delete`
 * removes an account for good, except a super admin from config.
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
        const users = await Promise.all(
          (await store.users.listUsers()).map(async (user) => ({
            user,
            kind: await accountKind(store.users, user),
          })),
        )
        if (flags.json)
          out(
            JSON.stringify(
              users.map(({ user, kind }) => ({ ...user, kind })),
              null,
              2,
            ),
          )
        else for (const { user, kind } of users) out(describe(user, kind))
        return 0
      }
      case 'add': {
        if (!target) throw new UsageError('users add expects a name, e.g. users add Claude --admin')
        const user = await createUser(manage, {
          name: target,
          grants: flags.admin ? adminGrants : viewerGrants,
        })
        out(flags.json ? JSON.stringify(user, null, 2) : describe(user, 'agent'))
        return 0
      }
      case 'login-link': {
        if (!target) throw new UsageError('users login-link expects a user id, email or name')
        if (!server.publicUrl) throw new UsageError('users login-link needs server.publicUrl')
        const user = await findOne(store.users, target)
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
      case 'delete': {
        if (!target) throw new UsageError('users delete expects a user id, email or name')
        const user = await findOne(store.users, target)
        if ((await server.auth.accountOf?.(user.id))?.superAdmin)
          throw new UsageError(`${user.name} is a super admin from the config file`)
        const { forgetUser } = await import('@holtkeeper/server')
        const kind = await deleteUser({ ...manage, forget: (id) => forgetUser(store, id) }, user)
        out(
          flags.json
            ? JSON.stringify({ id: user.id, name: user.name, kind })
            : `deleted ${user.name} (${kind})`,
        )
        return 0
      }
      default:
        throw new UsageError('users expects list, add, login-link or delete')
    }
  } finally {
    await store.close()
  }
}
