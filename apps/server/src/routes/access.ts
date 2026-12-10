import type { AccessStatusResponse, AccessSyncStatus } from '@holtkeeper/api'
import { Hono } from 'hono'
import { z } from 'zod'

import { ACCESS_SYNC_STATUS_KEY, runAccessSync, signInForges } from '../access-sync.ts'
import { type Env, type ServerDeps, authorize } from '../context.ts'

const statusSchema = z.object({
  at: z.string(),
  repos: z.number(),
  users: z.number(),
  added: z.number(),
  removed: z.number(),
  failed: z.array(z.object({ repo: z.string(), error: z.string() })),
  forgeMatched: z.boolean(),
})

/**
 * Repository access derived from forge roles: `GET /api/access/status` (global `users:read`)
 * and `POST /api/access/sync` (global `users:write`), which sweeps now or joins a running sweep.
 */
export function accessRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const global = { kind: 'global' } as const

  app.get('/access/status', async (c) => {
    authorize(c, 'users:read', global)
    const parsed = statusSchema.safeParse(await deps.store.kv?.get(ACCESS_SYNC_STATUS_KEY))
    const signIn = deps.auth.signIn
    return c.json<AccessStatusResponse>({
      ...(parsed.success && { last: parsed.data satisfies AccessSyncStatus }),
      ...(signIn && { signIn }),
      forgeMatched: signInForges(deps).length > 0,
    })
  })

  app.post('/access/sync', async (c) => {
    authorize(c, 'users:write', global)
    return c.json<AccessSyncStatus>(await runAccessSync(deps))
  })

  return app
}
