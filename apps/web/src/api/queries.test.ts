import { afterEach, expect, test } from 'bun:test'

import { api } from './endpoints.ts'
import { decisionQueryKeys, keys } from './queries.ts'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

test('every decision refreshes Inbox, Home and its own area', () => {
  expect(decisionQueryKeys(['budget', 'budget'])).toEqual([keys.inbox, keys.home, keys.ai])
  expect(decisionQueryKeys(['allowlist'])).toContainEqual(keys.settings)
})

test('review rules queries of a repository share its prefix', () => {
  expect(keys.reviewRules({ forge: 'gl', path: 'acme/widget-kit' })).toEqual([
    'review-rules',
    'gl:acme/widget-kit',
  ])
  expect(keys.chatContext('t-1')).toEqual([...keys.chat, 'context', 't-1'])
})

test('chat threads send q only when it has text, and the export link names the thread', async () => {
  const calls: string[] = []
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => {
      calls.push(input instanceof Request ? input.url : input.toString())
      return new Response('{}', { status: 200 })
    },
    { preconnect: realFetch.preconnect },
  )
  await api.chatThreads(true, '  widget ')
  await api.chatThreads(false, '   ')
  await api.reviewProposals({ forge: 'gl', path: 'acme/widget-kit' })
  await api.removeReviewLink({ forge: 'gl', path: 'acme/widget-kit' }, 'l 1')
  await api.myActivity('3m')
  await api.effectiveReviewRules({ forge: 'gl', path: 'acme/widget-kit' }, ['a.ts', 'b.ts'])
  expect(calls).toEqual([
    '/api/chat/threads?archived=true&q=widget',
    '/api/chat/threads',
    '/api/review-rules/proposals?repo=gl%3Aacme%2Fwidget-kit&status=open',
    '/api/review-rules/links/l%201?repo=gl%3Aacme%2Fwidget-kit',
    '/api/me/activity?period=3m',
    '/api/review-rules/effective?repo=gl%3Aacme%2Fwidget-kit&files=a.ts%2Cb.ts',
  ])
  expect(api.chatExportUrl('t 1')).toBe('/api/chat/threads/t%201/export')
})
