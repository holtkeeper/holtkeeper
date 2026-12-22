import type { MyGitLabConnectionView } from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { type Env, type ServerDeps, principalOf, readBody } from '../context.ts'
import { UserGitLabInputError, userForgeTokens } from '../user-forge-token.ts'

const patSchema = z.object({
  token: z.string().trim().min(1).max(2000),
})

/** Per-user GitLab acting token routes (`/api/me/gitlab`). */
export function userGitLabRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const tokens = userForgeTokens(deps)

  app.get('/me/gitlab', async (c) => {
    const principal = principalOf(c)
    return c.json<MyGitLabConnectionView>(await tokens.status(principal.id))
  })

  app.put('/me/gitlab', async (c) => {
    const principal = principalOf(c)
    const input = await readBody(c, patSchema)
    try {
      const updated = await tokens.connectPat(principal.id, input.token)
      c.set('audit', {
        action: 'user.gitlab_connect',
        target: { type: 'user', id: principal.id },
        details: { source: 'pat', ...(updated.username ? { username: updated.username } : {}) },
      })
      return c.json<MyGitLabConnectionView>(updated)
    } catch (error) {
      if (error instanceof UserGitLabInputError) {
        throw new HTTPException(400, { message: error.message })
      }
      throw error
    }
  })

  app.delete('/me/gitlab', async (c) => {
    const principal = principalOf(c)
    await tokens.drop(principal.id)
    c.set('audit', {
      action: 'user.gitlab_disconnect',
      target: { type: 'user', id: principal.id },
    })
    return c.json<MyGitLabConnectionView>(await tokens.status(principal.id))
  })

  return app
}
