import type { MyFigmaConnectionView } from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { type Env, type ServerDeps, principalOf, publicUrlOf, readBody } from '../context.ts'
import { UserFigmaInputError, userFigmaServiceFor } from '../figma/user-connection.ts'

const connectSchema = z.object({
  token: z.string().trim().max(2000).optional(),
  teamIds: z.array(z.string().trim().max(500)).max(30).optional(),
})

const mapError = (error: unknown): never => {
  if (error instanceof UserFigmaInputError) {
    throw new HTTPException(400, { message: error.message })
  }
  throw error
}

export function figmaRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const userFigma = userFigmaServiceFor(deps)

  app.get('/me/figma', async (c) => {
    const principal = principalOf(c)
    return c.json<MyFigmaConnectionView>(
      await userFigma.status(principal, publicUrlOf(deps, c)).catch(mapError),
    )
  })

  app.put('/me/figma', async (c) => {
    const principal = principalOf(c)
    const input = await readBody(c, connectSchema)
    const connected = await userFigma
      .connect(
        principal,
        {
          ...(input.token !== undefined ? { token: input.token } : {}),
          ...(input.teamIds !== undefined ? { teamIds: input.teamIds } : {}),
        },
        publicUrlOf(deps, c),
      )
      .catch(mapError)
    c.set('audit', {
      action: 'user.figma_connect',
      target: { type: 'user', id: principal.id },
      ...(connected.account?.handle ? { details: { figmaHandle: connected.account.handle } } : {}),
    })
    return c.json<MyFigmaConnectionView>(connected)
  })

  app.delete('/me/figma', async (c) => {
    const principal = principalOf(c)
    const disconnected = await userFigma.disconnect(principal, publicUrlOf(deps, c)).catch(mapError)
    c.set('audit', {
      action: 'user.figma_disconnect',
      target: { type: 'user', id: principal.id },
    })
    return c.json<MyFigmaConnectionView>(disconnected)
  })

  return app
}
