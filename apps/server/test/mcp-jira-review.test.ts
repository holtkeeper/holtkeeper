import { describe, expect, test } from 'bun:test'
import { deflateSync } from 'node:zlib'

import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { Discussion, GitForge, MergeRequest } from '@holtkeeper/forge'
import { validateJiraCredentialOptions } from '@holtkeeper/issues-jira'
import { qaSettingsDefinition } from '@holtkeeper/qa'
import { commentBody, isOurNote } from '@holtkeeper/review'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'
import { z } from 'zod'

import { createApp } from '../src/app.ts'
import type { ServerDeps } from '../src/context.ts'
import { userForgeTokens } from '../src/user-forge-token.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) {
    c ^= byte
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function makeSolidPng(width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width)
  ihdrView.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = new Uint8Array(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4) + 1
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + x * 4
      raw[idx] = 24
      raw[idx + 1] = 120
      raw[idx + 2] = 220
      raw[idx + 3] = 255
    }
  }
  const idat = new Uint8Array(deflateSync(raw))
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = pngChunk('IHDR', ihdr)
  const c2 = pngChunk('IDAT', idat)
  const c3 = pngChunk('IEND', new Uint8Array(0))
  const combined = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let offset = 0
  for (const part of [sig, c1, c2, c3]) {
    combined.set(part, offset)
    offset += part.length
  }
  return combined
}

const SAMPLE_PNG = makeSolidPng(400, 200)

describe('MCP Jira hybrid toolset, Review thread interactions and MCP Apps', () => {
  test('serves ui:// MCP Apps, falls back to board-scoped bot for Jira reads, prompts for personal token on writes, and interacts with review bot threads', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Developer',
      email: 'alice@example.com',
      grants: [
        {
          scope: { all: true },
          actions: ['repos:read', 'analyses:read', 'analyses:run', 'releases:read'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-12-22T09:00:00.000Z',
    })
    await store.users.putUser({
      id: 'u-viewer',
      name: 'Read Only Viewer',
      email: 'viewer@example.com',
      grants: [
        {
          scope: { all: true },
          actions: ['repos:read', 'analyses:read'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-12-22T09:00:00.000Z',
    })

    const jiraCred = await credentials.create({
      name: 'Jira Bot',
      kind: 'jira',
      url: 'https://widgets.atlassian.net',
      scope: { all: true },
      secret: 'bot-jira-secret',
      options: { authKind: 'basic', email: 'bot@example.com' },
    })

    await store.jiraQa!.putBoard({
      credentialId: jiraCred.id,
      boardId: 10,
      name: 'Checkout Board',
      type: 'scrum',
      projectKey: 'ABC',
      enabled: true,
      activatedAt: '2026-12-22T09:00:00.000Z',
      testingStatuses: ['10003'],
      onNoChanges: 'skip',
      readQaComments: true,
      updatedAt: '2026-12-22T09:00:00.000Z',
    })

    const postedJiraComments: string[] = []
    const uploadedAttachments: string[] = []
    const updatedIssues: Record<string, unknown>[] = []
    const transitionedTo: string[] = []
    const createdIssueLinks: Record<string, unknown>[] = []
    const deletedIssueLinks: string[] = []

    const jiraFetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      const authHeader = new Headers(init.headers).get('authorization') ?? ''
      const isAlicePersonal = authHeader === `Basic ${btoa('alice@example.com:alice-personal-tok')}`

      if (url.pathname === '/rest/api/3/myself') {
        if (isAlicePersonal) {
          return json({
            accountId: 'acc-alice',
            displayName: 'Alice Developer',
            emailAddress: 'alice@example.com',
          })
        }
        return json({
          accountId: 'acc-bot',
          displayName: 'Holtkeeper Jira Bot',
          emailAddress: 'bot@example.com',
        })
      }
      if (url.pathname === '/rest/api/3/user/assignable/search') {
        return json([
          {
            accountId: 'acc-bob',
            displayName: 'Bob Reviewer',
            emailAddress: 'bob@example.com',
            avatarUrls: { '48x48': 'https://avatar.example.com/bob.png' },
          },
        ])
      }
      if (url.pathname === '/rest/api/3/issueLinkType') {
        return json({
          issueLinkTypes: [
            { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
            { id: '2', name: 'Relates', inward: 'relates to', outward: 'relates to' },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issueLink' && init.method === 'POST') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}'
        createdIssueLinks.push(JSON.parse(rawBody) as Record<string, unknown>)
        return new Response(null, { status: 201 })
      }
      if (url.pathname === '/rest/api/3/issueLink/8801' && init.method === 'DELETE') {
        deletedIssueLinks.push('8801')
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/user/search') {
        const q = (url.searchParams.get('query') ?? '').toLowerCase()
        if (q.includes('alice')) {
          return json([
            {
              accountId: 'acc-alice',
              displayName: 'Alice Developer',
              emailAddress: 'alice@example.com',
            },
          ])
        }
        if (q.includes('bob')) {
          return json([
            {
              accountId: 'acc-bob',
              displayName: 'Bob Reviewer',
              emailAddress: 'bob@example.com',
            },
          ])
        }
        return json([])
      }
      if (url.pathname === '/rest/api/3/search/jql') {
        return json({
          issues: [
            {
              key: 'ABC-12',
              fields: {
                summary: 'Fix cart tax rounding',
                project: { key: 'ABC', name: 'Checkout' },
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                issuetype: { name: 'Bug' },
                priority: { name: 'High' },
                assignee: { accountId: 'acc-alice', displayName: 'Alice Developer' },
                labels: ['checkout'],
              },
            },
            {
              key: 'SEC-99',
              fields: {
                summary: 'Confidential audit ticket',
                project: { key: 'SEC', name: 'Security' },
                status: { name: 'Open', statusCategory: { key: 'new' } },
              },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12' && init.method === 'GET') {
        if (url.searchParams.get('fields') === 'issuelinks') {
          return json({
            fields: {
              issuelinks: [
                {
                  id: '8801',
                  type: { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' },
                  outwardIssue: { key: 'ABC-99' },
                },
              ],
            },
          })
        }
        return json({
          key: 'ABC-12',
          names: {
            customfield_10016: 'Story Points',
            customfield_10019: 'Release Tier',
            customfield_10020: 'Rank',
            customfield_10021: 'Development',
          },
          schema: {
            customfield_10016: { type: 'number' },
            customfield_10019: { type: 'option' },
          },
          editmeta: {
            fields: {
              customfield_10019: {
                name: 'Release Tier',
                schema: { type: 'option' },
                allowedValues: [
                  { id: '1', value: 'Canary' },
                  { id: '2', value: 'GA' },
                ],
              },
            },
          },
          fields: {
            summary: 'Fix cart tax rounding',
            description: {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'Check 0.005 tax. Spec: https://widgets.atlassian.net/wiki/spaces/PD/pages/3447488522/Checkout+Spec#Rounding-rules Design: https://www.figma.com/design/FigFile123/Checkout?node-id=10-2 and https://www.figma.com/design/LockedFig9/Secret?node-id=1-1',
                    },
                  ],
                },
              ],
            },
            project: { key: 'ABC', name: 'Checkout' },
            status: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
            issuetype: { name: 'Bug' },
            priority: { name: 'High' },
            assignee: { accountId: 'acc-alice', displayName: 'Alice Developer' },
            labels: ['checkout'],
            customfield_10016: 3,
            customfield_10019: { value: 'Canary' },
            customfield_10020: '0|i1vv19:y',
            customfield_10021: '{}',
            attachment: [
              {
                id: '501',
                filename: 'screen.png',
                mimeType: 'image/png',
                size: SAMPLE_PNG.byteLength,
              },
            ],
          },
        })
      }
      if (url.pathname === '/rest/api/3/issue/SEC-99' && init.method === 'GET') {
        return json({
          key: 'SEC-99',
          fields: {
            summary: 'Confidential audit ticket',
            project: { key: 'SEC', name: 'Security' },
            status: { id: '1', name: 'Open', statusCategory: { key: 'new' } },
          },
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/transitions' && init.method === 'GET') {
        return json({
          transitions: [
            {
              id: '31',
              name: 'Ready for QA',
              to: { name: 'Testing', statusCategory: { key: 'indeterminate' } },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/transitions' && init.method === 'POST') {
        const body: { transition: { id: string } } = JSON.parse(
          typeof init.body === 'string' ? init.body : '{}',
        )
        transitionedTo.push(body.transition.id)
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties' && init.method === 'GET') {
        return json({
          keys: [{ key: 'ari:cloud:ecosystem::extension/fa75/static/tempo-issue-panel' }],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/remotelink' && init.method === 'GET') {
        return json([])
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/properties/qa.env' && init.method === 'PUT') {
        return new Response(null, { status: 200 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/comment' && init.method === 'GET') {
        return json({
          comments: [
            {
              id: '101',
              author: {
                accountId: 'acc-qa',
                displayName: 'Dana QA',
                avatarUrls: { '48x48': 'https://avatar.example.com/dana.png' },
              },
              created: '2026-12-22T09:15:00.000Z',
              body: {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Reproduced on staging.' }],
                  },
                ],
              },
            },
          ],
        })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/comment' && init.method === 'POST') {
        postedJiraComments.push(typeof init.body === 'string' ? init.body : '')
        return json({ id: '102' }, 201)
      }
      if (url.pathname === '/rest/api/3/field' && init.method === 'GET') {
        return json([{ id: 'customfield_10016', name: 'Story Points' }])
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12' && init.method === 'PUT') {
        const parsed: Record<string, unknown> = JSON.parse(
          typeof init.body === 'string' ? init.body : '{}',
        )
        updatedIssues.push(parsed)
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/rest/api/3/issue/ABC-12/attachments' && init.method === 'POST') {
        uploadedAttachments.push('uploaded')
        return json([{ id: '502', filename: 'repro.log', mimeType: 'text/plain', size: 12 }])
      }
      if (url.pathname === '/rest/api/3/attachment/501' && init.method === 'GET') {
        return json({
          id: '501',
          filename: 'screen.png',
          mimeType: 'image/png',
          size: SAMPLE_PNG.byteLength,
        })
      }
      if (url.pathname === '/rest/api/3/attachment/content/501' && init.method === 'GET') {
        return new Response(new Uint8Array(SAMPLE_PNG), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      }
      return json({}, 404)
    }

    const mr: MergeRequest & { headSha: string } = {
      id: 7,
      title: 'Fix tax rounding',
      description: 'ABC-12',
      sourceBranch: 'fix/abc-12',
      targetBranch: 'main',
      state: 'open',
      draft: false,
      labels: [],
      author: 'alice',
      webUrl: 'https://git.example.com/acme/checkout/-/merge_requests/7',
      headSha: '111122223333',
    }

    const finding = {
      id: 'f-tax',
      path: 'src/tax.ts',
      line: 42,
      severity: 'major' as const,
      category: 'bug' as const,
      title: 'Negative discount overflows tax',
      body: 'Clamp discount before multiplying.',
      source: 'agent',
      posted: true,
    }

    const discussions: Discussion[] = [
      {
        id: 'disc-42',
        resolvable: true,
        resolved: false,
        position: { path: 'src/tax.ts', line: 42, side: 'new', headSha: mr.headSha },
        notes: [
          {
            id: 1,
            author: 'holtkeeper-bot',
            body: commentBody(finding),
            createdAt: '2026-12-22T09:00:00.000Z',
            system: false,
          },
          {
            id: 2,
            author: 'alice',
            body: 'Is negative discount possible after schema validation?',
            createdAt: '2026-12-22T09:05:00.000Z',
            system: false,
          },
          {
            id: 3,
            author: 'holtkeeper-bot',
            body: 'Yes: legacy promo coupons store negative offsets in cents.',
            createdAt: '2026-12-22T09:06:00.000Z',
            system: false,
          },
        ],
      },
    ]

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {},
      getRepository: async (path) => ({
        id: path,
        name: path,
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      findMergeRequest: async (_repo, q) => (q.sourceBranch === mr.sourceBranch ? mr : undefined),
      getMergeRequest: async () => mr,
      updateMergeRequest: async () => mr,
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
      listDiscussions: async () => discussions,
      searchMergeRequests: async () => [
        {
          repo: 'acme/checkout',
          id: 7,
          title: 'ABC-12 Fix tax rounding',
          description: 'Fixes rounding',
          sourceBranch: 'fix/abc-12',
          targetBranch: 'main',
          state: 'open' as const,
          draft: false,
          author: 'alice',
          labels: [],
          webUrl: mr.webUrl,
          headSha: mr.headSha,
          createdAt: '2026-12-22T09:00:00.000Z',
          updatedAt: '2026-12-22T09:10:00.000Z',
        },
      ],
      replyToDiscussion: async (_repo, _id, discId, body) => {
        const found = discussions.find((d) => d.id === discId)
        found?.notes.push({
          id: found.notes.length + 1,
          author: 'holtkeeper-bot',
          body,
          createdAt: '2026-12-22T09:20:00.000Z',
          system: false,
        })
      },
      resolveDiscussion: async (_repo, _id, discId, resolved) => {
        const found = discussions.find((d) => d.id === discId)
        if (found) found.resolved = resolved
      },
    }

    await store.analyses.add({
      repo: { forge: 'work', path: 'acme/checkout' },
      kind: 'review',
      ref: '!7',
      createdAt: '2026-12-22T09:00:00.000Z',
      data: {
        mergeRequest: {
          id: mr.id,
          title: mr.title,
          webUrl: mr.webUrl,
          sourceBranch: mr.sourceBranch,
          targetBranch: mr.targetBranch,
          author: mr.author,
        },
        head: mr.headSha,
        mode: 'full',
        verdict: 'needs-changes',
        summary: 'Found one tax boundary issue.',
        comments: [finding],
        threads: [],
        skipped: [],
        stats: {
          files: 1,
          changedLines: 10,
          dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
        },
        approved: false,
        checks: [],
      },
    })

    let currentPrincipalId = 'u-alice'
    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async (req) => {
        if (req.headers.get('authorization')?.startsWith('Bearer hk_mcp_')) return undefined
        const user = await store.users.getUser(currentPrincipalId)
        if (!user) return undefined
        return {
          id: user.id,
          name: user.name,
          ...(user.email ? { email: user.email } : {}),
          provider: 'test',
          grants: user.grants,
        }
      },
    }

    const config = parseConfig({
      server: {
        publicUrl: 'https://holtkeeper.example.com',
        auth,
        store,
        vaultKey: '0123456789abcdef0123456789abcdef',
      },
      forges: {
        work: {
          kind: 'gitlab',
          url: 'https://git.example.com',
          include: ['acme/*'],
          create: () => forge,
        },
      },
      jobs: {
        botUsernames: { work: 'holtkeeper-bot' },
      },
    })

    const figmaFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const url = new URL(rawUrl)
        if (url.hostname === 'cdn.figma.com') {
          if (url.pathname.endsWith('embedded.svg')) {
            return new Response(
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><image href="data:image/png;base64,AAAA" width="24" height="24"/></svg>',
              { headers: { 'content-type': 'image/svg+xml' } },
            )
          }
          if (url.pathname.endsWith('.svg')) {
            return new Response(
              '<!-- figma --><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M0 0 L24 24"/></svg>',
              { headers: { 'content-type': 'image/svg+xml' } },
            )
          }
          return new Response(new Uint8Array(SAMPLE_PNG), {
            headers: { 'content-type': 'image/png' },
          })
        }
        if (url.pathname === '/v1/me') {
          return json({ id: 'fig-alice', handle: 'alice.design', email: 'alice@example.com' })
        }
        if (url.pathname === '/v1/teams/12345/projects') {
          return json({ projects: [{ id: '900', name: 'Checkout' }] })
        }
        if (url.pathname === '/v1/projects/900/files') {
          return json({
            name: 'Checkout',
            files: [
              { key: 'FigFile123', name: 'Checkout UI', last_modified: '2026-12-22T08:00:00Z' },
            ],
          })
        }
        if (url.pathname === '/v1/files/LockedFig9') {
          return json({ err: 'Forbidden' }, 403)
        }
        if (url.pathname === '/v1/files/FigFile123' && url.searchParams.get('depth') === '1') {
          return json({
            name: 'Checkout UI',
            version: '7',
            lastModified: '2026-12-22T08:00:00Z',
            thumbnailUrl: 'https://cdn.figma.com/thumb.png',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [{ id: '0:1', name: 'Mobile', type: 'CANVAS' }],
            },
            styles: { s1: { name: 'Brand/Accent', styleType: 'FILL' } },
          })
        }
        if (url.pathname === '/v1/files/FigFile123' && url.searchParams.get('depth') === '3') {
          return json({
            name: 'Checkout UI',
            version: '7',
            lastModified: '2026-12-22T08:00:00Z',
            document: {
              id: '0:0',
              name: 'Doc',
              type: 'DOCUMENT',
              children: [
                {
                  id: '0:1',
                  name: 'Mobile',
                  type: 'CANVAS',
                  children: [{ id: '10:2', name: 'Pay Button', type: 'FRAME' }],
                },
              ],
            },
          })
        }
        if (url.pathname === '/v1/files/FigFile123/nodes') {
          return json({
            name: 'Checkout UI',
            version: '7',
            lastModified: '2026-12-22T08:00:00Z',
            nodes: {
              '10:2': {
                document: {
                  id: '10:2',
                  name: 'Pay Button',
                  type: 'FRAME',
                  absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 100 },
                  layoutMode: 'HORIZONTAL',
                  layoutSizingHorizontal: 'FILL',
                  layoutSizingVertical: 'HUG',
                  itemSpacing: 8,
                  cornerRadius: 16,
                  cornerSmoothing: 0.6,
                  fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.5, b: 0.9, a: 1 } }],
                  children: [
                    {
                      id: '10:3',
                      name: 'Badge',
                      type: 'RECTANGLE',
                      layoutPositioning: 'ABSOLUTE',
                      absoluteBoundingBox: { x: 12, y: 6, width: 40, height: 20 },
                      fills: [{ type: 'IMAGE', imageRef: 'img_badge_1', scaleMode: 'FILL' }],
                    },
                    {
                      id: '10:5',
                      name: 'VIP Title',
                      type: 'TEXT',
                      characters: 'VIP',
                      fills: [{ type: 'IMAGE', imageRef: 'img_vip_text', scaleMode: 'FILL' }],
                      style: { fontFamily: 'Inter', fontSize: 18, fontWeight: 700 },
                    },
                  ],
                },
              },
              '10:4': {
                document: {
                  id: '10:4',
                  name: 'Embedded Icon',
                  type: 'FRAME',
                  absoluteBoundingBox: { x: 0, y: 0, width: 24, height: 24 },
                },
              },
            },
          })
        }
        if (url.pathname === '/v1/files/FigFile123/images') {
          return json({
            meta: {
              images: {
                img_badge_1: 'https://cdn.figma.com/orig-badge.png',
              },
            },
          })
        }
        if (url.pathname === '/v1/images/FigFile123') {
          const fmt = url.searchParams.get('format') ?? 'png'
          const ids = url.searchParams.get('ids') ?? '10:2'
          if (ids === '10:4' && fmt === 'svg') {
            return json({ images: { '10:4': 'https://cdn.figma.com/embedded.svg' } })
          }
          return json({
            images: { [ids]: `https://cdn.figma.com/${ids.replace(':', '-')}.${fmt}` },
          })
        }
        if (url.pathname === '/v1/files/FigFile123/variables/local') {
          return json({ err: 'Requires Enterprise' }, 403)
        }
        if (url.pathname === '/v1/files/FigFile123/comments') {
          return json({
            comments: [
              {
                id: 'fc1',
                message: 'Use 8px gap here',
                created_at: '2026-12-22T08:10:00Z',
                user: { handle: 'designer' },
                client_meta: { node_id: '10:2' },
              },
            ],
          })
        }
        return json({ err: 'Not found' }, 404)
      },
      { preconnect: () => {} },
    )

    let confVersion = 2
    const bigFsmPng = new Uint8Array(4096)
    bigFsmPng.set(SAMPLE_PNG, 0)
    let confBody =
      '<h2>Overview</h2><ac:structured-macro ac:name="info"><ac:rich-text-body><p>Keep this callout</p></ac:rich-text-body></ac:structured-macro><ac:structured-macro ac:name="drawio"><ac:parameter ac:name="diagramName">checkout-fsm</ac:parameter></ac:structured-macro><h2>Rounding rules</h2><p>Round half up to 2 decimal places.</p>'
    const confluenceFetch = async (input: string, init: RequestInit) => {
      const url = new URL(input)
      if (url.pathname === '/wiki/rest/api/space') {
        return json({ results: [{ id: 's1', key: 'PD', name: 'Product Design', type: 'global' }] })
      }
      if (url.pathname === '/wiki/rest/api/search') {
        return json({
          results: [
            {
              excerpt: 'Round half up',
              content: {
                id: '3447488522',
                title: 'Checkout Spec',
                space: { key: 'PD', name: 'Product Design' },
                version: { number: confVersion },
                _links: { webui: '/spaces/PD/pages/3447488522/Checkout+Spec' },
              },
            },
          ],
        })
      }
      if (url.pathname === '/wiki/x/tinySpec') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://widgets.atlassian.net/wiki/spaces/PD/pages/3447488522/Checkout+Spec',
          },
        })
      }
      if (url.pathname === '/wiki/rest/api/content/3447488522' && init.method === 'GET') {
        return json({
          id: '3447488522',
          title: 'Checkout Spec',
          space: { key: 'PD', name: 'Product Design' },
          version: { number: confVersion, when: '2026-12-22T08:00:00Z' },
          body: { storage: { value: confBody } },
          ancestors: [],
          metadata: { labels: { results: [{ name: 'checkout' }] } },
          _links: { webui: '/spaces/PD/pages/3447488522/Checkout+Spec' },
        })
      }
      if (url.pathname === '/wiki/rest/api/content/3447488522' && init.method === 'PUT') {
        const rawBody = typeof init.body === 'string' ? init.body : '{}'
        const parsed = JSON.parse(rawBody) as {
          version: { number: number }
          body: { storage: { value: string } }
        }
        confVersion = parsed.version.number
        confBody = parsed.body.storage.value
        return json({
          id: '3447488522',
          title: 'Checkout Spec',
          space: { key: 'PD', name: 'Product Design' },
          version: { number: confVersion },
          body: { storage: { value: confBody } },
          ancestors: [],
          metadata: { labels: { results: [] } },
          _links: { webui: '/spaces/PD/pages/3447488522/Checkout+Spec' },
        })
      }
      if (url.pathname.endsWith('/child/page') || url.pathname.endsWith('/child/comment')) {
        return json({ results: [] })
      }
      if (url.pathname.endsWith('/child/attachment') && init.method === 'GET') {
        return json({
          results: [
            {
              id: 'att-cf-1',
              title: 'checkout-fsm.png',
              metadata: { mediaType: 'image/png' },
              extensions: { mediaType: 'image/png', fileSize: bigFsmPng.byteLength },
              _links: { download: '/download/attachments/3447488522/checkout-fsm.png' },
            },
          ],
        })
      }
      if (url.pathname === '/wiki/rest/api/content/att-cf-1' && init.method === 'GET') {
        return json({
          id: 'att-cf-1',
          title: 'checkout-fsm.png',
          metadata: { mediaType: 'image/png' },
          extensions: { mediaType: 'image/png', fileSize: bigFsmPng.byteLength },
          _links: { download: '/download/attachments/3447488522/checkout-fsm.png' },
        })
      }
      if (url.pathname === '/wiki/download/attachments/3447488522/checkout-fsm.png') {
        return new Response(bigFsmPng, { headers: { 'content-type': 'image/png' } })
      }
      if (url.pathname === '/wiki/rest/api/content' && init.method === 'POST') {
        return json({ id: '9001', _links: { webui: '/spaces/PD/pages/3447488522' } }, 200)
      }
      return json({ message: 'Not found' }, 404)
    }

    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      jiraFetch,
      confluenceFetch,
      figmaFetch,
      agentFor: async () => ({
        name: 'vision-mcp-test',
        run: async (task) => ({
          text: task.prompt.includes('Confluence page image')
            ? 'State machine of checkout payment.\n```mermaid\nstateDiagram-v2\n  CartReady --> PaymentAuthorized: authorize\n```'
            : 'UI screenshot description.',
          turns: 1,
        }),
      }),
      now: () => new Date('2026-12-22T09:30:00.000Z'),
    }

    const app = createApp(deps)

    const tokenRes = await app.request('http://localhost/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice Laptop', expiresInDays: 30 }),
    })
    expect(tokenRes.status).toBe(201)
    const tokenParsed = z.object({ secret: z.string() }).parse(await tokenRes.json())
    const aliceMcpSecret = tokenParsed.secret

    currentPrincipalId = 'u-viewer'
    const viewerTokenRes = await app.request('http://localhost/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Viewer Laptop', expiresInDays: 30 }),
    })
    const viewerParsed = z.object({ secret: z.string() }).parse(await viewerTokenRes.json())
    const viewerMcpSecret = viewerParsed.secret
    currentPrincipalId = 'u-alice'

    const rpc = async (
      method: string,
      params: Record<string, unknown> = {},
      secret = aliceMcpSecret,
    ) => {
      const res = await app.request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      expect(res.status).toBe(200)
      const parsed = z.object({ result: z.record(z.string(), z.unknown()) }).parse(await res.json())
      return parsed.result
    }

    const initRes = (await rpc('initialize', {
      protocolVersion: '2026-01-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    })) as {
      capabilities?: {
        extensions?: Record<string, { mimeTypes?: string[] }>
      }
    }
    expect(initRes.capabilities?.extensions?.['io.modelcontextprotocol/ui']).toEqual({
      mimeTypes: ['text/html;profile=mcp-app'],
    })

    const toolsList = (await rpc('tools/list')) as {
      tools: {
        name: string
        inputSchema: { properties?: Record<string, unknown> }
        annotations?: { readOnlyHint?: boolean }
        _meta?: { ui?: { resourceUri?: string; visibility?: string[] } }
      }[]
    }
    const toolByName = new Map(toolsList.tools.map((t) => [t.name, t]))
    const uiOf = (name: string) => {
      const found = toolByName.get(name)
      // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
      return found?._meta?.ui
    }
    expect(uiOf('jira_read')?.resourceUri).toBe('ui://holtkeeper/jira.html')
    expect(uiOf('jira_write')?.resourceUri).toBe('ui://holtkeeper/jira.html')
    expect(uiOf('confluence_read')?.resourceUri).toBe('ui://holtkeeper/confluence.html')
    expect(uiOf('confluence_write')?.resourceUri).toBe('ui://holtkeeper/confluence.html')
    expect(uiOf('figma_inspect')?.resourceUri).toBe('ui://holtkeeper/figma.html')
    expect(uiOf('figma_export')?.resourceUri).toBe('ui://holtkeeper/figma.html')
    expect(uiOf('figma_find')?.resourceUri).toBe('ui://holtkeeper/figma.html')
    expect(uiOf('code_review')?.resourceUri).toBe('ui://holtkeeper/code-review.html')
    expect([...toolByName.keys()].toSorted()).toEqual(
      [
        'code_review',
        'commits',
        'confluence_read',
        'confluence_write',
        'figma_export',
        'figma_find',
        'figma_inspect',
        'jira_read',
        'jira_write',
        'package_changes',
        'package_inspect',
        'package_search',
        'releases',
        'report_secret_exposure',
      ].toSorted(),
    )
    for (const ro of [
      'confluence_read',
      'figma_inspect',
      'figma_export',
      'figma_find',
      'jira_read',
      'package_search',
      'package_inspect',
      'package_changes',
      'commits',
      'releases',
    ]) {
      expect(toolByName.get(ro)?.annotations?.readOnlyHint).toBe(true)
    }
    expect(toolByName.get('jira_write')?.annotations?.readOnlyHint).toBe(false)
    expect(toolByName.get('confluence_write')?.annotations?.readOnlyHint).toBe(false)
    expect(toolByName.get('code_review')?.annotations?.readOnlyHint).toBe(false)
    expect(toolByName.get('report_secret_exposure')?.annotations?.readOnlyHint).toBe(false)
    const jiraReadProps = Object.keys(toolByName.get('jira_read')?.inputSchema.properties ?? {})
    expect(jiraReadProps).not.toContain('includeFigmaPreview')
    expect(jiraReadProps).not.toContain('figmaUrl')
    expect(jiraReadProps).not.toContain('token')
    const jiraWriteProps = Object.keys(toolByName.get('jira_write')?.inputSchema.properties ?? {})
    expect(jiraWriteProps).not.toContain('token')
    expect(jiraWriteProps).not.toContain('email')

    const resourcesList = (await rpc('resources/list')) as {
      resources: { uri: string; mimeType: string }[]
    }
    expect(resourcesList.resources.map((r) => r.uri)).toContain('ui://holtkeeper/jira.html')
    expect(resourcesList.resources.map((r) => r.uri)).toContain('ui://holtkeeper/confluence.html')
    expect(resourcesList.resources.map((r) => r.uri)).toContain('ui://holtkeeper/figma.html')
    expect(resourcesList.resources.map((r) => r.uri)).toContain('ui://holtkeeper/code-review.html')

    const readUi = (await rpc('resources/read', { uri: 'ui://holtkeeper/jira.html' })) as {
      contents: { mimeType: string; text: string }[]
    }
    expect(readUi.contents[0]?.mimeType).toBe('text/html;profile=mcp-app')
    expect(readUi.contents[0]?.text).toContain('ui/initialize')

    const readFigmaUi = (await rpc('resources/read', { uri: 'ui://holtkeeper/figma.html' })) as {
      contents: { mimeType: string; text: string }[]
    }
    expect(readFigmaUi.contents[0]?.mimeType).toBe('text/html;profile=mcp-app')
    expect(readFigmaUi.contents[0]?.text).toContain('holtkeeper-figma')

    // Connect personal Figma via REST API /api/me/figma
    const figConnect = await app.request('http://localhost/api/me/figma', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: 'figd_alice_secret',
        teamIds: ['https://www.figma.com/files/team/12345/Design'],
      }),
    })
    expect(figConnect.status).toBe(200)
    const figStatus = z
      .object({
        connected: z.boolean(),
        teamIds: z.array(z.string()),
        account: z.object({ handle: z.string() }),
      })
      .parse(await figConnect.json())
    expect(figStatus).toMatchObject({
      connected: true,
      teamIds: ['12345'],
      account: { handle: 'alice.design' },
    })

    const reindexRes = await app.request('http://localhost/api/me/figma/reindex', {
      method: 'POST',
    })
    expect(reindexRes.status).toBe(200)
    const figStatusAfterReindex = await app.request('http://localhost/api/me/figma')
    expect(figStatusAfterReindex.status).toBe(200)
    const reindexed = z
      .object({
        indexStatus: z
          .object({
            indexedFiles: z.number(),
            trackedFiles: z.number(),
          })
          .optional(),
      })
      .parse(await figStatusAfterReindex.json())
    expect(reindexed.indexStatus?.indexedFiles).toBeGreaterThanOrEqual(1)

    // 1. Shared bot fallback: resolves Alice by email and hides SEC-99 (outside active board ABC)
    const myIssues = (await rpc('tools/call', {
      name: 'jira_read',
      arguments: { action: 'search', assignee: 'me' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: { view: string; authMode: string; issues: { key: string }[] }
    }
    expect(myIssues.structuredContent.authMode).toBe('shared')
    expect(myIssues.structuredContent.issues.map((i) => i.key)).toEqual(['ABC-12'])
    expect(myIssues.content[0]?.text).toContain('ABC-12')
    expect(myIssues.content[0]?.text).not.toContain('SEC-99')

    // 2. Reading issue auto-inlines Figma previews without any flags
    const detailWithImage = (await rpc('tools/call', {
      name: 'jira_read',
      arguments: {
        action: 'get',
        key: 'ABC-12',
        attachmentId: '501',
      },
    })) as {
      _meta?: { ui?: { resourceUri?: string } }
      content: { type: string; text?: string; mimeType?: string; data?: string }[]
      structuredContent: {
        view: string
        attachmentPreview?: { filename: string; previewUrl?: string; downloadUrl?: string }
        figmaLinks?: { fileKey: string; accessRequired?: boolean; previewUrl?: string }[]
        codeActivity?: { repos: { repo: string }[]; changes: { id: string }[] }
      }
    }
    // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
    expect(detailWithImage._meta?.ui?.resourceUri).toBe('ui://holtkeeper/jira.html')
    expect(detailWithImage.content).toHaveLength(1)
    expect(detailWithImage.content[0]?.text).toContain('Reproduced on staging.')
    expect(detailWithImage.content[0]?.text).toContain('### Figma designs (2)')
    expect(detailWithImage.content[0]?.text).toContain('### Code & Merge Requests')
    expect(JSON.stringify(detailWithImage)).not.toContain('base64,')
    expect(JSON.stringify(detailWithImage).length).toBeLessThan(40_000)
    expect(detailWithImage.structuredContent.attachmentPreview?.filename).toBe('screen.png')
    expect(detailWithImage.structuredContent.attachmentPreview?.previewUrl).toContain(
      'https://holtkeeper.example.com/attachments/',
    )
    expect(detailWithImage.structuredContent.figmaLinks).toHaveLength(2)
    expect(detailWithImage.structuredContent.figmaLinks?.[0]?.previewUrl).toContain(
      'https://holtkeeper.example.com/figma/exports/',
    )
    expect(detailWithImage.structuredContent.figmaLinks?.[1]?.accessRequired).toBe(true)
    expect(detailWithImage.structuredContent.codeActivity?.changes.map((c) => c.id)).toContain('!7')

    // 2b. Standalone jira_read changes action (folded from qa_task)
    const changesOnly = (await rpc('tools/call', {
      name: 'jira_read',
      arguments: { action: 'changes', key: 'ABC-12' },
    })) as { content: { text: string }[]; structuredContent: { view: string } }
    expect(changesOnly.structuredContent.view).toBe('changes')
    expect(changesOnly.content[0]?.text).toContain('acme/checkout')

    // 2c. Focused read-only Figma tools: find, inspect (layout CSS + assets), tokens, comments, export (SVGO, embedded warning, webp 512h, avif, original + signed download), 403 request_access
    const figFiles = (await rpc('tools/call', {
      name: 'figma_find',
      arguments: {},
    })) as { structuredContent: { files: { key: string }[] } }
    expect(figFiles.structuredContent.files.some((f) => f.key === 'FigFile123')).toBe(true)

    const figSearch = (await rpc('tools/call', {
      name: 'figma_find',
      arguments: { query: 'Pay Button' },
    })) as { structuredContent: { matches: { nodeId?: string }[] } }
    expect(figSearch.structuredContent.matches.some((m) => m.nodeId === '10:2')).toBe(true)

    const figInspect = (await rpc('tools/call', {
      name: 'figma_inspect',
      arguments: {
        url: 'https://www.figma.com/design/FigFile123/Checkout?node-id=10-2',
      },
    })) as {
      content: { type: string; text?: string }[]
      structuredContent: {
        view: string
        cached: boolean
        previewUrl?: string
        spec: {
          css: Record<string, string>
          children?: { css: Record<string, string>; imageRef?: string }[]
        }
        assets: { nodeId: string; assetKind: string }[]
      }
    }
    expect(figInspect.structuredContent.view).toBe('inspect')
    expect(figInspect.content).toHaveLength(1)
    expect(figInspect.content[0]?.text).toContain('flex-direction: row;')
    expect(figInspect.content[0]?.text).toContain('### CSS fidelity notes')
    expect(figInspect.content[0]?.text).toContain('iOS squircle')
    expect(figInspect.content[0]?.text).toContain('img_vip_text')
    expect(figInspect.content[0]?.text).toContain('### Root Figma properties')
    expect(figInspect.structuredContent.previewUrl).toContain(
      'https://holtkeeper.example.com/figma/exports/',
    )
    expect(JSON.stringify(figInspect)).not.toContain('base64,')
    expect(JSON.stringify(figInspect).length).toBeLessThan(40_000)
    expect(figInspect.structuredContent.spec.css.position).toBe('relative')
    expect(figInspect.structuredContent.spec.children?.[0]?.css.position).toBe('absolute')
    expect(figInspect.structuredContent.spec.children?.[0]?.imageRef).toBe('img_badge_1')
    expect(figInspect.structuredContent.assets.some((a) => a.assetKind === 'raster-image')).toBe(
      true,
    )

    const figTokens = (await rpc('tools/call', {
      name: 'figma_inspect',
      arguments: { mode: 'tokens', fileKey: 'FigFile123' },
    })) as { content: { text: string }[] }
    expect(figTokens.content[0]?.text).toContain('Brand/Accent')
    expect(figTokens.content[0]?.text).toContain('Enterprise')

    const figSvg = (await rpc('tools/call', {
      name: 'figma_export',
      arguments: { fileKey: 'FigFile123', nodeId: '10:2', format: 'svg' },
    })) as {
      content: { text: string }[]
      structuredContent: { svgItems: { downloadUrl?: string }[] }
    }
    expect(figSvg.content[0]?.text).not.toContain('<!-- figma -->')
    expect(figSvg.content[0]?.text).toContain('viewBox="0 0 24 24"')
    expect(figSvg.structuredContent.svgItems[0]?.downloadUrl).toContain('/figma/exports/')

    const figEmbedded = (await rpc('tools/call', {
      name: 'figma_export',
      arguments: { fileKey: 'FigFile123', nodeId: '10:4', format: 'svg' },
    })) as { content: { text: string }[] }
    expect(figEmbedded.content[0]?.text).toContain('webp/avif/png')

    const figWebp = (await rpc('tools/call', {
      name: 'figma_export',
      arguments: { fileKey: 'FigFile123', nodeId: '10:2', format: 'webp', size: '100h' },
    })) as {
      structuredContent: {
        assets: { format: string; width: number; height: number; downloadUrl?: string }[]
      }
    }
    expect(figWebp.structuredContent.assets[0]).toMatchObject({
      format: 'webp',
      width: 200,
      height: 100,
    })
    const downloadUrl = figWebp.structuredContent.assets[0]?.downloadUrl
    expect(downloadUrl).toContain('/figma/exports/')
    const parsedDownload = new URL(downloadUrl!)
    const inlinePreview = await app.request(parsedDownload.pathname)
    expect(inlinePreview.status).toBe(200)
    expect(inlinePreview.headers.get('content-type')).toBe('image/webp')
    expect(inlinePreview.headers.get('content-disposition')).toMatch(/^inline;/u)
    expect(inlinePreview.headers.get('x-content-type-options')).toBe('nosniff')
    expect(inlinePreview.headers.get('content-security-policy')).toBe("default-src 'none'")
    const downloaded = await app.request(`${parsedDownload.pathname}${parsedDownload.search}`)
    expect(downloaded.status).toBe(200)
    expect(downloaded.headers.get('content-type')).toBe('image/webp')
    expect(downloaded.headers.get('content-disposition')).toMatch(/^attachment;/u)
    expect(downloaded.headers.get('x-content-type-options')).toBe('nosniff')
    expect(downloaded.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")

    const figAvif = (await rpc('tools/call', {
      name: 'figma_export',
      arguments: { fileKey: 'FigFile123', nodeId: '10:2', format: 'avif', size: '160w' },
    })) as { structuredContent: { assets: { format: string; width: number; height: number }[] } }
    expect(figAvif.structuredContent.assets[0]).toMatchObject({
      format: 'avif',
      width: 160,
      height: 80,
    })

    const figOrig = (await rpc('tools/call', {
      name: 'figma_export',
      arguments: { fileKey: 'FigFile123', imageRef: 'img_badge_1', format: 'original' },
    })) as { structuredContent: { assets: { source: string; width: number; height: number }[] } }
    expect(figOrig.structuredContent.assets[0]).toMatchObject({
      source: 'original',
      width: 400,
      height: 200,
    })

    const figComments = (await rpc('tools/call', {
      name: 'figma_inspect',
      arguments: { mode: 'comments', fileKey: 'FigFile123' },
    })) as { content: { text: string }[] }
    expect(figComments.content[0]?.text).toContain('Use 8px gap here')

    const figDenied = (await rpc('tools/call', {
      name: 'figma_inspect',
      arguments: { fileKey: 'LockedFig9' },
    })) as { structuredContent: { view: string; knownContext?: { jiraKeys: string[] } } }
    expect(figDenied.structuredContent.view).toBe('request_access')
    expect(figDenied.structuredContent.knownContext?.jiraKeys).toContain('ABC-12')

    // 3. jira_write and confluence_read without personal token return Connect view + Account link
    const blockedConfluence = (await rpc('tools/call', {
      name: 'confluence_read',
      arguments: { action: 'search', query: 'Checkout' },
    })) as { structuredContent: { view: string; auth: { accountSettingsUrl: string } } }
    expect(blockedConfluence.structuredContent.view).toBe('connect')
    expect(blockedConfluence.structuredContent.auth.accountSettingsUrl).toBe(
      'https://holtkeeper.example.com/account/agents#jira',
    )

    const blockedWrite = (await rpc('tools/call', {
      name: 'jira_write',
      arguments: { key: 'ABC-12', status: 'Testing', comment: 'Fixed tax rounding' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: {
        view: string
        auth: { accountSettingsUrl: string; tokenHelpUrl: string }
      }
    }
    expect(blockedWrite.structuredContent.view).toBe('connect')
    expect(blockedWrite.structuredContent.auth.accountSettingsUrl).toBe(
      'https://holtkeeper.example.com/account/agents#jira',
    )
    expect(blockedWrite.content[0]?.text).toContain('Personal Jira token required')
    expect(postedJiraComments).toHaveLength(0)

    // 4. Connect personal Jira token via REST API /api/me/jira
    const jiraConnect = await app.request('http://localhost/api/me/jira', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        token: 'alice-personal-tok',
      }),
    })
    expect(jiraConnect.status).toBe(200)
    const connected = z
      .object({ connected: z.boolean(), account: z.object({ displayName: z.string() }) })
      .parse(await jiraConnect.json())
    expect(connected.connected).toBe(true)
    expect(connected.account.displayName).toBe('Alice Developer')

    // 5. Combined jira_write (assign colleague, set custom field + property, transition, comment, upload attachment)
    const updated = (await rpc('tools/call', {
      name: 'jira_write',
      arguments: {
        key: 'ABC-12',
        assignee: 'Bob Reviewer',
        fields: { 'Story Points': 5 },
        properties: { 'qa.env': 'staging-eu' },
        status: 'Testing',
        comment: 'Clamped negative coupon offsets.',
        filename: 'repro.log',
        contentText: 'tax=0.00 ok\n',
      },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: { authMode: string; notice: string }
    }
    expect(updated.structuredContent.authMode).toBe('personal')
    expect(updated.structuredContent.notice).toContain('Moved to Testing')
    expect(updatedIssues[0]).toMatchObject({
      fields: {
        assignee: { accountId: 'acc-bob' },
        customfield_10016: 5,
      },
    })
    expect(transitionedTo).toEqual(['31'])
    expect(postedJiraComments).toHaveLength(1)
    expect(uploadedAttachments).toHaveLength(1)

    // With personal token, SEC-99 outside active boards is also readable per Alice's own Jira access
    const secIssue = (await rpc('tools/call', {
      name: 'jira_read',
      arguments: { action: 'get', key: 'SEC-99' },
    })) as { structuredContent: { view: string; issue: { key: string } } }
    expect(secIssue.structuredContent.view).toBe('issue')
    expect(secIssue.structuredContent.issue.key).toBe('SEC-99')

    // 5b. With personal Jira token connected, jira_read auto-previews image attachments, exposes signed downloadUrl, resolves Confluence anchor excerpt, includes comment avatars, and strips noisy fields/properties
    const enrichedIssue = (await rpc('tools/call', {
      name: 'jira_read',
      arguments: { action: 'get', key: 'ABC-12' },
    })) as {
      content: { text: string }[]
      structuredContent: {
        confluenceLinks?: { title?: string; anchor?: string; excerpt?: string }[]
        linkTypes?: { name: string }[]
        comments: { authorAvatarUrl?: string }[]
        issue: {
          customFields: Record<string, unknown>
          customFieldDefs?: { id: string; kind: string; options?: { value: string }[] }[]
          properties: Record<string, unknown>
          attachments: { previewUrl?: string; downloadUrl?: string }[]
        }
      }
    }
    expect(enrichedIssue.content[0]?.text).toContain('### Confluence pages (1)')
    expect(enrichedIssue.structuredContent.confluenceLinks?.[0]).toMatchObject({
      title: 'Checkout Spec',
      anchor: 'Rounding-rules',
    })
    expect(enrichedIssue.structuredContent.confluenceLinks?.[0]?.excerpt).toContain(
      'Round half up to 2 decimal places.',
    )
    expect(enrichedIssue.structuredContent.comments[0]?.authorAvatarUrl).toBe(
      'https://avatar.example.com/dana.png',
    )
    expect(enrichedIssue.structuredContent.issue.customFields).toEqual({
      'Story Points': 3,
      'Release Tier': 'Canary',
    })
    expect(
      enrichedIssue.structuredContent.issue.customFieldDefs?.find(
        (f) => f.id === 'customfield_10019',
      ),
    ).toMatchObject({
      kind: 'option',
      options: [
        { id: '1', value: 'Canary' },
        { id: '2', value: 'GA' },
      ],
    })
    expect(enrichedIssue.structuredContent.linkTypes?.map((t) => t.name)).toEqual([
      'Blocks',
      'Relates',
    ])
    expect(enrichedIssue.structuredContent.issue.properties).toEqual({})

    const assignableUsers = (await rpc('tools/call', {
      name: 'jira_read',
      arguments: { action: 'users', key: 'ABC-12', query: 'bob' },
    })) as { structuredContent: { users: { displayName: string; avatarUrl?: string }[] } }
    expect(
      assignableUsers.structuredContent.users.some(
        (u) =>
          u.displayName === 'Bob Reviewer' && u.avatarUrl === 'https://avatar.example.com/bob.png',
      ),
    ).toBe(true)

    const linkedIssue = (await rpc('tools/call', {
      name: 'jira_write',
      arguments: { action: 'link', key: 'ABC-12', linkType: 'blocks', linkTarget: 'ABC-99' },
    })) as { structuredContent: { notice: string } }
    expect(linkedIssue.structuredContent.notice).toContain('Linked blocks ABC-99')
    expect(createdIssueLinks[0]).toEqual({
      type: { name: 'Blocks' },
      inwardIssue: { key: 'ABC-12' },
      outwardIssue: { key: 'ABC-99' },
    })

    const unlinkedIssue = (await rpc('tools/call', {
      name: 'jira_write',
      arguments: { action: 'unlink', key: 'ABC-12', unlinkId: '8801' },
    })) as { structuredContent: { notice: string } }
    expect(unlinkedIssue.structuredContent.notice).toContain('Removed 1 issue link')
    expect(deletedIssueLinks).toEqual(['8801'])
    const att0 = enrichedIssue.structuredContent.issue.attachments[0]
    expect(att0?.previewUrl).toContain('https://holtkeeper.example.com/attachments/')
    expect(att0?.downloadUrl).toContain('/attachments/')
    expect(att0?.downloadUrl).toContain('?download=1')
    const attInline = await app.request(new URL(att0!.previewUrl!).pathname)
    expect(attInline.status).toBe(200)
    expect(attInline.headers.get('content-type')).toBe('image/png')
    expect(attInline.headers.get('content-disposition')).toMatch(/^inline;/u)
    expect(attInline.headers.get('content-security-policy')).toBe("default-src 'none'")
    expect(attInline.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
    expect(attInline.headers.get('access-control-allow-origin')).toBe('*')
    expect(attInline.headers.get('x-content-type-options')).toBe('nosniff')
    const dlUrl = new URL(att0!.downloadUrl!)
    const attDl = await app.request(`${dlUrl.pathname}${dlUrl.search}`)
    expect(attDl.status).toBe(200)
    expect(attDl.headers.get('content-disposition')).toMatch(/^attachment;/u)
    expect(attDl.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    const resList = (await rpc('resources/list', {})) as {
      resources: Array<{
        uri: string
        _meta?: { ui?: { csp?: { resourceDomains?: string[]; imageDomains?: string[] } } }
      }>
    }
    for (const uri of [
      'ui://holtkeeper/jira.html',
      'ui://holtkeeper/figma.html',
      'ui://holtkeeper/confluence.html',
    ]) {
      const listed = resList.resources.find((r) => r.uri === uri)
      // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
      expect(listed?._meta?.ui?.csp?.resourceDomains).toContain('https://holtkeeper.example.com')
      // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
      expect(listed?._meta?.ui?.csp?.imageDomains).toBeUndefined()
      // oxlint-disable-next-line no-await-in-loop -- sequential resource CSP check
      const resRead = (await rpc('resources/read', { uri })) as {
        contents: Array<{
          _meta?: { ui?: { csp?: { resourceDomains?: string[]; imageDomains?: string[] } } }
        }>
      }
      // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
      expect(resRead.contents[0]?._meta?.ui?.csp?.resourceDomains).toContain(
        'https://holtkeeper.example.com',
      )
      // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
      expect(resRead.contents[0]?._meta?.ui?.csp?.imageDomains).toBeUndefined()
    }

    // 5c. Confluence MCP tools reuse the same personal Jira token (spaces, search, tiny link, heading edit preserving macros, comment)
    const confSpaces = (await rpc('tools/call', {
      name: 'confluence_read',
      arguments: { action: 'spaces' },
    })) as { structuredContent: { spaces: { key: string }[] } }
    expect(confSpaces.structuredContent.spaces.map((s) => s.key)).toEqual(['PD'])

    const confSearch = (await rpc('tools/call', {
      name: 'confluence_read',
      arguments: { action: 'search', query: 'Checkout' },
    })) as { structuredContent: { results: { id: string }[] } }
    expect(confSearch.structuredContent.results[0]?.id).toBe('3447488522')

    const confTiny = (await rpc('tools/call', {
      name: 'confluence_read',
      arguments: { url: 'https://widgets.atlassian.net/wiki/x/tinySpec' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: {
        page: { id: string; title: string; bodyMarkdown: string }
        imageDescriptions?: Record<string, string>
        attachments: { filename: string; visualDescription?: string }[]
      }
    }
    expect(confTiny.structuredContent.page).toMatchObject({
      id: '3447488522',
      title: 'Checkout Spec',
    })
    expect(confTiny.content[0]?.text).toContain('CartReady --> PaymentAuthorized: authorize')
    expect(confTiny.structuredContent.imageDescriptions?.['checkout-fsm.png']).toContain(
      'stateDiagram-v2',
    )
    expect(confTiny.structuredContent.attachments[0]?.visualDescription).toContain(
      'CartReady --> PaymentAuthorized',
    )
    expect(confTiny.structuredContent.page.bodyMarkdown).not.toContain('[image text:')

    const confEdited = (await rpc('tools/call', {
      name: 'confluence_write',
      arguments: {
        action: 'replace_section',
        pageId: '3447488522',
        heading: 'Rounding rules',
        body: 'Round half even to 2 decimal places.',
        expectedVersion: 2,
      },
    })) as { structuredContent: { page: { version: number; bodyStorage: string } } }
    expect(confEdited.structuredContent.page.version).toBe(3)
    expect(confEdited.structuredContent.page.bodyStorage).toContain('Keep this callout')
    expect(confEdited.structuredContent.page.bodyStorage).toContain('Round half even')

    const confCommented = (await rpc('tools/call', {
      name: 'confluence_write',
      arguments: {
        action: 'comment',
        pageId: '3447488522',
        comment: 'Confirmed with finance.',
      },
    })) as { structuredContent: { notice: string } }
    expect(confCommented.structuredContent.notice).toBe('Posted comment.')

    // 6. Code Review tool
    const revRead = (await rpc('tools/call', {
      name: 'code_review',
      arguments: { repo: 'acme/checkout', branch: 'fix/abc-12' },
    })) as {
      content: { type: string; text: string }[]
      structuredContent: {
        threads: {
          discussionId: string
          messages: { author: string; role: string; body: string }[]
        }[]
      }
    }
    expect(revRead.content[0]?.text).toContain('thread `disc-42`')
    expect(revRead.content[0]?.text).toContain(
      '[Holtkeeper · review bot]** (2026-12-22T09:06:00.000Z): Yes: legacy promo coupons store negative offsets in cents.',
    )
    expect(revRead.structuredContent.threads[0]?.messages).toHaveLength(2)

    // Read-only viewer cannot resolve threads
    const viewerAttempt = (await rpc(
      'tools/call',
      {
        name: 'code_review',
        arguments: {
          repo: 'acme/checkout',
          mergeRequest: 7,
          discussionId: 'disc-42',
          resolve: true,
        },
      },
      viewerMcpSecret,
    )) as { isError?: boolean; content: { text: string }[] }
    expect(viewerAttempt.isError).toBe(true)
    expect(viewerAttempt.content[0]?.text).toContain('read-only access')

    // Alice replies to the review bot via MCP -> tagged as user reply (isOurNote === false) + queues replies job
    const revReplied = (await rpc('tools/call', {
      name: 'code_review',
      arguments: {
        repo: 'acme/checkout',
        mergeRequest: 7,
        discussionId: 'disc-42',
        reply: 'Clamped to Math.max(0, total - discount) in 11112222; please verify.',
      },
    })) as {
      content: { text: string }[]
      structuredContent: { replyJob?: { status: string } }
    }
    expect(revReplied.content[0]?.text).toContain(
      'Queued Holtkeeper review bot to answer your reply',
    )
    expect(revReplied.structuredContent.replyJob?.status).toBe('queued')
    const postedNote = discussions[0]!.notes.at(-1)!
    expect(isOurNote(postedNote, 'holtkeeper-bot')).toBe(false)

    // Alice resolves the thread
    const revResolved = (await rpc('tools/call', {
      name: 'code_review',
      arguments: {
        repo: 'acme/checkout',
        mergeRequest: 7,
        discussionId: 'disc-42',
        resolve: true,
      },
    })) as { structuredContent: { threads: { resolved: boolean }[] } }
    expect(revResolved.structuredContent.threads[0]?.resolved).toBe(true)
  })

  test('posts code_review replies and resolves directly under developer GitLab OAuth token and falls back on 401', async () => {
    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
      validateOptions: validateJiraCredentialOptions,
    })

    await store.users.putUser({
      id: 'u-alice',
      name: 'Alice Developer',
      email: 'alice@example.com',
      grants: [
        {
          scope: { all: true },
          actions: ['repos:read', 'analyses:read', 'analyses:run', 'releases:read'],
        },
      ],
      disabled: false,
      sessionVersion: 1,
      createdAt: '2026-12-22T09:00:00.000Z',
    })

    const mr: MergeRequest & { headSha: string } = {
      id: 9,
      title: 'Refine retry backoff',
      description: 'ABC-19',
      sourceBranch: 'feat/backoff',
      targetBranch: 'main',
      state: 'open',
      draft: false,
      labels: [],
      author: 'alice',
      webUrl: 'https://git.example.com/acme/checkout/-/merge_requests/9',
      headSha: 'aaaabbbbcccc',
    }

    const retryFinding = {
      id: 'f-retry',
      path: 'src/retry.ts',
      line: 10,
      severity: 'minor' as const,
      category: 'bug' as const,
      title: 'Cap exponential backoff',
      body: 'Add maxDelayMs.',
      source: 'agent',
      posted: true,
    }

    const discussions: Discussion[] = [
      {
        id: 'disc-9',
        resolvable: true,
        resolved: false,
        position: { path: 'src/retry.ts', line: 10, side: 'new', headSha: mr.headSha },
        notes: [
          {
            id: 1,
            author: 'holtkeeper-bot',
            body: commentBody(retryFinding),
            createdAt: '2026-12-22T09:00:00.000Z',
            system: false,
          },
        ],
      },
    ]

    const calls: { token: string; action: string; body?: string }[] = []
    let rejectPersonal = false

    const makeForge = (token: string, author: string): GitForge => ({
      kind: 'gitlab',
      async *listRepositories() {},
      getRepository: async (path) => ({
        id: path,
        name: path,
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      readFile: async () => undefined,
      findMergeRequest: async (_repo, q) => (q.sourceBranch === mr.sourceBranch ? mr : undefined),
      getMergeRequest: async () => mr,
      updateMergeRequest: async () => mr,
      commentOnMergeRequest: async () => {},
      listPipelines: async () => [],
      listJobs: async () => [],
      listDiscussions: async () => discussions,
      searchMergeRequests: async () => [
        {
          repo: 'acme/checkout',
          id: 7,
          title: 'ABC-12 Fix tax rounding',
          description: 'Fixes rounding',
          sourceBranch: 'fix/abc-12',
          targetBranch: 'main',
          state: 'open' as const,
          draft: false,
          author: 'alice',
          labels: [],
          webUrl: mr.webUrl,
          headSha: mr.headSha,
          createdAt: '2026-12-22T09:00:00.000Z',
          updatedAt: '2026-12-22T09:10:00.000Z',
        },
      ],
      replyToDiscussion: async (_repo, _id, discId, body) => {
        if (rejectPersonal && token !== 'bot-tok') {
          const err = new Error('401 Unauthorized')
          Object.assign(err, { status: 401 })
          throw err
        }
        calls.push({ token, action: 'reply', body })
        const found = discussions.find((d) => d.id === discId)
        found?.notes.push({
          id: found.notes.length + 1,
          author,
          body,
          createdAt: '2026-12-22T09:20:00.000Z',
          system: false,
        })
      },
      resolveDiscussion: async (_repo, _id, discId, resolved) => {
        if (rejectPersonal && token !== 'bot-tok') {
          const err = new Error('401 Unauthorized')
          Object.assign(err, { status: 401 })
          throw err
        }
        calls.push({ token, action: 'resolve' })
        const found = discussions.find((d) => d.id === discId)
        if (found) found.resolved = resolved
      },
    })

    const auth: AuthProvider = {
      name: 'test',
      info: () => ({ provider: 'test', methods: [] }),
      authenticate: async (req) => {
        if (req.headers.get('authorization')?.startsWith('Bearer hk_mcp_')) return undefined
        const user = await store.users.getUser('u-alice')
        if (!user) return undefined
        return {
          id: user.id,
          name: user.name,
          ...(user.email ? { email: user.email } : {}),
          provider: 'test',
          grants: user.grants,
        }
      },
    }

    const config = parseConfig({
      server: {
        publicUrl: 'https://holtkeeper.example.com',
        auth,
        store,
        vaultKey: '0123456789abcdef0123456789abcdef',
      },
      forges: {
        work: {
          kind: 'gitlab',
          url: 'https://git.example.com',
          include: ['acme/*'],
          create: () => makeForge('bot-tok', 'holtkeeper-bot'),
          withAccessToken: (token: string) => ({
            kind: 'gitlab',
            url: 'https://git.example.com',
            include: ['acme/*'],
            create: () => makeForge(token, 'alice'),
          }),
        },
      },
      jobs: {
        botUsernames: { work: 'holtkeeper-bot' },
      },
    })

    const deps: ServerDeps = {
      config,
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, qaSettingsDefinition],
      analyses: [],
      analyzers: [],
      now: () => new Date('2026-12-22T09:30:00.000Z'),
    }

    await userForgeTokens(deps).keepFromOAuth('u-alice', {
      token: 'gl-oauth-alice',
      refreshToken: 'gl-refresh-1',
      expiresIn: 7200,
      access: 'write',
    })

    const app = createApp(deps)

    const statusRes = await app.request('http://localhost/api/me/gitlab')
    expect(statusRes.status).toBe(200)
    const statusBody = z
      .object({ connected: z.boolean(), source: z.string().optional() })
      .parse(await statusRes.json())
    expect(statusBody.connected).toBe(true)
    expect(statusBody.source).toBe('oauth')

    const tokenRes = await app.request('http://localhost/api/api-surface/mcp/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice OAuth Test', expiresInDays: 30 }),
    })
    const { secret } = z.object({ secret: z.string() }).parse(await tokenRes.json())

    const callMcp = async (args: Record<string, unknown>) => {
      const res = await app.request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'code_review', arguments: args },
        }),
      })
      expect(res.status).toBe(200)
      return z.object({ result: z.record(z.string(), z.unknown()) }).parse(await res.json()).result
    }

    const replyRes = (await callMcp({
      repo: 'acme/checkout',
      mergeRequest: 9,
      discussionId: 'disc-9',
      reply: 'Added maxDelayMs=30000.',
    })) as {
      content: { text: string }[]
      structuredContent: { replyJob?: { status: string } }
    }
    expect(calls[0]).toEqual({
      token: 'gl-oauth-alice',
      action: 'reply',
      body: 'Added maxDelayMs=30000.',
    })
    expect(replyRes.content[0]?.text).toContain('posted reply directly as you')
    expect(replyRes.structuredContent.replyJob?.status).toBe('queued')
    const directNote = discussions[0]!.notes.at(-1)!
    expect(directNote.author).toBe('alice')
    expect(directNote.body).not.toContain('via Holtkeeper MCP')
    expect(directNote.body).not.toContain('holtkeeper:user-reply')
    expect(isOurNote(directNote, 'holtkeeper-bot')).toBe(false)

    await callMcp({
      repo: 'acme/checkout',
      mergeRequest: 9,
      discussionId: 'disc-9',
      resolve: true,
    })
    expect(calls[1]).toEqual({ token: 'gl-oauth-alice', action: 'resolve' })
    expect(discussions[0]?.resolved).toBe(true)

    rejectPersonal = true
    await callMcp({
      repo: 'acme/checkout',
      mergeRequest: 9,
      discussionId: 'disc-9',
      resolve: false,
    })
    expect(calls[2]).toEqual({ token: 'bot-tok', action: 'resolve' })
    expect(discussions[0]?.resolved).toBe(false)

    const after401 = await app.request('http://localhost/api/me/gitlab')
    const after401Body = z
      .object({ connected: z.boolean(), expired: z.boolean().optional() })
      .parse(await after401.json())
    expect(after401Body.connected).toBe(false)
    expect(after401Body.expired).toBe(true)
  })
})
