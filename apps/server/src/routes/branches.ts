import type { BranchesOverview } from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

import { branchesOverview } from '../branches.ts'
import {
  type Env,
  type ServerDeps,
  authorize,
  parseRepo,
  principalOf,
  repoKey,
} from '../context.ts'
import { createFleetCache } from '../fleet-cache.ts'
import { canSee } from '../visibility.ts'

/**
 * `GET /branches?repo=` answers `BranchesOverview` over the newest `branches` record of one
 * repository (needs `analyses:read` on it), with the change against the run before it and
 * branches to clean up per author. Reads stored metrics only and keeps answers in a cache keyed on
 * the newest records.
 */
export function branchRoutes(deps: ServerDeps) {
  const { store } = deps
  const source = {
    analyses: store.analyses,
    kinds: new Map(deps.analyses.map((kind) => [kind.kind, kind])),
    targetOf: (repo: { forge: string; path: string }) => repo,
    cache: createFleetCache(),
  }
  const app = new Hono<Env>()

  app.get('/branches', async (c) => {
    const repo = parseRepo(c.req.query('repo'))
    if (!repo) throw new HTTPException(400, { message: 'repo is required' })
    authorize(c, 'analyses:read', { kind: 'repo', repo })
    const principal = principalOf(c)
    const key = repoKey(repo)
    return c.json<BranchesOverview>(
      await branchesOverview(
        source,
        (target) => repoKey(target) === key && canSee(principal, 'analyses:read', target),
      ),
    )
  })

  return app
}
