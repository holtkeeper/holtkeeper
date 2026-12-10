import type { MyActivity } from '@holtkeeper/api'
import { Hono } from 'hono'
import { z } from 'zod'

import { ACTIVITY_PERIODS, activityServiceFor } from '../activity.ts'
import { type Env, type ServerDeps, principalOf, readQuery } from '../context.ts'

const querySchema = z.object({ period: z.enum(ACTIVITY_PERIODS).default('3m') })

/** `GET /api/me/activity`: the signed-in principal's ranked repositories of one period. */
export function activityRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  app.get('/me/activity', async (c) => {
    const principal = principalOf(c)
    const { period } = readQuery(c, querySchema)
    return c.json<MyActivity>(await activityServiceFor(deps).forPrincipal(principal, period))
  })

  return app
}
