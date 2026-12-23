import { describe, expect, test } from 'bun:test'

import { AI_PROVIDER_KINDS } from '@holtkeeper/agent'
import { parseConfig } from '@holtkeeper/core'
import { defaultLimitPolicy } from '@holtkeeper/limits'
import type { Job } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import { globalLimits, jobLimitKeys } from '../src/limits.ts'

const job = (analyzer: string, forge = 'work') =>
  ({ analyzer, repo: { forge, path: 'games/a' } }) as Job

describe('server limits', () => {
  test('every AI provider kind gets the AI defaults', () => {
    for (const kind of AI_PROVIDER_KINDS)
      expect(defaultLimitPolicy({ id: kind, kind }).maxConcurrent).toBe(8)
  })

  test('globalLimits reads the everything-scope entry', () => {
    const value = { 'forge:work': { maxConcurrent: 2 } }
    expect(
      globalLimits([
        {
          id: 'a',
          key: 'limits.credentials',
          scope: { repos: ['work:x/*'] },
          value: {},
          secret: false,
          updatedAt: '',
        },
        {
          id: 'b',
          key: 'limits.credentials',
          scope: { all: true },
          value,
          secret: false,
          updatedAt: '',
        },
      ]),
    ).toEqual(value)
  })

  test('job keys: forge credential, then the AI provider for agent analyzers', async () => {
    const store = memoryStore()
    const config = parseConfig({
      forges: { work: { kind: 'gitlab', url: 'https://gl.test', create: () => ({}) as never } },
      fleet: { work: { include: ['games/*'], exclude: [] } },
    })
    const keys = jobLimitKeys({
      config,
      store,
      forgeCredential: (id) => (id === 'cloud' ? 'cred-1' : undefined),
      needsAgent: (kind) => kind === 'review',
    })
    expect(await keys(job('depgraph'))).toEqual(['forge:work'])
    expect(await keys(job('depgraph', 'cloud'))).toEqual(['cred-1'])
    expect(await keys(job('review'))).toEqual(['forge:work'])
    await store.credentials.put({
      id: 'ai-1',
      name: 'corp-ai',
      kind: 'anthropic-compatible',
      url: 'https://ai.test',
      scope: { all: true },
      secret: 's',
      createdAt: '',
      updatedAt: '',
    })
    await store.settings.put({
      id: 's',
      key: 'llm.provider',
      scope: { all: true },
      value: 'corp-ai',
      secret: false,
      updatedAt: '',
    })
    await store.settings.put({
      id: 'l',
      key: 'limits.credentials',
      scope: { all: true },
      value: { 'corp-ai': { maxConcurrent: 25 } },
      secret: false,
      updatedAt: '',
    })
    const limiter = (await import('@holtkeeper/limits')).createLimiter()
    const configuredKeys = jobLimitKeys({
      config,
      store,
      limiter,
      forgeCredential: (id) => (id === 'cloud' ? 'cred-1' : undefined),
      needsAgent: (kind) => kind === 'review',
    })
    expect(await configuredKeys(job('review'))).toEqual(['forge:work', 'ai-1'])
    expect(limiter.policy('ai-1')?.maxConcurrent).toBe(25)
  })
})
