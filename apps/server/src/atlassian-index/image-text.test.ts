import { expect, test } from 'bun:test'

import type { Agent } from '@holtkeeper/agent'
import { storageToMarkdown } from '@holtkeeper/confluence'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import type { ServerDeps } from '../context.ts'
import {
  annotateImages,
  confluenceImageText,
  imageRefs,
  pendingImageRefs,
  stripImageText,
} from './image-text.ts'

const BIG_PNG = new Uint8Array(4096)

test('extracts image refs including parentheses and draw.io macros and round-trips annotations', () => {
  const storage = [
    '<p>Intro</p>',
    '<ac:image><ri:attachment ri:filename="round_fsm (v2).png" /></ac:image>',
    '<ac:structured-macro ac:name="drawio"><ac:parameter ac:name="diagramName">betting-flow</ac:parameter></ac:structured-macro>',
  ].join('')
  const md = storageToMarkdown(storage)
  expect(imageRefs(md)).toEqual(['round_fsm (v2).png', 'betting-flow.png'])

  const annotated = annotateImages(
    md,
    new Map([
      [
        'round_fsm (v2).png',
        'State machine of round lifecycle.\n```mermaid\nstateDiagram-v2\n  BettingOpen --> BettingClosed: timer_end\n```',
      ],
    ]),
  )
  expect(pendingImageRefs(annotated)).toEqual(['betting-flow.png'])
  expect(stripImageText(annotated)).toBe(md)
})

test('caches vision transcriptions and invalidates when attachment versionTag changes', async () => {
  const store = memoryStore()
  const vault = aesVault('0123456789abcdef0123456789abcdef')
  let visionCalls = 0
  const agent: Agent = {
    name: 'vision-test',
    run: async () => {
      visionCalls += 1
      return {
        text: `State machine v${visionCalls}: Idle -> Active: start`,
        turns: 1,
      }
    },
  }
  const auth = {
    name: 'none',
    info: () => ({ provider: 'none', methods: [] }),
    authenticate: async () => undefined,
  }
  const deps: ServerDeps = {
    config: parseConfig({
      server: { auth, store, vaultKey: '0123456789abcdef0123456789abcdef' },
      forges: {},
    }),
    auth,
    store,
    vault,
    credentials: createCredentialService({ credentials: store.credentials, vault }),
    settings: [],
    analyses: [],
    agentFor: async () => agent,
    now: () => new Date('2026-12-23T00:00:00.000Z'),
  }

  const imgText = confluenceImageText(deps)
  let attCreatedAt = '2026-12-22T10:00:00.000Z'
  let fsmBytes = BIG_PNG
  const makeAttachments = () => [
    {
      id: 'att-fsm',
      filename: 'fsm (1).png',
      mimeType: 'image/png',
      size: BIG_PNG.byteLength,
      createdAt: attCreatedAt,
    },
    {
      id: 'att-icon',
      filename: 'tiny.png',
      mimeType: 'image/png',
      size: 200,
    },
  ]
  const source = {
    listAttachments: async () => makeAttachments(),
    downloadAttachment: async (_pageId: string, attId: string) => ({
      filename: attId === 'att-fsm' ? 'fsm (1).png' : 'tiny.png',
      mimeType: 'image/png',
      size: attId === 'att-fsm' ? fsmBytes.byteLength : 200,
      bytes: attId === 'att-fsm' ? fsmBytes : new Uint8Array(200),
    }),
  }

  const md =
    'Diagram:\n\n![fsm (1).png](attachment:fsm (1).png)\n\n![tiny.png](attachment:tiny.png)'
  const first = await imgText.enrich({
    pageId: 'p1',
    title: 'Game Round FSM',
    markdown: md,
    source,
    attachments: makeAttachments(),
    budget: 4,
  })
  expect(visionCalls).toBe(1)
  expect(first.pending).toBe(0)
  expect(first.markdown).toContain('State machine v1: Idle -> Active: start')

  const cachedOnly = await imgText.enrich({
    pageId: 'p1',
    title: 'Game Round FSM',
    markdown: md,
  })
  expect(visionCalls).toBe(1)
  expect(cachedOnly.markdown).toContain('State machine v1: Idle -> Active: start')

  attCreatedAt = '2026-12-23T01:00:00.000Z'
  fsmBytes = new Uint8Array(4096).fill(7)
  const updated = await imgText.enrich({
    pageId: 'p1',
    title: 'Game Round FSM',
    markdown: md,
    source,
    attachments: makeAttachments(),
    budget: 4,
  })
  expect(visionCalls).toBe(2)
  expect(updated.markdown).toContain('State machine v2: Idle -> Active: start')
})
