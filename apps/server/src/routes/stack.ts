import type { StackOverview } from '@holtkeeper/api'
import { Hono } from 'hono'

import { type Env, type ServerDeps, principalOf } from '../context.ts'
import { stackFleetViews } from '../stack.ts'
import { canSee, catalogReach } from '../visibility.ts'

/**
 * `GET /stack`: the newest `stack` record of each forge, limited to the repositories in the
 * caller's catalog reach (`canSeeCatalog`), with uses judged at the record's time and a
 * comparison with the forge's record from a week earlier. Convention diffs and fixes need
 * `analyses:read` on the repository. Reads stored records only.
 */
export function stackRoutes(deps: ServerDeps) {
  const { store } = deps
  const app = new Hono<Env>()
  const reach = catalogReach(store.settings)

  app.get('/stack', async (c) => {
    const principal = principalOf(c)
    const { catalog } = await reach(principal)
    const fleets = await stackFleetViews(
      store.analyses,
      { canRead: catalog, canFix: (repo) => canSee(principal, 'analyses:read', repo) },
      { compare: true },
    )
    return c.json<StackOverview>({ fleets })
  })

  return app
}
