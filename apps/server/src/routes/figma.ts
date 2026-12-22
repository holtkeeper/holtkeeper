import type { MyFigmaConnectionView } from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { type Env, type ServerDeps, principalOf, publicUrlOf, readBody } from '../context.ts'
import { FIGMA_EXPORT_TTL_SECONDS, readStagedFigmaExport } from '../figma/exports.ts'
import { figmaIndexerFor } from '../figma/indexer.ts'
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
    figmaIndexerFor(deps).triggerBackground({ principalId: principal.id, refreshScopes: true })
    return c.json<MyFigmaConnectionView>(connected)
  })

  app.post('/me/figma/reindex', async (c) => {
    const principal = principalOf(c)
    await figmaIndexerFor(deps).sweep({ principalId: principal.id, refreshScopes: true })
    return c.json<MyFigmaConnectionView>(
      await userFigma.status(principal, publicUrlOf(deps, c)).catch(mapError),
    )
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

const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

function dispositionHeader(kind: 'inline' | 'attachment', filename: string): string {
  const base = filename.split('/').at(-1) || 'export'
  const ascii = base.replace(/[^\x20-\x7e]|["\\]/gu, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`
}

export function figmaExportRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  app.get('/figma/exports/:token/:filename', async (c) => {
    const token = c.req.param('token')
    const found = await readStagedFigmaExport(deps, token)
    if (!found) {
      return c.json({ error: 'export not found or expired' }, 404)
    }
    const cleanMime = found.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
    const forceDownload = c.req.query('download') === '1'
    const disposition =
      !forceDownload && SAFE_INLINE_IMAGE_MIMES.has(cleanMime) ? 'inline' : 'attachment'
    const csp = disposition === 'inline' ? "default-src 'none'" : "default-src 'none'; sandbox"
    return new Response(found.bytes, {
      headers: {
        'content-type': found.mimeType,
        'content-disposition': dispositionHeader(disposition, found.filename),
        'content-length': String(found.bytes.byteLength),
        'x-content-type-options': 'nosniff',
        'content-security-policy': csp,
        'cross-origin-resource-policy': 'cross-origin',
        'access-control-allow-origin': '*',
        'cache-control': `private, max-age=${Math.min(FIGMA_EXPORT_TTL_SECONDS, 86400)}`,
      },
    })
  })

  return app
}
