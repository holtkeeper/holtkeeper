import { describe, expect, test } from 'bun:test'

import { analyzeStack, type StackForge } from './analyze.ts'

describe('analyzeStack', () => {
  test('skips missing files and unused CI variable lookups when listFiles succeeds', async () => {
    const readCalls: string[] = []
    let ciVarCalls = 0
    const contents: Record<string, string> = {
      'package.json': JSON.stringify({ engines: { node: '>=22' } }),
      'packages/app/package.json': JSON.stringify({ packageManager: 'bun@1.3.0' }),
      Dockerfile: 'FROM node:22-alpine\n',
      '.gitlab-ci.yml': 'stages:\n  - test\ntest:\n  image: node:22\n  script: bun test\n',
    }
    const forge: StackForge = {
      getRepository: async (path) => ({
        path,
        name: 'demo',
        defaultBranch: 'main',
        webUrl: 'https://gitlab.test/team/demo',
        cloneUrl: 'https://gitlab.test/team/demo.git',
        archived: false,
      }),
      listFiles: async () => Object.keys(contents).map((path) => ({ path, type: 'file' as const })),
      readFile: async (_repo, file) => {
        readCalls.push(file)
        return contents[file]
      },
      listCiVariables: async () => {
        ciVarCalls += 1
        return []
      },
    }

    const data = await analyzeStack({
      forgeId: 'work',
      repos: [{ forge: 'work', path: 'team/demo' }],
      forge,
      conventions: [{ path: '.nvmrc', mode: 'exact', content: '22\n', create: true }],
    })

    expect([...new Set(readCalls)].toSorted()).toEqual(Object.keys(contents).toSorted())
    expect(readCalls).toHaveLength(Object.keys(contents).length)
    expect(ciVarCalls).toBe(0)
    expect(data.conventions).toMatchObject([
      { repo: 'team/demo', file: '.nvmrc', status: 'missing' },
    ])
  })

  test('loads CI variables when a GitLab CI file references variables', async () => {
    let ciVarCalls = 0
    const contents: Record<string, string> = {
      '.gitlab-ci.yml': 'include:\n  - project: $CI_TEMPLATE_PROJECT\n    file: /base.yml\n',
    }
    const forge: StackForge = {
      getRepository: async (path) => ({
        path,
        name: 'demo',
        defaultBranch: 'main',
        webUrl: 'https://gitlab.test/team/demo',
        cloneUrl: 'https://gitlab.test/team/demo.git',
        archived: false,
      }),
      listFiles: async () => [{ path: '.gitlab-ci.yml', type: 'file' }],
      readFile: async (_repo, file) => contents[file],
      listCiVariables: async () => {
        ciVarCalls += 1
        return []
      },
    }

    await analyzeStack({
      forgeId: 'work',
      repos: [{ forge: 'work', path: 'team/demo' }],
      forge,
    })

    expect(ciVarCalls).toBeGreaterThan(0)
  })

  test('falls back to probing files when listFiles fails', async () => {
    const readCalls: string[] = []
    const forge: StackForge = {
      getRepository: async (path) => ({
        path,
        name: 'demo',
        defaultBranch: 'main',
        webUrl: 'https://gitlab.test/team/demo',
        cloneUrl: 'https://gitlab.test/team/demo.git',
        archived: false,
      }),
      listFiles: async () => {
        throw new Error('tree unavailable')
      },
      readFile: async (_repo, file) => {
        readCalls.push(file)
        return file === 'Dockerfile' ? 'FROM node:22\n' : undefined
      },
    }

    const data = await analyzeStack({
      forgeId: 'work',
      repos: [{ forge: 'work', path: 'team/demo' }],
      forge,
    })

    expect(readCalls).toContain('package.json')
    expect(readCalls).toContain('Dockerfile')
    expect(data.notes.some((note) => note.message.includes('files could not be listed'))).toBe(true)
  })
})
