import type { Principal } from '@holtkeeper/access'
import { Hono } from 'hono'

import { readAttachmentTicket } from '../attachments/downloads.ts'
import type { Env, ServerDeps } from '../context.ts'
import { userJiraServiceFor } from '../jira-qa/user-connection.ts'

const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

function dispositionHeader(kind: 'inline' | 'attachment', filename: string): string {
  const base = filename.split('/').at(-1) || 'attachment'
  const ascii = base.replace(/[^\x20-\x7e]|["\\]/gu, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`
}

async function principalFor(deps: ServerDeps, principalId: string): Promise<Principal> {
  const user = await deps.store.users.getUser(principalId).catch(() => undefined)
  if (user) {
    return {
      id: user.id,
      name: user.name,
      ...(user.email ? { email: user.email } : {}),
      provider: 'users',
      grants: user.grants,
    }
  }
  return { id: principalId, name: principalId, provider: 'users', grants: [] }
}

export function attachmentDownloadRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  app.get('/attachments/:token/:filename', async (c) => {
    const token = c.req.param('token')
    const ticket = await readAttachmentTicket(deps, token)
    if (!ticket) return c.json({ error: 'attachment not found or expired' }, 404)

    let bytes: Uint8Array | undefined
    let mimeType = ticket.mimeType
    let filename = ticket.filename

    if (ticket.kind === 'bytes') {
      if (ticket.artifactId && deps.artifacts) {
        const artifact = await deps.artifacts.get(ticket.artifactId)
        bytes = artifact?.data
      } else if (ticket.base64) {
        bytes = new Uint8Array(Buffer.from(ticket.base64, 'base64'))
      }
    } else if (ticket.kind === 'jira') {
      const principal = await principalFor(deps, ticket.principalId)
      const caller = await userJiraServiceFor(deps).resolveCaller(principal)
      if (caller) {
        const downloaded = await caller.client
          .downloadAttachment(ticket.attachmentId)
          .catch(() => undefined)
        if (downloaded) {
          bytes = downloaded.bytes
          mimeType = downloaded.mimeType
          filename = downloaded.filename
        }
      }
    } else if (ticket.kind === 'confluence') {
      const principal = await principalFor(deps, ticket.principalId)
      const caller = await userJiraServiceFor(deps).resolveConfluenceCaller(principal)
      if (caller?.client) {
        const downloaded = await caller.client
          .downloadAttachment(ticket.pageId, ticket.attachmentId)
          .catch(() => undefined)
        if (downloaded) {
          bytes = downloaded.bytes
          mimeType = downloaded.mimeType
          filename = downloaded.filename
        }
      }
    }

    if (!bytes) return c.json({ error: 'attachment unavailable' }, 404)
    const cleanMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
    const forceDownload = c.req.query('download') === '1'
    const disposition =
      !forceDownload && SAFE_INLINE_IMAGE_MIMES.has(cleanMime) ? 'inline' : 'attachment'
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const csp = disposition === 'inline' ? "default-src 'none'" : "default-src 'none'; sandbox"
    return new Response(copy, {
      headers: {
        'content-type': mimeType,
        'content-disposition': dispositionHeader(disposition, filename),
        'content-length': String(copy.byteLength),
        'x-content-type-options': 'nosniff',
        'content-security-policy': csp,
        'cross-origin-resource-policy': 'cross-origin',
        'access-control-allow-origin': '*',
        'cache-control': 'private, max-age=86400',
      },
    })
  })

  return app
}
