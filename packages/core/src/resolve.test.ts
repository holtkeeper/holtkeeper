import { describe, expect, test } from 'bun:test'

import type { ForgeDefinition } from '@holtkeeper/forge'

import { parseConfig } from './config.ts'
import { resolveRepo } from './resolve.ts'

const forge: ForgeDefinition = {
  kind: 'fake',
  url: 'https://forge.test',
  create: () => {
    throw new Error('not used')
  },
}

const config = parseConfig({
  forges: { work: forge, home: forge },
  repos: { 'acme/round/**': { traits: { ssr: false } } },
})

const resolve = (path: string, forgeId = 'work') => resolveRepo(config, { forge: forgeId, path })

describe('resolveRepo', () => {
  test('merges traits by path glob', () => {
    expect(resolve('acme/round/web').traits).toEqual({ ssr: false })
    expect(resolve('acme/square/web').traits).toEqual({})
  })
})
