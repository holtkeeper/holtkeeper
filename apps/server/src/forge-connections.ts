import type { ForgeConnection } from '@holtkeeper/auth'
import { z } from 'zod'

import type { ServerDeps } from './context.ts'

const CONNECTION_TTL_SECONDS = 3600

const storedSchema = z.object({ token: z.string(), access: z.enum(['read', 'write']) })
const connectionKey = (userId: string) => `onboarding:connection:${userId}`

/** The forge tokens people connected to add repositories, sealed in KV for an hour. */
export function forgeConnections(deps: Pick<ServerDeps, 'auth' | 'store' | 'vault'>) {
  const read = async (userId: string): Promise<ForgeConnection | undefined> => {
    const stored = storedSchema.safeParse(await deps.store.kv?.get(connectionKey(userId)))
    if (!stored.success) return undefined
    try {
      return { token: await deps.vault.open(stored.data.token), access: stored.data.access }
    } catch {
      return undefined
    }
  }
  const drop = async (userId: string) => {
    const held = await read(userId)
    await deps.store.kv?.delete(connectionKey(userId))
    if (held) await deps.auth.signIn?.connect?.revoke(held.token)
  }
  return {
    read,
    /** Forgets the person's token and revokes it on the forge. */
    drop,
    /** Keeps a new token, revoking the one it replaces. */
    async keep(userId: string, connection: ForgeConnection) {
      if (!deps.store.kv) throw new Error('keeping a connection needs a key-value store')
      await drop(userId)
      await deps.store.kv.set(
        connectionKey(userId),
        { token: await deps.vault.seal(connection.token), access: connection.access },
        CONNECTION_TTL_SECONDS,
      )
    },
  }
}
