import { describe, expect, test } from 'bun:test'

import type { AuthProvider } from '@holtkeeper/auth'
import { parseConfig } from '@holtkeeper/core'
import { createCredentialService } from '@holtkeeper/credentials'
import type { GitForge } from '@holtkeeper/forge'
import { releaseSettingsDefinition } from '@holtkeeper/release'
import { builtinSettings } from '@holtkeeper/settings'
import { memoryStore } from '@holtkeeper/store/memory'
import { aesVault } from '@holtkeeper/vault'

import type { ServerDeps } from '../src/context.ts'
import { isIndexableCodePath, repoSnapshotIndexerFor } from '../src/repo-snapshots/indexer.ts'
import {
  candidateDependencyTreePaths,
  extractSnapshotPackagesFromFiles,
} from '../src/repo-snapshots/packages.ts'

const NOW_ISO = '2026-12-23T04:00:00.000Z'

describe('Repository snapshot package extractor and indexer', () => {
  test('extracts direct and transitive npm lockfile chains plus Go modules', () => {
    const paths = candidateDependencyTreePaths([
      'package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      'apps/game/package.json',
      'node_modules/foo/package.json',
      'services/dealer/go.mod',
      'src/index.ts',
    ])
    expect(paths).toEqual([
      'apps/game/package.json',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'services/dealer/go.mod',
    ])

    const files = new Map<string, string>([
      [
        'package.json',
        JSON.stringify({
          name: 'baccarat-monorepo',
          private: true,
          packageManager: 'pnpm@9.12.0',
          workspaces: ['apps/*'],
        }),
      ],
      ['pnpm-workspace.yaml', 'packages:\n  - apps/*\n'],
      [
        'apps/game/package.json',
        JSON.stringify({
          name: '@wnf3/baccarat-game',
          version: '3.54.0',
          dependencies: {
            '@wnf3/bct.libs.video-player-store': '^2.7.5',
          },
        }),
      ],
      [
        'pnpm-lock.yaml',
        [
          "lockfileVersion: '9.0'",
          'importers:',
          '  .: {}',
          '  apps/game:',
          '    dependencies:',
          "      '@wnf3/bct.libs.video-player-store':",
          '        specifier: ^2.7.5',
          '        version: 2.7.5',
          'packages:',
          "  '@wnf3/bct.libs.video-player-store@2.7.5': {}",
          "  '@wnf3/video.player.loader@1.8.3': {}",
          'snapshots:',
          "  '@wnf3/bct.libs.video-player-store@2.7.5':",
          '    dependencies:',
          "      '@wnf3/video.player.loader': 1.8.3",
          "  '@wnf3/video.player.loader@1.8.3': {}",
        ].join('\n'),
      ],
      [
        'services/dealer/go.mod',
        [
          'module gitlab.example.com/wnf3/baccarat/dealer',
          '',
          'go 1.23',
          '',
          'require (',
          '\tgithub.com/gorilla/websocket v1.5.3',
          '\tgolang.org/x/sync v0.10.0 // indirect',
          ')',
        ].join('\n'),
      ],
    ])

    const extracted = extractSnapshotPackagesFromFiles(files)
    const directPkg = extracted.find((p) => p.name === '@wnf3/bct.libs.video-player-store')
    expect(directPkg).toMatchObject({
      ecosystem: 'npm',
      version: '2.7.5',
      direct: true,
      importer: 'apps/game',
    })

    const transitivePkg = extracted.find((p) => p.name === '@wnf3/video.player.loader')
    expect(transitivePkg).toMatchObject({
      ecosystem: 'npm',
      version: '1.8.3',
      direct: false,
      via: '@wnf3/bct.libs.video-player-store@2.7.5',
      importer: 'apps/game',
    })

    const goDirect = extracted.find((p) => p.name === 'github.com/gorilla/websocket')
    expect(goDirect).toMatchObject({
      ecosystem: 'Go',
      version: '1.5.3',
      direct: true,
      importer: 'services/dealer',
    })

    const goIndirect = extracted.find((p) => p.name === 'golang.org/x/sync')
    expect(goIndirect).toMatchObject({
      ecosystem: 'Go',
      version: '0.10.0',
      direct: false,
      via: 'gitlab.example.com/wnf3/baccarat/dealer (indirect)',
      importer: 'services/dealer',
    })
  })

  test('indexes multi-ref pointers, deduplicates blobs across commits, and supports env/branch queries', async () => {
    expect(isIndexableCodePath('src/state/fsm.ts')).toBe(true)
    expect(isIndexableCodePath('node_modules/pkg/index.js')).toBe(false)
    expect(isIndexableCodePath('pnpm-lock.yaml')).toBe(false)

    const store = memoryStore()
    const vault = aesVault('0123456789abcdef0123456789abcdef')
    const credentials = createCredentialService({
      credentials: store.credentials,
      audit: store.audit,
      vault,
    })

    const readCalls: string[] = []
    const lockProd = JSON.stringify({
      name: 'baccarat-ui',
      lockfileVersion: 3,
      packages: {
        '': {
          name: 'baccarat-ui',
          version: '1.0.0',
          dependencies: { '@wnf3/player-store': '^2.0.0' },
        },
        'node_modules/@wnf3/player-store': {
          version: '2.0.0',
          dependencies: { '@wnf3/video.player.loader': '^1.4.0' },
        },
        'node_modules/@wnf3/video.player.loader': {
          version: '1.4.2',
        },
      },
    })
    const lockDev = JSON.stringify({
      name: 'baccarat-ui',
      lockfileVersion: 3,
      packages: {
        '': {
          name: 'baccarat-ui',
          version: '1.1.0',
          dependencies: { '@wnf3/player-store': '^2.1.0' },
        },
        'node_modules/@wnf3/player-store': {
          version: '2.1.0',
          dependencies: { '@wnf3/video.player.loader': '^1.5.0' },
        },
        'node_modules/@wnf3/video.player.loader': {
          version: '1.5.0',
        },
      },
    })

    const forge: GitForge = {
      kind: 'gitlab',
      async *listRepositories() {
        yield {
          id: '1',
          name: 'game-frontend',
          path: 'wnf3/baccarat/game-frontend',
          defaultBranch: 'main',
          webUrl: 'https://git.example.com/wnf3/baccarat/game-frontend',
          cloneUrl: 'https://git.example.com/wnf3/baccarat/game-frontend.git',
          archived: false,
        }
      },
      repoWebUrl: (p: string) => `https://git.example.com/${p}`,
      getRepository: async (path: string) => ({
        id: '1',
        name: 'game-frontend',
        path,
        defaultBranch: 'main',
        webUrl: `https://git.example.com/${path}`,
        cloneUrl: `https://git.example.com/${path}.git`,
        archived: false,
      }),
      listBranches: async () => [
        {
          name: 'main',
          sha: 'sha-main',
          committedAt: NOW_ISO,
          merged: true,
          protected: true,
          default: true,
        },
        {
          name: 'dev',
          sha: 'sha-dev',
          committedAt: NOW_ISO,
          merged: false,
          protected: false,
          default: false,
        },
      ],
      listTags: async () => [
        { name: 'v3.10.0', sha: 'sha-main', committedAt: '2026-12-20T10:00:00.000Z' },
      ],
      listDeployments: async () => [
        {
          environment: 'prod',
          ref: 'v3.10.0',
          sha: 'sha-main',
          status: 'success',
          createdAt: '2026-12-20T10:05:00.000Z',
          finishedAt: '2026-12-20T10:06:00.000Z',
        },
        {
          environment: 'preprod',
          ref: 'dev',
          sha: 'sha-dev',
          status: 'success',
          createdAt: '2026-12-22T15:00:00.000Z',
          finishedAt: '2026-12-22T15:02:00.000Z',
        },
      ],
      listFiles: async (_repo: string, opts?: { ref?: string }) => {
        const isDev = opts?.ref === 'sha-dev'
        return [
          {
            path: 'package.json',
            type: 'file',
            sha: isDev ? 'blob-pkg-dev' : 'blob-pkg-prod',
          },
          {
            path: 'package-lock.json',
            type: 'file',
            sha: isDev ? 'blob-lock-dev' : 'blob-lock-prod',
          },
          {
            path: 'src/shared/constants.ts',
            type: 'file',
            sha: 'blob-shared-const',
          },
          {
            path: 'src/round/state.ts',
            type: 'file',
            sha: isDev ? 'blob-state-dev' : 'blob-state-prod',
          },
        ]
      },
      readFile: async (_repo: string, filePath: string, ref?: string) => {
        readCalls.push(`${ref}:${filePath}`)
        if (filePath === 'package.json') {
          return JSON.stringify({
            name: 'baccarat-ui',
            dependencies: { '@wnf3/player-store': ref === 'sha-dev' ? '^2.1.0' : '^2.0.0' },
          })
        }
        if (filePath === 'package-lock.json') {
          return ref === 'sha-dev' ? lockDev : lockProd
        }
        if (filePath === 'src/shared/constants.ts') {
          return 'export const BACCARAT_MAX_SEATS = 7\n'
        }
        if (filePath === 'src/round/state.ts') {
          return ref === 'sha-dev'
            ? 'export const ROUND_STATES = ["IDLE", "BETTING", "SQUEEZE_FAST", "RESULT"]\n'
            : 'export const ROUND_STATES = ["IDLE", "BETTING", "RESULT"]\n'
        }
        return undefined
      },
      listCommits: async () => [],
      listPipelines: async () => [],
      findMergeRequest: async () => undefined,
      listMergeRequests: async () => [],
    } as unknown as GitForge

    const auth: AuthProvider = {
      name: 'none',
      info: () => ({ provider: 'none', methods: [] }),
      authenticate: async () => undefined,
    }
    const deps: ServerDeps = {
      config: parseConfig({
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
            create: () => forge,
          },
        },
        fleet: {
          work: { include: ['wnf3/**'], exclude: [] },
        },
      }),
      auth,
      store,
      vault,
      credentials,
      settings: [...builtinSettings, releaseSettingsDefinition],
      analyses: [],
      now: () => new Date(NOW_ISO),
    }

    const sweepRes = await repoSnapshotIndexerFor(deps).sweep()
    expect(sweepRes.synced).toBe(1)
    expect(sweepRes.backfillDone).toBe(true)

    const sharedConstReads = readCalls.filter((c) => c.endsWith(':src/shared/constants.ts'))
    expect(sharedConstReads).toHaveLength(1)

    const prodPkg = await store.repoSnapshots!.queryPackageVersions({
      packageTerms: ['video.player.loader'],
      environment: 'prod',
    })
    expect(prodPkg).toHaveLength(1)
    expect(prodPkg[0]).toMatchObject({
      version: '1.4.2',
      direct: false,
      via: '@wnf3/player-store@2.0.0',
      refName: 'prod',
      versionTag: '3.10.0',
    })

    const devPkg = await store.repoSnapshots!.queryPackageVersions({
      packageTerms: ['video.player.loader'],
      branch: 'dev',
    })
    expect(devPkg).toHaveLength(1)
    expect(devPkg[0]).toMatchObject({
      version: '1.5.0',
      direct: false,
      via: '@wnf3/player-store@2.1.0',
      refName: 'dev',
    })

    const devCode = await store.repoSnapshots!.searchCode({
      queries: ['SQUEEZE_FAST'],
      branch: 'dev',
    })
    expect(devCode).toHaveLength(1)
    expect(devCode[0]?.path).toBe('src/round/state.ts')

    const prodCode = await store.repoSnapshots!.searchCode({
      queries: ['SQUEEZE_FAST'],
      environment: 'prod',
    })
    expect(prodCode).toEqual([])
  })
})
