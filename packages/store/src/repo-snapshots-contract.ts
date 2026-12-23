import { expect, test } from 'bun:test'

import type { Store } from './types.ts'

export function repoSnapshotStoreTests(store: () => Store): void {
  test('repoSnapshots: tracks pointers, transitive packages, deduplicated code blobs, search, and gc', async () => {
    const snaps = store().repoSnapshots
    if (!snaps) return

    const repoA = 'gitlab:games/baccarat-ui'
    const repoB = 'gitlab:games/roulette-ui'
    const now = '2026-12-23T01:00:00.000Z'

    await snaps.replaceRepoPointers(repoA, [
      {
        refKey: 'branch:default',
        refKind: 'branch',
        refName: 'main',
        sha: 'sha-prod',
        updatedAt: now,
      },
      {
        refKey: 'branch:main',
        refKind: 'branch',
        refName: 'main',
        sha: 'sha-prod',
        updatedAt: now,
      },
      {
        refKey: 'branch:dev',
        refKind: 'branch',
        refName: 'development',
        sha: 'sha-dev',
        updatedAt: now,
      },
      {
        refKey: 'env:prod',
        refKind: 'env',
        refName: 'prod',
        sha: 'sha-prod',
        versionTag: 'v1.4.0',
        deployedAt: '2026-12-22T18:00:00.000Z',
        updatedAt: now,
      },
      {
        refKey: 'env:preprod',
        refKind: 'env',
        refName: 'preprod',
        sha: 'sha-dev',
        versionTag: 'v1.5.0-rc.1',
        deployedAt: '2026-12-22T20:00:00.000Z',
        updatedAt: now,
      },
      {
        refKey: 'tag:latest',
        refKind: 'tag',
        refName: 'v1.4.0',
        sha: 'sha-prod',
        versionTag: 'v1.4.0',
        updatedAt: now,
      },
    ])

    await snaps.replaceRepoPointers(repoB, [
      {
        refKey: 'env:prod',
        refKind: 'env',
        refName: 'prod',
        sha: 'sha-rlt',
        versionTag: 'v2.1.0',
        updatedAt: now,
      },
    ])

    expect(await snaps.indexedRepos()).toEqual([repoA, repoB])

    await snaps.putSnapshotPackages({
      repo: repoA,
      sha: 'sha-prod',
      indexedAt: now,
      packages: [
        {
          ecosystem: 'npm',
          name: '@wnf3/bct.libs.video-player-store',
          version: '2.7.5',
          direct: true,
        },
        {
          ecosystem: 'npm',
          name: '@wnf3/video.player.loader',
          version: '1.8.0',
          direct: false,
          via: '@wnf3/bct.libs.video-player-store@2.7.5',
        },
      ],
    })

    await snaps.putSnapshotPackages({
      repo: repoA,
      sha: 'sha-dev',
      indexedAt: now,
      packages: [
        {
          ecosystem: 'npm',
          name: '@wnf3/bct.libs.video-player-store',
          version: '2.7.6',
          direct: true,
        },
        {
          ecosystem: 'npm',
          name: '@wnf3/video.player.loader',
          version: '1.9.2',
          direct: false,
          via: '@wnf3/bct.libs.video-player-store@2.7.6',
        },
      ],
    })

    const snapMeta = await snaps.getSnapshot(repoA, 'sha-prod')
    expect(snapMeta?.packagesIndexed).toBe(true)
    expect(snapMeta?.filesIndexed).toBe(false)
    expect(snapMeta?.packageCount).toBe(2)

    const prodHits = await snaps.queryPackageVersions({
      packageTerms: ['video.player.loader'],
      environment: 'prod',
    })
    expect(prodHits).toHaveLength(1)
    expect(prodHits[0]).toMatchObject({
      repo: repoA,
      name: '@wnf3/video.player.loader',
      version: '1.8.0',
      direct: false,
      via: '@wnf3/bct.libs.video-player-store@2.7.5',
      refKind: 'env',
      refName: 'prod',
      versionTag: 'v1.4.0',
    })

    const devHits = await snaps.queryPackageVersions({
      packageTerms: ['video player loader'],
      branch: 'dev',
    })
    expect(devHits).toHaveLength(1)
    expect(devHits[0]?.version).toBe('1.9.2')

    const directOnly = await snaps.queryPackageVersions({
      packageTerms: ['video.player.loader'],
      includeTransitive: false,
    })
    expect(directOnly).toEqual([])

    await snaps.putCodeBlobs(
      [
        {
          blobSha: 'blob-shared',
          content: 'export const STREAM_RECONNECT_MS = 2500\nexport function initPlayer() {}\n',
        },
        {
          blobSha: 'blob-dev-only',
          content:
            'export const STREAM_RECONNECT_MS = 1200\nexport const ENABLE_LOW_LATENCY = true\n',
        },
      ],
      now,
    )

    expect(await snaps.hasCodeBlobs(['blob-shared', 'blob-missing'])).toEqual(
      new Set(['blob-shared']),
    )

    await snaps.putSnapshotFiles({
      repo: repoA,
      sha: 'sha-prod',
      indexedAt: now,
      files: [{ path: 'src/player/config.ts', blobSha: 'blob-shared' }],
    })
    await snaps.putSnapshotFiles({
      repo: repoA,
      sha: 'sha-dev',
      indexedAt: now,
      files: [{ path: 'src/player/config.ts', blobSha: 'blob-dev-only' }],
    })
    await snaps.putSnapshotFiles({
      repo: repoB,
      sha: 'sha-rlt',
      indexedAt: now,
      files: [{ path: 'src/stream.ts', blobSha: 'blob-shared' }],
    })

    const fullSnap = await snaps.getSnapshot(repoA, 'sha-prod')
    expect(fullSnap?.packagesIndexed).toBe(true)
    expect(fullSnap?.filesIndexed).toBe(true)
    expect(fullSnap?.fileCount).toBe(1)

    const codeAll = await snaps.searchCode({
      queries: ['STREAM_RECONNECT_MS'],
    })
    expect(codeAll.length).toBeGreaterThanOrEqual(2)

    const codeDev = await snaps.searchCode({
      queries: ['ENABLE_LOW_LATENCY'],
      branch: 'dev',
    })
    expect(codeDev).toHaveLength(1)
    expect(codeDev[0]?.repo).toBe(repoA)
    expect(codeDev[0]?.path).toBe('src/player/config.ts')
    expect(codeDev[0]?.snippets[0]?.text).toContain('ENABLE_LOW_LATENCY')

    await snaps.replaceRepoPointers(repoA, [
      {
        refKey: 'env:prod',
        refKind: 'env',
        refName: 'prod',
        sha: 'sha-prod',
        versionTag: 'v1.4.0',
        updatedAt: now,
      },
    ])
    const gc = await snaps.gcUnreferenced()
    expect(gc.snapshotsDeleted).toBe(1)
    expect(gc.blobsDeleted).toBe(1)
    expect(await snaps.hasCodeBlobs(['blob-shared', 'blob-dev-only'])).toEqual(
      new Set(['blob-shared']),
    )

    await snaps.removeRepo(repoA)
    expect(await snaps.indexedRepos()).toEqual([repoB])
  })
}
